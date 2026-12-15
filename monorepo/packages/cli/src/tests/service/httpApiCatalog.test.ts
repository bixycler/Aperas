// The catalog of graphs of the HTTP API v1 on a real service (step 4b; design/packaging.md, "Catalog", "The handshake over the catalog", "Dropping a graph"): a project of two content mirrors, a service with a secret, the calls as the backend scope.
// A graph is made through the API and is then served, locked and flushed with no restart, the handshake of the Node CLI holds over the union of the config and the catalog (the socket answers a client that reads both files), the config file is never
// written, and the graph is still there after the service is stopped and started. A drop is refused with 409 `graph_in_use` while a view points into the graph and nothing changes; once the view is gone it drops, leaves its files, and the lock and
// the flush timer go. The graphs of the config and the project's own graphs are not dropped, an id that is taken or whose directory is there is a conflict, and the browser's token is refused.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { isolateService, leftoverProcesses, rawRequest, serviceLog, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { MAIN_ID, NOTES_ID, makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';
import { getTokenPath } from '../../service/serviceLock';
import { clientIdentity, pingIdentity } from '../../service/serviceClient';
import { identityDifference, sortedPairs } from '../../service/serviceProtocol';

const SECRET = 'a-secret-for-the-test-only';
const PROJECT = 'scratch.test';
const prefix = `/v1/projects/${PROJECT}`;
const WIKI = 'wiki.kg';

interface Answer { status: number; allow: string | undefined; json: any }

describe('the catalog of graphs on a service of two content mirrors', () => {
  let tm: TwoMirrors;
  let iso: ServiceIsolation<TwoMirrors>;
  let saved: string | undefined;
  const configBefore = (): string => readFileSync(tm.configPath, 'utf-8');
  let configText = '';

  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }): Promise<Answer> => new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const req = httpRequest({ host: '127.0.0.1', port: iso.port, path, method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, allow: res.headers.allow as string | undefined, json: JSON.parse(Buffer.concat(chunks).toString('utf-8')) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
  const list = async (): Promise<Array<{ graphId: string; default: boolean; source: string; apeiron: string; artifacts: string | null }>> => {
    const a = await send('GET', `${prefix}/graphs`);
    assert.equal(a.status, 200, JSON.stringify(a.json));
    return a.json.result.graphs;
  };
  const op = (graph: string, name: string, body: unknown): Promise<Answer> => send('POST', `${prefix}/graphs/${graph}/${name}`, body);
  const lastIntervals = (): string => serviceLog(iso).filter((l) => l.includes('Flush intervals:')).at(-1) ?? '';
  const wikiApeiron = (): string => join(tm.root, 'graphs', WIKI, 'Apeiron');

  before(async () => {
    tm = makeTwoMirrors({ extra: { httpSecret: SECRET } });
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    iso = await isolateService(tm);
    configText = configBefore(); // as the harness wrote it (its run directory and port)
    await startService(iso);
  });
  after(async () => {
    try { await stopService(iso); } finally {
      if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { tm.cleanup(); }
    }
  });

  test('the list is the config\'s graphs, the default one marked, each with its directories relative to the project', async () => {
    const graphs = await list();
    assert.deepEqual(graphs.map((g) => [g.graphId, g.default, g.source]), [[MAIN_ID, true, 'config'], [NOTES_ID, false, 'config']]);
    assert.deepEqual([graphs[1]!.apeiron, graphs[1]!.artifacts], ['Notes/Apeiron', 'Notes/artifacts']);
  });

  test('a graph made through the API is served, locked and flushed with no restart, and the handshake holds over the config and the catalog', async () => {
    const made = await send('POST', `${prefix}/graphs`, { graphId: WIKI });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    assert.deepEqual(made.json.result, { graphId: WIKI, default: false, source: 'catalog', apeiron: `graphs/${WIKI}/Apeiron`, artifacts: `graphs/${WIKI}/artifacts` });
    assert.deepEqual((await list()).map((g) => g.graphId), [MAIN_ID, NOTES_ID, WIKI]);

    assert.equal(configBefore(), configText, 'the config is not written');
    assert.deepEqual(JSON.parse(readFileSync(join(tm.root, 'aperas.catalog.json'), 'utf-8')), { graphs: [{ apeiron: `graphs/${WIKI}/Apeiron`, artifacts: `graphs/${WIKI}/artifacts` }] });
    assert.deepEqual(JSON.parse(readFileSync(join(wikiApeiron(), 'aperas.graph.json'), 'utf-8')), { graphId: WIKI, storedShape: 2 });
    assert.ok(existsSync(join(tm.root, 'graphs', WIKI, 'artifacts')));

    // locked: the lock beside the mirror says the run directory of this service
    const lock = JSON.parse(readFileSync(join(wikiApeiron(), '.state', 'service.lock'), 'utf-8'));
    assert.equal(lock.runDir, iso.runDir);
    // the timer: the log says the graph is flushed at an interval
    assert.match(lastIntervals(), new RegExp(`${WIKI.replace('.', '\\.')} 10000 ms`));

    // the handshake: a client that reads the config and the catalog is the same project as the service, over the socket and in the answer to ping
    const served = await pingIdentity();
    assert.ok(served, 'the service answers ping');
    assert.equal(identityDifference(served, clientIdentity(), { served: 'the service', other: 'this command' }), null);
    assert.equal(sortedPairs(served.pairs).length, 5, 'three content mirrors, the threads graph and the views graph');
    const viaSocket = await rawRequest({ op: 'ping' });
    assert.equal(viaSocket.ok, true, JSON.stringify(viaSocket));
  });

  test('a write on the new graph reaches its files, and a read of it answers', async () => {
    const written = await op(WIKI, 'resolve', { paths: ['design/x.md'], createHolder: true });
    assert.equal(written.status, 200, JSON.stringify(written.json));
    assert.equal((await send('POST', `${prefix}/flush`, {})).status, 200);
    assert.ok(readFileSync(join(wikiApeiron(), 'FolderNode.jsonld'), 'utf-8').length > 10, 'the folders were written to the new graph\'s file');
    const tree = await op(WIKI, 'tree', { pathArg: '.' });
    assert.equal(tree.status, 200, JSON.stringify(tree.json));
  });

  test('an id that is a graph already, an id that is no graph name and an id whose directory is there are refused, and nothing is made', async () => {
    const taken = await send('POST', `${prefix}/graphs`, { graphId: NOTES_ID });
    assert.deepEqual([taken.status, taken.json.error.code], [409, 'conflict']);
    const threads = await send('POST', `${prefix}/graphs`, { graphId: `threads.${PROJECT}` });
    assert.deepEqual([threads.status, threads.json.error.code], [409, 'conflict']);
    const bad = await send('POST', `${prefix}/graphs`, { graphId: 'Not A Name' });
    assert.deepEqual([bad.status, bad.json.error.code], [400, 'bad_request']);
    assert.equal(existsSync(join(tm.root, 'graphs', 'Not A Name')), false);
    assert.deepEqual((await list()).map((g) => g.graphId), [MAIN_ID, NOTES_ID, WIKI]);
  });

  test('the browser token is refused on the catalog, on each method', async () => {
    const token = readFileSync(getTokenPath(), 'utf-8').trim();
    const headers = { 'x-aperas-token': token };
    for (const [method, path, body] of [['GET', `${prefix}/graphs`, undefined], ['POST', `${prefix}/graphs`, { graphId: 'other.kg' }], ['DELETE', `${prefix}/graphs/${WIKI}`, undefined]] as const) {
      const a = await send(method, path, body, headers);
      assert.deepEqual([method, a.status, a.json.error.code], [method, 403, 'forbidden']);
    }
    assert.equal(existsSync(join(tm.root, 'graphs', 'other.kg')), false);
  });

  test('a graph of the config, the default graph and a project graph are not dropped, and a graph the project does not have is not found', async () => {
    for (const id of [NOTES_ID, MAIN_ID, `threads.${PROJECT}`, `views.${PROJECT}`]) {
      const a = await send('DELETE', `${prefix}/graphs/${id}`);
      assert.deepEqual([id, a.status, a.json.error.code], [id, 422, 'refused']);
    }
    const none = await send('DELETE', `${prefix}/graphs/none.kg`);
    assert.deepEqual([none.status, none.json.error.code], [404, 'not_found']);
    assert.deepEqual((await list()).map((g) => g.graphId), [MAIN_ID, NOTES_ID, WIKI]);
  });

  test('a graph a view points into is not dropped (409 graph_in_use) and nothing is changed; once the view is gone it is dropped, and no file, no lock and no timer is left of it but the files', async () => {
    const resolved = await op(WIKI, 'resolve', { paths: ['design/x.md'] });
    const id = JSON.stringify(resolved.json.result).match(/(?:Folder|Artifact)Node:[0-9A-Z]+/)![0];
    assert.equal((await send('POST', `${prefix}/profiles/create`, { handle: 'tester', kind: 'agent' })).status, 200);
    assert.equal((await send('POST', `${prefix}/views/create`, { name: 'pointing', profileHandle: 'tester' })).status, 200);
    const unfolded = await op(WIKI, 'unfold', { ref: id, view: 'pointing' });
    assert.equal(unfolded.status, 200, JSON.stringify(unfolded.json));

    const catalogBefore = readFileSync(join(tm.root, 'aperas.catalog.json'), 'utf-8');
    const refused = await send('DELETE', `${prefix}/graphs/${WIKI}`);
    assert.deepEqual([refused.status, refused.json.error.code], [409, 'graph_in_use'], JSON.stringify(refused.json));
    assert.match(refused.json.error.message, /Nothing was changed/);
    assert.equal(readFileSync(join(tm.root, 'aperas.catalog.json'), 'utf-8'), catalogBefore, 'the catalog is as it was');
    assert.deepEqual((await list()).map((g) => g.graphId), [MAIN_ID, NOTES_ID, WIKI]);
    assert.equal((await op(WIKI, 'tree', { pathArg: '.' })).status, 200, 'the graph still serves');
    assert.ok(existsSync(join(wikiApeiron(), '.state', 'service.lock')), 'and is still locked');

    assert.equal((await send('POST', `${prefix}/views/remove`, { name: 'pointing' })).status, 200);
    const dropped = await send('DELETE', `${prefix}/graphs/${WIKI}`);
    assert.equal(dropped.status, 200, JSON.stringify(dropped.json));
    assert.deepEqual(dropped.json.result, { graphId: WIKI, dropped: true, filesKept: true });
    assert.deepEqual((await list()).map((g) => g.graphId), [MAIN_ID, NOTES_ID]);
    assert.equal(existsSync(join(tm.root, 'aperas.catalog.json')), false, 'a catalog with no record is no file');
    assert.equal(existsSync(join(wikiApeiron(), '.state', 'service.lock')), false, 'the lock beside the mirror is gone');
    assert.deepEqual(readdirSync(wikiApeiron()).filter((f) => f.endsWith('.jsonld')).sort(), ['ArtifactNode.jsonld', 'BlockNode.jsonld', 'FolderNode.jsonld'], 'the files are kept');
    assert.ok(!lastIntervals().includes(WIKI), 'the timer of the graph is gone');
    assert.equal((await op(WIKI, 'tree', { pathArg: '.' })).status, 404, 'the route of the dropped graph is not found');
    const served = await pingIdentity();
    assert.equal(identityDifference(served!, clientIdentity(), { served: 'the service', other: 'this command' }), null, 'the handshake holds again over the config alone');
    assert.equal((await rawRequest({ op: 'ping' })).ok, true);
  });

  test('the files of a dropped graph are not taken up again: making the id again is a conflict while its directory is there', async () => {
    const again = await send('POST', `${prefix}/graphs`, { graphId: WIKI });
    assert.deepEqual([again.status, again.json.error.code], [409, 'conflict']);
    assert.match(again.json.error.message, /by hand/);
    assert.deepEqual((await list()).map((g) => g.graphId), [MAIN_ID, NOTES_ID]);
  });

  test('a graph made through the API is still there after the service is stopped and started, with the catalog read at the start', async () => {
    const made = await send('POST', `${prefix}/graphs`, { graphId: 'kept.kg' });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    await stopService(iso);
    await startService(iso);
    assert.deepEqual((await list()).map((g) => [g.graphId, g.source]), [[MAIN_ID, 'config'], [NOTES_ID, 'config'], ['kept.kg', 'catalog']]);
    const read = await op('kept.kg', 'resolve', { paths: ['design/x.md'], createHolder: true });
    assert.equal(read.status, 200, JSON.stringify(read.json));
    assert.equal(existsSync(join(tm.root, 'graphs', 'kept.kg', 'Apeiron', '.state', 'service.lock')), true);
  });
});
