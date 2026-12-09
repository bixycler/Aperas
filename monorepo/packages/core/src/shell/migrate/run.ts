// The run of `aperas migrate` (planning/core.md, piece 9 of Batch 18): `planMigration` reads the raw files of the project's graphs once, runs the steps of `steps.ts` in memory and gives the text of every file that would change; `applyPlan` writes them beside and renames
// them over, reads the result back with the strict load and puts the old bytes back when the read-back fails, then stamps the stored shape on each mirror (the last step). Nothing here takes a lock: the command (`kgMigrate.ts`) does.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { graphSettingsOf, GRAPH_FILENAME, type ProjectConfig } from '../../graphConfig';
import { STORED_SHAPE, shapeOfMirror, writeStoredShape } from '../../storedShape';
import { closeDb, loadRefusal, openDb, type Db } from '../db';
import { dumpText } from '../mirrorDump';
import { EMPTY_FILE_TEXT } from '../mirrorFiles';
import { checkLinkIntegrity } from '../linkIntegrity';
import { convertAllLinks, linkSnapshot, markRoots, rawTransform, reportParentless, reportPathDifferences, setFormerParents, type FormerParentReport, type LinksReport, type RootsReport, type StoredPaths } from './steps';

export interface MirrorShape { graphId: string; apeiron: string; shape: number }

/** The mirrors of the project that exist as directories, each with its stored shape (a directory with no document reads as the current one). */
export function mirrorShapes(project: ProjectConfig): MirrorShape[] {
  return graphSettingsOf(project).filter((s) => existsSync(s.directory)).map((s) => ({ graphId: s.graph, apeiron: s.directory, shape: shapeOfMirror(s.directory) }));
}

export interface FileChange { file: string; graph: string; kind: string; before: string | null; after: string }

export interface Plan {
  db: Db;
  contentDir: string;
  project: ProjectConfig;
  mirrors: MirrorShape[];
  documents: number;
  /** What the load warned of while it read the raw files (a container that lists a child another parent owns, and the like): the dump writes the repaired form. */
  loadWarnings: string[];
  storedPaths: StoredPaths;
  roots: RootsReport;
  links: LinksReport;
  formerParents: FormerParentReport;
  parentless: ReturnType<typeof reportParentless>;
  pathDifferences: ReturnType<typeof reportPathDifferences>;
  /** The files whose text changes. */
  changes: FileChange[];
  /** Dangling references and other findings of `checkLinkIntegrity` that the migrated graph holds, counted. */
  linkIntegrity: { discrepancies: number; deadIdTargets: number; nonIdForms: number };
  linkSnapshot: string[];
}

/** Reads the project's graphs raw and runs the steps in memory. Throws when the load did not read every document. */
export function planMigration(project: ProjectConfig): Plan {
  const contentDir = project.mirrors.find((m) => m.graphId === project.defaultGraph)!.apeiron;
  const storedPaths: StoredPaths = new Map();
  const opened = openDb(contentDir, graphSettingsOf(project), project.configPath, { transform: rawTransform(storedPaths) });
  const refusal = loadRefusal(opened.load, { limit: 20 });
  if (refusal !== undefined) { closeDb(opened.db); throw new Error(refusal); }
  const db = opened.db;
  const roots = markRoots(db, storedPaths);
  const links = convertAllLinks(db);
  const formerParents = setFormerParents(db, storedPaths);
  const parentless = reportParentless(db, storedPaths);
  const pathDifferences = reportPathDifferences(db, storedPaths);
  const changes: FileChange[] = [];
  for (const { graph, kind, file } of db.mapping) {
    const path = resolve(contentDir, file);
    const before = existsSync(path) ? readFileSync(path, 'utf-8') : null;
    const after = dumpText(db.engine, graph, kind);
    if (before === null && after === EMPTY_FILE_TEXT) continue;
    if (before !== after) changes.push({ file: path, graph, kind, before, after });
  }
  const integrity = checkLinkIntegrity(db);
  return {
    db, contentDir, project, mirrors: mirrorShapes(project), documents: opened.load.documents, loadWarnings: [...opened.load.warnings], storedPaths, roots, links, formerParents, parentless, pathDifferences, changes,
    linkIntegrity: { discrepancies: integrity.discrepancies.length, deadIdTargets: integrity.deadIdTargets.length, nonIdForms: integrity.nonIdForms.length },
    linkSnapshot: linkSnapshot(db),
  };
}

const temporaryOf = (file: string): string => `${file}.migrate-${process.pid}`;

/** Copies the files that will change, and every `aperas.graph.json`, under `dir/<graph id>/`. The directory must not exist or must be empty, and must not lie inside a mirror. */
export function backUp(plan: Plan, dir: string): string[] {
  const target = resolve(dir);
  for (const m of plan.mirrors) {
    const rel = relative(m.apeiron, target);
    if (rel === '' || !rel.startsWith('..')) throw new Error(`the backup directory ${target} is inside the mirror ${m.apeiron}`);
  }
  if (existsSync(target) && readdirSync(target).length > 0) throw new Error(`the backup directory ${target} is not empty`);
  const copied: string[] = [];
  const copy = (from: string, graph: string): void => {
    if (!existsSync(from)) return;
    const to = join(target, graph, basename(from));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    copied.push(to);
  };
  for (const c of plan.changes) copy(c.file, c.graph);
  for (const m of plan.mirrors) copy(join(m.apeiron, GRAPH_FILENAME), m.graphId);
  return copied;
}

export interface Applied { written: string[]; stamped: string[] }

/**
 * Writes the plan. Every changed file is written beside (`<file>.migrate-<pid>`) and then renamed over; the project is read back with the strict load (no transform) and its documents and links compared with the plan; then each mirror is stamped.
 * Any failure puts the old bytes back (a file that did not exist is removed, each `aperas.graph.json` is restored) and throws.
 */
export function applyPlan(plan: Plan): Applied {
  const originals = new Map<string, string | null>();
  for (const c of plan.changes) originals.set(c.file, c.before);
  const graphFiles = new Map<string, string | null>();
  for (const m of plan.mirrors) { const f = join(m.apeiron, GRAPH_FILENAME); graphFiles.set(f, existsSync(f) ? readFileSync(f, 'utf-8') : null); }
  const restore = (): void => {
    for (const [file, text] of [...originals, ...graphFiles]) {
      try {
        if (text === null) rmSync(file, { force: true });
        else { const t = temporaryOf(file); writeFileSync(t, text); renameSync(t, file); }
      } catch { /* a file that cannot be put back is named by the check after */ }
    }
  };
  const written: string[] = [];
  try {
    for (const c of plan.changes) { mkdirSync(dirname(c.file), { recursive: true }); writeFileSync(temporaryOf(c.file), c.after); }
    for (const c of plan.changes) { renameSync(temporaryOf(c.file), c.file); written.push(c.file); }
    readBack(plan);
    const stamped: string[] = [];
    for (const m of plan.mirrors) { writeStoredShape(m.apeiron); stamped.push(m.apeiron); }
    for (const m of plan.mirrors) if (shapeOfMirror(m.apeiron) !== STORED_SHAPE) throw new Error(`${m.apeiron} does not read as stored shape ${STORED_SHAPE} after the stamp`);
    return { written, stamped };
  } catch (error) {
    for (const c of plan.changes) rmSync(temporaryOf(c.file), { force: true });
    restore();
    throw new Error(`${(error as Error).message}; every file is put back as it was`);
  }
}

/** The strict read of the written files: every document built, none rejected, no stored `path`, the same documents and the same `Link` ids and targets as the plan. */
function readBack(plan: Plan): void {
  const opened = openDb(plan.contentDir, graphSettingsOf(plan.project), plan.project.configPath);
  try {
    const refusal = loadRefusal(opened.load, { limit: 20 });
    if (refusal !== undefined) throw new Error(`the written files do not load: ${refusal}`);
    if (opened.load.documents !== plan.documents) throw new Error(`the written files hold ${opened.load.documents} documents and the plan ${plan.documents}`);
    const after = linkSnapshot(opened.db);
    if (after.length !== plan.linkSnapshot.length || after.some((l, i) => l !== plan.linkSnapshot[i])) throw new Error('the Link records of the written files are not those of the plan');
  } finally {
    closeDb(opened.db);
  }
}
