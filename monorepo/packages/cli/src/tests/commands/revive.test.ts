// `aperas revive` (`runRevive`, `reviveNode`): a tombstoned block is live again with its own id, listed at the end of the container it was removed from or after a live
// sibling; only the block returns, and the blocks it held stay tombstones until each is revived on its own; a revival is refused when it would put a node where it cannot
// stand, and a refusal changes nothing; the path of the block is its path again, and a dump and a load keep it. The cases share one corpus and run in order.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runRemove } from '../../kgRemove';
import { runRevive } from '../../kgRevive';
import { runShow } from '../../kgShow';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { loadMirror } from '@aperas/core/shell/mirrorLoad';
import { graphOfId } from '@aperas/core/shell/db';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, idOf, type Corpus } from '../support/commandsCorpus.ts';
import { newEngine } from '../support/mirrorFixture.ts';
import { runInsertText } from '../support/cliText.ts';

const refuses = (fn: () => unknown, message: RegExp): void => assert.throws(fn, (e: unknown) => e instanceof Error && message.test(e.message), `expected a refusal matching ${message}`);

describe('revive', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => { fx = makeFixtureStore('cmd_demo'); c = buildCorpus(fx); });
  after(() => fx.cleanup());

  const block = (id: string): BlockNode => wrap(fx.store, id) as unknown as BlockNode;
  const liveKids = (id: string): string[] => block(id).treeChildren.map((k) => k.id);
  const isLive = (id: string): boolean => runShow(fx.store, id).tombstonedAt === undefined;

  test('a removed block returns to the end of the container it was removed from, with its text, its id and its path, and keeps no former container', () => {
    const text = block(c.itemOne).text;
    const path = block(c.itemOne).toPath();
    const kidsBefore = liveKids(c.dup);
    assert.ok(kidsBefore.includes(c.itemOne) && kidsBefore.length > 1);
    runRemove(fx.store, { path: c.itemOne });
    assert.ok(!isLive(c.itemOne));
    assert.deepEqual(runRevive(fx.store, { path: c.itemOne }), { id: c.itemOne, parent: c.dup, skipped: [] });
    assert.ok(isLive(c.itemOne));
    assert.equal(runShow(fx.store, c.itemOne).formerParent, undefined);
    assert.equal(block(c.itemOne).parent?.id, c.dup);
    assert.equal(block(c.itemOne).text, text);
    assert.equal(block(c.itemOne).toPath(), path);
    assert.deepEqual(liveKids(c.dup), [...kidsBefore.filter((k) => k !== c.itemOne), c.itemOne], 'at the end of the list');
  });

  test('only the block returns: the blocks it held stay tombstones, and each is revived on its own once its container is live', () => {
    runInsertText(fx.store, { path: c.betaOther, markdown: '### Deep\n\nDeep text.\n' });
    const deep = idOf(fx, 'cmd_demo/beta.md/Beta/Other/Deep');
    assert.deepEqual(liveKids(c.betaOther), [deep]);
    runRemove(fx.store, { path: c.betaOther });
    assert.ok(!isLive(c.betaOther) && !isLive(deep));
    assert.equal(runShow(fx.store, deep).formerParent, c.betaOther);
    refuses(() => runRevive(fx.store, { path: deep }), /is a tombstone itself: revive it first/);
    assert.ok(!isLive(deep), 'a refusal changes nothing');
    runRevive(fx.store, { path: c.betaOther });
    assert.deepEqual(liveKids(c.betaOther), [], 'the revived block has no live child');
    assert.ok(!isLive(deep));
    runRevive(fx.store, { path: deep });
    assert.ok(isLive(deep));
    assert.equal(block(deep).parent?.id, c.betaOther);
    assert.deepEqual(liveKids(c.betaOther), [deep]);
    assert.ok(block(deep).toPath()!.startsWith(`${block(c.betaOther).toPath()}/`), 'its path is below the path of its container');
  });

  test('after a sibling, the block is listed right after it, in the container of that sibling', () => {
    runRemove(fx.store, { path: c.itemTwo });
    runRevive(fx.store, { path: c.itemTwo, after: c.itemOne });
    assert.deepEqual(liveKids(c.dup).slice(-2), [c.itemOne, c.itemTwo]);
    runRemove(fx.store, { path: c.itemTwo });
    assert.deepEqual(runRevive(fx.store, { path: c.itemTwo, after: c.betaOther }), { id: c.itemTwo, parent: c.beta, skipped: [] });
    assert.equal(block(c.itemTwo).parent?.id, c.beta);
    assert.equal(liveKids(c.beta)[liveKids(c.beta).indexOf(c.betaOther) + 1], c.itemTwo, 'the anchor names the container, wherever it is');
  });

  test('the full id, the aperas id link and the bare node code of a tombstone all name it', () => {
    runRemove(fx.store, { path: c.betaSec });
    runRevive(fx.store, { path: `aperas://id/${c.betaSec}` });
    assert.ok(isLive(c.betaSec));
    runRemove(fx.store, { path: c.betaSec });
    runRevive(fx.store, { path: c.betaSec.split(':')[1] });
    assert.ok(isLive(c.betaSec));
  });

  describe('refused, and nothing is written', () => {
    test('a live block, an artifact and a folder', () => {
      refuses(() => runRevive(fx.store, { path: c.beta }), /is live: there is nothing to revive/);
      runRemove(fx.store, { path: c.gammaArt });
      refuses(() => runRevive(fx.store, { path: c.gammaArt }), /doesn't resolve to a block/);
      refuses(() => runRevive(fx.store, { path: c.gamma }), /is no block/);
      assert.ok(!isLive(c.gamma), 'the root block of an artifact has the artifact as its former container, which lists it as its root and not in a list of children');
      refuses(() => runRevive(fx.store, { path: c.folder }), /doesn't resolve to a block/);
    });

    test('a node that does not exist', () => {
      refuses(() => runRevive(fx.store, { path: 'BlockNode:0000000000000' }), /not a block that exists/);
    });

    test('an anchor that is a tombstone, the block itself, or no block', () => {
      runRemove(fx.store, { path: c.alphaSec });
      refuses(() => runRevive(fx.store, { path: c.alphaSec, after: c.alphaSec }), /cannot be the same node/);
      runRemove(fx.store, { path: c.betaOther });
      refuses(() => runRevive(fx.store, { path: c.alphaSec, after: c.betaOther }), /is a tombstone: a node is revived after a live block/);
      refuses(() => runRevive(fx.store, { path: c.alphaSec, after: c.alpha }), /is the root block of its artifact/);
      refuses(() => runRevive(fx.store, { path: c.alphaSec, after: c.beta + 'x' }), /not a block that exists|Anchor/);
      assert.ok(!isLive(c.alphaSec));
    });

    test('a former container that is a tombstone or gone, unless a live sibling is named', () => {
      runRemove(fx.store, { path: c.alpha });
      refuses(() => runRevive(fx.store, { path: c.alphaSec }), /is a tombstone itself: revive it first/);
      fx.store.write.removeNode(graphOfId(fx.store, c.alpha)!, c.alpha);
      refuses(() => runRevive(fx.store, { path: c.alphaSec }), /is gone/);
      assert.ok(!isLive(c.alphaSec));
      runRevive(fx.store, { path: c.alphaSec, after: c.betaSec });
      assert.ok(isLive(c.alphaSec));
      assert.equal(block(c.alphaSec).parent?.id, c.beta);
    });

    test('a block that would take the path of a live block', () => {
      runRemove(fx.store, { path: c.itemOne });
      runInsertText(fx.store, { path: c.dup, markdown: '## Item One\n\nA new one.\n' });
      refuses(() => runRevive(fx.store, { path: c.itemOne }), /path|slug|collid|already/i);
      assert.ok(!isLive(c.itemOne), 'a refusal changes nothing');
      assert.equal(typeof runShow(fx.store, c.itemOne).formerParent, 'string');
    });
  });

  test('a dump keeps the revival and a load reads it back: no marker, no former container, listed in its container', () => {
    dumpMirror(fx.store.engine, fx.root, fx.store.mapping);
    const engine = newEngine();
    const loaded = loadMirror(engine, fx.root, fx.store.mapping);
    assert.deepEqual(loaded.errors, []);
    const graph = graphOfId(fx.store, c.betaSec)!;
    assert.equal(engine.first(graph, c.betaSec, 'tombstonedAt'), undefined);
    assert.equal(engine.first(graph, c.betaSec, 'formerParent'), undefined);
    assert.ok(engine.values(graph, c.beta, 'children').includes(c.betaSec));
    assert.equal(engine.first(graph, c.itemOne, 'tombstonedAt') !== undefined, true, 'a block still removed stays so');
  });
});
