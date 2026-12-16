// The results the service answers for `tree`, `resolve`, `insert`, `path` and `unfold` are data, and the text of the CLI is built from them (`service/cliText.test.ts` holds the text itself, byte for byte). This file looks at the data:
// the fields of each form on the small corpus of `support/commandsCorpus.ts`, run in this process on a fixture store.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { runTree, treeLines } from '../../kgTree';
import { runResolve, resolveLines } from '../../kgResolve';
import { runInsert, insertLines } from '../../kgInsert';
import { runPathAddress } from '../../kgPath';
import { runUnfold, unfoldLines, unfoldEntryText } from '../../kgUnfold';
import { runRemove } from '../../kgRemove';
import { buildRenderTree, resolveTreeView, toText } from '@aperas/core/shell/node';

const plain = { noHolders: false, showTombstoned: false };

describe('the structured results of tree, resolve, insert, path and unfold', () => {
  let fx: FixtureStore;
  let c: Corpus;
  before(() => { fx = makeFixtureStore('cmd_demo'); c = buildCorpus(fx); });
  after(() => fx.cleanup());

  describe('tree', () => {
    test('with no view it answers the plain render as items: the address and path of the node, titles and labels, and the lines are those of the items', () => {
      const r = runTree(fx.store, { pathArg: 'cmd_demo/beta.md', ...plain });
      assert.equal(r.path, 'cmd_demo/beta.md');
      assert.equal(r.address, 'aperas://tree/cmd_demo/beta.md');
      const root = r.tree as { id: string; found: boolean; tier: string; title: string; displayLabel: string; hiddenCount: number; truncated: boolean; children: Array<{ id: string; depth: number }> };
      assert.deepEqual([root.id, root.found, root.tier, root.title, root.displayLabel, root.hiddenCount, root.truncated], [c.betaArt, true, 'title-only', 'beta.md', 'ArtifactNode', 0, false]);
      assert.deepEqual(root.children.map((k) => [k.id, k.depth]), [[c.beta, 1]]);
      assert.equal(treeLines(r)[0], r.address);
      assert.equal(treeLines(r).length, 5, 'the address, the artifact, its heading and the two sections below it');
    });

    test('detail long fills the text of the items of the plain render, and short leaves them without', () => {
      const walk = (n: { children?: unknown[] } & Record<string, unknown>, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> => { out.push(n); for (const k of n.children ?? []) walk(k as never, out); return out; };
      const long = walk(runTree(fx.store, { pathArg: 'cmd_demo/beta.md', detail: 'long', ...plain }).tree as never);
      const short = walk(runTree(fx.store, { pathArg: 'cmd_demo/beta.md', detail: 'short', ...plain }).tree as never);
      assert.ok(short.every((n) => n.text === undefined && n.abstract === undefined));
      const heading = long.find((n) => n.id === c.betaSec)!;
      assert.equal(typeof heading.text, 'string');
      assert.equal(heading.abstract !== undefined, true);
    });

    test('a detail other than long or short is refused', () => {
      assert.throws(() => runTree(fx.store, { pathArg: 'cmd_demo/beta.md', detail: 'full', ...plain }), /'--detail' must be 'long' or 'short', got 'full'/);
    });

    test('a depth cuts a node that has children (truncated), and not one that has none', () => {
      const r = runTree(fx.store, { pathArg: 'cmd_demo/beta.md', maxDepth: 1, ...plain });
      const heading = (r.tree as unknown as { children: Array<{ id: string; truncated: boolean; children: unknown[] }> }).children[0]!;
      assert.deepEqual([heading.id, heading.truncated, heading.children.length], [c.beta, true, 0]);
      assert.ok(treeLines(r).some((l) => l.trim() === '│ │ …'));
    });

    test('a view answers the structured render of the view, with the same address, and an item for each link it shows', () => {
      const view = resolveTreeView(fx.store, 'default');
      runUnfold(fx.store, c.alpha, view);
      const r = runTree(fx.store, { pathArg: 'cmd_demo/alpha.md', viewRef: 'default', ...plain });
      assert.equal(r.address, 'aperas://tree/cmd_demo/alpha.md');
      assert.deepEqual(JSON.parse(JSON.stringify(r.tree)), JSON.parse(JSON.stringify(buildRenderTree(fx.store, c.alphaArt, view, plain))), 'the render tree of the view, as `buildRenderTree` makes it');
      const lines: string[] = [];
      toText([r.tree!], lines);
      assert.deepEqual(treeLines(r), [r.address, ...lines]);
    });

    test('a root that is hidden as a tombstone has no tree', () => {
      runRemove(fx.store, { path: 'cmd_demo/dup.md/Dup/Item-Two' });
      const gone = runTree(fx.store, { pathArg: c.itemTwo, ...plain });
      assert.equal(gone.tree, null);
      assert.deepEqual(treeLines(gone), [gone.address]);
    });
  });

  describe('resolve', () => {
    test('plain mode answers one entry for each path, with the display path, and a refusal in the entry of one that names no node while the others are still resolved', () => {
      const r = runResolve(fx.store, { paths: ['cmd_demo/beta.md/Beta', 'cmd_demo/nowhere.md', c.betaSec], createHolder: false });
      assert.equal(r.nodes.length, 3);
      assert.deepEqual(r.nodes[0], { id: c.beta, label: 'heading', title: '# Beta', path: 'cmd_demo/beta.md/--beta' });
      assert.deepEqual(r.nodes[1], { input: 'cmd_demo/nowhere.md', refusal: "'cmd_demo/nowhere.md' isn't a tracked artifact/folder path, deep path, bare node code, or full node id." });
      assert.equal((r.nodes[2] as { id: string }).id, c.betaSec);
      assert.throws(() => resolveLines(r), /^Error: 'cmd_demo\/nowhere.md' isn't a tracked/, 'the CLI ends with the first refusal and prints nothing');
    });

    test('create-holder answers each hop of the chain with whether it was created, and a second call finds them all', () => {
      const first = runResolve(fx.store, { paths: ['cmd_demo/fresh.md/Top/Inner'], createHolder: true, titles: ['# Top', '## Inner'] });
      assert.deepEqual(first.nodes.map((n) => ('created' in n ? n.created : null)), [false, true, true, true]);
      const again = runResolve(fx.store, { paths: ['cmd_demo/fresh.md/Top/Inner'], createHolder: true, titles: ['# Top', '## Inner'] });
      assert.deepEqual(again.nodes.map((n) => ('created' in n ? n.created : null)), [false, false, false, false]);
    });
  });

  describe('insert', () => {
    test('created: the nodes in the order they were placed, each with its label and title, and the counts of the links of their text', () => {
      const r = runInsert(fx.store, { path: 'cmd_demo/beta.md/Beta', markdown: '## First\n\nSee [alpha](aperas://id/' + c.alpha + ').\n\n## Second\n' });
      assert.equal(r.mode, 'created');
      assert.deepEqual('created' in r && r.created.map((n) => [n.label, n.title]), [['heading', '## First'], ['heading', '## Second']]);
      assert.deepEqual(r.mode === 'created' && [r.linkResolution?.resolved, r.linkResolution?.dangling], [1, 0]);
      assert.match(insertLines(r)[0]!, /^aperas:\/\/id\/BlockNode:\S+  \[heading\]  ## First  \(created\)$/);
    });

    test('moved: the node, the side and the id of the anchor; and promoted: the node, in place', () => {
      const moved = runInsert(fx.store, { path: c.itemTwo, before: c.itemOne });
      assert.deepEqual(moved, { mode: 'moved', created: [], node: { id: c.itemTwo, label: 'heading', title: '## Item Two' }, side: 'before', anchor: c.itemOne });
      assert.equal(insertLines(moved)[0], `aperas://id/${c.itemTwo}  [heading]  ## Item Two  (moved before ${c.itemOne})`);
      const held = runResolve(fx.store, { paths: ['cmd_demo/held.md/Top'], createHolder: true, titles: ['# Top'] });
      const holder = (held.nodes[held.nodes.length - 1] as { id: string }).id;
      const promoted = runInsert(fx.store, { path: holder });
      assert.deepEqual(promoted, { mode: 'promoted', created: [], node: { id: holder, label: 'heading', title: '# Top' } });
    });
  });

  describe('path', () => {
    test('the id and the address of the node', () => {
      assert.deepEqual(runPathAddress(fx.store, 'cmd_demo/beta.md/Beta/Beta Section'), { id: c.betaSec, address: 'aperas://tree/cmd_demo/beta.md/--beta/---beta-section' });
    });
  });

  describe('unfold', () => {
    test('a node: its title and text apart, the marks as fields, and the line built from them is the one the CLI prints', () => {
      const r = runUnfold(fx.store, c.alpha, null);
      assert.equal(r.title, '# Alpha');
      assert.ok(r.text!.startsWith('To [beta]'), r.text);
      assert.equal(r.tombstoned, undefined);
      const section = r.children.find((k) => k.id === c.alphaSec)!;
      assert.deepEqual([section.label, section.title, section.text, section.hiddenCount], ['heading', '## Alpha Sec', 'Alpha text.', undefined]);
      const link = r.children.find((k) => k.id === c.alphaLinkToBeta)!;
      assert.deepEqual([link.label, link.targetId, link.title, link.text, link.hiddenCount], ['Link', c.betaArt, 'beta.md', 'Beta intro.', 1]);
      assert.equal(unfoldEntryText(link), `→ ${c.betaArt}  beta.md  ║  Beta intro.  [+1]`);
      assert.equal(unfoldLines(r)[0], r.address);
    });

    test('a link: the target is its one entry, its own children one level under it, and no hidden count on the target itself', () => {
      const r = runUnfold(fx.store, c.alphaLinkToBeta, null);
      assert.deepEqual([r.title, r.text], [`→ ${c.betaArt}`, undefined]);
      const [target] = r.children;
      assert.deepEqual([target!.id, target!.hiddenCount, target!.children!.map((k) => k.id)], [c.betaArt, undefined, [c.beta]]);
      assert.ok(target!.children![0]!.hiddenCount! >= 2, 'the heading has sections below it that the one-level preview does not list');
    });

    test('a removed link target is marked tombstoned when it is shown, and the entry says so in its line', () => {
      runRemove(fx.store, { path: c.betaSec });
      const all = runUnfold(fx.store, c.alpha, null, true);
      const link = all.children.find((k) => k.id === c.alphaLinkToSec)!;
      assert.equal(link.tombstoned, true);
      assert.ok(unfoldEntryText(link).endsWith('(tombstoned)'));
      assert.equal(runUnfold(fx.store, c.alpha, null).children.some((k) => k.id === c.alphaLinkToSec), false);
    });
  });
});
