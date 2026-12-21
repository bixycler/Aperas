/**
 * ApeironNgn shared service process (Aperas-apeironngn-design.md §4 rollout step 5) — holds one
 * loaded `Db` (the engine, its maps and the files of the mirror, `shell/db.ts`) in memory across CLI invocations instead of every
 * `kg:xxx` script loading/dumping the whole mirror on its own. Listens on a Unix domain socket; every request is
 * serialized through `enqueue()` so concurrent connections never interleave store mutations.
 *
 * Each graph is flushed on its own (planning/core.md, Batch 11 step 8): the settings of the graphs (`graphConfig.ts`, `graphSettingsOf`, made at boot from the records of the
 * project config) give every graph its directory and its flush interval, one timer runs for each graph at its interval
 * (each content mirror every `flushIntervalMs` of its record, else 10 s, and the threads graph and the views graph, the project's own git-ignored graphs, every 3 s), and a graph is
 * flushed when it was written (`Db.changed`, which the write layer fills: an op does not say which graph it dirtied, the write layer knows) or
 * immediately when a request carries `flush: true`. Exits after 30 idle minutes or on SIGTERM/SIGINT, flushing every graph written either way.
 *
 * Started explicitly by `aperas service start`/`restart` (`kgService.ts`) — not meant to be run
 * directly, though doing so still works: the project is the one `resolveProjectConfig()` finds from the caller's directory, which for a spawned service is the
 * `APERAS_CWD` that `serviceClient.ts#spawnService` sets to the directory of the config the claimer found, and for a direct run is its own `APERAS_CWD` or working directory
 * (see `graphConfig.ts`). A direct run just skips the lock-claim race that only matters when going through the real `start`/`restart` path.
 *
 * The service serves every content mirror of the project (design/packaging.md, "Several content mirrors and the operations that take a path"): each is loaded, flushed on its
 * own interval and locked beside it, and so are the threads graph `threads.<projectId>` and the views graph `views.<projectId>` of the project (`.threads` and `.views` beside the config unless the config places them). A path
 * means the default graph, or the threads graph by the alias `.threads`; a node of another mirror is reached by its id.
 *
 * A mirror the load did not read in full (design/packaging.md, the rule for a load that rejects a document): when the load returns `rejected` or `errors`
 * the service refuses to start and a reload refuses to replace the graph in memory, naming the files and ids in the log and the response, because a flush
 * would write each file whole and remove what the load skipped. The start-anyway option (`--start-anyway` of `aperas service start`/`restart` and of
 * `aperas reload`) accepts such a load: before anything can flush, the raw documents the load skipped are copied to a side file next to their file
 * (`<file>.rejected-<UTC stamp>.json`, the files of the project graphs too), and the service works on the unaffected parts. The load's `warnings` are logged and the
 * service starts; the ids referenced and never defined (`dangling`) are logged as one warning and nothing more.
 *
 * Staleness: the `Db` held here is a snapshot from whenever it was last (re)loaded — nothing
 * notices `AperasKG/Apeiron/` changing on disk underneath it (e.g. a `git pull` merging someone
 * else's commit) on its own. `reloadStore()` is the fix, the revived TDB-era `kg:import`'s
 * equivalent: sweeps and flushes every written graph first (so no unflushed in-memory work is silently
 * discarded), then loads a fresh `Db`, swaps it in and frees the old one (`closeDb`: its graphs are dropped). Reachable directly
 * via `{ op: 'reload' }` (`kg:reload`), or implicitly via any op's own `reload: true` — the
 * reciprocal of a mutating op's `flush: true`: `flush` forces a sync *out* immediately after the
 * op runs, `reload` forces a sync *in* immediately before it does, so a write can pick up an
 * external change and persist the result in one round trip.
 *
 * That pre-reload flush is itself guarded (`flushGraph`'s `diverged` check):
 * the dump of the mirror writes each file whole, a blind full-file replace and not a merge, so
 * flushing this process's own pending mutation over a mirror file an *external* write already
 * changed would silently destroy that external content instead of picking it up. The guard compares
 * each file of the graph against what this process last read or wrote; a mismatch refuses
 * the flush (and whatever op triggered it) instead of overwriting, leaving the local mutation
 * pending for a human to reconcile. It's keyed on the hash, not on the graph being written alone — a pending
 * local edit with no external activity at all is the ordinary, harmless case.
 */

import { createServer, type Socket } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { atomicWriteFile, crashHookOf, removeLeftoverTemporaries } from '@aperas/core/shell/atomicWrite';
import { chmodSync, unlinkSync, readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { legacyRefusal, legacyWarning } from '@aperas/core/legacyState';
import { storedShapeRefusal } from '@aperas/core/storedShape';
import { migrationScriptPath } from '../migrationScript';
import { openDb, closeDb, loadRefusal, REFUSAL_SHOWN_IDS, isThreadScoped, hasFilesFolder, pathGraphs, artifactsRootOf, type Db, type Opened } from '@aperas/core/shell/db';
import { noFilesFolderRefusal } from '@aperas/core/shell/address';
import { DumpCache } from '@aperas/core/shell/dumpCache';
import { LiveBlockCounts } from '@aperas/core/shell/liveCounts';
import { warmUp } from './warmUp';
import { stampIfUnstamped } from '@aperas/core/storedShape';
import { skippedDocuments } from '@aperas/core/shell/mirrorLoad';
import { documentsText } from '@aperas/core/shell/mirrorFiles';
import type { GraphName } from '@aperas/core/apeironNgn/interface';
import type { GraphSettings, ProjectConfig } from '@aperas/core/graphConfig';
import { divergedFiles, stampBytes, stampOfFile, stampOfWrite, type Stamps } from './mirrorStamps';
import { sweepTombstones, tombstoneVacuousContainers, wrap, type TreeNode } from '@aperas/core/shell/node';
import { repairLinkIntegrity, startWriteWatch, countLiveBlocks, type WriteCheck } from '@aperas/core/shell/linkIntegrity';
import { LinkStatus, type StampTable } from '@aperas/core/shell/linkStatus';
import { graphStampOf, linkStatusPathOf, readLinkStatusFile, writeLinkStatusFile } from './linkStatusFile';
import { defaultMirrorOf, graphSettingsOf, graphsOfProject, readProjectConfig, resolveEffectiveThreadSizeCap, resolveProjectConfig, resolveServiceSettings, type SearchMode } from '@aperas/core/graphConfig';
import { getRunDir, ensureRunDir, SOCKET_MODE, getLockPath, getSocketPath, markReady, updateLockPairs, clearLock, readLock, writeToken, resolveHttpPort, writeMirrorLock, mirrorLockStanding, mirrorLockStaleReason, clearMirrorLock, mirrorLockPath } from './serviceLock';
import { projectIdentityOf } from './serviceClient';
import { PerfAccount, perfDirOf } from './perfAccount';
import { OpTrace, type TraceIds } from './perfTrace';
import { computeCodeFingerprint } from './codeVersion';
import { readCliVersion } from '../cliVersion';
import { searchAnswer } from './searchAnswer';
import { encodeMessage, decodeMessage, clientRefusal, clientRefusalOf, CONFLICT_RESOLUTION_HINT, START_ANYWAY_ENV, PROTOCOL, STORED_SHAPE, SERVICE_OPS, type HandshakeResult, type PingResult, type ServiceEnvelope, type ServiceIdentity, type ServiceRequest, type ServiceResponse } from './serviceProtocol';
import { StringDecoder } from 'node:string_decoder';
import { enterPathGraph } from '@aperas/core/shell/address';
import { ApiError, ROUTES, serveApi, type ApiDeps, type ExecuteResult } from './httpApi';
import { strayArgumentRefusal } from './strayArgument';
import { checkCreate, checkDrop, listGraphs, removeFromCatalog, writeNewGraph, type CatalogRequest } from './catalogApi';
import { settingsRequest } from './settingsApi';
import { checkAuth, allowedOrigins } from './listenerAuth';
import { serveStatic } from './staticServe';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** The webapp's built static assets — bundled alongside the CLI binary (Slice 16's `build.mjs`
 *  step) at `dist/web/`, sibling to the bundle itself, so this just works the same way whether
 *  `service.ts` is running from source under `tsx` or inlined into the packaged bundle (every
 *  module's `import.meta.url` collapses to the same bundle file's own location once esbuild
 *  flattens everything into one file — the built path is checked first for exactly that reason).
 *  In dev, falls back to `packages/web/dist`, built separately via `vite build` in that package. */
function resolveWebRoot(): string {
  const builtPath = resolve(__dirname, 'web');
  if (existsSync(builtPath)) return builtPath;
  return resolve(__dirname, '..', '..', '..', 'web', 'dist'); // service -> src -> cli -> packages -> web/dist
}
import { findDoc } from './docFiles';
import { projectionRefusal, type ProjectionRoot } from './projectionPath';
/** The graphs of the project that have a projection, each with its artifacts root, for `projectionRefusal`: the default graph, every content mirror with a files folder, and the threads graph. */
function projectionRoots(db: Db): ProjectionRoot[] {
  const roots: ProjectionRoot[] = [];
  for (const graph of pathGraphs(db)) {
    try { roots.push({ graph, root: resolve(artifactsRootOf(db, graph)), threads: graph === db.threadsGraph }); } catch { /* a graph with no projection has no file to name */ }
  }
  return roots;
}

/** The path arguments of a request, from the fields that hold one (`strayArgument.ts`). */
function pathArguments(req: ServiceRequest): string[] {
  const fields = req as unknown as Record<string, unknown>;
  return (['path', 'pathArg', 'ref', 'idArg', 'paths', 'base', 'after', 'before'] as const).flatMap((f) => (Array.isArray(fields[f]) ? fields[f] : [fields[f]]) as unknown[]).filter((a): a is string => typeof a === 'string');
}

/** The refusal that words a failed path argument that is a file of a projection (`projectionPath.ts`), or null: only an error that says the path is not a tracked one is read, so that what resolves, and every other failure, stays as it was. */
function projectionRefusalOf(db: Db, req: ServiceRequest, callerDirectory: string, err: unknown): string | null {
  if (!(err instanceof Error) || !/isn't a tracked artifact\/folder path/.test(err.message)) return null;
  const roots = projectionRoots(db);
  for (const arg of pathArguments(req)) {
    if (!err.message.includes(`'${arg}'`)) continue;
    const refusal = projectionRefusal(arg, callerDirectory, roots);
    if (refusal !== null) return refusal;
  }
  return null;
}

/** `resolve` reports a path that fails as a refusal in its result, not as an error: the refusal of a path of a projection is worded there too. */
function wordResolveRefusals(db: Db, req: ServiceRequest, result: unknown, callerDirectory: string): unknown {
  const nodes = (result as { nodes?: { input?: string; refusal?: string }[] } | null)?.nodes;
  if (!Array.isArray(nodes)) return result;
  const roots = projectionRoots(db);
  for (const node of nodes) {
    if (typeof node.refusal !== 'string' || typeof node.input !== 'string' || !/isn't a tracked artifact\/folder path/.test(node.refusal)) continue;
    const refusal = projectionRefusal(node.input, callerDirectory, roots);
    if (refusal !== null) node.refusal = refusal;
  }
  return result;
}
import { runTrack, runReverseTrack } from '../kgTrack';
import { runIngest } from '../kgIngest';
import { runUnfoldOp } from '../kgUnfold';
import { runFoldOp } from '../kgFold';
import { runZoomOp } from '../kgZoom';
import { runResolve } from '../kgResolve';
import { runInsert } from '../kgInsert';
import { runUpdate } from '../kgUpdate';
import { runRemove } from '../kgRemove';
import { runRevive } from '../kgRevive';
import { runRetype } from '../kgRetype';
import { runProject } from '../kgProject';
import { runTree } from '../kgTree';
import { runPathAddress } from '../kgPath';
import { runBacklinks } from '../kgBacklinks';
import { runShow } from '../kgShow';
import { runProfileCreate, runProfileList, runProfileRemove, runProfileCreateView, runProfileListView, runProfileRemoveView } from '../kgProfile';

const IDLE_TIMEOUT_MS = 30 * 60_000;

/** The files of the mirror that one graph's flush writes, from the mapping. */
function mirrorFilesOf(db: Db, root: string, graph: GraphName): string[] {
  return db.mapping.filter((m) => m.graph === graph).map((m) => resolve(root, m.file));
}

/** The stamps of files as they are on disk, keyed by the path of the file (`mirrorStamps.ts`). The dump writes each file whole, a blind full-file replace and not a merge,
 *  so overwriting a file that changed on disk since this process last read it would silently destroy whatever landed there (another process's `git pull`, a hand-edit). */
function stampAll(files: readonly string[]): Stamps {
  const stamps: Stamps = {};
  for (const file of files) stamps[file] = stampOfFile(file);
  return stamps;
}

/** Durable fallback for events that matter after the fact but would otherwise only ever reach
 *  `console.error` — which goes nowhere under the service's normal `stdio: 'ignore'` spawn
 *  (`serviceClient.ts#spawnService`: both the dev and built-bundle paths spawn detached with stdio
 *  ignored, unconditionally, so nothing printed here is ever visible in real use). Appends one line
 *  to a fixed, `getRunDir()`-based log file so a startup GC sweep or a shutdown-time flush refusal
 *  leaves a trace a human can actually go read later, instead of vanishing every single time.
 *  Best-effort: a logging failure must never take the service down. */
function logService(message: string): void {
  console.error(message);
  try {
    ensureRunDir();
    const dir = getRunDir();
    appendFileSync(join(dir, 'service.log'), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // best-effort only
  }
}

export function main(): void {
  // Computed once, at this process's own startup, from whatever source was on disk at that
  // moment — deliberately never recomputed afterward. `ping`'s response carries it so
  // `serviceClient.ts` can compare it against the *current* on-disk fingerprint and warn when
  // they've drifted apart, i.e. when this long-lived process is running code a later edit already
  // superseded (Node doesn't hot-reload; only a restart picks up a source change).
  const codeFingerprint = computeCodeFingerprint();

  // The one binding for this process's whole lifetime: the project config found from the caller's directory (for a spawned service, the `APERAS_CWD` the claimer set), read once.
  // Nothing here re-derives the working directory itself.
  // It changes only when a graph is made or dropped through the API (`adoptProject`), which reads the config and the catalog again.
  let project = resolveProjectConfig();
  const mirror = defaultMirrorOf(project);
  const contentDir = mirror.apeiron;

  // The account of the operations, the flushes and the passes over the whole graph (`perfAccount.ts`): counters in memory, shown by `aperas service status`, and the two files of the performance log in the cache directory.
  // The detail file, `perf.jsonl`, is written when the setting `perfLog` of the config says so (the file of the API, then `APERAS_PERF_LOG=1` or `0`, then the config; `resolveServiceSettings`); the summary file is always written. The event log below gets no line from it.
  const perf = new PerfAccount({ dir: perfDirOf(project.projectId), detail: resolveServiceSettings().perfLog.value });
  perf.trimSummary();
  /** Runs `fn`, gives its result, and counts the time it took as the pass `name` (also when it throws). */
  function timedPass<T>(name: string, fn: () => T, note?: string): T {
    const began = performance.now();
    try { return fn(); } finally { perf.pass(name, performance.now() - began, note); }
  }

  // Per-run trust anchor for the production HTTP+auth listener below (discussion/webapp.md's
  // "Auth for the in-service listener") — fresh every service start, same as the socket itself.
  const httpToken = writeToken();
  const httpPort = resolveHttpPort();
  const httpSettings = resolveServiceSettings();
  const httpBind = httpSettings.httpBind.value;

  /** What this service says of itself, in its lock and to every ping: the project id and the real pairs of its mirrors, its version, its protocol and the fingerprint of its code. A client
   *  compares them with what it resolved and refuses another project or older code; this service refuses in turn a request without a matching identity (`handleConnection`). */
  let identity: ServiceIdentity = { ...projectIdentityOf(project), version: readCliVersion(), protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS], codeFingerprint };

  /** Ends the start: the lock is cleared so that the client's wait ends at once and `aperas service start` can say why from the log; the mirror lock too, when this process wrote it. */
  const refuseToStart = (why: string): never => {
    logService(`[ApeironNgn service] REFUSING TO START: ${why}`);
    for (const m of graphsOfProject(project)) clearMirrorLock(m.apeiron); // only a lock that names this run directory is removed, never another service's
    clearLock();
    process.exit(1);
  };

  // The older layout (design/packaging.md, "The migration of the legacy state directory"): legacy state present and none of the new directories refuses the start, before any graph is opened or lock written
  // (the client refuses first, in `kgService.ts`; a service run directly meets the same check); legacy state left beside a new directory is logged once, below, and never read.
  const legacyScript = migrationScriptPath();
  const legacy = legacyRefusal(project, legacyScript);
  if (legacy !== null) refuseToStart(legacy);
  // The stored shape (design/packaging.md, the handshake; planning/core.md, piece 3 of Batch 19): a mirror stamped with another shape than this code stores (none is shape 0) is refused before any graph is opened or lock written.
  const shapeRefusal = storedShapeRefusal(graphsOfProject(project));
  if (shapeRefusal !== null) refuseToStart(shapeRefusal);

  // The settings of the graphs (directory and flush interval of each) are made from the records of the project, once, and used for every load of this process.
  // A hook of the tests: `APERAS_TEST_STATE_FLUSH_MS` shortens the interval of the two project graphs, the threads graph and the views graph, so that a case reaches their timer without waiting for 3 s.
  const stateFlushMs = Number(process.env.APERAS_TEST_STATE_FLUSH_MS);
  const settingsOf = (of: ProjectConfig): readonly GraphSettings[] => graphSettingsOf(of)
    .map((g) => (g.role !== 'default' && g.role !== 'content' && Number.isFinite(stateFlushMs) && stateFlushMs > 0 ? { ...g, flushIntervalMs: stateFlushMs } : g));
  let settings: readonly GraphSettings[] = settingsOf(project);
  logService(`[ApeironNgn service] Serving ${project.mirrors.length} content mirror(s): ${project.mirrors.map((m) => `${m.graphId}${m.graphId === project.defaultGraph ? ' (default)' : ''}: ${m.apeiron}`).join('; ')}; the project graphs: ${[project.threads, project.views].map((g) => `${g.graphId}${g.implicit ? ' (implicit)' : ''}: ${g.apeiron}`).join('; ')}.`);
  const legacyLeft = legacyWarning(project, legacyScript);
  if (legacyLeft !== null) logService(`[ApeironNgn service] ${legacyLeft}`);
  logService(`[ApeironNgn service] Flush intervals: ${settings.map((g) => `${g.graph} ${g.flushIntervalMs} ms`).join(', ')}.`);

  const startAnyway = process.env[START_ANYWAY_ENV] === '1';

  /** Logs what a load says besides its problems, and copies the documents it skipped to a side file before anything can flush over them. */
  function acceptLoad(opened: Opened, atBoot: boolean): void {
    if (atBoot) logService(`[ApeironNgn service] Loaded ${opened.load.documents + opened.load.embedded} record(s) from ${contentDir}.`);
    for (const warning of opened.warnings) logService(`[ApeironNgn service] WARNING: ${warning}`);
    if (opened.load.dangling.length > 0) {
      const shown = opened.load.dangling.slice(0, 10).join(', ');
      logService(`[ApeironNgn service] WARNING: ${opened.load.dangling.length} id(s) referenced and never defined: ${shown}${opened.load.dangling.length > 10 ? ', …' : ''}`);
    }
    // A container entry the load dropped for an id recorded in another graph (a move across graphs cut by a crash after the receiver's file of containers) is still in its file: the graph is written at the next flush, which clears it.
    for (const graph of opened.load.stale) opened.db.changed.add(graph);
    const refusal = loadRefusal(opened.load);
    if (refusal === undefined && opened.load.resolved.length === 0) return;
    if (opened.load.resolved.length > 0) logService(`[ApeironNgn service] START-ANYWAY: ${opened.load.resolved.length} id(s) carried by more than one document, each settled by the parent rule: ${opened.load.resolved.map((r) => `${r.id} (kept in ${r.kept}, dropped in ${r.dropped.join(', ')})`).join('; ')}`);
    if (refusal !== undefined) logService(`[ApeironNgn service] START-ANYWAY: ${refusal}`);
    for (const path of saveSkipped(opened)) logService(`[ApeironNgn service] The documents the load skipped are copied to ${path}.`);
    // A copy the parent rule dropped is still in its file: the graph of that file is written at the next flush, so that no start after meets the repeated id again (the side file holds the copy).
    for (const r of opened.load.resolved) for (const file of r.dropped) for (const m of opened.db.mapping) if (resolve(contentDir, m.file) === file) opened.db.changed.add(m.graph);
  }

  /** Copies the raw documents the load skipped to a side file next to their file; a file already copied with the same documents is not copied again. Gives the paths written. */
  function saveSkipped(opened: Opened): string[] {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const written: string[] = [];
    for (const { file, documents } of skippedDocuments(contentDir, opened.db.mapping, opened.load)) {
      const text = documentsText(documents);
      const base = `${file}.rejected-`;
      const present = readdirSync(dirname(file)).filter((name) => join(dirname(file), name).startsWith(base) && name.endsWith('.json'));
      if (present.some((name) => readFileSync(join(dirname(file), name), 'utf-8') === text)) continue;
      const side = `${base}${stamp}.json`;
      writeFileSync(side, text);
      written.push(side);
    }
    return written;
  }

  const opened = timedPass('load', () => openDb(contentDir, settings, project.configPath, { keepByParent: startAnyway }), 'start');
  let store: Db = opened.db;
  /** The link status (`core/src/shell/linkStatus.ts`): the broken links of every graph, node by node, kept current by the writes and brought in step with the files at a start and a reload. Made by the first gate, in `startupSweep`. */
  let linkStatus: LinkStatus | undefined;
  /** Set when the status could not be kept current (a settle failed): the next reader makes it again by a full sweep. */
  let linkStatusStale = false;
  const linkStatusPath = linkStatusPathOf(project.projectId);
  /** Tells the status every node a write names; a store that replaces this one is watched in turn. */
  const watchStore = (db: Db): void => { db.watchers.push((id) => linkStatus?.note(id)); };
  watchStore(store);
  /** The serialized documents of the store's files (`dumpCache.ts`): a flush serializes again only what was written since the last one. Made again with each store. */
  let dumpCache = new DumpCache(store.engine);
  /** The count of live blocks of each document of the threads graph (`liveCounts.ts`), taken once and moved by each write: the `threadSize` warning reads it. Made again with each store. */
  let liveCounts = new LiveBlockCounts(store);
  const bootRefusal = loadRefusal(opened.load);
  if (bootRefusal !== undefined && !startAnyway) {
    logService(`[ApeironNgn service] Loaded ${opened.load.documents + opened.load.embedded} record(s) from ${contentDir}.`);
    for (const warning of opened.warnings) logService(`[ApeironNgn service] WARNING: ${warning}`);
    // the log holds the whole list; the line the client prints from it names REFUSAL_SHOWN_IDS ids, the count, and where the rest is
    logService(`[ApeironNgn service] Refused documents, the full list: ${bootRefusal}`);
    const shortRefusal = loadRefusal(opened.load, { limit: REFUSAL_SHOWN_IDS, fullListIn: join(getRunDir(), 'service.log') });
    refuseToStart(`${shortRefusal} (to work on the unaffected parts and fix the affected ones in memory: aperas service start --start-anyway)`);
  }
  acceptLoad(opened, true);

  // The lock beside each mirror (`Apeiron/.state/service.lock`, the run directory only), taken once the mirrors are read and before anything is bound: a second service on this mirror through another run
  // directory (a leftover `APERAS_RUNTIME_DIR`, two configs naming one graph) would otherwise flush over this one's files, and the handshake, which compares a client with its own service, cannot see it.
  // The holder is found from the lock: its run directory, then the runtime lock there (`mirrorLockStanding`). A live holder refuses this start, naming the pid read from that runtime lock; a lock that is stale
  // (the run directory is missing, its runtime lock names a dead pid, its pairs do not name this mirror, or it is the lock of an earlier service of this run directory) is written over, with a word in the log.
  // The holder of every mirror is checked before any lock is written: a live holder of any one refuses the start, naming the mirror, and this process has written none yet.
  // A project always has at least three graphs (its content mirror, the threads graph and the views graph), so the text names the graph that is held.
  const named = (m: { graphId: string; apeiron: string }): string => `the mirror ${m.graphId} (${m.apeiron})`;
  const beside = (m: { graphId: string }): string => `beside the mirror ${m.graphId}`;
  const standings = graphsOfProject(project).map((m) => ({ m, standing: mirrorLockStanding(m.apeiron) }));
  for (const { m, standing } of standings) {
    if (standing.kind === 'held') refuseToStart(`another service (pid ${standing.pid}, run directory ${standing.runDir}) serves ${named(m)}; stop it first (its lock is ${mirrorLockPath(m.apeiron)})`);
  }
  // The client claims the runtime lock (`starting`) before it spawns this service, in `start`, `restart` and `serve` alike, and the test harness starts through `start`; the mirror lock names this run directory, and a
  // second service finds the holder in the runtime lock there. A service run directly, with no client behind it, has none: its mirror locks read as stale to any other service, so the log says so.
  if (readLock() === null) logService(`[ApeironNgn service] WARNING: no service lock (${getLockPath()}) was claimed for this run directory before this service started: the lock beside a mirror names it, and another service would find no holder there.`);
  for (const { m, standing } of standings) {
    if (standing.kind === 'stale') logService(`[ApeironNgn service] A stale service lock ${beside(m)}${standing.runDir === null ? '' : ` (run directory ${standing.runDir})`} is written over: ${mirrorLockStaleReason(standing)}.`);
    writeMirrorLock(m.apeiron);
  }

  // A write killed between the temporary file and the rename leaves `<file>.tmp-<pid>` beside the mirror file; no other service holds these mirrors now, so the leftovers are the dead one's.
  const leftovers = removeLeftoverTemporaries(store.graphs.flatMap((g) => mirrorFilesOf(store, contentDir, g)));
  if (leftovers.length > 0) logService(`[ApeironNgn service] Removed ${leftovers.length} temporary file(s) a killed write left: ${leftovers.join(', ')}.`);

  /** The stamps of the files of each graph as this process last read or wrote them, and the standing conflict of each graph. */
  const stamps = new Map<GraphName, Stamps>();
  const conflicts = new Map<GraphName, string | null>();
  const stampGraphs = (): void => {
    for (const graph of store.graphs) {
      stamps.set(graph, stampAll(mirrorFilesOf(store, contentDir, graph)));
      conflicts.set(graph, null);
    }
  };
  stampGraphs();
  // The three settings the HTTP API may change at run time (`settingsApi.ts`) are read at the start and again at every `reload`, and nowhere between: a value set through the API applies at the next one.
  let tombstoneGraceSeconds = 0;
  let search: SearchMode = 'off';
  const applyRuntimeSettings = (): void => {
    const settings = resolveServiceSettings();
    for (const warning of settings.warnings) logService(`[ApeironNgn service] Warning: ${warning}`);
    tombstoneGraceSeconds = settings.tombstoneGraceSeconds.value;
    logService(`[ApeironNgn service] Tombstone window: ${tombstoneGraceSeconds} s.`);
    search = settings.search.value;
    logService(`[ApeironNgn service] Search: ${search}.`);
    // Only a setting other than `off` loads the search module; with `off` nothing of search is evaluated, and no timer, queue or schema field exists for it.
    if (search !== 'off') import('./searchModule').catch((e: unknown) => logService(`[ApeironNgn service] The search module did not load: ${e instanceof Error ? e.message : String(e)}`));
    if (perf.detailOn !== settings.perfLog.value) { perf.setDetail(settings.perfLog.value); logService(`[ApeironNgn service] Performance log detail: ${settings.perfLog.value ? 'on' : 'off'}.`); }
  };
  applyRuntimeSettings();
  const threadSizeCap = resolveEffectiveThreadSizeCap();
  logService(`[ApeironNgn service] Thread size cap: ${threadSizeCap} blocks.`);

  // Standing result of the last corpus-wide link-integrity sweep (startup/reload), attached to every
  // response the same way the conflicts are — see `serviceProtocol.ts#ServiceResponse`.
  let linkWarning: string | null = null;
  /** The trace of the operation running, while the detail log is on (`handle`); `checkedWrite` adds what the write created to it. */
  let opTrace: OpTrace | undefined;

  /** The conflicts as a response carries them: `content` is those of the content mirrors (each text names its graph), `state` those of the two legacy graphs. Recorded at the service level, rather than only thrown to whichever
   *  single request happened to hit it: the timers hit `flushGraph` too, with no request behind them to surface an error to — without this, a conflict the *timer*
   *  discovers would sit pending forever, with nothing ever telling anyone. `handleConnection` below attaches it to *every* response it sends, regardless of
   *  that request's own `op` — so a conflict "emerges" on the very next `kg:xxx` call of any kind, not just a `flush`/`reload`. */
  function standingConflict(): { content?: string; state?: string } | undefined {
    const isContent = (graph: GraphName): boolean => store.mirrors.some((m) => m.graph === graph);
    const texts = (content: boolean): string | undefined => {
      const found = [...conflicts].filter(([graph, text]) => text && isContent(graph) === content).map(([, text]) => text);
      return found.length > 0 ? found.join(' ') : undefined;
    };
    const content = texts(true);
    const state = texts(false);
    return content || state ? { content, state } : undefined;
  }

  /** The rules of the sweep, at the boundaries where the service runs them: a container that holds nothing live is tombstoned (the boot rule), then the engine's
   *  sweep deletes the tombstones nothing reaches, graph by graph. A graph written by either is flushed by the caller. */
  function sweeps(): { tombstoned: number; pruned: number } {
    return timedPass('tombstoneGc', () => {
      const { tombstoned } = tombstoneVacuousContainers(store);
      // the grace window: a tombstone stamped within it stays (the cutoff is made once for the call; 0 deletes at once)
      const { pruned } = sweepTombstones(store, tombstoneGraceSeconds > 0 ? new Date(Date.now() - tombstoneGraceSeconds * 1000).toISOString() : undefined);
      return { tombstoned, pruned };
    });
  }

  // Startup GC (Aperas-apeironngn-design.md §5) — the same sweeps `reloadStore`/
  // `clobberFlush`/`shutdown` already run at their own explicit boundaries, run here too so a
  // backlog never survives indefinitely across however many restarts land between one real
  // (non-`--discard`) `reload`/`clobber`/graceful shutdown and the next. Must flush immediately
  // rather than just mark the graph written and rely on the periodic timer or some later, unrelated mutation to
  // carry it along: at cold boot, disk can't have diverged yet (this store was just loaded from
  // it), so this flush is guaranteed to succeed. Deferring it is what let a real backlog (four
  // already-tombstoned blocks from earlier the same day) survive 8+ hours and several restarts
  // untouched — computed in memory every boot, never once written back, gone the moment the
  // process exited before anything else happened to flush.
  const bootSweep = sweeps();
  if (bootSweep.tombstoned > 0 || bootSweep.pruned > 0) {
    logService(`[ApeironNgn service] Startup GC: cleaned ${bootSweep.pruned} unreachable tombstone(s), ${bootSweep.tombstoned} vacuous container(s).`);
    flushAll();
  }

  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => T | Promise<T>): Promise<T> {
    const result = queue.then(fn, fn);
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Writes the files of one graph of the mapping, whole, from the cache of serialized documents: the bytes `dumpMirror` writes. The graphs of the whole mapping are read
   *  across: a node's container may be in a graph whose files are not written now. A directory written into that has no `storedShape` gets the current one, as `dumpMirror` does. */
  function writeGraph(graph: GraphName): void {
    const began = performance.now();
    const written: Stamps = {};
    let bytes = 0;
    const crash = crashHookOf(); // the test hook of the crash test, made once for the flush; undefined unless APERAS_TEST_CRASH_AT is set
    for (const { kind, file } of store.mapping.filter((m) => m.graph === graph)) {
      const path = resolve(contentDir, file);
      const text = dumpCache.text(graph, kind);
      mkdirSync(dirname(path), { recursive: true });
      atomicWriteFile(path, text, crash); // temporary file, fsync, rename, fsync of the directory
      stampIfUnstamped(dirname(path));
      // The stamp is the hash of the text just written and the facts of the file the rename left (taken after it, so that a new inode is the one the stamp holds); nothing is read back.
      written[path] = stampOfWrite(path, text);
      bytes += stampBytes(written[path]!);
      crash?.('between-files');
    }
    stamps.set(graph, written);
    perf.flushed(graph, performance.now() - began, bytes);
    store.changed.delete(graph);
    store.receiving.delete(graph);
    conflicts.set(graph, null);
  }

  /** Flushes one graph if it was written. Keyed on an actual content-hash mismatch, not on the graph being written alone: that only means *this* process has a pending
   *  local mutation, which is the common, harmless case (no external write at all) — refusing on it by itself would nag on every ordinary flush. Only a genuine
   *  divergence since the last read/write is worth refusing over; when one's found, the write is skipped entirely (nothing partially overwritten) and the local
   *  mutation stays pending in memory (the graph still written) for the caller to resolve and retry. */
  function flushGraph(graph: GraphName): void {
    if (!store.changed.has(graph)) return;
    // A graph that received a node moved out of another is written before any other (a crash between the files then leaves the record in both and never in none); when its write is refused, nothing else is written, since this graph may be the one the record left.
    if (!store.receiving.has(graph)) for (const receiver of [...store.receiving]) flushGraph(receiver);
    const bad = divergedFiles(mirrorFilesOf(store, contentDir, graph), stamps.get(graph) ?? {});
    if (bad.length > 0) {
      // A file is named relative to the directory of its graph; a project graph (the threads graph, the views graph) and one of several content mirrors are named by their id too, since the name of a kind file alone is no place.
      const directory = store.settings.find((g) => g.graph === graph)!.directory;
      const isContent = store.mirrors.some((m) => m.graph === graph);
      const text = `${bad.map((file) => (isContent && store.mirrors.length === 1 ? relative(directory, file) : `${graph}: ${relative(directory, file)}`)).join(', ')} changed on disk since this service last read it — an external ` +
        `process (another git pull, a hand-edit) wrote to the mirror while this service held unflushed local changes.`;
      conflicts.set(graph, text);
      throw new Error(`Refusing to flush: ${text} ${CONFLICT_RESOLUTION_HINT}`);
    }
    writeGraph(graph);
  }

  /** Flushes every graph that was written, each on its own: a divergence in one must not skip the others (they are unrelated files). The first refusal is thrown once all were tried. */
  function flushAll(): void {
    let first: Error | undefined;
    for (const graph of store.graphs) {
      try { flushGraph(graph); } catch (err: any) { first ??= err; }
    }
    if (first) throw first;
  }

  /** The stamp of each graph, from the stamps of its mirror files (`stamps`): the hashes of the files as this process last read or wrote them and the code version of the check. A graph that is written and not flushed, or has a standing
   *  conflict, has none (`null`): its files are not what the status describes. With `onlyFlushed` false the graphs written count too, for a store just read from the files, which has none written. */
  function stampTable(): StampTable {
    const table = new Map<GraphName, string | null>();
    for (const graph of store.graphs) {
      if (store.changed.has(graph) || conflicts.get(graph)) { table.set(graph, null); continue; }
      const known = stamps.get(graph) ?? {};
      table.set(graph, graphStampOf(store.mapping.filter((m) => m.graph === graph).map((m) => ({ name: m.file, hash: known[resolve(contentDir, m.file)]?.hash ?? null }))));
    }
    return table;
  }

  /** Makes the findings again of the nodes the writes of the operation named. A failure never fails the operation: the status is marked stale and the next reader sweeps. */
  function settleLinkStatus(): void {
    if (linkStatus === undefined || !linkStatus.unsettled) return;
    try {
      const began = performance.now();
      const made = linkStatus.settle(store);
      if (made > 0) perf.pass('linkSettle', performance.now() - began, `${made} node(s)`);
    } catch (err: any) {
      linkStatusStale = true;
      logService(`[ApeironNgn service] The link status could not be kept current (${err?.message ?? err}); the next check makes it again by a full sweep.`);
    }
  }

  /** The status as a reader sees it now: settled, and made again by a full sweep when it is stale. */
  function currentLinkStatus(): LinkStatus {
    if (linkStatus === undefined || linkStatusStale) return sweepLinkStatus('made again');
    settleLinkStatus();
    return linkStatus;
  }

  /** The status made by a full sweep of every graph, whatever is stored or held: a new status has no record of a graph, so `reconcile` sweeps the project. */
  function sweepLinkStatus(why: string): LinkStatus {
    linkStatus = new LinkStatus();
    linkStatusStale = false;
    const r = timedPass('linkSweep', () => linkStatus!.reconcile(store, stampTable()), why);
    logService(`[ApeironNgn service] Link status ${why}: ${r.nodes} node(s), ${r.broken} finding(s).`);
    return linkStatus;
  }

  /** Writes the status to its cache file, stamped with the graphs that are flushed; a failure is logged and goes no further. */
  function saveLinkStatus(why: string): void {
    if (linkStatus === undefined || linkStatusStale) return;
    try {
      const bytes = timedPass('linkStatusSave', () => { linkStatus!.vouch(stampTable()); return writeLinkStatusFile(linkStatusPath, linkStatus!.serialize()); }, why);
      logService(`[ApeironNgn service] Link status saved (${why}): ${bytes} byte(s).`);
    } catch (err: any) {
      logService(`[ApeironNgn service] The link status was not saved (${why}): ${err?.message ?? err}`);
    }
  }

  /** Corpus-wide link-integrity sweep (~0.6s, measured), run at the two boundaries where the graph
   *  can have changed without this process doing it: cold boot, and `reload`. Sets/clears the
   *  standing `linkWarning` rather than throwing — a broken link is a data problem to report, never
   *  a reason to refuse an unrelated request. Never repairs: the known workaround for the still-
   *  unreproduced regression in `issues/linking.md` is "re-run the identical write and it sticks,"
   *  and a silent auto-retry here would destroy the evidence that bug is still being hunted with. */
  function corpusLinkSweep(context: string): void {
    try {
      // The two gates of the link status (`LinkStatus.reconcile`): a graph whose files are the ones the status was made for costs nothing, a graph whose files changed has the nodes that changed and the citers of those that came or went
      // checked, and a status that is missing, unreadable, of another version or without a graph is made by one sweep of the whole project.
      if (linkStatus === undefined) {
        const read = readLinkStatusFile(linkStatusPath);
        if (read.status === null && read.why !== 'absent') logService(`[ApeironNgn service] The link status file ${linkStatusPath} is ignored: ${read.why}.`);
        linkStatus = read.status ?? new LinkStatus();
        linkStatusStale = false;
      }
      const reconciled = timedPass('linkSweep', () => linkStatus!.reconcile(store, stampTable()), context);
      logService(reconciled.mode === 'coarse'
        ? `[ApeironNgn service] Link status (${context}): coarse gate, the files of every graph are the ones it was made for; nothing swept; ${reconciled.nodes} node(s), ${reconciled.broken} finding(s).`
        : `[ApeironNgn service] Link status (${context}): ${reconciled.mode === 'full' ? 'full sweep' : 'fine gate'} of ${reconciled.graphs.join(', ')}: ${reconciled.hashed} node(s) hashed, ${reconciled.rechecked} checked, ${reconciled.added} new, ${reconciled.removed} gone; ${reconciled.nodes} node(s), ${reconciled.broken} finding(s).`);
      if (reconciled.mode !== 'coarse') saveLinkStatus(context);
      const report = linkStatus.report();
      if (report.discrepancies.length === 0) {
        linkWarning = null;
        return;
      }
      const blocks = report.discrepancies.map((d) => d.blockId).join(', ');
      linkWarning =
        `${report.discrepancies.length} live block(s) cite a resolvable target that's missing from their own '.links' ` +
        `(found at ${context}): ${blocks}. Run 'aperas check-links --verbose' for detail, ` +
        `'aperas check-links --repair' to re-resolve them.`;
      logService(`[ApeironNgn service] LINK INTEGRITY: ${linkWarning}`);
    } catch (err: any) {
      linkStatusStale = true; // a gate that stopped half way leaves a status nobody may read: the next reader makes it again
      logService(`[ApeironNgn service] Link integrity sweep (${context}) failed — ${err.message}`);
    }
  }

  /** Attaches to the op's own result what the write itself broke, right where the caller is already reading its `Links: N resolved…` summary — the exact line that reported success while `.links` came back empty in both recorded
   *  incidents. The check reads the nodes the write changed and the citers of what it removed (`startWriteWatch`, planning/core.md, Batch 20, piece 1), and not every block of the owning artifact, so a write costs what the write costs
   *  whichever artifact it is in; what was already wrong in a changed block is not reported again.
   *
   *  Also splices on a `threadSize` warning (design/aperas-skill.md's Threads) when a changed block stands in a `.threads/`-scoped artifact whose live-block count is over `threadSizeCap`, counted from the lists of containment
   *  after the write. Appears on *every* write past the cap, not just the one that crossed it: unlike `linkBreakage` (a regression to flag once), a thread over its cap stays worth nagging about until it's actually pruned. */
  function withLinkCheck<T extends object>(result: T, check: WriteCheck | null): T {
    if (!check) return result;
    let out = result;
    if (check.introduced.length > 0) out = { ...out, linkBreakage: check.introduced };
    for (const owner of check.owners) {
      if (!isThreadScoped(store, owner)) continue;
      const count = liveCounts.count(owner) ?? countLiveBlocks(store, owner);
      if (count > threadSizeCap) {
        const artifactPath = (wrap(store, owner) as unknown as TreeNode).toDisplayPath();
        out = { ...out, threadSize: { count, cap: threadSizeCap, artifactPath } };
        break;
      }
    }
    return out;
  }

  /** Runs a mutating op under the write layer's record of what it changes, and checks the write: the op's result with what the write broke attached. A check that fails never fails the write. `flush` runs between the two, as the write's own flush always has. */
  function checkedWrite<T extends object>(run: () => T, flush: boolean): T {
    const watch = startWriteWatch(store);
    // While an operation is traced (`perfTrace.ts`), the nodes that were there before the write are kept, so that what it created is the rest of what it touched.
    const trace = opTrace;
    const existed = new Set<string>();
    const before = trace === undefined ? watch.before : (id: string, how: Parameters<typeof watch.before>[1]) => { existed.add(id); watch.before(id, how); };
    const { value, touched } = store.write.record(run, before);
    if (trace !== undefined) { try { trace.created(touched, existed); } catch { /* a trace never fails a write */ } }
    if (flush) flushAll();
    let check: WriteCheck | null = null;
    try { check = watch.finish(touched); } catch { check = null; }
    return withLinkCheck(value, check);
  }

  /** Sweeps and flushes every written graph, then loads a fresh `Db` from disk, swaps it in and frees the old one — see this file's own doc comment for why. A divergence
   *  during the flush propagates out of this function too — a reload that can't safely flush first refuses rather than silently discarding the external
   *  change it exists to pick up — unless `discard` says to drop the pending local mutation
   *  instead of trying to preserve it, the deliberate, explicit way to resolve a conflict in
   *  favor of the external change (`kg:reload --discard`; never implied by any op's own bare
   *  `reload: true`, which always takes the safe, preserving path — a read shouldn't have the
   *  side effect of silently dropping someone else's pending write). A load that did not read the mirror in full refuses the reload and the graph in memory
   *  (with its pending changes) stays as it is, unless `anyway` accepts it (see the doc comment of this file). */
  function reloadStore(discard = false, anyway = false): {
    recordCount: number;
    documentCount: number;
    prunedTombstones: number;
    tombstonedContainers: number;
    freedGraphs: number;
  } {
    return timedPass('reload', () => reloadStoreRun(discard, anyway));
  }

  /** A reload that also changes the graphs the service serves: `project` is the config and catalog read again (a graph made or dropped through the API), and `afterFlush` runs once what is pending is written and before the files are read, where a drop asks the engine whether anything points into the graph. */
  interface Rebuild { project: ProjectConfig; afterFlush?: () => void }

  function reloadStoreRun(discard: boolean, anyway: boolean, next?: Rebuild): {
    recordCount: number;
    documentCount: number;
    prunedTombstones: number;
    tombstonedContainers: number;
    freedGraphs: number;
  } {
    let tombstoned = 0;
    let pruned = 0;
    const target = next?.project ?? project;
    const targetSettings = next === undefined ? settings : settingsOf(next.project);
    // A mirror whose stored shape is not this code's (a pull of unmigrated files) is not read, whatever `anyway` says; the graph in memory is kept.
    const shapeWhy = storedShapeRefusal(graphsOfProject(target));
    if (shapeWhy !== null) throw new Error(`Refusing to reload, the graph in memory is kept: ${shapeWhy}`);
    // A graph the rebuild adds is not locked by another service (the lock beside a mirror, as at the start).
    if (next !== undefined) {
      for (const added of graphsOfProject(target).filter((g) => !graphsOfProject(project).some((o) => o.graphId === g.graphId))) {
        const standing = mirrorLockStanding(added.apeiron);
        if (standing.kind === 'held') throw new Error(`Refusing to rebuild, the graphs are kept: another service (pid ${standing.pid}, run directory ${standing.runDir}) serves the mirror ${added.graphId} (${added.apeiron}).`);
      }
    }
    applyRuntimeSettings();
    if (!discard) {
      // Mark-and-sweep tombstone GC (Aperas-apeironngn-design.md §5) — run here, not discarded:
      // this is exactly the "next service startup/reload" boundary the design settled on, and
      // the flush right after writes every graph the sweeps changed, so a pruned tombstone
      // reliably stays gone rather than reappearing from the very load this triggers below.
      // Skipped on `discard`, since that path throws away in-memory state instead of flushing it.
      ({ tombstoned, pruned } = sweeps());
      flushAll();
    }
    next?.afterFlush?.();
    // What is on disk is read after the flush; with `discard` it is read before the pending changes are given up, so that a load that cannot be accepted leaves them.
    const result = timedPass('load', () => openDb(contentDir, targetSettings, target.configPath, { keepByParent: anyway }), next === undefined ? 'reload' : 'rebuild');
    const refusal = loadRefusal(result.load);
    if (refusal !== undefined && !anyway) {
      closeDb(result.db);
      logService(`[ApeironNgn service] Reload refused, the graph in memory is kept: ${refusal}`);
      const shortRefusal = loadRefusal(result.load, { limit: REFUSAL_SHOWN_IDS, fullListIn: join(getRunDir(), 'service.log') });
      throw new Error(`Refusing to reload: ${shortRefusal} (to accept it and work on the unaffected parts: aperas reload --start-anyway)`);
    }
    // What the status describes is the graph in memory, flushed above; the stamps it is vouched for are those of the files this process last wrote, before the load below replaced them. A graph still written (a refused flush, `discard`) is not vouched for.
    settleLinkStatus();
    linkStatus?.vouch(stampTable());
    const old = store;
    store = result.db;
    watchStore(store);
    dumpCache.dispose();
    dumpCache = new DumpCache(store.engine);
    liveCounts.dispose();
    liveCounts = new LiveBlockCounts(store);
    const freed = closeDb(old);
    stampGraphs();
    if (next !== undefined) adoptProject(next.project, targetSettings);
    acceptLoad(result, false);
    const records = result.load.documents + result.load.embedded;
    const gcParts: string[] = [];
    if (pruned) gcParts.push(`${pruned} unreachable tombstone(s) pruned`);
    if (tombstoned) gcParts.push(`${tombstoned} vacuous container(s) tombstoned`);
    logService(
      `[ApeironNgn service] Reloaded ${records} record(s), ${result.load.documents} document(s); ${freed.length} graph(s) of the old store freed.` +
        (gcParts.length > 0 ? ` GC: ${gcParts.join(', ')}.` : '')
    );
    // The other boundary where the graph can have changed without this process doing it — a reload
    // exists precisely to pick up someone else's write, which is exactly when a link can arrive
    // already broken.
    corpusLinkSweep('reload');
    return { recordCount: records, documentCount: result.load.documents, prunedTombstones: pruned, tombstonedContainers: tombstoned, freedGraphs: freed.length };
  }

  /** The other side of `reloadStore(discard: true)`: resolves a conflict in favor of the *local*
   *  mutation instead, by writing current memory over disk unconditionally — no divergence
   *  check, and every graph is written whether it was or not. Deliberately its own explicit op (`kg:flush --clobber`) rather than a flag
   *  folded into some unrelated mutating op's own `flush`, since this isn't tied to any particular
   *  mutation — it's "push out whatever's pending right now, no matter what's on disk," the direct
   *  counterpart to `--discard`'s "pull in whatever's on disk, no matter what's pending." Named
   *  `clobber`, not `force` — see `kgFlush.ts`'s doc comment for why the name alone doesn't route
   *  around `npm run kg:flush --force`'s original footgun (npm's own `--` separator requirement
   *  applies to any `--flag`, not just recognized npm options). */
  function clobberFlush(only?: GraphName): { clobbered: true; prunedTombstones: number; tombstonedContainers: number } {
    const { tombstoned, pruned } = sweeps(); // the same sweeps `reloadStore` runs — see its own comment
    for (const graph of only === undefined ? store.graphs : [only]) writeGraph(graph);
    return { clobbered: true, prunedTombstones: pruned, tombstonedContainers: tombstoned };
  }

  /** Makes `next` the project this service serves, once its store is in place: the settings and the identity (and the pairs of the lock of the run directory, which clients compare), the lock beside each mirror that came and the one beside each that went, the standing
   *  conflict and stamps of a graph that went, and the flush timers, one for each graph at its interval. */
  function adoptProject(next: ProjectConfig, nextSettings: readonly GraphSettings[]): void {
    const before = graphsOfProject(project);
    const after = graphsOfProject(next);
    project = next;
    settings = nextSettings;
    identity = { ...identity, ...projectIdentityOf(next) };
    for (const gone of before.filter((g) => !after.some((n) => n.graphId === g.graphId))) clearMirrorLock(gone.apeiron);
    for (const came of after.filter((g) => !before.some((o) => o.graphId === g.graphId))) writeMirrorLock(came.apeiron);
    for (const graph of [...stamps.keys()]) if (!store.graphs.includes(graph)) { stamps.delete(graph); conflicts.delete(graph); }
    for (const timer of flushTimers) clearInterval(timer);
    flushTimers = startFlushTimers();
    updateLockPairs(identity.pairs);
    logService(`[ApeironNgn service] Flush intervals: ${settings.map((g) => `${g.graph} ${g.flushIntervalMs} ms`).join(', ')}.`);
    logService(`[ApeironNgn service] Serving ${project.mirrors.length} content mirror(s): ${project.mirrors.map((m) => `${m.graphId}${m.graphId === project.defaultGraph ? ' (default)' : ''}: ${m.apeiron}`).join('; ')}.`);
  }

  /** The graph made through the API, in the queue's slot (`ApiDeps.catalog`): the checks, the mirror and the record of it in the catalog, then the rebuild of the store, identity, timers and locks from the files read again. A refusal at any step puts the files back as they were. */
  function createGraph(graphId: string): unknown {
    checkCreate(project, graphId);
    const undo = writeNewGraph(project, graphId);
    try {
      reloadStoreRun(false, false, { project: readProjectConfig(project.configPath) });
    } catch (err) {
      undo();
      throw err;
    }
    logService(`[ApeironNgn service] Graph ${graphId} created through the API.`);
    return listGraphs(project).graphs.find((g) => g.graphId === graphId);
  }

  /** The graph dropped through the API (the rules are in `catalogApi.ts`): what is pending is flushed, the engine is asked to drop it from the store in memory, which it refuses while any other graph points into it (409 `graph_in_use`, and nothing is changed), the record leaves the catalog, and the store, identity, timers and locks are
   *  rebuilt without it. No file is deleted. A refusal after the engine dropped the graph reads the store again from the files, which hold it. */
  function dropGraph(graphId: string): unknown {
    checkDrop(project, graphId);
    const undo = removeFromCatalog(project, graphId);
    let dropped = false;
    try {
      reloadStoreRun(false, false, {
        project: readProjectConfig(project.configPath),
        afterFlush: () => {
          settleLinkStatus();
          try { store.engine.dropGraph(graphId); } catch (err: any) { throw new ApiError(409, 'graph_in_use', `The graph ${JSON.stringify(graphId)} cannot be dropped: ${err?.message ?? err}. Nothing was changed.`); }
          dropped = true;
        },
      });
    } catch (err) {
      undo();
      if (dropped) {
        try { reloadStoreRun(true, false); } catch (again: any) { logService(`[ApeironNgn service] ERROR: the store could not be read again after a drop of ${graphId} was refused: ${again?.message ?? again}. Restart the service.`); }
      }
      throw err;
    }
    logService(`[ApeironNgn service] Graph ${graphId} dropped through the API; its files are left where they are.`);
    return { graphId, dropped: true, filesKept: true };
  }

  async function catalogRequest(request: CatalogRequest): Promise<unknown> {
    try {
      if (request.method === 'list') return listGraphs(project);
      return request.method === 'create' ? createGraph(request.graphId) : dropGraph(request.graphId);
    } finally {
      resetIdleTimer();
    }
  }

  let idleTimer: NodeJS.Timeout;
  function resetIdleTimer(): void {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => shutdown(0), IDLE_TIMEOUT_MS);
  }

  // One timer for each graph, at the flush interval of the table of settings. Every timer already swallows a thrown divergence rather than crash the process — logged (even
  // though `stdio: 'ignore'` on the normal detached spawn means it goes nowhere in practice) so a
  // foreground/debug run at least shows it, instead of a silently-stuck written flag retrying every
  // interval forever. An explicit `--flush`/`--reload`/`--discard` from a CLI command always
  // surfaces the same error normally through the request/response path regardless.
  const startFlushTimers = (): NodeJS.Timeout[] => settings.map(({ graph, flushIntervalMs }) =>
    setInterval(() => {
      enqueue(() => flushGraph(graph)).catch((err) => logService(`[ApeironNgn service] Timed flush of ${graph}: ${err.message}`));
    }, flushIntervalMs)
  );
  let flushTimers = startFlushTimers();

  // The performance log: the lines held in memory are written on the flush interval of the default mirror, and one line of the summary is closed every minute (`APERAS_TEST_PERF_MINUTE_MS` shortens the minute for the tests).
  const perfDrainMs = settings.find((g) => g.role === 'default')?.flushIntervalMs ?? 10_000;
  const perfMinuteMs = Number(process.env.APERAS_TEST_PERF_MINUTE_MS) > 0 ? Number(process.env.APERAS_TEST_PERF_MINUTE_MS) : 60_000;
  const perfTimers = [setInterval(() => perf.drain(), perfDrainMs), setInterval(() => perf.closeMinute(), perfMinuteMs)];

  let shuttingDown = false;
  /** Each graph flushed and caught independently: a divergence on one must not skip the
   *  others (they're unrelated files), and none may throw unhandled here — `.finally()` below
   *  has no `.catch()` after it, so an uncaught rejection from inside would go unhandled entirely.
   *  A stop must always complete, so a divergence at shutdown time is accepted as data loss (the
   *  pending local mutation never got flushed) rather than silently swallowed with no trace — the
   *  same conflict `kg:reload --discard`/`kg:flush --clobber` resolve deliberately, forced here by
   *  the process simply having to end. */
  function shutdown(code: number): void {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const timer of flushTimers) clearInterval(timer);
    for (const timer of perfTimers) clearInterval(timer);
    clearTimeout(idleTimer);
    server.close();
    httpServer.close();
    enqueue(() => {
      // Same sweeps as `reloadStore`/`clobberFlush` (see `reloadStore`'s own comment) — shutdown
      // is the other half of the "gone at next startup" boundary: whatever's pruned here is what
      // the *next* service start loads, including after a plain idle-timeout exit with
      // no other pending mutation at all (a sweep that removed something alone must still trigger a flush below, same
      // reasoning as `reloadStore`). Wrapped in its own try/catch for the same "a stop must always
      // complete" reason the flushes already are.
      try {
        sweeps();
      } catch (err: any) { logService(`[ApeironNgn service] Shutdown: tombstone GC failed — ${err.message}`); }
      for (const graph of store.graphs) {
        try { flushGraph(graph); } catch (err: any) { logService(`[ApeironNgn service] Shutdown WARNING: ${graph} mirror flush refused — ${err.message}. Discarding un-flushed in-memory changes.`); }
      }
      // The status is saved last, stamped with the files as they are after the final flush: the next start reads it back and sweeps nothing when no file changed meanwhile.
      settleLinkStatus();
      saveLinkStatus('shutdown');
    }).finally(() => {
      perf.close();
      for (const m of graphsOfProject(project)) clearMirrorLock(m.apeiron);
      clearLock();
      process.exit(code);
    });
  }

  /** The graph a `graph` field of `flush` names must be one of the project (a content mirror, the threads graph or the views graph); no file folder is needed for either. */
  function checkGraphNamed(graph: string): void {
    if (!store.graphs.includes(graph)) throw new Error(`The graph ${JSON.stringify(graph)} was not found in this project; its graphs are ${store.graphs.map((g) => JSON.stringify(g)).join(', ')}. Nothing was changed.`);
  }

  /** The operations that read or write the files of a graph's files folder by a path (`track`, `trackReverse`, `ingest`, `project`): the routes of `httpApi.ts` mark them. */
  const FILE_OPS: ReadonlySet<string> = new Set(ROUTES.filter((r) => r.files === true).map((r) => r.op));

  /** The refusal of a file operation on a graph with no files folder, or null: the one text of `noFilesFolderRefusal`, which the path rule of the shell raises too. `what` says what was asked. */
  function filesRefusal(graph: string, what: string): string | null {
    return hasFilesFolder(store, graph) ? null : noFilesFolderRefusal(store, graph, what);
  }

  /** The scope of the field `graph` of a request on a graph's content (a call of the socket, or of a project-level route): the graph must be a content mirror of the project, and one with no files folder is refused for a file operation. A path with no graph of its own then means a path of that graph, and
   *  a sweep of `track` or `ingest` covers that graph alone. Gives the function that puts the scope as it was, or undefined when the request has no `graph` (the `graph` of `flush` is another thing, handled there). */
  function enterGraphField(req: ServiceRequest): (() => void) | undefined {
    if (req.op === 'flush') return undefined;
    const graph = (req as { graph?: string }).graph;
    if (graph === undefined) return undefined;
    if (!store.mirrors.some((m) => m.graph === graph)) throw new Error(`The graph ${JSON.stringify(graph)} was not found in this project; its content graphs are ${store.mirrors.map((m) => JSON.stringify(m.graph)).join(', ')}. Nothing was changed.`);
    const why = FILE_OPS.has(req.op) ? filesRefusal(graph, req.op) : null;
    if (why !== null) throw new Error(why);
    return enterPathGraph(store, graph);
  }

  /** One operation, timed for the account (`perfAccount.ts`): the count, the time it took and whether it ended in an error. The two callers, the socket and the HTTP listener, come through here. */
  async function handle(req: ServiceRequest): Promise<unknown> {
    const began = performance.now();
    let ok = false;
    // The nodes the operation acts on, for its line of `perf.jsonl` (`perfTrace.ts`), only while that file is written. A trace that cannot be made never fails the operation.
    let trace: OpTrace | undefined;
    if (perf.detailOn) { try { trace = new OpTrace(store, req); } catch { trace = undefined; } }
    opTrace = trace;
    let leave: (() => void) | undefined;
    try {
      leave = enterGraphField(req);
      const result = await dispatch(req);
      ok = true;
      return result;
    } finally {
      leave?.();
      opTrace = undefined;
      settleLinkStatus();
      let ids: TraceIds | undefined;
      try { ids = trace?.finish(store); } catch { ids = undefined; }
      perf.op(req.op, performance.now() - began, ok, ids);
    }
  }

  async function dispatch(req: ServiceRequest): Promise<unknown> {
    switch (req.op) {
      case 'search':
        return searchAnswer(search);
      case 'perf':
        return perf.snapshot();
      case 'ping': {
        const answer: PingResult = { pong: true, ...identity };
        return answer;
      }
      case 'reload':
        return reloadStore(req.discard, req.startAnyway === true);
      case 'flush':
        if (req.graph !== undefined) checkGraphNamed(req.graph);
        if (req.clobber) return clobberFlush(req.graph);
        else {
          if (req.graph === undefined) flushAll(); else flushGraph(req.graph);
          return { clobbered: false };
        }
      case 'track': {
        if (req.reload) reloadStore();
        const result = runTrack(store, req.paths, req.force);
        if (req.flush) flushAll();
        return result;
      }
      case 'trackReverse':
        if (req.reload) reloadStore();
        return runReverseTrack(store);
      case 'ingest': {
        if (req.reload) reloadStore();
        const result = runIngest(store, req.paths, req.track, req.force);
        if (req.flush) flushAll();
        return result;
      }
      case 'unfold': {
        if (req.reload) reloadStore();
        // `peek` (no `--view` at all on the CLI call): read-only, matching `kg:tree`'s own
        // no-`--view` default — resolves and previews without bootstrapping or mutating the
        // default view (issues/treeview.md's "bare unfold mutates the default view" gap).
        // A refusal takes the view and the profile it minted with it (`runUnfoldOp`).
        if (req.peek) return runUnfoldOp(store, req);
        const result = runUnfoldOp(store, req);
        // `resolveTreeView`'s `ensureDefaultView` fallback may have just minted a first-use
        // `Profile` as a side effect -- `Profile` lives in the main graph (Aperas-treeview-design.md
        // §8/§11): the write layer marks the graph it was written in, so the flush finds it.
        if (req.flush) flushAll();
        return result;
      }
      case 'fold': {
        if (req.reload) reloadStore();
        const result = runFoldOp(store, req);
        if (req.flush) flushAll();
        return result;
      }
      case 'zoom': {
        if (req.reload) reloadStore();
        const result = runZoomOp(store, req);
        if (req.flush) flushAll();
        return result;
      }
      case 'resolve': {
        if (req.reload) reloadStore();
        const result = runResolve(store, req);
        if (req.flush) flushAll();
        return result;
      }
      // The three write paths where a link resolved at write time has been seen not to persist
      // (`issues/linking.md`) — each re-checks its own artifact afterward and reports what the write
      // itself broke. `ingest` deliberately isn't one of them: it always ran `resolveBlockLinks`
      // correctly, reports its own link stats already, and can span the whole corpus in one call.
      case 'insert': {
        if (req.reload) reloadStore();
        return checkedWrite(() => runInsert(store, req), !!req.flush);
      }
      case 'update': {
        if (req.reload) reloadStore();
        return checkedWrite(() => runUpdate(store, req), !!req.flush);
      }
      case 'remove': {
        if (req.reload) reloadStore();
        return checkedWrite(() => runRemove(store, req), !!req.flush);
      }
      case 'revive': {
        if (req.reload) reloadStore();
        return checkedWrite(() => runRevive(store, req), !!req.flush);
      }
      // Same scoped link-integrity check every other mutating op gets: a retype rewrites `.type`/
      // `.title` and can drop a type-specific prop, but never `.links` — so anything this sweep
      // reports here is a real regression, not expected churn.
      case 'retype': {
        if (req.reload) reloadStore();
        return checkedWrite(() => runRetype(store, req), !!req.flush);
      }
      case 'project': {
        if (req.reload) reloadStore();
        const result = runProject(store, req.path, req.dryRun, req.force);
        if (req.flush) flushAll();
        return result;
      }
      case 'tree':
        if (req.reload) reloadStore();
        return runTree(store, req);
      case 'path':
        if (req.reload) reloadStore();
        return runPathAddress(store, req.idArg);
      case 'backlinks':
        if (req.reload) reloadStore();
        return runBacklinks(store, req.pathArg, req.includeText);
      case 'show':
        if (req.reload) reloadStore();
        return runShow(store, req.pathArg);
      case 'profileCreate': {
        if (req.reload) reloadStore();
        const result = runProfileCreate(store, req.handle, req.name, req.kind);
        if (req.flush) flushAll();
        return result;
      }
      case 'profileList':
        if (req.reload) reloadStore();
        return runProfileList(store, req.handle);
      case 'profileRemove': {
        if (req.reload) reloadStore();
        const result = runProfileRemove(store, req.handle);
        if (req.flush) flushAll();
        return result;
      }
      case 'profileCreateView': {
        if (req.reload) reloadStore();
        // A new TreeView only -- it never auto-creates its owning Profile the way `ensureDefaultView`
        // does (`createTreeView` throws if `--profile` doesn't already resolve).
        const result = runProfileCreateView(store, req.name, req.profileHandle);
        if (req.flush) flushAll();
        return result;
      }
      case 'profileListView':
        if (req.reload) reloadStore();
        return runProfileListView(store, req.name);
      case 'profileRemoveView': {
        if (req.reload) reloadStore();
        const result = runProfileRemoveView(store, req.name);
        if (req.flush) flushAll();
        return result;
      }
      case 'checkLinks': {
        if (req.reload) reloadStore();
        if (req.full) { sweepLinkStatus('made again by check-links --full'); saveLinkStatus('check-links --full'); }
        if (req.repair) {
          // The report before is the status; the report after is the status again once the repair's writes are settled. The status is kept by the writes the repair makes through the write layer.
          const res = repairLinkIntegrity(store, currentLinkStatus().report(), () => currentLinkStatus().report());
          if (req.flush) flushAll();
          return res;
        }
        return currentLinkStatus().report();
      }
      default:
        throw new Error(`ApeironNgn service: unknown op '${(req as { op?: string }).op}'`);
    }
  }

  /** One NDJSON request of the Node CLI, whole: the answer to a line, through the queue. */
  function answerLine(line: string): Promise<ServiceResponse> {
    return enqueue(async (): Promise<ServiceResponse> => {
      try {
        const req = decodeMessage<ServiceEnvelope>(line);
        // The handshake on the service's side: a request of older code (no identity), of another protocol or of another graph is not run. The answer carries this service's
        // identity, so that the client can name both graphs. The in-service HTTP listener does not pass here: its token and port bind it to this service already.
        const why = clientRefusal(req.client, identity);
        if (why !== null) return { ok: false, error: `protocol error: ${why}`, refused: 'protocol', service: identity };
        const result = await handle(req);
        resetIdleTimer();
        // Attached regardless of `req.op` — see `standingConflict`'s own doc
        // comment for why this can't wait for a `flush`/`reload` call to surface it.
        const conflict = standingConflict();
        return {
          ok: true,
          result,
          ...(conflict ? { conflict } : {}),
          ...(linkWarning ? { linkWarning } : {}),
        };
      } catch (err: any) {
        resetIdleTimer();
        return { ok: false, error: err.message || String(err) };
      }
    });
  }

  /** The socket speaks two protocols, told apart by the first byte of what a connection sends (design/packaging.md, "One handler, two doors"): `{` is the NDJSON of the Node CLI, one request on a line, and anything else
   *  (the method of an HTTP request) is handed to the HTTP server of the socket, with the bytes already read put back. The permissions of the socket are the guard of both, and both hold the backend scope. */
  function handleConnection(socket: Socket): void {
    socket.on('error', () => {});
    socket.once('data', (first: Buffer) => {
      if (first[0] !== 0x7b) {
        socket.pause();
        socket.unshift(first);
        socketHttp.emit('connection', socket);
        socket.resume();
        return;
      }
      // Decoded by a decoder that holds the bytes of a character cut between two chunks until the rest arrives (a request over one chunk, about 64 KiB, would otherwise reach the graph with U+FFFD for each half).
      const decoder = new StringDecoder('utf8');
      let buffer = '';
      let taken = false;
      const take = (chunk: Buffer): void => {
        if (taken) return;
        buffer += decoder.write(chunk);
        const idx = buffer.indexOf('\n');
        if (idx === -1) return;
        taken = true;
        const line = buffer.slice(0, idx);
        buffer = '';
        answerLine(line).then((response) => socket.end(encodeMessage(response))).catch(() => socket.destroy());
      };
      socket.on('data', take);
      take(first);
    });
  }

  /** What the HTTP API needs of this service (`httpApi.ts`): the queue, the scope of paths to a graph, the idle timer, and the standing conflict and link warning that ride on every answer. */
  let serviceReady = false;
  const apiDeps: ApiDeps = {
    projectId: identity.projectId,
    defaultGraph: project.defaultGraph,
    get graphIds() { return project.mirrors.map((m) => m.graphId); },
    filesRefusal,
    handshake(client): HandshakeResult {
      const refusal = clientRefusalOf(client, identity);
      resetIdleTimer();
      return refusal === null ? { status: 'ready' } : { status: 'refused', ...refusal };
    },
    token: httpToken,
    secret: httpSettings.httpSecret.value,
    port: httpPort,
    bind: httpBind,
    bodyLimitBytes: Math.floor(httpSettings.httpBodyLimitMb.value * 1024 * 1024),
    queueWaitMs: Math.round(httpSettings.httpQueueWaitSeconds.value * 1000),
    bodyWaitMs: Math.round(httpSettings.httpBodyWaitSeconds.value * 1000),
    ready: () => serviceReady,
    enqueue,
    async settings(body: Record<string, unknown>): Promise<unknown> {
      try { return settingsRequest(project.configPath, body); } finally { resetIdleTimer(); }
    },
    catalog: catalogRequest,
    readDoc(name) {
      const file = findDoc(name, __dirname);
      try { return file === null ? null : readFileSync(file, 'utf-8'); } catch { return null; }
    },
    async execute(req: ServiceRequest, graph: string | undefined, callerDirectory?: string): Promise<ExecuteResult> {
      const db = store;
      // A per-graph route serves its graph alone: an argument that resolves to another graph is rejected, naming both. A project-level route follows the argument, and `handle` scopes the paths with no graph of their own by the field `graph` of the request.
      if (graph !== undefined) {
        const stray = strayArgumentRefusal(db, req, graph);
        if (stray !== null) { resetIdleTimer(); throw new ApiError(422, 'refused', stray); }
      }
      const leave = graph === undefined ? undefined : enterPathGraph(db, graph);
      try {
        let result: unknown;
        try { result = await handle(req); } catch (err) {
          const refusal = callerDirectory === undefined ? null : projectionRefusalOf(db, req, callerDirectory, err);
          throw refusal === null ? err : new Error(refusal);
        }
        if (callerDirectory !== undefined && req.op === 'resolve') result = wordResolveRefusals(db, req, result, callerDirectory);
        const conflict = standingConflict();
        return { result, ...(conflict ? { conflict } : {}), ...(linkWarning ? { linkWarning } : {}) };
      } finally {
        leave?.();
        resetIdleTimer();
      }
    },
  };
  const socketHttp = createHttpServer((req, res) => { serveApi(req, res, apiDeps, 'socket').catch(() => res.destroy()); });

  const server = createServer(handleConnection);
  server.on('error', (err) => {
    console.error('[ApeironNgn service] Server error:', err);
    process.exit(1);
  });

  // The production HTTP+auth listener (discussion/webapp.md's "Transport"/"Auth for the in-service
  // listener") — an addition beside the unix socket above, never a replacement for it: CLI callers
  // keep using the socket exactly as they do today. The v1 API runs in-process, through the queue.
  // Reachable, in principle, by any page open in the user's browser the moment it binds a TCP port — the auth checks below (`listenerAuth.ts`) are what keep that safe, not the
  // network.
  const webRoot = resolveWebRoot();
  const httpServer = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${httpPort}`);
    const origin = req.headers.origin;

    if (req.method === 'OPTIONS') {
      // Restrictive preflight: only ever grants the one origin this listener actually serves.
      // A hostile cross-origin page's own preflight gets no such grant, so the browser never sends
      // its real request at all — the actual point of the custom `X-Aperas-Token` header.
      if (origin && allowedOrigins(httpPort).includes(origin)) {
        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('access-control-allow-headers', 'X-Aperas-Token, Content-Type');
        res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      }
      res.statusCode = 204;
      res.end();
      return;
    }

    // The v1 API (`httpApi.ts`) checks the credential and its scope itself, on every call.
    if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) {
      await serveApi(req, res, apiDeps, 'tcp').catch(() => res.destroy());
      return;
    }

    // The page and its assets: the `Host` and `Origin` checks apply, and no token (the page is what hands it out).
    const auth = checkAuth(
      { host: req.headers.host, origin },
      { port: httpPort, bind: httpBind },
    );
    if (!auth.ok) {
      res.statusCode = auth.status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: auth.error }));
      return;
    }

    const asset = await serveStatic(webRoot, url.pathname, { projectId: project.projectId, graphId: project.defaultGraph, name: project.name, token: httpToken });
    if (!asset) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    res.statusCode = asset.status;
    for (const [key, value] of Object.entries(asset.headers)) res.setHeader(key, value);
    res.end(asset.body);
  });
  let httpListening = false;
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    // A port that cannot be bound ends the start like any other refusal: the reason goes to the log, the lock this start claimed is cleared, and `aperas service start` says why.
    if (!httpListening) refuseToStart(`the HTTP port ${httpPort} (${httpBind}) could not be bound: ${err.code ?? 'error'} ${err.message}`);
    logService(`[ApeironNgn service] HTTP listener error: ${err.message}`);
    process.exit(1);
  });

  process.on('SIGTERM', () => shutdown(0));
  process.on('SIGINT', () => shutdown(0));

  const socketPath = getSocketPath();
  // Order: the HTTP port first, then the startup link sweep, then the unix socket, then `markReady`. A client's wait (`waitForReady`) takes the first answer of the socket for a service that is up,
  // so the socket must not answer while the port is still unbound or refused: were the socket first, a start whose port is in use would be told "ready" in the gap and the service would then end.
  // The lock is the claim (made by the starting CLI before this process exists). The sweep comes before the socket because it holds the event loop for seconds on a large mirror: a socket bound
  // before it would accept a ping that is answered only when the sweep ends, and a lock marked `ready` before it would say `ready` while the service does not answer. So the lock says `starting`
  // during the sweep (a client waits, with "Still starting"), and `ready` only when the socket is bound and a request is answered at once; the lock is truthful. All the other binds take milliseconds.
  httpServer.listen(httpPort, httpBind, () => {
    httpListening = true;
    try {
      startupSweep();
    } catch (err: any) {
      refuseToStart(`the startup link-integrity sweep failed: ${err?.message ?? err}`);
    }
    listenOnSocket();
  });

  /** The link-integrity sweep of the start, with the two hooks of the tests: `APERAS_TEST_SWEEP_HOLD_MS` holds the event loop for that long first (the sweep of a large mirror does, for seconds), and
   *  `APERAS_TEST_SWEEP_FAULT=1` makes the sweep throw. The service does not use either in production. */
  function startupSweep(): void {
    const began = Date.now();
    const hold = Number(process.env.APERAS_TEST_SWEEP_HOLD_MS);
    if (hold > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, hold);
    if (process.env.APERAS_TEST_SWEEP_FAULT === '1') throw new Error('a fault injected by APERAS_TEST_SWEEP_FAULT');
    corpusLinkSweep('startup');
    perf.pass('startupSweep', Date.now() - began);
    logService(`[ApeironNgn service] Startup link-integrity sweep done in ${Date.now() - began} ms.`);
    // The write path is run once on a throwaway store (`warmUp.ts`), so that the first write of a user does not pay the JIT of it. It touches nothing of the project.
    if (process.env.APERAS_TEST_NO_WARMUP !== '1') {
      const warmed = warmUp();
      perf.pass('warmUp', warmed.ms);
      logService(`[ApeironNgn service] Write path warmed in ${Math.round(warmed.ms)} ms${warmed.error === undefined ? '' : ` (stopped by: ${warmed.error})`}.`);
    }
  }

  function listenOnSocket(): void {
    try {
      unlinkSync(socketPath);
    } catch (err: any) {
      if (err.code !== 'ENOENT') throw err;
    }
    // The run directory is 0700, so no other user reaches the socket even while it is made; the socket is then set to 0600 as the bind completes.
    ensureRunDir();
    server.listen(socketPath, () => {
      chmodSync(socketPath, SOCKET_MODE);
      onReady();
    });
  }

  function onReady(): void {
    perf.pass('start', process.uptime() * 1000, 'from the start of the process to ready');
    serviceReady = true;
    markReady(identity.projectId, identity.pairs, httpPort);
    resetIdleTimer();
  }
}

if (process.argv[1]?.endsWith('service.ts')) main();
