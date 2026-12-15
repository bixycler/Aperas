// The `settings` operation of the HTTP API v1 (design/packaging.md, "The interface of v1", Settings), without a service: the reader of the file `aperas.settings.json` and the order of precedence (the file of the API, then
// the environment, then the config, then the default), the read of every key with its source and whether it can be set, a secret never returned, a change checked in full before one value is written, the refusals (a bad value
// that names the allowed ones, `embedding`, a config-only key, an unknown key, a key set and unset), the atomic write that leaves the hand-written config as it was, and `unset` returning a key to the environment or the config.
// Scratch configs only; the handler's route for it is in `httpApiHandler.test.ts` and the running service in `httpApiService.test.ts`.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PERF_LOG_ENV, SEARCH_ENV, SETTINGS_FILENAME, TOMBSTONE_GRACE_ENV, readApiSettings, resolveServiceSettings } from '@aperas/core/graphConfig';
import { ApiError } from '../../service/httpApi';
import { readSettings, settingsRequest } from '../../service/settingsApi';

const ENVS = [SEARCH_ENV, PERF_LOG_ENV, TOMBSTONE_GRACE_ENV, 'APERAS_HTTP_SECRET'];

describe('the settings operation', () => {
  let scratch: string;
  let configPath: string;
  let configText: string;
  const saved: Record<string, string | undefined> = {};
  const settingsFile = (): string => join(scratch, SETTINGS_FILENAME);
  const config = (body: Record<string, unknown>): void => {
    configPath = join(scratch, 'aperas.config.json');
    configText = JSON.stringify({ projectId: 'settingsop.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...body }, null, 2);
    writeFileSync(configPath, configText);
  };
  const refusedWith = (fn: () => unknown, status: number, code: string, message: RegExp): void => {
    assert.throws(fn, (e: unknown) => e instanceof ApiError && e.status === status && e.code === code && message.test(e.message), `${status} ${code} ${message}`);
  };
  beforeEach(() => {
    for (const k of ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-settingsop-')));
    mkdirSync(join(scratch, 'Apeiron'));
    config({});
  });
  afterEach(() => {
    for (const k of ENVS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    rmSync(scratch, { recursive: true, force: true });
  });

  test('an empty body reads every key with its value, its source and whether it can be set; a secret is never returned', () => {
    config({ httpSecret: 'do-not-print', threadSizeCap: 50, tombstoneGraceSeconds: 5 });
    const { settings, changed, applied, takesEffect } = settingsRequest(configPath, {});
    assert.deepEqual([changed, applied, takesEffect], [undefined, undefined, undefined], 'a read changes nothing and says nothing of an effect');
    assert.deepEqual(Object.keys(settings), ['search', 'embedding', 'perfLog', 'tombstoneGraceSeconds', 'httpPort', 'httpBind', 'httpSecret', 'httpBodyLimitMb', 'httpBodyWaitSeconds', 'httpQueueWaitSeconds', 'heapMb', 'runtimeDir', 'threadSizeCap']);
    assert.deepEqual(Object.entries(settings).filter(([, e]) => e.settable).map(([k]) => k), ['search', 'embedding', 'perfLog', 'tombstoneGraceSeconds']);
    assert.deepEqual([settings.search!.value, settings.search!.via], ['off', 'default']);
    assert.deepEqual([settings.perfLog!.value, settings.perfLog!.via], [false, 'default']);
    assert.deepEqual([settings.tombstoneGraceSeconds!.value, settings.tombstoneGraceSeconds!.via, settings.tombstoneGraceSeconds!.source], [5, 'config', configPath]);
    assert.deepEqual([settings.threadSizeCap!.value, settings.threadSizeCap!.via], [50, 'config']);
    assert.equal(settings.embedding!.value, null);
    assert.equal(settings.httpSecret!.isSet, true);
    assert.equal('value' in settings.httpSecret!, false);
    assert.ok(!JSON.stringify(settings).includes('do-not-print'), 'the secret is nowhere in the answer');
    assert.ok(!existsSync(settingsFile()), 'a read writes no file');
  });

  test('a set writes aperas.settings.json atomically, the answer says it applies at the next start or reload, and the hand-written config is not touched', () => {
    const a = settingsRequest(configPath, { set: { search: 'text', perfLog: true, tombstoneGraceSeconds: 0 } });
    assert.deepEqual([a.applied, a.takesEffect], [false, 'start or reload']);
    assert.deepEqual(a.changed, { set: ['search', 'perfLog', 'tombstoneGraceSeconds'], unset: [] });
    assert.deepEqual(JSON.parse(readFileSync(settingsFile(), 'utf-8')), { search: 'text', perfLog: true, tombstoneGraceSeconds: 0 });
    assert.equal(readFileSync(configPath, 'utf-8'), configText);
    assert.deepEqual(readdirSync(scratch).filter((f) => f.endsWith('.tmp')), [], 'no temporary file is left');
    assert.deepEqual([a.settings.search!.value, a.settings.search!.via, a.settings.search!.source], ['text', 'api', settingsFile()], 'the answer reads the value now held in the file');
    assert.deepEqual(readApiSettings(configPath).values, { search: 'text', perfLog: true, tombstoneGraceSeconds: 0 });
    settingsRequest(configPath, { set: { search: 'hybrid' } });
    assert.deepEqual(readApiSettings(configPath).values, { search: 'hybrid', perfLog: true, tombstoneGraceSeconds: 0 }, 'a later set keeps the other keys');
  });

  test('the order of precedence: the file of the API over the environment over the config over the default, and unset returns the key to the environment, then the config', () => {
    config({ search: 'vector', perfLog: false, tombstoneGraceSeconds: 7 });
    assert.deepEqual([resolveServiceSettings(scratch).search.via, resolveServiceSettings(scratch).search.value], ['config', 'vector']);
    process.env[SEARCH_ENV] = 'text';
    process.env[PERF_LOG_ENV] = '1';
    process.env[TOMBSTONE_GRACE_ENV] = '9';
    const env = resolveServiceSettings(scratch);
    assert.deepEqual([env.search.via, env.perfLog.via, env.perfLog.value, env.tombstoneGraceSeconds.via], ['environment', 'environment', true, 'environment']);
    settingsRequest(configPath, { set: { search: 'hybrid', perfLog: false, tombstoneGraceSeconds: 11 } });
    const api = resolveServiceSettings(scratch);
    assert.deepEqual([api.search.value, api.search.via, api.perfLog.value, api.perfLog.via, api.tombstoneGraceSeconds.value, api.tombstoneGraceSeconds.via], ['hybrid', 'api', false, 'api', 11, 'api']);
    const unset = settingsRequest(configPath, { unset: ['search', 'perfLog'] });
    assert.deepEqual(unset.changed, { set: [], unset: ['search', 'perfLog'] });
    const back = resolveServiceSettings(scratch);
    assert.deepEqual([back.search.value, back.search.via, back.perfLog.value, back.perfLog.via, back.tombstoneGraceSeconds.value, back.tombstoneGraceSeconds.via], ['text', 'environment', true, 'environment', 11, 'api'], 'the key left in the file stays');
    for (const k of ENVS) delete process.env[k];
    settingsRequest(configPath, { unset: ['tombstoneGraceSeconds'] });
    const config2 = resolveServiceSettings(scratch);
    assert.deepEqual([config2.search.value, config2.search.via, config2.perfLog.via, config2.tombstoneGraceSeconds.value, config2.tombstoneGraceSeconds.via], ['vector', 'config', 'config', 7, 'config']);
    assert.deepEqual(readApiSettings(configPath).values, {}, 'every key is back in the config and the file holds none');
  });

  test('a bad value is 400 and names the allowed values, and a request with one bad value changes nothing', () => {
    settingsRequest(configPath, { set: { search: 'text' } });
    const before = readFileSync(settingsFile(), 'utf-8');
    refusedWith(() => settingsRequest(configPath, { set: { search: 'fuzzy' } }), 400, 'bad_request', /"search" must be one of "off", "text", "vector", "hybrid", not "fuzzy"/);
    refusedWith(() => settingsRequest(configPath, { set: { perfLog: 'yes' } }), 400, 'bad_request', /"perfLog" must be true or false, not "yes"/);
    refusedWith(() => settingsRequest(configPath, { set: { tombstoneGraceSeconds: -1 } }), 400, 'bad_request', /"tombstoneGraceSeconds" must be a number of seconds, zero or more, not -1/);
    refusedWith(() => settingsRequest(configPath, { set: { search: null } }), 400, 'bad_request', /"search" must be one of/);
    refusedWith(() => settingsRequest(configPath, { set: { perfLog: true, search: 'fuzzy' } }), 400, 'bad_request', /"search" must be one of/);
    assert.equal(readFileSync(settingsFile(), 'utf-8'), before, 'the file is as it was after every refusal');
  });

  test('embedding is listed as settable and a set of it is refused until a reader exists; a config-only key, an unknown key and a key both set and unset are 400; nothing is written', () => {
    refusedWith(() => settingsRequest(configPath, { set: { embedding: 'x' } }), 422, 'refused', /"embedding" has no reader yet/);
    refusedWith(() => settingsRequest(configPath, { set: { perfLog: true, embedding: 'x' } }), 422, 'refused', /"embedding" has no reader yet/);
    for (const key of ['httpPort', 'httpBind', 'httpSecret', 'httpBodyLimitMb', 'httpBodyWaitSeconds', 'httpQueueWaitSeconds', 'heapMb', 'runtimeDir', 'threadSizeCap']) {
      refusedWith(() => settingsRequest(configPath, { set: { [key]: 1 } }), 400, 'bad_request', new RegExp(`"${key}" is config-only`));
      refusedWith(() => settingsRequest(configPath, { unset: [key] }), 400, 'bad_request', new RegExp(`"${key}" is config-only`));
    }
    refusedWith(() => settingsRequest(configPath, { set: { colour: 'red' } }), 400, 'bad_request', /There is no setting "colour"/);
    refusedWith(() => settingsRequest(configPath, { set: { search: 'text' }, unset: ['search'] }), 400, 'bad_request', /both set and unset/);
    assert.ok(!existsSync(settingsFile()), 'no file was written by any of them');
    assert.doesNotThrow(() => settingsRequest(configPath, { unset: ['embedding'] }), 'unsetting embedding is a no-op, not an error');
  });

  test('a body of the wrong shape is 400: a field other than set and unset, a set that is no object, an unset that is no list of keys', () => {
    refusedWith(() => settingsRequest(configPath, { search: 'text' }), 400, 'bad_request', /settings has no field "search"/);
    refusedWith(() => settingsRequest(configPath, { set: ['search'] }), 400, 'bad_request', /"set" of settings must be an object/);
    refusedWith(() => settingsRequest(configPath, { set: 'search' }), 400, 'bad_request', /"set" of settings must be an object/);
    refusedWith(() => settingsRequest(configPath, { unset: 'search' }), 400, 'bad_request', /"unset" of settings must be a list/);
    refusedWith(() => settingsRequest(configPath, { unset: [1] }), 400, 'bad_request', /"unset" of settings must be a list/);
  });

  test('a damaged settings file (not JSON, not an object, a bad value) is passed over whole with a warning that names the file, the rungs below it apply, and nothing throws; the keys the API cannot set are ignored in it', () => {
    const file = settingsFile();
    const damaged: Array<[string, string, RegExp]> = [
      ['{nope', 'not JSON', new RegExp(`${SETTINGS_FILENAME} is not valid JSON`)],
      ['[1]', 'not an object', /must be a JSON object/],
      [JSON.stringify({ search: 'fuzzy', perfLog: true }), 'a bad value', new RegExp(`${SETTINGS_FILENAME}: "search" must be one of`)],
    ];
    config({ search: 'hybrid' });
    for (const [text, label, message] of damaged) {
      writeFileSync(file, text);
      const read = readApiSettings(configPath);
      assert.deepEqual(read.values, {}, `${label}: no value comes from the file, not even a good one beside the bad`);
      assert.equal(read.warnings.length, 1, label);
      assert.match(read.warnings[0]!, message, label);
      assert.ok(read.warnings[0]!.includes(file), `${label}: the warning names the file`);
      const settings = resolveServiceSettings(scratch);
      assert.deepEqual([settings.search.value, settings.search.via, settings.perfLog.via], ['hybrid', 'config', 'default'], `${label}: the rungs below apply`);
      assert.equal(settings.warnings.length, 1, label);
      const answered = settingsRequest(configPath, {});
      assert.deepEqual(answered.warnings, settings.warnings, `${label}: a read of the settings carries the warning`);
    }
    writeFileSync(file, JSON.stringify({ httpPort: 9, httpSecret: 'x', perfLog: true }));
    assert.deepEqual(readApiSettings(configPath), { values: { perfLog: true }, warnings: [] });
    assert.equal(resolveServiceSettings(scratch).httpPort.via, 'default', 'a key the API cannot set is not read from the file');
    writeFileSync(file, '{nope');
    const set = settingsRequest(configPath, { set: { perfLog: true } });
    assert.equal(set.warnings, undefined, 'a set replaces the damaged file, so nothing is left to warn of');
    assert.deepEqual(readApiSettings(configPath), { values: { perfLog: true }, warnings: [] });
  });

  test('the hand-written config keeps its own bad-value messages, which the shared reader now makes', () => {
    config({ search: 'fuzzy' });
    assert.throws(() => resolveServiceSettings(scratch), /aperas\.config\.json: "search" must be one of "off", "text", "vector", "hybrid", not "fuzzy"/);
    config({ perfLog: 'on' });
    assert.throws(() => resolveServiceSettings(scratch), /aperas\.config\.json: "perfLog" must be true or false, not "on"/);
    config({ tombstoneGraceSeconds: -5 });
    assert.throws(() => resolveServiceSettings(scratch), /aperas\.config\.json: "tombstoneGraceSeconds" must be a number of seconds, zero or more, not -5/);
  });

  test('readSettings answers the same keys as a read request', () => {
    assert.deepEqual(readSettings(configPath), settingsRequest(configPath, {}).settings);
  });
});
