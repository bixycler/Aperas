// `aperas revive` makes the links of the revived block again from its text (the tombstone released them): the target lists the block in its backlinks, `check-links` finds nothing, and a link that cannot point anywhere is skipped, so that the block is always recovered, and `check-links` names it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runRemove } from '../../kgRemove';
import { runRevive } from '../../kgRevive';
import { runShow } from '../../kgShow';
import { runBacklinks } from '../../kgBacklinks';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { runInsertText } from '../support/cliText.ts';

describe('revive and links', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => { fx = makeFixtureStore('cmd_demo'); c = buildCorpus(fx); });
  after(() => fx.cleanup());

  const isLive = (id: string): boolean => runShow(fx.store, id).tombstonedAt === undefined;
  const owners = (target: string): string[] => runBacklinks(fx.store, target, false).map((e) => e.ownerId);
  const created = (lines: string[]): string => lines[0].split('  ')[0].replace('aperas://id/', '');

  test('a revived block that links to another is in the backlinks of the target again, and check-links is clean', () => {
    const id = created(runInsertText(fx.store, { path: c.dup, markdown: `See [Beta Section](aperas://id/${c.betaSec}) here.\n` }).lines);
    assert.ok(owners(c.betaSec).includes(id));
    runRemove(fx.store, { path: id });
    assert.ok(!owners(c.betaSec).includes(id), 'a tombstone releases its links');
    runRevive(fx.store, { path: id });
    assert.ok(isLive(id));
    assert.ok(owners(c.betaSec).includes(id), 'the link is made again from the text');
    assert.equal(((wrap(fx.store, id) as unknown as BlockNode).links as unknown[] | undefined)?.length, 1);
    const report = checkLinkIntegrity(fx.store);
    assert.deepEqual(report.discrepancies, [], 'check-links finds no discrepancy');
  });

  test('a block with no link is revived without one', () => {
    runRemove(fx.store, { path: c.itemTwo });
    runRevive(fx.store, { path: c.itemTwo });
    assert.ok(isLive(c.itemTwo));
    assert.equal(((wrap(fx.store, c.itemTwo) as unknown as BlockNode).links as unknown[] | undefined)?.length ?? 0, 0);
  });

  test('a link to a node that is gone is skipped: the block revives with no pair for it, and check-links names it', () => {
    const target = created(runInsertText(fx.store, { path: c.dup, markdown: 'Target to be gone.\n' }).lines);
    const id = created(runInsertText(fx.store, { path: c.dup, markdown: `Points at [it](aperas://id/${target}).\n` }).lines);
    runRemove(fx.store, { path: id });
    fx.store.write.removeNode(fx.store.defaultGraph, target);
    const warn = console.warn;
    const warned: string[] = [];
    console.warn = (...args: unknown[]) => { warned.push(args.map(String).join(' ')); };
    let result: ReturnType<typeof runRevive>;
    try { result = runRevive(fx.store, { path: id }); } finally { console.warn = warn; }
    assert.equal(result.skipped.length, 1, 'the skipped link is returned');
    assert.equal(result.skipped[0].link, 'it');
    assert.ok(result.skipped[0].reason.includes(target) && result.skipped[0].reason.includes('names no node'), `the reason: ${result.skipped[0].reason}`);
    assert.ok(isLive(id), 'the block is recovered');
    assert.ok(warned.some((w) => w.includes(target)), `the skipped link is warned of: ${warned.join(' | ')}`);
    assert.equal(((wrap(fx.store, id) as unknown as BlockNode).links as unknown[] | undefined)?.length ?? 0, 0, 'the dead link gets no pair');
    assert.ok(checkLinkIntegrity(fx.store).discrepancies.some((d) => JSON.stringify(d).includes(target)), 'check-links names the dead link');
  });

  test('a link that repeats its fragment is skipped and returned with its reason, and the revive succeeds', () => {
    const id = created(runInsertText(fx.store, { path: c.dup, markdown: 'Plain text.\n' }).lines);
    (wrap(fx.store, id) as unknown as BlockNode).text = `Copied [back](aperas://id/${c.betaSec}#id/${c.betaSec}) here.`;
    runRemove(fx.store, { path: id });
    const warn = console.warn;
    console.warn = () => {};
    let result: ReturnType<typeof runRevive>;
    try { result = runRevive(fx.store, { path: id }); } finally { console.warn = warn; }
    assert.ok(isLive(id), 'the block is recovered');
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].link, 'back');
    assert.ok(result.skipped[0].reason.includes('repeats the anchor'), `the reason: ${result.skipped[0].reason}`);
    assert.ok(!owners(c.betaSec).includes(id), 'the repeated link gets no pair');
  });

  test('a revive with no skipped link returns an empty list', () => {
    runRemove(fx.store, { path: c.itemTwo });
    assert.deepEqual(runRevive(fx.store, { path: c.itemTwo }).skipped, []);
  });
});
