// The three findings of `check-links` beside the missing `.links` (planning/core.md, Batch 18, piece 6; design/linking.md, What `check-links` verifies): an `aperas://id/<ID>` whose target is
// missing or tombstoned, a reference stored in a form other than the id form, and a placeholder that nothing has replaced. A clean mirror reads clean; repair reports them and changes none.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runRemove } from '../../kgRemove';
import { runIngest } from '../../kgIngest';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { checkLinkIntegrity, checkArtifactLinkIntegrity, owningArtifactId, repairLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import type { ApeironNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { writeArtifact, idOf } from '../support/commandsCorpus.ts';
import { runInsertText } from '../support/cliText.ts';

const asNodes = (ids: readonly string[]): ApeironNode[] => ids as unknown as ApeironNode[];

describe('check-links: dead ids, non-id forms and placeholders', () => {
  let fx: FixtureStore;
  before(() => {
    fx = makeFixtureStore('findings_demo');
    writeArtifact(fx, 'findings_demo/doc.md', '# Doc\n\nIntro.\n\n## Host\n\nHost text.\n');
    runIngest(fx.store, ['findings_demo/doc.md'], true, false);
  });
  after(() => fx.cleanup());

  const host = () => idOf(fx, 'findings_demo/doc.md/Doc/Host');
  const made = (markdown: string): string => runInsertText(fx.store, { path: host(), markdown }).lines[0].split('  ')[0].replace('aperas://id/', '');
  const setText = (id: string, text: string): void => { (wrap(fx.store, id) as unknown as BlockNode).text = text; };
  const counts = () => {
    const r = checkLinkIntegrity(fx.store);
    return { dead: r.deadIdTargets.length, nonId: r.nonIdForms.length, holders: r.placeholders.length, report: r };
  };

  test('a clean mirror reads clean, and a plain anchor is not a finding', () => {
    const c = counts();
    assert.deepEqual([c.dead, c.nonId, c.holders], [0, 0, 0]);
    setText(made('Plain.\n'), 'An ordinary [anchor](#nowhere-at-all) and an [external](https://example.com/x#y).');
    const again = counts();
    assert.deepEqual([again.dead, again.nonId, again.holders], [0, 0, 0]);
  });

  test('an id that names no node is reported as missing', () => {
    const id = made('Plain.\n');
    setText(id, 'See [gone](aperas://id/BlockNode:00ZZZZZZZZZZZ).');
    const found = checkLinkIntegrity(fx.store).deadIdTargets.filter((d) => d.blockId === id);
    assert.equal(found.length, 1);
    assert.equal(found[0].kind, 'missing');
    assert.equal(found[0].targetId, 'BlockNode:00ZZZZZZZZZZZ');
    assert.equal(found[0].linkText, 'gone');
  });

  test('an id of a tombstoned node is reported as tombstoned, and the scoped check sees it too', () => {
    const target = made('Target.\n');
    const referrer = made(`Cites [target](aperas://id/${target}).\n`);
    assert.equal(checkLinkIntegrity(fx.store).deadIdTargets.filter((d) => d.blockId === referrer).length, 0, 'live target: no finding');
    runRemove(fx.store, { path: target });
    const found = checkLinkIntegrity(fx.store).deadIdTargets.filter((d) => d.blockId === referrer);
    assert.equal(found.length, 1);
    assert.equal(found[0].targetId, target);
    assert.ok(found[0].kind === 'tombstoned' || found[0].kind === 'missing', found[0].kind);
    assert.equal(wrap(fx.store, target).tombstonedAt !== undefined && wrap(fx.store, target).tombstonedAt !== null ? 'tombstoned' : 'missing', found[0].kind);
    const scoped = checkArtifactLinkIntegrity(fx.store, owningArtifactId(fx.store, referrer)!);
    assert.equal(scoped.deadIdTargets.filter((d) => d.blockId === referrer).length, 1);
  });

  test('a dead id that a stored Link backs is reported once, in the group of dead ids, by the sweep of the graph and of an artifact', () => {
    const ghost = 'BlockNode:00ZZZZZZZZZZY';
    const id = made('Plain.\n');
    const b = wrap(fx.store, id) as unknown as BlockNode;
    b.text = `See [ghost](aperas://id/${ghost}) here.`;
    const link = b.mintWikilink(ghost, [4]);
    b.links = asNodes([link]);
    const lone = made('Plain.\n');
    const l = wrap(fx.store, lone) as unknown as BlockNode;
    l.text = 'Text with no code.';
    const loneLink = l.mintWikilink('BlockNode:00ZZZZZZZZZZX', [0]);
    l.links = asNodes([loneLink]);
    for (const r of [checkLinkIntegrity(fx.store), checkArtifactLinkIntegrity(fx.store, owningArtifactId(fx.store, id)!)]) {
      assert.equal(r.deadIdTargets.filter((d) => d.blockId === id).length, 1, 'once among the dead ids');
      assert.equal(r.unresolvedTargets.filter((u) => u.blockId === id).length, 0, 'not among the stored links whose target names no node');
      assert.equal(r.unresolvedTargets.filter((u) => u.blockId === lone).length, 1, 'a Link the text no longer says anything about stays in its group');
    }
    b.text = 'Plain.'; l.text = 'Plain.'; b.links = asNodes([]); l.links = asNodes([]);
  });

  test('a reference left in a form other than the id form is reported with the code as written', () => {
    const id = made('Plain.\n');
    setText(id, 'See [host](aperas://tree/findings_demo/doc.md/--doc/---host) and [file](../findings_demo/doc.md).');
    const found = checkLinkIntegrity(fx.store).nonIdForms.filter((n) => n.blockId === id);
    assert.deepEqual(found.map((n) => n.code), ['aperas://tree/findings_demo/doc.md/--doc/---host', '../findings_demo/doc.md']);
    assert.equal(found[0].linkText, 'host');
  });

  test('a placeholder that nothing has replaced is reported', () => {
    const before = counts().holders;
    const id = made('See [later](aperas://tree/findings_demo/doc.md/--doc/---host/----never-written).\n');
    const holders = checkLinkIntegrity(fx.store).placeholders;
    assert.equal(holders.length, before + 1);
    const text = (wrap(fx.store, id) as unknown as BlockNode).text!;
    const target = /aperas:\/\/id\/([A-Za-z]+:[0-9A-Za-z]+)/.exec(text)![1];
    assert.ok(holders.some((h) => h.id === target), `${target} among ${holders.map((h) => h.id).join(',')}`);
  });

  test('repair changes none of the three findings', () => {
    const b = counts();
    assert.ok(b.dead > 0 && b.nonId > 0 && b.holders > 0);
    const result = repairLinkIntegrity(fx.store);
    assert.equal(result.reportAfter.deadIdTargets.length, b.dead);
    assert.equal(result.reportAfter.nonIdForms.length, b.nonId);
    assert.equal(result.reportAfter.placeholders.length, b.holders);
  });
});
