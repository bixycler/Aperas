// The flush of the service is atomic per file (`core/src/shell/atomicWrite.ts`): the service is killed with SIGKILL, by the test hook APERAS_TEST_CRASH_AT, at each point of a flush of the content graph (the temporary file is written, it is
// flushed and the rename is next, the rename is done, a file is whole and the next is not yet written), and in each case:
//   - every mirror file is whole (it parses, and the file the kill came at is the old text or the new text and never part of either);
//   - a temporary file is left where the kill came before the rename, and the next start removes it, loads, and answers;
//   - what the killed flush had renamed is in the graph after the next start, and what it had not is not.
// Only a kill of the process is proved here, not a cut of power (planning/packaging.md, "Atomic mirror write"): the disk is not asked what it holds.
import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, serviceLog, startService, stopService, stopScratchServices, type ServiceIsolation } from '../support/serviceHarness.ts';
import { request } from '../../service/serviceClient';
import { getLockPath, isProcessAlive, readLock } from '../../service/serviceLock';
import { CRASH_POINTS, type CrashPoint } from '@aperas/core/shell/atomicWrite';
import type { LinkIntegrityReport } from '@aperas/core/shell/linkIntegrity';
import { treeLines, type TreeResult } from '../../kgTree';

const NEW_LINE = 'A line the killed flush carried.';

describe('a service killed at each point of a flush', () => {
  let fx: FixtureStore;
  let c: Corpus;
  let iso: ServiceIsolation;
  /** The files of the content graph in the order a flush writes them, and the place of the file of the blocks among them. */
  let files: string[];
  let blockPlace: number;
  const contentFiles = (): string[] => fx.store.mapping.filter((m) => m.graph === fx.store.defaultGraph).map((m) => join(fx.root, m.file));
  const blockFile = (): string => join(fx.apeironRoot, 'BlockNode.jsonld');
  const temporariesOf = (): string[] => files.flatMap((f) => readdirSync(dirname(f)).filter((n) => n.startsWith(`${f.split('/').pop()}.tmp-`)));

  before(() => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    files = contentFiles();
    blockPlace = files.indexOf(blockFile()) + 1;
    assert.ok(blockPlace >= 1, 'the file of the blocks is in the mapping of the content graph');
  });
  beforeEach(() => { dumpMirror(fx); });
  after(async () => {
    try { await stopScratchServices(iso); } finally {
      delete process.env.APERAS_TEST_CRASH_AT;
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  const cases: Array<{ point: CrashPoint; renamed: boolean }> = [
    { point: 'temporary-written', renamed: false },
    { point: 'before-rename', renamed: false },
    { point: 'after-rename', renamed: true },
    { point: 'between-files', renamed: true },
  ];
  assert.deepEqual(cases.map((x) => x.point), [...CRASH_POINTS], 'every crash point has a case');

  for (const { point, renamed } of cases) {
    test(`killed at ${point}: no file is torn, the next start loads, no temporary file is left${renamed ? ', and the renamed file is the new one' : ', and the file is the old one'}`, async () => {
      iso ??= await isolateService(fx);
      const before = new Map(files.map((f) => [f, readFileSync(f, 'utf-8')]));
      process.env.APERAS_TEST_CRASH_AT = `${point}:${blockPlace}`;
      const pid = await startService(iso);
      await request({ op: 'insert', path: c.dup, markdown: `${NEW_LINE}\n`, flush: false, reload: false });
      // The client never settles a request whose socket closes with no answer, so the flush is not awaited: the test waits for the process to go.
      request({ op: 'flush', clobber: false }).catch(() => undefined);
      for (let i = 0; i < 250 && isProcessAlive(pid); i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(isProcessAlive(pid), false, 'the service is gone');
      delete process.env.APERAS_TEST_CRASH_AT;

      for (const f of files) JSON.parse(readFileSync(f, 'utf-8')); // whole, every one
      const text = readFileSync(blockFile(), 'utf-8');
      if (renamed) assert.ok(text.includes(NEW_LINE), 'the file the kill came at is the new text');
      else assert.equal(text, before.get(blockFile()), 'the file the kill came at is the old text');
      const left = temporariesOf();
      assert.equal(left.length > 0, !renamed, `temporary files after the kill: ${left.join(', ')}`);

      // A killed service leaves its lock; the harness clears what a kill leaves, as a user's `aperas service start` finds it stale.
      await stopScratchServices(iso).catch(() => []);
      if (readLock() !== null) rmSync(getLockPath(), { force: true });
      const from = serviceLog(iso).length;
      await startService(iso);
      assert.deepEqual(temporariesOf(), [], 'the start removed the temporary files');
      if (!renamed) assert.ok(serviceLog(iso).slice(from).some((l) => l.includes('Removed') && l.includes('temporary file')), 'the start says what it removed');
      assert.ok(existsSync(blockFile()));
      const report = await request<LinkIntegrityReport>({ op: 'checkLinks', repair: false, reload: false, flush: false });
      assert.ok(report.totalLiveBlocks > 0, 'the next start loads and answers');
      const shown = treeLines(await request<TreeResult>({ op: 'tree', pathArg: c.dup, noHolders: false, showTombstoned: false, reload: false }));
      assert.equal(shown.join('\n').includes('[paragraph]'), renamed, // the tree names a paragraph by its id: the new one is the only paragraph of the document
         'the renamed write is in the graph and the unrenamed one is not');
      await stopService(iso);
    });
  }
});
