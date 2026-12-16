// The webapp's own client (`packages/web/src/apiFetch.ts`) against a real service: the page sends every call to the project-level route, so a link into a document of another graph than the default one (the alias
// `.threads/`, the id of a thread node) is followed to its graph and is not rejected as a stray argument. The client code itself is imported and run here with a stubbed `window` and a `fetch` that adds the origin
// of the scratch service; the page's token alone is the credential. The web package has no test runner of its own (it is a build with `vite`); its client is tested here, with the service it talks to.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { MAIN_ID, makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';
import { getTokenPath } from '../../service/serviceLock';
import { callApi, routeUrl } from '../../../../web/src/apiFetch.ts';
import { BROWSER_SCOPE, PROJECT_TWINS, ROUTES } from '../../service/httpApi';

const SECRET = 'a-secret-for-the-test-only';
const PROJECT = 'scratch.test';

describe('the web client follows a link into a document of another graph', () => {
  let tm: TwoMirrors;
  let iso: ServiceIsolation<TwoMirrors>;
  let saved: string | undefined;
  let token = '';
  const realFetch = globalThis.fetch;

  const bearer = (op: string, body: unknown): Promise<any> => new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest({ host: '127.0.0.1', port: iso.port, path: `/v1/projects/${PROJECT}/${op}`, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: `Bearer ${SECRET}` } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8'))));
    });
    req.on('error', reject);
    req.end(payload);
  });

  before(async () => {
    tm = makeTwoMirrors({ extra: { httpSecret: SECRET } });
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    iso = await isolateService(tm);
    await startService(iso);
    token = readFileSync(getTokenPath(), 'utf-8').trim();
    // A thread document: its holders, its file, then the ingest by the alias.
    assert.equal((await bearer('resolve', { paths: ['.threads/t.md'], createHolder: true })).ok, true);
    mkdirSync(join(tm.root, '.threads', 'artifacts'), { recursive: true });
    writeFileSync(join(tm.root, '.threads', 'artifacts', 't.md'), '# T\n\nA thread paragraph.\n', 'utf-8');
    const ingested = await bearer('ingest', { paths: ['.threads/t.md'], track: true });
    assert.equal(ingested.ok, true, JSON.stringify(ingested));
    (globalThis as any).window = { __APERAS__: { projectId: PROJECT, graphId: MAIN_ID, name: 'Scratch', token } };
    globalThis.fetch = ((url: string, init?: RequestInit) => realFetch(`http://127.0.0.1:${iso.port}${url}`, init)) as typeof fetch;
  });
  after(async () => {
    globalThis.fetch = realFetch;
    delete (globalThis as any).window;
    try { await stopService(iso); } finally {
      if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { tm.cleanup(); }
    }
  });

  test('the client sends every call to the project-level route', () => {
    const info = { projectId: PROJECT, graphId: MAIN_ID, name: 'x', token: 't' };
    assert.equal(routeUrl(info, 'show'), `/v1/projects/${PROJECT}/show`);
    assert.equal(routeUrl(info, 'views/list'), `/v1/projects/${PROJECT}/views/list`);
  });

  test('a link into a thread document, by the alias and by node id, is read, folded and previewed by the page\'s client with the token alone', async () => {
    const byAlias = await callApi<any>('tree', { pathArg: '.threads/t.md', view: 'default' });
    assert.ok(byAlias.tree.id, 'the page reads the thread document by the alias');
    const threadId: string = byAlias.tree.id;
    const shown = await callApi<any>('show', { pathArg: threadId });
    assert.equal(shown['@id'], threadId, 'the node id of the threads graph is followed to its graph');
    const preview = await callApi<any>('tree', { pathArg: threadId, view: 'default', maxDepth: 0 });
    assert.equal(preview.tree.id, threadId);
    assert.ok(Array.isArray(await callApi<any>('backlinks', { pathArg: threadId })));
    await callApi('unfold', { ref: threadId, view: 'default' });
    await callApi('zoom', { ref: threadId, view: 'default' });
    assert.ok((await callApi<any>('views/list', {})).views);
    // the default graph is still the one a bare path means
    assert.equal((await callApi<any>('show', { pathArg: 'design/x.md' }))['@id'], tm.main.artifact);
  });

  test('the same call on the per-graph route of the default graph is the stray argument the old client met', async () => {
    const res = await realFetch(`http://127.0.0.1:${iso.port}/v1/projects/${PROJECT}/graphs/${MAIN_ID}/show`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aperas-token': token }, body: JSON.stringify({ pathArg: '.threads/t.md' }) });
    assert.equal(res.status, 422);
  });

  test('the browser scope holds the twins by operation and no more: the same eight operations, and the field graph is not one the browser may send', async () => {
    const ops = Object.keys(BROWSER_SCOPE).sort();
    assert.deepEqual(ops, ['backlinks', 'fold', 'profileListView', 'show', 'tree', 'unfold', 'update', 'zoom']);
    for (const op of ops) {
      assert.ok(PROJECT_TWINS.some((t) => t.op === op) || ROUTES.some((r) => r.op === op && r.level === 'project'), `${op} has a project-level route`);
      assert.ok(!BROWSER_SCOPE[op as keyof typeof BROWSER_SCOPE]!.allowed.includes('graph'), `${op} takes no graph from the browser`);
    }
    await assert.rejects(callApi('show', { pathArg: 'design/x.md', graph: MAIN_ID }), /cannot send the field "graph"/);
    const refused = await realFetch(`http://127.0.0.1:${iso.port}/v1/projects/${PROJECT}/remove`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aperas-token': token }, body: JSON.stringify({ path: tm.main.paragraph }) });
    assert.equal(refused.status, 403, 'a project-level twin of an operation outside the scope is refused too');
  });
});
