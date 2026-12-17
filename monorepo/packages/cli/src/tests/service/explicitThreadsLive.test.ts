// An explicit threads graph on a real service: a project whose `graphs` holds a record with the id `threads.<projectId>` that puts the threads graph at `docs/graph/.threads` (the folder is not the default `.threads` beside the config).
// A file of its projection, named from the project root, is refused with the address that names it and the alias `.threads/`, the same message the unit test of `projectionRefusal` pins, here as the real service sends it over the socket.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';
import { getSocketPath } from '../../service/serviceLock';

const PROJECT = 'scratch.test';
const THREADS = `threads.${PROJECT}`;

describe('an explicit threads graph at docs/graph/.threads, on a real service', () => {
  let tm: TwoMirrors;
  let iso: ServiceIsolation<TwoMirrors>;
  let saved: string | undefined;

  const asCaller = (dir: string, op: string, body: unknown): Promise<{ status: number; json: any }> => new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest({ socketPath: getSocketPath(), path: `/v1/projects/${PROJECT}/${op}`, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'x-aperas-caller-directory': dir } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf-8'); let json: unknown = text; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode ?? 0, json }); });
    });
    req.on('error', reject);
    req.end(payload);
  });

  before(async () => {
    tm = makeTwoMirrors();
    mkdirSync(join(tm.root, 'docs', 'graph', '.threads', 'Apeiron'), { recursive: true });
    mkdirSync(join(tm.root, 'docs', 'graph', '.threads', 'artifacts'), { recursive: true });
    writeFileSync(join(tm.root, 'docs', 'graph', '.threads', 'Apeiron', 'aperas.graph.json'), JSON.stringify({ graphId: THREADS, storedShape: STORED_SHAPE }));
    const config = JSON.parse(readFileSync(tm.configPath, 'utf-8'));
    config.graphs.push({ apeiron: 'docs/graph/.threads/Apeiron', artifacts: 'docs/graph/.threads/artifacts' });
    writeFileSync(tm.configPath, JSON.stringify(config, null, 2) + '\n');
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    iso = await isolateService(tm);
    await startService(iso);
  });
  after(async () => {
    try { await stopService(iso); } finally {
      if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { tm.cleanup(); }
    }
  });

  test('a file of the projection of the explicit threads graph is refused with its address and the alias', async () => {
    const r = await asCaller(tm.root, 'show', { pathArg: 'docs/graph/.threads/artifacts/grapher.md' });
    assert.equal(r.status, 422, JSON.stringify(r.json));
    assert.equal(r.json.error.message, `'docs/graph/.threads/artifacts/grapher.md' is a file of the projection of graph ${THREADS}; name it by its address: aperas://${THREADS}/grapher.md (or .threads/grapher.md)`);
  });

  test('the content graphs are refused as before, and what resolves still resolves', async () => {
    const r = await asCaller(tm.root, 'show', { pathArg: 'artifacts/design/missing.md' });
    assert.match(r.json.error.message, /is a file of the projection of graph aperas\.kg; name it by its address: aperas:\/\/aperas\.kg\/design\/missing\.md$/);
    assert.equal((await asCaller(tm.root, 'show', { pathArg: 'design/x.md' })).status, 200);
  });
});
