// Ingest keeps the ids it is given (design/core.md, Ids that ingest keeps; planning/core.md, Batch 18, piece 11): a file whose anchors (`<a name='id/<ID>' class='aperas-anchor aperas-id'></a>`, a heading's trailing anchor and the anchor
// of a list item or a paragraph after its lead-in colon) name the ids of its blocks gives its nodes those ids, and a moved or renamed block keeps its own. The cases: what the parse reads and where, a new file whose blocks carry anchors (and
// a link to one of them in the same file), a heading renamed with its anchor and without it, a section deleted and another renamed in one edit (A2), a block moved to another section, a block moved to another document, a block deleted and typed
// again, an anchor that names a node of another document, a removed node and an id that no node has, two blocks that carry one anchor, two files that give one id, a README block, a link to an id that another file of the run gives, and the text
// piped to `insert` and `update`, whose anchors give no id. Each case reads its own scratch store and files; nothing outside them is read or written.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownTree } from '@aperas/core/astParser';
import { nodeExists } from '@aperas/core/shell/db';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { generateNodeId } from '@aperas/core/snowflake';
import { runIngest } from '../../kgIngest';
import { runShow } from '../../kgShow';
import { runUpdate } from '../../kgUpdate';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { projectToDisk, writeArtifact } from '../support/commandsCorpus.ts';
import { runInsertText } from '../support/cliText.ts';

const newId = (): string => `BlockNode:${generateNodeId()}`;
const anchor = (id: string): string => `<a name='id/${id}' class='aperas-anchor aperas-id'></a>`;

interface Seen { id: string; type: string; title: string; text?: string }

describe('ingest keeps the ids it is given', () => {
  let fx: FixtureStore;
  before(() => { fx = makeFixtureStore('ids'); });
  after(() => fx.cleanup());

  const artifactId = (path: string): string => fx.store.maps.liveAtPath(path, { kind: 'ArtifactNode' })!;
  /** The live blocks of a document, depth first. */
  const blocksOf = (path: string): Seen[] => {
    const out: Seen[] = [];
    const walk = (node: { treeChildren: Array<{ id: string }> }): void => {
      for (const child of node.treeChildren) {
        const b = wrap(fx.store, child.id) as unknown as BlockNode;
        out.push({ id: b.id, type: b.type as string, title: b.title as string, ...(b.text !== undefined ? { text: b.text as string } : {}) });
        walk(b as unknown as { treeChildren: Array<{ id: string }> });
      }
    };
    walk(wrap(fx.store, artifactId(path)) as unknown as { treeChildren: Array<{ id: string }> });
    return out;
  };
  const byTitle = (path: string, title: string): Seen => blocksOf(path).find((b) => b.title === title || b.title.replace(/^#+\s*/, '') === title) ?? assert.fail(`${path} has no block ${title}`);
  const ingest = (paths: string[], force = false) => {
    const r = runIngest(fx.store, paths, true, force);
    assert.deepEqual(r.failed, []);
    return r;
  };
  const dropped = (r: ReturnType<typeof runIngest>) => [...r.ingested.flatMap((i) => i.droppedGivenIds ?? []), ...r.droppedGivenIds];
  const stats = (r: ReturnType<typeof runIngest>, path: string) => r.ingested.find((i) => i.path === path)?.reconciliation;

  test('the parse reads the id of a heading, a list item and a paragraph, outside code, and keeps no anchor in the text', () => {
    const [h, li, p, noColon, quoted, unanchored] = ['BlockNode:00AAH', 'BlockNode:00AAL', 'BlockNode:00AAP', 'BlockNode:00AAN', 'BlockNode:00AAQ', 'BlockNode:00AAU'];
    const md = [
      `# Title ${anchor(h)}`,
      '',
      `- Term: ${anchor(li)} the item text`,
      '',
      `Lead: ${anchor(p)} a paragraph`,
      '',
      `A paragraph with no colon ${anchor(noColon)} stays text-only.`,
      '',
      `Quote: \`${anchor(quoted)}\` is quoted, not carried.`,
      '',
      '```',
      anchor('BlockNode:00AAC'),
      '```',
      '',
      '## Unanchored',
    ].join('\n');
    const flat: any[] = [];
    const walk = (n: any): void => { for (const c of n.children ?? []) { flat.push(c); walk(c); } };
    walk(parseMarkdownTree(md).root);
    const of = (pred: (b: any) => boolean) => flat.find(pred);
    assert.equal(of((b) => b.type === 'heading' && b.title === '# Title').givenId, h);
    assert.equal(of((b) => b.type === 'listItem').givenId, li);
    assert.equal(of((b) => b.type === 'paragraph' && b.text.startsWith('Lead:')).givenId, p);
    assert.equal(of((b) => b.type === 'paragraph' && b.text.startsWith('Lead:')).text, 'Lead: a paragraph', 'the text keeps no anchor');
    assert.equal(of((b) => b.type === 'paragraph' && b.text.startsWith('A paragraph with no colon')).givenId, noColon, 'an anchor in a paragraph is read wherever it sits outside code');
    assert.equal(of((b) => b.type === 'paragraph' && b.text.startsWith('Quote:')).givenId, undefined, 'an anchor in a code span is quoted and not read');
    assert.equal(flat.find((b) => b.type === 'code').givenId, undefined, 'a code block carries none');
    assert.equal(of((b) => b.title === '## Unanchored').givenId, undefined);
    void [quoted, unanchored];
  });

  test('a new file whose blocks carry anchors gives its nodes those ids, and a link in it to one of them resolves', () => {
    const [h, sec, item] = [newId(), newId(), newId()];
    writeArtifact(fx, 'ids/new.md', [
      `# New ${anchor(h)}`,
      '',
      `## Section ${anchor(sec)}`,
      '',
      `- Item: ${anchor(item)} the item`,
      '',
      `See [the section](aperas://id/${sec}) here.`,
    ].join('\n'));
    const r = ingest(['ids/new.md']);
    assert.deepEqual(dropped(r), []);
    assert.equal(byTitle('ids/new.md', 'New').id, h);
    assert.equal(byTitle('ids/new.md', 'Section').id, sec);
    assert.equal(byTitle('ids/new.md', 'Item').id, item);
    const see = blocksOf('ids/new.md').find((b) => b.text?.startsWith('See'))!;
    assert.match(see.text!, new RegExp(`\\[the section\\]\\(aperas://id/${sec}\\)`));
    assert.equal(r.ingested[0]!.linkResolution.dangling, 0);
    assert.equal(r.ingested[0]!.linkResolution.resolved, 1);
  });

  test('a projected file read back keeps every id, a heading renamed with its anchor keeps its own, and so does one renamed without it when its place is all that there is to go by', () => {
    writeArtifact(fx, 'ids/rename.md', '# Rename\n\n## First\n\nFirst text.\n\n## Second\n\nSecond text.\n');
    ingest(['ids/rename.md']);
    const ids = blocksOf('ids/rename.md').map((b) => b.id);
    const first = byTitle('ids/rename.md', 'First').id;
    const second = byTitle('ids/rename.md', 'Second').id;
    projectToDisk(fx, 'ids/rename.md');
    const projected = readFileSync(join(fx.artifactsRoot, 'ids/rename.md'), 'utf8');
    assert.ok(projected.includes(anchor(first)), projected);
    const same = ingest(['ids/rename.md']);
    assert.equal(same.ingested.length, 0, 'the file is as it was ingested: nothing to do');
    // renamed, anchor kept: the same node, a changed block
    writeArtifact(fx, 'ids/rename.md', projected.replace('## First', '## First Renamed'));
    let r = ingest(['ids/rename.md']);
    assert.deepEqual(blocksOf('ids/rename.md').map((b) => b.id), ids, 'every id is as it was');
    assert.equal(byTitle('ids/rename.md', 'First Renamed').id, first);
    assert.deepEqual([stats(r, 'ids/rename.md')!.changed >= 1, stats(r, 'ids/rename.md')!.added, stats(r, 'ids/rename.md')!.removed], [true, 0, 0]);
    // the same edit with the anchor taken out is read by its text and position, as before: the retitled heading is the only unmatched one of its depth, so its id stays too
    writeArtifact(fx, 'ids/rename.md', projected.replace('## First', '## First Again').replace(` ${anchor(first)}`, ''));
    ingest(['ids/rename.md']);
    assert.equal(byTitle('ids/rename.md', 'First Again').id, first);
    assert.equal(byTitle('ids/rename.md', 'Second').id, second);
  });

  test('a section deleted and another renamed in one edit: the anchor of the renamed one decides, the positional match of A2 does not', () => {
    const [one, two] = [newId(), newId()];
    writeArtifact(fx, 'ids/a2.md', `# Doc\n\n## One ${anchor(one)}\n\nOne text.\n\n## Two ${anchor(two)}\n\nTwo text.\n`);
    ingest(['ids/a2.md']);
    assert.equal(byTitle('ids/a2.md', 'Two').id, two);
    // One is deleted, Two is renamed: positionally the renamed heading is the first of its depth, which is One's place
    writeArtifact(fx, 'ids/a2.md', `# Doc\n\n## Two Renamed ${anchor(two)}\n\nTwo text.\n`);
    const held = runIngest(fx.store, ['ids/a2.md'], true, false);
    assert.equal(held.ingested[0]!.pendingConfirmation?.some((t) => t.title === '## One'), true, 'what would be removed is One, and only One');
    assert.equal(held.ingested[0]!.pendingConfirmation?.some((t) => t.title === '## Two'), false);
    const r = ingest(['ids/a2.md'], true);
    assert.equal(byTitle('ids/a2.md', 'Two Renamed').id, two);
    assert.equal(blocksOf('ids/a2.md').some((b) => b.id === one), false, 'One is gone');
    assert.equal((wrap(fx.store, one) as unknown as BlockNode).tombstonedAt !== undefined, true);
    assert.equal(stats(r, 'ids/a2.md')!.removed, 1);
  });

  test('a block moved to another section keeps its id, with its text changed or not', () => {
    const [h1, h2, para] = [newId(), newId(), newId()];
    writeArtifact(fx, 'ids/move.md', `# Doc\n\n## S1 ${anchor(h1)}\n\n- Moved: ${anchor(para)} the text.\n\n## S2 ${anchor(h2)}\n\nOther text.\n`);
    ingest(['ids/move.md']);
    assert.equal(blocksOf('ids/move.md').find((b) => b.text?.startsWith('Moved'))!.id, para);
    writeArtifact(fx, 'ids/move.md', `# Doc\n\n## S1 ${anchor(h1)}\n\n## S2 ${anchor(h2)}\n\nOther text.\n\n- Moved: ${anchor(para)} the text, edited.\n`);
    const r = ingest(['ids/move.md']);
    const moved = blocksOf('ids/move.md').find((b) => b.text?.startsWith('Moved'))!;
    assert.equal(moved.id, para);
    assert.equal(moved.text, 'Moved: the text, edited.');
    assert.equal((wrap(fx.store, para) as unknown as BlockNode).parent!.id, h2);
    assert.deepEqual([stats(r, 'ids/move.md')!.moved, stats(r, 'ids/move.md')!.added, stats(r, 'ids/move.md')!.removed], [1, 0, 0]);
  });

  test('a block moved with the whole section that held it, and a block under a section that is removed, keep their ids', () => {
    const [h, inner, lone] = [newId(), newId(), newId()];
    writeArtifact(fx, 'ids/deep.md', `# Doc\n\n## Wrap ${anchor(h)}\n\n### Inner ${anchor(inner)}\n\n- Lone: ${anchor(lone)} survives.\n\n## Tail\n\nTail text.\n`);
    ingest(['ids/deep.md']);
    // the section Wrap and Inner go; Lone is moved under Tail
    writeArtifact(fx, 'ids/deep.md', `# Doc\n\n## Tail\n\nTail text.\n\n- Lone: ${anchor(lone)} survives.\n`);
    ingest(['ids/deep.md'], true);
    assert.equal(blocksOf('ids/deep.md').find((b) => b.text?.startsWith('Lone'))!.id, lone, 'the block kept its id out of a removed subtree');
    assert.equal((wrap(fx.store, lone) as unknown as BlockNode).tombstonedAt, undefined);
    assert.equal((wrap(fx.store, h) as unknown as BlockNode).tombstonedAt !== undefined, true);
    assert.equal((wrap(fx.store, inner) as unknown as BlockNode).tombstonedAt !== undefined, true);
  });

  test('a block moved to another document gets a new id there and the original stays where it is; the id of a removed node is never reused', () => {
    const [h, para] = [newId(), newId()];
    writeArtifact(fx, 'ids/src.md', `# Src ${anchor(h)}\n\n- Travel: ${anchor(para)} text.\n`);
    ingest(['ids/src.md']);
    writeArtifact(fx, 'ids/dst.md', `# Dst\n\n- Travel: ${anchor(para)} text.\n`);
    const r = ingest(['ids/dst.md']);
    const there = blocksOf('ids/dst.md').find((b) => b.text?.startsWith('Travel'))!;
    assert.notEqual(there.id, para, 'a node of another document keeps its id');
    assert.equal(blocksOf('ids/src.md').find((b) => b.text?.startsWith('Travel'))!.id, para);
    assert.deepEqual(dropped(r).map((d) => [d.id, d.reason]), [[para, 'it names a node of another document']]);
    // the block is then deleted from its source and typed again: the id of the removed node is not reused
    writeArtifact(fx, 'ids/src.md', `# Src ${anchor(h)}\n`);
    ingest(['ids/src.md'], true);
    assert.equal((wrap(fx.store, para) as unknown as BlockNode).tombstonedAt !== undefined, true);
    writeArtifact(fx, 'ids/src.md', `# Src ${anchor(h)}\n\n- Travel: ${anchor(para)} text.\n`);
    const again = ingest(['ids/src.md']);
    const typed = blocksOf('ids/src.md').find((b) => b.text?.startsWith('Travel'))!;
    assert.notEqual(typed.id, para);
    assert.deepEqual(dropped(again).map((d) => d.reason), ['it names a node that is removed, and the id of a removed node is never reused']);
    assert.equal((wrap(fx.store, para) as unknown as BlockNode).tombstonedAt !== undefined, true, 'the removed node stays removed');
  });

  test('an id that no node has is kept and the node is made with it; two blocks that carry one anchor: the first keeps it', () => {
    const [free, dup] = [newId(), newId()];
    assert.equal(nodeExists(fx.store, free), false);
    writeArtifact(fx, 'ids/free.md', `# Free\n\n- One: ${anchor(free)} the first.\n- Two: ${anchor(dup)} the second.\n- Three: ${anchor(dup)} the third.\n`);
    const r = ingest(['ids/free.md']);
    const blocks = blocksOf('ids/free.md');
    assert.equal(blocks.find((b) => b.text?.startsWith('One'))!.id, free);
    assert.equal(blocks.find((b) => b.text?.startsWith('Two'))!.id, dup);
    assert.notEqual(blocks.find((b) => b.text?.startsWith('Three'))!.id, dup);
    assert.deepEqual(dropped(r).map((d) => [d.id, d.title]), [[dup, 'Three']]);
    assert.equal(dropped(r)[0]!.reason, 'an earlier block of the same document carries the same anchor');
  });

  test('an anchor that names an artifact is no id of a block: the block gets a new one', () => {
    const artifact = artifactId('ids/free.md');
    writeArtifact(fx, 'ids/kind.md', `# Kind\n\n- Held: ${anchor(artifact)} text.\n`);
    const r = ingest(['ids/kind.md']);
    assert.notEqual(blocksOf('ids/kind.md').find((b) => b.text?.startsWith('Held'))!.id, artifact);
    assert.match(dropped(r)[0]!.reason, /it names a ArtifactNode, and only a block takes an id from an anchor/);
  });

  test('an anchor that names a live block of another type is no id for the block: it gets a new one and the live block stays as it is', () => {
    const [h, item] = [newId(), newId()];
    writeArtifact(fx, 'ids/retype.md', `# Retype ${anchor(h)}\n\n- Item: ${anchor(item)} the item.\n`);
    ingest(['ids/retype.md']);
    // the list item is rewritten as a paragraph that carries the item's anchor
    writeArtifact(fx, 'ids/retype.md', `# Retype ${anchor(h)}\n\nOpening.\n\nItem: ${anchor(item)} the item.\n`);
    const r = ingest(['ids/retype.md'], true);
    const found = blocksOf('ids/retype.md').find((b) => b.text?.startsWith('Item'))!;
    assert.equal(found.type, 'paragraph');
    assert.notEqual(found.id, item, 'the paragraph gets a new id');
    assert.equal((wrap(fx.store, item) as unknown as BlockNode).tombstonedAt !== undefined, true, 'the list item is removed with the edit, not retyped');
    const reasons = dropped(r).map((d) => [d.id, d.type, d.reason]);
    assert.deepEqual(reasons, [[item, 'paragraph', 'it names a live listItem, and a block of another type (paragraph) does not take its id: a block is not retyped by an anchor']]);
  });

  test('two files that give one id, in one run: the first file in path order keeps it', () => {
    const shared = newId();
    writeArtifact(fx, 'ids/pair-a.md', `# A\n\n- Shared: ${anchor(shared)} from a.\n`);
    writeArtifact(fx, 'ids/pair-b.md', `# B\n\n- Shared: ${anchor(shared)} from b.\n`);
    const r = ingest(['ids/pair-b.md', 'ids/pair-a.md'].sort());
    assert.equal(blocksOf('ids/pair-a.md').find((b) => b.text?.startsWith('Shared'))!.id, shared);
    assert.notEqual(blocksOf('ids/pair-b.md').find((b) => b.text?.startsWith('Shared'))!.id, shared);
    assert.equal(dropped(r).length, 1);
  });

  test('a README block: its anchor gives its id, and one that names a node of another document gives a new one', () => {
    const [mine, theirs] = [newId(), newId()];
    const other = blocksOf('ids/pair-a.md')[0]!.id;
    writeArtifact(fx, 'ids/readme/README.md', `# Readme\n\n- Mine: ${anchor(mine)} text.\n- Theirs: ${anchor(other)} text.\n`);
    writeArtifact(fx, 'ids/readme/doc.md', '# Doc\n');
    const r = ingest(['ids/readme/doc.md']);
    const folder = fx.store.maps.liveAtPath('ids/readme', { kind: 'FolderNode' })!;
    const readmeBlocks = (): Array<[string, string | undefined]> => {
      const out: Array<[string, string | undefined]> = [];
      const walk = (node: any): void => { for (const c of node.treeChildren) { if (c.id.startsWith('BlockNode:')) { out.push([c.id, c.text]); walk(c); } } };
      walk(wrap(fx.store, folder));
      return out;
    };
    const kids = readmeBlocks();
    assert.equal(kids.find(([, t]) => t?.startsWith('- Mine') || t?.startsWith('Mine'))![0], mine);
    assert.notEqual(kids.find(([, t]) => t?.startsWith('Theirs'))![0], other);
    assert.deepEqual(r.droppedGivenIds.map((d) => [d.id, d.path]), [[other, 'ids/readme/README.md']]);
    void theirs;
    // and a second ingest keeps them
    const before = kids.map(([id]) => id);
    runIngest(fx.store, [], true, false);
    assert.deepEqual(readmeBlocks().map(([id]) => id), before);
  });

  test('a link to an id that another file of the run gives resolves once the run ends; a link to an id that no node and no anchor holds stays unresolved', () => {
    const target = newId();
    const nobody = newId();
    writeArtifact(fx, 'ids/link-a.md', `# A\n\nSee [there](aperas://id/${target}) and [nowhere](aperas://id/${nobody}).\n`);
    writeArtifact(fx, 'ids/link-b.md', `# B\n\n- There: ${anchor(target)} the target.\n`);
    const r = ingest(['ids/link-a.md', 'ids/link-b.md']);
    const a = r.ingested.find((i) => i.path === 'ids/link-a.md')!;
    const targets = (((runShow(fx.store, blocksOf('ids/link-a.md').find((b) => b.text?.startsWith('See'))!.id).links) as Array<{ target: string }> | undefined) ?? []).map((l) => l.target);
    assert.deepEqual(targets, [target], 'the link to the id given by the other file is a Link, and the id nobody holds is not');
    assert.deepEqual(r.retriedDanglingRefs, ['ids/link-a.md'], 'the link is set aside while the file is written, and stored by the retry at the end of the run');
    assert.equal(a.linkResolution.dangling, 0, 'and it is no dangling reference');
    assert.equal(blocksOf('ids/link-b.md').find((b) => b.text?.startsWith('There'))!.id, target);
  });

  test('text piped to insert and to update gives no id: an anchor that names a live node gets a new id there, and the original keeps its own', () => {
    const [h, live] = [newId(), newId()];
    writeArtifact(fx, 'ids/piped.md', `# Piped ${anchor(h)}\n\n- Live: ${anchor(live)} original text.\n`);
    ingest(['ids/piped.md']);
    const before = blocksOf('ids/piped.md').map((b) => ({ ...b }));
    runInsertText(fx.store, { path: h, markdown: `- Copy: ${anchor(live)} a copy.\n`, after: live });
    const afterInsert = blocksOf('ids/piped.md');
    const copy = afterInsert.find((b) => b.text?.startsWith('Copy'))!;
    assert.notEqual(copy.id, live);
    assert.deepEqual(afterInsert.find((b) => b.id === live), before.find((b) => b.id === live), 'the original is as it was');
    // update by the id of the copy with the same anchor
    runUpdate(fx.store, { path: copy.id, markdown: `- Copy: ${anchor(live)} a copy, edited.\n`, textOnly: false });
    const edited = blocksOf('ids/piped.md');
    assert.equal(edited.find((b) => b.text?.startsWith('Copy'))!.id, copy.id);
    assert.deepEqual(edited.find((b) => b.id === live), before.find((b) => b.id === live));
    // and an anchor that names no node: piped text does not give it either
    const free = newId();
    runInsertText(fx.store, { path: h, markdown: `- Free: ${anchor(free)} text.\n`, after: live });
    assert.equal(nodeExists(fx.store, free), false, 'no node has the id that piped text named');
    assert.notEqual(blocksOf('ids/piped.md').find((b) => b.text?.startsWith('Free'))!.id, free);
    // a link in piped text to an id that only the text itself names is refused, and nothing is written
    const ghost = newId();
    const count = blocksOf('ids/piped.md').length;
    assert.throws(() => runInsertText(fx.store, { path: h, markdown: `- Ghost: ${anchor(ghost)} here, see [me](aperas://id/${ghost}).\n`, after: live }), /names no node/);
    assert.equal(blocksOf('ids/piped.md').length, count);
    assert.equal(nodeExists(fx.store, ghost), false);
  });
});
