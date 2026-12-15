// The cache of serialized documents (`dumpCache.ts`): after any write, the text it gives of each file of the mirror is the text the full dump gives, byte for
// byte. The writes are the commands' (update, insert, a move, remove, the sweeps, a thread, a view) and the write layer's own (a link taken off and put on, a
// list reordered, a node removed outright, a field cleared), each followed by a comparison of every file; the engine's observer is checked on its own too.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DumpCache } from '@aperas/core/shell/dumpCache';
import { dumpText } from '@aperas/core/shell/mirrorDump';
import { EMPTY_FILE_TEXT } from '@aperas/core/shell/mirrorFiles';
import { createEngine } from '@aperas/core/apeironNgn/engine';
import { APERAS_SCHEMA } from '@aperas/core/shell/aperasSchema';
import { DEFAULT_GRAPH } from '@aperas/core/apeironNgn/interface';
import { sweepTombstones, tombstoneVacuousContainers } from '@aperas/core/shell/node';
import { runUpdate } from '../../kgUpdate';
import { runRemove } from '../../kgRemove';
import { runUnfoldOp } from '../../kgUnfold';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, type Corpus } from '../support/commandsCorpus.ts';
import { runInsertText } from '../support/cliText.ts';

describe('the cache of serialized documents gives the bytes of the full dump', () => {
  let fx: FixtureStore;
  let c: Corpus;
  let cache: DumpCache;
  let thread = '';
  before(() => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    thread = ingestThreadDocument(fx, 't.md', '# T\n\n- a\n- b\n');
    cache = new DumpCache(fx.store.engine);
  });
  after(() => { cache.dispose(); fx.cleanup(); });

  /** Every file of the mapping, from the cache and from the full dump, equal. */
  const sameAsDump = (step: string): void => {
    for (const { graph, kind } of fx.store.mapping) assert.equal(cache.text(graph, kind), dumpText(fx.store.engine, graph, kind), `${step}: the file of ${kind} in ${graph}`);
  };
  const children = (id: string): string[] => fx.store.engine.values(fx.store.engine.graphOf(id)!, id, 'children') as string[];

  test('when first read, and a file with no document is an empty array', () => {
    sameAsDump('first read');
    const empty = fx.store.mapping.find((m) => fx.store.engine.idsOfKind(m.graph, m.kind).length === 0);
    if (empty !== undefined) assert.equal(cache.text(empty.graph, empty.kind), EMPTY_FILE_TEXT);
  });

  test('after an update of the text alone, and after an update that reconciles and adds a link', () => {
    runUpdate(fx.store, { path: 'Item One', base: c.dup, markdown: 'One, changed.', textOnly: true });
    sameAsDump('update --text-only');
    runUpdate(fx.store, { path: c.alphaSec, markdown: `## Alpha Sec\n\nAlpha text with [a link](aperas://id/${c.betaSec}).\n`, textOnly: false });
    sameAsDump('update with a link');
  });

  test('after an insert of a subtree, a move and the removal of a subtree, and after the sweeps', () => {
    runInsertText(fx.store, { path: c.alpha, markdown: `- **Cached**: x\n  - a [b](aperas://id/${c.betaArt})\n  - c\n`, after: c.alphaSec });
    sameAsDump('insert');
    const inserted = children(c.alpha).at(-1)!;
    runInsertText(fx.store, { path: inserted, before: c.alphaSec });
    sameAsDump('move');
    runRemove(fx.store, { path: inserted });
    sameAsDump('remove');
    tombstoneVacuousContainers(fx.store);
    sweepTombstones(fx.store);
    sameAsDump('sweep');
  });

  test('after writes of the threads graph and of the views graph', () => {
    runInsertText(fx.store, { path: thread, markdown: '## Cached Heading\n' });
    sameAsDump('thread insert');
    runUnfoldOp(fx.store, { op: 'unfold', ref: c.alphaArt, showTombstoned: false, flush: false, reload: false } as never);
    sameAsDump('unfold into a view');
  });

  test('after writes of the write layer: a link taken off, a field of another written, a list reordered, a field cleared, a node removed outright', () => {
    const graph = fx.store.engine.graphOf(c.alpha)!;
    const links = fx.store.engine.values(graph, c.alpha, 'links') as string[];
    assert.ok(links.length > 0, 'the Alpha heading has links');
    fx.store.write.removePair(graph, c.alpha, 'links', links[0]!); // the embedded Link goes with its pair
    sameAsDump('a link taken off');
    const kept = links[1] ?? links[0]!;
    if (links.length > 1) { fx.store.write.clearField(graph, kept, 'target'); fx.store.write.addPair(graph, kept, 'target', c.gammaArt); sameAsDump('a field of an embedded node written'); }
    const list = children(c.beta);
    assert.ok(list.length >= 2);
    fx.store.write.moveItem(graph, c.beta, 'children', list.at(-1)!, 0);
    sameAsDump('a list reordered');
    fx.store.write.clearField(graph, c.gamma, 'links');
    sameAsDump('a field cleared');
    fx.store.write.removeNode(graph, c.itemTwo);
    sameAsDump('a node removed outright');
  });

  test('two writes between reads, and a read of one graph that leaves the changes of another for later', () => {
    runUpdate(fx.store, { path: 'Item One', base: c.dup, markdown: 'One, again.', textOnly: true });
    runInsertText(fx.store, { path: thread, markdown: '## Later Heading\n' });
    const main = fx.store.mapping.find((m) => m.graph === fx.store.defaultGraph && m.kind === 'BlockNode')!;
    assert.equal(cache.text(main.graph, main.kind), dumpText(fx.store.engine, main.graph, main.kind));
    runUpdate(fx.store, { path: 'Item One', base: c.dup, markdown: 'One, a third time.', textOnly: true });
    sameAsDump('after a read of one graph');
  });
});

describe('the observer of the engine', () => {
  test('is told the record written and the item whose derived container changed, and nothing once it is let go', () => {
    const engine = createEngine(APERAS_SCHEMA);
    const told: Array<[string, string | undefined]> = [];
    const stop = engine.observeChanges((graph, id) => told.push([graph, id]));
    const host = 'BlockNode:0000000000HA1';
    const item = 'BlockNode:0000000000HB1';
    engine.createNode(DEFAULT_GRAPH, host, 'BlockNode');
    engine.createNode(DEFAULT_GRAPH, item, 'BlockNode');
    told.length = 0;
    engine.insertItem(DEFAULT_GRAPH, host, 'children', item);
    assert.ok(told.some(([, id]) => id === host), 'the host, whose list changed');
    assert.ok(told.some(([, id]) => id === item), 'the item, whose parent is read from the list');
    told.length = 0;
    engine.addPair(DEFAULT_GRAPH, item, 'text', 'x');
    assert.deepEqual(told, [[DEFAULT_GRAPH, item]]);
    stop();
    engine.addPair(DEFAULT_GRAPH, host, 'text', 'y');
    assert.equal(told.length, 1, 'nothing after the observer was let go');
  });
});
