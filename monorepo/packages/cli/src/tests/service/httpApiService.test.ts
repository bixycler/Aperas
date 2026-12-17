// The HTTP API v1 on a real service (part 1 and part 2 of step 4): a project of two content mirrors (`aperas.kg` the default graph, `notes.kg`), a secret and a small body limit in the config, the service started in the scratch
// directory of `support/serviceHarness.ts`. Over TCP, with the browser's per-run token read from the token file and with the Bearer secret: the paths of a route resolve inside the graph it names (the lifted refusal), the two scopes,
// the `Host` and `Origin` checks, the project id, the limit of the body, an edit that goes through the queue and the write-side check. Over the unix socket: HTTP with no credential next to the NDJSON of the Node CLI on the
// same socket, and a connection kept alive. The page's calls (the eight operations of the browser scope, with the token alone) answer, and the old `/api/*` routes are gone.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { request as httpRequest, Agent, type IncomingHttpHeaders } from 'node:http';
import { isolateService, leftoverProcesses, rawRequest, serviceLog, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { MAIN_ID, NOTES_ID, makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';
import { getSocketPath, getTokenPath } from '../../service/serviceLock';
import { clientIdentity } from '../../service/serviceClient';
import { PROTOCOL, SERVICE_OPS, type PingResult } from '../../service/serviceProtocol';

const SECRET = 'a-secret-for-the-test-only';
const PROJECT = 'scratch.test';
const prefix = `/v1/projects/${PROJECT}`;

interface Answer { status: number; headers: IncomingHttpHeaders; json: any }

describe('the HTTP API v1 on a service of two content mirrors', () => {
  let tm: TwoMirrors;
  let iso: ServiceIsolation<TwoMirrors>;
  let saved: string | undefined;
  let token = '';

  const send = (opts: { path: string; method?: string; body?: unknown; raw?: string; headers?: Record<string, string>; socket?: boolean; agent?: Agent }): Promise<Answer> => new Promise((resolve, reject) => {
    const payload = opts.raw ?? (opts.body === undefined ? '' : JSON.stringify(opts.body));
    const headers: Record<string, string | number> = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...(opts.headers ?? {}) };
    const req = httpRequest({
      ...(opts.socket === true ? { socketPath: getSocketPath() } : { host: '127.0.0.1', port: iso.port }),
      path: opts.path, method: opts.method ?? 'POST', headers, ...(opts.agent ? { agent: opts.agent } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8');
        let json: unknown = text;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
  const bearer = { authorization: `Bearer ${SECRET}` };
  const browser = (): Record<string, string> => ({ 'x-aperas-token': token });
  const onGraph = (graph: string, op: string): string => `${prefix}/graphs/${graph}/${op}`;
  const asBearer = (graph: string, op: string, body: unknown): Promise<Answer> => send({ path: onGraph(graph, op), body, headers: bearer });

  before(async () => {
    tm = makeTwoMirrors({ extra: { httpSecret: SECRET, httpBodyLimitMb: 0.004, httpBodyWaitSeconds: 0.6 } });
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    iso = await isolateService(tm);
    await startService(iso);
    token = readFileSync(getTokenPath(), 'utf-8').trim();
    assert.ok(token.length > 0);
  });
  after(async () => {
    try { await stopService(iso); } finally {
      if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { tm.cleanup(); }
    }
  });

  test('the two document routes answer on the real service with no credential, as the files of the package, and a bad Host is 400', async () => {
    for (const [path, file, type] of [['/v1/openapi.yaml', 'openapi.yaml', 'application/yaml; charset=utf-8'], ['/v1/docs', 'README.md', 'text/markdown; charset=utf-8']] as const) {
      const a = await send({ path, method: 'GET' });
      assert.equal(a.status, 200, path);
      assert.equal(a.headers['content-type'], type);
      assert.equal(a.json, readFileSync(join(import.meta.dirname, '..', '..', '..', file), 'utf-8'), `${path} is ${file} of the package`);
      assert.equal((await send({ path, method: 'GET', headers: { host: 'evil.example' } })).status, 400, `${path}: bad Host`);
      assert.equal((await send({ path, method: 'POST', body: {} })).status, 405, `${path}: POST`);
    }
    assert.equal((await send({ path: `${prefix}/ping`, method: 'GET' })).status, 401, 'another path still needs a credential');
  });

  test('a file of a projection that fails as a path is refused with its graph and address, when the client sends the caller directory; with no header, from inside the folder or under no root the old message stays', async () => {
    const asCaller = (dir: string, op: string, body: unknown): Promise<Answer> => send({ path: `${prefix}/${op}`, body, socket: true, headers: { 'x-aperas-caller-directory': dir } });
    const refused = await asCaller(tm.root, 'show', { pathArg: 'artifacts/design/missing.md' });
    assert.equal(refused.status, 422, JSON.stringify(refused.json));
    assert.equal(refused.json.error.message, `'artifacts/design/missing.md' is a file of the projection of graph ${MAIN_ID}; name it by its address: aperas://${MAIN_ID}/design/missing.md`);
    const notes = await asCaller(tm.root, 'tree', { pathArg: join(tm.notesArtifacts, 'design', 'x.md') });
    assert.equal(notes.json.error.message, `'${join(tm.notesArtifacts, 'design', 'x.md')}' is a file of the projection of graph ${NOTES_ID}; name it by its address: aperas://${NOTES_ID}/design/x.md`);
    const inResolve = await asCaller(tm.root, 'resolve', { paths: ['artifacts/design/missing.md', 'design/x.md'] });
    assert.equal(inResolve.status, 200);
    assert.match(inResolve.json.result.nodes[0].refusal, /^'artifacts\/design\/missing\.md' is a file of the projection of graph aperas\.kg; name it by its address: aperas:\/\/aperas\.kg\/design\/missing\.md$/);
    assert.equal(inResolve.json.result.nodes[1].id, tm.main.artifact, 'what resolves is as it was');
    const old = /isn't a tracked artifact\/folder path/;
    assert.match((await asCaller(tm.root, 'show', { pathArg: 'nothing/here.md' })).json.error.message, old, 'a path under no root');
    assert.match((await asCaller(tm.mainArtifacts, 'show', { pathArg: 'design/missing.md' })).json.error.message, old, 'read from inside the folder it is a path of the graph');
    assert.match((await send({ path: `${prefix}/show`, body: { pathArg: 'artifacts/design/missing.md' }, socket: true })).json.error.message, old, 'no header');
    assert.equal((await asCaller(tm.root, 'show', { pathArg: 'design/x.md' })).status, 200, 'what resolves is as it was');
  });

  test('a path resolves inside the graph the route names: the same path is a node of each graph, and a path only one graph has is not found on the other', async () => {
    const main = await asBearer(MAIN_ID, 'tree', { pathArg: 'design/x.md' });
    const notes = await asBearer(NOTES_ID, 'tree', { pathArg: 'design/x.md' });
    assert.equal(main.status, 200, JSON.stringify(main.json));
    assert.equal(notes.status, 200, JSON.stringify(notes.json));
    assert.equal(main.json.ok, true);
    assert.equal(main.json.result.address, `aperas://${MAIN_ID}/design/x.md`);
    assert.equal(notes.json.result.address, `aperas://${NOTES_ID}/design/x.md`, 'the breadcrumb prints the graph the node is in');
    assert.deepEqual([main.json.result.path, main.json.result.tree.id, main.json.result.tree.tier], ['design/x.md', tm.main.artifact, 'title-only'], 'the plain render is data: the path, and the tree of the node');
    const showMain = await asBearer(MAIN_ID, 'show', { pathArg: 'design/x.md' });
    const showNotes = await asBearer(NOTES_ID, 'show', { pathArg: 'design/x.md' });
    assert.equal(showMain.json.result['@id'], tm.main.artifact);
    assert.equal(showNotes.json.result['@id'], tm.notes.artifact);
    const only = await asBearer(NOTES_ID, 'show', { pathArg: 'design/notes.kg-only.md' });
    assert.equal(only.json.result['@id'], tm.notes.only);
    const missing = await asBearer(MAIN_ID, 'show', { pathArg: 'design/notes.kg-only.md' });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.ok, false);
    assert.equal(missing.json.error.code, 'not_found');
  });

  test('a per-graph route rejects an argument that resolves to another graph, naming both, and the project-level route follows the argument to its graph', async () => {
    const own = await asBearer(NOTES_ID, 'show', { pathArg: `aperas://${NOTES_ID}/design/x.md` });
    assert.equal(own.json.result['@id'], tm.notes.artifact, 'the address of the route\'s own graph is read');
    const viaMain = await asBearer(NOTES_ID, 'show', { pathArg: `aperas://${MAIN_ID}/design/x.md` });
    assert.equal(viaMain.status, 422, 'the address of another graph is a stray argument, the default graph too');
    assert.equal(viaMain.json.error.code, 'refused');
    assert.ok(viaMain.json.error.message.includes(JSON.stringify(MAIN_ID)) && viaMain.json.error.message.includes(JSON.stringify(NOTES_ID)), `the message names both graphs: ${viaMain.json.error.message}`);
    assert.match(viaMain.json.error.message, /Nothing was changed/);
    const other = await asBearer(MAIN_ID, 'show', { pathArg: `aperas://${NOTES_ID}/design/x.md` });
    assert.equal(other.status, 422);
    const byId = await asBearer(MAIN_ID, 'show', { pathArg: tm.notes.heading });
    assert.equal(byId.status, 422, 'the id of a node of another graph is a stray argument');
    assert.ok(byId.json.error.message.includes(JSON.stringify(NOTES_ID)) && byId.json.error.message.includes(JSON.stringify(MAIN_ID)));
    assert.equal((await asBearer(MAIN_ID, 'show', { pathArg: tm.main.heading })).status, 200, 'the id of a node of the route\'s own graph is read');
    const alias = await asBearer(MAIN_ID, 'show', { pathArg: '.threads/coder.md' });
    assert.equal(alias.status, 422, 'the alias .threads/ resolves to the threads graph: a stray argument');
    assert.match(alias.json.error.message, new RegExp(`resolves to the graph "threads\\.${PROJECT.replace('.', '\\.')}", and this route serves the graph ${JSON.stringify(MAIN_ID).replace('.', '\\.')} alone`));
    // the project-level twin follows the argument, whatever `graph` says
    const twin = (body: unknown): Promise<Answer> => send({ path: `${prefix}/show`, body, headers: bearer });
    assert.equal((await twin({ pathArg: `aperas://${NOTES_ID}/design/x.md` })).json.result['@id'], tm.notes.artifact, 'the address names its graph');
    assert.equal((await twin({ pathArg: `aperas://${NOTES_ID}/design/x.md`, graph: MAIN_ID })).json.result['@id'], tm.notes.artifact, 'a `graph` does not affect an argument that resolves by itself');
    assert.equal((await twin({ pathArg: tm.notes.heading, graph: MAIN_ID })).json.result['@id'], tm.notes.heading, 'nor does a node id');
    assert.equal((await twin({ pathArg: '.threads/coder.md', graph: NOTES_ID })).status, 404, 'nor does the alias: it reached the threads graph, which has no such document, and was not rejected as a stray');
  });

  test('the project-level twin of an operation: a bare path means the default graph with no `graph`, and the graph `graph` names with it; a graph the project lacks is 404, and the per-graph route takes no `graph`', async () => {
    const twin = (op: string, body: unknown): Promise<Answer> => send({ path: `${prefix}/${op}`, body, headers: bearer });
    assert.equal((await twin('show', { pathArg: 'design/x.md' })).json.result['@id'], tm.main.artifact, 'no graph: the default graph');
    assert.equal((await twin('show', { pathArg: 'design/x.md', graph: NOTES_ID })).json.result['@id'], tm.notes.artifact, 'graph: the notes graph');
    const tree = await twin('tree', { pathArg: 'design/x.md', graph: NOTES_ID });
    assert.equal(tree.json.result.address, `aperas://${NOTES_ID}/design/x.md`);
    const unknown = await twin('show', { pathArg: 'design/x.md', graph: 'nowhere.kg' });
    assert.equal(unknown.status, 404, JSON.stringify(unknown.json));
    assert.equal(unknown.json.error.code, 'not_found');
    assert.match(unknown.json.error.message, /"nowhere\.kg" was not found/);
    const perGraph = await asBearer(NOTES_ID, 'show', { pathArg: 'design/x.md', graph: MAIN_ID });
    assert.equal(perGraph.status, 400, 'the route names the graph already');
    assert.match(perGraph.json.error.message, /no field "graph"/);
  });

  test('the files operations act on the graph the route names, each against the files folder of that graph: a path is relative to it, a no-path track sweeps that graph alone, and the other graph is not touched', async () => {
    writeFileSync(join(tm.notesArtifacts, 'design', 'fresh.md'), '# Fresh\n\nOnly in the notes files folder.\n');
    const tracked = await asBearer(NOTES_ID, 'track', { paths: ['design/fresh.md'] });
    assert.equal(tracked.status, 200, JSON.stringify(tracked.json));
    assert.equal(tracked.json.result.trackedCount, 1);
    assert.equal((await asBearer(MAIN_ID, 'show', { pathArg: 'design/fresh.md' })).status, 404, 'the default graph has no such path');
    const ingested = await asBearer(NOTES_ID, 'ingest', { paths: ['design/fresh.md'] });
    assert.equal(ingested.status, 200, JSON.stringify(ingested.json));
    assert.deepEqual(ingested.json.result.ingested.map((r: { path: string }) => r.path), ['design/fresh.md']);
    const fresh = await asBearer(NOTES_ID, 'show', { pathArg: 'design/fresh.md/Fresh' });
    assert.equal(fresh.status, 200, JSON.stringify(fresh.json));
    const dry = await asBearer(NOTES_ID, 'project', { path: 'design/fresh.md', dryRun: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.json));
    assert.equal(dry.json.result.targetFile, join(tm.notesArtifacts, 'design', 'fresh.md'));
    assert.match(dry.json.result.markdown, /Only in the notes files folder/);
    const sweep = await asBearer(NOTES_ID, 'track', { paths: [] });
    assert.equal(sweep.status, 200, JSON.stringify(sweep.json));
    assert.deepEqual([...sweep.json.result.pendingRemovals].sort(), [`aperas://${NOTES_ID}/design/notes.kg-only.md`, `aperas://${NOTES_ID}/design/x.md`], 'the files of the notes folder are compared with the nodes of notes alone: the two it has no file for are held back, and the default graph\'s node is no part of it');
    const reverse = await asBearer(NOTES_ID, 'trackReverse', {});
    assert.equal(reverse.status, 200, JSON.stringify(reverse.json));
    assert.ok(!JSON.stringify(reverse.json.result).includes(MAIN_ID), 'it reports the notes graph alone');
  });

  test('flush takes an optional graph and writes that graph, a graph the project lacks is 404, and reload takes no graph (400)', async () => {
    assert.equal((await send({ path: `${prefix}/flush`, body: { graph: NOTES_ID }, headers: bearer })).status, 200);
    const reloadGraph = await send({ path: `${prefix}/reload`, body: { graph: NOTES_ID }, headers: bearer });
    assert.equal(reloadGraph.status, 400, 'reload takes no graph');
    const unknown = await send({ path: `${prefix}/flush`, body: { graph: 'nowhere.kg' }, headers: bearer });
    assert.equal(unknown.status, 404);
    assert.match(unknown.json.error.message, /"nowhere\.kg" was not found/);
  });

  test('the browser token reads and edits one node on the graph its route names, and the answer is the envelope; the edit is seen by the next read', async () => {
    const heading = await send({ path: onGraph(NOTES_ID, 'show'), body: { pathArg: 'design/x.md/Intro' }, headers: browser() });
    assert.equal(heading.status, 200, JSON.stringify(heading.json));
    assert.equal(heading.json.result['@id'], tm.notes.heading);
    const edited = await send({ path: onGraph(NOTES_ID, 'update'), body: { path: tm.notes.paragraph, markdown: 'Edited by the browser.' }, headers: browser() });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.equal(edited.json.ok, true);
    const read = await send({ path: onGraph(NOTES_ID, 'show'), body: { pathArg: tm.notes.paragraph }, headers: browser() });
    assert.equal(read.json.result.text, 'Edited by the browser.');
    const tree = await send({ path: onGraph(NOTES_ID, 'tree'), body: { pathArg: 'design/x.md', view: 'default' }, headers: browser() });
    assert.equal(tree.status, 200, JSON.stringify(tree.json));
    assert.ok(typeof tree.json.result === 'object' && !Array.isArray(tree.json.result), 'the render tree is a structure and not lines of text');
    const views = await send({ path: `${prefix}/views/list`, body: {}, headers: browser() });
    assert.equal(views.status, 200, JSON.stringify(views.json));
    assert.ok(Array.isArray(views.json.result.views));
  });

  test('the browser token is refused on a backend operation, on a field outside its entry and on a fixed field, with a valid token; the Bearer secret does all of them', async () => {
    const flush = await send({ path: `${prefix}/flush`, body: {}, headers: browser() });
    assert.equal(flush.status, 403);
    assert.equal(flush.json.error.code, 'forbidden');
    for (const body of [{ path: tm.notes.paragraph, markdown: 'x', textOnly: false }, { path: tm.notes.paragraph, markdown: 'x', base: 'design' }]) {
      const a = await send({ path: onGraph(NOTES_ID, 'update'), body, headers: browser() });
      assert.equal(a.status, 403, JSON.stringify(body));
    }
    const remove = await send({ path: onGraph(NOTES_ID, 'remove'), body: { path: tm.notes.paragraph }, headers: browser() });
    assert.equal(remove.status, 403);
    const still = await asBearer(NOTES_ID, 'show', { pathArg: tm.notes.paragraph });
    assert.equal(still.json.result.text, 'Edited by the browser.', 'nothing was changed by the refused calls');
    const ok = await send({ path: `${prefix}/flush`, body: {}, headers: bearer });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.result, { clobbered: false });
    const ping = await send({ path: `${prefix}/ping`, body: {}, headers: bearer });
    assert.equal(ping.json.result.pong, true);
    assert.equal(ping.json.result.projectId, PROJECT);
  });

  test('a call with no credential or a wrong one is 401, a wrong Host is 400, a wrong Origin is 403, and another project id is 404 project_mismatch', async () => {
    assert.equal((await send({ path: `${prefix}/ping`, body: {} })).status, 401);
    assert.equal((await send({ path: `${prefix}/ping`, body: {}, headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await send({ path: `${prefix}/ping`, body: {}, headers: { 'x-aperas-token': 'wrong' } })).status, 401);
    const host = await send({ path: `${prefix}/ping`, body: {}, headers: { ...browser(), host: 'evil.example' } });
    assert.equal(host.status, 400);
    const origin = await send({ path: `${prefix}/ping`, body: {}, headers: { ...browser(), origin: 'http://evil.example' } });
    assert.equal(origin.status, 403);
    assert.equal((await send({ path: onGraph(NOTES_ID, 'show'), body: { pathArg: tm.notes.paragraph }, headers: { ...browser(), origin: `http://127.0.0.1:${iso.port}` } })).status, 200);
    assert.equal((await send({ path: `${prefix}/ping`, body: {}, headers: { ...bearer, host: 'evil.example', origin: 'http://evil.example' } })).status, 200, 'a Bearer call skips the Host and Origin checks');
    const mismatch = await send({ path: '/v1/projects/other.test/ping', body: {}, headers: bearer });
    assert.equal(mismatch.status, 404);
    assert.equal(mismatch.json.error.code, 'project_mismatch');
    const get = await send({ path: `${prefix}/tree`, method: 'GET', headers: bearer });
    assert.equal(get.status, 405);
    assert.equal(get.json.error.code, 'method_not_allowed');
  });

  test('a body over the limit of the config is 413 before the operation runs, and the service answers the next call', async () => {
    const big = await send({ path: onGraph(NOTES_ID, 'update'), body: { path: tm.notes.paragraph, markdown: 'x'.repeat(8_000) }, headers: bearer });
    assert.equal(big.status, 413);
    assert.equal(big.json.error.code, 'too_large');
    const after = await asBearer(NOTES_ID, 'show', { pathArg: tm.notes.paragraph });
    assert.equal(after.json.result.text, 'Edited by the browser.');
  });

  test('a body that is announced and then stalls is closed 408 by the timeout of the config, and holds neither the queue nor the next call', async () => {
    const sock = connect({ host: '127.0.0.1', port: iso.port });
    let received = '';
    sock.on('data', (c) => { received += c.toString('utf-8'); });
    const closed = new Promise<void>((resolve) => sock.on('close', () => resolve()));
    sock.write(`POST ${prefix}/ping HTTP/1.1\r\nhost: 127.0.0.1:${iso.port}\r\nauthorization: Bearer ${SECRET}\r\ncontent-type: application/json\r\ncontent-length: 50\r\n\r\n{"a":`);
    const began = Date.now();
    const during = await asBearer(NOTES_ID, 'show', { pathArg: tm.notes.paragraph });
    assert.equal(during.status, 200, 'the stalled body is not in the queue: the next call is answered at once');
    assert.ok(Date.now() - began < 500, 'and before the timeout');
    await Promise.race([closed, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the stalled connection was not closed in 5 s')), 5000).unref())]);
    assert.ok(Date.now() - began >= 500, 'the timeout is the 0.6 s of the config');
    assert.match(received, /^HTTP\/1\.1 408 /);
    assert.match(received, /"code":"bad_request"/);
    assert.equal((await asBearer(NOTES_ID, 'show', { pathArg: tm.notes.paragraph })).status, 200);
  });

  test('a write carries the write-side check to the caller: the link a removal breaks is in the result of the call, and an operation that fails is the envelope of an error', async () => {
    const bad = await asBearer(NOTES_ID, 'update', { path: tm.notes.paragraph });
    assert.equal(bad.status, 400, 'markdown is required');
    const miss = await asBearer(NOTES_ID, 'update', { path: 'design/ghost.md/Intro', markdown: 'x' });
    assert.equal(miss.status, 404);
    assert.deepEqual(Object.keys(miss.json).sort(), ['error', 'ok']);
    const dangling = await asBearer(NOTES_ID, 'update', { path: tm.notes.paragraph, markdown: 'See [gone](aperas://id/BlockNode:00000000000ZZ).' });
    assert.equal(dangling.status, 422, 'a link that points nowhere is refused at the write');
    assert.equal(dangling.json.error.code, 'refused');
    // a block that cites another, then the cited block removed: the removal breaks the link, and the caller is told in the same answer
    const cites = await asBearer(NOTES_ID, 'update', { path: tm.notes.paragraph, markdown: `See [the intro](aperas://id/${tm.notes.only}).` });
    assert.equal(cites.status, 200, JSON.stringify(cites.json));
    const removed = await asBearer(NOTES_ID, 'remove', { path: tm.notes.only! });
    assert.equal(removed.status, 200, JSON.stringify(removed.json));
    assert.ok(Array.isArray(removed.json.result.linkBreakage) && removed.json.result.linkBreakage.length > 0, JSON.stringify(removed.json.result));
  });

  test('the unix socket serves HTTP with no credential and the backend scope, and the NDJSON of the Node CLI on the same socket', async () => {
    const ping = await send({ path: `${prefix}/ping`, body: {}, socket: true });
    assert.equal(ping.status, 200, JSON.stringify(ping.json));
    assert.equal(ping.json.result.projectId, PROJECT);
    const flush = await send({ path: `${prefix}/flush`, body: { clobber: false }, socket: true });
    assert.equal(flush.status, 200, 'the socket holds the backend scope');
    const notes = await send({ path: onGraph(NOTES_ID, 'show'), body: { pathArg: 'design/x.md' }, socket: true });
    assert.equal(notes.json.result['@id'], tm.notes.artifact);
    const refused = await send({ path: '/api/graph', method: 'GET', socket: true });
    assert.equal(refused.status, 404, 'the socket has no /api routes');
    const nd = await rawRequest({ op: 'ping' });
    assert.ok(nd.ok && (nd.result as PingResult).pong === true, 'NDJSON still answers on the socket');
    const shown = await rawRequest({ op: 'show', pathArg: 'design/x.md', reload: false });
    assert.ok(shown.ok && (shown.result as { '@id': string })['@id'] === tm.main.artifact, 'and a path is the default graph\'s there');
  });

  test('GET ping answers the identity with no parameters, as POST ping does; a browser token and a wrong method are refused', async () => {
    const get = await send({ path: `${prefix}/ping`, method: 'GET', headers: bearer });
    const post = await send({ path: `${prefix}/ping`, body: {}, headers: bearer });
    assert.equal(get.status, 200, JSON.stringify(get.json));
    assert.deepEqual(get.json.result, post.json.result, 'the same identity');
    assert.deepEqual([get.json.result.pong, get.json.result.projectId, get.json.result.protocol], [true, PROJECT, PROTOCOL]);
    assert.equal(PROTOCOL, 5);
    assert.equal((await send({ path: `${prefix}/ping`, method: 'GET', socket: true })).status, 200, 'the socket holds the backend scope');
    assert.equal((await send({ path: `${prefix}/ping`, method: 'GET', headers: browser() })).status, 403);
    assert.equal((await send({ path: `${prefix}/ping`, method: 'GET' })).status, 401);
  });

  test('POST handshake answers ready for a client of this project and protocol, and refused with its kind and the reason of clientRefusal for another protocol, shape, operation list or project', async () => {
    const mine = clientIdentity();
    const shake = (body: unknown, headers: Record<string, string> = bearer): Promise<Answer> => send({ path: `${prefix}/handshake`, body, headers });
    const ready = await shake(mine);
    assert.equal(ready.status, 200, JSON.stringify(ready.json));
    assert.deepEqual(ready.json, { ok: true, result: { status: 'ready' } });
    const stale = await shake({ ...mine, protocol: PROTOCOL - 1 });
    assert.deepEqual([stale.status, stale.json.result.status, stale.json.result.kind], [200, 'refused', 'stale']);
    assert.match(stale.json.result.reason, new RegExp(`the caller speaks protocol ${PROTOCOL - 1} and this service protocol ${PROTOCOL}; restart the service from the caller's code: aperas service restart`));
    const shape = await shake({ ...mine, storedShape: mine.storedShape + 1 });
    assert.deepEqual([shape.json.result.status, shape.json.result.kind], ['refused', 'stale']);
    assert.match(shape.json.result.reason, /the caller stores shape/);
    const ops = await shake({ ...mine, ops: SERVICE_OPS.filter((o) => o !== 'perf') });
    assert.deepEqual([ops.json.result.status, ops.json.result.kind], ['refused', 'stale']);
    assert.match(ops.json.result.reason, /the operations differ: only this service has perf/);
    const project = await shake({ ...mine, projectId: 'other.test' });
    assert.deepEqual([project.json.result.status, project.json.result.kind], ['refused', 'other']);
    assert.match(project.json.result.reason, /the project ids differ: the service is project scratch\.test, the caller is project other\.test/);
    const pairs = await shake({ ...mine, pairs: mine.pairs.slice(1) });
    assert.deepEqual([pairs.json.result.status, pairs.json.result.kind], ['refused', 'other']);
    assert.match(pairs.json.result.reason, /has other graphs: only the service has/);
    // the body, the method and the scope
    assert.deepEqual([(await shake({ projectId: 'x' })).status, (await shake({ ...mine, extra: 1 })).status, (await shake({ ...mine, protocol: '5' })).status], [400, 400, 400]);
    assert.equal((await send({ path: `${prefix}/handshake`, method: 'GET', headers: bearer })).status, 405);
    assert.equal((await shake(mine, browser())).status, 403);
    assert.equal((await send({ path: `${prefix}/handshake`, body: mine })).status, 401);
    assert.equal((await send({ path: `${prefix}/handshake`, body: mine, socket: true })).json.result.status, 'ready', 'and on the socket');
  });

  test('the project-level track and ingest with no path and no graph sweep every graph that has a files folder and answer once with the sums; with a graph, that graph alone', async () => {
    const sweep = async (op: 'track' | 'ingest', graph?: string): Promise<any> => {
      const answer = await send({ path: `${prefix}/${op}`, body: { paths: [], ...(graph === undefined ? {} : { graph }) }, headers: bearer });
      assert.equal(answer.status, 200, `${op} ${graph}: ${JSON.stringify(answer.json)}`);
      return answer.json.result;
    };
    for (const op of ['track', 'ingest'] as const) { for (const g of [MAIN_ID, NOTES_ID, undefined]) await sweep(op, g); } // the first pass settles what a sweep changes, so that the second is the same whatever the graph
    const main = await sweep('track', MAIN_ID);
    const notes = await sweep('track', NOTES_ID);
    const all = await sweep('track');
    assert.equal(all.trackedCount, main.trackedCount + notes.trackedCount);
    assert.equal(all.skippedCount, main.skippedCount + notes.skippedCount);
    assert.equal(all.renamed, main.renamed + notes.renamed);
    assert.equal(all.removed, main.removed + notes.removed);
    assert.deepEqual([...all.pendingRemovals].sort(), [...main.pendingRemovals, ...notes.pendingRemovals].sort(), 'the lists of the graphs are one list');
    assert.ok(notes.pendingRemovals.length > 0 && all.pendingRemovals.length > notes.pendingRemovals.length, 'both graphs have a file less than they have nodes');
    const ingestMain = await sweep('ingest', MAIN_ID);
    const ingestAll = await sweep('ingest');
    assert.ok(Array.isArray(ingestAll.ingested) && Array.isArray(ingestMain.ingested));
    assert.ok(ingestAll.folderCount >= ingestMain.folderCount, 'the folders of every graph are rebuilt in one answer');
  });

  test('flush and reload are fields of the request on the routes of both kinds: flush writes the graph at once, reload reads from the mirrors first, and an operation without one has no such field (400)', async () => {
    const notesBlocks = join(tm.root, 'Notes', 'Apeiron', 'BlockNode.jsonld');
    const onDisk = (): string => readFileSync(notesBlocks, 'utf-8');
    const edit = (text: string, extra: Record<string, unknown>, twin: boolean): Promise<Answer> => (twin
      ? send({ path: `${prefix}/update`, body: { path: tm.notes.paragraph, markdown: text, graph: NOTES_ID, ...extra }, headers: bearer })
      : asBearer(NOTES_ID, 'update', { path: tm.notes.paragraph, markdown: text, ...extra }));
    assert.equal((await edit('Held in memory only, field-less.', {}, true)).status, 200);
    assert.ok(!onDisk().includes('Held in memory only, field-less.'), 'with no flush the write waits for the timer');
    assert.equal((await edit('Flushed by the field, project route.', { flush: true }, true)).status, 200);
    assert.ok(onDisk().includes('Flushed by the field, project route.'), 'flush: true on the project-level route wrote the graph before the answer');
    assert.equal((await edit('Flushed by the field, graph route.', { flush: true }, false)).status, 200);
    assert.ok(onDisk().includes('Flushed by the field, graph route.'), 'and on the per-graph route');
    const reloads = (): number => serviceLog(iso).filter((l) => l.includes('Reloaded ')).length;
    const before = reloads();
    assert.equal((await send({ path: `${prefix}/show`, body: { pathArg: 'design/x.md', graph: NOTES_ID, reload: true }, headers: bearer })).status, 200);
    assert.equal(reloads(), before + 1, 'reload: true read the graphs again before the read');
    assert.equal((await asBearer(NOTES_ID, 'show', { pathArg: 'design/x.md', reload: true })).status, 200);
    assert.equal(reloads(), before + 2);
    assert.equal((await asBearer(NOTES_ID, 'show', { pathArg: 'design/x.md' })).status, 200);
    assert.equal(reloads(), before + 2, 'no field, no reload');
    const flushOnRead = await send({ path: `${prefix}/show`, body: { pathArg: 'design/x.md', flush: true }, headers: bearer });
    assert.deepEqual([flushOnRead.status, flushOnRead.json.error.code], [400, 'bad_request']);
    assert.match(flushOnRead.json.error.message, /show has no field "flush"/);
    assert.equal((await send({ path: `${prefix}/update`, body: { path: tm.notes.paragraph, markdown: 'x', flush: true }, headers: browser() })).status, 403, 'the browser token cannot send either field');
  });

  test('the socket takes the field graph as the project-level route does: a bare path means that graph, an address or an id names its own, a graph the project lacks is refused, and no graph is the default graph', async () => {
    const shown = async (req: object): Promise<any> => rawRequest({ op: 'show', reload: false, ...req } as never);
    const inNotes = await shown({ pathArg: 'design/x.md', graph: NOTES_ID });
    assert.ok(inNotes.ok && inNotes.result['@id'] === tm.notes.artifact, JSON.stringify(inNotes));
    const none = await shown({ pathArg: 'design/x.md' });
    assert.ok(none.ok && none.result['@id'] === tm.main.artifact, 'no graph: the default graph');
    const byAddress = await shown({ pathArg: `aperas://${MAIN_ID}/design/x.md`, graph: NOTES_ID });
    assert.ok(byAddress.ok && byAddress.result['@id'] === tm.main.artifact, 'an address names its graph, whatever graph says');
    const byId = await shown({ pathArg: tm.main.heading, graph: NOTES_ID });
    assert.ok(byId.ok && byId.result['@id'] === tm.main.heading, 'a node id too');
    const lacking = await shown({ pathArg: 'design/x.md', graph: 'nowhere.kg' });
    assert.ok(!lacking.ok && /"nowhere\.kg" was not found in this project/.test(lacking.error), JSON.stringify(lacking));
    const sweep = await rawRequest({ op: 'track', paths: [], flush: false, reload: false, force: false, graph: NOTES_ID } as never);
    assert.ok(sweep.ok, JSON.stringify(sweep));
    assert.ok(((sweep as { result: { pendingRemovals: string[] } }).result.pendingRemovals).every((p) => p.startsWith(`aperas://${NOTES_ID}/`)), 'a sweep with a graph covers that graph alone');
  });

  test('a step of a batch is held to the graph of its route as a call is: an argument that resolves to another graph fails it, naming both graphs, and what ran before stays', async () => {
    const answer = await send({ path: `${prefix}/graphs/${MAIN_ID}/batch`, body: { ops: [{ op: 'show', pathArg: 'design/x.md' }, { op: 'show', pathArg: `aperas://${NOTES_ID}/design/x.md` }] }, headers: bearer });
    assert.equal(answer.status, 422, JSON.stringify(answer.json));
    assert.equal(answer.json.error.index, 1);
    assert.equal(answer.json.error.completed.length, 1);
    assert.ok(answer.json.error.message.includes(JSON.stringify(NOTES_ID)) && answer.json.error.message.includes(JSON.stringify(MAIN_ID)));
  });

  test('the verbs of the Node CLI take --graph: show and tree read that graph, an address in the arguments is no conflict, flush limits itself to it, and a graph the project lacks is refused', async () => {
    const run = async (verb: string, args: string[]): Promise<{ out: string; error?: string }> => {
      const { main } = await import(`../../kg${verb[0]!.toUpperCase()}${verb.slice(1)}`) as { main: () => Promise<void> };
      const argv = process.argv;
      const log = console.log;
      const lines: string[] = [];
      process.argv = [argv[0]!, argv[1]!, ...args];
      console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
      try { await main(); return { out: lines.join('\n') }; } catch (err: any) { return { out: lines.join('\n'), error: err.message }; } finally { process.argv = argv; console.log = log; }
    };
    const idOf = (out: string): string => JSON.parse(out)['@id'];
    assert.equal(idOf((await run('show', ['design/x.md'])).out), tm.main.artifact, 'no flag: the default graph');
    assert.equal(idOf((await run('show', ['design/x.md', '--graph', NOTES_ID])).out), tm.notes.artifact, '--graph <id>');
    assert.equal(idOf((await run('show', [`--graph=${NOTES_ID}`, 'design/x.md'])).out), tm.notes.artifact, '--graph=<id>, before the path');
    assert.equal(idOf((await run('show', [`aperas://${MAIN_ID}/design/x.md`, '--graph', NOTES_ID])).out), tm.main.artifact, 'an address is no conflict with the flag: it names its graph');
    assert.equal(idOf((await run('show', [tm.main.heading, '--graph', NOTES_ID])).out), tm.main.heading, 'nor is a node id');
    assert.equal((await run('tree', ['design/x.md', '--graph', NOTES_ID])).out.split('\n')[0], `aperas://${NOTES_ID}/design/x.md`);
    const lacking = await run('show', ['design/x.md', '--graph', 'nowhere.kg']);
    assert.match(lacking.error ?? '', /"nowhere\.kg" was not found in this project/);
    assert.match((await run('show', ['design/x.md', '--graph'])).error ?? '', /'--graph' needs the id of a graph/);
    assert.match((await run('flush', ['--graph', NOTES_ID])).out, /Flushed/);
    assert.match((await run('flush', ['--graph', 'nowhere.kg'])).error ?? '', /"nowhere\.kg" was not found in this project/);
  });

  test('a connection of the socket kept alive serves several HTTP calls, in order', async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const answers: Answer[] = [];
      for (let i = 0; i < 3; i++) answers.push(await send({ path: `${prefix}/ping`, body: {}, socket: true, agent }));
      assert.deepEqual(answers.map((a) => a.status), [200, 200, 200]);
    } finally { agent.destroy(); }
  });

  test('settings, on the socket and on TCP: read, set and unset through the file beside the config, the backend scope only, and a set applies at the next reload', async () => {
    const settingsPath = `${prefix}/settings`;
    const configBefore = readFileSync(join(tm.root, 'aperas.config.json'), 'utf-8');
    const perfDetail = async (): Promise<boolean> => (await send({ path: `${prefix}/perf`, body: {}, socket: true })).json.result.detail;
    const read = await send({ path: settingsPath, headers: bearer });
    assert.equal(read.status, 200, JSON.stringify(read.json));
    assert.deepEqual([read.json.result.settings.search.via, read.json.result.settings.perfLog.settable, read.json.result.settings.httpSecret.isSet, 'value' in read.json.result.settings.httpSecret], ['default', true, true, false]);
    assert.ok(!JSON.stringify(read.json).includes(SECRET), 'the secret is not in the answer');
    const onSocket = await send({ path: settingsPath, socket: true });
    assert.deepEqual(onSocket.json.result.settings.search, read.json.result.settings.search, 'the socket reads what TCP reads');
    assert.equal((await send({ path: settingsPath, headers: browser() })).status, 403, 'the browser token does not hold it');
    assert.equal((await send({ path: settingsPath })).status, 401, 'no credential is refused');
    assert.equal(await perfDetail(), false);
    const change = await send({ path: settingsPath, body: { set: { perfLog: true, tombstoneGraceSeconds: 3 } }, headers: bearer });
    assert.equal(change.status, 200, JSON.stringify(change.json));
    assert.deepEqual([change.json.result.applied, change.json.result.takesEffect, 'restart' in change.json.result], [false, 'start or reload', false]);
    assert.deepEqual(JSON.parse(readFileSync(join(tm.root, 'aperas.settings.json'), 'utf-8')), { perfLog: true, tombstoneGraceSeconds: 3 });
    assert.equal(readFileSync(join(tm.root, 'aperas.config.json'), 'utf-8'), configBefore, 'the hand-written config is as it was');
    assert.equal(await perfDetail(), false, 'the running service holds its value until a reload');
    const refused = await send({ path: settingsPath, body: { set: { search: 'fuzzy' } }, socket: true });
    assert.deepEqual([refused.status, refused.json.error.code], [400, 'bad_request']);
    assert.match(refused.json.error.message, /one of "off", "text", "vector", "hybrid"/);
    const embedding = await send({ path: settingsPath, body: { set: { embedding: 'x' } }, headers: bearer });
    assert.deepEqual([embedding.status, embedding.json.error.code], [422, 'refused']);
    const reloaded = await send({ path: `${prefix}/reload`, body: {}, headers: bearer });
    assert.equal(reloaded.status, 200, JSON.stringify(reloaded.json));
    assert.equal(await perfDetail(), true, 'the reload applied the value the file holds');
    const unset = await send({ path: settingsPath, body: { unset: ['perfLog', 'tombstoneGraceSeconds'] }, socket: true });
    assert.equal(unset.status, 200);
    assert.equal(unset.json.result.settings.perfLog.via, 'default');
    assert.equal((await send({ path: `${prefix}/reload`, body: {}, socket: true })).status, 200);
    assert.equal(await perfDetail(), false);
  });

  test('search through /v1 answers the operation with its marked-up fields, on both transports and for each graph, and the browser token does not hold it', async () => {
    for (const [graph, how] of [[MAIN_ID, { headers: bearer }], [NOTES_ID, { socket: true }]] as const) {
      const a = await send({ path: onGraph(graph, 'search'), body: { query: 'hello', limit: 5, mode: 'text' }, ...how });
      assert.equal(a.status, 200, JSON.stringify(a.json));
      assert.deepEqual([a.json.ok, a.json.result.search, a.json.result.indexBuilt, a.json.result.moduleLoaded, a.json.result.hits], [true, 'off', false, false, []]);
      assert.match(a.json.result.notBuilt, /search is off in this project/);
    }
    const noQuery = await asBearer(MAIN_ID, 'search', { limit: 5 });
    assert.deepEqual([noQuery.status, noQuery.json.error.code], [400, 'bad_request']);
    const badMode = await asBearer(MAIN_ID, 'search', { query: 'x', mode: 'xml' });
    assert.equal(badMode.status, 400);
    const page = await send({ path: onGraph(MAIN_ID, 'search'), body: { query: 'hello' }, headers: browser() });
    assert.deepEqual([page.status, page.json.error.code], [403, 'forbidden']);
  });

  test('batch on a real service: the operations run in order on the graph the route names, a failure stops it and keeps what was done, one flush ends it, and the browser token does not reach it', async () => {
    const flushes = async (): Promise<number> => (await send({ path: `${prefix}/perf`, body: {}, socket: true })).json.result.ops.flush?.n ?? 0;
    const before = await flushes();
    const ok = await send({
      path: onGraph(NOTES_ID, 'batch'), headers: bearer,
      body: { ops: [{ op: 'update', path: tm.notes.paragraph, markdown: 'First of the batch.' }, { op: 'show', pathArg: tm.notes.paragraph }, { op: 'update', path: tm.notes.paragraph, markdown: 'Second of the batch.' }, { op: 'show', pathArg: tm.notes.paragraph }] },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const results = ok.json.result.results;
    assert.deepEqual([results.length, results[1].text, results[3].text], [4, 'First of the batch.', 'Second of the batch.'], 'in order, each seeing what the one before wrote');
    assert.equal(await flushes(), before + 1, 'one flush for the whole batch, and none for each operation');
    assert.equal((await asBearer(MAIN_ID, 'show', { pathArg: tm.main.paragraph })).json.result.text, `Hello from ${MAIN_ID}.`, 'the other graph is as it was');

    const failing = await send({
      path: onGraph(NOTES_ID, 'batch'), socket: true,
      body: { ops: [{ op: 'update', path: tm.notes.paragraph, markdown: 'Kept.' }, { op: 'update', path: 'design/ghost.md/Intro', markdown: 'x' }, { op: 'update', path: tm.notes.paragraph, markdown: 'Never run.' }] },
    });
    assert.deepEqual([failing.status, failing.json.ok, failing.json.error.code, failing.json.error.index, failing.json.error.flushed, failing.json.error.completed.length], [404, false, 'not_found', 1, true, 1]);
    assert.equal((await asBearer(NOTES_ID, 'show', { pathArg: tm.notes.paragraph })).json.result.text, 'Kept.', 'not atomic: the first stays, the third never ran');
    assert.equal(await flushes(), before + 2);

    const page = await send({ path: onGraph(NOTES_ID, 'batch'), body: { ops: [{ op: 'update', path: tm.notes.paragraph, markdown: 'By the page.' }] }, headers: browser() });
    assert.deepEqual([page.status, page.json.error.code], [403, 'forbidden']);
    assert.equal((await asBearer(NOTES_ID, 'show', { pathArg: tm.notes.paragraph })).json.result.text, 'Kept.', 'the page changed nothing through it');
    const malformed = await asBearer(NOTES_ID, 'batch', { ops: [{ op: 'update', path: tm.notes.paragraph, markdown: 'No.' }, { op: 'reload' }] });
    assert.deepEqual([malformed.status, malformed.json.error.index], [400, 1]);
    assert.equal((await asBearer(NOTES_ID, 'show', { pathArg: tm.notes.paragraph })).json.result.text, 'Kept.', 'a malformed batch ran nothing');
  });

  test('the field format of tree goes with render: without it the call is 400 on the backend scope, and on the browser\'s it is 403 either way; the structured render needs no field', async () => {
    const backend = await asBearer(MAIN_ID, 'tree', { pathArg: 'design/x.md', format: 'render-tree' });
    assert.deepEqual([backend.status, backend.json.error.code], [400, 'bad_request']);
    assert.match(backend.json.error.message, /The field "format" of tree .* goes with "render": true/);
    const page = await send({ path: onGraph(MAIN_ID, 'tree'), body: { pathArg: 'design/x.md', format: 'render-tree' }, headers: browser() });
    assert.deepEqual([page.status, page.json.error.code], [403, 'forbidden']);
    const without = await send({ path: onGraph(MAIN_ID, 'tree'), body: { pathArg: 'design/x.md' }, headers: browser() });
    assert.equal(without.status, 200);
    assert.equal(without.json.result.tree.id, tm.main.artifact, 'the page reads the render of a view without asking for a format');
  });

  test('the calls of the page, with the token alone: the views, a tree, a fold, a zoom, a show, the backlinks and a text update, and no /api/* route', async () => {
    const views = await send({ path: `${prefix}/views/list`, body: {}, headers: browser() });
    assert.equal(views.status, 200, JSON.stringify(views.json));
    assert.ok(Array.isArray(views.json.result.views));
    const tree = await send({ path: onGraph(MAIN_ID, 'tree'), body: { pathArg: 'design/x.md', view: 'default' }, headers: browser() });
    assert.equal(tree.json.result.tree.id, tm.main.artifact);
    const preview = await send({ path: onGraph(MAIN_ID, 'tree'), body: { pathArg: tm.main.artifact, view: 'default', maxDepth: 0 }, headers: browser() });
    assert.equal(preview.status, 200, 'a link popover reads one node at depth 0');
    for (const op of ['unfold', 'fold', 'zoom']) {
      const done = await send({ path: onGraph(MAIN_ID, op), body: { ref: tm.main.artifact, view: 'default' }, headers: browser() });
      assert.equal(done.status, 200, `${op}: ${JSON.stringify(done.json)}`);
    }
    const shown = await send({ path: onGraph(MAIN_ID, 'show'), body: { pathArg: tm.main.artifact }, headers: browser() });
    assert.equal(shown.json.result['@id'], tm.main.artifact);
    const back = await send({ path: onGraph(MAIN_ID, 'backlinks'), body: { pathArg: tm.main.artifact }, headers: browser() });
    assert.ok(Array.isArray(back.json.result), 'the backlinks are the list of entries');
    const old = await send({ path: '/api/graph', method: 'GET', headers: browser() });
    assert.equal(old.status, 404, 'the routes of /api are gone');
    assert.equal((await send({ path: '/api/graph', method: 'GET' })).status, 404);
  });
});
