/**
 * ApeironNgn shared service singleton lock (Aperas-apeironngn-design.md §4 rollout step 5) — a
 * file-based guard so only one service process ever owns `AperasKG/Apeiron/`'s mirror at a time.
 * Liveness is decided by whether the recorded socket answers a ping (`serviceClient.ts`), not by
 * this file alone; this module only tracks enough to disambiguate a live-but-still-starting service
 * from one left behind by a crash.
 *
 * Two locks (design/packaging.md, "The mirror lock"): the lock of the run directory, `apeironngn.lock` (the runtime lock), which names the service a client of that run directory
 * reaches and carries the service's identity (its pid, its project id and real pairs, version, ports, protocol and code fingerprint) for the handshake; and the lock beside each mirror,
 * `<apeiron>/.state/service.lock` beside every graph of the project (the content mirrors, the threads graph and the views graph), which holds the run directory of the service that serves the mirror and nothing else: a service writes it once it has read the mirror and before it binds
 * anything, so that a second service on the same mirror through another run directory refuses to start (the handshake sees nothing wrong there: each client reaches its own service, which serves
 * the same graph). Who holds a mirror, and whether the lock is stale, is read from the runtime lock of the run directory the mirror lock names.
 */

import { existsSync, mkdirSync, statSync, chmodSync, openSync, writeSync, closeSync, writeFileSync, readFileSync, unlinkSync, realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve, join, dirname, basename } from 'node:path';
import { resolveServiceSettings, STATE_DIRECTORY } from '@aperas/core/graphConfig';
import { PROTOCOL, SERVICE_OPS, STORED_SHAPE, type GraphPair } from './serviceProtocol';
import { computeCodeFingerprint } from './codeVersion';
import { readCliVersion, readBuildInfo, type BuildInfo } from '../cliVersion';

export interface LockInfo {
  /** The service's own process once it is `ready`. While the lock is `starting` it is the process that claimed it, then (`recordStartingPid`) the process spawned to start the service: a waiter tells a service still starting from one that died by whether this pid lives. */
  pid: number;
  socketPath: string;
  startedAt: string;
  status: 'starting' | 'ready';
  /** The identity of the project this service instance serves for its whole lifetime — resolved once, at `aperas service start`/`restart` time, from the project config the claiming
   *  invocation found (design/packaging.md, "The service's identity and the handshake"): the `projectId` and the real paths (`realRoot`) of the (`apeiron`, `artifacts`) pair of each
   *  mirror, `artifacts` being "" for a mirror with no projection. A client of another project compares them with its own and is refused (`kgService.ts`, `serviceClient.ts`). A lock
   *  written by older code lacks both. */
  projectId: string;
  pairs: GraphPair[];
  /** The production HTTP+auth listener's port (discussion/webapp.md's "Transport"/"Auth for the
   *  in-service listener") — carried here so `aperas serve` (`kgServe.ts`) can print the right URL
   *  without re-deriving the port itself. */
  httpPort: number;
  /** The identity of the code: the version of the CLI, the protocol it speaks and the fingerprint of its source. A lock written by older code lacks them. */
  version: string;
  protocol: number;
  /** The stored shape and the operations of that code (the handshake of piece 3 of Batch 19). A lock written by older code lacks them. */
  storedShape: number;
  ops: string[];
  codeFingerprint: string;
  /** The build of the built copy the service runs (`build.json` beside the bundle, read at its start), which the fixed fingerprint `built` cannot say; null for a service of the source or of the release package. A lock written by older code lacks it. */
  build?: BuildInfo | null;
}

/** The real path of a root (`realpathSync`): the two shims of this repository reach the one graph through two symlinks, and the handshake compares real paths so that it allows
 *  that case and refuses only another project. A path that does not exist (a graph not yet made: the projection of the threads graph before its first document, the folder `.views` before the first flush)
 *  is resolved from its nearest ancestor that does, the rest being added as it is, so that it is the same path through either symlink. */
export function realRoot(path: string): string {
  const absolute = resolve(path);
  try { return realpathSync(absolute); } catch { /* not there: resolve from the nearest ancestor that is */ }
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(realRoot(parent), basename(absolute));
}

/** The run directory: `APERAS_RUNTIME_DIR`, else the config's `runtimeDir`, else `${XDG_RUNTIME_DIR:-<tmpdir>}/<projectId>-aperas-<uid>` (`resolveServiceSettings`, `graphConfig.ts`),
 *  so that two projects of one user do not share a lock. It depends on the project a command resolves from the caller's directory, and not on where the code is installed. */
/** The pairs as the handshake compares them: each path made real, `artifacts` left "" for a mirror with no projection. */
export function realPairs(pairs: readonly GraphPair[]): GraphPair[] {
  return pairs.map((p) => ({ apeiron: realRoot(p.apeiron), artifacts: p.artifacts === '' ? '' : realRoot(p.artifacts) }));
}

export function getRunDir(): string {
  return resolveServiceSettings().runtimeDir.value;
}

export function getLockPath(): string {
  return resolve(getRunDir(), RUNTIME_LOCK_NAME);
}

export function getSocketPath(): string {
  return resolve(getRunDir(), 'apeironngn.sock');
}

export function getTokenPath(): string {
  return resolve(getRunDir(), 'apeironngn.token');
}

/** The production HTTP+auth listener's port — `APERAS_HTTP_PORT`, else the config's `httpPort`, else 2736 (`resolveServiceSettings`). Resolved once by `bindAndSpawn`
 *  (`kgService.ts`) at claim time and threaded through to `spawnService` so the claiming invocation and the service it spawns always agree. */
export function resolveHttpPort(): number {
  return resolveServiceSettings().httpPort.value;
}

/** Makes the run directory owner-only: created at 0700, and a directory that already exists with a wider mode (one an older service made) is tightened to it. The lock, the token, the log and the socket
 *  inside it follow the directory, so no other user can reach them. A directory that is not ours to chmod (EPERM) is left, and the files in it keep their own modes. */
export function ensureRunDir(): void {
  const dir = getRunDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: RUN_DIR_MODE });
  try {
    if ((statSync(dir).mode & 0o777) !== RUN_DIR_MODE) chmodSync(dir, RUN_DIR_MODE);
  } catch (err: any) {
    if (err.code !== 'EPERM') throw err;
  }
}

export const RUN_DIR_MODE = 0o700;
export const SOCKET_MODE = 0o600;

export const RUNTIME_LOCK_NAME = 'apeironngn.lock';

/** The runtime lock of the run directory `runDir`, which is not necessarily this process's: null when it is missing or unreadable. */
export function readLockIn(runDir: string): LockInfo | null {
  try {
    const lock = JSON.parse(readFileSync(join(runDir, RUNTIME_LOCK_NAME), 'utf-8')) as unknown;
    return typeof lock === 'object' && lock !== null && !Array.isArray(lock) ? (lock as LockInfo) : null;
  } catch {
    return null;
  }
}

/** The runtime lock of the current run directory. */
export function readLock(): LockInfo | null {
  const dir = getRunDir(); // outside the try of `readLockIn`: a refusal to resolve the graph (an installed bundle that finds no root) is not "no lock"
  return readLockIn(dir);
}

/** The identity fields of a lock this code writes. */
function codeIdentity(): Pick<LockInfo, 'version' | 'protocol' | 'storedShape' | 'ops' | 'codeFingerprint' | 'build'> {
  return { version: readCliVersion(), protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS], codeFingerprint: computeCodeFingerprint(), build: readBuildInfo() };
}

/** Atomically claims the lock (exclusive create) — the only safe way to decide who starts the
 *  service when multiple `aperas service start`/`restart` invocations race. `projectId` and `pairs` are what the claiming invocation just resolved from the project config it
 *  found, the pairs written as real paths, recorded here so they survive into `markReady()`'s own rewrite below. */
export function claimLock(projectId: string, pairs: readonly GraphPair[], httpPort: number): 'claimed' | 'exists' {
  ensureRunDir();
  let fd: number;
  try {
    fd = openSync(getLockPath(), 'wx');
  } catch (err: any) {
    if (err.code === 'EEXIST') return 'exists';
    throw err;
  }
  const info: LockInfo = { pid: process.pid, socketPath: getSocketPath(), startedAt: new Date().toISOString(), status: 'starting', projectId, pairs: realPairs(pairs), httpPort, ...codeIdentity() };
  writeSync(fd, JSON.stringify(info));
  closeSync(fd);
  return 'claimed';
}

/** Replaces the pid of a lock that is still `starting` with the pid of the process just spawned for it. The claiming process is a short-lived CLI that may end while the service goes on starting, so only the spawned process says whether the start is alive. */
export function recordStartingPid(pid: number): void {
  const lock = readLock();
  if (lock === null || lock.status !== 'starting') return;
  writeFileSync(getLockPath(), JSON.stringify({ ...lock, pid }));
}

/** Called by the service itself once its socket is actually listening — overwrites the lock with
 *  its own real pid (the claimer may have been a short-lived CLI process, not the service) and the
 *  same project it was actually bound to (`service/service.ts`'s own `main()`, not re-resolved
 *  here), the pairs as real paths. */
export function markReady(projectId: string, pairs: readonly GraphPair[], httpPort: number): void {
  ensureRunDir();
  const info: LockInfo = { pid: process.pid, socketPath: getSocketPath(), startedAt: new Date().toISOString(), status: 'ready', projectId, pairs: realPairs(pairs), httpPort, ...codeIdentity() };
  writeFileSync(getLockPath(), JSON.stringify(info));
}

/** Rewrites the pairs of the lock of this service when its graphs change at run time (a graph made or dropped through the API): the lock keeps its pid, its start time and its status, and only says the new pairs, as real paths. A lock that is not this process's is left as it is. */
export function updateLockPairs(pairs: readonly GraphPair[]): void {
  const lock = readLock();
  if (lock === null || lock.pid !== process.pid) return;
  writeFileSync(getLockPath(), JSON.stringify({ ...lock, pairs: realPairs(pairs) }));
}

/** Generates a fresh per-run token and writes it to the run directory at mode 0600 — the trust
 *  anchor for the production HTTP+auth listener (discussion/webapp.md's "Auth for the in-service
 *  listener"). Called once, at service startup, alongside `claimLock`/`markReady`; the returned
 *  value is what the listener itself keeps in memory for `timingSafeEqual` comparisons, but it is
 *  still written to disk (mode 0600, same trust boundary as the lock/socket) so the token's
 *  existence and permissions can be verified independently of the listener that consumes it. */
export function writeToken(): string {
  ensureRunDir();
  const token = randomBytes(32).toString('hex');
  writeFileSync(getTokenPath(), token, { mode: 0o600 });
  return token;
}

export function readToken(): string | null {
  try {
    return readFileSync(getTokenPath(), 'utf-8');
  } catch {
    return null;
  }
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err.code !== 'ESRCH';
  }
}

export function clearLock(): void {
  for (const p of [getLockPath(), getSocketPath(), getTokenPath()]) {
    try {
      unlinkSync(p);
    } catch (err: any) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
}

// -- The lock beside the mirror --------------------------------------------------------------------------------------------------------------------------

/** What `<apeiron>/.state/service.lock` holds: the run directory of the service that serves this mirror, and nothing else. The pid, the version, the ports and the real roots of that service are in the
 *  runtime lock of that run directory, which the client claimed (`starting`) before it spawned the service, so it exists when the service writes this one. `.state/` is git-ignored, and the file is no file of
 *  the mirror (the mapping of `mirrorFiles.ts` names the `.jsonld` files only), so neither a dump nor the migration scripts, which glob `.state/*.jsonld`, see it. A lock written by earlier code has more
 *  fields (`pid`, `ports`, `apeironRoot`, ...); they are ignored, and the lock is read as its `runDir` says. */
export interface MirrorLock {
  /** The absolute path of the run directory of the service that wrote it. */
  runDir: string;
}

export const MIRROR_LOCK_NAME = 'service.lock';

export function mirrorLockPath(apeironRoot: string): string {
  return join(apeironRoot, STATE_DIRECTORY, MIRROR_LOCK_NAME);
}

/** The mirror lock as the file holds it, or null when there is none, when it cannot be read or when it names no run directory. */
export function readMirrorLock(apeironRoot: string): MirrorLock | null {
  try {
    const lock = JSON.parse(readFileSync(mirrorLockPath(apeironRoot), 'utf-8')) as unknown;
    return typeof lock === 'object' && lock !== null && typeof (lock as MirrorLock).runDir === 'string' && (lock as MirrorLock).runDir !== '' ? (lock as MirrorLock) : null;
  } catch {
    return null;
  }
}

/** Writes the mirror lock for this process, over a stale one: the run directory of this process, nothing else. The caller has checked that no live service holds the mirror (`mirrorLockStanding`). */
export function writeMirrorLock(apeironRoot: string): MirrorLock {
  const path = mirrorLockPath(apeironRoot);
  if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true });
  const lock: MirrorLock = { runDir: resolve(getRunDir()) };
  writeFileSync(path, JSON.stringify(lock));
  return lock;
}

/** Why a mirror lock is stale, and the mirror free (design/packaging.md, "The mirror lock"): `noRunDir` (the run directory does not exist), `noRuntimeLock` (no readable runtime lock there) and `deadPid`
 *  (it names a dead pid; for a `starting` lock the pid is the one `recordStartingPid` recorded, the process spawned for the start) are the cases of a service that was killed or crashed; `otherMirror` (its pairs do not
 *  name this mirror) is a copy of the mirror that carried the lock along; `ownRunDir` is the lock of an earlier service of this very run directory (this process holds the claim of the run directory, so the earlier
 *  one is gone); `unreadable` is a lock file that cannot be read or names no run directory. */
export type MirrorLockStale = 'unreadable' | 'ownRunDir' | 'noRunDir' | 'noRuntimeLock' | 'deadPid' | 'otherMirror';

/** What the lock beside a mirror says of that mirror. `held`: a live service other than this one serves it (its run directory, and the pid and the runtime lock read from there); `stale`: the cases above, with
 *  `runDir` (null for `unreadable`) and `detail` (the pid, or the apeiron directories the service serves); `none`: no lock file. */
export type MirrorLockStanding =
  | { kind: 'none' }
  | { kind: 'held'; runDir: string; pid: number; runtimeLock: LockInfo }
  | { kind: 'stale'; why: MirrorLockStale; runDir: string | null; detail?: string };

function sameDirectory(a: string, b: string): boolean {
  return realRoot(a) === realRoot(b);
}

/** Reads the lock beside a mirror and decides by the rules of the design whether a live service other than this one holds the mirror. The holder is found from the lock beside the mirror, its run directory, and the
 *  runtime lock there: a `starting` lock counts as live when its pid lives, like a `ready` one. Reads only. */
export function mirrorLockStanding(apeironRoot: string): MirrorLockStanding {
  if (!existsSync(mirrorLockPath(apeironRoot))) return { kind: 'none' };
  const lock = readMirrorLock(apeironRoot);
  if (lock === null) return { kind: 'stale', why: 'unreadable', runDir: null };
  const runDir = lock.runDir;
  if (sameDirectory(runDir, getRunDir())) return { kind: 'stale', why: 'ownRunDir', runDir };
  if (!existsSync(runDir)) return { kind: 'stale', why: 'noRunDir', runDir };
  const runtime = readLockIn(runDir);
  if (runtime === null || typeof runtime.pid !== 'number') return { kind: 'stale', why: 'noRuntimeLock', runDir };
  if (!isProcessAlive(runtime.pid)) return { kind: 'stale', why: 'deadPid', runDir, detail: String(runtime.pid) };
  const served = Array.isArray(runtime.pairs) ? runtime.pairs.map((p) => p.apeiron) : [];
  if (!served.includes(realRoot(apeironRoot))) return { kind: 'stale', why: 'otherMirror', runDir, detail: served.join(', ') };
  return { kind: 'held', runDir, pid: runtime.pid, runtimeLock: runtime };
}

/** The reason of a stale mirror lock as the log of the service says it. */
export function mirrorLockStaleReason(standing: Extract<MirrorLockStanding, { kind: 'stale' }>): string {
  switch (standing.why) {
    case 'unreadable': return 'the lock file cannot be read or names no run directory';
    case 'ownRunDir': return "it names this service's own run directory, so it was left by an earlier service of it that did not stop cleanly (killed, or crashed)";
    case 'noRunDir': return 'its run directory does not exist';
    case 'noRuntimeLock': return `its run directory holds no readable service lock (${RUNTIME_LOCK_NAME}): that service did not stop cleanly (killed, or crashed)`;
    case 'deadPid': return `the service lock of its run directory names a process that is gone (pid ${standing.detail}): that service did not stop cleanly (killed, or crashed)`;
    case 'otherMirror': return `the service of its run directory serves other mirrors (${standing.detail === '' ? 'none' : standing.detail}), not this one: this mirror is a copy`;
  }
}

/** Removes the mirror lock when it names this process's run directory: no other live service can have that run directory (the claim of the lock of a run directory is exclusive), so such a lock is this
 *  process's own or one an earlier service of it left. A lock that names another run directory is never removed, whatever it says. */
export function clearMirrorLock(apeironRoot: string): void {
  const lock = readMirrorLock(apeironRoot);
  if (lock === null || !sameDirectory(lock.runDir, getRunDir())) return;
  try {
    unlinkSync(mirrorLockPath(apeironRoot));
  } catch (err: any) {
    if (err.code !== 'ENOENT') throw err;
  }
}
