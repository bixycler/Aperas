// The account of the operations of the service and its performance log (`service/perfAccount.ts`; planning/core.md, the Direction "The service instrumented for its performance", steps 2 and 4): the counters
// (count, total time, worst time of each operation, flush and pass), the two files and when each is written, the rotation of `perf.jsonl` by size, the days kept of `perf-summary.jsonl`, and what an
// operation costs the account. No service runs here: the account is driven directly on a scratch directory and a clock of the test's own; the service in use is in `perfLog.test.ts`.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PerfAccount, perfDirOf, PERF_DETAIL_FILE, PERF_SUMMARY_FILE, PERF_DETAIL_MAX_BYTES, PERF_DETAIL_KEEP_FILES, PERF_SUMMARY_KEEP_DAYS } from '../../service/perfAccount';

const lines = (file: string): Array<Record<string, any>> => readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

describe('the account of the service', () => {
  let dir: string;
  let clock: number;
  const T0 = Date.parse('2026-12-09T10:00:00.000Z');
  const make = (over: Partial<ConstructorParameters<typeof PerfAccount>[0]> = {}): PerfAccount => new PerfAccount({ dir, detail: false, now: () => clock, ...over });
  beforeEach(() => { dir = join(mkdtempSync(join(tmpdir(), 'perf-')), 'aperas', 'p.prj'); clock = T0; });
  afterEach(() => { rmSync(join(dir, '..', '..'), { recursive: true, force: true }); });

  test('the cap and the keep are the decided ones, and the directory is the cache of the user', () => {
    assert.equal(PERF_DETAIL_MAX_BYTES, 10 * 1024 * 1024);
    assert.equal(PERF_DETAIL_KEEP_FILES, 5);
    assert.equal(PERF_SUMMARY_KEEP_DAYS, 90);
    assert.equal(perfDirOf('p.prj', { XDG_CACHE_HOME: '/c' }), '/c/aperas/p.prj');
    assert.match(perfDirOf('p.prj', {}), /\/\.cache\/aperas\/p\.prj$/);
    assert.match(perfDirOf('p.prj', { XDG_CACHE_HOME: 'relative' }), /\/\.cache\/aperas\/p\.prj$/, 'a relative XDG_CACHE_HOME is ignored');
  });

  test('each operation, flush and pass is counted with its total and worst time, and the counters are shown', () => {
    const a = make();
    a.op('insert', 10, true);
    a.op('insert', 30, true);
    a.op('insert', 5, false);
    a.op('tree', 2, true);
    a.pass('linkSweep', 2300, 'startup');
    a.pass('linkSweep', 100, 'reload');
    a.flushed('content', 8, 1000);
    a.flushed('content', 12, 3000);
    const s = a.snapshot();
    assert.deepEqual(s.ops.insert, { n: 3, totalMs: 45, maxMs: 30, errors: 1 });
    assert.deepEqual(s.ops.tree, { n: 1, totalMs: 2, maxMs: 2, errors: 0 });
    assert.deepEqual(s.passes.linkSweep, { n: 2, totalMs: 2400, maxMs: 2300 });
    assert.deepEqual(s.flush, { n: 2, totalMs: 20, maxMs: 12, bytes: 4000, lastMs: 12, lastBytes: 3000 });
    assert.equal(s.detail, false);
    assert.equal(s.dir, dir);
    assert.ok(s.cpuMs.user >= 0 && s.rssMb > 0);
    assert.equal(s.since, '2026-12-09T10:00:00.000Z');
  });

  test('the summary closes a minute into one line, and the next minute begins from nothing; the counters of the run go on', () => {
    const a = make();
    a.op('insert', 10, true);
    a.op('insert', 20, false);
    a.pass('reload', 400);
    a.flushed('content', 7, 512);
    clock = T0 + 60_000;
    const first = JSON.parse(a.closeMinute());
    assert.equal(first.t, '2026-12-09T10:01:00.000Z');
    assert.equal(first.s, 60);
    assert.deepEqual(first.ops, { insert: { n: 2, ms: 30, max: 20, err: 1 } });
    assert.deepEqual(first.passes, { reload: { n: 1, ms: 400, max: 400 } });
    assert.deepEqual(first.flush, { n: 1, ms: 7, max: 7, bytes: 512 });
    assert.ok(first.cpuMs.user >= 0 && first.cpuMs.system >= 0 && first.rssMb > 0);
    clock = T0 + 120_000;
    const idle = JSON.parse(a.closeMinute());
    assert.deepEqual([idle.ops, idle.passes, idle.flush.n], [{}, {}, 0], 'an idle minute is a line too, with its CPU time');
    assert.equal(a.snapshot().ops.insert!.n, 2, 'the counters of the run are not reset by the minute');
  });

  test('nothing is written for an operation: the files appear when the lines are drained, and the detail file only with the setting on', () => {
    const off = make();
    off.op('insert', 1, true);
    off.closeMinute();
    assert.equal(existsSync(dir), false, 'no directory, no file before drain');
    off.drain();
    assert.deepEqual(readdirSync(dir), [PERF_SUMMARY_FILE], 'setting off: the summary only');
    assert.equal(lines(join(dir, PERF_SUMMARY_FILE)).length, 1);
    off.drain();
    assert.equal(lines(join(dir, PERF_SUMMARY_FILE)).length, 1, 'a second drain writes nothing again');

    rmSync(dir, { recursive: true });
    const on = make({ detail: true });
    on.op('insert', 12.345, true);
    on.op('tree', 3, false);
    on.flushed('threads.p.prj', 4.5, 2048);
    on.pass('linkSweep', 90, 'startup');
    on.pass('start', 700);
    assert.equal(existsSync(dir), false);
    on.close();
    assert.deepEqual(readdirSync(dir).sort(), [PERF_DETAIL_FILE, PERF_SUMMARY_FILE].sort());
    const detail = lines(join(dir, PERF_DETAIL_FILE));
    assert.deepEqual(detail.map((l) => [l.k, l.n]), [['op', 'insert'], ['op', 'tree'], ['flush', 'threads.p.prj'], ['pass', 'linkSweep'], ['pass', 'start']]);
    assert.deepEqual(detail[0], { t: '2026-12-09T10:00:00.000Z', k: 'op', n: 'insert', ms: 12.35, ok: true });
    assert.equal(detail[1].ok, false);
    assert.equal(detail[2].bytes, 2048);
    assert.equal(detail[3].note, 'startup');
    assert.ok(readFileSync(join(dir, PERF_DETAIL_FILE), 'utf-8').split('\n')[0]!.length < 150, 'a line of an operation is about 150 bytes');
    assert.equal(lines(join(dir, PERF_SUMMARY_FILE)).length, 1, 'close ends the last minute');
  });

  test('perf.jsonl is rotated by size: the current file and the rotated ones are kept up to the count, the oldest is dropped, and no file passes the size', () => {
    const MAX = 3000;
    const a = make({ detail: true, detailMaxBytes: MAX, detailKeepFiles: 3 });
    for (let batch = 0; batch < 40; batch++) {
      for (let i = 0; i < 5; i++) a.op(`op${batch}`, 1, true);
      a.drain();
    }
    const names = readdirSync(dir).filter((n) => n.startsWith(PERF_DETAIL_FILE)).sort();
    assert.deepEqual(names, ['perf.jsonl', 'perf.jsonl.1', 'perf.jsonl.2'], 'three files kept in all');
    for (const n of names) assert.ok(statSync(join(dir, n)).size <= MAX, `${n} is ${statSync(join(dir, n)).size} bytes`);
    // the newest lines are in the current file, older ones in the higher numbers
    const batchOf = (n: string): number => Number(lines(join(dir, n))[0]!.n.slice(2));
    assert.ok(batchOf('perf.jsonl') > batchOf('perf.jsonl.1') && batchOf('perf.jsonl.1') > batchOf('perf.jsonl.2'));
    assert.equal(lines(join(dir, 'perf.jsonl')).at(-1)!.n, 'op39', 'the last line is not lost');
  });

  test('a service that starts again goes on with the size of the file on disk', () => {
    const first = make({ detail: true, detailMaxBytes: 1000, detailKeepFiles: 2 });
    for (let i = 0; i < 10; i++) first.op('x', 1, true);
    first.drain();
    const size = statSync(join(dir, PERF_DETAIL_FILE)).size;
    assert.ok(size > 500 && size <= 1000);
    const second = make({ detail: true, detailMaxBytes: 1000, detailKeepFiles: 2 });
    for (let i = 0; i < 10; i++) second.op('y', 1, true);
    second.drain();
    assert.ok(existsSync(join(dir, 'perf.jsonl.1')), 'the second run rotated the file the first one left');
    assert.equal(existsSync(join(dir, 'perf.jsonl.2')), false);
  });

  test('the summary keeps 90 days: older lines are dropped at the start, and a file that begins inside the days is left as it is', () => {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, PERF_SUMMARY_FILE);
    const at = (daysAgo: number): string => JSON.stringify({ t: new Date(T0 - daysAgo * 86_400_000).toISOString(), s: 60, ops: {} });
    writeFileSync(file, [at(120), at(95), at(91), at(89), at(10), at(0)].join('\n') + '\n');
    make().trimSummary();
    assert.deepEqual(lines(file).map((l) => Math.round((T0 - Date.parse(l.t)) / 86_400_000)), [89, 10, 0]);
    const before = readFileSync(file, 'utf-8');
    make().trimSummary();
    assert.equal(readFileSync(file, 'utf-8'), before);
    writeFileSync(file, at(200) + '\n' + at(100) + '\n');
    make().trimSummary();
    assert.equal(readFileSync(file, 'utf-8'), '', 'all older than the days: an empty file');
    rmSync(file);
    make().trimSummary(); // no file: nothing happens
    assert.equal(existsSync(file), false);
  });

  test('a directory that cannot be written never throws', () => {
    mkdirSync(join(dir, '..'), { recursive: true });
    writeFileSync(join(dir, '..', 'blocker'), 'a file where the directory should be');
    const a = make({ dir: join(dir, '..', 'blocker', 'sub'), detail: true });
    a.op('insert', 1, true);
    assert.doesNotThrow(() => a.close());
  });

  test('what an operation costs the account: microseconds, against the milliseconds of an operation', (t) => {
    const N = 200_000;
    const run = (detail: boolean): number => {
      const a = make({ detail, now: Date.now });
      const began = process.hrtime.bigint();
      for (let i = 0; i < N; i++) a.op(i % 3 === 0 ? 'insert' : 'tree', 1.5, true);
      return Number(process.hrtime.bigint() - began) / 1000 / N;
    };
    run(false); // warm up
    const off = run(false);
    const on = run(true);
    t.diagnostic(`account.op: ${off.toFixed(2)} us per operation with the detail off, ${on.toFixed(2)} us with it on`);
    assert.ok(off < 5, `${off} us per operation, detail off`);
    assert.ok(on < 25, `${on} us per operation, detail on`);
  });
});
