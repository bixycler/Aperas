// The grace window of the sweep at the service: with the default window (24 hours) the boot sweep deletes the tombstone that nothing reaches and is older than the window, and keeps the one inside it,
// the container the boot rule tombstones, and what it holds; `aperas service status` shows the window with where it came from. A window of 0 (the config of `lifecycle.test.ts`) deletes at once.
// The service is real, started from source in a scratch directory (`support/serviceHarness.ts`).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { assertIsolated, dumpMirror, isolateService, leftoverProcesses, readMirrorFile, serviceLog, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { formatStatus, serviceStatus } from '../../kgService';
import { createNode, tombstoneNode, type BlockNode } from '@aperas/core/shell/node';
import { generateNodeId } from '@aperas/core/snowflake';

describe('the grace window at the service', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let old = '';
  let young = '';
  let root = '';

  const orphan = (title: string, at: string): string => {
    const c = createNode(fx.store, `BlockNode:${generateNodeId()}`, { under: root }) as unknown as BlockNode;
    c.type = 'heading'; c.title = title;
    tombstoneNode(fx.store, c.id, at);
    return c.id;
  };
  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    const c = buildCorpus(fx);
    root = c.alpha;
    old = orphan('Old orphan', new Date(Date.now() - 2 * 86_400_000).toISOString());
    young = orphan('Young orphan', new Date().toISOString());
    dumpMirror(fx);
    iso = await isolateService(fx);
    assertIsolated(iso);
    await startService(iso);
  });
  after(async () => {
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('the boot logs the window, deletes the tombstone past it and keeps the one inside it', () => {
    const log = serviceLog(iso);
    assert.ok(log.some((l) => l.includes('Tombstone window: 86400 s.')), log.join('\n'));
    assert.ok(log.some((l) => l.includes('Startup GC: cleaned 1 unreachable tombstone(s)')), log.join('\n'));
    const blocks = readMirrorFile(iso, 'BlockNode');
    assert.ok(!blocks.includes(old), 'the old tombstone is pruned from the file');
    assert.ok(blocks.includes(young), 'the young tombstone stays in the file');
  });

  test('the status shows the window and where it came from', async () => {
    const st = await serviceStatus();
    assert.deepEqual([st.settings.tombstoneGraceSeconds.value, st.settings.tombstoneGraceSeconds.via], [86400, 'default']);
    assert.ok(formatStatus(st).includes('  tombstone window: 86400 s (default: the built-in 86400)'));
  });
});
