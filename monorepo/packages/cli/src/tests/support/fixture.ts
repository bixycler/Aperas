import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveProjectConfig } from '@aperas/core/graphConfig';
import { newDb, type Db } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import type { GraphPair } from '../../service/serviceProtocol';

/** The checkout's own graph (`<repo>/AperasKG`, the real mirror). Exported for `makeCorpusCopy`, which only reads it. */
export const REAL_GRAPH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../AperasKG');

const isInside = (path: string, dir: string): boolean => {
  const rel = relative(dir, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};
const real = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));

/** Throws when `path` is, or lies inside, the real mirror (`AperasKG`), however it is spelled. */
export function assertNotRealMirror(path: string): void {
  const graph = real(REAL_GRAPH);
  if (isInside(real(path), graph) || isInside(resolve(path), REAL_GRAPH)) {
    throw new Error(`Refusing to use ${path}: it is the real mirror (${graph}). Tests use scratch roots only.`);
  }
}

/** The id every scratch project has unless a case gives another. */
export const SCRATCH_PROJECT_ID = 'scratch.test';

/**
 * Writes the `aperas.config.json` of a scratch project in `root`: the `projectId` (`SCRATCH_PROJECT_ID`), the one mirror `Apeiron/` + `artifacts/` and whatever `extra` adds (the settings
 * of a service, `threadSizeCap`, `default`). `flushIntervalMs` goes into the mirror's record. Written over: a case that wants another interval or another setting calls it again.
 * Returns the path of the config.
 */
export function writeScratchConfig(root: string, extra: Record<string, unknown> = {}, flushIntervalMs?: number): string {
  const path = join(root, 'aperas.config.json');
  const config = {
    projectId: SCRATCH_PROJECT_ID,
    name: 'Scratch',
    graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts', ...(flushIntervalMs === undefined ? {} : { flushIntervalMs }) }],
    ...extra,
  };
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  return path;
}

/** The pairs a scratch project has when it lists one content mirror (`apeiron`, `artifacts`) and has the implicit project graphs beside its config in `dir`: the content mirror, the threads graph, the views graph, in the order of the shell. */
export function projectPairs(dir: string, apeiron: string, artifacts: string): GraphPair[] {
  return [{ apeiron, artifacts }, { apeiron: join(dir, '.threads', 'Apeiron'), artifacts: join(dir, '.threads', 'artifacts') }, { apeiron: join(dir, '.views'), artifacts: '' }];
}

export interface FixtureStore {
  /** The handle: the engine, the maps and the three graphs, empty. Its mapping has relative directories (`Apeiron/`, `.threads/Apeiron/`, `.views/`), so `dumpMirror(fx.store.engine, anyRoot, fx.store.mapping)` writes a mirror under any root. */
  store: Db;
  /** The scratch project: the directory holding its `aperas.config.json`, `Apeiron/` and `artifacts/`. */
  root: string;
  /** The config of the scratch project (`writeScratchConfig` writes it again). */
  configPath: string;
  apeironRoot: string;
  artifactsRoot: string;
  /** The kind files and the projection of the threads graph (the implicit one, `.threads/` beside the config), and the folder of the views graph (`.views/`). */
  threadsApeiron: string;
  threadsArtifacts: string;
  viewsRoot: string;
  /** The pairs of the scratch project, in the order of the shell (`projectPairs`). */
  pairs: GraphPair[];
  demoDir: string;
  /** Removes the scratch directory and puts `APERAS_CWD` back as it was; safe to call twice. */
  cleanup: () => void;
}

/**
 * A tiny, empty, well-formed handle in a scratch project of its own: a directory with an `aperas.config.json` (`writeScratchConfig`), `Apeiron/` and `artifacts/`. `APERAS_CWD` is set to it
 * for this process only (every test file is its own process) and put back by `cleanup()`, which also runs on process exit, so that the code under test finds this config and no other. Refuses to
 * run when the project, its roots or the config the code resolves is the real mirror, or outside the scratch directory. A test gets its store and its roots from the return value and calls
 * `cleanup` in `after`.
 */
export function makeFixtureStore(demoDir = 'demo'): FixtureStore {
  const root = mkdtempSync(join(tmpdir(), 'aperas-test-'));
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
    const configPath = writeScratchConfig(root);
    process.env.APERAS_CWD = root;
    // What the code under test will resolve must be the scratch project, not the real one.
    const project = resolveProjectConfig();
    if (project.configPath !== configPath) throw new Error(`Refusing to run: the code resolves the config ${project.configPath}, not the scratch ${configPath}.`);
    for (const [name, resolved] of [['Apeiron', project.mirrors[0]!.apeiron], ['artifacts', project.mirrors[0]!.artifacts ?? '']] as const) {
      assertNotRealMirror(resolved);
      if (!isInside(real(resolved), real(root))) throw new Error(`Refusing to run: the ${name} root resolves to ${resolved}, outside the scratch directory ${root}.`);
    }
    const store = newDb();
    dumpMirror(store.engine, root, store.mapping); // an empty but well-formed Apeiron directory
    mkdirSync(join(artifactsRoot, demoDir), { recursive: true });
    process.once('exit', cleanup);
    return { store, root, configPath, apeironRoot, artifactsRoot, threadsApeiron: join(root, '.threads', 'Apeiron'), threadsArtifacts: join(root, '.threads', 'artifacts'), viewsRoot: join(root, '.views'), pairs: projectPairs(root, apeironRoot, artifactsRoot), demoDir, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}
