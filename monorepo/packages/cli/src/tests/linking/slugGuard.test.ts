// The slug-path collision guard of a write (planning/core.md, Batch 21). The scan that the guard replaced built the paths and the anchor names of every live block for each write; it is kept
// here as `oldScan` and is the oracle: for every candidate write (a new subtree under each block, a renamed block, a block of the same id with a new title) the guard of the code and the old scan
// either both accept it or both refuse it with the same message. The cases the old scan was never asked (a move, a retype, the blocks below a renamed heading) are the new checks; the index of
// anchor names that the guard reads is compared with an index made again from the store after every kind of write, after a reload and after an ingest.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slugify } from '@aperas/core/nodeRef';
import { compareIds } from '@aperas/core/apeironNgn/order';
import { openDb, liveIdsOfKind, type Db } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { createAnchorIndex } from '@aperas/core/shell/anchorIndex';
import { wrap, rejectSlugPathCollisions, liveShapeOf, type BlockNode } from '@aperas/core/shell/node';
import { parseMarkdownTree, extractAnchorNames, HEADING_TREE_ANCHOR_PROP, type ParsedBlockNode } from '@aperas/core/astParser';
import { getProp, type HasProps } from '@aperas/core/props';
import { runUpdate } from '../../kgUpdate';
import { runRetype } from '../../kgRetype';
import { runRemove } from '../../kgRemove';
import { runIngest } from '../../kgIngest';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { idOf, writeArtifact } from '../support/commandsCorpus.ts';
import { runInsertText, runTreeText } from '../support/cliText.ts';

/** The scan that the guard replaced, as it was: every name of every live block of the graph in one index, the first owner of a name (by id) kept. */
function oldNamesOf(node: BlockNode): string[] {
  const names: string[] = [];
  const path = node.toPath();
  if (path) names.push(path);
  if (node.type === 'heading') {
    const treeAnchor = getProp(node as unknown as HasProps, HEADING_TREE_ANCHOR_PROP);
    if (treeAnchor) names.push(...extractAnchorNames(treeAnchor));
  } else if (node.type === 'paragraph' || node.type === 'listItem') {
    const text = node.text as unknown as string | undefined;
    if (text) names.push(...extractAnchorNames(text));
  }
  return names;
}
function oldParsedNames(node: ParsedBlockNode, path: string): string[] {
  const names = [path];
  if (node.type === 'heading') {
    const treeAnchor = getProp(node as unknown as HasProps, HEADING_TREE_ANCHOR_PROP);
    if (treeAnchor) names.push(...extractAnchorNames(treeAnchor));
  } else if (node.type === 'paragraph' || node.type === 'listItem') {
    if (node.text) names.push(...extractAnchorNames(node.text));
  }
  return names;
}
function oldScan(store: Db, ancestorPath: string, children: ParsedBlockNode[], graph?: string): void {
  const liveIndex = new Map<string, string>();
  for (const id of liveIdsOfKind(store, 'BlockNode', [graph ?? store.defaultGraph])) {
    for (const name of oldNamesOf(wrap(store, id) as unknown as BlockNode)) if (!liveIndex.has(name)) liveIndex.set(name, id);
  }
  const seenThisCall = new Map<string, string>();
  const walk = (node: ParsedBlockNode, parentPath: string): void => {
    const path = `${parentPath}/${slugify(node.title)}`;
    const fullId = `BlockNode:${node.blockId}`;
    for (const name of oldParsedNames(node, path)) {
      const liveOwner = liveIndex.get(name);
      if (liveOwner && liveOwner !== fullId) throw new Error(`Full-slug-path collision: '${name}' is already used by another live block (${liveOwner}) — rejected before writing anything. Rename one of the colliding blocks and try again.`);
      const docOwner = seenThisCall.get(name);
      if (docOwner && docOwner !== fullId) throw new Error(`Full-slug-path collision: '${name}' is used by two different blocks in the same write (${docOwner} and ${fullId}) — rejected before writing anything. Rename one of them and try again.`);
      seenThisCall.set(name, fullId);
    }
    for (const child of node.children ?? []) walk(child, path);
  };
  for (const child of children) walk(child, ancestorPath);
}

const messageOf = (fn: () => void): string | null => {
  try { fn(); } catch (e) { return (e as Error).message; }
  return null;
};
const refuses = (fn: () => unknown, message: RegExp): void => assert.throws(fn, (e: unknown) => e instanceof Error && message.test(e.message), `expected a refusal matching ${message}`);

const anchor = (name: string, kind = 'tree'): string => `<a name='${name}' class='aperas-anchor aperas-${kind}'></a>`;

describe('slug-path collision guard (Batch 21)', () => {
  let fx: FixtureStore;
  let dir: string;
  const A = (): string => `${dir}/a.md`;
  const B = (): string => `${dir}/b.md`;
  const p = (...titles: string[]): string => titles.map((t) => slugify(t)).join('/');
  const snapshot = (): string[] => runTreeText(fx.store, { pathArg: '.', noHolders: false, showTombstoned: false }) as string[];
  const refusedLeavesTree = (fn: () => unknown, message: RegExp): void => {
    const was = snapshot();
    refuses(fn, message);
    assert.deepEqual(snapshot(), was, 'the rendered tree is as it was');
  };
  const rebuilt = (): string[] => {
    const again = createAnchorIndex(fx.store.engine, fx.store.graphs);
    again.rebuild();
    return again.dump();
  };

  before(() => {
    fx = makeFixtureStore('guard_demo');
    dir = fx.demoDir;
    writeArtifact(fx, A(), [
      '# A', '', '- **Item**: a list item of the top heading', '', '## One', '', '### Deep', '', 'Deep text.', '',
      `## Two ${anchor('shared/name')}`, '', 'Two text.', '',
      '## Three', '',
      `- **Item**: ${anchor('list/anchor', 'id')} an item with an anchor`,
      '- **Plain**: an item without one', '',
      '## Item', '', 'A heading next to a list item of the same lead-in.', '',
    ].join('\n'));
    writeArtifact(fx, B(), [
      '# B', '', '## One', '', 'One of B.', '',
      `## Four ${anchor(`${A()}/${p('# A', '## Fresh2')}`)}`, '', 'Four holds an anchor equal to a path nobody has yet.', '',
      `## Five ${anchor(`${A()}/${p('# A', '## Uno', '### Deep')}`)}`, '', 'Five holds an anchor equal to a path that a rename would make.', '',
      '## Six', '', '### Six A', '',
    ].join('\n'));
    runIngest(fx.store, [A(), B()], true, false);
    // A list item's anchor in its text is taken out of the text when it is stored from a parse, so the one that a mirror written by an older version can hold is written to the text directly.
    (wrap(fx.store, idOf(fx, `${A()}/${p('# A', '## Three', 'Plain')}`)) as unknown as { text: string }).text = `an item with an anchor ${anchor('list/anchor', 'id')} written to its text`;
  });
  after(() => fx.cleanup());

  describe('the old scan as the oracle', () => {
    /** Every block, each as a parent of a new subtree, and every artifact. */
    const parents = (): string[] => [...liveIdsOfKind(fx.store, 'BlockNode', [fx.store.defaultGraph]), idOf(fx, A()), idOf(fx, B())];
    const markdowns = (): Array<[string, string]> => [
      ['a unique heading', '## Fresh\n\nText.\n'],
      ['a heading that is a sibling of One', '## One\n\nAgain.\n'],
      ['a heading that is a sibling of Two', '## Two\n'],
      ['a heading that holds the anchor of Two', `## Other ${anchor('shared/name')}\n`],
      ['a heading whose path is the anchor of Four', '## Fresh2\n'],
      ['a heading whose anchor is a path of the graph', `## Other2 ${anchor(`${A()}/${p('# A', '## One')}`)}\n`],
      ['two siblings of one title in one call', '## Same\n\nOne.\n\n## Same\n\nTwo.\n'],
      ['a deep subtree', '## Fresh3\n\n### Fresh3 A\n\n#### Fresh3 B\n\nText.\n'],
      ['a list item with an anchor of the graph', `- **Item**: ${anchor('list/anchor', 'id')} again\n`],
      ['a list item whose lead-in is a sibling', '- **Plain**: again\n'],
      ['an anchor in a code span is no anchor', `## Quoted\n\n- **Q**: \`${anchor('shared/name')}\` as an example\n`],
    ];

    test('a new subtree under every block: the guard and the old scan agree on every case, message included', () => {
      let refused = 0; let accepted = 0; const kinds = new Set<string>();
      for (const parent of parents()) {
        const parentPath = (wrap(fx.store, parent) as unknown as BlockNode).toPath()!;
        for (const [label, md] of markdowns()) {
          const children = parseMarkdownTree(md).root.children ?? [];
          const old = messageOf(() => oldScan(fx.store, parentPath, children, fx.store.defaultGraph));
          const now = messageOf(() => rejectSlugPathCollisions(fx.store, parentPath, children, fx.store.defaultGraph));
          assert.equal(now, old, `${label} under ${parentPath}`);
          if (old === null) accepted++; else { refused++; kinds.add(label); }
        }
      }
      assert.ok(refused > 10 && accepted > 10, `both outcomes are covered (${refused} refused, ${accepted} accepted)`);
      for (const label of ['a heading that is a sibling of One', 'a heading that holds the anchor of Two', 'a heading whose path is the anchor of Four', 'a heading whose anchor is a path of the graph', 'two siblings of one title in one call', 'a list item with an anchor of the graph']) {
        assert.ok(kinds.has(label), `the case "${label}" is refused somewhere`);
      }
    });

    test('a block of the same id under a new title (a rename), and a block that keeps its own name: agree with the old scan', () => {
      let refused = 0;
      for (const id of liveIdsOfKind(fx.store, 'BlockNode', [fx.store.defaultGraph])) {
        const block = wrap(fx.store, id) as unknown as BlockNode;
        const parent = block.parent as unknown as BlockNode | null;
        const parentPath = parent?.toPath();
        if (!parentPath) continue;
        for (const title of [block.title as string, '## One', '## Two', '## Item', '## Fresh2', '## Brand new']) {
          const shape = { '@type': 'BlockNode', blockId: block.key, type: block.type, title, children: [] } as unknown as ParsedBlockNode;
          const old = messageOf(() => oldScan(fx.store, parentPath, [shape], fx.store.defaultGraph));
          const now = messageOf(() => rejectSlugPathCollisions(fx.store, parentPath, [shape], fx.store.defaultGraph));
          assert.equal(now, old, `${block.title} as ${title}`);
          if (old !== null) refused++;
        }
      }
      assert.ok(refused > 5, `renames into a taken name are refused (${refused})`);
    });

    test('a whole file parsed again, as an ingest asks: the same, and an edit that collides is refused on both', () => {
      for (const [file, extra] of [[A(), '\n## One\n\nA second One.\n'], [B(), '\n## Six\n\nA second Six.\n'], [A(), ''], [A(), `\n## Late ${anchor('shared/name')}\n`]] as const) {
        const text = (wrapText(file)) + extra;
        const children = parseMarkdownTree(text).root.children ?? [];
        const old = messageOf(() => oldScan(fx.store, file, children, fx.store.defaultGraph));
        const now = messageOf(() => rejectSlugPathCollisions(fx.store, file, children, fx.store.defaultGraph));
        assert.equal(now, old, `${file} with ${JSON.stringify(extra.slice(0, 20))}`);
      }
    });
    const wrapText = (file: string): string => file === A()
      ? ['# A', '', '## One', '', '### Deep', '', '## Two', '', '## Three', ''].join('\n')
      : ['# B', '', '## One', '', '## Six', ''].join('\n');
  });

  describe('the checks that were not made before', () => {
    test('a move into a parent that has a sibling of the same slug is refused, and nothing moves', () => {
      const oneOfB = idOf(fx, `${B()}/${p('# B', '## One')}`);
      const aOne = idOf(fx, `${A()}/${p('# A', '## One')}`);
      refusedLeavesTree(() => runInsertText(fx.store, { path: oneOfB, after: aOne }), /Full-slug-path collision/);
      // a move to a parent with no such sibling, and a move inside the parent, go through
      const six = idOf(fx, `${B()}/${p('# B', '## Six')}`);
      const three = idOf(fx, `${A()}/${p('# A', '## Three')}`);
      assert.doesNotThrow(() => runInsertText(fx.store, { path: six, after: three }));
      assert.doesNotThrow(() => runInsertText(fx.store, { path: six, before: three }));
      assert.equal(idOf(fx, `${A()}/${p('# A', '## Six', '### Six A')}`).startsWith('BlockNode:'), true, 'the blocks below the moved one moved with it');
      // and back, so the later cases see the first state
      assert.doesNotThrow(() => runInsertText(fx.store, { path: six, after: oneOfB }));
    });

    test('a move whose subtree would take a path that an anchor holds is refused', () => {
      // Four holds the anchor `<A>/<# A>/<## Fresh2>`: a block called Fresh2 that arrives under A by a move takes that path
      const fresh = runInsertText(fx.store, { path: `${B()}/${p('# B')}`, markdown: '## Fresh2\n\nIt lives in B, where its path is nobody\'s.\n' }).lines[0]!.split('  ')[0]!.replace('aperas://id/', '');
      const aOne = idOf(fx, `${A()}/${p('# A', '## One')}`);
      refusedLeavesTree(() => runInsertText(fx.store, { path: fresh, after: aOne }), /Full-slug-path collision: '[^']*---fresh2' is already used by another live block/);
      runRemove(fx.store, { path: fresh });
    });

    test('a retype that gives a block the slug of a sibling is refused, and a harmless one goes through', () => {
      const itemHeading = idOf(fx, `${A()}/${p('# A', '## Item')}`);
      refusedLeavesTree(() => runRetype(fx.store, { path: itemHeading, to: 'listItem' }), /Full-slug-path collision/);
      const three = idOf(fx, `${A()}/${p('# A', '## Three')}`);
      assert.doesNotThrow(() => runRetype(fx.store, { path: three, to: 'h3' }));
      assert.doesNotThrow(() => runRetype(fx.store, { path: three, to: 'h2' }));
    });

    test('the blocks below a renamed heading are checked: a rename whose descendants would take a name that an anchor holds is refused', () => {
      const one = idOf(fx, `${A()}/${p('# A', '## One')}`);
      // Five of B holds the anchor `<A>/<# A>/<## Uno>/<### Deep>`
      refusedLeavesTree(() => runUpdate(fx.store, { path: one, markdown: '## Uno\n\n### Deep\n\nDeep text.\n', textOnly: false }), /Full-slug-path collision: '[^']*---uno\/----deep' is already used by another live block/);
      // a rename with nothing in the way goes through, and the blocks below follow it
      assert.doesNotThrow(() => runUpdate(fx.store, { path: one, markdown: '## Eins\n\n### Deep\n\nDeep text.\n', textOnly: false }));
      assert.equal(idOf(fx, `${A()}/${p('# A', '## Eins', '### Deep')}`).startsWith('BlockNode:'), true);
      assert.doesNotThrow(() => runUpdate(fx.store, { path: one, markdown: '## One\n\n### Deep\n\nDeep text.\n', textOnly: false }));
    });
  });

  describe('the index of anchor names', () => {
    const same = (label: string): void => assert.deepEqual(fx.store.anchors.dump(), rebuilt(), label);

    test('it holds the anchors of the corpus: a heading in its prop, a list item in its text, none from a code span', () => {
      const lines = fx.store.anchors.dump();
      for (const name of ['shared/name', 'list/anchor']) assert.ok(lines.some((l) => l.split('\t')[1] === name), name);
      assert.ok(lines.length >= 4, `four anchors: two headings of B, one heading of A, one list item (${lines.length})`);
      same('after the load of the corpus');
    });

    test('it follows an insert, an update, a retitle, a retype, a move, a remove and an ingest', () => {
      const three = idOf(fx, `${A()}/${p('# A', '## Three')}`);
      const made = runInsertText(fx.store, { path: three, markdown: `- **Added**: text\n\n## Sub ${anchor('sub/anchor')}\n` }).lines;
      same('after an insert');
      assert.ok(fx.store.anchors.dump().some((l) => l.includes('\tsub/anchor\t')));
      const item = made[0]!.split('  ')[0]!.replace('aperas://id/', '');
      (wrap(fx.store, item) as unknown as { text: string }).text = `text ${anchor('added/by/write', 'id')}`;
      same('after a write of the text of a list item');
      assert.ok(fx.store.anchors.dump().some((l) => l.includes('added/by/write')));
      (wrap(fx.store, item) as unknown as { text: string }).text = `text ${anchor('added/by/rewrite', 'id')}`;
      assert.ok(!fx.store.anchors.dump().some((l) => l.includes('added/by/write')) && fx.store.anchors.dump().some((l) => l.includes('added/by/rewrite')));
      same('after a second write of the text');
      const sub = idOf(fx, `${A()}/${p('# A', '## Three', '## Sub')}`);
      runUpdate(fx.store, { path: sub, markdown: `## Sub2 ${anchor('sub/anchor2')}\n`, textOnly: false });
      same('after a retitle of a heading with a new anchor');
      assert.ok(fx.store.anchors.dump().some((l) => l.includes('sub/anchor2')) && !fx.store.anchors.dump().some((l) => l.includes('\tsub/anchor\t')));
      runRetype(fx.store, { path: sub, to: 'paragraph' });
      same('after a retype out of a heading');
      const six = idOf(fx, `${B()}/${p('# B', '## Four')}`);
      runInsertText(fx.store, { path: six, after: idOf(fx, `${B()}/${p('# B', '## One')}`) });
      same('after a move');
      runRemove(fx.store, { path: item });
      assert.ok(!fx.store.anchors.dump().some((l) => l.includes('added/by/rewrite')), 'a removed block holds no anchor');
      same('after a remove');
      writeArtifact(fx, B(), [
        '# B', '', '## One', '', `## Four ${anchor(`${A()}/${p('# A', '## Fresh2')}`)}`, '', `## Seven ${anchor('seven/anchor')}`, '', '## Six', '', '### Six A', '',
        `## Five ${anchor(`${A()}/${p('# A', '## Uno', '### Deep')}`)}`, '',
      ].join('\n'));
      runIngest(fx.store, [B()], true, false);
      same('after an ingest');
      assert.ok(fx.store.anchors.dump().some((l) => l.includes('seven/anchor')));
    });

    test('a refused write leaves it as it was, and a reload makes the same index', () => {
      const was = fx.store.anchors.dump();
      refuses(() => runInsertText(fx.store, { path: idOf(fx, `${A()}/${p('# A')}`), markdown: `## Two2 ${anchor('shared/name')}\n\n## Two3 ${anchor('fresh/but/refused')}\n` }), /Full-slug-path collision/);
      assert.deepEqual(fx.store.anchors.dump(), was);
      same('after a refused insert');
      const root = mkdtempSync(join(tmpdir(), 'aperas-guard-'));
      try {
        dumpMirror(fx.store.engine, root, fx.store.mapping);
        const opened = openDb(root, fx.store.settings);
        assert.deepEqual(opened.db.anchors.dump(), fx.store.anchors.dump(), 'the index made at load equals the index kept by the writes');
        const ids = [...opened.db.anchors.dump()].map((l) => l.split('\t')[2]!).sort(compareIds);
        assert.ok(ids.length > 0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  test('liveShapeOf gives the block with the live blocks below it, and the block alone when asked', () => {
    const one = idOf(fx, `${A()}/${p('# A', '## One')}`);
    const shape = liveShapeOf(fx.store, one);
    assert.equal(shape.children.length, 1);
    assert.equal(shape.children[0]!.title, '### Deep');
    assert.equal(liveShapeOf(fx.store, one, {}, false).children.length, 0);
  });
});
