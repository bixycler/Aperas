// The service and the stored shape of the mirrors (planning/core.md, piece 3 of Batch 19): a service that finds a mirror with documents and no stamp (shape 0) refuses to start, names `aperas migrate`, and writes nothing (no lock, no file, no process left); one that
// finds a higher shape refuses and says the mirror is newer than the code; a mirror stamped with the number of the code starts. The service is the real one in the scratch directory of `support/serviceHarness.ts`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORED_SHAPE, writeStoredShape } from '@aperas/core/storedShape';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { getLockPath, getSocketPath, mirrorLockPath } from '../../service/serviceLock';
import { changedPaths, manifestOf } from '../support/oldFormProject.ts';

describe('the service and the stored shape of the mirrors', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
  });
  after(async () => {
    try { await stopService(iso); } catch { /* none was running */ }
    fx.cleanup();
  });
  const stampFile = (): string => join(fx.apeironRoot, 'aperas.graph.json');
  const nothingLeft = async (): Promise<void> => {
    assert.equal(existsSync(getLockPath()) || existsSync(getSocketPath()), false, 'no lock or socket of the run directory');
    assert.equal(existsSync(mirrorLockPath(fx.apeironRoot)), false, 'no lock beside the mirror');
    for (const deadline = Date.now() + 5_000; Date.now() < deadline && leftoverProcesses(iso).length > 0; ) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(leftoverProcesses(iso), [], 'no process is left');
  };

  test('a mirror with documents and no stamp is shape 0: the start is refused naming aperas migrate, and nothing is written', async () => {
    rmSync(stampFile());
    const before = manifestOf(fx.root, ['run', 'xdg']);
    await assert.rejects(startService(iso), (e: unknown) => e instanceof Error
      && e.message.includes(`REFUSING TO START: tree (${fx.apeironRoot}) is of stored shape 0, and this code stores shape ${STORED_SHAPE}: migrate the mirror first, with the service stopped: aperas migrate (a dry run, which changes nothing), then aperas migrate --apply`));
    await nothingLeft();
    assert.deepEqual(changedPaths(before, manifestOf(fx.root, ['run', 'xdg'])), [], 'no file of the project is written');
  });

  test('a mirror of a higher shape is refused as newer than the code', async () => {
    writeStoredShape(fx.apeironRoot, STORED_SHAPE + 1);
    await assert.rejects(startService(iso), (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /is of stored shape 3, and this code stores shape 2: the mirror is newer than the code; run the service from a newer version of aperas/);
      return true;
    });
    await nothingLeft();
  });

  test('a mirror stamped with the number of the code starts, and a stop flush leaves the stamp', async () => {
    writeFileSync(stampFile(), JSON.stringify({ storedShape: STORED_SHAPE }));
    const pid = await startService(iso);
    assert.ok(pid > 0);
    assert.equal(await stopService(iso), true);
    assert.equal(JSON.parse(readFileSync(stampFile(), 'utf-8')).storedShape, STORED_SHAPE);
  });
});
