/**
 * `aperas init` — bootstraps a brand-new graph in the caller's directory (`callerDirectory`): `aperas.config.json`, an
 * empty `Apeiron/` store, an `artifacts/` tree, the empty documents of the Coder and the Grapher
 * threads, a `.gitignore` for what the project generates, and, in a project with a local install, the `./aperas` wrapper. The store files are the
 * main graph's, from the mirror's mapping (`mirrorFiles.ts`): a fresh directory with none would
 * load as an empty graph all the same, but a directory that holds them says it was initialized.
 *
 * The config carries, besides `projectId`, `name` and `graphs`, six hint keys (`"//httpPort"`, `"//runtimeDir"`,
 * `"//threadSizeCap"`, `"//perfLog"`, `"//tombstoneGraceSeconds"` and `"//search"`): valid JSON that no reader looks at (`isHintKey`), which the user turns
 * on by renaming the key, because JSON has no comments.
 *
 * The thread documents, `coder.md` and `grapher.md` of the threads graph (`.threads/artifacts/coder.md` on disk, `.threads/coder.md` as the recipes of the skills address it), are made the way the shell
 * makes any document, offline: the root folder of the threads graph as `resolve --create-holder` makes it, the file with its root heading (`# Coder thread`) tracked and
 * ingested, the mirror of the threads graph (`.threads/Apeiron`) dumped. The threads graph is the implicit one (no record in `graphs`); the views graph, `.views`, is made by the service at its first flush.
 *
 * The `.gitignore` of the project directory gets the entries of what the project generates and a repository should not hold (`GITIGNORE_ENTRIES`) under one comment line: written when
 * there is none, else only the entries that are missing are added at its end, as whole lines, and no line is rewritten, reordered or removed.
 *
 * Non-destructive by design: refuses outright if `aperas.config.json` already exists here (this
 * directory is already a graph root), and never overwrites an existing `Apeiron/*.jsonld` file, a
 * thread document or the wrapper: each is skipped, and the screen says so.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, basename, relative } from 'node:path';
import { EMPTY_FILE_TEXT, fileNameOfKind, KINDS_OF_ROLE } from '@aperas/core/shell/mirrorFiles';
import { DEFAULT_SEARCH, DEFAULT_THREAD_SIZE_CAP, DEFAULT_TOMBSTONE_GRACE_SECONDS, SUGGESTED_HTTP_PORT, callerDirectory, defaultRuntimeDir, graphSettingsOf, readProjectConfig } from '@aperas/core/graphConfig';
import { isGraphName } from '@aperas/core/apeironNgn/graphName';
import { closeDb, openDb } from '@aperas/core/shell/db';
import { THREADS_ALIAS } from '@aperas/core/shell/address';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { makeRootFolder, resolveDeepPathDetail } from '@aperas/core/shell/resolveCreate';
import { ingestArtifact, trackArtifact } from '@aperas/core/shell/artifacts';
import { wantsHelp, printHelp } from './kgHelp';

/** The empty thread documents `init` makes: the path in the threads graph (under its artifacts root, `.threads/artifacts/`), and the root heading the document carries. */
export const THREAD_DOCUMENTS: ReadonlyArray<{ path: string; heading: string }> = [
  { path: 'coder.md', heading: '# Coder thread' },
  { path: 'grapher.md', heading: '# Grapher thread' },
];

/**
 * The text of the wrapper `./aperas` of a project with a local install: it finds the project root from its own location, records the caller's directory first (`APERAS_CWD` as the
 * caller set it, else the working directory the wrapper was called from), changes to the project root and `exec`s the local `aperas` with `APERAS_CWD` set for that exec only, through
 * `env`, so it is never exported into the caller's shell. It sets no other variable; the settings live in the config.
 */
export const WRAPPER_TEXT = `#!/bin/sh
ROOT_DIR=$(cd "$(dirname "$0")" && pwd)
here=$(pwd)
cd "$ROOT_DIR" && exec env APERAS_CWD="\${APERAS_CWD:-$here}" "$ROOT_DIR/node_modules/.bin/aperas" "$@"
`;

/** The entries `init` writes into the `.gitignore` of the project directory, each a whole line: the threads graph and the views graph of the project, and the mirror lock of the content mirror (its `.state/` holds nothing else). */
export const GITIGNORE_ENTRIES: readonly string[] = ['.threads/', '.views/', 'Apeiron/.state/'];
/** The comment line that heads the entries `init` adds to the `.gitignore`. */
export const GITIGNORE_COMMENT = '# Aperas: the threads and views graphs of the project, and the mirror lock the service keeps';

/** What `init` did, for the screen: the files it wrote and the files it left as they were, each with the reason. */
export interface InitReport {
  wrote: string[];
  skipped: Array<{ path: string; reason: string }>;
}

/** Runs `fn` with the console's `log` silenced: the shell's ingest functions narrate on the screen, which `init` says in its own words. */
function quietly<T>(fn: () => T): T {
  const log = console.log;
  console.log = () => {};
  try { return fn(); } finally { console.log = log; }
}

/**
 * Makes the thread documents that are not there yet: a document is skipped when its file exists or the threads graph holds a live artifact at its path. The graph is opened offline from the
 * mirrors the config just written in `root` names (the threads graph being the implicit one, `.threads/Apeiron` and `.threads/artifacts`), the holder chain under the threads graph's root folder is made, the file is
 * written with its root heading, tracked and ingested, and the files of the threads graph are dumped. Returns nothing; `report` tells what was done.
 */
function writeThreadDocuments(root: string, report: InitReport): void {
  const project = readProjectConfig(join(root, 'aperas.config.json'));
  const threads = project.threads;
  const artifactsDir = threads.artifacts!;
  const shown = (path: string): string => relative(root, join(artifactsDir, path));
  mkdirSync(threads.apeiron, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });
  for (const kind of KINDS_OF_ROLE.threads) {
    const path = join(threads.apeiron, fileNameOfKind(kind));
    if (existsSync(path)) { report.skipped.push({ path: relative(root, path), reason: 'already there' }); continue; } // never clobber real data
    writeFileSync(path, EMPTY_FILE_TEXT, 'utf-8');
    report.wrote.push(relative(root, path));
  }
  const pending = THREAD_DOCUMENTS.filter((doc) => {
    if (!existsSync(join(artifactsDir, doc.path))) return true;
    report.skipped.push({ path: shown(doc.path), reason: 'already there' });
    return false;
  });
  if (pending.length === 0) return;

  const mirror = project.mirrors.find((m) => m.graphId === project.defaultGraph)!;
  const { db, load } = openDb(mirror.apeiron, graphSettingsOf(project), project.configPath);
  try {
    if (load.errors.length > 0 || load.rejected.length > 0) throw new Error(`the Apeiron stores of ${project.configPath} cannot be loaded, so the thread documents are not made: ${[...load.errors.map((e) => e.message), ...load.rejected.map((r) => `rejected ${JSON.stringify(r)}`)].join('; ')}`);
    const graph = db.threadsGraph;
    quietly(() => {
      // The root folder of each graph is made when the graph has none: the threads graph's holds the thread documents, and the default graph's is the one a fresh project's `tree` starts from (the first ingest of a tree makes it the same way).
      for (const g of [db.defaultGraph, graph]) if (db.maps.liveAtPath('.', { graph: g, kind: 'FolderNode' }) === undefined) makeRootFolder(db, g);
      for (const doc of pending) {
        if (db.maps.liveAtPath(doc.path, { graph, kind: 'ArtifactNode' }) !== undefined) {
          report.skipped.push({ path: shown(doc.path), reason: 'the graph already holds it' });
          continue;
        }
        if (resolveDeepPathDetail(db, `${THREADS_ALIAS}/${doc.path}`, { createHolder: true }) === null) throw new Error(`the holder chain of ${THREADS_ALIAS}/${doc.path} could not be made`);
        writeFileSync(join(artifactsDir, doc.path), `${doc.heading}\n`, 'utf-8');
        trackArtifact(db, doc.path, graph);
        ingestArtifact(db, doc.path, false, false, graph);
        if (db.maps.liveAtPath(doc.path, { graph, kind: 'ArtifactNode' }) === undefined) throw new Error(`${THREADS_ALIAS}/${doc.path} is not in the graph after it was ingested`);
        report.wrote.push(shown(doc.path));
      }
    });
    dumpMirror(db.engine, root, db.mapping, (file) => file.graph === graph || (file.graph === db.defaultGraph && file.kind === 'FolderNode'));
  } finally {
    closeDb(db);
  }
}

/** Writes `./aperas` when the project has a local install (`node_modules/.bin/aperas`) and no `./aperas`; says which it skipped and why. */
function writeWrapper(root: string, report: InitReport): void {
  const wrapper = join(root, 'aperas');
  if (!existsSync(join(root, 'node_modules', '.bin', 'aperas'))) {
    report.skipped.push({ path: 'aperas', reason: 'no node_modules/.bin/aperas here, so there is no local install to call' });
    return;
  }
  if (existsSync(wrapper)) {
    report.skipped.push({ path: 'aperas', reason: 'already there' });
    return;
  }
  writeFileSync(wrapper, WRAPPER_TEXT, 'utf-8');
  chmodSync(wrapper, 0o755);
  report.wrote.push('aperas');
}

/**
 * Writes the `.gitignore` of the project directory `root`, or adds to it: with none, a file of the comment line and `GITIGNORE_ENTRIES`; with one, the entries it lacks (compared as whole
 * lines, a trailing carriage return ignored) at its end, after a newline if it does not end in one, under the comment line when that is not there. A file that holds them all is skipped.
 * No line of an existing file is rewritten, reordered or removed.
 */
export function writeGitignore(root: string, report: InitReport): void {
  const path = join(root, '.gitignore');
  const existing = existsSync(path) ? readFileSync(path, 'utf-8') : null;
  const lines = new Set((existing ?? '').split('\n').map((l) => l.replace(/\r$/, '')));
  const missing = GITIGNORE_ENTRIES.filter((entry) => !lines.has(entry));
  if (existing !== null && missing.length === 0) {
    report.skipped.push({ path: '.gitignore', reason: 'already holds all the entries' });
    return;
  }
  const added = [...(lines.has(GITIGNORE_COMMENT) ? [] : [GITIGNORE_COMMENT]), ...missing];
  const lead = existing === null || existing === '' || existing.endsWith('\n') ? '' : '\n';
  writeFileSync(path, `${existing ?? ''}${lead}${added.join('\n')}\n`, 'utf-8');
  report.wrote.push(existing === null ? '.gitignore' : `.gitignore (added ${missing.join(', ')})`);
}

/** A project id derived from a name: lowercase, every run of characters outside `a-z 0-9` one hyphen, the hyphens at the ends trimmed. Null when what is left is no valid id (empty, over 63 characters, or the reserved `id`). */
export function projectIdOfName(name: string): string | null {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return isGraphName(id) && id.length <= 63 ? id : null;
}

/** The config `init` writes: the project's id and name, its one mirror, then the hint keys with the values a project would start from. */
export function configOf(projectId: string, name: string): Record<string, unknown> {
  return {
    projectId,
    name,
    graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }],
    '//httpPort': SUGGESTED_HTTP_PORT,
    '//runtimeDir': defaultRuntimeDir(projectId).path,
    '//threadSizeCap': DEFAULT_THREAD_SIZE_CAP,
    '//perfLog': false,
    '//tombstoneGraceSeconds': DEFAULT_TOMBSTONE_GRACE_SECONDS,
    '//search': DEFAULT_SEARCH,
  };
}


export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: "Bootstrap a brand-new graph in the caller's directory (APERAS_CWD, else the working directory): aperas.config.json (with hint keys for the settings), an empty Apeiron/ store, an artifacts/ tree, the threads graph (.threads/Apeiron and .threads/artifacts) with the empty Coder and Grapher threads, a .gitignore with the entries for the threads and views graphs and the mirror lock, and the ./aperas wrapper where a local install exists (the wrapper hands the directory it was called from on as APERAS_CWD).",
      usage: 'aperas init [--name <name>] [--project-id <id>]',
      flags: [
        { name: '--name <name>', description: "Display name for this graph (aperas.config.json's \"name\" field). Defaults to the caller's directory's name." },
        { name: '--project-id <id>', description: "The identity of the project (aperas.config.json's \"projectId\" field), in the syntax of a domain name such as aperas.prj. Defaults to the name made lowercase with every run of other characters one hyphen." },
      ],
    });
    return;
  }

  const cwd = callerDirectory();
  const nameFlagIdx = rawArgs.indexOf('--name');
  const name = nameFlagIdx >= 0 ? rawArgs[nameFlagIdx + 1] : basename(cwd);
  if (nameFlagIdx >= 0 && !name) throw new Error('--name requires a value.');
  const idFlagIdx = rawArgs.indexOf('--project-id');
  if (idFlagIdx >= 0 && !rawArgs[idFlagIdx + 1]) throw new Error('--project-id requires a value.');
  const projectId = idFlagIdx >= 0 ? rawArgs[idFlagIdx + 1]! : projectIdOfName(name!);
  if (projectId === null || !isGraphName(projectId)) {
    throw new Error(`${idFlagIdx >= 0 ? `--project-id ${JSON.stringify(projectId)}` : `The name ${JSON.stringify(name)}`} gives no valid project id (a domain name such as aperas.prj: lowercase labels of letters, digits and hyphens joined by dots; not "id"); pass one with --project-id <id>. Nothing was written.`);
  }

  const configPath = join(cwd, 'aperas.config.json');
  if (existsSync(configPath)) {
    throw new Error(`${configPath} already exists — this directory is already a graph root; nothing was written.`);
  }

  const report: InitReport = { wrote: [], skipped: [] };
  const apeironDir = join(cwd, 'Apeiron');
  const artifactsDir = join(cwd, 'artifacts');
  mkdirSync(apeironDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });

  for (const kind of KINDS_OF_ROLE.default) {
    const path = join(apeironDir, fileNameOfKind(kind));
    const shown = join('Apeiron', fileNameOfKind(kind));
    if (existsSync(path)) { report.skipped.push({ path: shown, reason: 'already there' }); continue; } // never clobber real data
    writeFileSync(path, EMPTY_FILE_TEXT, 'utf-8');
    report.wrote.push(shown);
  }

  writeFileSync(configPath, JSON.stringify(configOf(projectId, name!), null, 2) + '\n', 'utf-8');
  report.wrote.unshift('aperas.config.json');

  writeThreadDocuments(cwd, report);
  writeGitignore(cwd, report);
  writeWrapper(cwd, report);

  for (const path of report.wrote) console.log(`[aperas init] Wrote ${path}`);
  for (const { path, reason } of report.skipped) console.log(`[aperas init] Skipped ${path}: ${reason}`);
  console.log(`[aperas init] Project "${name}" (${projectId}) ready, configured by ${configPath} — run 'aperas serve' to open it, or 'aperas track'/'aperas ingest' to bring in existing Markdown. The settings in aperas.config.json that begin with // are suggestions: rename a key (drop the //) to turn it on.`);
}

if (process.argv[1]?.endsWith('kgInit.ts')) {
  main().catch((err) => {
    console.error('[aperas init] Failed:', err.message || err);
    process.exit(1);
  });
}
