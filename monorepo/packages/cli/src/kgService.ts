/**
 * `kg:service` — direct control over the shared ApeironNgn service process. `start`/`restart` are
 * the only place the caller's directory (`callerDirectory`) decides which project the service is started for
 * (AperasKG/artifacts/discussion/packaging.md's "Settled: no concurrency..." note) — every other
 * `kg:xxx` command just connects to whatever's already running, at the location
 * `serviceLock.ts#getRunDir` returns, and errors if nothing's there rather than silently starting
 * one bound to whatever directory it happened to be called from. `restart` also remains the only way a
 * source-code change takes effect (Node doesn't hot-reload; the service holds the whole `Store`
 * and its own loaded code in memory for as long as it runs) — `ensureServiceRunning`'s own
 * stale-code warning (`serviceClient.ts`) tells you *when* one's needed. `stop` is the explicit,
 * graceful counterpart to reaching for `kill` by hand — same SIGTERM-and-wait `restart` already
 * did as its own first half, just without the respawn after. `status` only looks: it reads the lock, tests the pid and pings once, and starts, stops and clears nothing.
 */

import { readLock, mirrorLockPath, getLockPath, isProcessAlive, clearLock, claimLock, recordStartingPid, resolveHttpPort, getRunDir } from './service/serviceLock';
import { ping, pingAnswer, spawnService, clientIdentity, waitForReady, projectIdentityOf, sameProject, lockIdentity, assertLockIsMine, perfSnapshot, searchSnapshot } from './service/serviceClient';
import type { SearchAnswer } from './service/searchAnswer';
import type { PerfSnapshot, Tally } from './service/perfAccount';
import { hasProjectIdentity, sortedPairs, type GraphPair } from './service/serviceProtocol';
import { computeCodeFingerprint } from './service/codeVersion';
import { readCliVersion, readBuildInfo, type BuildInfo } from './cliVersion';
import { readFileSync, statSync } from 'node:fs';
import { graphsOfProject, resolveProjectConfig, noGraphText, resolveServiceSettings, type SettingSource, type SearchMode } from '@aperas/core/graphConfig';
import { legacyRefusal } from '@aperas/core/legacyState';
import { migrationScriptPath } from './migrationScript';
import { wantsHelp, printHelp, HTTP_API_HELP_LINE } from './kgHelp';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** A pair as the screen shows it: the Apeiron directory, then the artifacts directory or `none`. */
function showPair(pair: GraphPair): string {
  return `${pair.apeiron} (artifacts ${pair.artifacts === '' ? 'none' : pair.artifacts})`;
}

function describeBinding(projectId: string, pairs: readonly GraphPair[]): string {
  return `project: ${projectId}, graphs: ${sortedPairs(pairs).map(showPair).join('; ')}`;
}

/** The refusal text for a command that cannot run where there is no graph, or `null` when there is one. Two causes, one text (`noGraphText`, with `aperas init`): the walk-up from
 *  the caller's directory finds no config (`resolveProjectConfig` throws `NoGraphRootError`: it is the one place every command is refused, so this only returns its message), and a
 *  config that was found names a mirror whose `apeiron` directory does not exist or is not a directory, which `start`, `restart` and `serve` refuse before anything is created. */
export function noGraphMessage(startDir?: string): string | null {
  const project = resolveProjectConfig(startDir);
  for (const mirror of project.mirrors) {
    let isDir = false;
    try { isDir = statSync(mirror.apeiron).isDirectory(); } catch { /* absent */ }
    if (!isDir) return noGraphText(`the Apeiron directory of the graph ${JSON.stringify(mirror.graphId)} is ${mirror.apeiron} (named by the "graphs" of ${project.configPath}), and it does not exist or is not a directory`);
  }
  return null;
}

function refuseWithoutGraph(): void {
  const message = noGraphMessage();
  if (message !== null) throw new Error(message);
  const legacy = legacyRefusal(resolveProjectConfig(), migrationScriptPath());
  if (legacy !== null) throw new Error(`REFUSING TO START: ${legacy}`); // before a lock is claimed, a process spawned or a directory made: the project is as it was
}

/** Finds the project config from *this* invocation's own caller's directory, claims the lock with the project's identity, spawns the
 *  service for that project (it is handed the directory of the config), and waits for it to answer — shared by `start` (nothing was running) and
 *  `restart` (something was, but just got stopped) since both end the same way: one fresh service, freshly bound. */
async function bindAndSpawn(startAnyway: boolean): Promise<ReturnType<typeof projectIdentityOf>> {
  refuseWithoutGraph();
  const project = resolveProjectConfig();
  const identity = projectIdentityOf(project);
  const httpPort = resolveHttpPort();
  if (claimLock(identity.projectId, identity.pairs, httpPort) !== 'claimed') {
    throw new Error('Another `aperas service start`/`restart` appears to be in progress — try again shortly.');
  }
  const pid = spawnService(project.projectDir, httpPort, startAnyway);
  if (pid !== undefined) recordStartingPid(pid);
  await waitForReady();
  return identity;
}

/** Exported for `kgServe.ts` ("aperas serve"): its own "ensure a service is running, bound to the
 *  current project, start one if not" need is exactly this function's existing behavior. */
export async function runStart(options: { startAnyway?: boolean } = {}): Promise<void> {
  if (await ping()) { // a service of another project, or of older code, makes the ping throw: the start is an error, not "Already running"
    const lock = readLock();
    console.log(`[aperas service] Already running (pid ${lock?.pid ?? '?'}), bound to ${lock && hasProjectIdentity(lock) ? describeBinding(lock.projectId, lock.pairs) : '?'}.`);
    return;
  }
  refuseWithoutGraph(); // nothing answers: before a stale lock is cleared or a new one claimed, a start that cannot be made leaves the project and the run directory as they are
  const lock = readLock();
  if (lock && isProcessAlive(lock.pid)) { // a lock whose process lives is a service, not a leftover: never clear it and start a second one
    assertLockIsMine(lock); // and another project's start is not joined, nor its answer waited for: an error, with both projects named
    if (lock.status === 'starting') { // another start is under way: join its wait
      console.log(`[aperas service] Already starting (pid ${lock.pid}) — waiting for it.`);
      await waitForReady();
      const ready = readLock();
      const shown = ready ?? lock;
      console.log(`[aperas service] Started — bound to ${hasProjectIdentity(shown) ? describeBinding(shown.projectId, shown.pairs) : '?'}.`);
      return;
    }
    console.log(`[aperas service] Running (pid ${lock.pid}) but busy and not answering yet — waiting for it.`); // ready, and too busy to answer the ping in 300 ms
    await waitForReady();
    const now = readLock() ?? lock;
    console.log(`[aperas service] Already running (pid ${now.pid}), bound to ${hasProjectIdentity(now) ? describeBinding(now.projectId, now.pairs) : '?'}.`);
    return;
  }
  if (lock) clearLock(); // its process is gone — a stale leftover from a crash, not a live claim
  const identity = await bindAndSpawn(options.startAnyway === true);
  console.log(`[aperas service] Started — bound to ${describeBinding(identity.projectId, identity.pairs)}.`);
}

/** Gracefully stops whatever's running — SIGTERM triggers the service's own graceful shutdown
 *  (`service.ts`): flushes both mirrors if dirty, then clears the lock itself, same as an ordinary
 *  Ctrl-C. Returns whether anything was actually stopped, vs. nothing being live to begin with (a
 *  stale leftover lock from a crash is cleared either way). Shared by `stop` and `restart`'s own
 *  first half — the only difference between them is whether a fresh service follows. */
async function stopIfRunning(): Promise<boolean> {
  const lock = readLock();
  if (lock && isProcessAlive(lock.pid)) {
    assertLockIsMine(lock); // before the SIGTERM: a caller of another project that reaches this run directory does not stop this service
    console.log(`[aperas service] Stopping service (pid ${lock.pid})...`);
    process.kill(lock.pid, 'SIGTERM');
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && isProcessAlive(lock.pid)) await sleep(100);
    if (isProcessAlive(lock.pid)) {
      throw new Error(`Service (pid ${lock.pid}) didn't stop within 10s of SIGTERM — check it manually before retrying.`);
    }
    return true;
  }
  if (lock) clearLock(); // a lock file whose pid is already dead — leftover from a crash, not a live claim
  return false;
}

async function runStop(): Promise<void> {
  const stopped = await stopIfRunning();
  console.log(stopped ? '[aperas service] Stopped.' : '[aperas service] No running service found.');
}

async function runRestart(startAnyway: boolean): Promise<void> {
  refuseWithoutGraph(); // before the stop: a restart that cannot start again leaves the running service alone
  const lock = readLock();
  if (lock && isProcessAlive(lock.pid)) assertLockIsMine(lock); // before anything is stopped: another project's service is refused whole
  const stopped = await stopIfRunning();
  if (!stopped) console.log('[aperas service] No running service found — starting fresh instead of restarting.');
  const identity = await bindAndSpawn(startAnyway);
  console.log(`[aperas service] Restarted — now running the current on-disk code, bound to ${describeBinding(identity.projectId, identity.pairs)}.`);
}

/** The states of `aperas service status` and their exit codes: `ready` 0; `starting` and `busy` 1 (a process lives and does not answer yet); `other` 1 (a process lives, and the lock
 *  names another project than this command resolved: the run directory serves another project); `stopped` 3 (no lock, or a lock whose process is gone). */
export type ServiceState = 'ready' | 'starting' | 'busy' | 'other' | 'stopped';
export const STATUS_EXIT: Record<ServiceState, number> = { ready: 0, starting: 1, busy: 1, other: 1, stopped: 3 };

export interface ServiceStatus {
  state: ServiceState;
  /** The two settings of the service as this command resolves them, each with where its value came from (`environment`, `config`, `default`). */
  settings: { httpPort: SettingSource<number>; runtimeDir: SettingSource<string>; tombstoneGraceSeconds: SettingSource<number>; heapMb: SettingSource<number>; search: SettingSource<SearchMode>; perfLog: SettingSource<boolean> };
  /** What the readers of the settings passed over (a damaged `aperas.settings.json`), each a line that names the file; empty when nothing was. */
  warnings: string[];
  /** The config this command found by the walk-up from the caller's directory. */
  configPath: string;
  /** The project this command resolved, as real paths: what the lock's identity is compared with for `other`. */
  resolvedProjectId: string;
  resolvedPairs: GraphPair[];
  /** True for a lock whose process is gone: reported, and left in place. */
  staleLock: boolean;
  /** What the lock says; null when there is none. */
  lockStatus: 'starting' | 'ready' | null;
  pid: number | null;
  startedAt: string | null;
  uptimeSeconds: number | null;
  httpPort: number | null;
  /** The project the lock says the service serves, and its real pairs; null when there is no lock, or the lock was written by older code and lacks them. */
  projectId: string | null;
  pairs: GraphPair[] | null;
  runDir: string;
  /** The version of this CLI (its `package.json`). */
  version: string;
  /** The fingerprint of the code the service runs (its answer to the ping); null unless it answered. */
  codeFingerprint: string | null;
  /** The fingerprint of the code on disk now. */
  currentCodeFingerprint: string;
  /** The build the service runs, as its lock says (`build.json` read at its start); null for a service of the source, or with no lock. */
  build: BuildInfo | null;
  /** The build on disk beside this command, when this command is itself a built copy; null otherwise. */
  currentBuild: BuildInfo | null;
  /** True when the service answered with a fingerprint other than the one on disk now: it runs code older than the source. */
  codeStale: boolean;
  /** The file of the lock of the run directory, and the lock as the file holds it, parsed and otherwise unchanged (every field, one this code does not know included); null when there is no lock. A stale or another project's lock is dumped as it is. */
  lockPath: string;
  lock: Record<string, unknown> | null;
  /** The lock beside each graph of the project, in the order of the shell (the content mirrors in the order of the config, then the threads graph, then the views graph): the graph id, the file (`<apeiron>/.state/service.lock`) and the lock as the file holds it, parsed and otherwise unchanged (the run
   *  directory, and any field a later code adds); null when the mirror has none. A stale lock is dumped as it is and left in place. */
  mirrorLocks: MirrorLockDump[];
  /** The counters of the account of the running service (`service/perfAccount.ts`), read with one request when the service answers; null otherwise, and for a service of older code. */
  perf: PerfSnapshot | null;
  /** What the running service answers to `search`: the value it runs and that no index is built; null when no service answers or it is of older code. */
  runningSearch: SearchAnswer | null;
}

/** The lock beside one mirror, as `aperas service status` dumps it. */
export interface MirrorLockDump {
  /** The id of the graph of the mirror. */
  graph: string;
  /** The file of the lock: `<apeiron>/.state/service.lock`. */
  path: string;
  lock: Record<string, unknown> | null;
}

/** The file of a lock, parsed and otherwise unchanged; null when there is no file. A file that is not JSON is dumped as its text. */
function readLockFileAsIs(path: string): Record<string, unknown> | null {
  let text: string;
  try { text = readFileSync(path, 'utf-8'); } catch { return null; }
  try { return JSON.parse(text) as Record<string, unknown>; } catch { return text as unknown as Record<string, unknown>; }
}

/** Reads the state of the service without changing anything: the lock, whether its process lives, and one ping (on the local socket). Never starts, stops or clears. */
export async function serviceStatus(): Promise<ServiceStatus> {
  const project = resolveProjectConfig(); // refuses with no config: without one there is no run directory to read
  const settings = resolveServiceSettings();
  const mine = projectIdentityOf(project);
  const lock = readLock();
  const alive = lock !== null && isProcessAlive(lock.pid);
  const served = lock === null ? null : lockIdentity(lock);
  let state: ServiceState = 'stopped';
  let codeFingerprint: string | null = null;
  let perf: PerfSnapshot | null = null;
  let runningSearch: SearchAnswer | null = null;
  if (lock !== null && alive) {
    if (served !== null && !sameProject(served, mine)) state = 'other';
    else if (lock.status === 'starting') state = 'starting';
    if (lock.status !== 'starting') {
      const answer = await pingAnswer();
      if (state !== 'other') state = answer ? 'ready' : 'busy';
      codeFingerprint = answer?.codeFingerprint ?? null;
      if (state === 'ready') { perf = await perfSnapshot(); runningSearch = await searchSnapshot(); }
    }
  }
  const currentCodeFingerprint = computeCodeFingerprint();
  const startedMs = lock ? Date.parse(lock.startedAt) : NaN;
  return {
    state,
    settings: { httpPort: settings.httpPort, runtimeDir: settings.runtimeDir, tombstoneGraceSeconds: settings.tombstoneGraceSeconds, heapMb: settings.heapMb, search: settings.search, perfLog: settings.perfLog },
    warnings: settings.warnings,
    configPath: project.configPath,
    resolvedProjectId: mine.projectId,
    resolvedPairs: sortedPairs(mine.pairs),
    staleLock: lock !== null && !alive,
    lockStatus: lock?.status ?? null,
    pid: lock?.pid ?? null,
    startedAt: lock?.startedAt ?? null,
    uptimeSeconds: state !== 'stopped' && Number.isFinite(startedMs) ? Math.max(0, Math.round((Date.now() - startedMs) / 1000)) : null,
    httpPort: lock?.httpPort ?? null,
    projectId: served?.projectId ?? null,
    pairs: served === null ? null : sortedPairs(served.pairs),
    runDir: getRunDir(),
    version: readCliVersion(),
    codeFingerprint,
    currentCodeFingerprint,
    build: state !== 'stopped' ? lock?.build ?? null : null,
    currentBuild: readBuildInfo(),
    codeStale: codeFingerprint !== null && codeFingerprint !== currentCodeFingerprint,
    lockPath: getLockPath(),
    lock: lock as Record<string, unknown> | null, // `readLock` parses the file and changes nothing: the fields are the file's own
    mirrorLocks: graphsOfProject(project).map((m) => ({ graph: m.graphId, path: mirrorLockPath(m.apeiron), lock: readLockFileAsIs(mirrorLockPath(m.apeiron)) })),
    perf,
    runningSearch,
  };
}

function formatDuration(totalSeconds: number): string {
  const d = Math.floor(totalSeconds / 86400);
  const h = Math.floor((totalSeconds % 86400) / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const sec = totalSeconds % 60;
  return [d ? `${d}d` : '', d || h ? `${h}h` : '', d || h || m ? `${m}m` : '', `${sec}s`].filter(Boolean).join(' ');
}

/** Where a setting came from, as the status prints it beside the value: `environment APERAS_HTTP_PORT`, `config <path>`, or `default` with what the default was made of. */
export function describeSource(setting: SettingSource<unknown>): string {
  return setting.via === 'default' ? `default: ${setting.source}` : `${setting.via} ${setting.source}`;
}

/** The lines of a lock dumped as the file holds it, under the lock's own field names (so that a reader can match them to the file), in the file's order; `none` when there is no lock. */
function lockDump(label: string, path: string, lock: Record<string, unknown> | null): string[] {
  if (lock === null) return [`  ${label} (${path}): none`];
  const show = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));
  const fields = typeof lock === 'object' && !Array.isArray(lock) ? Object.entries(lock).map(([name, value]) => `    ${name}: ${show(value)}`) : [`    ${show(lock)}`];
  return [`  ${label} (${path}):`, ...fields];
}

const ms = (value: number): string => `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} ms`;
const tallyText = (t: Tally): string => `${t.n} call(s), total ${ms(t.totalMs)}, worst ${ms(t.maxMs)}`;

/** The lines of the account of the service (`perf` of the status): the operations and the passes each on a line, the busiest first, then the flushes, the CPU time and where the log is written. */
export function formatPerf(perf: PerfSnapshot): string[] {
  const lines = [`  account since ${perf.since} (count, total time, worst time):`];
  const byTotal = <T extends Tally>(record: Record<string, T>): [string, T][] => Object.entries(record).sort((a, b) => b[1].totalMs - a[1].totalMs);
  for (const [name, t] of byTotal(perf.ops)) lines.push(`    op ${name}: ${tallyText(t)}${t.errors > 0 ? `, ${t.errors} error(s)` : ''}`);
  for (const [name, t] of byTotal(perf.passes)) lines.push(`    pass ${name}: ${tallyText(t)}`);
  const f = perf.flush;
  lines.push(f.n === 0 ? '    flush: none yet' : `    flush: ${tallyText(f)}, ${f.bytes} byte(s) written; the last ${ms(f.lastMs)}, ${f.lastBytes} byte(s)`);
  lines.push(`    cpu: ${ms(perf.cpuMs.user)} user, ${ms(perf.cpuMs.system)} system; resident ${perf.rssMb} MB`);
  lines.push(`    performance log: ${perf.dir} (perf-summary.jsonl always; perf.jsonl ${perf.detail ? 'on' : 'off, the setting perfLog'})`);
  return lines;
}

/** The lines `aperas service status` prints: the state word, then one detail per line, then the lock of the run directory and the lock beside each mirror, each field on a line of its own. */
export function formatStatus(st: ServiceStatus): string {
  const lines: string[] = [st.state];
  const detail = (label: string, value: string | number | null): void => { if (value !== null) lines.push(`  ${label}: ${value}`); };
  if (st.state === 'stopped') {
    lines.push(st.staleLock ? `  a stale lock of a process that is gone (pid ${st.pid}) is left in place in ${st.runDir}` : `  no service lock in ${st.runDir}`);
  } else if (st.state === 'starting') {
    lines.push('  the lock says starting and its process lives');
  } else if (st.state === 'busy') {
    lines.push('  the process lives and did not answer the ping');
  } else if (st.state === 'other') {
    lines.push(`  the service in this run directory serves another project: ${st.projectId} (${(st.pairs ?? []).map(showPair).join('; ')}); this command resolved ${st.resolvedProjectId} (${st.resolvedPairs.map(showPair).join('; ')}) from ${st.configPath}`);
  }
  for (const warning of st.warnings) lines.push(`  warning: ${warning}`);
  detail('pid', st.pid);
  detail('uptime', st.uptimeSeconds === null ? null : formatDuration(st.uptimeSeconds));
  detail('http port', `${st.settings.httpPort.value} (${describeSource(st.settings.httpPort)})${st.httpPort !== null && st.httpPort !== st.settings.httpPort.value ? `; the lock says ${st.httpPort}` : ''}`);
  detail('config', st.configPath);
  detail('project id', st.projectId ?? st.resolvedProjectId);
  for (const pair of st.pairs ?? st.resolvedPairs) detail('graph', showPair(pair));
  detail('tombstone window', `${st.settings.tombstoneGraceSeconds.value} s (${describeSource(st.settings.tombstoneGraceSeconds)})`);
  detail('heap', `${st.settings.heapMb.value} MB (${describeSource(st.settings.heapMb)}); the value a start gives the service`);
  detail('search', `${st.settings.search.value} (${describeSource(st.settings.search)}); the value a start gives the service${st.runningSearch === null ? '' : `; the running service holds ${st.runningSearch.search}, ${st.runningSearch.indexBuilt ? 'index built' : 'no index built'}`}`);
  detail('performance log detail', `${st.settings.perfLog.value ? 'on' : 'off'} (${describeSource(st.settings.perfLog)}); the value a start or a reload gives the service`);
  detail('run directory', `${st.runDir} (${describeSource(st.settings.runtimeDir)})`);
  detail('version', st.version);
  if (st.codeFingerprint !== null) {
    detail('service code', `${st.codeFingerprint}${st.codeStale ? ` — differs from the code on disk (${st.currentCodeFingerprint}): the service runs older code; run: aperas service restart` : ' (the code on disk now)'}`);
  }
  if (st.build !== null) {
    detail('build', `${st.build.builtAt} (source ${st.build.sourceHash})${st.currentBuild !== null && st.currentBuild.builtAt !== st.build.builtAt ? ` — a newer build is on disk (${st.currentBuild.builtAt}): the service runs the older one until it is restarted` : ''}`);
  }
  if (st.perf !== null) lines.push(...formatPerf(st.perf));
  if (st.lock !== null) lines.push(...lockDump('lock', st.lockPath, st.lock)); // no lock in the run directory is said above, with its state
  for (const m of st.mirrorLocks) lines.push(...lockDump(`mirror lock ${m.graph}`, m.path, m.lock));
  return lines.join('\n');
}

/** Prints what a client of the project says of itself in a handshake besides its project id and protocol, `pairs`, `storedShape` and `ops`, as one JSON object on one line: the values `clientIdentity` gives every request of this process. It reads the config and no service, so it answers with the service stopped. */
export function runClientIdentity(): number {
  const { pairs, storedShape, ops } = clientIdentity();
  console.log(JSON.stringify({ pairs, storedShape, ops }));
  return 0;
}

/** Prints the status (`json`: one JSON object on one line) and returns the exit code of its state. */
export async function runStatus(options: { json?: boolean } = {}): Promise<number> {
  const st = await serviceStatus();
  console.log(options.json ? JSON.stringify(st) : formatStatus(st));
  return STATUS_EXIT[st.state];
}

export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: 'Direct control over the shared ApeironNgn service process.',
      usage: 'aperas service {start|stop|restart|status} [--start-anyway] [--json] [--client-identity]',
      args: [
        { name: 'start', description: "Start the service if none is already running, binding it to the project of the aperas.config.json found from the caller's directory (APERAS_CWD, else the working directory, and the directories above it) for its whole lifetime. Refuses, creating nothing, when no config is found or a mirror directory it names does not exist (run `aperas init` first). A no-op (with a status line naming the bound project and graphs) if one of the same project is already running; an error, exit 1, when the run directory's service serves another project or runs older code, and when another service already serves this mirror (`Apeiron/.state/service.lock`)." },
        { name: 'stop', description: "Gracefully stop the running service (flushes if dirty, same as SIGTERM/Ctrl-C) — the explicit counterpart to finding its pid and killing it by hand. A no-op if none is running. Refuses, exit 1, when the lock names another project than this command resolved." },
        { name: 'restart', description: "Stop whatever's running (same as `stop`) and start a fresh one, re-resolving and rebinding the project from the caller's directory — the only way both a source-code change and a project switch take effect. Refuses before stopping anything when the lock names another project than this command resolved." },
        { name: 'status', description: "Say whether the service is running, without starting, stopping or clearing anything. Prints one state word and its details (pid, uptime, the HTTP port and the run directory each with where its value came from: the environment, aperas.config.json, or the default; the config found, the project id and the (Apeiron, artifacts) pairs of its graphs, the version of the CLI and the code fingerprint the service runs, with a note when the code on disk now differs), then every field of the lock of the run directory (apeironngn.lock) and, one block for each mirror of the project headed `mirror lock <graph id> (<path>):`, the lock beside the mirror (<Apeiron>/.state/service.lock, which holds the run directory only, or none), as the files hold them. Exit code: ready 0; starting or busy (a process lives and does not answer yet) 1; other (the run directory's service serves another project than this command resolved) 1; stopped (no lock, or a stale lock, which is reported and left in place) 3." },
      ],
      flags: [
        { name: '--start-anyway', description: "`start` and `restart` only. Start even when the load of the mirror did not read it in full (an id carried by more than one document, or a document the engine refused): an id carried by two documents is first settled by the parent rule (the copy whose `parent` names a container that lists it is kept; of several that fit, the one in the file modified last, which after a crash in a move across graphs is the graph that received the record), and the service works on the unaffected parts, and copies the documents it skipped to a side file next to their file (`<file>.rejected-<stamp>.json`) before anything can flush over them. Without it the service refuses to start and its log names the files and ids." },
        { name: '--json', description: '`status` only. Print the same as one JSON object on one line, the state word under `state`, the lock of the run directory as parsed under `lock` and, under `mirrorLocks`, an array with one `{ graph, path, lock }` for each mirror of the project in the order of the config (`lock` the file parsed, null when the mirror has none).' },
        { name: '--client-identity', description: "`status` only. Print, instead of the status, the three facts of the handshake a client of this project sends besides its project id and protocol, as one JSON object on one line: `pairs`, `storedShape` and `ops`, the values this code sends in its own handshake. It reads the config and asks no service, so it answers with none running (exit 0)." },
      ],
      footer: HTTP_API_HELP_LINE,
    });
    return;
  }
  const [subcommand] = rawArgs;
  const startAnyway = rawArgs.includes('--start-anyway');
  if (subcommand === 'start') return runStart({ startAnyway });
  if (subcommand === 'stop') return runStop();
  if (subcommand === 'restart') return runRestart(startAnyway);
  if (subcommand === 'status') {
    if (rawArgs.includes('--client-identity')) { process.exitCode = runClientIdentity(); return; }
    process.exitCode = await runStatus({ json: rawArgs.includes('--json') });
    return;
  }
  console.error('Usage: aperas service {start|stop|restart|status} [--start-anyway] [--json]');
  process.exit(1);
}

if (process.argv[1]?.endsWith('kgService.ts')) {
  main().catch((err) => {
    console.error('[aperas service] Failed:', err.message || err);
    process.exit(1);
  });
}
