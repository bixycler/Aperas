// The modes of the run directory and the socket of the service (planning: "Tighten the socket"): the run directory is owner-only (0700) and the unix socket is owner-only (0600), so that no other
// user of the machine reaches the lock, the token, the log or the socket. A run directory that an older service made wider is tightened at the next start. The service is real, in the scratch
// directory of `support/serviceHarness.ts`; the token and the lock keep their own modes.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { getRunDir, getSocketPath, getTokenPath } from '../../service/serviceLock';
import { ping } from '../../service/serviceClient';

const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8);

describe('the modes of the run directory and the socket', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;

  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
  });
  after(async () => {
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('a start makes the run directory 0700 and the socket 0600', async () => {
    await startService(iso);
    assert.equal(await ping(), true);
    assert.equal(mode(getRunDir()), '700');
    assert.equal(mode(getSocketPath()), '600');
    assert.equal(mode(getTokenPath()), '600');
    assert.equal(await stopService(iso), true);
  });

  test('a run directory left wider by an older service is tightened at the next start', async () => {
    mkdirSync(getRunDir(), { recursive: true });
    chmodSync(getRunDir(), 0o775);
    assert.equal(mode(getRunDir()), '775');
    await startService(iso);
    assert.equal(mode(getRunDir()), '700');
    assert.equal(mode(getSocketPath()), '600');
    assert.equal(await ping(), true);
  });
});
