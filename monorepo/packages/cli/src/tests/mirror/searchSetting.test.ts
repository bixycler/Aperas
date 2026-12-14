// The search setting (planning/packaging.md, "Search option"): `off | text | vector | hybrid`, the default `off`, the config over the default, the environment over both, a bad environment value passed over like the
// neighbouring settings, a bad config value an error that names the file and the allowed values. Scratch configs only; no service is started.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SEARCH_ENV, SEARCH_MODES, resolveServiceSettings } from '@aperas/core/graphConfig';

describe('the search setting', () => {
  let scratch: string;
  let saved: string | undefined;
  const config = (body: Record<string, unknown>): string => {
    const path = join(scratch, 'aperas.config.json');
    writeFileSync(path, JSON.stringify({ projectId: 'search.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...body }));
    return path;
  };
  beforeEach(() => { saved = process.env[SEARCH_ENV]; delete process.env[SEARCH_ENV]; scratch = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-search-'))); mkdirSync(join(scratch, 'Apeiron')); });
  afterEach(() => { if (saved === undefined) delete process.env[SEARCH_ENV]; else process.env[SEARCH_ENV] = saved; rmSync(scratch, { recursive: true, force: true }); });

  test('the four values, the default off, the precedence, a hint key as a comment', () => {
    assert.deepEqual([...SEARCH_MODES], ['off', 'text', 'vector', 'hybrid']);
    const path = config({});
    assert.deepEqual(resolveServiceSettings(scratch).search, { value: 'off', via: 'default', source: 'the built-in off' });
    config({ '//search': 'hybrid' });
    assert.equal(resolveServiceSettings(scratch).search.via, 'default', 'a hint key is a comment');
    for (const mode of SEARCH_MODES) {
      config({ search: mode });
      assert.deepEqual(resolveServiceSettings(scratch).search, { value: mode, via: 'config', source: path });
    }
    config({ search: 'text' });
    process.env[SEARCH_ENV] = 'hybrid';
    assert.deepEqual(resolveServiceSettings(scratch).search, { value: 'hybrid', via: 'environment', source: SEARCH_ENV });
  });

  test('a bad environment value is passed over; a bad config value is an error that names the file and the allowed values', () => {
    const path = config({ search: 'vector' });
    for (const bad of ['lots', 'TEXT', '', ' ']) {
      process.env[SEARCH_ENV] = bad;
      assert.equal(resolveServiceSettings(scratch).search.via, 'config', `the environment value ${JSON.stringify(bad)} is passed over`);
    }
    delete process.env[SEARCH_ENV];
    for (const bad of ['bogus', 'Off', true, 1, null]) {
      config({ search: bad });
      assert.throws(() => resolveServiceSettings(scratch), (e: Error) => e.message.includes(path) && e.message.includes('"search"') && e.message.includes('"off", "text", "vector", "hybrid"'), JSON.stringify(bad));
    }
  });
});
