// The handler of the HTTP API v1 (`service/httpApi.ts`), pure: a fake service stands behind it (`ApiDeps`), so that every rule of part 1 is checked in milliseconds, without a socket. The credential and its scope (the browser's token
// refused on a backend operation and on a forbidden or fixed field, the Bearer secret accepted, no credential refused, a wrong `Host` or `Origin` refused, the socket's backend scope), the route table against `SERVICE_OPS`, the
// request built from a body, the envelope with the standing conflict and link warning, the codes of the errors, the limit of the body, the queue's wait and the answer `busy`, and the answer `starting`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, BROWSER_SCOPE, PROJECT_TWINS, ROUTES, answerOfError, handleApi, requestOf, type ApiAnswer, type ApiDeps, type ApiRequest, type ApiTransport, type ExecuteResult } from '../../service/httpApi';
import { CONFLICT_RESOLUTION_HINT, PROTOCOL, SERVICE_OPS, STORED_SHAPE, type HandshakeResult, type ServiceRequest } from '../../service/serviceProtocol';
import type { CatalogRequest } from '../../service/catalogApi';

const PROJECT = 'scratch.test';
const PORT = 4321;
const TOKEN = 'browser-token';
const SECRET = 'backend-secret';
const prefix = `/v1/projects/${PROJECT}`;
const onGraph = (graph: string, op: string): string => `${prefix}/graphs/${graph}/${op}`;

interface Run { req: ServiceRequest; graph: string | undefined }

/** A fake service: the queue runs `fn` at once (or never, or after a gate), and `execute` records what it was given and answers `answer`. */
function makeDeps(over: Partial<ApiDeps> & { answer?: ExecuteResult | (() => ExecuteResult | Promise<ExecuteResult>) } = {}): { deps: ApiDeps; runs: Run[] } {
  const runs: Run[] = [];
  const { answer, ...rest } = over;
  const deps: ApiDeps = {
    projectId: PROJECT,
    defaultGraph: 'main.kg',
    graphIds: ['main.kg', 'notes.kg', 'bare.kg'],
    filesRefusal: (graph, what) => (graph === 'bare.kg' ? `${what}: the graph "bare.kg" has no files folder. Nothing was changed.` : null),
    handshake: () => ({ status: 'ready' }),
    token: TOKEN,
    secret: SECRET,
    port: PORT,
    bind: '127.0.0.1',
    bodyLimitBytes: 1024,
    bodyWaitMs: 1000,
    queueWaitMs: 1000,
    ready: () => true,
    enqueue: (fn) => fn(),
    async settings(body) { return { echoed: body }; },
    async catalog(request) { return { catalog: request }; },
    readDoc: (name) => (name === 'openapi.yaml' ? 'openapi: 3.0.3\n' : name === 'README.md' ? '# Aperas\n' : null),
    async execute(req, graph) {
      runs.push({ req, graph });
      return typeof answer === 'function' ? answer() : answer ?? { result: { ran: req.op } };
    },
    ...rest,
  };
  return { deps, runs };
}

interface Call { method?: string; path: string; body?: unknown; rawBody?: string; headers?: ApiRequest['headers']; transport?: ApiTransport }
const tcp = (headers: ApiRequest['headers'] = {}): ApiRequest['headers'] => ({ host: `127.0.0.1:${PORT}`, ...headers });
const bearer = (): ApiRequest['headers'] => tcp({ authorization: `Bearer ${SECRET}` });
const browser = (): ApiRequest['headers'] => tcp({ 'x-aperas-token': TOKEN, origin: `http://127.0.0.1:${PORT}` });

function call(deps: ApiDeps, c: Call): Promise<ApiAnswer> {
  const text = c.rawBody ?? (c.body === undefined ? '' : JSON.stringify(c.body));
  return handleApi({
    method: c.method ?? 'POST',
    pathname: c.path,
    headers: c.headers ?? bearer(),
    transport: c.transport ?? 'tcp',
    readBody: async (limit) => { if (Buffer.byteLength(text) > limit) throw new ApiError(413, 'too_large', `The body is over the limit of ${limit} bytes.`); return text; },
  }, deps);
}

const errorOf = (a: ApiAnswer): { code: string; message: string } => (a.body as { ok: false; error: { code: string; message: string } }).error;

describe('the HTTP API handler: the routes', () => {
  test('every operation of SERVICE_OPS has one route and no route is for another operation', () => {
    assert.deepEqual([...ROUTES.map((r) => r.op)].sort(), [...SERVICE_OPS].sort());
    const keys = ROUTES.map((r) => `${r.level}:${r.route}`);
    assert.equal(new Set(keys).size, keys.length, 'no two operations share a route');
  });

  test('a graph operation is under /graphs/<graphId>/ and a project-level one under the project; the other level is not found', async () => {
    const { deps, runs } = makeDeps();
    assert.equal((await call(deps, { path: onGraph('notes.kg', 'show'), body: { pathArg: 'design/x.md' } })).status, 200);
    assert.equal((await call(deps, { path: `${prefix}/ping`, body: {} })).status, 200);
    assert.equal((await call(deps, { path: `${prefix}/views/list`, body: {} })).status, 200);
    assert.deepEqual(runs.map((r) => [r.req.op, r.graph]), [['show', 'notes.kg'], ['ping', undefined], ['profileListView', undefined]], 'a project-level route has no graph of its own: the scope is the field `graph` of the request');
    const wrongLevel = [onGraph('notes.kg', 'ping'), onGraph('notes.kg', 'views/list'), `${prefix}/nothing`, '/v1', `/v1/projects`];
    for (const path of wrongLevel) {
      const a = await call(deps, { path, body: {} });
      assert.equal(a.status, 404, path);
      assert.equal(errorOf(a).code, 'not_found', path);
    }
    assert.equal(runs.length, 3, 'nothing else ran');
  });

  test('another project id is 404 project_mismatch naming both, and a graph the project does not have is 404 not_found naming the graphs it has', async () => {
    const { deps, runs } = makeDeps();
    const other = await call(deps, { path: '/v1/projects/other.test/ping', body: {} });
    assert.equal(other.status, 404);
    assert.equal(errorOf(other).code, 'project_mismatch');
    assert.match(errorOf(other).message, /scratch\.test.*other\.test/);
    const noGraph = await call(deps, { path: onGraph('ghost.kg', 'show'), body: { pathArg: 'x' } });
    assert.equal(noGraph.status, 404);
    assert.equal(errorOf(noGraph).code, 'not_found');
    assert.match(errorOf(noGraph).message, /"main\.kg", "notes\.kg"/);
    assert.deepEqual(runs, []);
  });

  test('every operation is a POST, ping is a GET too: another method is 405 with the methods of the path', async () => {
    const { deps, runs } = makeDeps();
    for (const path of [`${prefix}/show`, `${prefix}/reload`, onGraph('main.kg', 'show')]) {
      const a = await call(deps, { method: 'GET', path });
      assert.equal(a.status, 405, path);
      assert.equal(a.headers?.allow, 'POST', path);
      assert.equal(errorOf(a).code, 'method_not_allowed', path);
    }
    const put = await call(deps, { method: 'PUT', path: `${prefix}/ping` });
    assert.equal(put.status, 405);
    assert.equal(put.headers?.allow, 'GET, POST');
    assert.deepEqual(runs, []);
  });

  test('an operation on a path of the files (track, trackReverse, ingest, project) runs on the graph the route names, and is refused 422 on a graph that has no files folder', async () => {
    const { deps, runs } = makeDeps();
    for (const [op, body] of [['track', { paths: ['a.md'] }], ['trackReverse', {}], ['ingest', { paths: ['a.md'] }], ['project', { path: 'a.md' }]] as const) {
      const refused = await call(deps, { path: onGraph('bare.kg', op), body });
      assert.equal(refused.status, 422, op);
      assert.equal(errorOf(refused).code, 'refused', op);
      assert.match(errorOf(refused).message, /"bare\.kg" has no files folder/);
      assert.match(errorOf(refused).message, /Nothing was changed/);
      assert.equal((await call(deps, { path: onGraph('main.kg', op), body })).status, 200, op);
      assert.equal((await call(deps, { path: onGraph('notes.kg', op), body })).status, 200, op);
    }
    assert.deepEqual(runs.map((r) => r.graph), ['main.kg', 'notes.kg', 'main.kg', 'notes.kg', 'main.kg', 'notes.kg', 'main.kg', 'notes.kg']);
  });

  test('every route on a graph has a project-level twin with an optional graph: it runs with no graph of its own, carries the field `graph` in its request, and the per-graph route takes no such field', async () => {
    assert.deepEqual(PROJECT_TWINS.map((r) => r.op).sort(), ROUTES.filter((r) => r.level === 'graph').map((r) => r.op).sort(), 'one twin for each route on a graph, no other');
    assert.ok(PROJECT_TWINS.every((r) => r.level === 'project' && 'graph' in r.fields && r.fields.graph!.required !== true));
    const { deps, runs } = makeDeps();
    const bodies: Record<string, Record<string, unknown>> = {
      track: { paths: ['a.md'] }, trackReverse: {}, ingest: { paths: ['a.md'] }, unfold: { ref: 'a' }, fold: { ref: 'a' }, zoom: { ref: 'a' }, resolve: { paths: ['a'] }, insert: { path: 'a' }, update: { path: 'a', markdown: 'x' }, remove: { path: 'a' },
      revive: { path: 'a' }, retype: { path: 'a', to: 'h2' }, project: { path: 'a.md' }, tree: {}, path: { idArg: 'a' }, backlinks: { pathArg: 'a' }, show: { pathArg: 'a' }, search: { query: 'q' },
    };
    assert.deepEqual(Object.keys(bodies).sort(), PROJECT_TWINS.map((r) => r.op).sort());
    for (const [op, body] of Object.entries(bodies)) {
      assert.equal((await call(deps, { path: `${prefix}/${op}`, body })).status, 200, `${op} with no graph`);
      assert.equal((await call(deps, { path: `${prefix}/${op}`, body: { ...body, graph: 'notes.kg' } })).status, 200, `${op} with a graph`);
      const refused = await call(deps, { path: onGraph('notes.kg', op), body: { ...body, graph: 'notes.kg' } });
      assert.equal(refused.status, 400, `${op}: the route names the graph`);
      assert.match(errorOf(refused).message, /has no field "graph"/);
    }
    assert.ok(runs.every((r) => r.graph === undefined), 'a project-level route has no graph of its own');
    assert.deepEqual(runs.map((r) => (r.req as { graph?: string }).graph), Object.keys(bodies).flatMap(() => [undefined, 'notes.kg']), 'the request carries the field graph, or none');
    assert.equal(runs.length, Object.keys(bodies).length * 2, 'the refused calls ran nothing');
  });

  test('the twin of a file operation has no required paths (a sweep), and is no refusal at the handler for a graph the service refuses itself; resolve still needs its paths', async () => {
    const { deps, runs } = makeDeps();
    assert.equal((await call(deps, { path: `${prefix}/track`, body: {} })).status, 200);
    assert.equal((await call(deps, { path: `${prefix}/ingest`, body: { graph: 'bare.kg' } })).status, 200, 'the service words the refusal for a graph with no files folder, once, for the socket and this route');
    assert.equal((await call(deps, { path: onGraph('main.kg', 'track'), body: {} })).status, 400, 'on a per-graph route the paths stay required');
    assert.equal((await call(deps, { path: `${prefix}/resolve`, body: {} })).status, 400);
    assert.deepEqual(runs.map((r) => r.req), [{ op: 'track', force: false, flush: false, reload: false }, { op: 'ingest', track: false, force: false, flush: false, reload: false, graph: 'bare.kg' }]);
  });

  test('flush and reload are fields of the operations that have them in their request: both, reload alone, or neither, the others are 400 unknown', async () => {
    const { deps, runs } = makeDeps();
    const bothOps = ['track', 'ingest', 'unfold', 'fold', 'zoom', 'resolve', 'insert', 'update', 'remove', 'revive', 'retype', 'project'];
    const reloadOps = ['trackReverse', 'tree', 'path', 'backlinks', 'show'];
    for (const spec of ROUTES) {
      const has = (name: string): boolean => name in spec.fields;
      if (bothOps.includes(spec.op)) assert.deepEqual([has('flush'), has('reload')], [true, true], spec.op);
      else if (reloadOps.includes(spec.op)) assert.deepEqual([has('flush'), has('reload')], [false, true], spec.op);
    }
    assert.ok(ROUTES.filter((r) => ['ping', 'reload', 'perf', 'search'].includes(r.op)).every((r) => !('flush' in r.fields) && !('reload' in r.fields)));
    await call(deps, { path: onGraph('main.kg', 'insert'), body: { path: 'a', markdown: 'x', flush: true } });
    await call(deps, { path: `${prefix}/show`, body: { pathArg: 'a', reload: true } });
    await call(deps, { path: `${prefix}/profiles/list`, body: { reload: true } });
    await call(deps, { path: `${prefix}/checkLinks`, body: { repair: true, flush: true, reload: true } });
    assert.deepEqual(runs.map((r) => r.req), [
      { op: 'insert', path: 'a', markdown: 'x', flush: true, reload: false },
      { op: 'show', pathArg: 'a', reload: true },
      { op: 'profileList', reload: true },
      { op: 'checkLinks', repair: true, flush: true, reload: true },
    ]);
    const refused = await call(deps, { path: `${prefix}/tree`, body: { flush: true } });
    assert.equal(refused.status, 400);
    assert.match(errorOf(refused).message, /tree has no field "flush"/);
    assert.equal((await call(deps, { path: `${prefix}/search`, body: { query: 'q', reload: true } })).status, 400);
  });

  test('GET ping runs the ping with no body, as the POST with {} does; the browser token holds neither, and a body is not read on GET', async () => {
    const { deps, runs } = makeDeps();
    let read = false;
    const get = await handleApi({ method: 'GET', pathname: `${prefix}/ping`, headers: bearer(), transport: 'tcp', readBody: async () => { read = true; return ''; } }, deps);
    assert.equal(get.status, 200);
    assert.equal(read, false);
    assert.equal((await call(deps, { path: `${prefix}/ping`, body: {} })).status, 200);
    assert.deepEqual(runs.map((r) => r.req), [{ op: 'ping' }, { op: 'ping' }]);
    assert.equal((await call(deps, { method: 'GET', path: `${prefix}/ping`, headers: browser() })).status, 403);
    assert.equal((await call(deps, { method: 'GET', path: onGraph('main.kg', 'ping') })).status, 404);
  });

  test('POST handshake hands the client of the body to the service and answers what it says, in the envelope; a malformed client is 400, the browser token 403, another method 405, a service not ready 503', async () => {
    const mine = { projectId: PROJECT, pairs: [{ apeiron: '/p/A', artifacts: '/p/a' }], protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS] };
    const seen: unknown[] = [];
    const answers: HandshakeResult[] = [{ status: 'ready' }, { status: 'refused', kind: 'stale', reason: 'the reason, restart' }, { status: 'refused', kind: 'other', reason: 'another project' }];
    const { deps, runs } = makeDeps({ handshake: (client) => { seen.push(client); return answers.shift()!; } });
    const path = `${prefix}/handshake`;
    for (const expected of [answers[0]!, answers[1]!, answers[2]!]) {
      const a = await call(deps, { path, body: mine });
      assert.equal(a.status, 200);
      assert.deepEqual(a.body, { ok: true, result: expected });
    }
    assert.deepEqual(seen, [mine, mine, mine], 'the service is handed the client as sent');
    for (const bad of [{ ...mine, projectId: 3 }, { ...mine, pairs: [{ apeiron: 'a' }] }, { ...mine, pairs: 'x' }, { ...mine, protocol: '5' }, { ...mine, storedShape: null }, { ...mine, ops: [1] }, { ...mine, more: 1 }, { projectId: PROJECT }]) {
      assert.equal((await call(deps, { path, body: bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await call(deps, { path, body: [] })).status, 400);
    assert.equal((await call(deps, { path, body: mine, headers: browser() })).status, 403);
    assert.equal((await call(deps, { path, body: mine, headers: tcp() })).status, 401);
    assert.equal((await call(deps, { path, body: mine, headers: {}, transport: 'socket' })).status, 200, 'the socket holds the backend scope');
    const get = await call(deps, { method: 'GET', path });
    assert.equal(get.status, 405);
    assert.equal(get.headers?.allow, 'POST');
    assert.equal((await call(makeDeps({ ready: () => false }).deps, { path, body: mine })).status, 503);
    assert.equal((await call(deps, { path: onGraph('main.kg', 'handshake'), body: mine })).status, 404, 'it is a project-level route');
    assert.deepEqual(runs, [], 'it is no operation of the service');
  });

  test('flush takes an optional graph, a string; another type is 400, and the call carries it; reload takes none and a graph is 400', async () => {
    const { deps, runs } = makeDeps();
    assert.equal((await call(deps, { path: `${prefix}/flush`, body: { graph: 'notes.kg' } })).status, 200);
    assert.equal((await call(deps, { path: `${prefix}/reload`, body: { graph: 'bare.kg' } })).status, 400, 'reload has no graph field');
    assert.equal((await call(deps, { path: `${prefix}/flush`, body: { graph: 3 } })).status, 400);
    assert.equal((await call(deps, { path: `${prefix}/reload`, body: {} })).status, 200);
    assert.deepEqual(runs.map((r) => r.req), [
      { op: 'flush', clobber: false, graph: 'notes.kg' },
      { op: 'reload', discard: false },
    ]);
  });
});

describe('the HTTP API handler: the credentials and their scopes', () => {
  test('no credential, a wrong token, a wrong secret and a Bearer when no secret is configured are 401 unauthorized, and nothing runs', async () => {
    const { deps, runs } = makeDeps();
    const none = await call(deps, { path: `${prefix}/ping`, headers: tcp() });
    const wrongToken = await call(deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: tcp({ 'x-aperas-token': 'nope' }) });
    const wrongSecret = await call(deps, { path: `${prefix}/ping`, headers: tcp({ authorization: 'Bearer nope' }) });
    const notBearer = await call(deps, { path: `${prefix}/ping`, headers: tcp({ authorization: `Basic ${SECRET}` }) });
    const tokenAsBearer = await call(deps, { path: `${prefix}/ping`, headers: tcp({ authorization: `Bearer ${TOKEN}` }) });
    const unset = makeDeps({ secret: undefined });
    const noSecretConfigured = await call(unset.deps, { path: `${prefix}/ping`, headers: tcp({ authorization: 'Bearer undefined' }) });
    for (const a of [none, wrongToken, wrongSecret, notBearer, tokenAsBearer, noSecretConfigured]) {
      assert.equal(a.status, 401);
      assert.equal(errorOf(a).code, 'unauthorized');
    }
    assert.deepEqual(runs, []);
    assert.deepEqual(unset.runs, []);
  });

  test('the Bearer secret holds every operation, the flush and the reload among them', async () => {
    const { deps, runs } = makeDeps();
    for (const r of ROUTES) {
      const body: Record<string, unknown> = {};
      for (const [k, f] of Object.entries(r.fields)) if (f.required) body[k] = f.type === 'strings' ? ['x'] : 'x';
      const path = r.level === 'graph' ? onGraph('main.kg', r.route) : `${prefix}/${r.route}`;
      const a = await call(deps, { path, body, headers: bearer() });
      assert.equal(a.status, 200, `${r.op}: ${JSON.stringify(a.body)}`);
    }
    assert.deepEqual(runs.map((x) => x.req.op), ROUTES.map((r) => r.op));
  });

  test('the browser token holds the eight operations of its scope and refuses every other with 403 forbidden, before the body is read', async () => {
    const { deps, runs } = makeDeps();
    assert.deepEqual(Object.keys(BROWSER_SCOPE).sort(), ['backlinks', 'fold', 'profileListView', 'show', 'tree', 'unfold', 'update', 'zoom']);
    const bodies: Record<string, unknown> = { tree: {}, unfold: { ref: 'x' }, fold: { ref: 'x' }, zoom: { ref: 'x' }, show: { pathArg: 'x' }, backlinks: { pathArg: 'x' }, update: { path: 'x', markdown: 'y' }, profileListView: {} };
    for (const r of ROUTES) {
      const inScope = r.op in BROWSER_SCOPE;
      const a = await call(deps, { path: r.level === 'graph' ? onGraph('main.kg', r.route) : `${prefix}/${r.route}`, body: bodies[r.op] ?? {}, headers: browser() });
      assert.equal(a.status, inScope ? 200 : 403, r.op);
      if (!inScope) assert.equal(errorOf(a).code, 'forbidden', r.op);
    }
    assert.deepEqual(runs.map((x) => x.req.op), Object.keys(bodies).sort((a, b) => ROUTES.findIndex((r) => r.op === a) - ROUTES.findIndex((r) => r.op === b)));
  });

  test('the browser cannot send a field outside its entry or change a fixed one: update keeps textOnly true, tree has no format, unfold has no peek', async () => {
    const { deps, runs } = makeDeps();
    const refused: Array<[string, unknown]> = [
      ['update', { path: 'x', markdown: 'y', textOnly: false }],
      ['update', { path: 'x', markdown: 'y', base: 'b' }],
      ['tree', { format: 'text' }],
      ['tree', { showTombstoned: true }],
      ['tree', { noHolders: true }],
      ['tree', { detail: 'long' }],
      ['unfold', { ref: 'x', peek: true }],
      ['unfold', { ref: 'x', showTombstoned: true }],
      ['backlinks', { pathArg: 'x', includeText: false }],
      ['show', { pathArg: 'x', flush: true }],
      ['fold', { ref: 'x', reload: true }],
    ];
    for (const [op, body] of refused) {
      const a = await call(deps, { path: onGraph('main.kg', op), body, headers: browser() });
      assert.equal(a.status, 403, `${op} ${JSON.stringify(body)}`);
      assert.equal(errorOf(a).code, 'forbidden');
    }
    assert.deepEqual(runs, [], 'none of them ran');
    // a fixed field sent with its own value is accepted, and a fixed field left out is filled in
    const same = await call(deps, { path: onGraph('main.kg', 'update'), body: { path: 'x', markdown: 'y', textOnly: true }, headers: browser() });
    const left = await call(deps, { path: onGraph('main.kg', 'update'), body: { path: 'x', markdown: 'y' }, headers: browser() });
    assert.equal(same.status, 200);
    assert.equal(left.status, 200);
    assert.deepEqual((runs as Run[]).map((r) => (r.req as { textOnly?: boolean }).textOnly), [true, true]);
    const tree = await call(deps, { path: onGraph('main.kg', 'tree'), body: { pathArg: 'a/b', maxDepth: 2 }, headers: browser() });
    assert.equal(tree.status, 200);
    assert.deepEqual((runs as Run[])[2]!.req, { op: 'tree', viewRef: 'default', noHolders: false, showTombstoned: false, pathArg: 'a/b', maxDepth: 2, reload: false });
  });

  test('the browser token on a call with a valid Bearer is not mixed: a wrong Bearer is 401 even beside a valid token', async () => {
    const { deps, runs } = makeDeps();
    const a = await call(deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: tcp({ authorization: 'Bearer nope', 'x-aperas-token': TOKEN }) });
    assert.equal(a.status, 401);
    assert.deepEqual(runs, []);
  });

  test('a Host that is not the listener\'s own is 400 and an Origin that is not its own is 403, with a valid browser token', async () => {
    const { deps, runs } = makeDeps();
    const asBrowser = (extra: ApiRequest['headers']): ApiRequest['headers'] => ({ 'x-aperas-token': TOKEN, ...extra });
    for (const host of [undefined, 'evil.example:4321', `127.0.0.1:${PORT + 1}`, `[::1]:${PORT}`]) {
      const a = await call(deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: asBrowser({ host }) });
      assert.equal(a.status, 400, String(host));
      assert.equal(errorOf(a).code, 'bad_request');
    }
    for (const origin of ['http://evil.example', `http://127.0.0.1:${PORT + 1}`, 'null']) {
      const a = await call(deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: asBrowser({ host: `127.0.0.1:${PORT}`, origin }) });
      assert.equal(a.status, 403, origin);
      assert.equal(errorOf(a).code, 'forbidden');
    }
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`]) assert.equal((await call(deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: asBrowser({ host }) })).status, 200);
    assert.equal((await call(deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: asBrowser({ host: `127.0.0.1:${PORT}`, origin: `http://localhost:${PORT}` }) })).status, 200);
    assert.equal(runs.length, 3);
  });

  test('a listener bound to a concrete address answers to that address as Host, and a wildcard bind adds none, for the browser token', async () => {
    const asBrowser = (host: string): ApiRequest['headers'] => ({ 'x-aperas-token': TOKEN, host });
    const bound = makeDeps({ bind: '10.1.2.3' });
    assert.equal((await call(bound.deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: asBrowser(`10.1.2.3:${PORT}`) })).status, 200);
    assert.equal((await call(bound.deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: asBrowser(`10.9.9.9:${PORT}`) })).status, 400);
    const wild = makeDeps({ bind: '0.0.0.0' });
    assert.equal((await call(wild.deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x' }, headers: asBrowser(`0.0.0.0:${PORT}`) })).status, 400);
  });

  test('a valid Bearer secret skips the Host and Origin checks, so a wildcard bind serves a remote Bearer caller; a wrong secret does not, and the browser token keeps both', async () => {
    for (const bind of ['0.0.0.0', '::', '127.0.0.1']) {
      const { deps, runs } = makeDeps({ bind });
      for (const headers of [{ authorization: `Bearer ${SECRET}`, host: '10.9.9.9:1' }, { authorization: `Bearer ${SECRET}` }, { authorization: `Bearer ${SECRET}`, host: 'evil.example', origin: 'http://evil.example' }] as ApiRequest['headers'][]) {
        assert.equal((await call(deps, { path: `${prefix}/ping`, headers })).status, 200, `${bind} ${JSON.stringify(headers)}`);
      }
      assert.equal(runs.length, 3);
      const wrong = await call(deps, { path: `${prefix}/ping`, headers: { authorization: 'Bearer wrong', host: `127.0.0.1:${PORT}` } });
      assert.equal(wrong.status, 401);
      assert.equal((await call(deps, { path: `${prefix}/ping`, headers: { 'x-aperas-token': TOKEN, host: '10.9.9.9:1' } })).status, 400);
      assert.equal((await call(deps, { path: `${prefix}/ping`, headers: { 'x-aperas-token': TOKEN, host: `127.0.0.1:${PORT}`, origin: 'http://evil.example' } })).status, 403);
      assert.equal(runs.length, 3);
    }
  });

  test('the unix socket holds the backend scope with no credential, no Host and no Origin', async () => {
    const { deps, runs } = makeDeps();
    const a = await call(deps, { path: `${prefix}/flush`, body: { clobber: true }, headers: {}, transport: 'socket' });
    assert.equal(a.status, 200);
    assert.deepEqual(runs[0]!.req, { op: 'flush', clobber: true });
  });
});

describe('the HTTP API handler: the request, the envelope and the errors', () => {
  test('a body becomes the request of the operation: view is viewRef, defaults are filled, flush and reload are false where the operation has them, and an operation without those fields gets none', async () => {
    const { deps, runs } = makeDeps();
    await call(deps, { path: onGraph('notes.kg', 'unfold'), body: { ref: 'a', view: 'v' } });
    await call(deps, { path: onGraph('notes.kg', 'insert'), body: { path: 'a', markdown: '' } });
    await call(deps, { path: onGraph('notes.kg', 'insert'), body: { path: 'a', after: 'b' } });
    await call(deps, { path: `${prefix}/reload`, body: {} });
    await call(deps, { path: onGraph('notes.kg', 'search'), body: { query: 'q', limit: 3, mode: 'text' } });
    assert.deepEqual(runs.map((r) => r.req), [
      { op: 'unfold', ref: 'a', viewRef: 'v', showTombstoned: false, flush: false, reload: false },
      { op: 'insert', path: 'a', markdown: '', flush: false, reload: false },
      { op: 'insert', path: 'a', after: 'b', flush: false, reload: false },
      { op: 'reload', discard: false },
      { op: 'search', query: 'q', limit: 3, mode: 'text' },
    ]);
  });

  test('a body that is not JSON, not an object, has an unknown field, lacks a required one or has one of the wrong type is 400 bad_request, and nothing runs', async () => {
    const { deps, runs } = makeDeps();
    const bad: Array<[string, Call]> = [
      ['not JSON', { path: onGraph('main.kg', 'show'), rawBody: '{nope' }],
      ['an array', { path: onGraph('main.kg', 'show'), rawBody: '[1]' }],
      ['unknown field', { path: onGraph('main.kg', 'show'), body: { pathArg: 'x', flush: true } }],
      ['missing field', { path: onGraph('main.kg', 'show'), body: {} }],
      ['wrong type', { path: onGraph('main.kg', 'show'), body: { pathArg: 3 } }],
      ['wrong list', { path: onGraph('main.kg', 'resolve'), body: { paths: [1] } }],
      ['wrong enum', { path: onGraph('main.kg', 'search'), body: { query: 'x', mode: 'xml' } }],
      ['the field format of tree without render', { path: onGraph('main.kg', 'tree'), body: { format: 'render-tree' } }],
      ['wrong flag', { path: onGraph('main.kg', 'unfold'), body: { ref: 'x', peek: 'yes' } }],
    ];
    for (const [what, c] of bad) {
      const a = await call(deps, c);
      assert.equal(a.status, 400, what);
      assert.equal(errorOf(a).code, 'bad_request', what);
    }
    assert.deepEqual(runs, []);
    assert.equal((await call(deps, { path: `${prefix}/ping`, rawBody: '  ' })).status, 200, 'an empty body is an empty object');
  });

  test('the answer is {ok, result} with the standing conflict and link warning carried to the caller, and without them when there are none', async () => {
    const plain = makeDeps({ answer: { result: { pong: true } } });
    const a = await call(plain.deps, { path: `${prefix}/ping` });
    assert.deepEqual(a.body, { ok: true, result: { pong: true } });
    const loaded = makeDeps({ answer: { result: ['line'], conflict: { content: 'main.kg diverged' }, linkWarning: '3 links broke' } });
    const b = await call(loaded.deps, { path: onGraph('main.kg', 'path'), body: { idArg: 'x' } });
    assert.deepEqual(b.body, { ok: true, result: ['line'], conflict: { content: 'main.kg diverged' }, linkWarning: '3 links broke' });
  });

  test('a thrown error is an HTTP status and {ok:false, error:{code, message}}: conflict 409, not found 404, a refusal 422, a mistake of the code 500', async () => {
    const cases: Array<[unknown, number, string]> = [
      [new Error(`main.kg changed on disk. ${CONFLICT_RESOLUTION_HINT}`), 409, 'conflict'],
      [new Error("'x' isn't a tracked artifact/folder path, deep path, bare node code, or full node id."), 404, 'not_found'],
      [new Error("Node 'BlockNode:X' not found."), 404, 'not_found'],
      [new Error('A heading cannot hold a folder.'), 422, 'refused'],
      [new TypeError('x is not a function'), 500, 'internal'],
      [new ApiError(409, 'graph_in_use', 'views point in'), 409, 'graph_in_use'],
      ['plain text', 422, 'refused'],
    ];
    for (const [err, status, code] of cases) {
      const a = answerOfError(err);
      assert.equal(a.status, status, String(err));
      assert.equal((a.body as { ok: boolean }).ok, false);
      assert.equal(errorOf(a).code, code, String(err));
      assert.ok(errorOf(a).message.length > 0);
    }
    const { deps } = makeDeps({ answer: () => { throw new Error('Nope.'); } });
    const a = await call(deps, { path: `${prefix}/ping` });
    assert.equal(a.status, 422);
    assert.deepEqual(a.body, { ok: false, error: { code: 'refused', message: 'Nope.' } });
  });

  test('requestOf names the fields of the route when it refuses an unknown one', () => {
    const route = ROUTES.find((r) => r.op === 'show')!;
    assert.throws(() => requestOf(route, { nope: 1 }), (e: unknown) => e instanceof ApiError && e.status === 400 && /"pathArg"/.test(e.message));
  });
});

describe('the HTTP API handler: the limits and the readiness', () => {
  test('a body over the limit is 413 and the connection is closed, and nothing runs; a body at the limit is read', async () => {
    const { deps, runs } = makeDeps({ bodyLimitBytes: 40 });
    const over = await call(deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x'.repeat(100) } });
    assert.equal(over.status, 413);
    assert.equal(over.close, true);
    assert.equal(errorOf(over).code, 'too_large');
    assert.deepEqual(runs, []);
    const exact = JSON.stringify({ pathArg: 'x'.repeat(40 - '{"pathArg":""}'.length) });
    assert.equal(Buffer.byteLength(exact), 40);
    assert.equal((await call(deps, { path: onGraph('main.kg', 'show'), rawBody: exact })).status, 200);
  });

  test('a body that stalls is refused 408 and the connection is closed, and nothing runs', async () => {
    const { deps, runs } = makeDeps({ bodyWaitMs: 25 });
    const a = await handleApi({ method: 'POST', pathname: `${prefix}/ping`, headers: bearer(), transport: 'tcp', readBody: (_l, waitMs) => new Promise((_r, reject) => setTimeout(() => reject(new ApiError(408, 'bad_request', 'stalled')), waitMs)) }, deps);
    assert.equal(a.status, 408);
    assert.equal(a.close, true);
    assert.deepEqual(runs, []);
  });

  test('a request that does not reach the front of the queue in the wait is 503 busy with Retry-After, and never runs afterwards', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let tail: Promise<unknown> = gate;
    const { deps, runs } = makeDeps({ queueWaitMs: 40, enqueue: (fn) => { const next = tail.then(fn, fn); tail = next.catch(() => {}); return next; } });
    const began = Date.now();
    const busy = await call(deps, { path: `${prefix}/ping` });
    assert.equal(busy.status, 503);
    assert.equal(errorOf(busy).code, 'busy');
    assert.equal(busy.headers?.['retry-after'], '1');
    assert.ok(Date.now() - began >= 35, 'it waited for the limit');
    release();
    await tail;
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(runs, [], 'the abandoned request did not run when its turn came');
  });

  test('the wait is for the turn and not for the operation: one that has started is waited for past the limit', async () => {
    const { deps, runs } = makeDeps({ queueWaitMs: 30, answer: () => new Promise((r) => setTimeout(() => r({ result: 'slow' }), 120)) });
    const a = await call(deps, { path: `${prefix}/ping` });
    assert.equal(a.status, 200);
    assert.equal(runs.length, 1);
  });

  test('a service that is not ready answers 503 starting with Retry-After, after the credential is checked', async () => {
    const { deps, runs } = makeDeps({ ready: () => false });
    const a = await call(deps, { path: `${prefix}/ping` });
    assert.equal(a.status, 503);
    assert.equal(errorOf(a).code, 'starting');
    assert.equal(a.headers?.['retry-after'], '1');
    const none = await call(deps, { path: `${prefix}/ping`, headers: tcp() });
    assert.equal(none.status, 401, 'an unauthenticated caller learns nothing of the state');
    assert.deepEqual(runs, []);
  });
});

describe('the HTTP API handler: the settings route', () => {
  const settingsPath = `${prefix}/settings`;

  test('it is the project-level route the handler answers itself: it is no operation of the service, and the body reaches the settings call as it came, in the queue', async () => {
    assert.ok(!ROUTES.some((r) => r.route === 'settings'), 'no entry of ROUTES, no operation of SERVICE_OPS');
    let inQueue = false;
    const { deps, runs } = makeDeps({ enqueue: async (fn) => { inQueue = true; try { return await fn(); } finally { inQueue = false; } }, settings: async (body) => ({ echoed: body, inQueue }) });
    const read = await call(deps, { path: settingsPath });
    assert.equal(read.status, 200);
    assert.deepEqual(read.body, { ok: true, result: { echoed: {}, inQueue: true } });
    const change = await call(deps, { path: settingsPath, body: { set: { search: 'text' }, unset: ['perfLog'] } });
    assert.deepEqual((change.body as { result: unknown }).result, { echoed: { set: { search: 'text' }, unset: ['perfLog'] }, inQueue: true });
    assert.deepEqual(runs, [], 'no operation ran');
  });

  test('both scopes of the backend answer it: the unix socket, and TCP with the Bearer secret', async () => {
    const { deps } = makeDeps();
    assert.equal((await call(deps, { path: settingsPath, transport: 'socket', headers: {} })).status, 200);
    assert.equal((await call(deps, { path: settingsPath, headers: bearer() })).status, 200);
  });

  test('the browser scope does not hold it, even with a valid token and the right origin: 403 forbidden; no credential is 401', async () => {
    const { deps } = makeDeps();
    const b = await call(deps, { path: settingsPath, body: {}, headers: browser() });
    assert.equal(b.status, 403);
    assert.equal(errorOf(b).code, 'forbidden');
    const none = await call(deps, { path: settingsPath, body: {}, headers: tcp() });
    assert.equal(none.status, 401);
    assert.equal((await call(deps, { path: settingsPath, body: {}, headers: tcp({ authorization: 'Bearer wrong' }) })).status, 401);
  });

  test('a call that is not a POST is 405 with Allow: POST; the route of another project is 404 project_mismatch; a graph-level path is not found', async () => {
    const { deps } = makeDeps();
    const get = await call(deps, { path: settingsPath, method: 'GET' });
    assert.equal(get.status, 405);
    assert.equal(get.headers?.allow, 'POST');
    const other = await call(deps, { path: '/v1/projects/other.test/settings', body: {} });
    assert.deepEqual([other.status, errorOf(other).code], [404, 'project_mismatch']);
    for (const path of [onGraph('main.kg', 'settings'), `${settingsPath}/x`]) assert.equal((await call(deps, { path, body: {} })).status, 404, path);
  });

  test('a body that is not a JSON object is 400, a body over the limit is 413 with the connection closed, and a service that is not ready is 503 starting', async () => {
    const { deps } = makeDeps();
    assert.equal(errorOf(await call(deps, { path: settingsPath, rawBody: '{nope' })).code, 'bad_request');
    assert.equal(errorOf(await call(deps, { path: settingsPath, rawBody: '[1]' })).code, 'bad_request');
    const big = await call(deps, { path: settingsPath, rawBody: JSON.stringify({ set: { search: 'x'.repeat(2000) } }) });
    assert.equal(big.status, 413);
    assert.equal(big.close, true);
    const starting = await call(makeDeps({ ready: () => false }).deps, { path: settingsPath });
    assert.deepEqual([starting.status, errorOf(starting).code], [503, 'starting']);
  });

  test('a refusal of the settings call keeps its status and code, and a plain error is a refusal', async () => {
    const refusing = makeDeps({ settings: async () => { throw new ApiError(400, 'bad_request', '"search" must be one of "off".'); } }).deps;
    const a = await call(refusing, { path: settingsPath, body: { set: { search: 'x' } } });
    assert.deepEqual([a.status, errorOf(a).code, errorOf(a).message], [400, 'bad_request', '"search" must be one of "off".']);
    const plain = makeDeps({ settings: async () => { throw new Error('the file is not valid JSON.'); } }).deps;
    assert.deepEqual([(await call(plain, { path: settingsPath })).status], [422]);
  });

  test('a request waits for its turn at most the queue wait, then is 503 busy, and never runs afterwards', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let tail: Promise<unknown> = gate;
    let ran = 0;
    const { deps } = makeDeps({ queueWaitMs: 30, enqueue: (fn) => { const next = tail.then(fn, fn); tail = next.catch(() => {}); return next; }, settings: async () => { ran += 1; return {}; } });
    const busy = await call(deps, { path: settingsPath });
    assert.deepEqual([busy.status, errorOf(busy).code], [503, 'busy']);
    release();
    await tail;
    assert.equal(ran, 0);
  });
});

describe('the HTTP API handler: the batch', () => {
  const batchPath = onGraph('notes.kg', 'batch');
  const batchError = (a: ApiAnswer): { code: string; message: string; index?: number; completed: unknown[]; flushed: boolean } => (a.body as { error: { code: string; message: string; index?: number; completed: unknown[]; flushed: boolean } }).error;

  test('the operations run in order in one slot of the queue, with no per-request flush, and one flush at the end; the answer is the results in order', async () => {
    let slots = 0;
    const { deps, runs } = makeDeps({ enqueue: (fn) => { slots += 1; return fn(); }, answer: () => ({ result: `r${runs.length}` }) });
    const a = await call(deps, { path: batchPath, body: { ops: [{ op: 'show', pathArg: 'a' }, { op: 'update', path: 'b', markdown: 'x' }, { op: 'search', query: 'q' }] } });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.deepEqual(a.body, { ok: true, result: { results: ['r1', 'r2', 'r3'] } });
    assert.equal(slots, 1, 'one slot of the queue for the whole batch');
    assert.deepEqual(runs.map((r) => [r.req.op, r.graph]), [['show', 'notes.kg'], ['update', 'notes.kg'], ['search', 'notes.kg'], ['flush', 'notes.kg']]);
    assert.deepEqual(runs[1]!.req, { op: 'update', path: 'b', markdown: 'x', textOnly: false, flush: false, reload: false }, 'an operation of a batch carries no flush');
    assert.deepEqual(runs[3]!.req, { op: 'flush', clobber: false });
  });

  test('the standing conflict and link warning of the last answer ride on the batch like on any call', async () => {
    const { deps } = makeDeps({ answer: { result: 1, conflict: { content: 'diverged' }, linkWarning: '2 links broke' } });
    const a = await call(deps, { path: batchPath, body: { ops: [{ op: 'path', idArg: 'x' }] } });
    assert.deepEqual(a.body, { ok: true, result: { results: [1] }, conflict: { content: 'diverged' }, linkWarning: '2 links broke' });
  });

  test('it stops at the first failure and names its index; the ones before it stay done, are flushed once, and their results come with the error', async () => {
    const { deps, runs } = makeDeps({ answer: () => { if (runs.length === 3) throw new Error('Block not found: nothing'); return { result: `r${runs.length}` }; } });
    const a = await call(deps, { path: batchPath, body: { ops: [{ op: 'show', pathArg: 'a' }, { op: 'show', pathArg: 'b' }, { op: 'show', pathArg: 'ghost' }, { op: 'show', pathArg: 'never' }] } });
    assert.equal(a.status, 404);
    assert.deepEqual(batchError(a), { code: 'not_found', message: 'Block not found: nothing', index: 2, completed: ['r1', 'r2'], flushed: true });
    assert.deepEqual(runs.map((r) => r.req.op), ['show', 'show', 'show', 'flush'], 'the fourth did not run, and what ran was flushed once');
  });

  test('a failure of the first operation flushes nothing; a failure of the flush at the end is the error, with every result and no index', async () => {
    const first = makeDeps({ answer: () => { throw new Error('refused for a reason'); } });
    const a = await call(first.deps, { path: batchPath, body: { ops: [{ op: 'show', pathArg: 'a' }, { op: 'show', pathArg: 'b' }] } });
    assert.deepEqual([a.status, batchError(a).index, batchError(a).completed, batchError(a).flushed], [422, 0, [], false]);
    assert.equal(first.runs.length, 1, 'no flush when nothing ran');
    const second = makeDeps({ answer: () => { if (second.runs.at(-1)?.req.op === 'flush') throw new Error(CONFLICT_RESOLUTION_HINT); return { result: 'ok' }; } });
    const b = await call(second.deps, { path: batchPath, body: { ops: [{ op: 'show', pathArg: 'a' }] } });
    assert.deepEqual([b.status, batchError(b).code, 'index' in batchError(b), batchError(b).completed, batchError(b).flushed], [409, 'conflict', false, ['ok'], false]);
  });

  test('every entry is checked before one runs: a malformed batch is 400 with the index of the entry, and nothing runs', async () => {
    const { deps, runs } = makeDeps();
    const ok = { op: 'show', pathArg: 'a' };
    const bad: Array<[string, unknown, number | undefined, RegExp]> = [
      ['no ops', {}, undefined, /needs the field "ops"/],
      ['empty ops', { ops: [] }, undefined, /at least one/],
      ['not a list', { ops: 'show' }, undefined, /needs the field "ops"/],
      ['another field', { ops: [ok], flush: true }, undefined, /no field "flush"/],
      ['an entry that is no object', { ops: [ok, 'show'], }, 1, /must be an object/],
      ['an entry with no op', { ops: [ok, ok, { pathArg: 'a' }] }, 2, /needs the field "op"/],
      ['an unknown op', { ops: [ok, { op: 'nothing' }] }, 1, /"nothing" is not an operation a batch can run/],
      ['a project-level op', { ops: [{ op: 'ping' }] }, 0, /"ping" is not an operation a batch can run/],
      ['a batch in a batch', { ops: [{ op: 'batch', ops: [] }] }, 0, /"batch" is not an operation a batch can run/],
      ['a missing field', { ops: [ok, { op: 'show' }] }, 1, /show needs the field "pathArg"/],
      ['a field of the wrong type', { ops: [{ op: 'show', pathArg: 3 }] }, 0, /must be a string/],
      ['a flush field', { ops: [{ op: 'show', pathArg: 'a', flush: true }] }, 0, /show has no field "flush"/],
    ];
    for (const [what, body, index, message] of bad) {
      const a = await call(deps, { path: batchPath, body });
      assert.equal(a.status, 400, what);
      assert.equal(batchError(a).code, 'bad_request', what);
      assert.equal(batchError(a).index, index, what);
      assert.match(batchError(a).message, message, what);
      assert.deepEqual([batchError(a).completed, batchError(a).flushed], [[], false], what);
    }
    const files = await call(deps, { path: batchPath, body: { ops: [ok, { op: 'track', paths: ['x'] }] } });
    assert.equal(files.status, 200, 'an operation of the files on a graph that has a files folder runs');
    runs.length = 0;
    const bare = await call(deps, { path: onGraph('bare.kg', 'batch'), body: { ops: [ok, { op: 'track', paths: ['x'] }] } });
    assert.deepEqual([bare.status, batchError(bare).index], [422, 1], 'an operation of the files on a graph that has no files folder is refused, as its own route does');
    assert.deepEqual(runs, []);
  });

  test('the browser scope does not reach it, even with an entry the browser could send alone: 403, and nothing runs; no credential is 401; the socket and the secret are backend', async () => {
    const { deps, runs } = makeDeps();
    const body = { ops: [{ op: 'show', pathArg: 'a' }] };
    const a = await call(deps, { path: batchPath, body, headers: browser() });
    assert.deepEqual([a.status, errorOf(a).code], [403, 'forbidden']);
    assert.match(errorOf(a).message, /does not hold the operation batch/);
    assert.equal((await call(deps, { path: batchPath, body, headers: tcp() })).status, 401);
    assert.equal((await call(deps, { path: batchPath, body, headers: {}, transport: 'socket' })).status, 200);
    assert.equal((await call(deps, { path: batchPath, body })).status, 200);
    assert.equal(runs.filter((r) => r.req.op === 'show').length, 2);
  });

  test('it is a POST on the route of a graph that exists: another method is 405, another graph or another project is 404, the project level has no batch; a body over the limit is 413 and a service not ready 503', async () => {
    const { deps } = makeDeps();
    const body = { ops: [{ op: 'show', pathArg: 'a' }] };
    assert.equal((await call(deps, { method: 'GET', path: batchPath, body })).status, 405);
    assert.equal((await call(deps, { path: onGraph('nothing.kg', 'batch'), body })).status, 404);
    assert.equal((await call(deps, { path: `/v1/projects/other/graphs/notes.kg/batch`, body })).status, 404);
    assert.equal((await call(deps, { path: `${prefix}/batch`, body })).status, 404);
    const big = await call(deps, { path: batchPath, rawBody: JSON.stringify({ ops: [{ op: 'update', path: 'a', markdown: 'x'.repeat(2000) }] }) });
    assert.deepEqual([big.status, big.close], [413, true]);
    const starting = makeDeps({ ready: () => false }).deps;
    assert.equal((await call(starting, { path: batchPath, body })).status, 503);
  });

  test('a batch waits for its turn at most the queue wait, then is 503 busy, and none of it runs', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let tail: Promise<unknown> = gate;
    const { deps, runs } = makeDeps({ queueWaitMs: 30, enqueue: (fn) => { const next = tail.then(fn, fn); tail = next.catch(() => {}); return next; } });
    const busy = await call(deps, { path: batchPath, body: { ops: [{ op: 'show', pathArg: 'a' }] } });
    assert.deepEqual([busy.status, errorOf(busy).code], [503, 'busy']);
    release();
    await tail;
    assert.deepEqual(runs, []);
  });
});

describe('the HTTP API handler: the catalog of graphs', () => {
  const catalogPath = `${prefix}/graphs`;
  const itemPath = (id: string): string => `${prefix}/graphs/${id}`;

  test('GET lists, POST creates with a graph id, DELETE drops: each reaches the catalog call in the queue and runs no operation of the service', async () => {
    let inQueue = false;
    const seen: Array<[CatalogRequest, boolean]> = [];
    const { deps, runs } = makeDeps({ enqueue: async (fn) => { inQueue = true; try { return await fn(); } finally { inQueue = false; } }, catalog: async (request) => { seen.push([request, inQueue]); return { echoed: request }; } });
    const list = await call(deps, { method: 'GET', path: catalogPath });
    assert.deepEqual([list.status, list.body], [200, { ok: true, result: { echoed: { method: 'list' } } }]);
    const create = await call(deps, { path: catalogPath, body: { graphId: 'wiki.kg' } });
    assert.deepEqual([create.status, (create.body as { result: unknown }).result], [200, { echoed: { method: 'create', graphId: 'wiki.kg' } }]);
    const drop = await call(deps, { method: 'DELETE', path: itemPath('wiki.kg'), headers: bearer() });
    assert.deepEqual([drop.status, (drop.body as { result: unknown }).result], [200, { echoed: { method: 'drop', graphId: 'wiki.kg' } }]);
    assert.deepEqual(seen, [[{ method: 'list' }, true], [{ method: 'create', graphId: 'wiki.kg' }, true], [{ method: 'drop', graphId: 'wiki.kg' }, true]]);
    assert.deepEqual(runs, [], 'no operation ran');
    assert.ok(!ROUTES.some((r) => r.route === 'graphs'), 'no entry of ROUTES');
  });

  test('the backend scope holds it, on the socket and with the Bearer secret; the browser token is 403 forbidden and no credential is 401, on each method', async () => {
    const { deps } = makeDeps();
    assert.equal((await call(deps, { method: 'GET', path: catalogPath, transport: 'socket', headers: {} })).status, 200);
    assert.equal((await call(deps, { method: 'GET', path: catalogPath, headers: bearer() })).status, 200);
    for (const [method, path, body] of [['GET', catalogPath, undefined], ['POST', catalogPath, { graphId: 'wiki.kg' }], ['DELETE', itemPath('wiki.kg'), undefined]] as const) {
      const b = await call(deps, { method, path, body, headers: browser() });
      assert.deepEqual([method, b.status, errorOf(b).code], [method, 403, 'forbidden']);
      assert.equal((await call(deps, { method, path, body, headers: tcp() })).status, 401, method);
    }
  });

  test('another method is 405 with the methods of the path in Allow; the route of another project is 404 project_mismatch; a deeper path is not found', async () => {
    const { deps } = makeDeps();
    const put = await call(deps, { method: 'PUT', path: catalogPath, body: {} });
    assert.deepEqual([put.status, put.headers?.allow], [405, 'GET, POST']);
    const del = await call(deps, { method: 'POST', path: itemPath('wiki.kg'), body: {} });
    assert.deepEqual([del.status, del.headers?.allow], [405, 'DELETE']);
    const get = await call(deps, { method: 'GET', path: itemPath('wiki.kg') });
    assert.equal(get.status, 405);
    const other = await call(deps, { method: 'GET', path: '/v1/projects/other.test/graphs' });
    assert.deepEqual([other.status, errorOf(other).code], [404, 'project_mismatch']);
    assert.equal((await call(deps, { method: 'GET', path: `${prefix}/graphs/a/b/c` })).status, 404);
  });

  test('a create body needs "graphId", a string, and no other field: 400 bad_request, and nothing reaches the catalog', async () => {
    let reached = 0;
    const { deps } = makeDeps({ catalog: async () => { reached++; return {}; } });
    for (const body of [{}, { graphId: 3 }, { graphId: 'wiki.kg', flushIntervalMs: 5 }]) {
      const a = await call(deps, { path: catalogPath, body });
      assert.deepEqual([a.status, errorOf(a).code], [400, 'bad_request'], JSON.stringify(body));
    }
    assert.equal(errorOf(await call(deps, { path: catalogPath, rawBody: '[1]' })).code, 'bad_request');
    assert.equal(reached, 0);
  });

  test('what the catalog throws is answered as an error: graph_in_use is 409, a conflict 409, a refusal 422; a service that is not ready is 503 starting; a queue that does not take it is 503 busy', async () => {
    const throwing = (error: ApiError) => makeDeps({ catalog: async () => { throw error; } }).deps;
    const inUse = await call(throwing(new ApiError(409, 'graph_in_use', 'a view points in')), { method: 'DELETE', path: itemPath('wiki.kg') });
    assert.deepEqual([inUse.status, errorOf(inUse).code], [409, 'graph_in_use']);
    const refused = await call(throwing(new ApiError(422, 'refused', 'by hand')), { method: 'DELETE', path: itemPath('main.kg') });
    assert.deepEqual([refused.status, errorOf(refused).code], [422, 'refused']);
    const starting = await call(makeDeps({ ready: () => false }).deps, { method: 'GET', path: catalogPath });
    assert.deepEqual([starting.status, errorOf(starting).code], [503, 'starting']);
    const busy = await call(makeDeps({ queueWaitMs: 20, enqueue: () => new Promise(() => {}) }).deps, { method: 'GET', path: catalogPath });
    assert.deepEqual([busy.status, errorOf(busy).code], [503, 'busy']);
  });
});

describe('the HTTP API handler: ready-made lines', () => {
  const asked = { render: true };

  test('render answers { ok, lines, errLines, exit } in place of result, the standing conditions and the notes of a write in errLines, in the order the CLI prints them; the field is no part of the request the service gets', async () => {
    const { deps, runs } = makeDeps({
      answer: {
        result: { id: 'BlockNode:AAAAAAAAAAAAA', linkBreakage: [{ blockId: 'BlockNode:BBBBBBBBBBBBB', blockTitle: 'B', code: 'GGGGGGGGGGGGG' }], threadSize: { count: 90, cap: 80, artifactPath: '.threads/coder.md' } },
        conflict: { content: 'main.kg diverged' },
        linkWarning: '3 links broke',
      },
    });
    const a = await call(deps, { path: onGraph('main.kg', 'remove'), body: { path: 'design/x.md/A', ...asked } });
    assert.equal(a.status, 200);
    assert.deepEqual(a.body, {
      ok: true,
      lines: ["[aperas remove] Tombstoned 'design/x.md/A' (BlockNode:AAAAAAAAAAAAA)."],
      errLines: [
        '[ApeironNgn service] UNRESOLVED CONFLICT (content mirror): main.kg diverged',
        `[ApeironNgn service] ${CONFLICT_RESOLUTION_HINT}`,
        '[ApeironNgn service] LINK INTEGRITY: 3 links broke',
        "[ApeironNgn service] LINK INTEGRITY: this write resolved 1 link(s) that are still missing from '.links' afterward:",
        "  • BlockNode:BBBBBBBBBBBBB — 'GGGGGGGGGGGGG' (B)",
        "  Re-running the identical write has fixed this before; 'aperas check-links --repair' also re-resolves. See issues/linking.md.",
        "[ApeironNgn service] THREAD SIZE: '.threads/coder.md' has 90 live block(s), over its cap of 80 — prune finished tasks whose content has been promoted.",
      ],
      exit: 0,
    });
    assert.deepEqual(runs.map((r) => r.req), [{ op: 'remove', path: 'design/x.md/A', flush: false, reload: false }], 'the service is asked the operation and nothing of the field');
  });

  test('the data stays the default: without render, or with render false, the answer is the result, as before', async () => {
    const { deps } = makeDeps({ answer: { result: { id: 'BlockNode:AAAAAAAAAAAAA' } } });
    for (const body of [{ path: 'x' }, { path: 'x', render: false }]) {
      assert.deepEqual((await call(deps, { path: onGraph('main.kg', 'remove'), body })).body, { ok: true, result: { id: 'BlockNode:AAAAAAAAAAAAA' } }, JSON.stringify(body));
    }
  });

  test('the project-level twins and the project-level routes take it too: flush and reload, and tree with a graph', async () => {
    const { deps, runs } = makeDeps({ answer: { result: { clobbered: false, prunedTombstones: 2 } } });
    const flush = await call(deps, { path: `${prefix}/flush`, body: { ...asked } });
    assert.deepEqual(flush.body, { ok: true, lines: ['[aperas flush] Flushed (2 unreachable tombstone(s) pruned).'], errLines: [], exit: 0 });
    const reload = await call(makeDeps({ answer: { result: { recordCount: 5, documentCount: 3, prunedTombstones: 0, tombstonedContainers: 1 } } }).deps, { path: `${prefix}/reload`, body: { ...asked } });
    assert.deepEqual(reload.body, { ok: true, lines: ['[aperas reload] Reloaded 5 record(s), 3 document(s). GC: 1 vacuous container(s) tombstoned.'], errLines: [], exit: 0 });
    const path = await call(makeDeps({ answer: { result: { id: 'BlockNode:AAAAAAAAAAAAA', address: 'aperas://main.kg/design/x.md' } } }).deps, { path: `${prefix}/path`, body: { idArg: 'x', graph: 'notes.kg', ...asked } });
    assert.deepEqual(path.body, { ok: true, lines: ['aperas://main.kg/design/x.md'], errLines: [], exit: 0 });
    assert.deepEqual(runs.map((r) => r.req), [{ op: 'flush', clobber: false }]);
  });

  test('the options of the verb, format of tree and text of show, go with render and are no field of the request: without render they are 400; the structured render needs a view', async () => {
    const tree = { path: 'design/x.md', address: 'aperas://main.kg/design/x.md', tree: { id: 'ArtifactNode:CCCCCCCCCCCCC' } };
    const { deps, runs } = makeDeps({ answer: { result: tree } });
    const structured = await call(deps, { path: onGraph('main.kg', 'tree'), body: { pathArg: 'design/x.md', view: 'v1', format: 'render-tree', ...asked } });
    assert.deepEqual((structured.body as { lines: string[] }).lines, JSON.stringify({ path: tree.path, tree: tree.tree }, null, 2).split('\n'));
    assert.deepEqual(runs[0]!.req, { op: 'tree', pathArg: 'design/x.md', viewRef: 'v1', noHolders: false, showTombstoned: false, reload: false });
    const noView = await call(deps, { path: onGraph('main.kg', 'tree'), body: { pathArg: 'design/x.md', format: 'render-tree', ...asked } });
    assert.equal(errorOf(noView).code, 'refused');
    assert.match(errorOf(noView).message, /requires '--view <viewRef>'/);
    const shown = await call(makeDeps({ answer: { result: { '@id': 'BlockNode:AAAAAAAAAAAAA', text: 'one\ntwo' } } }).deps, { path: onGraph('main.kg', 'show'), body: { pathArg: 'x', text: true, ...asked } });
    assert.deepEqual((shown.body as { lines: string[] }).lines, ['one', 'two']);
    for (const [op, body] of [['tree', { format: 'text' }], ['show', { pathArg: 'x', text: true }]] as const) {
      const a = await call(deps, { path: onGraph('main.kg', op), body });
      assert.deepEqual([a.status, errorOf(a).code], [400, 'bad_request'], op);
      assert.match(errorOf(a).message, /goes with "render": true/, op);
    }
  });

  test('the field detail of tree reaches the request, and a value other than long or short is a bad request', async () => {
    const { deps, runs } = makeDeps({ answer: { result: { path: 'design/x.md', address: 'aperas://main.kg/design/x.md', tree: null } } });
    const ok = await call(deps, { path: onGraph('main.kg', 'tree'), body: { pathArg: 'design/x.md', detail: 'long' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(runs[0]!.req, { op: 'tree', pathArg: 'design/x.md', noHolders: false, showTombstoned: false, detail: 'long', reload: false });
    const bad = await call(deps, { path: onGraph('main.kg', 'tree'), body: { pathArg: 'design/x.md', detail: 'full' } });
    assert.equal(bad.status, 400);
    assert.equal(errorOf(bad).code, 'bad_request');
    assert.equal(runs.length, 1, 'the refused one did not run');
  });

  test('a refusal in the lines is an error answer as the operation\'s own is: resolve of a path that names no node ends in its first refusal', async () => {
    const { deps } = makeDeps({ answer: { result: { nodes: [{ id: 'BlockNode:AAAAAAAAAAAAA', label: 'heading', title: '# A' }, { input: 'x/nowhere.md', refusal: "'x/nowhere.md' isn't a tracked artifact/folder path, deep path, bare node code, or full node id." }] } } });
    const a = await call(deps, { path: onGraph('main.kg', 'resolve'), body: { paths: ['x', 'x/nowhere.md'], ...asked } });
    assert.deepEqual([a.status, errorOf(a).code], [404, 'not_found']);
    assert.match(errorOf(a).message, /^'x\/nowhere\.md' isn't a tracked/);
  });

  test('the browser\'s credential cannot ask for lines (403, nothing runs), and a batch refuses the field on any of its operations (400 naming the index)', async () => {
    const { deps, runs } = makeDeps();
    for (const [op, body] of [['tree', { render: true }], ['show', { pathArg: 'x', render: true }], ['update', { path: 'x', markdown: 'y', render: true }], ['fold', { ref: 'x', render: true }]] as const) {
      const a = await call(deps, { path: onGraph('main.kg', op), body, headers: browser() });
      assert.deepEqual([a.status, errorOf(a).code], [403, 'forbidden'], op);
    }
    assert.deepEqual(runs, []);
    for (const entry of [{ op: 'show', pathArg: 'x', render: true }, { op: 'tree', format: 'text' }]) {
      const a = await call(deps, { path: onGraph('main.kg', 'batch'), body: { ops: [{ op: 'show', pathArg: 'y' }, entry] } });
      assert.deepEqual([a.status, errorOf(a).code, (errorOf(a) as { index?: number }).index], [400, 'bad_request', 1], JSON.stringify(entry));
      assert.match(errorOf(a).message, /a batch answers the results of its operations, not their lines/);
    }
    assert.deepEqual(runs, [], 'a malformed batch ran nothing');
  });

  test('every operation with ready-made lines has the field in its route, on the graph and at the project level, and no other operation has it', () => {
    const withRender = [...ROUTES, ...PROJECT_TWINS].filter((r) => 'render' in r.fields).map((r) => `${r.level}:${r.route}`).sort();
    const verbs = ['tree', 'unfold', 'resolve', 'insert', 'path', 'fold', 'zoom', 'remove', 'revive', 'update', 'backlinks', 'retype', 'show', 'track', 'trackReverse', 'ingest', 'project'];
    const project = ['flush', 'reload', 'checkLinks', 'profiles/create', 'profiles/list', 'profiles/remove', 'views/create', 'views/list', 'views/remove'];
    assert.deepEqual(withRender, [...verbs.flatMap((v) => [`graph:${v}`, `project:${v}`]), ...project.map((r) => `project:${r}`)].sort());
    for (const [op, entry] of Object.entries(BROWSER_SCOPE)) for (const field of ['render', 'format', 'text', 'json', 'verbose', 'confirmed']) assert.ok(!entry!.allowed.includes(field), `${op} ${field}`);
  });
});

describe('the HTTP API handler: the document routes', () => {
  const noCredential = tcp();
  test('GET /v1/openapi.yaml and /v1/docs answer 200 with no credential and the content type of the file', async () => {
    const { deps, runs } = makeDeps();
    const yaml = await call(deps, { method: 'GET', path: '/v1/openapi.yaml', headers: noCredential });
    assert.equal(yaml.status, 200);
    assert.equal(yaml.raw, 'openapi: 3.0.3\n');
    assert.equal(yaml.headers?.['content-type'], 'application/yaml; charset=utf-8');
    const docs = await call(deps, { method: 'GET', path: '/v1/docs', headers: noCredential });
    assert.equal(docs.status, 200);
    assert.equal(docs.raw, '# Aperas\n');
    assert.equal(docs.headers?.['content-type'], 'text/markdown; charset=utf-8');
    assert.equal(runs.length, 0, 'no operation ran');
    assert.equal((await call(deps, { method: 'GET', path: '/v1/docs', headers: { host: `127.0.0.1:${PORT}`, origin: 'http://evil.example' } })).status, 200, 'the page of another origin reads the documents too: they are public');
  });

  test('every other path under /v1 still needs a credential', async () => {
    const { deps } = makeDeps();
    for (const path of [`${prefix}/ping`, onGraph('main.kg', 'show'), `${prefix}/graphs`, `${prefix}/settings`, `${prefix}/handshake`, '/v1/openapi.json', '/v1/docs/', '/v1/openapi.yaml/x', '/v1']) {
      for (const method of ['GET', 'POST']) {
        const a = await call(deps, { method, path, headers: noCredential });
        assert.equal(a.status, 401, `${method} ${path}`);
        assert.equal(errorOf(a).code, 'unauthorized');
      }
    }
  });

  test('a bad Host is 400 on a document route over TCP; the socket needs none', async () => {
    const { deps } = makeDeps();
    for (const path of ['/v1/openapi.yaml', '/v1/docs']) {
      const a = await call(deps, { method: 'GET', path, headers: { host: 'evil.example' } });
      assert.equal(a.status, 400, path);
      assert.equal((await call(deps, { method: 'GET', path, headers: {} })).status, 400, `${path}: no Host`);
      assert.equal((await call(deps, { method: 'GET', path, headers: {}, transport: 'socket' })).status, 200, `${path}: socket`);
    }
  });

  test('any method but GET is 405 with Allow: GET', async () => {
    const { deps } = makeDeps();
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const a = await call(deps, { method, path: '/v1/docs', headers: noCredential });
      assert.equal(a.status, 405, method);
      assert.equal(errorOf(a).code, 'method_not_allowed');
      assert.equal(a.headers?.allow, 'GET');
    }
  });

  test('a file that is not there is 404 and the message says which', async () => {
    const { deps } = makeDeps({ readDoc: () => null });
    const yaml = await call(deps, { method: 'GET', path: '/v1/openapi.yaml', headers: noCredential });
    assert.equal(yaml.status, 404);
    assert.match(errorOf(yaml).message, /openapi\.yaml/);
    const docs = await call(deps, { method: 'GET', path: '/v1/docs', headers: noCredential });
    assert.equal(docs.status, 404);
    assert.match(errorOf(docs).message, /README\.md/);
  });
});
