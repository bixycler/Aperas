// `formerParent` on every tombstone (planning/core.md, Batch 16 piece 2; design/core.md, "A removed node leaves its container"): the write layer keeps, on a node it
// tombstones, the id of the container that listed it, a literal and not a reference; the path of a tombstone is derived through it and the kept titles, follows the rename
// of a live ancestor made after the removal, and is null where a pruned ancestor breaks the chain. The dump and the load keep the field.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runRemove } from '../../kgRemove';
import { runShow } from '../../kgShow';
import { runUpdate } from '../../kgUpdate';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { loadMirror } from '@aperas/core/shell/mirrorLoad';
import { graphOfId } from '@aperas/core/shell/db';
import { wrap, tombstoneNode, type BlockNode } from '@aperas/core/shell/node';
import { slugify } from '@aperas/core/nodeRef';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, idOf, type Corpus } from '../support/commandsCorpus.ts';
import { newEngine } from '../support/mirrorFixture.ts';

describe('formerParent', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => { fx = makeFixtureStore('cmd_demo'); c = buildCorpus(fx); });
  after(() => fx.cleanup());

  const former = (id: string): unknown => runShow(fx.store, id).formerParent;
  const pathOf = (id: string): string | null => (wrap(fx.store, id) as unknown as BlockNode).toPath();

  test('a live node has none, and its parent is the reverse of the list that holds it', () => {
    assert.equal(former(c.alpha), undefined);
    assert.equal(former(c.alphaSec), undefined);
    assert.equal((wrap(fx.store, c.alphaSec) as unknown as BlockNode).parent?.id, c.alpha);
  });

  test('a removed block and each block under it keep the container that listed them, and the removal of a block, an artifact and a folder is the same', () => {
    assert.deepEqual(runRemove(fx.store, { path: c.alpha }), { id: c.alpha });
    assert.equal(former(c.alpha), c.alphaArt, 'the top of the subtree: its artifact');
    assert.equal(former(c.alphaSec), c.alpha, 'a member: the container that listed it before the write took the first member out');
    assert.equal(typeof former(c.alpha), 'string', 'an id string and not a reference');
    assert.equal((wrap(fx.store, c.alphaSec) as unknown as BlockNode).parent, undefined, 'a tombstone has no parent');
    runRemove(fx.store, { path: c.gammaArt });
    assert.equal(former(c.gammaArt), c.folder, 'an artifact keeps its folder');
    assert.equal(former(c.gamma), c.gammaArt, 'a block of it keeps the artifact');
  });

  test('a removal of a node that is a tombstone already leaves its former container as it was', () => {
    runRemove(fx.store, { path: c.alphaSec });
    assert.equal(former(c.alphaSec), c.alpha);
    runRemove(fx.store, { path: c.alpha });
    assert.equal(former(c.alpha), c.alphaArt);
  });

  test('a node tombstoned on its own, by `tombstoneNode`, keeps it too', () => {
    tombstoneNode(fx.store, c.betaOther, new Date().toISOString());
    assert.equal(former(c.betaOther), c.beta);
  });

  test('the path of a tombstone is derived through formerParent and the kept titles, and is no longer null', () => {
    const slug = (id: string): string => slugify(wrap(fx.store, id).title as string);
    assert.equal(pathOf(c.alpha), `cmd_demo/alpha.md/${slug(c.alpha)}`);
    assert.equal(pathOf(c.alphaSec), `cmd_demo/alpha.md/${slug(c.alpha)}/${slug(c.alphaSec)}`);
    assert.equal(pathOf(c.betaOther), `${pathOf(c.beta)}/${slug(c.betaOther)}`);
  });

  test('the path follows the rename of a live ancestor made after the removal', () => {
    const before = pathOf(c.betaOther)!;
    runUpdate(fx.store, { path: c.beta, markdown: '# Beta Renamed\n', textOnly: true });
    assert.match(wrap(fx.store, c.beta).title as string, /Beta Renamed/);
    assert.equal(pathOf(c.betaOther), `${pathOf(c.beta)}/${slugify(wrap(fx.store, c.betaOther).title as string)}`);
    assert.notEqual(pathOf(c.betaOther), before, 'the path moved with the ancestor');
  });

  test('a pruned ancestor breaks the chain: the path is null', () => {
    assert.equal(typeof pathOf(c.alphaSec), 'string');
    const graph = graphOfId(fx.store, c.alpha)!;
    fx.store.write.removeNode(graph, c.alpha);
    assert.equal(pathOf(c.alphaSec), null);
  });

  test('a dump keeps the field and a load reads it back', () => {
    dumpMirror(fx.store.engine, fx.root, fx.store.mapping);
    const engine = newEngine();
    const loaded = loadMirror(engine, fx.root, fx.store.mapping);
    assert.deepEqual(loaded.errors, []);
    const graph = graphOfId(fx.store, c.alphaSec)!;
    assert.equal(engine.first(graph, c.alphaSec, 'formerParent'), c.alpha);
    assert.equal(engine.first(graph, c.gammaArt, 'formerParent'), c.folder);
    assert.equal(engine.first(graph, c.beta, 'formerParent'), undefined, 'a live node has none');
  });

  test('a removed folder keeps the folder above it, and so does each node under it', () => {
    runRemove(fx.store, { path: 'cmd_demo' });
    assert.equal(former(c.folder), idOf(fx, '.'));
    assert.equal(former(c.beta), c.betaArt);
    assert.equal(former(c.betaArt), c.folder);
  });
});
