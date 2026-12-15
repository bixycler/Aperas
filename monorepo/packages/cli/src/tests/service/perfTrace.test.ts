// The nodes an operation acted on, in its line of `perf.jsonl` (`service/perfTrace.ts`; planning/core.md, the Direction "The service instrumented for its performance"): the references of a request
// resolved to ids before the operation runs, what an insert created added at its end, a list capped to its count and its first ids, and a reference that does not resolve kept as given. No service runs
// here: the trace is driven on a fixture store, the write recorded as the service's `checkedWrite` records it; the service in use is in `perfLog.test.ts`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { OpTrace, traceList, TRACE_FIRST, TRACE_REF_MAX, type TraceIds } from '../../service/perfTrace';
import { PerfAccount, PERF_DETAIL_FILE } from '../../service/perfAccount';
import { runRemove } from '../../kgRemove';
import type { ServiceRequest } from '../../service/serviceProtocol';
import { runInsertText } from '../support/cliText.ts';

describe('the nodes an operation acted on', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => { fx = makeFixtureStore('cmd_demo'); c = buildCorpus(fx); });
  after(() => fx.cleanup());

  const traced = (req: ServiceRequest): TraceIds | undefined => new OpTrace(fx.store, req).finish(fx.store);

  test('a list keeps its count and its first ids only', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `BlockNode:${i}`);
    assert.deepEqual(traceList(ids), { n: 12, first: ids.slice(0, TRACE_FIRST) });
    assert.deepEqual(traceList([]), { n: 0, first: [] });
  });

  test('the target of update, remove, retype, show and zoom is resolved to its id, from a path as from an id', () => {
    assert.deepEqual(traced({ op: 'update', path: c.betaSec, markdown: 'x', textOnly: true, flush: false, reload: false }), { target: c.betaSec });
    assert.deepEqual(traced({ op: 'remove', path: 'cmd_demo/beta.md', flush: false, reload: false }), { target: c.betaArt });
    assert.deepEqual(traced({ op: 'retype', path: `aperas://id/${c.betaOther}`, to: 'paragraph', flush: false, reload: false }), { target: c.betaOther });
    assert.deepEqual(traced({ op: 'show', pathArg: c.alpha, reload: false }), { target: c.alpha });
    assert.deepEqual(traced({ op: 'zoom', ref: c.gamma, viewRef: 'no-such-view', flush: false, reload: false }), { target: c.gamma, view: 'no-such-view' });
  });

  test('tree names its target, its view, or both; the artifact of project is its id', () => {
    assert.deepEqual(traced({ op: 'tree', pathArg: 'cmd_demo/beta.md', noHolders: false, showTombstoned: false, reload: false }), { target: c.betaArt });
    assert.deepEqual(traced({ op: 'tree', viewRef: 'v1', noHolders: false, showTombstoned: false, reload: false }), { view: 'v1' });
    assert.deepEqual(traced({ op: 'project', path: 'cmd_demo/dup.md', dryRun: true, force: false, flush: false, reload: false }), { artifact: c.dupArt });
  });

  test('track and ingest name their artifacts at the end, capped; an operation that names no node has no ids', () => {
    const paths = ['cmd_demo/beta.md', 'cmd_demo/dup.md', ...Array.from({ length: 6 }, (_, i) => `cmd_demo/none${i}.md`)];
    const t = traced({ op: 'track', paths, flush: false, reload: false, force: false });
    assert.deepEqual(t, { artifacts: { n: 8, first: [c.betaArt, c.dupArt, 'cmd_demo/none0.md', 'cmd_demo/none1.md', 'cmd_demo/none2.md'] } });
    assert.equal(traced({ op: 'ping' }), undefined);
    assert.equal(traced({ op: 'flush', clobber: false }), undefined);
  });

  test('a reference that does not resolve is kept as given, cut when long', () => {
    assert.deepEqual(traced({ op: 'show', pathArg: 'design/nothing.md', reload: false }), { target: 'design/nothing.md' });
    const long = `design/${'x'.repeat(400)}.md`;
    const t = traced({ op: 'show', pathArg: long, reload: false })!;
    assert.equal((t.target as string).length, TRACE_REF_MAX + 1);
  });

  test('an insert names its parent, its anchor and the nodes it created; a move names its target', () => {
    const req: ServiceRequest = { op: 'insert', path: c.beta, markdown: '## Traced\n\n- one\n- two\n', after: c.betaSec, flush: false, reload: false };
    const trace = new OpTrace(fx.store, req);
    const existed = new Set<string>();
    const { touched } = fx.store.write.record(() => runInsertText(fx.store, req as Parameters<typeof runInsertText>[1]), (id) => { existed.add(id); });
    trace.created(touched, existed);
    const ids = trace.finish(fx.store)!;
    assert.equal(ids.parent, c.beta);
    assert.equal(ids.anchor, c.betaSec);
    const created = ids.created as { n: number; first: string[] };
    assert.ok(created.n >= 3, JSON.stringify(created));
    assert.ok(created.first.every((id) => id.startsWith('BlockNode:') && !existed.has(id) && !id.includes(':links:')), JSON.stringify(created));
    assert.ok(!created.first.includes(c.beta), 'the parent was there before');

    const move = traced({ op: 'insert', path: c.itemTwo, after: c.itemOne, flush: false, reload: false });
    assert.deepEqual(move, { target: c.itemTwo, anchor: c.itemOne });
  });

  test('a removal by path is traced to the node it removed', () => {
    const req: ServiceRequest = { op: 'remove', path: 'cmd_demo/dup.md', flush: false, reload: false };
    const trace = new OpTrace(fx.store, req);
    runRemove(fx.store, req as Parameters<typeof runRemove>[1]);
    assert.deepEqual(trace.finish(fx.store), { target: c.dupArt });
  });

  test('the line of an operation carries its ids, and a line without them is unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'perf-trace-'));
    try {
      const a = new PerfAccount({ dir, detail: true, now: () => Date.parse('2026-12-10T10:00:00.000Z') });
      assert.equal(a.detailOn, true);
      a.op('update', 3, true, { target: 'BlockNode:A' });
      a.op('ping', 0.1, true);
      a.drain();
      const [withIds, without] = readFileSync(join(dir, PERF_DETAIL_FILE), 'utf-8').split('\n').filter(Boolean);
      assert.equal(withIds, '{"t":"2026-12-10T10:00:00.000Z","k":"op","n":"update","ms":3,"ok":true,"ids":{"target":"BlockNode:A"}}');
      assert.equal(without, '{"t":"2026-12-10T10:00:00.000Z","k":"op","n":"ping","ms":0.1,"ok":true}');
      assert.equal(new PerfAccount({ dir, detail: false }).detailOn, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
