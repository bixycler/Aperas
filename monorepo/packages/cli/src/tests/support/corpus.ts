// A copy of the real mirror for the corpus checks. The corpus checks need the real data's size and shape for
// their meaning, so they read the real `Apeiron/` directory once, into scratch roots, and work on the copy:
// nothing in a test reads or writes the real mirror in place, and `makeFixtureStore` keeps refusing the real
// roots. The copy is the mirror as it is on disk, which lags the service's memory by up to its flush interval.
// The copy is migrated by the six rules of `scripts/migrate-mirror.py` (run on the copy, never on the real mirror): the load of the engine
// cannot read a mirror that has not been migrated. The real mirror keeps the threads graph and the views in `Apeiron/.state/` until the switch, so the copy is then moved to the layout of the project graphs by
// `scripts/migrate-project-graphs.py` (run on the copy, which is a scratch project with a config of its own, a run directory in the scratch root and a port that nothing binds), and the handle is opened on that project's graphs.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { graphSettingsOf, readProjectConfig } from '@aperas/core/graphConfig';
import { openDb, type Db } from '@aperas/core/shell/db';
import type { LoadResult } from '@aperas/core/shell/mirrorLoad';
import { REAL_GRAPH, assertNotRealMirror, writeScratchConfig } from './fixture.ts';

const MIGRATE = resolve(import.meta.dirname, '../../../../../scripts/migrate-mirror.py');
const MIGRATE_PROJECT = resolve(import.meta.dirname, '../../../../../scripts/migrate-project-graphs.py');

export interface CorpusCopy {
  /** The migrated copy, loaded: the whole mirror in a handle. */
  store: Db;
  /** The result of the load: documents and embedded entries built, and what it rejected or refused. */
  load: LoadResult;
  /** The records built: the documents and the embedded entries. */
  recordCount: number;
  documentCount: number;
  danglingRefs: string[];
  /** The scratch project: the directory holding the copy's `Apeiron/`, an empty `artifacts/` and the `aperas.config.json` that names them. */
  root: string;
  apeironRoot: string;
  artifactsRoot: string;
  /** The real mirror's `Apeiron/` directory the copy was made from (read only). */
  sourceApeironRoot: string;
  /** Removes the scratch directory and puts `APERAS_CWD` back as it was; safe to call twice. */
  cleanup: () => void;
}

/**
 * Copies the real `Apeiron/` (content mirror and `.state/`) into a fresh scratch directory, migrates the copy (the rules of the mirror, then the project graphs), writes the config of a scratch project
 * over the copy and an empty artifacts directory, sets `APERAS_CWD` to it for this process
 * only, and loads the copy. The real files are only read. `source` is the `Apeiron/` directory to copy, the real one unless a test of the helper names a scratch one. `cleanup()` removes the scratch directory and
 * also runs on process exit. Refuses to run when a scratch root would be inside the real mirror.
 */
export function makeCorpusCopy(source: string = join(REAL_GRAPH, 'Apeiron')): CorpusCopy {
  const sourceApeironRoot = source;
  if (!existsSync(sourceApeironRoot)) throw new Error(`No real mirror to copy: ${sourceApeironRoot} does not exist.`);
  const root = mkdtempSync(join(tmpdir(), 'aperas-corpus-'));
  const apeironRoot = join(root, 'Apeiron');
  const artifactsRoot = join(root, 'artifacts');
  const savedCwd = process.env.APERAS_CWD;
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    if (savedCwd === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = savedCwd;
    rmSync(root, { recursive: true, force: true });
  };
  try {
    assertNotRealMirror(root);
    assertNotRealMirror(apeironRoot);
    assertNotRealMirror(artifactsRoot);
    cpSync(sourceApeironRoot, apeironRoot, { recursive: true, dereference: true });
    const migrated = spawnSync('python3', [MIGRATE, root, '--rules', '123456'], { encoding: 'utf8' });
    if (migrated.status !== 0) throw new Error(`migrate-mirror.py exited ${migrated.status}: ${migrated.stdout}${migrated.stderr}`);
    mkdirSync(artifactsRoot, { recursive: true });
    const configPath = writeScratchConfig(root, { runtimeDir: join(root, 'run', 'aperas'), httpPort: 40_000 + (process.pid % 20_000) });
    const moved = spawnSync('python3', [MIGRATE_PROJECT, root, '--apply'], { encoding: 'utf8' });
    if (moved.status !== 0) throw new Error(`migrate-project-graphs.py exited ${moved.status}: ${moved.stdout}${moved.stderr}`);
    process.env.APERAS_CWD = root;
    const project = readProjectConfig(configPath);
    const { db, load } = openDb(apeironRoot, graphSettingsOf(project), configPath);
    process.once('exit', cleanup);
    return { store: db, load, recordCount: load.documents + load.embedded, documentCount: load.documents, danglingRefs: [...load.dangling], root, apeironRoot, artifactsRoot, sourceApeironRoot, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}
