// The count of live blocks of a thread kept by the delta of each write (planning/core.md, the write profile, item 1; `liveCounts.ts`): after every kind of write, in a thread and elsewhere, `LiveBlockCounts` gives what
// `countLiveBlocks` counts by walking the lists, and a block moved between two threads changes the two counts. A node that is no document of the threads graph is not counted by it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runUpdate } from '../../kgUpdate';
import { runRemove } from '../../kgRemove';
import { countLiveBlocks } from '@aperas/core/shell/linkIntegrity';
import { LiveBlockCounts } from '@aperas/core/shell/liveCounts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, idOf } from '../support/commandsCorpus.ts';
import { runInsertText } from '../support/cliText.ts';

const createdIdOf = (line: string): string => line.split('  ')[0]!.replace('aperas://id/', '');

describe('the count of a thread by delta equals the count by walk', () => {
  let fx: FixtureStore;
  let counts: LiveBlockCounts;
  let one: string;
  let two: string;
  before(() => {
    fx = makeFixtureStore('live_counts');
    buildCorpus(fx);
    one = ingestThreadDocument(fx, 'one.md', '# One\n\n## A\n\nText a.\n\n## B\n\nText b.\n\n- item\n  - nested\n');
    two = ingestThreadDocument(fx, 'two.md', '# Two\n\n## C\n\nText c.\n');
    counts = new LiveBlockCounts(fx.store);
  });
  after(() => { counts.dispose(); fx.cleanup(); });

  const agree = (why: string): void => {
    for (const thread of [one, two]) assert.equal(counts.count(thread), countLiveBlocks(fx.store, thread), `${why}: ${thread}`);
  };

  test('the count taken at the start is the count of the walk', () => {
    assert.ok(countLiveBlocks(fx.store, one) >= 4);
    agree('at the start');
  });

  test('an insert, an update that reconciles, a text-only update and a removal move the count as they move the blocks', () => {
    const root = idOf(fx, '.threads/one.md/One');
    const added = createdIdOf(runInsertText(fx.store, { path: root, markdown: '## New\n\n- x\n  - y\n  - z\n' }).lines[0]!);
    agree('after an insert of a subtree');
    runInsertText(fx.store, { path: added, markdown: '- more\n' });
    agree('after an insert under it');
    runUpdate(fx.store, { path: added, markdown: '## New\n\n- x\n  - y\n', textOnly: false });
    agree('after an update that removes blocks');
    runUpdate(fx.store, { path: added, markdown: '## New\n\n- x\n  - y\n  - w\n  - v\n', textOnly: false });
    agree('after an update that adds blocks');
    runUpdate(fx.store, { path: added, markdown: 'New text', textOnly: true });
    agree('after a text-only update');
    runRemove(fx.store, { path: added });
    agree('after a removal of the subtree');
  });

  test('a block moved from a thread into another changes the two counts, and back', () => {
    const before1 = counts.count(one)!;
    const before2 = counts.count(two)!;
    const b = idOf(fx, '.threads/one.md/One/B');
    const anchor = idOf(fx, '.threads/two.md/Two/C');
    const size = 3; // the heading, the item and the nested item
    runInsertText(fx.store, { path: b, after: anchor });
    agree('after the move');
    assert.equal(counts.count(one), before1 - size, 'the thread that gave the block lost it and what is under it');
    assert.equal(counts.count(two), before2 + size, 'the thread that received it gained them');
    runInsertText(fx.store, { path: b, after: idOf(fx, '.threads/one.md/One/A') });
    agree('after the move back');
    assert.equal(counts.count(one), before1);
    assert.equal(counts.count(two), before2);
  });

  test('a node that is not a document of the threads graph is left to the walk', () => {
    const doc = fx.store.maps.liveAtPath('cmd_demo/alpha.md', { graph: fx.store.defaultGraph, kind: 'ArtifactNode' });
    if (doc !== undefined) assert.equal(counts.count(doc), undefined);
    assert.equal(counts.count('BlockNode:00ZZZZZZZZZZZ'), undefined);
  });

  test('a new handle counts again from the lists', () => {
    const fresh = new LiveBlockCounts(fx.store);
    try {
      for (const thread of [one, two]) assert.equal(fresh.count(thread), countLiveBlocks(fx.store, thread));
    } finally { fresh.dispose(); }
  });
});
