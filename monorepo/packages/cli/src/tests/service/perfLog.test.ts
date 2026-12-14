// The account of the operations in a running service and the two files of the performance log (planning/core.md, the Direction "The service instrumented for its performance", steps 2 and 4), on the real scratch
// service of `support/serviceHarness.ts` (scratch run directory, port, project and cache directory, asserted before anything starts). The counters are read with the op `perf` and with `aperas service status`; the
// files are read after a stop, which closes the last minute and writes what the service holds. `perfLog` of the config switches the detail file on, and its default is off; `service.log` gets no line of the account.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, serviceLog, startService, stopService, updateScratchConfig, type ServiceIsolation } from '../support/serviceHarness.ts';
import { request } from '../../service/serviceClient';
import { perfDirOf, PERF_DETAIL_FILE, PERF_SUMMARY_FILE, type PerfSnapshot } from '../../service/perfAccount';
import { LINK_STATUS_FILE } from '../../service/linkStatusFile';
import { formatStatus, serviceStatus } from '../../kgService';
import { resolveProjectConfig } from '@aperas/core/graphConfig';

const jsonl = (file: string): Array<Record<string, any>> => readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

describe('the account of the service, running', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let dir: string;
  let c: Corpus;
  const perf = (): Promise<PerfSnapshot> => request<PerfSnapshot>({ op: 'perf' });
  const hasLine = (name: string): boolean => existsSync(join(dir, name));

  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
    dir = perfDirOf(resolveProjectConfig().projectId);
    process.env.APERAS_TEST_PERF_MINUTE_MS = '200'; // a minute of the summary is 200 ms here
  });
  after(async () => {
    delete process.env.APERAS_TEST_PERF_MINUTE_MS;
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('the setting perfLog is true or false, and off when the config says nothing', () => {
    assert.equal(resolveProjectConfig().perfLog, undefined);
    updateScratchConfig(fx, { perfLog: true });
    assert.equal(resolveProjectConfig().perfLog, true);
    updateScratchConfig(fx, { perfLog: 'yes' });
    assert.throws(() => resolveProjectConfig(), /"perfLog" must be true or false, not "yes"/);
    updateScratchConfig(fx, { perfLog: false });
    assert.equal(resolveProjectConfig().perfLog, false);
  });

  test('with the setting off: operations, flushes and passes are counted, status shows them, the summary is written and the detail file is not', async () => {
    await startService(iso);
    const first = await perf();
    assert.equal(first.detail, false);
    assert.equal(first.dir, dir);
    assert.ok(first.passes.load!.n >= 1 && first.passes.linkSweep!.n >= 1 && first.passes.startupSweep!.n === 1 && first.passes.start!.n === 1, JSON.stringify(first.passes));
    assert.ok(first.passes.start!.totalMs >= first.passes.startupSweep!.totalMs, 'the start holds the sweep of the start');
    await request({ op: 'tree', pathArg: 'design/linked.md', noHolders: false, showTombstoned: false, reload: false }).catch(() => undefined);
    await request({ op: 'show', pathArg: 'design/linked.md', reload: false }).catch(() => undefined);
    await request({ op: 'flush', clobber: true });
    await request({ op: 'reload', discard: false });
    const s = await perf();
    assert.equal(s.ops.tree!.n >= 1 && s.ops.show!.n >= 1, true, JSON.stringify(s.ops));
    assert.equal(s.ops.tree!.errors + s.ops.show!.errors <= s.ops.tree!.n + s.ops.show!.n, true);
    assert.equal(s.ops.flush!.n, 1);
    assert.equal(s.ops.reload!.n, 1);
    assert.equal(s.ops.perf!.n, 1, 'the account counts the request for itself too, after it is answered');
    assert.equal(s.passes.reload!.n, 1, 'the reload is timed as a pass of the whole graph');
    assert.ok(s.passes.load!.n >= 2 && s.passes.linkSweep!.n >= 2 && s.passes.tombstoneGc!.n >= 2, JSON.stringify(s.passes));
    assert.ok(s.flush.n >= 3 && s.flush.bytes > 0 && s.flush.maxMs >= s.flush.lastMs - 1e-9 && s.flush.totalMs >= s.flush.maxMs, `a clobber writes each graph: ${JSON.stringify(s.flush)}`);
    for (const t of [...Object.values(s.ops), ...Object.values(s.passes)]) assert.ok(t.totalMs >= t.maxMs && t.maxMs >= 0 && t.n > 0);

    const st = await serviceStatus();
    assert.equal(st.state, 'ready');
    assert.ok(st.perf && st.perf.ops.tree!.n === s.ops.tree!.n);
    const text = formatStatus(st);
    assert.match(text, /^ {2}account since /m);
    assert.match(text, /^ {4}op tree: \d+ call\(s\), total [\d.]+ ms, worst [\d.]+ ms/m);
    assert.match(text, /^ {4}pass linkSweep: \d+ call\(s\)/m);
    assert.match(text, /^ {4}flush: \d+ call\(s\), total [\d.]+ ms, worst [\d.]+ ms, \d+ byte\(s\) written; the last/m);
    assert.match(text, /performance log: .*perf-summary\.jsonl always; perf\.jsonl off, the setting perfLog/);

    assert.equal(serviceLog(iso).some((l) => /perf|\bop (tree|show)\b/i.test(l.replace(/Loaded|Flush intervals/g, ''))), false, 'service.log gets no line of the account');
    await new Promise((r) => setTimeout(r, 450)); // the minute of 200 ms closes; the lines are written on the flush interval or at the stop
    assert.equal(await stopService(iso), true);
    assert.equal(hasLine(PERF_DETAIL_FILE), false, 'the detail file is off by default');
    const minutes = jsonl(join(dir, PERF_SUMMARY_FILE));
    assert.ok(minutes.length >= 2, `${minutes.length} line(s) of the summary`);
    const total = (op: string): number => minutes.reduce((n, l) => n + (l.ops[op]?.n ?? 0), 0);
    assert.equal(total('tree') >= 1 && total('perf') >= 1 && total('flush') === 1, true, JSON.stringify(minutes.map((l) => Object.keys(l.ops))));
    for (const l of minutes) assert.ok(typeof l.t === 'string' && l.s >= 0 && l.cpuMs.user >= 0 && l.rssMb > 0 && l.flush.bytes >= 0);
    assert.ok(minutes.some((l) => l.passes.linkSweep && l.passes.linkSweep.n >= 1));
  });

  test('with the setting on: one line for each operation, flush and pass, in perf.jsonl, written at the stop at the latest', async () => {
    const before = readFileSync(join(dir, PERF_SUMMARY_FILE), 'utf-8').split('\n').filter(Boolean).length;
    updateScratchConfig(fx, { perfLog: true });
    await startService(iso);
    assert.equal((await perf()).detail, true);
    await request({ op: 'tree', pathArg: 'design/linked.md', noHolders: false, showTombstoned: false, reload: false }).catch(() => undefined);
    await request({ op: 'insert', path: c.beta, markdown: '- traced one\n- traced two\n', after: c.betaSec, flush: false, reload: false });
    await request({ op: 'update', path: c.betaOther, markdown: '## Other', textOnly: true, flush: false, reload: false });
    await request({ op: 'flush', clobber: true });
    assert.equal(await stopService(iso), true);
    const detail = jsonl(join(dir, PERF_DETAIL_FILE));
    // Each line of an operation names the nodes it acted on (`perfTrace.ts`): a reference that does not resolve as given, an insert its parent, its anchor and what it created.
    const opLine = (n: string): Record<string, any> => detail.find((l) => l.k === 'op' && l.n === n)!;
    assert.deepEqual(opLine('tree').ids, { target: 'design/linked.md' });
    assert.deepEqual(opLine('update').ids, { target: c.betaOther });
    const ins = opLine('insert').ids;
    assert.ok(ins.parent === c.beta && ins.anchor === c.betaSec && ins.created.n >= 2 && ins.created.first.every((id: string) => id.startsWith('BlockNode:')), JSON.stringify(ins));
    assert.equal(opLine('flush').ids, undefined, 'a flush names no node');
    const kinds = (k: string, n?: string): number => detail.filter((l) => l.k === k && (n === undefined || l.n === n)).length;
    assert.ok(kinds('op', 'tree') === 1 && kinds('op', 'insert') === 1 && kinds('op', 'flush') === 1 && kinds('op', 'perf') === 1, JSON.stringify(detail.filter((l) => l.k === 'op')));
    assert.ok(kinds('pass', 'load') >= 1 && kinds('pass', 'linkSweep') >= 1 && kinds('pass', 'start') === 1 && kinds('pass', 'tombstoneGc') >= 1);
    assert.ok(kinds('flush') >= 3, 'the clobber writes each graph');
    for (const l of detail) {
      assert.equal(typeof l.t, 'string');
      assert.ok(Number.isFinite(Date.parse(l.t)) && typeof l.n === 'string' && typeof l.ms === 'number', JSON.stringify(l));
      if (l.k === 'flush') assert.ok(l.bytes > 0, JSON.stringify(l));
      if (l.k === 'op') assert.equal(typeof l.ok, 'boolean');
    }
    assert.ok(detail.filter((l) => l.k === 'pass' && l.n === 'linkSweep').every((l) => typeof l.note === 'string'), 'a pass says where it ran');
    assert.deepEqual(readdirSync(dir).sort(), [PERF_DETAIL_FILE, PERF_SUMMARY_FILE, LINK_STATUS_FILE].sort(), 'the two files of the performance log, and the cache file of the link status');
    assert.ok(jsonl(join(dir, PERF_SUMMARY_FILE)).length > before, 'the second run added its lines to the summary of the first');
    const st = await serviceStatus();
    assert.equal(st.state, 'stopped');
    assert.equal(st.perf, null, 'a stopped service has no account to show');
  });
});
