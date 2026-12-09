// A scratch project of two content mirrors (design/packaging.md, "Examples of the configs": the project of two mirrors): the default graph `aperas.kg` and `notes.kg`, each with its own `aperas.graph.json`,
// its Apeiron directory and its artifacts directory, written under a scratch root, and a config that names both. Each mirror holds the same small tree on purpose, a root folder `.`, a folder `design`
// and an artifact `design/x.md` with a heading and a paragraph, so that the path both mirrors hold is the case under test; the second mirror holds one more artifact, `design/notes.kg-only.md`. The ids are distinct, as the engine needs.
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { newDb, type Db } from '@aperas/core/shell/db';
import { idOf } from './mirrorFixture.ts';

/** The ids of the small tree of one mirror. */
export interface MirrorTree {
  graph: string;
  root: string;
  folder: string;
  artifact: string;
  heading: string;
  paragraph: string;
  /** A second artifact, `design/<graph>-only.md`, that only the mirror it is in holds: its path is on the disk of no other mirror. Absent when `extra` was not asked for. */
  only?: string;
}

/** Builds the small tree in `graph` of `db` with ids from `base` up (distinct bases give distinct ids), straight in the engine. */
export function buildTree(db: Db, graph: string, base: number, extra = false): MirrorTree {
  const tree: MirrorTree = {
    graph,
    root: idOf('FolderNode', base),
    folder: idOf('FolderNode', base + 1),
    artifact: idOf('ArtifactNode', base + 2),
    heading: idOf('BlockNode', base + 3),
    paragraph: idOf('BlockNode', base + 4),
    ...(extra ? { only: idOf('ArtifactNode', base + 5) } : {}),
  };
  const e = db.engine;
  e.build(graph, { id: tree.root, kind: 'FolderNode', fields: { title: 'root', root: true, children: [tree.folder] } });
  e.build(graph, { id: tree.folder, kind: 'FolderNode', fields: { title: 'design', parent: tree.root, children: [tree.artifact, ...(tree.only ? [tree.only] : [])] } });
  e.build(graph, { id: tree.artifact, kind: 'ArtifactNode', fields: { title: 'x.md', parent: tree.folder, children: [tree.heading] } });
  if (tree.only) e.build(graph, { id: tree.only, kind: 'ArtifactNode', fields: { title: `${graph}-only.md`, parent: tree.folder, children: [] } });
  e.build(graph, { id: tree.heading, kind: 'BlockNode', fields: { title: 'Intro', parent: tree.artifact, type: 'heading', children: [tree.paragraph] } });
  e.build(graph, { id: tree.paragraph, kind: 'BlockNode', fields: { title: 'Hello', text: `Hello from ${graph}.`, parent: tree.heading, type: 'paragraph', children: [] } });
  return tree;
}

export interface TwoMirrors {
  /** The scratch project: the directory of its `aperas.config.json`. */
  root: string;
  configPath: string;
  /** The default graph and the other one: their ids, and the trees written to their files. */
  main: MirrorTree;
  notes: MirrorTree;
  /** The directories of the two mirrors (absolute). */
  mainApeiron: string;
  notesApeiron: string;
  mainArtifacts: string;
  notesArtifacts: string;
  cleanup: () => void;
}

export const MAIN_ID = 'aperas.kg';
export const NOTES_ID = 'notes.kg';

/**
 * Writes a project of two mirrors under a fresh scratch directory: `Apeiron/` + `artifacts/` for `aperas.kg` (the default graph) and `Notes/Apeiron` + `Notes/artifacts` for `notes.kg` (every `notesFlushMs`),
 * the files of both dumped from one `Db`, each `aperas.graph.json`, and the config (`extra` adds keys to it: `httpPort`, `runtimeDir`). Sets nothing in the environment.
 */
export function makeTwoMirrors(options: { notesFlushMs?: number; extra?: Record<string, unknown> } = {}): TwoMirrors {
  const root = mkdtempSync(join(tmpdir(), 'aperas-two-'));
  const db = newDb([{ graph: MAIN_ID, directory: 'Apeiron' }, { graph: NOTES_ID, directory: 'Notes/Apeiron' }]);
  const main = buildTree(db, MAIN_ID, 100);
  const notes = buildTree(db, NOTES_ID, 200, true);
  mkdirSync(join(root, 'Notes', 'Apeiron'), { recursive: true });
  mkdirSync(join(root, 'artifacts', 'design'), { recursive: true });
  mkdirSync(join(root, 'Notes', 'artifacts', 'design'), { recursive: true });
  dumpMirror(db.engine, root, db.mapping);
  writeFileSync(join(root, 'Apeiron', 'aperas.graph.json'), JSON.stringify({ graphId: MAIN_ID, storedShape: STORED_SHAPE }));
  writeFileSync(join(root, 'Notes', 'Apeiron', 'aperas.graph.json'), JSON.stringify({ graphId: NOTES_ID, storedShape: STORED_SHAPE }));
  const configPath = join(root, 'aperas.config.json');
  const config = {
    projectId: 'scratch.test',
    name: 'Scratch of two',
    default: MAIN_ID,
    graphs: [
      { apeiron: 'Apeiron', artifacts: 'artifacts' },
      { apeiron: 'Notes/Apeiron', artifacts: 'Notes/artifacts', ...(options.notesFlushMs === undefined ? {} : { flushIntervalMs: options.notesFlushMs }) },
    ],
    ...(options.extra ?? {}),
  };
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  return {
    root, configPath, main, notes,
    mainApeiron: join(root, 'Apeiron'), notesApeiron: join(root, 'Notes', 'Apeiron'),
    mainArtifacts: join(root, 'artifacts'), notesArtifacts: join(root, 'Notes', 'artifacts'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
