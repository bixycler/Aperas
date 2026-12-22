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

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { isGraphName } from './apeironNgn/graphName';

const CONFIG_FILENAME = 'aperas.config.json';
/** The file of a mirror that defines its graph's id, directly in the mirror's `apeiron` directory. */
export const GRAPH_FILENAME = 'aperas.graph.json';
/** The id of a graph whose mirror defines none, for compatibility with the system as it was. */
export const DEFAULT_GRAPH_ID = 'tree';
/** The catalog of the project, beside the config (design/packaging.md, "The handshake over the catalog"): the content mirrors created through the HTTP API, written by the service and never by hand. */
export const CATALOG_FILENAME = 'aperas.catalog.json';
/** The folder beside the config under which the API makes the mirror of a graph it creates: `graphs/<graphId>/Apeiron` and `graphs/<graphId>/artifacts`. */
export const CATALOG_DIRECTORY = 'graphs';
/** The catalog file of the config at `configPath`. */
export const catalogPathOf = (configPath: string): string => join(dirname(configPath), CATALOG_FILENAME);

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
  /** The ids of the content mirrors that came from the catalog (`aperas.catalog.json`, written by the API) rather than from the config's `graphs`; they are in `mirrors` too, after the config's. */
  catalog: readonly string[];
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
  /** The address the service's HTTP listener binds; undefined when the config does not set it, which is `DEFAULT_HTTP_BIND`. */
  httpBind?: string;
  /** The secret of the backend scope of the HTTP API (`Authorization: Bearer`); undefined when the config does not set it, and then no Bearer credential is accepted. */
  httpSecret?: string;
  /** The largest request body the HTTP API reads, in MB; undefined when the config does not set it, which is `DEFAULT_HTTP_BODY_LIMIT_MB`. */
  httpBodyLimitMb?: number;
  /** How long a request of the HTTP API waits in the queue of the project, in seconds, before it is answered `busy`; undefined when the config does not set it, which is `DEFAULT_HTTP_QUEUE_WAIT_SECONDS`. */
  httpQueueWaitSeconds?: number;
  /** How long the body of a request of the HTTP API may stay silent, in seconds, before the request is closed `408`; undefined when the config does not set it, which is `DEFAULT_HTTP_BODY_WAIT_SECONDS`. */
  httpBodyWaitSeconds?: number;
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

/** `httpBind` as a config may set it: an IP address (v4 or v6), or absent. Anything else is an error that names the file. */
function readHttpBind(raw: Record<string, unknown>, configPath: string): string | undefined {
  if (raw.httpBind === undefined) return undefined;
  if (typeof raw.httpBind !== 'string' || isIP(raw.httpBind) === 0) throw new Error(`${configPath}: "httpBind" must be an IP address, not ${JSON.stringify(raw.httpBind)}`);
  return raw.httpBind;
}

/** `httpSecret` as a config may set it: a non-empty string, or absent. The text of an error never holds the value. */
function readHttpSecret(raw: Record<string, unknown>, configPath: string): string | undefined {
  if (raw.httpSecret === undefined) return undefined;
  if (typeof raw.httpSecret !== 'string' || raw.httpSecret === '') throw new Error(`${configPath}: "httpSecret" must be a non-empty string`);
  return raw.httpSecret;
}

/** `httpBodyLimitMb` as a config may set it: a finite number of MB above zero, or absent. Anything else is an error that names the file. */
function readHttpBodyLimitMb(raw: Record<string, unknown>, configPath: string): number | undefined {
  if (raw.httpBodyLimitMb === undefined) return undefined;
  const v = raw.httpBodyLimitMb;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`${configPath}: "httpBodyLimitMb" must be a number of MB above zero, not ${JSON.stringify(v)}`);
  return v;
}

/** `httpQueueWaitSeconds` as a config may set it: a finite number of seconds above zero, or absent. Anything else is an error that names the file. */
function readHttpQueueWaitSeconds(raw: Record<string, unknown>, configPath: string): number | undefined {
  if (raw.httpQueueWaitSeconds === undefined) return undefined;
  const v = raw.httpQueueWaitSeconds;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`${configPath}: "httpQueueWaitSeconds" must be a number of seconds above zero, not ${JSON.stringify(v)}`);
  return v;
}

/** `httpBodyWaitSeconds` as a config may set it: a finite number of seconds above zero, or absent. Anything else is an error that names the file. */
function readHttpBodyWaitSeconds(raw: Record<string, unknown>, configPath: string): number | undefined {
  if (raw.httpBodyWaitSeconds === undefined) return undefined;
  const v = raw.httpBodyWaitSeconds;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`${configPath}: "httpBodyWaitSeconds" must be a number of seconds above zero, not ${JSON.stringify(v)}`);
  return v;
}

/** `perfLog` as a config may set it: true or false, or absent. Anything else is an error that names the file. */
function readPerfLog(raw: Record<string, unknown>, configPath: string): boolean | undefined {
  return readSettable(raw, 'perfLog', configPath) as boolean | undefined;
}

/** `tombstoneGraceSeconds` as a config may set it: a finite number of seconds, zero or more, or absent. Anything else is an error that names the file. */
function readTombstoneGraceSeconds(raw: Record<string, unknown>, configPath: string): number | undefined {
  return readSettable(raw, 'tombstoneGraceSeconds', configPath) as number | undefined;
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
  return readSettable(raw, 'search', configPath) as SearchMode | undefined;
}

// -- The settings the API may change (design/packaging.md, "The interface of v1", Settings) --------------------------------------------------------------------
// Four options of the service may be set through the HTTP API: `search`, `embedding`, `perfLog` and `tombstoneGraceSeconds`. The reader of a value is one for the hand-written config, the file of
// the API and the request of the API, so that a value is accepted by all three or by none. A value set through the API is kept in `aperas.settings.json` beside `aperas.config.json`, a machine-written file
// the service writes atomically; the hand-written config is never rewritten. The order of precedence of a setting, highest first: the file of the API (`api`), the environment, the config, the default.

/** The file of the settings set through the API, beside the config. */
export const SETTINGS_FILENAME = 'aperas.settings.json';

/** The keys the API lists as settable. `embedding` is listed, and a set of it is refused until a reader of the value exists (`EMBEDDING_REFUSAL`). */
export const SETTABLE_KEYS = ['search', 'embedding', 'perfLog', 'tombstoneGraceSeconds'] as const;
export type SettableKey = (typeof SETTABLE_KEYS)[number];
/** The settable keys that have a reader: the ones the file of the API may hold. */
export type ReadableSettableKey = Exclude<SettableKey, 'embedding'>;
export const EMBEDDING_REFUSAL = 'The setting "embedding" has no reader yet: nothing in the service uses its value, so it cannot be set. Nothing was changed.';

interface SettingRule { readonly must: () => string; ok(value: unknown): boolean }
const SETTING_RULES: Readonly<Record<ReadableSettableKey, SettingRule>> = {
  search: { must: () => `one of ${SEARCH_MODES.map((m) => `"${m}"`).join(', ')}`, ok: (v) => isSearchMode(v) },
  perfLog: { must: () => 'true or false', ok: (v) => typeof v === 'boolean' },
  tombstoneGraceSeconds: { must: () => 'a number of seconds, zero or more', ok: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 },
};
export const isReadableSettableKey = (key: string): key is ReadableSettableKey => Object.prototype.hasOwnProperty.call(SETTING_RULES, key);

/** Why `value` is not one of the setting `key` (`must be one of "off", ..., not "x"`), or undefined when it is. The one rule of the config, the file of the API and the request of the API. */
export function settingProblem(key: ReadableSettableKey, value: unknown): string | undefined {
  const rule = SETTING_RULES[key];
  return rule.ok(value) ? undefined : `must be ${rule.must()}, not ${JSON.stringify(value)}`;
}

/** The setting `key` of a parsed config or settings file: undefined when absent, an error naming `file` when it is not valid. */
function readSettable(raw: Record<string, unknown>, key: ReadableSettableKey, file: string): unknown {
  const value = raw[key];
  if (value === undefined) return undefined;
  const problem = settingProblem(key, value);
  if (problem !== undefined) throw new Error(`${file}: "${key}" ${problem}`);
  return value;
}

/** The values the file of the API holds. */
export type ApiSettingValues = { search?: SearchMode; perfLog?: boolean; tombstoneGraceSeconds?: number };

/**
 * The settings the API has set: what `aperas.settings.json` holds, beside the config at `configPath`; none when the file is absent. A damaged file (not JSON, not an object, or holding a bad value) is passed over
 * whole, like a bad environment value: no value comes from it, so the rungs below it apply, and `warnings` carries one line that names the file and what is wrong. It never raises, so a damaged file stops no `status`,
 * `start` or service.
 */
export function readApiSettings(configPath: string): { values: ApiSettingValues; warnings: string[] } {
  const file = join(dirname(configPath), SETTINGS_FILENAME);
  if (!existsSync(file)) return { values: {}, warnings: [] };
  const passedOver = (why: string): { values: ApiSettingValues; warnings: string[] } => ({ values: {}, warnings: [`${why} It is passed over, and the values of the environment, the config and the defaults apply.`] });
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf-8')); } catch { return passedOver(`${file} is not valid JSON.`); }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return passedOver(`${file} must be a JSON object.`);
  const record = raw as Record<string, unknown>;
  const found: ApiSettingValues = {};
  for (const key of ['search', 'perfLog', 'tombstoneGraceSeconds'] as const) {
    let value: unknown;
    try { value = readSettable(record, key, file); } catch (e) { return passedOver(`${e instanceof Error ? e.message : String(e)}.`); }
    if (value !== undefined) (found as Record<string, unknown>)[key] = value;
  }
  return { values: found, warnings: [] };
}

/** Sets and unsets keys of `aperas.settings.json` beside the config at `configPath`, atomically (a temporary file in the same directory, renamed over the file); the values are checked by the caller. Gives the path of the file. */
export function writeApiSettings(configPath: string, set: Partial<Record<ReadableSettableKey, unknown>>, unset: readonly ReadableSettableKey[]): string {
  const file = join(dirname(configPath), SETTINGS_FILENAME);
  const next: Record<string, unknown> = {};
  Object.assign(next, readApiSettings(configPath).values); // a damaged file is replaced by the write: its values were passed over already
  for (const [key, value] of Object.entries(set)) next[key] = value;
  for (const key of unset) delete next[key];
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(temporary, file);
  return file;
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
function readMirrors(raw: Record<string, unknown>, configPath: string, baseDir: string = dirname(configPath)): Omit<MirrorConfig, 'graphId'>[] {
  const configDir = baseDir;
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

/** The records of the catalog file beside the config at `configPath`, in the shape of the records of `graphs` (paths relative to the config's directory); none when there is no file. A file that is no JSON object with a list `graphs` of records is an error that names it. */
export function readCatalogRecords(configPath: string): Omit<MirrorConfig, 'graphId'>[] {
  const file = catalogPathOf(configPath);
  if (!existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (err: any) {
    throw new Error(`${file} isn't valid JSON: ${err.message || err}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${file}: the catalog must be a JSON object { "graphs": [ { "apeiron": "...", "artifacts": "..." } ] }`);
  const graphs = (parsed as { graphs?: unknown }).graphs;
  if (!Array.isArray(graphs)) throw new Error(`${file}: "graphs" must be a list of records { "apeiron": "...", "artifacts": "..." }, not ${JSON.stringify(graphs)}`);
  if (graphs.length === 0) return [];
  // The same reader as the config's `graphs`, with the paths taken from the config's directory (the catalog sits beside it).
  return readMirrors({ graphs }, file, dirname(configPath));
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
  const fromConfig: MirrorConfig[] = records.map((record) => ({ ...record, graphId: readGraphId(record.apeiron) }));
  // The graphs created through the API follow the config's, in the order of the catalog; a catalog graph is a content mirror and nothing else, so it may not take the id of a project graph.
  const fromCatalog: MirrorConfig[] = readCatalogRecords(configPath).map((record) => ({ ...record, graphId: readGraphId(record.apeiron) }));
  for (const mirror of fromCatalog) {
    if (mirror.graphId === threadsId || mirror.graphId === viewsId) throw new Error(`${catalogPathOf(configPath)}: the graph ${JSON.stringify(mirror.graphId)} (${mirror.apeiron}) is the ${mirror.graphId === threadsId ? 'threads' : 'views'} graph of the project, not a content mirror`);
  }
  const listed: MirrorConfig[] = [...fromConfig, ...fromCatalog];
  const catalogIds = new Set(fromCatalog.map((m) => m.graphId));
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
  /** The content mirrors of the config alone: the count that makes `default` required, since a graph the API creates must not turn a project of one mirror into one that needs the key. */
  const ofConfig = mirrors.filter((m) => !catalogIds.has(m.graphId));
  if (ofConfig.length === 0) throw new Error(`${configPath}: "graphs" must list at least one content mirror besides the threads graph ${JSON.stringify(threadsId)} and the views graph ${JSON.stringify(viewsId)}`);
  const threads = explicit(threadsId, 'threads') ?? implicitProjectGraph(configPath, projectDir, 'threads', threadsId);
  const views = explicit(viewsId, 'views') ?? implicitProjectGraph(configPath, projectDir, 'views', viewsId);

  let defaultGraph: string;
  if (raw.default === undefined) {
    if (ofConfig.length > 1) throw new Error(`${configPath}: "default" is required for a project of ${ofConfig.length} content mirrors: the id of the graph that a path without a graph means (${ofConfig.map((m) => JSON.stringify(m.graphId)).join(', ')})`);
    defaultGraph = ofConfig[0]!.graphId;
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
  return { configPath, projectDir, projectId, name, mirrors, threads, views, catalog: [...catalogIds], defaultGraph, parent, threadSizeCap, perfLog: readPerfLog(raw, configPath), tombstoneGraceSeconds: readTombstoneGraceSeconds(raw, configPath), heapMb: readHeapMb(raw, configPath), search: readSearch(raw, configPath), httpPort: readHttpPort(raw, configPath), httpBind: readHttpBind(raw, configPath), httpSecret: readHttpSecret(raw, configPath), httpBodyLimitMb: readHttpBodyLimitMb(raw, configPath), httpQueueWaitSeconds: readHttpQueueWaitSeconds(raw, configPath), httpBodyWaitSeconds: readHttpBodyWaitSeconds(raw, configPath), runtimeDir: readRuntimeDir(raw, configPath) };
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
export const DEFAULT_THREAD_SIZE_CAP = 1000;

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
// `httpPort`, `httpBind`, `httpSecret`, `httpBodyLimitMb`, `httpQueueWaitSeconds`, `httpBodyWaitSeconds`, `runtimeDir`, `tombstoneGraceSeconds`, `heapMb`, `search` and `perfLog`, each read with one precedence: for the four the API may set (`SETTABLE_KEYS`) the file of the API first, then the environment, then the config the walk-up finds, then the default.

/** The built-in port of the HTTP listener when nothing sets one: it spells "apeo" on a phone keypad, as the dev ports of `packages/web/vite.config.ts` spell "aper" and "apei". */
export const DEFAULT_HTTP_PORT = 2736;
/** The port `aperas init` suggests in the config (as a hint key), apart from the built-in one so that two projects on one machine do not meet on the default; the user changes it by hand when several exist. */
export const SUGGESTED_HTTP_PORT = 52736;
export const HTTP_PORT_ENV = 'APERAS_HTTP_PORT';
/** The built-in address of the HTTP listener: the loopback, so that only this machine reaches it. */
export const DEFAULT_HTTP_BIND = '127.0.0.1';
export const HTTP_BIND_ENV = 'APERAS_HTTP_BIND';
/** The variable of the secret of the backend scope (`Authorization: Bearer`) of the HTTP API. */
export const HTTP_SECRET_ENV = 'APERAS_HTTP_SECRET';
/** The built-in largest request body of the HTTP API, in MB. */
export const DEFAULT_HTTP_BODY_LIMIT_MB = 16;
export const HTTP_BODY_LIMIT_MB_ENV = 'APERAS_HTTP_BODY_LIMIT_MB';
/** The built-in wait of a request of the HTTP API in the queue of the project, in seconds, after which it is answered `busy`. */
export const DEFAULT_HTTP_QUEUE_WAIT_SECONDS = 30;
export const HTTP_QUEUE_WAIT_SECONDS_ENV = 'APERAS_HTTP_QUEUE_WAIT_SECONDS';
/** The built-in silence of a request body of the HTTP API, in seconds: a body that sends nothing for this long is closed `408`. */
export const DEFAULT_HTTP_BODY_WAIT_SECONDS = 30;
export const HTTP_BODY_WAIT_SECONDS_ENV = 'APERAS_HTTP_BODY_WAIT_SECONDS';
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
/** `1` or `0` turns the detail of the performance log on or off over the config; any other value is passed over. */
export const PERF_LOG_ENV = 'APERAS_PERF_LOG';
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

/** Where the value of one setting came from: `api` (the file of the API named in `source`), `environment` (the variable named in `source`), `config` (the file named in `source`) or `default` (`source` says what the default was made of). */
export interface SettingSource<T> {
  value: T;
  via: 'api' | 'environment' | 'config' | 'default';
  source: string;
}

export interface ServiceSettings {
  httpPort: SettingSource<number>;
  /** The address the HTTP listener binds. */
  httpBind: SettingSource<string>;
  /** The secret of the backend scope of the HTTP API; the value is undefined when none is set. It is never printed. */
  httpSecret: SettingSource<string | undefined>;
  /** The largest request body of the HTTP API, in MB. */
  httpBodyLimitMb: SettingSource<number>;
  /** The wait of a request of the HTTP API in the queue, in seconds. */
  httpQueueWaitSeconds: SettingSource<number>;
  httpBodyWaitSeconds: SettingSource<number>;
  runtimeDir: SettingSource<string>;
  /** The grace window of the sweep, in seconds. */
  tombstoneGraceSeconds: SettingSource<number>;
  /** The old-space heap the service process is started with, in MB. */
  heapMb: SettingSource<number>;
  /** The search option of the service. */
  search: SettingSource<SearchMode>;
  /** Whether the service writes the detail of the performance log. */
  perfLog: SettingSource<boolean>;
  /** What a reader passed over, each a line that names the file: today a damaged `aperas.settings.json`. Empty when nothing was. */
  warnings: string[];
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
  const { values: api, warnings } = readApiSettings(config.configPath);
  const apiFile = join(dirname(config.configPath), SETTINGS_FILENAME);

  let httpPort: SettingSource<number>;
  const envPort = Number(process.env[HTTP_PORT_ENV]);
  if (process.env[HTTP_PORT_ENV]?.trim() && Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) httpPort = { value: envPort, via: 'environment', source: HTTP_PORT_ENV };
  else if (config.httpPort !== undefined) httpPort = { value: config.httpPort, via: 'config', source: config.configPath };
  else httpPort = { value: DEFAULT_HTTP_PORT, via: 'default', source: `the built-in ${DEFAULT_HTTP_PORT}` };

  let httpBind: SettingSource<string>;
  const envBind = process.env[HTTP_BIND_ENV]?.trim();
  if (envBind && isIP(envBind) !== 0) httpBind = { value: envBind, via: 'environment', source: HTTP_BIND_ENV };
  else if (config.httpBind !== undefined) httpBind = { value: config.httpBind, via: 'config', source: config.configPath };
  else httpBind = { value: DEFAULT_HTTP_BIND, via: 'default', source: `the built-in ${DEFAULT_HTTP_BIND}` };
  let httpSecret: SettingSource<string | undefined>;
  const envSecret = process.env[HTTP_SECRET_ENV];
  if (envSecret !== undefined && envSecret !== '') httpSecret = { value: envSecret, via: 'environment', source: HTTP_SECRET_ENV };
  else if (config.httpSecret !== undefined) httpSecret = { value: config.httpSecret, via: 'config', source: config.configPath };
  else httpSecret = { value: undefined, via: 'default', source: 'none set' };
  let httpBodyLimitMb: SettingSource<number>;
  const envBody = process.env[HTTP_BODY_LIMIT_MB_ENV];
  const parsedBody = Number(envBody);
  if (envBody?.trim() && Number.isFinite(parsedBody) && parsedBody > 0) httpBodyLimitMb = { value: parsedBody, via: 'environment', source: HTTP_BODY_LIMIT_MB_ENV };
  else if (config.httpBodyLimitMb !== undefined) httpBodyLimitMb = { value: config.httpBodyLimitMb, via: 'config', source: config.configPath };
  else httpBodyLimitMb = { value: DEFAULT_HTTP_BODY_LIMIT_MB, via: 'default', source: `the built-in ${DEFAULT_HTTP_BODY_LIMIT_MB}` };
  let httpBodyWaitSeconds: SettingSource<number>;
  const envBodyWait = process.env[HTTP_BODY_WAIT_SECONDS_ENV];
  const parsedBodyWait = Number(envBodyWait);
  if (envBodyWait?.trim() && Number.isFinite(parsedBodyWait) && parsedBodyWait > 0) httpBodyWaitSeconds = { value: parsedBodyWait, via: 'environment', source: HTTP_BODY_WAIT_SECONDS_ENV };
  else if (config.httpBodyWaitSeconds !== undefined) httpBodyWaitSeconds = { value: config.httpBodyWaitSeconds, via: 'config', source: config.configPath };
  else httpBodyWaitSeconds = { value: DEFAULT_HTTP_BODY_WAIT_SECONDS, via: 'default', source: `the built-in ${DEFAULT_HTTP_BODY_WAIT_SECONDS}` };
  let httpQueueWaitSeconds: SettingSource<number>;
  const envWait = process.env[HTTP_QUEUE_WAIT_SECONDS_ENV];
  const parsedWait = Number(envWait);
  if (envWait?.trim() && Number.isFinite(parsedWait) && parsedWait > 0) httpQueueWaitSeconds = { value: parsedWait, via: 'environment', source: HTTP_QUEUE_WAIT_SECONDS_ENV };
  else if (config.httpQueueWaitSeconds !== undefined) httpQueueWaitSeconds = { value: config.httpQueueWaitSeconds, via: 'config', source: config.configPath };
  else httpQueueWaitSeconds = { value: DEFAULT_HTTP_QUEUE_WAIT_SECONDS, via: 'default', source: `the built-in ${DEFAULT_HTTP_QUEUE_WAIT_SECONDS}` };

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
  if (api.tombstoneGraceSeconds !== undefined) tombstoneGraceSeconds = { value: api.tombstoneGraceSeconds, via: 'api', source: apiFile };
  else if (envGrace?.trim() && Number.isFinite(parsedGrace) && parsedGrace >= 0) tombstoneGraceSeconds = { value: parsedGrace, via: 'environment', source: TOMBSTONE_GRACE_ENV };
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
  if (api.search !== undefined) search = { value: api.search, via: 'api', source: apiFile };
  else if (isSearchMode(envSearch)) search = { value: envSearch, via: 'environment', source: SEARCH_ENV };
  else if (config.search !== undefined) search = { value: config.search, via: 'config', source: config.configPath };
  else search = { value: DEFAULT_SEARCH, via: 'default', source: `the built-in ${DEFAULT_SEARCH}` };
  let perfLog: SettingSource<boolean>;
  const envPerf = process.env[PERF_LOG_ENV];
  if (api.perfLog !== undefined) perfLog = { value: api.perfLog, via: 'api', source: apiFile };
  else if (envPerf === '1' || envPerf === '0') perfLog = { value: envPerf === '1', via: 'environment', source: PERF_LOG_ENV };
  else if (config.perfLog !== undefined) perfLog = { value: config.perfLog, via: 'config', source: config.configPath };
  else perfLog = { value: false, via: 'default', source: 'the built-in false' };
  return { httpPort, httpBind, httpSecret, httpBodyLimitMb, httpQueueWaitSeconds, httpBodyWaitSeconds, runtimeDir, tombstoneGraceSeconds, heapMb, search, perfLog, configPath: config.configPath, projectId: config.projectId, name: config.name, warnings };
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
