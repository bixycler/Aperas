// A scratch project in the older layout of its threads and views, for the tests of `scripts/migrate-project-graphs.py` and of the refusal to start (planning/core.md, Batch 17 step 3b, B2b): the threads graph
// in `Apeiron/.state/` of the content mirror (`ArtifactNode`, `FolderNode`, `BlockNode` with the stored path `.threads/coder.md` and the `.threads` folder, holder, as the folder of the mirror's root folder), the
// views in `Apeiron/.state/TreeView.jsonld`, the projections in `artifacts/.threads/`, the older mirror lock, and the main graph's root folder listing the `.threads` folder. The documents are the fixture of
// `mirrorFixture.ts` where it has them (the main graph, its cross link into the threads graph, the views), so that the new engine loads the result of the migration without a word. Scratch roots only.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { documentsText } from '@aperas/core/shell/mirrorFiles';
import { A_THREAD, B_THREAD, F_ROOT, F_THREADS, fixtureDocs, idOf, inFormat } from './mirrorFixture.ts';
import { SCRATCH_PROJECT_ID, assertNotRealMirror } from './fixture.ts';

export type Doc = Record<string, any>;

export const A_GRAPHER = idOf('ArtifactNode', 200);
export const A_NESTED = idOf('ArtifactNode', 201);
export const F_NESTED = idOf('FolderNode', 202);
const B = (n: number): string => idOf('BlockNode', 210 + n);

const CODER_MD = '# Coder thread\n\n## Topic\n\n### Task\n\n- **Ask**: build it\n- **Report**: built\n';
const GRAPHER_MD = '# Grapher thread\n';
const NESTED_MD = '# Archive\n';
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const STAMPS = { lastTrackedAt: '2026-10-17T00:00:00.000Z', lastIngestedAt: '2026-10-17T00:00:01.000Z' };

export interface OldFormOptions {
  /** A folder below `.threads` with a document in it (`.threads/old/archive.md`). */
  nested?: boolean;
  /** The older lock beside the mirror: `pid` names a process (the older form, `{ pid, runDir, httpPort, version, apeironRoot }`), `runDir` the form `{ runDir }` alone. */
  lock?: { pid: number; runDir?: string } | { runDir: string };
  /** The project's `.gitignore` text before the migration; none when absent. */
  gitignore?: string;
  /** Other keys for the config (`httpPort`, `runtimeDir`). */
  config?: Record<string, unknown>;
}

/** The documents of the threads graph in the form after the migration (stored paths without the prefix, the root folder), by kind. */
export function newFormThreads(options: OldFormOptions = {}): Record<'ArtifactNode' | 'FolderNode' | 'BlockNode', Doc[]> {
  // The documents of the older form carry the stored `path`, which the schema no longer declares: it is put back where the Format listed it (after `children` of an artifact, after `parent` of a folder, after `title` of a root folder, which has no parent).
  const doc = (kind: string, id: string, fields: Doc): Doc => {
    const { path, ...rest } = fields;
    const base = inFormat(kind, id, rest);
    if (path === undefined) return base;
    const after = kind === 'ArtifactNode' ? 'children' : 'parent' in base ? 'parent' : 'title';
    const out: Doc = {};
    let placed = false;
    for (const [k, v] of Object.entries(base)) { out[k] = v; if (k === after) { out.path = path; placed = true; } }
    if (!placed) out.path = path;
    return out;
  };
  const file = (id: string, title: string, children: string[], path: string, parent: string, text: string): Doc =>
    doc('ArtifactNode', id, { title, parent, children, path, fileHash: sha(text), ingestedHash: sha(text), ...STAMPS });
  const artifacts = [file(A_THREAD, 'coder.md', [B_THREAD], 'coder.md', F_THREADS, CODER_MD), file(A_GRAPHER, 'grapher.md', [B(10)], 'grapher.md', F_THREADS, GRAPHER_MD)];
  const rootChildren = [A_THREAD, A_GRAPHER];
  const folders = [doc('FolderNode', F_THREADS, { title: 'Artifacts', path: '.', root: true, children: rootChildren })];
  const blocks = [
    doc('BlockNode', B_THREAD, { title: '# Coder thread', parent: A_THREAD, type: 'heading', children: [B(1)] }),
    doc('BlockNode', B(1), { title: '## Topic', parent: B_THREAD, type: 'heading', children: [B(2)] }),
    doc('BlockNode', B(2), { title: '### Task', parent: B(1), type: 'heading', children: [B(3), B(4)] }),
    doc('BlockNode', B(3), { title: '**Ask**', text: '**Ask**: build it', parent: B(2), type: 'listItem', children: [] }),
    doc('BlockNode', B(4), { title: '**Report**', text: '**Report**: built', parent: B(2), type: 'listItem', children: [] }),
    doc('BlockNode', B(10), { title: '# Grapher thread', parent: A_GRAPHER, type: 'heading', children: [] }),
  ];
  if (options.nested) {
    rootChildren.push(F_NESTED);
    folders.push(doc('FolderNode', F_NESTED, { title: 'old', parent: F_THREADS, path: 'old', children: [A_NESTED] }));
    artifacts.push(file(A_NESTED, 'archive.md', [B(20)], 'old/archive.md', F_NESTED, NESTED_MD));
    blocks.push(doc('BlockNode', B(20), { title: '# Archive', parent: A_NESTED, type: 'heading', children: [] }));
  }
  const byId = (a: Doc, b: Doc): number => (a['@id'] < b['@id'] ? -1 : 1);
  return { ArtifactNode: artifacts.sort(byId), FolderNode: folders.sort(byId), BlockNode: blocks.sort(byId) };
}

/** The same documents as the older code stored them: paths with the prefix `.threads/`, the `.threads` folder (holder, parent the root folder of the main graph) in place of the root folder. */
export function oldFormThreads(options: OldFormOptions = {}): Record<'ArtifactNode' | 'FolderNode' | 'BlockNode', Doc[]> {
  const n = newFormThreads(options);
  const artifacts = n.ArtifactNode.map((a) => ({ ...a, path: `.threads/${a.path}` }));
  const folders = n.FolderNode.map((f) => (f['@id'] === F_THREADS
    ? { '@id': F_THREADS, '@type': 'FolderNode', holder: true, title: '.threads', parent: F_ROOT, path: '.threads', children: f.children }
    : { ...f, path: `.threads/${f.path}` }));
  return { ArtifactNode: artifacts, FolderNode: folders, BlockNode: n.BlockNode };
}

/** The projections of the threads graph, by path. */
export function projectionsOf(options: OldFormOptions = {}): Record<string, string> {
  return { 'coder.md': CODER_MD, 'grapher.md': GRAPHER_MD, ...(options.nested ? { 'old/archive.md': NESTED_MD } : {}) };
}

/** The files of the project in the older layout, relative to the project directory, with their text. */
export function oldFormFiles(options: OldFormOptions = {}): Record<string, string> {
  const main = fixtureDocs();
  const old = oldFormThreads(options);
  const rootFolder = (main['Apeiron/FolderNode.jsonld'] as Doc[]).map((f) => (f['@id'] === F_ROOT ? { ...f, children: [...f.children, F_THREADS] } : f));
  const views = main['.views/TreeView.jsonld']!;
  const files: Record<string, string> = {};
  for (const name of ['ArtifactNode', 'BlockNode', 'Profile']) files[`Apeiron/${name}.jsonld`] = documentsText(main[`Apeiron/${name}.jsonld`]!);
  files['Apeiron/FolderNode.jsonld'] = documentsText(rootFolder);
  for (const kind of ['ArtifactNode', 'FolderNode', 'BlockNode'] as const) files[`Apeiron/.state/${kind}.jsonld`] = documentsText(old[kind]);
  files['Apeiron/.state/TreeView.jsonld'] = documentsText(views);
  for (const [path, text] of Object.entries(projectionsOf(options))) files[`artifacts/.threads/${path}`] = text;
  files['artifacts/docs/design.md'] = '# Design\n';
  if (options.lock) files['Apeiron/.state/service.lock'] = JSON.stringify('pid' in options.lock
    ? { pid: options.lock.pid, runDir: options.lock.runDir ?? '/nonexistent/run', httpPort: 2736, version: '0.2.0', apeironRoot: 'x' }
    : { runDir: options.lock.runDir });
  if (options.gitignore !== undefined) files['.gitignore'] = options.gitignore;
  files['aperas.config.json'] = JSON.stringify({ projectId: SCRATCH_PROJECT_ID, name: 'Scratch', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...(options.config ?? {}) }, null, 2) + '\n';
  return files;
}

/** Writes the files of `oldFormFiles` under `root`. */
export function writeOldFormProject(root: string, options: OldFormOptions = {}): Record<string, string> {
  assertNotRealMirror(root);
  const files = oldFormFiles(options);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return files;
}

/** A new scratch directory under the system's temporary directory. */
export function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  assertNotRealMirror(dir);
  return dir;
}

/** A project directory beside a mirror that the project reaches through a symlink (`<project>/Graph -> <mirror dir>`), as the real project reaches its graph; the config names `Graph/Apeiron` and `Graph/artifacts`. */
export function writeSymlinkedProject(project: string, mirror: string, options: OldFormOptions = {}): void {
  assertNotRealMirror(project);
  assertNotRealMirror(mirror);
  const files = oldFormFiles(options);
  for (const [file, text] of Object.entries(files)) {
    const at = file === 'aperas.config.json' || file === '.gitignore' ? join(project, file) : join(mirror, file);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
  }
  symlinkSync(mirror, join(project, 'Graph'));
  writeFileSync(join(project, 'aperas.config.json'), JSON.stringify({ projectId: SCRATCH_PROJECT_ID, name: 'Scratch', graphs: [{ apeiron: 'Graph/Apeiron', artifacts: 'Graph/artifacts' }], ...(options.config ?? {}) }, null, 2) + '\n');
}

/** Every file and directory under `dir` (a symbolic link as its target) with its text: what a run that must change nothing leaves as it was. `skip` names top-level entries to leave out. */
export function manifestOf(dir: string, skip: readonly string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string, rel: string): void => {
    const st = lstatSync(at);
    if (st.isSymbolicLink()) { out[rel] = `-> ${readlinkSync(at)}`; return; }
    if (st.isDirectory()) { out[rel + '/'] = ''; for (const n of readdirSync(at).sort()) if (rel !== '' || !skip.includes(n)) walk(join(at, n), rel === '' ? n : `${rel}/${n}`); return; }
    out[rel] = readFileSync(at, 'utf8');
  };
  walk(dir, '');
  return out;
}

/** The paths on which two manifests differ. */
export function changedPaths(before: Record<string, string>, after: Record<string, string>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
}
