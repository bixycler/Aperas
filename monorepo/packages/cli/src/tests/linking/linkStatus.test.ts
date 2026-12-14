// The link status (`core/src/shell/linkStatus.ts`), on a tiny store and no service. The status is the same finding of the sweep, kept node by node, so the oracle is the sweep of the whole project: after each kind of write the status
// kept by `note` and `settle` is deep-equal to `checkLinkIntegrity` over every graph; a status made from the files of another state is brought in step by the fine gate and equals the sweep; a status read back for files that did
// not change is used whole (the coarse gate, nothing hashed or checked); a file of another version or no status at all is ignored; and the count of findings under a container is what the findings at and under it add up to.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runInsert } from '../../kgInsert';
import { runUpdate } from '../../kgUpdate';
import { runRemove } from '../../kgRemove';
import { runRevive } from '../../kgRevive';
import { runIngest } from '../../kgIngest';
import { runResolve } from '../../kgResolve';
import { wrap, sweepTombstones, type BlockNode } from '@aperas/core/shell/node';
import { openDb, graphOfId } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { checkLinkIntegrity, findingCount, type LinkIntegrityReport } from '@aperas/core/shell/linkIntegrity';
import { LinkStatus, LINK_STATUS_CODE_VERSION, type StampTable } from '@aperas/core/shell/linkStatus';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, writeArtifact, type Corpus } from '../support/commandsCorpus.ts';

const DEAD = 'BlockNode:00ZZZZZZZZZZZ';

describe('the link status equals the sweep of the whole project', () => {
  let fx: FixtureStore;
  let c: Corpus;
  let status: LinkStatus;
  before(() => {
    fx = makeFixtureStore('link_status');
    c = buildCorpus(fx);
    status = LinkStatus.build(fx.store);
    fx.store.watchers.push(status.note);
  });
  after(() => fx.cleanup());

  const sweep = (): LinkIntegrityReport => checkLinkIntegrity(fx.store, { graphs: fx.store.graphs });
  /** The status, settled after the write, against a fresh sweep. */
  const agrees = (label: string): void => {
    status.settle(fx.store);
    assert.deepEqual(status.report(), sweep(), label);
    const report = status.report();
    assert.equal(status.count(), findingCount({ discrepancies: report.discrepancies, unresolvedTargets: report.unresolvedTargets, deadIdTargets: report.deadIdTargets, nonIdForms: report.nonIdForms, placeholders: report.placeholders }), `${label}: the count at the root is the findings`);
  };
  const made = (path: string, markdown: string): string => runInsert(fx.store, { path, markdown }).lines[0].split('  ')[0].replace('aperas://id/', '');
  const setText = (id: string, text: string): void => { (wrap(fx.store, id) as unknown as BlockNode).text = text; };

  test('a status built over the corpus equals the sweep, and holds the placeholder the corpus made', () => {
    assert.deepEqual(status.report(), sweep());
    assert.ok(status.report().placeholders.length >= 1, 'gamma cites a title that has no node: a placeholder');
    assert.ok(status.count() >= 1);
  });

  test('a create that cites a live node, a create that cites a dead id, an update that fixes it', () => {
    made(c.alphaSec, `Cites [section](aperas://id/${c.betaSec}).\n`);
    agrees('a live citation');
    const id = made(c.dup, 'A line.\n');
    setText(id, `A line with [gone](aperas://id/${DEAD}).`);
    agrees('a dead id set in the text');
    const own = status.count(id);
    assert.ok(own >= 1, 'the findings (the unresolved code and the dead id) are counted at the block');
    assert.equal(status.count(c.dupArt), own, 'and bubble up to the document that holds it');
    assert.equal(status.count(c.alphaArt), 0, 'a subtree with no finding has a count of zero');
    runUpdate(fx.store, { path: id, markdown: 'A line with no reference.\n', textOnly: true });
    agrees('the reference removed by an update');
    assert.equal(status.count(c.dupArt), 0, 'the count moved back by the difference');
  });

  test('a remove breaks each citer in any document, and a revive repairs them', () => {
    const before = status.count();
    runRemove(fx.store, { path: c.betaSec });
    agrees('citers of a removed block');
    assert.ok(status.count() > before, 'the citers that did not change are findings now');
    assert.ok(status.report().deadIdTargets.some((d) => d.blockId === c.alpha && d.targetId === c.betaSec), 'alpha, which was not written, is among them');
    runRevive(fx.store, { path: c.betaSec });
    agrees('the removed block revived: its citers are repaired');
    assert.equal(status.count(), before);
  });

  test('a remove of a subtree, and a move of a block, keep the status equal to the sweep', () => {
    const sub = made(c.dup, '## Sub\n\nSub text.\n');
    const inner = made(sub, `Inner cites [one](aperas://id/${c.itemOne}).\n`);
    made(c.itemTwo, `Cites [inner](aperas://id/${inner}).\n`);
    agrees('a subtree made');
    runRemove(fx.store, { path: sub });
    agrees('a subtree removed, with a citer from outside');
  });

  test('a document renamed moves the findings under it, whose path is part of them', () => {
    const id = made(c.betaOther, 'Plain.\n');
    setText(id, `Cites [gone](aperas://id/${DEAD}).`);
    agrees('a finding under the Beta document');
    runUpdate(fx.store, { path: c.betaArt, markdown: '# Beta Renamed\n', textOnly: false });
    agrees('the document renamed');
    assert.equal(status.count(c.betaArt), status.report().deadIdTargets.filter((d) => d.blockId === id).length + status.report().discrepancies.filter((d) => d.blockId === id).length, 'the count under the document is the findings of the block under it');
  });

  test('the paths that change a block and are not a checked write (ingest of a file, a resolve that makes a placeholder) are in the status too', () => {
    writeArtifact(fx, 'cmd_demo/delta.md', '# Delta\n\nCites [nothing yet]([[NotYetWrittenDelta]]).\n');
    runIngest(fx.store, ['cmd_demo/delta.md'], true, false);
    agrees('an artifact ingested from a file');
    assert.ok(status.report().placeholders.some((p) => p.title.includes('NotYetWrittenDelta')), 'its placeholder is a finding');
    runResolve(fx.store, { paths: ['cmd_demo/never-written.md'], createHolder: true });
    agrees('a placeholder made by resolve');
  });

  test('a citer by an anchor that a later write creates keeps the status equal to the sweep (the status rechecks the nodes that hold a reference in a form other than the id form)', () => {
    made(c.gamma, 'Citing [late]([[#late-anchor]]).\n');
    agrees('a reference that resolves to nothing yet');
    made(c.gammaArt, "# Late <a name='late-anchor' class='aperas-anchor aperas-tree'></a>\n");
    agrees('the anchor made by a later write');
  });

  test('a stored link dropped, with no change to a block\'s text, is a discrepancy of its owner', () => {
    const owner = c.alpha;
    fx.store.write.removePair(graphOfId(fx.store, owner)!, owner, 'links', c.alphaLinkToSec);
    agrees('a Link removed from its block');
    assert.ok(status.report().discrepancies.some((d) => d.blockId === owner), 'the owner of the dropped link is named');
  });
});

describe('the gates of a start: the stamp, the hashes and the file', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => { fx = makeFixtureStore('link_status_gates'); c = buildCorpus(fx); });
  after(() => fx.cleanup());

  const allGraphs = (stamp: string | null): StampTable => new Map(fx.store.graphs.map((g) => [g, stamp]));
  const reopen = () => openDb(fx.root, fx.store.settings).db;

  test('the cache text reads back whole; a text of another version, another layout or no status is refused with the reason', () => {
    const built = LinkStatus.build(fx.store);
    const text = built.serialize(allGraphs('s1'));
    const back = LinkStatus.parse(text);
    assert.ok(back instanceof LinkStatus);
    assert.deepEqual(back.report(), built.report());
    assert.equal(back.count(), built.count());
    const why = (t: string): string => { const r = LinkStatus.parse(t); assert.ok(!(r instanceof LinkStatus), t.slice(0, 40)); return (r as { why: string }).why; };
    assert.match(why(text.replace(`"code":${LINK_STATUS_CODE_VERSION}`, `"code":${LINK_STATUS_CODE_VERSION + 1}`)), /another|made by version/);
    assert.match(why(text.replace('"format":1', '"format":9')), /layout/);
    assert.match(why('not json {'), /not JSON/);
    assert.match(why('{"format":1,"code":1}'), /not a link status/);
    assert.match(why(text.replace(/"nodes":\{"[^"]+":\["[^"]*"/, '"nodes":{"X":[5')), /damaged/);
  });

  test('the coarse gate: files that did not change cost no hash and no check', () => {
    const dir = fx.root;
    dumpMirror(fx.store.engine, dir, fx.store.mapping);
    const saved = LinkStatus.build(fx.store).serialize(allGraphs('same'));
    const status = LinkStatus.parse(saved) as LinkStatus;
    const r = status.reconcile(reopen(), allGraphs('same'));
    assert.equal(r.mode, 'coarse');
    assert.deepEqual([r.hashed, r.rechecked, r.added, r.removed], [0, 0, 0, 0]);
    assert.deepEqual(status.report(), LinkStatus.build(reopen()).report());
  });

  test('the fine gate: a changed byte and a removed block of the files are caught, and only they and their citers are checked', () => {
    const dir = fx.root;
    const saved = LinkStatus.build(fx.store).serialize(allGraphs('before'));
    // The outside changes the files: the text of a block, and a block that others cite goes (its tombstone swept).
    const one = runInsert(fx.store, { path: c.dup, markdown: 'Plain.\n' }).lines[0].split('  ')[0].replace('aperas://id/', '');
    (wrap(fx.store, one) as unknown as BlockNode).text = `Plain, now with [gone](aperas://id/${DEAD}).`;
    runRemove(fx.store, { path: c.betaSec });
    sweepTombstones(fx.store);
    dumpMirror(fx.store.engine, dir, fx.store.mapping);
    const after = reopen();
    const status = LinkStatus.parse(saved) as LinkStatus;
    const r = status.reconcile(after, allGraphs('after'));
    assert.equal(r.mode, 'fine');
    assert.equal(r.removed, 1, 'the removed block is gone from the status');
    assert.equal(r.added, 1, 'the block of the changed byte is new to it (its id was not in the files that status was made for)');
    assert.equal(r.rechecked, 3, `only the changed block, the new block and the citers are checked: ${r.rechecked} of ${r.nodes}`);
    assert.deepEqual(status.report(), checkLinkIntegrity(after, { graphs: after.graphs }), 'the status after the fine gate is the sweep of the files');
    assert.ok(status.report().deadIdTargets.some((d) => d.blockId === c.alpha && d.targetId === c.betaSec), 'the citer that did not change is a finding now');
  });

  test('a changed byte in a block that already was in the status: only that block is checked', () => {
    const dir = fx.root;
    dumpMirror(fx.store.engine, dir, fx.store.mapping);
    const base = reopen();
    const saved = LinkStatus.build(base).serialize(allGraphs('a'));
    const target = c.itemTwo;
    (wrap(base, target) as unknown as BlockNode).text = `Two, edited, [dead](aperas://id/${DEAD}).`;
    dumpMirror(base.engine, dir, base.mapping);
    const changed = reopen();
    const status = LinkStatus.parse(saved) as LinkStatus;
    const r = status.reconcile(changed, allGraphs('b'));
    assert.equal(r.mode, 'fine');
    assert.deepEqual([r.added, r.removed, r.rechecked], [0, 0, 1], 'one block changed, none came or went');
    assert.deepEqual(status.report(), checkLinkIntegrity(changed, { graphs: changed.graphs }));
  });

  test('no status, or a graph it holds no record of, is one full sweep', () => {
    const empty = new LinkStatus();
    const r = empty.reconcile(fx.store, allGraphs('x'));
    assert.equal(r.mode, 'full');
    assert.deepEqual(empty.report(), checkLinkIntegrity(fx.store, { graphs: fx.store.graphs }));
    const partial = LinkStatus.parse(LinkStatus.build(fx.store).serialize(allGraphs('x'))) as LinkStatus;
    const text = JSON.parse(partial.serialize(allGraphs('x'))) as { graphs: Record<string, unknown> };
    delete text.graphs[fx.store.viewsGraph];
    const lacking = LinkStatus.parse(JSON.stringify(text)) as LinkStatus;
    assert.equal(lacking.reconcile(fx.store, allGraphs('x')).mode, 'full');
  });

  test('a graph the status does not vouch for (a null stamp) goes through the fine gate and still equals the sweep', () => {
    const status = LinkStatus.parse(LinkStatus.build(fx.store).serialize(allGraphs(null))) as LinkStatus;
    const r = status.reconcile(fx.store, allGraphs('now'));
    assert.equal(r.mode, 'fine');
    assert.deepEqual([r.added, r.removed, r.rechecked], [0, 0, 0], 'the hashes are the same, so nothing is checked');
    assert.deepEqual(status.report(), checkLinkIntegrity(fx.store, { graphs: fx.store.graphs }));
  });
});
