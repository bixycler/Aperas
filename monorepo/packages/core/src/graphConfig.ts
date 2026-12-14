/**
 * `aperas.config.json`, the config of a project (AperasKG/artifacts/design/packaging.md's Configuration section): shared, committed, required, and found by
 * walking up from the caller's directory the same way `git` finds `.git` — the nearest one wins, so a nested project overrides its parent, and the config marks
 * the project boundary. There is no fallback: a command that needs a graph and finds no config is refused (`NoGraphRootError`), in an installed bundle and in a
 * source run alike.
 *
 * This module is the one place that reads the config and the one place that says where the caller is:
 *  - `callerDirectory()` is the directory every command starts from: `APERAS_CWD` when it is set and not empty, else the working directory. No other code asks
 *    `process.cwd()` for it (the runner of the tests aside).
 *  - `resolveProjectConfig()` walks up from there and reads the config: `projectId` (required), `name` (the `projectId` when absent), `graphs` (the list of the
 *    project's mirrors, each `{ apeiron, artifacts, flushIntervalMs }`), `default` (the id of the default graph), `parent`, and the settings of the one service
 *    the config launches (`httpPort`, `runtimeDir`, `threadSizeCap`, `perfLog`). The id of each graph is read from the `aperas.graph.json` in its `apeiron` directory.
 *    The project has two graphs of its own besides its content mirrors (design/packaging.md, "The project graphs"): the threads graph `threads.<projectId>` and the views graph
 *    `views.<projectId>`. A record of `graphs` whose graph id is one of them is the explicit form; without one the graph is the folder `.threads` (kind files in `.threads/Apeiron`,
 *    projection in `.threads/artifacts`) or `.views` (kind files in the folder itself, no projection) beside the config, with its id implied.
 *  - the readers of a setting (`resolveServiceSettings`, `resolveEffectiveThreadSizeCap`, `resolveProjectName`) and of the served mirror all start from it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isGraphName } from './apeironNgn/graphName';

const CONFIG_FILENAME = 'aperas.config.json';
/** The file of a mirror that defines its graph's id, directly in the mirror's `apeiron` directory. */
export const GRAPH_FILENAME = 'aperas.graph.json';
/** The id of a graph whose mirror defines none, for compatibility with the system as it was. */
export const DEFAULT_GRAPH_ID = 'tree';

/** The environment variable that names the directory a command starts from, in place of the working directory. */
export const CALLER_DIRECTORY_ENV = 'APERAS_CWD';

/** Where a search for the config began: the directory, and what named it. */
export interface CallerDirectory {
  dir: string;
  via: 'APERAS_CWD' | 'the working directory' | 'the directory given';
}

/** The caller's directory and what named it: `APERAS_CWD` when it is set and not empty (taken as given, made absolute), else the working directory. */
export function describeCallerDirectory(): CallerDirectory {
  const value = process.env[CALLER_DIRECTORY_ENV];
  if (value !== undefined && value !== '') return { dir: resolve(value), via: 'APERAS_CWD' };
  return { dir: process.cwd(), via: 'the working directory' };
}

/** The one function for the working directory: every use of it in the CLI, `aperas init` and `aperas skill install` included, goes through here. */
export function callerDirectory(): string {
  return describeCallerDirectory().dir;
}

/** One mirror of the project: where its kind files and its projection are (absolute) and the id of the graph it holds. */
export interface MirrorConfig {
  /** The directory of the mirror's kind files. */
  apeiron: string;
  /** The directory of the mirror's projection; null for a mirror with none (`artifacts: ""`). */
  artifacts: string | null;
  /** The flush interval of the mirror, from its record; undefined when the record has none (the shell's default applies). */
  flushIntervalMs?: number;
  /** The id of the graph: the `graphId` of the `aperas.graph.json` in `apeiron`, else `tree`. */
  graphId: string;
}

/** The default folder of the threads graph beside the config: its kind files are in `Apeiron/` and its projection in `artifacts/`. Git-ignored. */
export const THREADS_DIRECTORY = '.threads';
/** The default folder of the views graph beside the config: its kind files are in the folder itself, and it has no projection. Git-ignored. */
export const VIEWS_DIRECTORY = '.views';

/** The id of the threads graph of a project: a function of the project id. */
export const threadsGraphIdOf = (projectId: string): string => `threads.${projectId}`;
/** The id of the views graph of a project: a function of the project id. */
export const viewsGraphIdOf = (projectId: string): string => `views.${projectId}`;

/** One of the two graphs of the project itself: a mirror (the same fields) that is the threads graph or the views graph, and whether it is the implicit form (the default folder, no record in `graphs`). */
export interface ProjectGraphConfig extends MirrorConfig {
  readonly role: 'threads' | 'views';
  /** True when the graph is the default folder beside the config and no record of `graphs` stands for it. */
  readonly implicit: boolean;
}

export interface ProjectConfig {
  /** Where `aperas.config.json` itself was found. */
  configPath: string;
  /** The project: the directory that holds the config. */
  projectDir: string;
  /** The identity of the project: a domain name. */
  projectId: string;
  /** Free-form text for a UI: the config's `name`, else the `projectId`. */
  name: string;
  /** The project's content mirrors, in the order of the config; the two graphs of the project itself are `threads` and `views`. */
  mirrors: readonly MirrorConfig[];
  /** The threads graph, `threads.<projectId>`: the record of `graphs` that stands for it, else the folder `.threads`. */
  threads: ProjectGraphConfig;
  /** The views graph, `views.<projectId>`: the record of `graphs` that stands for it, else the folder `.views`. */
  views: ProjectGraphConfig;
  /** The id of the graph that a path without a graph means. */
  defaultGraph: string;
  /** The graph above this one — a path (resolved absolute, relative to the config's directory) or a URL, verbatim; undefined for a root graph. Not walked or dereferenced here. */
  parent?: string;
  /** Live-block-count cap for a `.threads/`-scoped artifact; undefined when the config sets none. */
  threadSizeCap?: number;
  /** Whether the service writes the detail of the performance log, `perf.jsonl` (one line for each operation); undefined when the config does not set it, which is off. */
  perfLog?: boolean;
  /** The grace window of the sweep in seconds (a tombstone younger than it is kept); undefined when the config does not set it, which is `DEFAULT_TOMBSTONE_GRACE_SECONDS`. 0 deletes at once. */
  tombstoneGraceSeconds?: number;
  /** The old-space heap of the service process in MB (`--max-old-space-size`); undefined when the config does not set it, which is `defaultHeapMb()`. */
  heapMb?: number;
  /** The search of the service (`off | text | vector | hybrid`); undefined when the config does not set it, which is `DEFAULT_SEARCH` (`off`). */
  search?: SearchMode;
  /** The port of the service's HTTP listener; undefined when the config does not set it. */
  httpPort?: number;
  /** The run directory of the service, absolute (a relative value is taken from the config's directory); undefined when the config does not set it. */
  runtimeDir?: string;
}

/** A key that starts with `//` is a comment (`aperas init` writes the settings it suggests as `"//httpPort": 52736`): no reader looks at it, and turning the setting on is renaming the key. */
export const isHintKey = (key: string): boolean => key.startsWith('//');

/** `httpPort` as a config may set it: a positive integer below 65536, or absent. Anything else is an error that names the file. */
function readHttpPort(raw: Record<string, unknown>, configPath: string): number | undefined {
  if (raw.httpPort === undefined) return undefined;
  if (typeof raw.httpPort !== 'number' || !Number.isInteger(raw.httpPort) || raw.httpPort <= 0 || raw.httpPort > 65535) {
    throw new Error(`${configPath}: "httpPort" must be a port number (an integer from 1 to 65535), not ${JSON.stringify(raw.httpPort)}`);
  }
  return raw.httpPort;
}

/** `perfLog` as a config may set it: true or false, or absent. Anything else is an error that names the file. */
function readPerfLog(raw: Record<string, unknown>, configPath: string): boolean | undefined {
  if (raw.perfLog === undefined) return undefined;
  if (typeof raw.perfLog !== 'boolean') throw new Error(`${configPath}: "perfLog" must be true or false, not ${JSON.stringify(raw.perfLog)}`);
  return raw.perfLog;
}

/** `tombstoneGraceSeconds` as a config may set it: a finite number of seconds, zero or more, or absent. Anything else is an error that names the file. */
function readTombstoneGraceSeconds(raw: Record<string, unknown>, configPath: string): number | undefined {
  if (raw.tombstoneGraceSeconds === undefined) return undefined;
  const v = raw.tombstoneGraceSeconds;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`${configPath}: "tombstoneGraceSeconds" must be a number of seconds, zero or more, not ${JSON.stringify(v)}`);
  return v;
}

/** `heapMb` as a config may set it: a whole number of MB, 256 or more, or absent. Anything else is an error that names the file. */
function readHeapMb(raw: Record<string, unknown>, configPath: string): number | undefined {
  if (raw.heapMb === undefined) return undefined;
  const v = raw.heapMb;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < MIN_HEAP_MB) throw new Error(`${configPath}: "heapMb" must be a whole number of MB, ${MIN_HEAP_MB} or more, not ${JSON.stringify(v)}`);
  return v;
}

/** `search` as a config may set it: one of `SEARCH_MODES`, or absent. Anything else is an error that names the file and the allowed values. */
function readSearch(raw: Record<string, unknown>, configPath: string): SearchMode | undefined {
  if (raw.search === undefined) return undefined;
  const v = raw.search;
  if (!isSearchMode(v)) throw new Error(`${configPath}: "search" must be one of ${SEARCH_MODES.map((m) => `"${m}"`).join(', ')}, not ${JSON.stringify(v)}`);
  return v;
}

/** `runtimeDir` as a config may set it: a non-empty string, made absolute from the config's directory, or absent. */
function readRuntimeDir(raw: Record<string, unknown>, configPath: string): string | undefined {
  if (raw.runtimeDir === undefined) return undefined;
  if (typeof raw.runtimeDir !== 'string' || raw.runtimeDir === '') throw new Error(`${configPath}: "runtimeDir" must be a non-empty path, not ${JSON.stringify(raw.runtimeDir)}`);
  return resolve(dirname(configPath), raw.runtimeDir);
}

function isUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
}

/** The path of the nearest `aperas.config.json` at or above `startDir`, or null. */
export function findConfigFile(startDir: string): string | null {
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, CONFIG_FILENAME);
    if (existsSync(candidate)) return candidate;
    const parentDir = dirname(dir);
    if (parentDir === dir) return null; // reached the filesystem root
    dir = parentDir;
  }
}

/** The advice every refusal for want of a graph ends on, in the words of `aperas init`. */
const INIT_ADVICE = "To make a graph, create or enter a directory for it and run 'aperas init' there (it writes aperas.config.json, an empty Apeiron/ store and an artifacts/ tree); then run the command from that directory or any directory below it.";

/** The text of every refusal for want of a graph: `cause` says what was looked at and what was found, then that nothing was created, then `aperas init`. One text for a search that finds no config and for `start`, `restart` and `serve` when a mirror directory the config names is not a directory. */
export function noGraphText(cause: string): string {
  return [`There is no graph: ${cause}. Nothing was created.`, INIT_ADVICE].join('\n');
}

/** The refusal of a command that needs a graph when the walk-up finds no config; the message is `noGraphText`'s. */
export class NoGraphRootError extends Error {
  constructor(message: string) { super(message); this.name = 'NoGraphRootError'; }
}

/** The state of `APERAS_CWD`, in words: set to a directory, or not set (an empty value is not set). */
function describeCallerEnv(): string {
  const value = process.env[CALLER_DIRECTORY_ENV];
  return value !== undefined && value !== '' ? `${CALLER_DIRECTORY_ENV} is set to ${value}` : `${CALLER_DIRECTORY_ENV} is not set`;
}

/** The `graphId` the `aperas.graph.json` in `apeiron` says, or undefined when there is no such file or it says none. A file that is no JSON object or a `graphId` that is no graph name is an error that names the file. */
function readGraphIdIfAny(apeiron: string): string | undefined {
  const file = join(apeiron, GRAPH_FILENAME);
  if (!existsSync(file)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (err: any) {
    throw new Error(`${file} isn't valid JSON: ${err.message || err}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file}: the file must hold a JSON object such as { "graphId": "aperas.kg" }`);
  const graphId = (raw as { graphId?: unknown }).graphId;
  if (graphId === undefined) return undefined;
  if (!isGraphName(graphId)) throw new Error(`${file}: "graphId" must be a valid graph name (a domain name such as "aperas.kg": lowercase labels of letters, digits and hyphens joined by dots; not "id"), not ${JSON.stringify(graphId)}`);
  return graphId;
}

/** The id the mirror in `apeiron` defines (its `aperas.graph.json`, field `graphId`), else `tree`. */
function readGraphId(apeiron: string): string {
  return readGraphIdIfAny(apeiron) ?? DEFAULT_GRAPH_ID;
}

/**
 * The implicit form of a project graph: the default folder beside the config, with its id implied. An `aperas.graph.json` in its `apeiron` directory is not needed, and one that is there must say the implied id or the
 * config is refused, naming the file.
 */
function implicitProjectGraph(configPath: string, projectDir: string, role: 'threads' | 'views', graphId: string): ProjectGraphConfig {
  const folder = join(projectDir, role === 'threads' ? THREADS_DIRECTORY : VIEWS_DIRECTORY);
  const apeiron = role === 'threads' ? join(folder, 'Apeiron') : folder;
  const said = readGraphIdIfAny(apeiron);
  if (said !== undefined && said !== graphId) {
    throw new Error(`${join(apeiron, GRAPH_FILENAME)}: the graph id ${JSON.stringify(said)} is not ${JSON.stringify(graphId)}, the id of the ${role} graph of the project ${JSON.stringify(configPath)} that the folder ${folder} stands for (list the folder in "graphs" with its own id to make it an ordinary mirror, or remove the file or fix its "graphId")`);
  }
  return { apeiron, artifacts: role === 'threads' ? join(folder, 'artifacts') : null, graphId, role, implicit: true };
}

/** The mirrors a `graphs` value names: a plain path (the shorthand for `Apeiron/` and `artifacts/` under it), a single record, or a list of records. Ids are filled in by the caller. */
function readMirrors(raw: Record<string, unknown>, configPath: string): Omit<MirrorConfig, 'graphId'>[] {
  const configDir = dirname(configPath);
  const graphs = raw.graphs;
  if (graphs === undefined) throw new Error(`${configPath}: "graphs" is required: the list of the project's mirrors, each { "apeiron": "...", "artifacts": "..." } with its paths relative to the config (or a plain path, for a project of one mirror)`);
  if (typeof graphs === 'string') {
    if (graphs === '') throw new Error(`${configPath}: "graphs" must not be an empty path`);
    const root = resolve(configDir, graphs);
    return [{ apeiron: resolve(root, 'Apeiron'), artifacts: resolve(root, 'artifacts') }];
  }
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (isRecord(graphs) && !('apeiron' in graphs)) {
    throw new Error(`${configPath}: "graphs" is a table keyed by graph name (the old shape); it is now the list of the project's mirrors, each a record { "apeiron": "...", "artifacts": "...", "flushIntervalMs": n } — the flush interval is a field of the record, and the id of a graph is defined by its mirror (${GRAPH_FILENAME})`);
  }
  const records = Array.isArray(graphs) ? graphs : [graphs];
  if (records.length === 0) throw new Error(`${configPath}: "graphs" must list at least one mirror`);
  return records.map((record, index): Omit<MirrorConfig, 'graphId'> => {
    const at = Array.isArray(graphs) ? `graphs[${index}]` : 'graphs';
    if (!isRecord(record)) throw new Error(`${configPath}: ${at} must be a record { "apeiron": "...", "artifacts": "...", "flushIntervalMs": n }, not ${JSON.stringify(record)}`);
    if (typeof record.apeiron !== 'string' || record.apeiron === '') throw new Error(`${configPath}: ${at}: "apeiron" must be a non-empty path (the directory of the mirror's kind files), not ${JSON.stringify(record.apeiron)}`);
    if (typeof record.artifacts !== 'string') throw new Error(`${configPath}: ${at}: "artifacts" must be a path (the directory of the projection) or "" for a mirror with none, not ${JSON.stringify(record.artifacts)}`);
    const interval = record.flushIntervalMs;
    if (interval !== undefined && (typeof interval !== 'number' || !Number.isFinite(interval) || interval <= 0)) throw new Error(`${configPath}: ${at}: "flushIntervalMs" must be a positive finite number`);
    return {
      apeiron: resolve(configDir, record.apeiron),
      artifacts: record.artifacts === '' ? null : resolve(configDir, record.artifacts),
      ...(interval === undefined ? {} : { flushIntervalMs: interval as number }),
    };
  });
}

/** Reads and checks the config at `configPath` (and the `aperas.graph.json` of each of its mirrors). Throws an error that names the file, and the field, for anything it refuses. */
export function readProjectConfig(configPath: string): ProjectConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
  } catch (err: any) {
    throw new Error(`${configPath} isn't valid JSON: ${err.message || err}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${configPath}: the config must be a JSON object`);
  const raw = parsed as Record<string, unknown>;
  const projectDir = dirname(configPath);

  if (!isGraphName(raw.projectId)) {
    throw new Error(`${configPath}: "projectId" ${raw.projectId === undefined ? 'is required' : `is not valid (${JSON.stringify(raw.projectId)})`}: it is the identity of the project, in the syntax of a domain name such as "aperas.prj" (lowercase labels of letters, digits and hyphens joined by dots; not "id")`);
  }
  const projectId: string = raw.projectId;
  if ('graph' in raw) throw new Error(`${configPath}: the key "graph" is no longer read; rename it to "graphs" (the list of the project's mirrors, each { "apeiron": "...", "artifacts": "..." }; a single record or a plain path is still valid)`);

  let name = projectId;
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || raw.name === '') throw new Error(`${configPath}: "name" must be a non-empty string (free-form text for a UI), not ${JSON.stringify(raw.name)}`);
    name = raw.name;
  }

  const threadsId = threadsGraphIdOf(projectId);
  const viewsId = viewsGraphIdOf(projectId);
  const records = readMirrors(raw, configPath);
  const listed: MirrorConfig[] = records.map((record) => ({ ...record, graphId: readGraphId(record.apeiron) }));
  const seen = new Map<string, MirrorConfig>();
  for (const mirror of listed) {
    const first = seen.get(mirror.graphId);
    if (first !== undefined) {
      throw new Error(`${configPath}: two mirrors have the graph id ${JSON.stringify(mirror.graphId)}: ${first.apeiron} and ${mirror.apeiron}${mirror.graphId === DEFAULT_GRAPH_ID ? ` (a mirror without ${GRAPH_FILENAME} has the id ${DEFAULT_GRAPH_ID})` : ''}; give one of them another "graphId" in its ${GRAPH_FILENAME}`);
    }
    seen.set(mirror.graphId, mirror);
  }
  // A record whose graph id is `threads.<projectId>` or `views.<projectId>` is the explicit form of a project graph and no content mirror; without one the graph is the default folder beside the config.
  const explicit = (id: string, role: 'threads' | 'views'): ProjectGraphConfig | undefined => {
    const record = seen.get(id);
    return record === undefined ? undefined : { ...record, role, implicit: false };
  };
  const mirrors: MirrorConfig[] = listed.filter((m) => m.graphId !== threadsId && m.graphId !== viewsId);
  if (mirrors.length === 0) throw new Error(`${configPath}: "graphs" must list at least one content mirror besides the threads graph ${JSON.stringify(threadsId)} and the views graph ${JSON.stringify(viewsId)}`);
  const threads = explicit(threadsId, 'threads') ?? implicitProjectGraph(configPath, projectDir, 'threads', threadsId);
  const views = explicit(viewsId, 'views') ?? implicitProjectGraph(configPath, projectDir, 'views', viewsId);

  let defaultGraph: string;
  if (raw.default === undefined) {
    if (mirrors.length > 1) throw new Error(`${configPath}: "default" is required for a project of ${mirrors.length} content mirrors: the id of the graph that a path without a graph means (${mirrors.map((m) => JSON.stringify(m.graphId)).join(', ')})`);
    defaultGraph = mirrors[0]!.graphId;
  } else {
    if (raw.default === threadsId || raw.default === viewsId) {
      throw new Error(`${configPath}: "default" ${JSON.stringify(raw.default)} is the ${raw.default === threadsId ? 'threads' : 'views'} graph of the project, which cannot be the default graph (a content mirror of ${mirrors.map((m) => JSON.stringify(m.graphId)).join(', ')} can)`);
    }
    if (typeof raw.default !== 'string' || !mirrors.some((m) => m.graphId === raw.default)) {
      throw new Error(`${configPath}: "default" ${JSON.stringify(raw.default)} is not the id of a content mirror of the project (${mirrors.map((m) => JSON.stringify(m.graphId)).join(', ')})`);
    }
    defaultGraph = raw.default;
  }

  const parent = raw.parent === undefined
    ? undefined
    : (typeof raw.parent === 'string' ? (isUrl(raw.parent) ? raw.parent : resolve(projectDir, raw.parent)) : (() => { throw new Error(`${configPath}: "parent" must be a path or a URL, not ${JSON.stringify(raw.parent)}`); })());
  const threadSizeCap = typeof raw.threadSizeCap === 'number' ? raw.threadSizeCap : undefined;
  return { configPath, projectDir, projectId, name, mirrors, threads, views, defaultGraph, parent, threadSizeCap, perfLog: readPerfLog(raw, configPath), tombstoneGraceSeconds: readTombstoneGraceSeconds(raw, configPath), heapMb: readHeapMb(raw, configPath), search: readSearch(raw, configPath), httpPort: readHttpPort(raw, configPath), runtimeDir: readRuntimeDir(raw, configPath) };
}

/**
 * The config of the project the caller is in: the walk-up from `startDir` (default: the caller's directory, `callerDirectory()`) to the nearest `aperas.config.json`, read and
 * checked. Throws `NoGraphRootError`, with the words of `noGraphText`, when there is none: this is the one place a command that needs a graph is refused for want of one, and
 * every resolver of a setting, of a mirror or of the run directory comes through here, so no verb has a check of its own. A config that exists and cannot be read is an error
 * that names the file: it never falls back to another graph.
 */
export function resolveProjectConfig(startDir?: string): ProjectConfig {
  const from: CallerDirectory = startDir === undefined ? describeCallerDirectory() : { dir: resolve(startDir), via: 'the directory given' };
  const configPath = findConfigFile(from.dir);
  if (configPath === null) {
    const began = from.via === 'the directory given' ? 'where the search began' : `where the search began: ${from.via}`;
    throw new NoGraphRootError(noGraphText(`no ${CONFIG_FILENAME} was found in ${from.dir} (${began}) or in any directory above it; ${describeCallerEnv()}`));
  }
  return readProjectConfig(configPath);
}

/** The mirror a path without a graph means: the record whose graph is the `default` of the project. */
export function defaultMirrorOf(project: ProjectConfig): MirrorConfig {
  return project.mirrors.find((m) => m.graphId === project.defaultGraph)!;
}

/** The default mirror of the project the caller is in. */
export function resolveDefaultMirror(startDir?: string): MirrorConfig {
  return defaultMirrorOf(resolveProjectConfig(startDir));
}

/** The artifacts directory of the default mirror (`getArtifactsDir`'s default). A mirror with no projection has none: an error that says so. */
export function resolveArtifactsRoot(startDir?: string): string {
  const project = resolveProjectConfig(startDir);
  const mirror = defaultMirrorOf(project);
  if (mirror.artifacts === null) throw new Error(`${project.configPath}: the default graph ${JSON.stringify(mirror.graphId)} (${mirror.apeiron}) has no artifacts directory ("artifacts": ""), so there is no projection to read or write`);
  return mirror.artifacts;
}

/** The name of the project as a UI shows it (the endpoint `/api/graph` answers it as `name`): the config's `name`, else its `projectId`. */
export function resolveProjectName(startDir?: string): string {
  return resolveProjectConfig(startDir).name;
}

/** The built-in cap on the live blocks of a thread, in force when neither the environment nor a config sets one. */
export const DEFAULT_THREAD_SIZE_CAP = 200;

/** Live-block-count cap for a `.threads/`-scoped artifact (design/aperas-skill.md's Threads), past which `service.ts` reports a warning on every further write to it until it's pruned.
 *  The precedence: `APERAS_THREAD_SIZE_CAP`; then the `threadSizeCap` of the config the walk-up finds, or the built-in default when that config does not set one. */
export function resolveEffectiveThreadSizeCap(startDir?: string): number {
  if (process.env.APERAS_THREAD_SIZE_CAP) {
    const parsed = Number(process.env.APERAS_THREAD_SIZE_CAP);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return resolveProjectConfig(startDir).threadSizeCap ?? DEFAULT_THREAD_SIZE_CAP;
}

// -- The settings of the service (design/packaging.md, "Settings of the service") ------------------------------------------------------------------------
// `httpPort`, `runtimeDir`, `tombstoneGraceSeconds`, `heapMb` and `search`, each read with one precedence: the environment, then the config the walk-up finds, then the default.

/** The built-in port of the HTTP listener when nothing sets one: it spells "apeo" on a phone keypad, as the dev ports of `packages/web/vite.config.ts` spell "aper" and "apei". */
export const DEFAULT_HTTP_PORT = 2736;
/** The port `aperas init` suggests in the config (as a hint key), apart from the built-in one so that two projects on one machine do not meet on the default; the user changes it by hand when several exist. */
export const SUGGESTED_HTTP_PORT = 52736;
export const HTTP_PORT_ENV = 'APERAS_HTTP_PORT';
export const RUNTIME_DIR_ENV = 'APERAS_RUNTIME_DIR';
/** The built-in grace window of the sweep, in seconds (24 hours): a tombstone younger than it survives the sweep, so that a removal can be revived. 0 keeps the immediate delete. */
export const DEFAULT_TOMBSTONE_GRACE_SECONDS = 86_400;
export const TOMBSTONE_GRACE_ENV = 'APERAS_TOMBSTONE_GRACE_SECONDS';
export const HEAP_MB_ENV = 'APERAS_HEAP_MB';
/** The modes of the search option: `off` loads no embedder, vector or text index; the other three are accepted while no index exists. */
export const SEARCH_MODES = ['off', 'text', 'vector', 'hybrid'] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];
export const DEFAULT_SEARCH: SearchMode = 'off';
export const SEARCH_ENV = 'APERAS_SEARCH';
export const isSearchMode = (v: unknown): v is SearchMode => typeof v === 'string' && (SEARCH_MODES as readonly string[]).includes(v);
/** The smallest heap a setting may name, in MB. */
export const MIN_HEAP_MB = 256;
/** The floor of the built-in heap, in MB: about the default of V8 on a machine of a few GB. */
export const HEAP_FLOOR_MB = 2048;
/** The cap of the built-in heap, in MB: the survey of the scale held 150 MB of text at about 4 GB, and the engine's format wall is near 205 MB of text in one graph, so 8 GB is room enough. */
export const HEAP_CAP_MB = 8192;
/** The share of the machine's memory the built-in heap takes. */
export const HEAP_SHARE = 0.5;

/** The built-in heap of the service process in MB for a machine of `totalMemBytes`: `HEAP_SHARE` of it, never under `HEAP_FLOOR_MB` and never over `HEAP_CAP_MB`. */
export function defaultHeapMb(totalMemBytes: number = totalmem()): number {
  const share = Math.floor((totalMemBytes / (1024 * 1024)) * HEAP_SHARE);
  return Math.min(HEAP_CAP_MB, Math.max(HEAP_FLOOR_MB, share));
}

/** Where the value of one setting came from: `environment` (the variable named in `source`), `config` (the file named in `source`) or `default` (`source` says what the default was made of). */
export interface SettingSource<T> {
  value: T;
  via: 'environment' | 'config' | 'default';
  source: string;
}

export interface ServiceSettings {
  httpPort: SettingSource<number>;
  runtimeDir: SettingSource<string>;
  /** The grace window of the sweep, in seconds. */
  tombstoneGraceSeconds: SettingSource<number>;
  /** The old-space heap the service process is started with, in MB. */
  heapMb: SettingSource<number>;
  /** The search option of the service. */
  search: SettingSource<SearchMode>;
  /** The config the settings were read from. */
  configPath: string;
  /** The project: its id (which names the default run directory) and its name (which a UI shows). */
  projectId: string;
  name: string;
}

/** The default run directory of a project, with the variable or the temporary directory it was made under: `${XDG_RUNTIME_DIR:-<tmpdir>}/<projectId>-aperas-<uid>`, `<uid>` being `process.getuid()` where it exists and left out with its dash where it does not. */
export function defaultRuntimeDir(projectId: string): { path: string; base: 'XDG_RUNTIME_DIR' | 'the temporary directory' } {
  const fromVariable = Boolean(process.env.XDG_RUNTIME_DIR?.trim());
  const base = fromVariable ? resolve(process.env.XDG_RUNTIME_DIR!) : tmpdir();
  const uid = typeof process.getuid === 'function' ? `-${process.getuid()}` : '';
  return { path: resolve(base, `${projectId}-aperas${uid}`), base: fromVariable ? 'XDG_RUNTIME_DIR' : 'the temporary directory' };
}

/**
 * The settings of the service for the project the caller is in (the config the walk-up finds from `startDir`, default: the caller's directory). `APERAS_HTTP_PORT` (a positive integer)
 * over the config's `httpPort` over 2736; `APERAS_RUNTIME_DIR` over the config's `runtimeDir` (made absolute from the config's directory) over
 * `${XDG_RUNTIME_DIR:-<tmpdir>}/<projectId>-aperas-<uid>`, `<uid>` being `process.getuid()` where it exists and left out with its dash where it does not.
 */
export function resolveServiceSettings(startDir?: string): ServiceSettings {
  const config = resolveProjectConfig(startDir);

  let httpPort: SettingSource<number>;
  const envPort = Number(process.env[HTTP_PORT_ENV]);
  if (process.env[HTTP_PORT_ENV]?.trim() && Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) httpPort = { value: envPort, via: 'environment', source: HTTP_PORT_ENV };
  else if (config.httpPort !== undefined) httpPort = { value: config.httpPort, via: 'config', source: config.configPath };
  else httpPort = { value: DEFAULT_HTTP_PORT, via: 'default', source: `the built-in ${DEFAULT_HTTP_PORT}` };

  let runtimeDir: SettingSource<string>;
  const envDir = process.env[RUNTIME_DIR_ENV];
  if (envDir?.trim()) runtimeDir = { value: resolve(envDir), via: 'environment', source: RUNTIME_DIR_ENV };
  else if (config.runtimeDir !== undefined) runtimeDir = { value: config.runtimeDir, via: 'config', source: config.configPath };
  else {
    const fallback = defaultRuntimeDir(config.projectId);
    runtimeDir = { value: fallback.path, via: 'default', source: `${fallback.base}/<projectId>-aperas-<uid>, the projectId being ${config.projectId}` };
  }
  let tombstoneGraceSeconds: SettingSource<number>;
  const envGrace = process.env[TOMBSTONE_GRACE_ENV];
  const parsedGrace = Number(envGrace);
  if (envGrace?.trim() && Number.isFinite(parsedGrace) && parsedGrace >= 0) tombstoneGraceSeconds = { value: parsedGrace, via: 'environment', source: TOMBSTONE_GRACE_ENV };
  else if (config.tombstoneGraceSeconds !== undefined) tombstoneGraceSeconds = { value: config.tombstoneGraceSeconds, via: 'config', source: config.configPath };
  else tombstoneGraceSeconds = { value: DEFAULT_TOMBSTONE_GRACE_SECONDS, via: 'default', source: `the built-in ${DEFAULT_TOMBSTONE_GRACE_SECONDS}` };
  let heapMb: SettingSource<number>;
  const envHeap = process.env[HEAP_MB_ENV];
  const parsedHeap = Number(envHeap);
  if (envHeap?.trim() && Number.isInteger(parsedHeap) && parsedHeap >= MIN_HEAP_MB) heapMb = { value: parsedHeap, via: 'environment', source: HEAP_MB_ENV };
  else if (config.heapMb !== undefined) heapMb = { value: config.heapMb, via: 'config', source: config.configPath };
  else heapMb = { value: defaultHeapMb(), via: 'default', source: `${HEAP_SHARE * 100}% of ${Math.floor(totalmem() / (1024 * 1024))} MB of memory, between ${HEAP_FLOOR_MB} and ${HEAP_CAP_MB}` };
  let search: SettingSource<SearchMode>;
  const envSearch = process.env[SEARCH_ENV]?.trim();
  if (isSearchMode(envSearch)) search = { value: envSearch, via: 'environment', source: SEARCH_ENV };
  else if (config.search !== undefined) search = { value: config.search, via: 'config', source: config.configPath };
  else search = { value: DEFAULT_SEARCH, via: 'default', source: `the built-in ${DEFAULT_SEARCH}` };
  return { httpPort, runtimeDir, tombstoneGraceSeconds, heapMb, search, configPath: config.configPath, projectId: config.projectId, name: config.name };
}

// -- The graphs of the shell (design/core.md, "Addressing"; design/packaging.md, "The project graphs") ----------------------------------------------------
// The graphs of the shell are made from the records of the project's config: one for each content mirror, with the id of its mirror, in the order of the config; then the threads graph
// `threads.<projectId>` and the views graph `views.<projectId>`, the two graphs of the project itself, git-ignored and beside the config unless a record of `graphs` places them.

/** The flush interval of a content mirror when its record gives none. */
export const DEFAULT_MAIN_FLUSH_MS = 10_000;
/** The flush interval of the two project graphs when no record gives one. */
export const DEFAULT_PROJECT_FLUSH_MS = 3_000;
/** The directory, inside the `apeiron` directory of a mirror, that holds the mirror lock and nothing else. */
export const STATE_DIRECTORY = '.state';
/** The project id of the helpers that make settings with no config (`graphSettingsOfDirectory`, the handle of the tests): only the ids of the two project graphs depend on it. */
export const HELPER_PROJECT_ID = 'scratch.test';

/** What a graph of the shell is: the default mirror, another content mirror, or one of the two graphs of the project. The role gives the kinds the graph holds. */
export type GraphRole = 'default' | 'content' | 'threads' | 'views';

/** The kinds each role holds, in the order of the files of a mapping (design/core.md, "Written by graph and kind"). Profiles live in the default graph only. */
export const KINDS_OF_ROLE: Readonly<Record<GraphRole, readonly string[]>> = {
  default: ['ArtifactNode', 'FolderNode', 'BlockNode', 'Profile'],
  content: ['ArtifactNode', 'FolderNode', 'BlockNode'],
  threads: ['ArtifactNode', 'FolderNode', 'BlockNode'],
  views: ['TreeView'],
};

/** The settings of one graph: its role (which says its kinds), where its mirror is (an absolute directory) and how often it is flushed. */
export interface GraphSettings {
  readonly graph: string;
  readonly directory: string;
  readonly flushIntervalMs: number;
  readonly role: GraphRole;
  /** For a graph with a projection (a content mirror, the default one included, and the threads graph): the directory of its projection, or null when it has none (the views graph, a mirror with `artifacts: ""`).
   *  Undefined: not given, and the shell reads it from the config (`getArtifactsDir()` for the default mirror, the config's threads graph for the threads graph), as the helpers of the tests do. */
  readonly artifacts?: string | null;
}

/** Every graph of the project in the order of the shell: the content mirrors, then the threads graph, then the views graph. */
export function graphsOfProject(project: ProjectConfig): MirrorConfig[] {
  return [...project.mirrors, project.threads, project.views];
}

/** The settings of the graphs of a project: for each content mirror in the order of the config, its graph (its id), its directory, its artifacts root and its flush interval (its record's, else 10 s);
 *  then the threads graph and the views graph, with their directories and artifacts roots (the views graph has none), every 3 s unless their record gives an interval. */
export function graphSettingsOf(project: ProjectConfig): GraphSettings[] {
  return [
    ...project.mirrors.map((m): GraphSettings => ({ graph: m.graphId, directory: m.apeiron, flushIntervalMs: m.flushIntervalMs ?? DEFAULT_MAIN_FLUSH_MS, role: m.graphId === project.defaultGraph ? 'default' : 'content', artifacts: m.artifacts })),
    ...[project.threads, project.views].map((g): GraphSettings => ({ graph: g.graphId, directory: g.apeiron, flushIntervalMs: g.flushIntervalMs ?? DEFAULT_PROJECT_FLUSH_MS, role: g.role, artifacts: g.artifacts })),
  ];
}

/** The settings of the two project graphs where an implicit project would place them, beside a mirror at `directory` (`.threads/Apeiron` and `.views` in the directory that holds it): the helper of the tests and of the commands
 *  that open a mirror without a config. `directory` may be relative, and then so are they. */
export function implicitProjectGraphSettings(directory: string, projectId: string = HELPER_PROJECT_ID): GraphSettings[] {
  const project = dirname(directory);
  return [
    { graph: threadsGraphIdOf(projectId), directory: join(project, THREADS_DIRECTORY, 'Apeiron'), flushIntervalMs: DEFAULT_PROJECT_FLUSH_MS, role: 'threads' },
    { graph: viewsGraphIdOf(projectId), directory: join(project, VIEWS_DIRECTORY), flushIntervalMs: DEFAULT_PROJECT_FLUSH_MS, role: 'views', artifacts: null },
  ];
}

/** The settings of a project of one mirror at `directory` with the graph id `graph` (default `tree`) and the two project graphs of an implicit project: the helper of the tests and of the commands that open a mirror without a config. */
export function graphSettingsOfDirectory(directory: string, mainFlushIntervalMs?: number, graph: string = DEFAULT_GRAPH_ID, projectId: string = HELPER_PROJECT_ID): GraphSettings[] {
  return [
    { graph, directory, flushIntervalMs: mainFlushIntervalMs ?? DEFAULT_MAIN_FLUSH_MS, role: 'default' },
    ...implicitProjectGraphSettings(directory, projectId),
  ];
}
