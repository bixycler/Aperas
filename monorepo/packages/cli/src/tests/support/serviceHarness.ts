// The isolation and the lifecycle of the ApeironNgn service for the tests of the group `service/` (planning/core.md, Batch 11, step 10 for step 8).
//
// A test file gets a fixture store (`makeFixtureStore`: a scratch project with its `aperas.config.json`, Apeiron and artifacts), builds the mirror it wants in it, then calls
// `isolateService(fx)`, which moves the three things that name a service to the scratch directory: the runtime directory (`runtimeDir` of the scratch config, which holds the
// socket, the lock, the token and the log; `XDG_RUNTIME_DIR` and `XDG_CACHE_HOME`, the directory of the performance log, are moved there too), the HTTP port (`httpPort` of the scratch config, a free port chosen here) and, through the fixture, the project itself (`APERAS_CWD`). `startService` and
// `stopService` assert all of it again, and only then start or signal anything, so a test that has not isolated cannot reach the working service: its socket,
// its lock and its port are never named. The service is the real one, started the way `aperas service start` starts it (`runStart`: claim the lock, spawn
// `service.ts` under `tsx`, wait for the ping). It is stopped with SIGTERM on the pid its own scratch lock names, after the lock's socket is checked to be the scratch socket.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { join, relative, isAbsolute } from 'node:path';
import { resolveProjectConfig } from '@aperas/core/graphConfig';
import { dumpMirror as dumpEngineMirror } from '@aperas/core/shell/mirrorDump';
import { runStart } from '../../kgService';
import { getRunDir, getSocketPath, getLockPath, getTokenPath, readLock, resolveHttpPort, isProcessAlive } from '../../service/serviceLock';
import { ping, clientIdentity, lockIdentity, projectIdentityOf, sameProject } from '../../service/serviceClient';
import { encodeMessage, decodeMessage, type ClientIdentity, type ServiceRequest, type ServiceResponse } from '../../service/serviceProtocol';
import { perfDirOf } from '../../service/perfAccount';
import { assertNotRealMirror, type FixtureStore } from './fixture.ts';

/** The default port of a service of the working checkout; a test service never uses it. */
const DEFAULT_SERVICE_PORT = 2736;

/** What the harness needs of a scratch project: the directory and the config. A `FixtureStore` is one, and so is the project of two mirrors of `severalMirrors.ts`. */
export type ScratchProject = Pick<FixtureStore, 'root' | 'configPath'>;

export interface ServiceIsolation<F extends ScratchProject = FixtureStore> {
  fx: F;
  /** The run directory the test service uses: `<scratch>/run/aperas`. */
  runDir: string;
  port: number;
  /** What the same variables gave before `isolateService` changed them, i.e. the run directory and the port of the working service in this environment. */
  ambient: { runDir: string; port: number };
}

const isInside = (path: string, dir: string): boolean => {
  const rel = relative(dir, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

/** A free TCP port on the loopback, found by binding port 0 and letting go of it. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

/** Reads the scratch config of `fx`, merges the top-level keys of `patch` into it and writes it back; the `graphs` list is kept unless `patch` gives one. */
export function updateScratchConfig(fx: ScratchProject, patch: Record<string, unknown>): void {
  const current = JSON.parse(readFileSync(fx.configPath, 'utf-8')) as Record<string, unknown>;
  writeFileSync(fx.configPath, JSON.stringify({ ...current, ...patch }, null, 2) + '\n', 'utf-8');
}

/** Points the run directory and the port at the scratch directory of `fx`, through the scratch config, and asserts the result. `threadSizeCap` is set in the environment too, for the service to read at boot.
 *  The run directory is named outright (`runtimeDir` of the config, the second rung of the precedence; `APERAS_RUNTIME_DIR` and `APERAS_HTTP_PORT` are taken out of this process's environment, so that the config
 *  is the rung that answers), and `XDG_RUNTIME_DIR` is moved under the scratch directory as well, so that even the default run directory (`$XDG_RUNTIME_DIR/<projectId>-aperas-<uid>`) of a process that lost the setting
 *  would lie in the scratch directory. `ambient` is what the scratch config resolved before: the default run directory of its project and the port of the environment or the built-in one. */
export async function isolateService<F extends ScratchProject>(fx: F, options: { threadSizeCap?: number } = {}): Promise<ServiceIsolation<F>> {
  delete process.env.APERAS_RUNTIME_DIR;
  delete process.env.APERAS_HTTP_PORT;
  const ambient = { runDir: getRunDir(), port: resolveHttpPort() };
  process.env.XDG_RUNTIME_DIR = join(fx.root, 'run');
  process.env.XDG_CACHE_HOME = join(fx.root, 'cache'); // the performance log of the service (`perfAccount.ts`) is written under it
  const runDir = join(fx.root, 'run', 'aperas');
  const port = await freePort();
  updateScratchConfig(fx, { httpPort: port, runtimeDir: runDir });
  if (options.threadSizeCap !== undefined) process.env.APERAS_THREAD_SIZE_CAP = String(options.threadSizeCap);
  const iso: ServiceIsolation<F> = { fx, runDir, port, ambient };
  assertIsolated(iso);
  registerNet(iso);
  return iso;
}

/** Throws unless the runtime directory, the socket, the lock, the token, the port and the project are the scratch ones and none is the working service's or the real mirror's. */
export function assertIsolated(iso: ServiceIsolation<ScratchProject>): void {
  const { fx } = iso;
  const fail = (what: string): never => { throw new Error(`Refusing to touch a service: ${what}`); };
  if (getRunDir() !== iso.runDir) fail(`the run directory is ${getRunDir()}, not the scratch ${iso.runDir}`);
  if (iso.runDir === iso.ambient.runDir) fail(`the scratch run directory is the working one, ${iso.runDir}`);
  for (const path of [getRunDir(), getSocketPath(), getLockPath(), getTokenPath()]) {
    if (!isInside(path, fx.root)) fail(`${path} is outside the scratch directory ${fx.root}`);
  }
  const perfDir = perfDirOf(resolveProjectConfig().projectId);
  if (!isInside(perfDir, fx.root)) fail(`the performance log directory ${perfDir} is outside the scratch directory ${fx.root}`);
  if (resolveHttpPort() !== iso.port) fail(`the port is ${resolveHttpPort()}, not the scratch ${iso.port}`);
  if (iso.port === DEFAULT_SERVICE_PORT || iso.port === iso.ambient.port) fail(`the port ${iso.port} is the working service's`);
  const project = resolveProjectConfig();
  if (project.configPath !== fx.configPath) fail(`the config is ${project.configPath}, not the scratch ${fx.configPath}`);
  for (const mirror of project.mirrors) {
    for (const root of [mirror.apeiron, mirror.artifacts ?? fx.root]) {
      assertNotRealMirror(root);
      if (root !== fx.root && !isInside(root, fx.root)) fail(`the root ${root} is outside the scratch directory ${fx.root}`);
    }
  }
}

/** Starts the service the way `aperas service start` does; refuses to run if anything is listening or locked in the scratch run directory already. Returns the pid of the service. */
export async function startService(iso: ServiceIsolation<ScratchProject>, options: { startAnyway?: boolean } = {}): Promise<number> {
  assertIsolated(iso);
  registerNet(iso); // every start registers the net, so that a service started through a harness that did not call `isolateService` is covered as well
  if (readLock() !== null) throw new Error(`A lock already exists in the scratch run directory ${iso.runDir}`);
  if (await ping()) throw new Error(`Something already answers on the scratch socket ${getSocketPath()}`);
  const log = console.log;
  console.log = () => {}; // `runStart` prints one status line
  try { await runStart(options); } finally { console.log = log; }
  const lock = readLock();
  if (!lock || lock.status !== 'ready') throw new Error(`The service did not leave a ready lock: ${JSON.stringify(lock)}`);
  const served = lockIdentity(lock);
  if (lock.socketPath !== getSocketPath() || served === null || !sameProject(served, projectIdentityOf(resolveProjectConfig())) || lock.httpPort !== iso.port) {
    killScratchService(iso);
    throw new Error(`The service bound to something other than the scratch: ${JSON.stringify(lock)}`);
  }
  return lock.pid;
}

/**
 * Sets the flush intervals of the scratch project, in milliseconds: `main` is the `flushIntervalMs` of the record of its mirror (the scratch config, which the service reads at its start), and
 * `projectGraphs` the interval of the two project graphs, the threads graph and the views graph, which no config sets in the implicit form: the test hook `APERAS_TEST_STATE_FLUSH_MS` of the service, in the
 * environment the service is started with. A case sets an interval of a few hundred milliseconds so that a timer is reached by the setting and not by waiting for the default.
 */
export function writeGraphIntervals(fx: FixtureStore, intervals: { main?: number; projectGraphs?: number }): void {
  if (intervals.main !== undefined) updateScratchConfig(fx, { graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts', flushIntervalMs: intervals.main }] });
  if (intervals.projectGraphs !== undefined) process.env.APERAS_TEST_STATE_FLUSH_MS = String(intervals.projectGraphs);
}

/** The pid the scratch lock names, after checking that the lock is the scratch one. */
function scratchPid(iso: ServiceIsolation<ScratchProject>): number | null {
  assertIsolated(iso);
  const lock = readLock();
  if (!lock) return null;
  if (lock.socketPath !== getSocketPath() || !isInside(lock.socketPath, iso.fx.root)) throw new Error(`The lock names the socket ${lock.socketPath}, which is not the scratch socket`);
  return lock.pid;
}

const netted = new Set<string>();

/** The safety net of a test process: the services of the scratch project are killed (SIGKILL, synchronously) when the process exits, and when it is told to end with SIGTERM or SIGINT, which `exit` alone does not see. Registered once per scratch project; the signal handlers
 *  kill the services and then end the process with the status the signal stands for (128 + the signal number), which is what the process did before they were installed. A SIGKILL cannot be caught: the runner's sweep (`support/sweep.mjs`) covers that. */
export function registerNet(iso: ServiceIsolation<ScratchProject>): void {
  if (netted.has(iso.fx.root)) return;
  netted.add(iso.fx.root);
  const kill = () => { try { killScratchService(iso); } catch { /* the process is ending */ } };
  process.once('exit', kill);
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]] as const) {
    process.once(signal, () => { kill(); process.exit(code); });
  }
}

/** SIGKILL on the scratch service, synchronously: the safety net at the exit of the test process. */
function killScratchService(iso: ServiceIsolation<ScratchProject>): void {
  for (const pid of leftoverProcesses(iso)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}

/** Stops the scratch service with SIGTERM (its own graceful shutdown: sweep, flush, clear the lock) and waits for the process to be gone. Returns false if none was running. */
export async function stopService(iso: ServiceIsolation<ScratchProject>, timeoutMs = 10_000): Promise<boolean> {
  const pid = scratchPid(iso);
  if (pid === null) return false;
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isProcessAlive(pid)) await new Promise((r) => setTimeout(r, 20));
  if (isProcessAlive(pid)) throw new Error(`The scratch service (pid ${pid}) did not stop within ${timeoutMs} ms of SIGTERM`);
  // The `tsx` process that started the service ends a moment after it, once it has seen its child exit.
  while (Date.now() < deadline && leftoverProcesses(iso).length > 0) await new Promise((r) => setTimeout(r, 20));
  return true;
}

/** Ends whatever service the scratch project has, however a test came to the end of its cases: SIGTERM through the lock when the lock is there (the graceful stop), then SIGKILL on every process of a service of the scratch project that the lock did not
 *  reach (a lock that was removed or replaced, a service that never wrote one). Returns the pids that needed the SIGKILL. For the `after` of a test that starts services through the CLI as well as through `startService`. */
export async function stopScratchServices(iso: ServiceIsolation<ScratchProject>): Promise<number[]> {
  try { await stopService(iso); } catch { /* the kill below is the answer */ }
  const left = leftoverProcesses(iso);
  killScratchService(iso);
  return left;
}

/** The pids of the processes of a service of this scratch project: a command line with `service.ts` and, in the environment the service was started with, `APERAS_CWD` set to the scratch project. Linux only. */
export function leftoverProcesses(iso: ServiceIsolation<ScratchProject>): number[] {
  if (!existsSync('/proc/self/environ')) return [];
  const needle = `APERAS_CWD=${iso.fx.root}\0`;
  const pids: number[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    try {
      const cmdline = readFileSync(`/proc/${name}/cmdline`, 'utf-8');
      if (!cmdline.includes('service.ts') && !cmdline.includes('--__service')) continue; // a service of the source (`service.ts`) or of a bundle (`aperas.js --__service`)
      if (readFileSync(`/proc/${name}/environ`, 'utf-8').includes(needle)) pids.push(Number(name));
    } catch { /* the process ended, or is not ours */ }
  }
  return pids;
}

/** One request on the scratch socket, answered whole (`request` of the client returns the result only and prints the standing warnings). The envelope carries this process's identity, as
 *  the client's does; `client` replaces it (`null`: a bare request without the fields, as older code sends it, which the service refuses). */
export function rawRequest(req: ServiceRequest, client: ClientIdentity | null = clientIdentity()): Promise<ServiceResponse> {
  const message: object = client === null ? req : { ...req, client };
  return new Promise((resolve, reject) => {
    const socket = connect(getSocketPath());
    let buffer = '';
    socket.on('connect', () => socket.write(encodeMessage(message)));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const idx = buffer.indexOf('\n');
      if (idx === -1) return;
      socket.end();
      resolve(decodeMessage<ServiceResponse>(buffer.slice(0, idx)));
    });
    socket.on('error', reject);
  });
}

/** The lines of the service log of the scratch run directory (`logService`), or none. */
export function serviceLog(iso: ServiceIsolation<ScratchProject>): string[] {
  const file = join(iso.runDir, 'service.log');
  return existsSync(file) ? readFileSync(file, 'utf-8').split('\n').filter(Boolean) : [];
}

/** Runs `fn` with `console.error` collected, and returns what it printed besides the result. The client prints the standing warnings of a response there. */
export async function withStderr<T>(fn: () => Promise<T>): Promise<{ result: T; stderr: string[] }> {
  const stderr: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { stderr.push(args.map(String).join(' ')); };
  try { return { result: await fn(), stderr }; } finally { console.error = original; }
}

/** Overwrites one mirror file of the scratch Apeiron root, as a process other than the service would. */
export function writeMirrorFile(iso: ServiceIsolation, kind: string, text: string): void {
  writeFileSync(join(iso.fx.apeironRoot, `${kind}.jsonld`), text, 'utf-8');
}

/** The text of one mirror file of the scratch Apeiron root. */
export function readMirrorFile(iso: ServiceIsolation, kind: string): string {
  return readFileSync(join(iso.fx.apeironRoot, `${kind}.jsonld`), 'utf-8');
}

/** Writes the whole store of a fixture to its scratch project, the content mirror, the threads graph and the views graph, the files a service reads at boot. */
export function dumpMirror(fx: FixtureStore): void {
  dumpEngineMirror(fx.store.engine, fx.root, fx.store.mapping);
}
