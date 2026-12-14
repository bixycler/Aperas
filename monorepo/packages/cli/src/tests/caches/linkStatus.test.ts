// The link status of the service (planning/packaging.md, "Link status"): the cache file in the cache directory, the two gates at a start, and the writes that keep it current, on a real scratch service.
//   - the first start finds no file and makes the status by one full sweep, and the stop saves it;
//   - a second start on identical files passes the coarse gate and sweeps nothing;
//   - files changed from outside while the service was stopped (a byte of a block, a block that others cite removed) are caught by the fine gate, which checks the changed blocks and their citers and not the project;
//   - a write through the service is in the status the next `check-links` reads, which equals a fresh sweep of the flushed files, and a start after it passes the coarse gate again;
//   - a file that is damaged is ignored with its reason, the start sweeps, and the file is made again.
// The report of `check-links` is compared with `checkLinkIntegrity` over the files the service flushed, read by this process after the stop.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixtureStore, SCRATCH_PROJECT_ID, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, serviceLog, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { request } from '../../service/serviceClient';
import { linkStatusPathOf } from '../../service/linkStatusFile';
import { openDb } from '@aperas/core/shell/db';
import { checkLinkIntegrity, type LinkIntegrityReport } from '@aperas/core/shell/linkIntegrity';

const DEAD = 'BlockNode:00ZZZZZZZZZZZ';

describe('the link status across starts of the service', () => {
  let fx: FixtureStore;
  let c: Corpus;
  let iso: ServiceIsolation;
  const cacheFile = (): string => linkStatusPathOf(SCRATCH_PROJECT_ID);
  const check = (): Promise<LinkIntegrityReport> => request<LinkIntegrityReport>({ op: 'checkLinks', repair: false, reload: false, flush: false });
  /** The log lines of the start that began after `from` lines. */
  const since = (from: number): string[] => serviceLog(iso).slice(from);
  const gateLine = (lines: string[]): string => lines.find((l) => l.includes('Link status (startup)')) ?? `(no line) ${lines.join('\n')}`;
  /** The sweep of the files as they are on disk now, over every graph. */
  const sweepOfFiles = (): LinkIntegrityReport => { const db = openDb(fx.root, fx.store.settings).db; return checkLinkIntegrity(db, { graphs: db.graphs }); };
  const blockFile = (): string => join(fx.apeironRoot, 'BlockNode.jsonld');
  const editBlocks = (edit: (blocks: Array<Record<string, unknown>>) => Array<Record<string, unknown>>): void => {
    const blocks = JSON.parse(readFileSync(blockFile(), 'utf-8')) as Array<Record<string, unknown>>;
    writeFileSync(blockFile(), JSON.stringify(edit(blocks), null, 2) + '\n');
  };

  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
  });
  after(async () => {
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('the first start finds no file and sweeps the project; the stop saves the status', async () => {
    assert.equal(existsSync(cacheFile()), false);
    const from = serviceLog(iso).length;
    await startService(iso);
    assert.match(gateLine(since(from)), /full sweep of .* node\(s\) hashed/);
    assert.deepEqual(await check(), sweepOfFiles(), 'the status is the sweep of the files');
    await stopService(iso);
    assert.ok(existsSync(cacheFile()), 'the cache file is written');
    assert.ok(since(from).some((l) => l.includes('Link status saved (shutdown)')), since(from).join('\n'));
  });

  test('a second start on identical files passes the coarse gate and sweeps nothing', async () => {
    const from = serviceLog(iso).length;
    await startService(iso);
    const line = gateLine(since(from));
    assert.match(line, /coarse gate.*nothing swept/, line);
    assert.ok(!since(from).some((l) => /full sweep|fine gate/.test(l)), since(from).join('\n'));
    const report = await check();
    await stopService(iso);
    assert.deepEqual(report, sweepOfFiles(), 'the status read back is the sweep of the files');
  });

  test('files changed from outside while it was stopped are caught by the fine gate, which checks the changed block and the citers of the block that went', async () => {
    editBlocks((blocks) => blocks
      .filter((b) => b['@id'] !== c.betaSec) // a block that alpha and gamma cite goes
      .map((b) => (b['@id'] === c.itemTwo ? { ...b, text: `Two, edited, [dead](aperas://id/${DEAD}).` } : b))); // and a byte of another changes
    const from = serviceLog(iso).length;
    await startService(iso);
    const line = gateLine(since(from));
    assert.match(line, /fine gate of/, line);
    const m = /(\d+) node\(s\) hashed, (\d+) checked, (\d+) new, (\d+) gone/.exec(line);
    assert.ok(m, line);
    const [hashed, checked, added, gone] = m.slice(1).map(Number);
    assert.equal(gone, 1, line);
    assert.equal(added, 0, line);
    assert.equal(checked, 3, `the changed block and the two citers: ${line}`);
    assert.ok(hashed > checked, 'the hashes were made for the graph, the findings only for those');
    const report = await check();
    assert.ok(report.deadIdTargets.some((d) => d.blockId === c.alpha && d.targetId === c.betaSec), 'a citer that did not change is a finding now');
    await stopService(iso);
    assert.deepEqual(report, sweepOfFiles());
  });

  test('a write through the service is in the status, which equals the sweep of the flushed files; the start after it passes the coarse gate', async () => {
    await startService(iso);
    await request({ op: 'insert', path: c.dup, markdown: 'A new line, with [section](aperas://id/' + c.alphaSec + ').\n', flush: false, reload: false });
    await request({ op: 'remove', path: c.alphaSec, flush: false, reload: false });
    const report = await check();
    await stopService(iso);
    assert.deepEqual(report, sweepOfFiles(), 'the status kept by two writes is the sweep of what was flushed');
    assert.ok(report.deadIdTargets.some((d) => d.targetId === c.alphaSec), 'the removed block is cited by the new line');
    const from = serviceLog(iso).length;
    await startService(iso);
    assert.match(gateLine(since(from)), /coarse gate/, gateLine(since(from)));
    await stopService(iso);
  });

  test('a damaged file is ignored with its reason, the start sweeps, and the file is made again', async () => {
    writeFileSync(cacheFile(), '{"format":1,"code":1,"graphs":');
    const from = serviceLog(iso).length;
    await startService(iso);
    assert.ok(since(from).some((l) => l.includes('link status file') && l.includes('is ignored')), since(from).join('\n'));
    assert.match(gateLine(since(from)), /full sweep/);
    await stopService(iso);
    JSON.parse(readFileSync(cacheFile(), 'utf-8'));
    const again = serviceLog(iso).length;
    await startService(iso);
    assert.match(gateLine(since(again)), /coarse gate/);
    await stopService(iso);
  });

  test('check-links --full ignores the stored status and sweeps every graph, and reports as the status would', async () => {
    await startService(iso);
    const from = serviceLog(iso).length;
    const full = await request<LinkIntegrityReport>({ op: 'checkLinks', repair: false, reload: false, flush: false, full: true });
    assert.ok(since(from).some((l) => l.includes('made again by check-links --full')), since(from).join('\n'));
    assert.deepEqual(full, await check(), 'the report of the full sweep is the status');
    await stopService(iso);
    assert.deepEqual(full, sweepOfFiles());
  });
});
