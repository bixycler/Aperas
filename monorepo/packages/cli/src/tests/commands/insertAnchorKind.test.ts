// An anchor of `aperas insert` is a position among blocks, so one that is not a `BlockNode` (an artifact, a folder) is refused, in both modes (a move and a create) and for both
// `--after` and `--before`, with a message that names the anchor's kind. A move onto an artifact anchor used to take the block out of its document (issues/core.md). A refused call
// changes nothing. The store is reached through `fx.store` and the `runX` functions only.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runInsert } from '../../kgInsert';
import { runIngest } from '../../kgIngest';
import { runTree } from '../../kgTree';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, writeArtifact, type Corpus } from '../support/commandsCorpus.ts';

describe('insert: an anchor that is not a block', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    writeArtifact(fx, 'cmd_demo/anch.md', '# Anch\n\n## P\n\nP text.\n\n## Q\n\nQ text.\n');
    runIngest(fx.store, ['cmd_demo/anch.md'], true, false);
  });
  after(() => fx.cleanup());

  const snapshot = (): string[] => runTree(fx.store, { pathArg: '.', noHolders: false, showTombstoned: false }) as string[];
  const refused = (fn: () => unknown, kind: string): void => {
    const was = snapshot();
    assert.throws(fn, (e: unknown) => e instanceof Error && new RegExp(`Anchor '[^']+' resolves to a ${kind} — --after/--before need a Block node`).test(e.message), `expected a refusal naming ${kind}`);
    assert.deepEqual(snapshot(), was, 'the rendered tree is as it was');
  };

  for (const side of ['after', 'before'] as const) {
    test(`move: an artifact anchor and a folder anchor are refused for --${side}`, () => {
      refused(() => runInsert(fx.store, { path: c.itemOne, [side]: c.betaArt }), 'ArtifactNode');
      refused(() => runInsert(fx.store, { path: c.itemOne, [side]: 'cmd_demo/beta.md' }), 'ArtifactNode');
      refused(() => runInsert(fx.store, { path: c.itemOne, [side]: c.folder }), 'FolderNode');
    });
    test(`create: an artifact anchor and a folder anchor are refused for --${side}`, () => {
      refused(() => runInsert(fx.store, { path: c.dup, markdown: '### New\n\nNew text.\n', [side]: c.betaArt }), 'ArtifactNode');
      refused(() => runInsert(fx.store, { path: c.dup, markdown: '### New\n\nNew text.\n', [side]: c.folder }), 'FolderNode');
    });
  }

  test('a block anchor is still accepted, in both modes', () => {
    const r = runInsert(fx.store, { path: c.itemOne, after: c.itemTwo });
    assert.ok(r.lines[0].endsWith(`(moved after ${c.itemTwo})`), r.lines[0]);
    const k = runInsert(fx.store, { path: c.dup, markdown: '### New\n\nNew text.\n', before: c.itemTwo });
    assert.equal(k.lines.length, 1);
  });
});
