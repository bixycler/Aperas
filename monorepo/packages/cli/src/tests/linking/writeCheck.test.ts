// The check of a write (planning/core.md, Batch 20, piece 1; `linkIntegrity.ts#startWriteWatch`): for each kind of write, the findings it introduces equal what the full check of the whole graph reports as new after the same write,
// and every finding it holds is a finding of the full check. The full check is the oracle: `checkLinkIntegrity` before and after, the keys of the discrepancies and dead ids that were not there before. Tiny store, no service.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runUpdate } from '../../kgUpdate';
import { runRemove } from '../../kgRemove';
import { runRetype } from '../../kgRetype';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { checkLinkIntegrity, checkArtifactLinkIntegrity, countLiveBlocks, startWriteWatch, owningArtifactId, type LinkIntegrityReport, type WriteCheck } from '@aperas/core/shell/linkIntegrity';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, idOf, type Corpus } from '../support/commandsCorpus.ts';
import { runInsertText } from '../support/cliText.ts';

const DEAD = 'BlockNode:00ZZZZZZZZZZZ';

/** The keys the old check of a write reported for an artifact, taken over the whole graph: `blockId` and the code, for a resolvable code with no `Link` and for a reference to a dead id. */
function keysOf(report: LinkIntegrityReport): Set<string> {
  const keys = new Set<string>();
  for (const d of report.discrepancies) for (const code of d.missingCodes) keys.add(`${d.blockId}\u0000${code}`);
  for (const d of report.deadIdTargets) keys.add(`${d.blockId}\u0000aperas://id/${d.targetId}`);
  return keys;
}

describe('the check of a write equals the full check on the same write', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => { fx = makeFixtureStore('write_check'); c = buildCorpus(fx); });
  after(() => fx.cleanup());

  /** Runs `write` under the record of the write layer with the check around it, and under the full check before and after. */
  function checked<T>(write: () => T): { value: T; check: WriteCheck; fullBefore: LinkIntegrityReport; fullAfter: LinkIntegrityReport; oracle: string[]; got: string[] } {
    const fullBefore = checkLinkIntegrity(fx.store);
    const watch = startWriteWatch(fx.store);
    const { value, touched } = fx.store.write.record(write, watch.before);
    const check = watch.finish(touched);
    const fullAfter = checkLinkIntegrity(fx.store);
    const known = keysOf(fullBefore);
    const oracle = [...keysOf(fullAfter)].filter((k) => !known.has(k)).sort();
    const got = check.introduced.map((i) => `${i.blockId}\u0000${i.code}`).sort();
    // every finding the check holds is a finding of the full check
    const has = (list: unknown[], item: unknown): boolean => list.some((x) => JSON.stringify(x) === JSON.stringify(item));
    for (const d of check.report.discrepancies) assert.ok(has(fullAfter.discrepancies, d), `discrepancy ${d.blockId}`);
    for (const d of check.report.deadIdTargets) assert.ok(has(fullAfter.deadIdTargets, d), `dead id ${d.blockId} ${d.targetId}`);
    for (const d of check.report.nonIdForms) assert.ok(has(fullAfter.nonIdForms, d), `non-id form ${d.blockId} ${d.code}`);
    for (const d of check.report.unresolvedTargets) assert.ok(has(fullAfter.unresolvedTargets, d), `unresolved target ${d.blockId}`);
    for (const d of check.report.placeholders) assert.ok(has(fullAfter.placeholders, d), `placeholder ${d.id}`);
    return { value, check, fullBefore, fullAfter, oracle, got };
  }
  const same = (r: { oracle: string[]; got: string[] }, label: string): void => assert.deepEqual(r.got, r.oracle, label);
  const setText = (id: string, text: string): void => { (wrap(fx.store, id) as unknown as BlockNode).text = text; };
  const made = (path: string, markdown: string): string => runInsertText(fx.store, { path, markdown }).lines[0].split('  ')[0].replace('aperas://id/', '');

  test('a create with a link that resolves, and a write that sets a reference to a dead id', () => {
    const ok = checked(() => runInsertText(fx.store, { path: c.alphaSec, markdown: `Cites [section](aperas://id/${c.betaSec}).\n` }));
    same(ok, 'a live citation introduces nothing');
    assert.deepEqual(ok.got, []);
    const id = made(c.dup, 'A line.\n');
    const dead = checked(() => setText(id, `A line with [gone](aperas://id/${DEAD}).`));
    same(dead, 'a dead id set in the text is introduced');
    assert.equal(dead.got.length, 1);
    assert.ok(dead.check.report.deadIdTargets.some((d) => d.targetId === DEAD && d.kind === 'missing'));
  });

  test('an update of a block that cites a removed node does not report the old dead reference again', () => {
    const target = made(c.dup, 'Target.\n');
    const id = made(c.dup, `Cites [target](aperas://id/${target}).\n`);
    runRemove(fx.store, { path: target });
    const kept = checked(() => runUpdate(fx.store, { path: id, markdown: `Cites [target](aperas://id/${target}) and says more.\n`, textOnly: true }));
    same(kept, 'the dead id kept by an update is not new');
    assert.deepEqual(kept.got, []);
    assert.equal(kept.check.report.deadIdTargets.filter((d) => d.blockId === id).length, 1, 'it is still a finding of the changed block');
  });

  test('a remove of a block that other artifacts cite reports each citer, in any artifact', () => {
    const r = checked(() => runRemove(fx.store, { path: c.betaSec }));
    same(r, 'citers of a removed block');
    const blocks = new Set(r.check.introduced.map((i) => i.blockId));
    assert.ok(blocks.has(c.alpha) && blocks.has(c.gamma), [...blocks].join());
    assert.ok(r.check.introduced.every((i) => i.code === `aperas://id/${c.betaSec}` || i.blockId !== c.alpha));
    assert.ok(r.check.owners.includes(c.betaArt), 'the artifact the removed block left is an owner of the write');
    assert.notEqual(owningArtifactId(fx.store, c.alpha), c.betaArt, 'the citers are in other artifacts than the removed block');
  });

  test('a remove of a block nothing cites, and of a subtree, report what the full check reports', () => {
    const lone = made(c.dup, 'Lone.\n');
    same(checked(() => runRemove(fx.store, { path: lone })), 'a block nobody cites');
    const sub = made(c.dup, '## Sub\n\nSub text.\n');
    const inner = made(sub, `Inner cites [one](aperas://id/${c.itemOne}).\n`);
    made(c.itemTwo, `Cites [inner](aperas://id/${inner}).\n`);
    const r = checked(() => runRemove(fx.store, { path: sub }));
    same(r, 'a subtree whose inner block is cited from outside');
    assert.equal(r.got.length, 1);
  });

  test('moves: inside an artifact, and to another artifact, are checked where the block stands', () => {
    const inside = checked(() => runInsertText(fx.store, { path: c.itemTwo, after: c.itemOne }));
    same(inside, 'a move inside the artifact');
    const across = checked(() => runInsertText(fx.store, { path: c.itemTwo, after: c.alphaSec }));
    same(across, 'a move to another artifact');
    assert.ok(across.check.owners.includes(owningArtifactId(fx.store, c.itemTwo)!), 'the destination is checked');
    assert.equal(owningArtifactId(fx.store, c.itemTwo), c.alphaArt);
    // a move of a block that holds a dead reference into another artifact: the block's finding is read where it stands
    const holder = made(c.dup, 'Holds a dead reference.\n');
    setText(holder, `Holds [gone](aperas://id/${DEAD}).`);
    const moved = checked(() => runInsertText(fx.store, { path: holder, after: c.betaOther }));
    same(moved, 'a move of a block with an old dead reference');
    assert.deepEqual(moved.got, []);
    assert.equal(moved.check.report.deadIdTargets.filter((d) => d.blockId === holder).length, 1);
  });

  test('a placeholder made by a write, and one a write takes over, are findings of the check as the full check has them', () => {
    const created = checked(() => runInsertText(fx.store, { path: c.alphaSec, markdown: 'Needs [a name](<[[Brand New Target]]>).\n' }));
    same(created, 'a placeholder made');
    assert.equal(created.check.report.placeholders.length, 1);
    assert.match(created.check.report.placeholders[0].title, /Brand New Target/);
    const holder = created.fullAfter.placeholders.find((p) => /Brand New Target/.test(p.title))!;
    const taken = checked(() => runUpdate(fx.store, { path: holder.id, markdown: '# Brand New Target\n\nNow written.\n', textOnly: false }));
    same(taken, 'a placeholder taken over');
    assert.equal(taken.check.report.placeholders.length, 0);
    assert.ok(!taken.fullAfter.placeholders.some((p) => p.id === holder.id), 'the full check no longer lists it');
  });

  test('a retype is checked like any other change', () => {
    const id = made(c.dup, 'To retype.\n');
    same(checked(() => runRetype(fx.store, { path: id, to: 'listItem' })), 'a retype');
  });

  test('a write that is refused leaves the record closed', () => {
    assert.throws(() => fx.store.write.record(() => { throw new Error('refused'); }));
    const { touched } = fx.store.write.record(() => made(c.dup, 'After a refusal.\n'));
    assert.ok(touched.size > 0);
  });

  test('recordings nest: the outer one sees what the inner one saw, and the reader is called once for a node that was there', () => {
    const seen: string[] = [];
    let inner: Set<string> = new Set();
    const { touched } = fx.store.write.record(() => {
      inner = fx.store.write.record(() => setText(c.itemOne, 'Inner change.')).touched;
      setText(c.itemOne, 'Outer change.');
    }, (id, how) => seen.push(`${id} ${how}`));
    assert.ok(inner.has(c.itemOne) && touched.has(c.itemOne));
    assert.deepEqual(seen, [`${c.itemOne} change`]);
  });
});

describe('the check of a write in a thread costs what a write elsewhere costs', () => {
  let fx: FixtureStore;
  before(() => { fx = makeFixtureStore('write_thread'); });
  after(() => fx.cleanup());

  test('a write into a large thread looks at the blocks it changed, and gives the same count as the artifact', () => {
    const lines = ['# Thread', ''];
    for (let i = 0; i < 1500; i++) lines.push(`## Task ${i}`, '', `Work ${i} is done.`, '');
    const thread = ingestThreadDocument(fx, 'big.md', lines.join('\n'));
    const live = countLiveBlocks(fx.store, thread);
    assert.equal(live, checkArtifactLinkIntegrity(fx.store, thread).totalLiveBlocks, 'the count from the lists equals the count of the sweep');
    assert.ok(live > 1000, `the thread holds ${live} blocks`);
    const root = idOf(fx, '.threads/big.md/Thread');
    const watch = startWriteWatch(fx.store);
    const t0 = performance.now();
    const { touched } = fx.store.write.record(() => {
      const id = runInsertText(fx.store, { path: root, markdown: 'New text.\n' }).lines[0].split('  ')[0].replace('aperas://id/', '');
      (wrap(fx.store, id) as unknown as BlockNode).text = 'New [dead](aperas://id/BlockNode:00YYYYYYYYYYY).';
    }, watch.before);
    const check = watch.finish(touched);
    const ms = performance.now() - t0;
    assert.ok(check.report.totalLiveBlocks < 10, `the check swept ${check.report.totalLiveBlocks} of ${live} blocks`);
    assert.equal(check.introduced.length, 1, 'only the new dead reference');
    assert.ok(ms < 1000, `the write and its check took ${ms.toFixed(0)} ms`);
  });
});
