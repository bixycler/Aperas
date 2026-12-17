/**
 * The HTTP API v1 (design/packaging.md, "The interface of v1"): one handler for the unix socket and for TCP, `POST /v1/projects/<projectId>/graphs/<graphId>/<op>` for an operation on content and
 * `POST /v1/projects/<projectId>/<op>` for a project-level one, one route for each operation of `SERVICE_OPS`. The module is pure: it reads a request (method, path, headers, a way to read the body), checks the
 * credential and its scope, builds the `ServiceRequest` of the operation and hands it to the service through `ApiDeps` (the queue and the execution), and gives back a status and a body. The only code that
 * touches `node:http` is `serveApi` at the end, which adapts a request and a response to the handler. The routes that are no operation of the service are `settings` (`settingsApi.ts`), `batch`, the catalog of graphs, `graphs` (`catalogApi.ts`; `GET` lists, `POST` creates, `DELETE` on `graphs/<graphId>` drops) and `handshake`, which the handler answers itself.
 *
 * Two kinds of route (design/packaging.md, "The two kinds of route"). A per-graph route `/graphs/<graphId>/<op>` serves its graph alone, and the service rejects an argument that resolves to another graph (`strayArgument.ts`). A project-level route `/<op>` takes the whole project: every operation on a graph's content
 * has a twin there (`PROJECT_TWINS`) with an optional field `graph` that scopes the paths that have no graph of their own, and the twin follows an argument that names its graph (an address, the alias `.threads/`, a node id). `GET …/ping` answers the identity and `POST …/handshake` the handshake (`ready`, or `refused` with its kind and reason).
 *
 * Two scopes in a single API (design/packaging.md, "Two scopes in a single API"). A caller has the backend scope (every operation) when it came over the unix socket, whose permissions are the guard, or
 * sent `Authorization: Bearer <httpSecret>`; it has the browser scope when it sent the per-run token of the page in `X-Aperas-Token`. The browser scope is a table of eight operations, each with the fields the
 * browser may send, the fields it cannot change (`BROWSER_SCOPE`): an operation outside the table, and a field outside its entry, are refused with 403 even with a valid token. On TCP the `Host` check, the
 * `Origin` allowlist and the bind of the listener (`listenerAuth.ts`) apply to every call with no valid Bearer secret; a Bearer call and the socket skip the first two, since no browser sends them.
 *
 * What the old `/api/*` routes did not do and this does: the request goes through the queue of the project (`ApiDeps.enqueue`), where it waits at most `queueWaitMs` before the answer is 503 `busy`; the idle timer
 * is reset by `ApiDeps.execute`; the answer carries the standing `conflict` and `linkWarning`; the body is read up to a limit. A request takes the fields `flush` and `reload` of its operation when the operation has them (a write flushes at once with `flush`, a read starts from the files with
 * `reload`), as on the socket. A call to an operation that has ready-made lines (`cliLines.ts`) can ask for them with `render`: the answer is `{ ok, lines, errLines, exit }` in place of `result`, with the standing conditions and the notes of a write in `errLines`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CONFLICT_RESOLUTION_HINT, type ClientIdentity, type HandshakeResult, type ServiceRequest } from './serviceProtocol';
import { allowedOrigins, hostAllowed, safeEqual } from './listenerAuth';
import type { CatalogRequest } from './catalogApi';
import { isRenderOp, renderAnswer, RENDER_OPTION_FIELDS, type RenderOptions } from './cliLines';

export type ApiScope = 'backend' | 'browser';
/** How the call reached the listener: over the unix socket (the backend scope, guarded by its permissions) or over TCP (the scope follows the credential). */
export type ApiTransport = 'socket' | 'tcp';

/** The codes of an error answer (design/packaging.md, "Errors"), with `forbidden` added for a call whose credential is valid and whose scope does not hold the operation or the field. */
export type ApiErrorCode = 'bad_request' | 'too_large' | 'method_not_allowed' | 'unauthorized' | 'forbidden' | 'not_found' | 'project_mismatch' | 'conflict' | 'graph_in_use' | 'refused' | 'starting' | 'busy' | 'internal';

/** An error that already knows its status and code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly retryAfter: number | undefined;
  constructor(status: number, code: ApiErrorCode, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

// -- The routes ---------------------------------------------------------------------------------------------------------------------------------------

type FieldType = 'string' | 'boolean' | 'number' | 'strings' | { readonly enum: readonly string[] };
interface FieldSpec {
  readonly type: FieldType;
  readonly required?: boolean;
  /** The value of the request field when the body has none. */
  readonly default?: unknown;
  /** The name of the field in the `ServiceRequest`, when it is not the body's (`view` is `viewRef`). */
  readonly to?: string;
}
type Fields = Readonly<Record<string, FieldSpec>>;

type Op = ServiceRequest['op'];
export interface RouteSpec {
  readonly op: Op;
  /** `graph`: on content, under `/graphs/<graphId>/`; `project`: at the project's prefix (the twin of a route on content is one, with the field `graph`). */
  readonly level: 'graph' | 'project';
  /** The route after its prefix: the name of the operation, or `views/list` and the like. */
  readonly route: string;
  readonly fields: Fields;
  /** An operation that reads or writes the files of the artifacts directory by a path (`track`, `trackReverse`, `ingest`, `project`): the graph the route names decides, and one with no files folder (`"artifacts": ""`) is refused. */
  readonly files?: true;
}

const str = (required = false): FieldSpec => ({ type: 'string', required });
const flag = (value = false): FieldSpec => ({ type: 'boolean', default: value });
const optFlag: FieldSpec = { type: 'boolean' };
const num: FieldSpec = { type: 'number' };
const strs = (required = false): FieldSpec => ({ type: 'strings', required });
const view: FieldSpec = { type: 'string', to: 'viewRef' };
/** The fields `flush` and `reload` of the requests that have them (`ServiceRequest`): a write that flushes at once and a call that starts from the files, `false` when the body has none. The reads that flush nothing have `reload` alone. */
const FLUSH_RELOAD: Fields = { flush: flag(), reload: flag() };
const RELOAD: Fields = { reload: flag() };
/** The field of the operations that have ready-made lines (`cliLines.ts`): with `render` true the answer is `{ lines, errLines, exit }` in place of `result`, and the data stays the default. The fields that choose what a verb prints beside it (`format` of `tree`, `text` of `show`) are
 *  `RENDER_OPTION_FIELDS`. None of them is a field of the request of the operation, so the handler takes them out of the body before the request is built, and no entry of the browser scope allows them. */
const RENDER: Fields = { render: optFlag };

/** One route for each operation of `SERVICE_OPS`, in the order of `ServiceRequest`. A test checks that the two lists are one set. */
export const ROUTES: readonly RouteSpec[] = [
  { op: 'ping', level: 'project', route: 'ping', fields: {} },
  { op: 'reload', level: 'project', route: 'reload', fields: { discard: flag(), startAnyway: optFlag, ...RENDER } },
  { op: 'flush', level: 'project', route: 'flush', fields: { clobber: flag(), graph: str(), ...RENDER } },
  { op: 'track', level: 'graph', route: 'track', files: true, fields: { paths: strs(true), force: flag(), ...FLUSH_RELOAD, confirmed: optFlag, ...RENDER } },
  { op: 'trackReverse', level: 'graph', route: 'trackReverse', files: true, fields: { ...RELOAD, ...RENDER } },
  { op: 'ingest', level: 'graph', route: 'ingest', files: true, fields: { paths: strs(true), track: flag(), force: flag(), ...FLUSH_RELOAD, confirmed: optFlag, ...RENDER } },
  { op: 'unfold', level: 'graph', route: 'unfold', fields: { ref: str(true), view, peek: optFlag, showTombstoned: flag(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'fold', level: 'graph', route: 'fold', fields: { ref: str(true), view, ...FLUSH_RELOAD, ...RENDER } },
  { op: 'zoom', level: 'graph', route: 'zoom', fields: { ref: str(true), view, ...FLUSH_RELOAD, ...RENDER } },
  { op: 'resolve', level: 'graph', route: 'resolve', fields: { paths: strs(true), base: str(), createHolder: flag(), titles: strs(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'insert', level: 'graph', route: 'insert', fields: { path: str(true), base: str(), markdown: str(), after: str(), before: str(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'update', level: 'graph', route: 'update', fields: { path: str(true), base: str(), markdown: str(true), textOnly: flag(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'remove', level: 'graph', route: 'remove', fields: { path: str(true), base: str(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'revive', level: 'graph', route: 'revive', fields: { path: str(true), base: str(), after: str(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'retype', level: 'graph', route: 'retype', fields: { path: str(true), base: str(), to: str(true), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'project', level: 'graph', route: 'project', files: true, fields: { path: str(true), dryRun: flag(), force: flag(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'tree', level: 'graph', route: 'tree', fields: { pathArg: str(), maxDepth: num, noHolders: flag(), showTombstoned: flag(), view, detail: { type: { enum: ['long', 'short'] } }, ...RELOAD, format: { type: { enum: ['text', 'render-tree'] } }, ...RENDER } },
  { op: 'path', level: 'graph', route: 'path', fields: { idArg: str(true), ...RELOAD, ...RENDER } },
  { op: 'backlinks', level: 'graph', route: 'backlinks', fields: { pathArg: str(true), includeText: flag(), ...RELOAD, ...RENDER } },
  { op: 'show', level: 'graph', route: 'show', fields: { pathArg: str(true), ...RELOAD, text: optFlag, ...RENDER } },
  { op: 'profileCreate', level: 'project', route: 'profiles/create', fields: { handle: str(true), name: str(), kind: str(), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'profileList', level: 'project', route: 'profiles/list', fields: { handle: str(), ...RELOAD, ...RENDER } },
  { op: 'profileRemove', level: 'project', route: 'profiles/remove', fields: { handle: str(true), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'profileCreateView', level: 'project', route: 'views/create', fields: { name: str(true), profileHandle: str(true), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'profileListView', level: 'project', route: 'views/list', fields: { name: str(), ...RELOAD, ...RENDER } },
  { op: 'profileRemoveView', level: 'project', route: 'views/remove', fields: { name: str(true), ...FLUSH_RELOAD, ...RENDER } },
  { op: 'checkLinks', level: 'project', route: 'checkLinks', fields: { repair: flag(), full: optFlag, ...FLUSH_RELOAD, json: optFlag, verbose: optFlag, ...RENDER } },
  { op: 'perf', level: 'project', route: 'perf', fields: {} },
  { op: 'search', level: 'graph', route: 'search', fields: { query: str(true), limit: num, mode: { type: { enum: ['off', 'text', 'vector', 'hybrid'] } } } },
];

/** The project-level twin of every route on a graph's content: the same operation and fields at the project's prefix, with the optional field `graph` that scopes a path that has no graph of its own. `paths` of the file operations is not required there: no path is a sweep of `track` and `ingest`. */
export const PROJECT_TWINS: readonly RouteSpec[] = ROUTES.filter((r) => r.level === 'graph').map((r) => ({
  ...r,
  level: 'project' as const,
  fields: { ...Object.fromEntries(Object.entries(r.fields).map(([key, field]) => [key, key === 'paths' && r.files === true ? { ...field, required: false } : field])), graph: str() },
}));

const graphRoutes = new Map(ROUTES.filter((r) => r.level === 'graph').map((r) => [r.route, r]));
const projectRoutes = new Map([...ROUTES.filter((r) => r.level === 'project'), ...PROJECT_TWINS].map((r) => [r.route, r]));

// -- The scopes ---------------------------------------------------------------------------------------------------------------------------------------

/** What the browser scope holds of one operation: the body fields the browser may send, the fields it cannot change (it may send one only with the value named, and is given it when it sends none), and the values
 *  of fields it leaves out. Names are the body's. */
export interface ScopeEntry {
  readonly allowed: readonly string[];
  readonly fixed?: Readonly<Record<string, unknown>>;
  readonly defaults?: Readonly<Record<string, unknown>>;
}

/** The browser scope: the eight operations the webapp calls, from the old `/api/*` routes, each with the fields those routes took and the ones they hardcoded. The deep reads (`tree`, `unfold`, `show`, `backlinks`, the view list),
 *  the state of a view (`fold`, `unfold`, `zoom`) and the update of the text of one node (`textOnly` stays true). Every other operation is the backend scope's. */
export const BROWSER_SCOPE: Readonly<Partial<Record<Op, ScopeEntry>>> = {
  tree: { allowed: ['pathArg', 'view', 'maxDepth'], fixed: { noHolders: false, showTombstoned: false }, defaults: { view: 'default' } },
  unfold: { allowed: ['ref', 'view'], fixed: { showTombstoned: false }, defaults: { view: 'default' } },
  fold: { allowed: ['ref', 'view'], defaults: { view: 'default' } },
  zoom: { allowed: ['ref', 'view'], defaults: { view: 'default' } },
  show: { allowed: ['pathArg'] },
  backlinks: { allowed: ['pathArg'], fixed: { includeText: true } },
  update: { allowed: ['path', 'markdown'], fixed: { textOnly: true } },
  profileListView: { allowed: ['name'] },
};

// -- The handler --------------------------------------------------------------------------------------------------------------------------------------

/** What an operation answers when it ran: its result, and the standing conflict and link warning that ride on every answer. */
export interface ExecuteResult {
  result: unknown;
  conflict?: { content?: string; state?: string };
  linkWarning?: string;
}

/** The documents the API serves with no credential. */
export type DocName = 'openapi.yaml' | 'README.md';
/** The two document routes, outside the project's prefix: `GET /v1/openapi.yaml` and `GET /v1/docs`, each with the file it serves and its content type. */
export const DOC_ROUTES: Readonly<Record<string, { readonly file: DocName; readonly contentType: string }>> = {
  '/v1/openapi.yaml': { file: 'openapi.yaml', contentType: 'application/yaml; charset=utf-8' },
  '/v1/docs': { file: 'README.md', contentType: 'text/markdown; charset=utf-8' },
};

/** What the handler needs of the service. */
export interface ApiDeps {
  readonly projectId: string;
  /** The default graph of the project, and every content mirror's graph id (the default one included): the graphs a route may name. */
  readonly defaultGraph: string;
  readonly graphIds: readonly string[];
  /** The refusal of a file operation (`track`, `trackReverse`, `ingest`, `project`) on a graph that has no files folder (a content mirror whose entry says `"artifacts": ""`), or null when the graph has one. `what` says what was asked. */
  filesRefusal(graph: string, what: string): string | null;
  /** The handshake of a client: `ready`, or `refused` with the kind and the reason (`clientRefusalOf`). Answers at once and resets the idle timer. */
  handshake(client: ClientIdentity): HandshakeResult;
  /** The per-run token of the browser. */
  readonly token: string;
  /** The secret of the backend scope; undefined when none is configured, and then no Bearer credential is accepted. */
  readonly secret: string | undefined;
  readonly port: number;
  readonly bind: string;
  /** The largest body read, in bytes, and the longest wait in the queue, in milliseconds. */
  readonly bodyLimitBytes: number;
  readonly queueWaitMs: number;
  /** The longest silence of a body that has begun, in milliseconds (`readBody` refuses it with 408). */
  readonly bodyWaitMs: number;
  /** False until the service is ready: the answer is then 503 `starting`. */
  ready(): boolean;
  /** Puts `fn` in the queue of the project; it runs after what is ahead of it, and one at a time. */
  enqueue<T>(fn: () => Promise<T>): Promise<T>;
  /** Runs the operation in the queue's slot: on a per-graph route (`graph` is the route's graph) with the paths scoped to `graph` and an argument that resolves to another graph rejected, on a project-level route (`graph` undefined) with the scope of the field `graph` of the request, if it has one; the idle timer reset, and the standing conflict and link warning gathered. */
  execute(req: ServiceRequest, graph: string | undefined, callerDirectory?: string): Promise<ExecuteResult>;
  /** Runs the `settings` operation in the queue's slot, with the idle timer reset: the body is `{}` or `{set, unset}`, and a refusal is thrown as an `ApiError`. */
  settings(body: Record<string, unknown>): Promise<unknown>;
  /** The text of a document the package ships beside the bundle (`openapi.yaml`, `README.md`), or null when the file is not there. */
  readDoc(name: DocName): string | null;
  /** Runs a call of the catalog in the queue's slot, with the idle timer reset: the list of the graphs, the creation of one and the drop of one. A refusal is thrown as an `ApiError`. */
  catalog(request: CatalogRequest): Promise<unknown>;
}

export interface ApiRequest {
  readonly method: string;
  readonly pathname: string;
  readonly headers: { host?: string; origin?: string; authorization?: string; 'x-aperas-token'?: string; 'x-aperas-caller-directory'?: string };
  readonly transport: ApiTransport;
  /** Reads the body as text, refusing (an `ApiError` 413) a body over `limit` bytes and (408) one that sends nothing for `waitMs`. */
  readBody(limit: number, waitMs: number): Promise<string>;
}

export interface ApiAnswer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  /** The connection is to be closed after the answer (a body that was refused unread). */
  close?: boolean;
  /** A text answer: sent as it is, in place of `body` as JSON; its `content-type` is in `headers`. */
  raw?: string;
}

const errorAnswer = (status: number, code: ApiErrorCode, message: string, extra: Partial<ApiAnswer> = {}): ApiAnswer => ({ status, body: { ok: false, error: { code, message } }, ...extra });

/** The answer an error becomes. An `ApiError` is as it says. The operations throw plain errors with a message, and a type of error does not tell a caller's mistake from the engine's: a message that names the flush
 *  conflict is 409 `conflict`, one that says a node or a path was not found is 404 `not_found`, a mistake of the code itself (`TypeError` and the like) is 500 `internal`, and every other refusal of an operation is 422 `refused`. */
export function answerOfError(err: unknown): ApiAnswer {
  if (err instanceof ApiError) {
    return errorAnswer(err.status, err.code, err.message, err.retryAfter === undefined ? {} : { headers: { 'retry-after': String(err.retryAfter) } });
  }
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError) return errorAnswer(500, 'internal', message);
  if (message.includes(CONFLICT_RESOLUTION_HINT)) return errorAnswer(409, 'conflict', message);
  if (/isn't a tracked artifact\/folder path|not found|no such/i.test(message)) return errorAnswer(404, 'not_found', message);
  return errorAnswer(422, 'refused', message);
}

/** The scope of the call, or the answer that refuses it. The unix socket holds the backend scope. A valid `Authorization: Bearer <secret>` is the backend scope and skips the `Host` and `Origin` checks (a Bearer caller is no browser, and a wildcard bind serves it from afar); every other TCP call passes `Host` and `Origin` first, then `X-Aperas-Token`, the browser's. */
function authenticate(req: ApiRequest, deps: ApiDeps): ApiScope | ApiAnswer {
  if (req.transport === 'socket') return 'backend';
  const authorization = req.headers.authorization;
  if (authorization !== undefined) {
    const match = /^Bearer (.+)$/.exec(authorization);
    if (match !== null && deps.secret !== undefined && safeEqual(match[1]!, deps.secret)) return 'backend';
  }
  if (!hostAllowed(req.headers.host, deps.port, deps.bind)) return errorAnswer(400, 'bad_request', "Host must be this listener's own address.");
  if (req.headers.origin !== undefined && !allowedOrigins(deps.port).includes(req.headers.origin)) return errorAnswer(403, 'forbidden', 'Origin not allowed.');
  if (authorization !== undefined) return errorAnswer(401, 'unauthorized', 'Missing or invalid credential.');
  const token = req.headers['x-aperas-token'];
  if (token !== undefined && token !== '' && safeEqual(token, deps.token)) return 'browser';
  return errorAnswer(401, 'unauthorized', 'Missing or invalid credential.');
}

/** The route of the `settings` operation, `POST /v1/projects/<projectId>/settings`: answered by the handler itself, not an operation of the service (`settingsApi.ts`), so it is no entry of `ROUTES`, and it is the backend scope's. */
const SETTINGS_ROUTE = 'settings';

/** The route of the batch, `POST /v1/projects/<projectId>/graphs/<graphId>/batch`: answered by the handler itself, and no entry of `ROUTES`. It is the backend scope's: no entry of `BROWSER_SCOPE` names it, so the browser's credential cannot reach an operation through it. */
const BATCH_ROUTE = 'batch';

/** The route of the handshake, `POST /v1/projects/<projectId>/handshake`: answered by the handler itself, no entry of `ROUTES`, the backend scope's alone. */
const HANDSHAKE_ROUTE = 'handshake';

/** The path `graphs` under the project is the catalog's: `GET` lists the graphs and `POST` creates one (`/graphs`), `DELETE` drops one (`/graphs/<graphId>`). Answered by the handler itself, no entry of `ROUTES`, the backend scope's alone. */
const CATALOG_ROUTE = 'graphs';

/** Where a path of the API points: the route spec, and the graph for a call on content; or `settings`, the route the handler answers itself. A path under `/v1` that names no route of the table is 404, a route of another project 404 `project_mismatch`. */
function routeOf(pathname: string, deps: ApiDeps): { spec: RouteSpec; graph: string | undefined } | { batch: string } | { catalog: 'collection' } | { catalog: 'item'; graphId: string } | 'settings' | 'handshake' | ApiAnswer {
  let segments: string[];
  try { segments = pathname.split('/').filter((s, i) => i > 0 || s !== '').map(decodeURIComponent); } catch { return errorAnswer(400, 'bad_request', 'The path is not valid.'); }
  if (segments[0] !== 'v1' || segments[1] !== 'projects' || segments.length < 3) return errorAnswer(404, 'not_found', `No such route: ${pathname}`);
  if (segments[2] !== deps.projectId) return errorAnswer(404, 'project_mismatch', `This service serves project ${deps.projectId}, not ${segments[2]}.`);
  const rest = segments.slice(3);
  if (rest[0] === 'graphs' && rest.length === 3) {
    const spec = graphRoutes.get(rest[2]!);
    if (spec === undefined && rest[2] !== BATCH_ROUTE) return errorAnswer(404, 'not_found', `No such route: ${pathname}`);
    if (!deps.graphIds.includes(rest[1]!)) return errorAnswer(404, 'not_found', `No graph ${JSON.stringify(rest[1])} in project ${deps.projectId}; it has ${deps.graphIds.map((g) => JSON.stringify(g)).join(', ')}.`);
    return spec === undefined ? { batch: rest[1]! } : { spec, graph: rest[1]! };
  }
  if (rest.length === 1 && rest[0] === CATALOG_ROUTE) return { catalog: 'collection' };
  if (rest.length === 2 && rest[0] === CATALOG_ROUTE) return { catalog: 'item', graphId: rest[1]! };
  if (rest.length === 1 && rest[0] === SETTINGS_ROUTE) return 'settings';
  if (rest.length === 1 && rest[0] === HANDSHAKE_ROUTE) return 'handshake';
  const spec = projectRoutes.get(rest.join('/'));
  if (spec === undefined) return errorAnswer(404, 'not_found', `No such route: ${pathname}`);
  return { spec, graph: undefined };
}

function typeOk(value: unknown, type: FieldType): boolean {
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'strings') return Array.isArray(value) && value.every((v) => typeof v === 'string');
  return typeof value === 'string' && type.enum.includes(value);
}

const describeType = (type: FieldType): string => (typeof type === 'string' ? (type === 'strings' ? 'a list of strings' : `a ${type}`) : `one of ${type.enum.map((v) => JSON.stringify(v)).join(', ')}`);

/** The body as an object, `{}` when it is empty. */
function parseBody(text: string): Record<string, unknown> {
  if (text.trim() === '') return {};
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new ApiError(400, 'bad_request', 'The body is not valid JSON.'); }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new ApiError(400, 'bad_request', 'The body must be a JSON object.');
  return parsed as Record<string, unknown>;
}

/** Applies the browser scope to a body: a field outside the entry, or a fixed field with another value, is 403; the defaults and the fixed values are filled in. */
function applyBrowserScope(op: Op, entry: ScopeEntry, body: Record<string, unknown>): Record<string, unknown> {
  const fixed = entry.fixed ?? {};
  for (const [key, value] of Object.entries(body)) {
    if (key in fixed) {
      if (JSON.stringify(value) !== JSON.stringify(fixed[key])) throw new ApiError(403, 'forbidden', `The browser's credential cannot set "${key}" of ${op}: it is ${JSON.stringify(fixed[key])}.`);
    } else if (!entry.allowed.includes(key)) {
      throw new ApiError(403, 'forbidden', `The browser's credential cannot send the field "${key}" of ${op}.`);
    }
  }
  return { ...(entry.defaults ?? {}), ...body, ...fixed };
}

/** The `ServiceRequest` of a body: every field checked against the route's fields (an unknown one, a missing required one and one of a wrong type are 400), mapped to its request name, the defaults filled (`flush` and `reload` false where the operation has them). */
export function requestOf(spec: RouteSpec, body: Record<string, unknown>): ServiceRequest {
  for (const key of Object.keys(body)) if (!(key in spec.fields)) throw new ApiError(400, 'bad_request', `${spec.op} has no field "${key}"; its fields are ${Object.keys(spec.fields).map((k) => `"${k}"`).join(', ') || 'none'}.`);
  const request: Record<string, unknown> = { op: spec.op };
  for (const [key, field] of Object.entries(spec.fields)) {
    const value = body[key];
    if (value === undefined || value === null) {
      if (field.required) throw new ApiError(400, 'bad_request', `${spec.op} needs the field "${key}", ${describeType(field.type)}.`);
      if (field.default !== undefined) request[field.to ?? key] = field.default;
      continue;
    }
    if (!typeOk(value, field.type)) throw new ApiError(400, 'bad_request', `The field "${key}" of ${spec.op} must be ${describeType(field.type)}.`);
    request[field.to ?? key] = value;
  }
  return request as unknown as ServiceRequest;
}

/** The names of the fields of a body that ask for ready-made lines (`render`, and the options of the verb that go with it), none of them a field of the request of the operation; no field of them for an operation that has no ready-made lines. */
function renderKeysOf(op: Op): readonly string[] {
  return isRenderOp(op) ? ['render', ...(RENDER_OPTION_FIELDS[op] ?? [])] : [];
}

/** Takes the fields that ask for ready-made lines out of the request `requestOf` built, so that the operation sees none of them: whether the call asked for lines (`render`), and the choices of the verb that are no field of the operation. */
function takeRender(request: ServiceRequest): { render: boolean; options: RenderOptions } {
  const fields = request as unknown as Record<string, unknown>;
  const options: RenderOptions = {};
  if (fields.format === 'text' || fields.format === 'render-tree') options.format = fields.format;
  for (const key of ['text', 'json', 'verbose', 'confirmed'] as const) if (fields[key] !== undefined) options[key] = fields[key] === true;
  const render = fields.render === true;
  if (!render) {
    const stray = (RENDER_OPTION_FIELDS as Record<string, readonly string[] | undefined>)[request.op]?.find((key) => fields[key] !== undefined);
    if (stray !== undefined) throw new ApiError(400, 'bad_request', `The field "${stray}" of ${request.op} chooses what the lines say and goes with "render": true.`);
  }
  for (const key of renderKeysOf(request.op)) delete fields[key];
  return { render, options };
}

/** Runs `fn` in the queue of the project and gives up waiting for its turn after `deps.queueWaitMs`: the answer is then 503 `busy`, and `fn` never runs. Once `fn` has started it is waited for without a limit. */
async function inQueue<T>(deps: ApiDeps, fn: () => Promise<T>): Promise<T> {
  let state: 'waiting' | 'started' | 'abandoned' = 'waiting';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (state !== 'waiting') return;
      state = 'abandoned';
      reject(new ApiError(503, 'busy', `The service did not take the request in ${deps.queueWaitMs / 1000} s: it is busy; try again.`, 1));
    }, deps.queueWaitMs);
  });
  timedOut.catch(() => {}); // a rejection after the job won the race is not unhandled
  const job = deps.enqueue(async () => {
    if (state === 'abandoned') return undefined as T;
    state = 'started';
    clearTimeout(timer);
    return fn();
  });
  job.catch(() => {});
  try { return await Promise.race([job, timedOut]); } finally { clearTimeout(timer); }
}

/** The `settings` call: the backend scope's alone (403 for the browser's), then the body, read as for an operation, and the queue's slot. */
async function handleSettings(req: ApiRequest, scope: ApiScope, deps: ApiDeps): Promise<ApiAnswer> {
  if (scope === 'browser') return errorAnswer(403, 'forbidden', "The browser's credential does not hold the operation settings.");
  if (!deps.ready()) return errorAnswer(503, 'starting', 'The service is starting; try again.', { headers: { 'retry-after': '1' } });
  let text: string;
  try { text = await req.readBody(deps.bodyLimitBytes, deps.bodyWaitMs); } catch (err) {
    if (err instanceof ApiError && (err.status === 413 || err.status === 408)) return { ...answerOfError(err), close: true };
    throw err;
  }
  const body = parseBody(text);
  const result = await inQueue(deps, () => deps.settings(body));
  return { status: 200, body: { ok: true, result } };
}

// -- The catalog --------------------------------------------------------------------------------------------------------------------------------------

/** The catalog calls: the backend scope's alone (403 for the browser's), each with its own method (`GET` lists, `POST` creates, `DELETE` drops; another is 405 with the methods of the path in `Allow`), and each run in the queue's slot. */
async function handleCatalog(req: ApiRequest, scope: ApiScope, deps: ApiDeps, route: { catalog: 'collection' } | { catalog: 'item'; graphId: string }): Promise<ApiAnswer> {
  const allowed = route.catalog === 'collection' ? ['GET', 'POST'] : ['DELETE'];
  if (!allowed.includes(req.method)) return errorAnswer(405, 'method_not_allowed', `${req.method} is not allowed here; this path answers ${allowed.join(' and ')}.`, { headers: { allow: allowed.join(', ') } });
  if (scope === 'browser') return errorAnswer(403, 'forbidden', "The browser's credential does not hold the operations of the catalog of graphs.");
  if (!deps.ready()) return errorAnswer(503, 'starting', 'The service is starting; try again.', { headers: { 'retry-after': '1' } });
  let request: CatalogRequest;
  if (route.catalog === 'item') request = { method: 'drop', graphId: route.graphId };
  else if (req.method === 'GET') request = { method: 'list' };
  else {
    let text: string;
    try { text = await req.readBody(deps.bodyLimitBytes, deps.bodyWaitMs); } catch (err) {
      if (err instanceof ApiError && (err.status === 413 || err.status === 408)) return { ...answerOfError(err), close: true };
      throw err;
    }
    const body = parseBody(text);
    for (const key of Object.keys(body)) if (key !== 'graphId') throw new ApiError(400, 'bad_request', `Creating a graph has no field "${key}"; its only field is "graphId".`);
    if (typeof body.graphId !== 'string') throw new ApiError(400, 'bad_request', 'Creating a graph needs the field "graphId", a string.');
    request = { method: 'create', graphId: body.graphId };
  }
  const result = await inQueue(deps, () => deps.catalog(request));
  return { status: 200, body: { ok: true, result } };
}

// -- The batch ----------------------------------------------------------------------------------------------------------------------------------------

/** One operation of a batch, checked: the route spec and the request it makes. */
interface BatchStep { readonly spec: RouteSpec; readonly request: ServiceRequest }

/** The steps of a batch body, every entry checked before one runs, so that a malformed batch changes nothing. An entry is the fields of an operation of the graph's routes and `op`, the route name; the 400 or 422 names the index. */
function batchSteps(body: Record<string, unknown>, graph: string, deps: ApiDeps): BatchStep[] {
  for (const key of Object.keys(body)) if (key !== 'ops') throw new BatchFailure(new ApiError(400, 'bad_request', `batch has no field "${key}"; its only field is "ops".`));
  const ops = body.ops;
  if (!Array.isArray(ops) || ops.length === 0) throw new BatchFailure(new ApiError(400, 'bad_request', 'batch needs the field "ops", a list of at least one operation.'));
  return ops.map((entry, index) => {
    try {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new ApiError(400, 'bad_request', 'An operation of a batch must be an object with the field "op".');
      const { op, ...fields } = entry as Record<string, unknown>;
      if (typeof op !== 'string') throw new ApiError(400, 'bad_request', 'An operation of a batch needs the field "op", the name of its route, a string.');
      const spec = graphRoutes.get(op);
      if (spec === undefined) {
        throw new ApiError(400, 'bad_request', `"${op}" is not an operation a batch can run. A batch runs the operations of the routes of a graph: ${[...graphRoutes.keys()].map((k) => `"${k}"`).join(', ')}.`);
      }
      const noFiles = spec.files === true ? deps.filesRefusal(graph, spec.op) : null;
      if (noFiles !== null) throw new ApiError(422, 'refused', noFiles);
      for (const key of renderKeysOf(spec.op)) if (key in fields) throw new ApiError(400, 'bad_request', `An operation of a batch has no field "${key}": a batch answers the results of its operations, not their lines.`);
      return { spec, request: requestOf(spec, fields) };
    } catch (err) {
      throw new BatchFailure(err, index);
    }
  });
}

/** A failure of a batch before or while it runs: the error, the index of the operation, and the results of those that ran. */
class BatchFailure extends Error {
  readonly error: unknown;
  readonly index: number | undefined;
  readonly completed: unknown[];
  readonly flushed: boolean;
  constructor(error: unknown, index?: number, completed: unknown[] = [], flushed = false) {
    super(error instanceof Error ? error.message : String(error));
    this.error = error;
    this.index = index;
    this.completed = completed;
    this.flushed = flushed;
  }
}

/** The answer of a failed batch: the error as its operation's would be answered, and with it `index` (the operation that failed; absent when the flush at the end failed), `completed` (the results of those that ran) and `flushed`. */
function batchFailureAnswer(failure: BatchFailure): ApiAnswer {
  const answer = answerOfError(failure.error);
  const error = (answer.body as { error: Record<string, unknown> }).error;
  Object.assign(error, { ...(failure.index === undefined ? {} : { index: failure.index }), completed: failure.completed, flushed: failure.flushed });
  return answer;
}

/** The `batch` call: the backend scope's alone (403 for the browser's), the body read as for an operation, every entry checked, then all of them run in one slot of the queue, in order. It stops at the first failure and names its index, flushes once at the end (also after a failure, for what ran, since a batch is not atomic) and sends no per-request flush. */
async function handleBatch(req: ApiRequest, scope: ApiScope, deps: ApiDeps, graph: string): Promise<ApiAnswer> {
  if (scope === 'browser') return errorAnswer(403, 'forbidden', "The browser's credential does not hold the operation batch.");
  if (!deps.ready()) return errorAnswer(503, 'starting', 'The service is starting; try again.', { headers: { 'retry-after': '1' } });
  let text: string;
  try { text = await req.readBody(deps.bodyLimitBytes, deps.bodyWaitMs); } catch (err) {
    if (err instanceof ApiError && (err.status === 413 || err.status === 408)) return { ...answerOfError(err), close: true };
    throw err;
  }
  let steps: BatchStep[];
  try { steps = batchSteps(parseBody(text), graph, deps); } catch (err) {
    if (err instanceof BatchFailure) return batchFailureAnswer(err);
    throw err;
  }
  const outcome = await inQueue(deps, async () => {
    const completed: unknown[] = [];
    let last: ExecuteResult | undefined;
    let failure: { index: number; error: unknown } | undefined;
    for (const [index, step] of steps.entries()) {
      try { last = await deps.execute(step.request, graph); completed.push(last.result); } catch (error) { failure = { index, error }; break; }
    }
    let flushed = false;
    let flushError: unknown;
    if (completed.length > 0) {
      try { last = await deps.execute({ op: 'flush', clobber: false }, graph); flushed = true; } catch (error) { flushError = error; }
    }
    return { completed, last, failure, flushed, flushError };
  });
  if (outcome.failure !== undefined) return batchFailureAnswer(new BatchFailure(outcome.failure.error, outcome.failure.index, outcome.completed, outcome.flushed));
  if (outcome.flushError !== undefined) return batchFailureAnswer(new BatchFailure(outcome.flushError, undefined, outcome.completed, false));
  const done = outcome.last;
  return { status: 200, body: { ok: true, result: { results: outcome.completed }, ...(done?.conflict ? { conflict: done.conflict } : {}), ...(done?.linkWarning ? { linkWarning: done.linkWarning } : {}) } };
}

// -- The handshake -----------------------------------------------------------------------------------------------------------------------------------

/** The client of a handshake body, checked for its shape: a project id, the list of the pairs of its graphs, the protocol, the stored shape and the operations. Whether it is one this service can serve is `deps.handshake`'s answer, and a client of another protocol is a refusal there and no malformed body. */
function handshakeClient(body: Record<string, unknown>): ClientIdentity {
  const fields = ['projectId', 'pairs', 'protocol', 'storedShape', 'ops'];
  for (const key of Object.keys(body)) if (!fields.includes(key)) throw new ApiError(400, 'bad_request', `handshake has no field "${key}"; its fields are ${fields.map((k) => `"${k}"`).join(', ')}.`);
  const { projectId, pairs, protocol, storedShape, ops } = body;
  if (typeof projectId !== 'string') throw new ApiError(400, 'bad_request', 'handshake needs the field "projectId", a string.');
  if (!Array.isArray(pairs) || !pairs.every((p) => typeof p === 'object' && p !== null && typeof (p as { apeiron?: unknown }).apeiron === 'string' && typeof (p as { artifacts?: unknown }).artifacts === 'string')) {
    throw new ApiError(400, 'bad_request', 'handshake needs the field "pairs", a list of objects with the strings "apeiron" and "artifacts".');
  }
  if (typeof protocol !== 'number') throw new ApiError(400, 'bad_request', 'handshake needs the field "protocol", a number.');
  if (typeof storedShape !== 'number') throw new ApiError(400, 'bad_request', 'handshake needs the field "storedShape", a number.');
  if (!Array.isArray(ops) || !ops.every((o) => typeof o === 'string')) throw new ApiError(400, 'bad_request', 'handshake needs the field "ops", a list of strings.');
  return { projectId, pairs: pairs.map((p) => ({ apeiron: (p as { apeiron: string }).apeiron, artifacts: (p as { artifacts: string }).artifacts })), protocol, storedShape, ops: [...ops] as string[] };
}

/** The `handshake` call: the backend scope's alone (403 for the browser's), a POST, then the body checked and the service's answer, `ready` or `refused` with its kind and reason (both 200: a refusal is an answer of the handshake and no failure of the call). */
async function handleHandshake(req: ApiRequest, scope: ApiScope, deps: ApiDeps): Promise<ApiAnswer> {
  if (req.method !== 'POST') return errorAnswer(405, 'method_not_allowed', `${req.method} is not allowed here; the handshake is a POST.`, { headers: { allow: 'POST' } });
  if (scope === 'browser') return errorAnswer(403, 'forbidden', "The browser's credential does not hold the operation handshake.");
  if (!deps.ready()) return errorAnswer(503, 'starting', 'The service is starting; try again.', { headers: { 'retry-after': '1' } });
  let text: string;
  try { text = await req.readBody(deps.bodyLimitBytes, deps.bodyWaitMs); } catch (err) {
    if (err instanceof ApiError && (err.status === 413 || err.status === 408)) return { ...answerOfError(err), close: true };
    throw err;
  }
  return { status: 200, body: { ok: true, result: deps.handshake(handshakeClient(parseBody(text))) } };
}

/** The directory the command line was called from, which the client sends in the header `X-Aperas-Caller-Directory` over the unix socket (an absolute path); undefined for any other caller. It only words a refusal of a path (`projectionPath.ts`). */
function callerOf(req: ApiRequest): string | undefined {
  const value = req.transport === 'socket' ? req.headers['x-aperas-caller-directory'] : undefined;
  return value !== undefined && value.startsWith('/') ? value : undefined;
}

/** A document route: no credential and no queue, but the `Host` check of a TCP call stays (a bad `Host` is 400), and any method but `GET` is 405. A file that is not there is 404 and says which. */
function handleDoc(req: ApiRequest, deps: ApiDeps, doc: { file: DocName; contentType: string }): ApiAnswer {
  if (req.transport === 'tcp' && !hostAllowed(req.headers.host, deps.port, deps.bind)) return errorAnswer(400, 'bad_request', "Host must be this listener's own address.");
  if (req.method !== 'GET') return errorAnswer(405, 'method_not_allowed', `${req.method} is not allowed here; this path answers GET.`, { headers: { allow: 'GET' } });
  const text = deps.readDoc(doc.file);
  if (text === null) return errorAnswer(404, 'not_found', `The file ${doc.file} is not in this installation of the service.`);
  return { status: 200, body: null, raw: text, headers: { 'content-type': doc.contentType } };
}

/** One call of the API: the credential, the route, the scope, the body, the request, and the answer. Never throws. */
export async function handleApi(req: ApiRequest, deps: ApiDeps): Promise<ApiAnswer> {
  try {
    const doc = Object.hasOwn(DOC_ROUTES, req.pathname) ? DOC_ROUTES[req.pathname] : undefined;
    if (doc !== undefined) return handleDoc(req, deps, doc);
    const scope = authenticate(req, deps);
    if (typeof scope !== 'string') return scope;
    const route = routeOf(req.pathname, deps);
    if (typeof route === 'object' && 'status' in route) return route;
    if (typeof route === 'object' && 'catalog' in route) return await handleCatalog(req, scope, deps, route);
    if (route === 'handshake') return await handleHandshake(req, scope, deps);
    // `GET …/ping` has no parameters and answers the identity as `POST …/ping` with `{}` does, which stays for callers of older code.
    const isPing = typeof route === 'object' && 'spec' in route && route.spec.op === 'ping';
    if (req.method !== 'POST' && !(isPing && req.method === 'GET')) {
      return errorAnswer(405, 'method_not_allowed', isPing ? `${req.method} is not allowed here; ping answers GET and POST.` : `${req.method} is not allowed here; every operation is a POST.`, { headers: { allow: isPing ? 'GET, POST' : 'POST' } });
    }
    if (route === 'settings') return await handleSettings(req, scope, deps);
    if ('batch' in route) return await handleBatch(req, scope, deps, route.batch);
    const { spec, graph } = route;
    const entry = scope === 'browser' ? BROWSER_SCOPE[spec.op] : undefined;
    if (scope === 'browser' && entry === undefined) return errorAnswer(403, 'forbidden', `The browser's credential does not hold the operation ${spec.op}.`);
    if (!deps.ready()) return errorAnswer(503, 'starting', 'The service is starting; try again.', { headers: { 'retry-after': '1' } });
    const noFiles = spec.files === true && graph !== undefined ? deps.filesRefusal(graph, spec.op) : null; // a project-level twin names its graph in the body, and the service refuses there
    if (noFiles !== null) return errorAnswer(422, 'refused', noFiles);
    let body: Record<string, unknown> = {};
    if (req.method === 'POST') {
      let text: string;
      try { text = await req.readBody(deps.bodyLimitBytes, deps.bodyWaitMs); } catch (err) {
        if (err instanceof ApiError && (err.status === 413 || err.status === 408)) return { ...answerOfError(err), close: true };
        throw err;
      }
      body = parseBody(text);
    }
    if (entry !== undefined) body = applyBrowserScope(spec.op, entry, body);
    const request = requestOf(spec, body);
    const { render, options } = takeRender(request);
    const done = await inQueue(deps, () => deps.execute(request, graph, callerOf(req)));
    // Ready-made lines: the lines of the verb and the standing conditions and notes in `errLines`, in place of `result`, `conflict` and `linkWarning`; a refusal in the lines is an error answer, as the operation's own is.
    if (render && isRenderOp(request.op)) return { status: 200, body: { ok: true, ...renderAnswer(request as Parameters<typeof renderAnswer>[0], done, options) } };
    return { status: 200, body: { ok: true, result: done.result, ...(done.conflict ? { conflict: done.conflict } : {}), ...(done.linkWarning ? { linkWarning: done.linkWarning } : {}) } };
  } catch (err) {
    return answerOfError(err);
  }
}

// -- The adapter to node:http -------------------------------------------------------------------------------------------------------------------------

/** Reads the body of a request as text, up to `limit` bytes: a `Content-Length` over the limit is refused before a byte is read, and so is a body that grows past it, and a body that sends nothing for `waitMs` is refused 408. */
export function readLimitedBody(req: IncomingMessage, limit: number, waitMs: number): Promise<string> {
  const tooLarge = (): ApiError => new ApiError(413, 'too_large', `The body is over the limit of ${limit} bytes.`);
  return new Promise((resolvePromise, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) { reject(tooLarge()); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    let timer: ReturnType<typeof setTimeout>;
    const arm = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => { chunks.length = 0; req.removeAllListeners('data'); reject(new ApiError(408, 'bad_request', `The body sent nothing for ${waitMs} ms.`)); }, waitMs);
    };
    arm();
    req.on('data', (chunk: Buffer) => {
      arm();
      size += chunk.length;
      if (size > limit) { clearTimeout(timer); chunks.length = 0; reject(tooLarge()); req.removeAllListeners('data'); return; }
      chunks.push(chunk);
    });
    req.on('end', () => { clearTimeout(timer); resolvePromise(Buffer.concat(chunks).toString('utf-8')); });
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

/** Serves one call of the API on a request and a response of `node:http`. */
export async function serveApi(req: IncomingMessage, res: ServerResponse, deps: ApiDeps, transport: ApiTransport): Promise<void> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  const header = (name: string): string | undefined => { const v = req.headers[name]; return Array.isArray(v) ? v[0] : v; };
  const answer = await handleApi({
    method: req.method ?? 'GET',
    pathname,
    transport,
    headers: { host: header('host'), origin: header('origin'), authorization: header('authorization'), 'x-aperas-token': header('x-aperas-token'), 'x-aperas-caller-directory': header('x-aperas-caller-directory') },
    readBody: (limit, waitMs) => readLimitedBody(req, limit, waitMs),
  }, deps);
  res.statusCode = answer.status;
  res.setHeader('content-type', 'application/json');
  for (const [name, value] of Object.entries(answer.headers ?? {})) res.setHeader(name, value);
  if (answer.close === true) {
    res.setHeader('connection', 'close');
    res.once('finish', () => req.destroy());
  }
  res.end(answer.raw ?? JSON.stringify(answer.body));
}
