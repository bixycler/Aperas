// The search option, structurally (planning/packaging.md, "Search option"): a service started with `off` has evaluated no search module and has added no timer, queue or schema field; one started with another value
// loads the module and still answers that no index is built. On the real scratch service of `support/serviceHarness.ts`; the memory comparison with a baseline belongs to the first step that adds an index.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { dumpMirror, isolateService, leftoverProcesses, serviceLog, startService, stopService, updateScratchConfig, type ServiceIsolation } from '../support/serviceHarness.ts';
import { request } from '../../service/serviceClient';
import type { SearchAnswer } from '../../service/searchAnswer';
import { formatStatus, serviceStatus } from '../../kgService';
import { APERAS_SCHEMA } from '@aperas/core/shell/aperasSchema';
import { SEARCH_ENV } from '@aperas/core/graphConfig';

const SERVICE_DIR = join(import.meta.dirname, '..', '..', 'service');
const SRC_DIR = join(import.meta.dirname, '..', '..');
const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? (n === 'tests' ? [] : sourceFiles(p)) : n.endsWith('.ts') ? [p] : [];
});

describe('the search option: off loads nothing', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  const ask = (): Promise<SearchAnswer> => request<SearchAnswer>({ op: 'search', query: 'anything' });
  const savedEnv = process.env[SEARCH_ENV];

  before(async () => {
    delete process.env[SEARCH_ENV];
    fx = makeFixtureStore('cmd_demo');
    dumpMirror(fx);
    iso = await isolateService(fx);
  });
  after(async () => {
    if (savedEnv === undefined) delete process.env[SEARCH_ENV]; else process.env[SEARCH_ENV] = savedEnv;
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('the code: only the service imports the search module, dynamically; the schema has no search field', () => {
    const mentions = sourceFiles(SRC_DIR).filter((f) => /['"]\.\/searchModule['"]/.test(readFileSync(f, 'utf8')) && !f.endsWith('searchModule.ts'));
    assert.deepEqual(mentions.map((f) => f.slice(SERVICE_DIR.length + 1)), ['service.ts'], 'no other file names the module');
    const service = readFileSync(join(SERVICE_DIR, 'service.ts'), 'utf8');
    assert.match(service, /if \(search !== 'off'\) import\('\.\/searchModule'\)/, 'one dynamic import, behind the setting');
    assert.doesNotMatch(service, /^import .*searchModule/m, 'no static import');
    const names = APERAS_SCHEMA.kinds.flatMap((k) => [k.name, ...(k.fields ?? []).map((f) => f.name)]);
    assert.deepEqual(names.filter((n) => /search|embed|vector|index/i.test(n)), [], 'no kind or field of the stored schema is for search');
  });

  test('off (the default): the answer says no index is built, the module is not evaluated, and the status line shows the running value', async () => {
    await startService(iso);
    const a = await ask();
    assert.deepEqual(a, { search: 'off', indexBuilt: false, moduleLoaded: false, hits: [], notBuilt: a.notBuilt });
    assert.match(a.notBuilt, /off.*no index is built/);
    assert.ok(serviceLog(iso).some((l) => l.includes('Search: off.')), serviceLog(iso).join('\n'));
    const st = await serviceStatus();
    assert.equal(st.settings.search.value, 'off');
    assert.equal(st.runningSearch?.search, 'off');
    const line = formatStatus(st).split('\n').find((l) => l.startsWith('  search: '));
    assert.equal(line, '  search: off (default: the built-in off); the value a start gives the service; the running service holds off, no index built');
    assert.deepEqual(st.perf && Object.keys(st.perf.passes).filter((p) => /search|index|embed/i.test(p)), [], 'the account of the service counts no search pass');
  });

  test('config text/vector/hybrid: the module is loaded at the start, the answer still says no index is built; the environment wins over the config, and a bad environment value is passed over', async () => {
    await stopService(iso);
    updateScratchConfig(fx, { search: 'hybrid' });
    await startService(iso);
    let a = await ask();
    assert.equal(a.search, 'hybrid');
    assert.equal(a.moduleLoaded, true);
    assert.equal(a.indexBuilt, false);
    assert.deepEqual(a.hits, []);
    assert.match(a.notBuilt, /hybrid.*no index is built yet/);
    await stopService(iso);
    process.env[SEARCH_ENV] = 'text';
    await startService(iso);
    a = await ask();
    assert.equal(a.search, 'text', 'the environment over the config');
    assert.equal((await serviceStatus()).settings.search.via, 'environment');
    await stopService(iso);
    process.env[SEARCH_ENV] = 'bogus';
    updateScratchConfig(fx, { search: 'off' });
    await startService(iso);
    a = await ask();
    assert.deepEqual([a.search, a.moduleLoaded], ['off', false], 'a bad environment value is passed over, the config answers');
  });
});
