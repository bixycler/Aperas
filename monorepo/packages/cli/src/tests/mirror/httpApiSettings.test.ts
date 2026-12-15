// The settings of the HTTP API (design/packaging.md, "The interface of v1", Auth and Limits): `httpBind`, `httpSecret`, `httpBodyLimitMb` and `httpQueueWaitSeconds`, each read with the precedence of its neighbours
// (the environment, then the config, then the default), a bad config value an error naming the file and never the secret, a bad environment value passed over. Scratch configs only; no service is started.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_HTTP_BIND, DEFAULT_HTTP_BODY_LIMIT_MB, DEFAULT_HTTP_BODY_WAIT_SECONDS, DEFAULT_HTTP_QUEUE_WAIT_SECONDS, HTTP_BIND_ENV, HTTP_BODY_LIMIT_MB_ENV, HTTP_BODY_WAIT_SECONDS_ENV, HTTP_QUEUE_WAIT_SECONDS_ENV, HTTP_SECRET_ENV, resolveServiceSettings,
} from '@aperas/core/graphConfig';

const ENVS = [HTTP_BIND_ENV, HTTP_SECRET_ENV, HTTP_BODY_LIMIT_MB_ENV, HTTP_QUEUE_WAIT_SECONDS_ENV, HTTP_BODY_WAIT_SECONDS_ENV];

describe('the settings of the HTTP API', () => {
  let scratch: string;
  const saved: Record<string, string | undefined> = {};
  const config = (body: Record<string, unknown>): string => {
    const path = join(scratch, 'aperas.config.json');
    writeFileSync(path, JSON.stringify({ projectId: 'httpapi.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...body }));
    return path;
  };
  beforeEach(() => {
    for (const k of ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-httpapi-')));
    mkdirSync(join(scratch, 'Apeiron'));
  });
  afterEach(() => {
    for (const k of ENVS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the defaults: the loopback, no secret, 16 MB and 30 s', () => {
    const path = config({});
    const s = resolveServiceSettings(scratch);
    assert.deepEqual(s.httpBind, { value: DEFAULT_HTTP_BIND, via: 'default', source: `the built-in ${DEFAULT_HTTP_BIND}` });
    assert.equal(DEFAULT_HTTP_BIND, '127.0.0.1');
    assert.deepEqual(s.httpSecret, { value: undefined, via: 'default', source: 'none set' });
    assert.deepEqual([s.httpBodyLimitMb.value, s.httpBodyLimitMb.via], [16, 'default']);
    assert.equal(DEFAULT_HTTP_BODY_LIMIT_MB, 16);
    assert.deepEqual([s.httpQueueWaitSeconds.value, s.httpQueueWaitSeconds.via], [30, 'default']);
    assert.equal(DEFAULT_HTTP_QUEUE_WAIT_SECONDS, 30);
    assert.deepEqual([s.httpBodyWaitSeconds.value, s.httpBodyWaitSeconds.via], [30, 'default']);
    assert.equal(DEFAULT_HTTP_BODY_WAIT_SECONDS, 30);
    assert.equal(s.configPath, path);
  });

  test('the config over the default, the environment over the config, a hint key a comment', () => {
    const path = config({ httpBind: '::1', httpSecret: 'from-config', httpBodyLimitMb: 4, httpQueueWaitSeconds: 5, httpBodyWaitSeconds: 7 });
    const c = resolveServiceSettings(scratch);
    assert.deepEqual(c.httpBind, { value: '::1', via: 'config', source: path });
    assert.deepEqual(c.httpSecret, { value: 'from-config', via: 'config', source: path });
    assert.deepEqual(c.httpBodyLimitMb, { value: 4, via: 'config', source: path });
    assert.deepEqual(c.httpQueueWaitSeconds, { value: 5, via: 'config', source: path });
    assert.deepEqual(c.httpBodyWaitSeconds, { value: 7, via: 'config', source: path });
    process.env[HTTP_BIND_ENV] = '10.0.0.5';
    process.env[HTTP_SECRET_ENV] = 'from-env';
    process.env[HTTP_BODY_LIMIT_MB_ENV] = '0.5';
    process.env[HTTP_QUEUE_WAIT_SECONDS_ENV] = '0.25';
    process.env[HTTP_BODY_WAIT_SECONDS_ENV] = '0.5';
    const e = resolveServiceSettings(scratch);
    assert.deepEqual(e.httpBind, { value: '10.0.0.5', via: 'environment', source: HTTP_BIND_ENV });
    assert.deepEqual(e.httpSecret, { value: 'from-env', via: 'environment', source: HTTP_SECRET_ENV });
    assert.deepEqual(e.httpBodyLimitMb, { value: 0.5, via: 'environment', source: HTTP_BODY_LIMIT_MB_ENV });
    assert.deepEqual(e.httpQueueWaitSeconds, { value: 0.25, via: 'environment', source: HTTP_QUEUE_WAIT_SECONDS_ENV });
    assert.deepEqual(e.httpBodyWaitSeconds, { value: 0.5, via: 'environment', source: HTTP_BODY_WAIT_SECONDS_ENV });
    for (const k of ENVS) delete process.env[k];
    config({ '//httpBind': '0.0.0.0', '//httpSecret': 'nope' });
    const h = resolveServiceSettings(scratch);
    assert.equal(h.httpBind.via, 'default');
    assert.equal(h.httpSecret.value, undefined);
  });

  test('a bad environment value is passed over, a bad config value is an error that names the file and key, and never the secret', () => {
    const path = config({ httpBind: '192.168.1.2' });
    for (const [env, bad] of [[HTTP_BIND_ENV, 'localhost'], [HTTP_BODY_LIMIT_MB_ENV, '-1'], [HTTP_BODY_LIMIT_MB_ENV, 'lots'], [HTTP_QUEUE_WAIT_SECONDS_ENV, '0'], [HTTP_BODY_WAIT_SECONDS_ENV, '0'], [HTTP_SECRET_ENV, '']] as const) {
      process.env[env] = bad;
      const s = resolveServiceSettings(scratch);
      assert.equal(s.httpBind.value, '192.168.1.2', `${env}=${JSON.stringify(bad)} is passed over`);
      assert.equal(s.httpSecret.value, undefined);
      assert.equal(s.httpBodyLimitMb.via, 'default');
      assert.equal(s.httpQueueWaitSeconds.via, 'default');
      assert.equal(s.httpBodyWaitSeconds.via, 'default');
      delete process.env[env];
    }
    for (const [key, bad] of [['httpBind', 'localhost'], ['httpBind', 5], ['httpSecret', ''], ['httpSecret', 12345], ['httpBodyLimitMb', 0], ['httpBodyLimitMb', '16'], ['httpQueueWaitSeconds', -3], ['httpQueueWaitSeconds', null], ['httpBodyWaitSeconds', 0]] as const) {
      config({ [key]: bad });
      assert.throws(() => resolveServiceSettings(scratch), (e: Error) => e.message.includes(path) && e.message.includes(`"${key}"`), `${key} ${JSON.stringify(bad)}`);
    }
    config({ httpSecret: 12345 });
    assert.throws(() => resolveServiceSettings(scratch), (e: Error) => !e.message.includes('12345'), 'the text of an error never holds the value of the secret');
  });
});
