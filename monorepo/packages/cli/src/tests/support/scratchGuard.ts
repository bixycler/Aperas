// The guard of a bench or scratch-driver script (issues/core.md, "A bench run reached the real service"): the first call such a script makes. It binds the script to its scratch project
// in the process itself, never in the shell that runs it: it sets `APERAS_CWD`, `XDG_CACHE_HOME` and `APERAS_RUNTIME_DIR` (and `APERAS_HTTP_PORT` when given) in `process.env`, so every client
// call of the script and every process it spawns resolves the scratch project whatever the calling shell exported. Then it resolves the project the way the CLI does and refuses, by throwing,
// unless the project found is the scratch one and shares nothing with the project of the checkout this file sits in: not its config, not its `projectId`, not a mirror directory, not its run
// directory and not its port.
//
//   import { bindScratchProject } from '<checkout>/monorepo/packages/cli/src/tests/support/scratchGuard.ts';
//   const scratch = bindScratchProject('/tmp/.../scratch');   // before any import or call that reaches a service
import { realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import {
  CALLER_DIRECTORY_ENV, DEFAULT_HTTP_PORT, HTTP_PORT_ENV, RUNTIME_DIR_ENV, defaultRuntimeDir, findConfigFile, readProjectConfig, resolveProjectConfig, resolveServiceSettings,
  type ProjectConfig,
} from '@aperas/core/graphConfig';

/** What a bound script runs against: the scratch project and the directories and port the guard set. */
export interface ScratchProject {
  dir: string;
  configPath: string;
  projectId: string;
  cacheDir: string;
  runtimeDir: string;
  httpPort: number;
}

export interface ScratchOptions {
  /** The `XDG_CACHE_HOME` of the script (the performance account goes under it); default `<dir>/.cache`. */
  cacheDir?: string;
  /** The run directory of the scratch service (`APERAS_RUNTIME_DIR`); default `<dir>/.run`. */
  runtimeDir?: string;
  /** The port of the scratch service (`APERAS_HTTP_PORT`); default: the scratch config's `httpPort`, which then must be set. */
  httpPort?: number;
  /** The `projectId` the scratch config must carry, when the script knows it. */
  projectId?: string;
  /** The config of the project to keep away from; default: the one the walk-up finds from this file, the checkout's. For the guard's own test. */
  protectedConfig?: string;
}

/** A refusal of the guard: the script must stop before it reaches any service. */
export class ScratchGuardError extends Error {
  constructor(reason: string) {
    super(`scratch guard: refusing to run: ${reason}`);
    this.name = 'ScratchGuardError';
  }
}

const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };
const mirrorDirs = (config: ProjectConfig): string[] => [...config.mirrors, config.threads, config.views].map((m) => real(m.apeiron));
const inside = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + sep);

/**
 * Binds the process to the scratch project in `dir` and checks it. Sets the variables first, then resolves the project from them as the CLI would, and throws `ScratchGuardError` when
 * the config the walk-up finds is not `dir`'s own, or when it shares its config, `projectId`, a mirror, its run directory or its port with the protected project (the checkout's).
 */
export function bindScratchProject(dir: string, options: ScratchOptions = {}): ScratchProject {
  const scratchDir = real(dir);
  const cacheDir = resolve(options.cacheDir ?? join(scratchDir, '.cache'));
  const runtimeDir = resolve(options.runtimeDir ?? join(scratchDir, '.run'));
  process.env[CALLER_DIRECTORY_ENV] = scratchDir;
  process.env.XDG_CACHE_HOME = cacheDir;
  process.env[RUNTIME_DIR_ENV] = runtimeDir;
  if (options.httpPort !== undefined) process.env[HTTP_PORT_ENV] = String(options.httpPort);
  else delete process.env[HTTP_PORT_ENV];

  let config: ProjectConfig;
  try { config = resolveProjectConfig(); } catch (error) { throw new ScratchGuardError(`no scratch project at ${scratchDir}: ${(error as Error).message}`); }
  if (real(config.projectDir) !== scratchDir) throw new ScratchGuardError(`the walk-up from ${scratchDir} found ${config.configPath}, not a config of the scratch directory itself`);
  if (options.projectId !== undefined && config.projectId !== options.projectId) throw new ScratchGuardError(`${config.configPath} has projectId ${config.projectId}, not the expected ${options.projectId}`);
  const settings = resolveServiceSettings();
  if (options.httpPort === undefined && config.httpPort === undefined) throw new ScratchGuardError(`${config.configPath} sets no httpPort and none was given, so the scratch service would take the default port ${DEFAULT_HTTP_PORT}`);

  const protectedPath = options.protectedConfig ?? findConfigFile(import.meta.dirname);
  if (protectedPath !== null) {
    const guarded = readProjectConfig(protectedPath);
    if (real(config.configPath) === real(guarded.configPath)) throw new ScratchGuardError(`the project found is the checkout's own (${guarded.configPath})`);
    if (config.projectId === guarded.projectId) throw new ScratchGuardError(`the scratch config ${config.configPath} has the projectId of the checkout's project (${guarded.projectId}); give the copy a projectId of its own`);
    const guardedMirrors = mirrorDirs(guarded);
    for (const mirror of mirrorDirs(config)) {
      const shared = guardedMirrors.find((g) => inside(mirror, g) || inside(g, mirror));
      if (shared !== undefined) throw new ScratchGuardError(`the scratch mirror ${mirror} is or overlaps the checkout's mirror ${shared}`);
    }
    const guardedRun = real(guarded.runtimeDir ?? defaultRuntimeDir(guarded.projectId).path);
    if (real(settings.runtimeDir.value) === guardedRun) throw new ScratchGuardError(`the scratch run directory is the checkout's (${guardedRun})`);
    const guardedPort = guarded.httpPort ?? DEFAULT_HTTP_PORT;
    if (settings.httpPort.value === guardedPort) throw new ScratchGuardError(`the scratch port ${guardedPort} is the checkout's`);
  }
  return { dir: scratchDir, configPath: config.configPath, projectId: config.projectId, cacheDir, runtimeDir: settings.runtimeDir.value, httpPort: settings.httpPort.value };
}
