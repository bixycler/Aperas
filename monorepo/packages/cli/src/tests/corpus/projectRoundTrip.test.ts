// The round trip of a projection on a copy of the real mirror: six documents are projected from the copy to files in its
// artifacts directory, with their anchors and without them, and ingested again over the blocks they came from. The first round keeps every
// block (0 added, 0 removed) and its front matter, and may change only the leader props of a list item (`orderedList`, `startIndex`); a second
// round over the result reads 0 changed, 0 added, 0 removed. Each case reads the real mirror through `makeCorpusCopy()` into a copy of its own and
// writes nothing outside that copy; a failure lists the blocks that differ.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stripInlineAnchors } from '@aperas/core/astParser';
import { ingestArtifact } from '@aperas/core/shell/artifacts';
import { wrap, type ArtifactNode } from '@aperas/core/shell/node';
import { makeCorpusCopy, type CorpusCopy } from '../support/corpus.ts';

const DOCUMENTS = ['design/linking.md', 'discussion/linking.md', 'issues/linking.md', 'design/packaging.md', 'design/core.md', 'planning/core.md'];

/** The markdown without the anchors of the ids, outside the fenced code and the inline code that quote them. */
function withoutAnchors(markdown: string): string {
  let fenced = false;
  return markdown.split('\n').map((line) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    return fenced || /^\s*```/.test(line) ? line : stripInlineAnchors(line);
  }).join('\n');
}

interface Seen { type?: string; text?: string; title?: string; props?: string }

/** The live blocks of a reconcile shape by id. */
function blocksOf(shape: any, into: Map<string, Seen> = new Map()): Map<string, Seen> {
  for (const child of shape.children ?? []) {
    into.set(child.blockId, { type: child.type, title: child.title, text: child.text, props: JSON.stringify(Object.fromEntries(Object.entries(child).filter(([k]) => !['children', 'blockId', 'type', 'title', 'text'].includes(k)).sort())) });
    blocksOf(child, into);
  }
  return into;
}

function describeBlock(id: string, seen: Seen): string {
  return `${id} [${seen.type}] ${JSON.stringify((seen.text ?? seen.title ?? '').slice(0, 100))}`;
}

describe('corpus: a projection reads back to the same blocks', () => {
  let copy: CorpusCopy;
  // Each case has a copy of its own: one document ingested twice would carry the first round into the second.
  beforeEach(() => { copy = makeCorpusCopy(); });
  afterEach(() => copy.cleanup());

  for (const withAnchors of [true, false]) {
    for (const path of DOCUMENTS) {
      test(`${path} ${withAnchors ? 'with' : 'without'} its anchors`, () => {
        const id = copy.store.maps.liveAtPath(path, { graph: copy.store.defaultGraph, kind: 'ArtifactNode' });
        assert.ok(id, `'${path}' is in the copy`);
        const artifact = wrap(copy.store, id) as unknown as ArtifactNode;
        const before = blocksOf(artifact.toReconcileShape());
        const propsBefore = JSON.stringify((artifact.props as any[] | undefined)?.map((p) => [p.key, p.value]));
        let markdown = artifact.toMarkdown()!;
        if (!withAnchors) markdown = withoutAnchors(markdown);
        const file = join(copy.artifactsRoot, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, markdown, 'utf-8');
        const result = ingestArtifact(copy.store, path, true, true);
        const stats = result!.reconciliation!;
        console.log(`${path} ${withAnchors ? 'with' : 'without'}: added ${stats.added}, removed ${stats.removed}, changed ${stats.changed}`);
        const after = blocksOf((wrap(copy.store, id) as unknown as ArtifactNode).toReconcileShape());
        const removed = [...before].filter(([key]) => !after.has(key)).map(([key, seen]) => describeBlock(key, seen));
        const added = [...after].filter(([key]) => !before.has(key)).map(([key, seen]) => describeBlock(key, seen));
        const detail = `${removed.length} removed:\n  ${removed.join('\n  ')}\n${added.length} added:\n  ${added.join('\n  ')}`;
        assert.deepEqual({ added: stats.added, removed: stats.removed }, { added: 0, removed: 0 }, `blocks differ in '${path}'\n${detail}`);
        assert.deepEqual(added, [], `blocks added in '${path}'`);
        // a block that changed is a list item whose only difference is a leader prop
        const LEADER = new Set(['orderedList', 'startIndex']);
        const propMap = (json: string | undefined): Record<string, unknown> => {
          const o = JSON.parse(json ?? '{}');
          const list = Array.isArray(o.props) ? o.props : [];
          return { ...o, props: undefined, ...Object.fromEntries(list.map((p: any) => [p.key ?? p[0], p.value ?? p[1]])) };
        };
        const unexpected: string[] = [];
        for (const [key, was] of before) {
          const now = after.get(key)!;
          if (was.type === now.type && was.title === now.title && was.text === now.text && was.props === now.props) continue;
          const a = propMap(was.props), b = propMap(now.props);
          const differing = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
          const sameBlock = was.type === now.type && was.text === now.text && differing.every((k) => LEADER.has(k));
          // a title that mirrors an id (a block with no lead-in term of its own) and names another id than the block's: a stale mirror the round trip sets right
          const staleMirror = was.title !== now.title && now.title === key && /^[0-9A-Z]{10,}$/.test(was.title ?? '');
          const onlyLeader = sameBlock && (was.title === now.title || staleMirror) && (differing.length === 0 ? staleMirror : was.type === 'listItem');
          if (!onlyLeader) unexpected.push(`${describeBlock(key, was)} differs in ${differing.join(', ') || 'type/title/text'}; was ${JSON.stringify([was.type, was.title, was.text])} now ${JSON.stringify([now.type, now.title, now.text])}`);
        }
        assert.deepEqual(unexpected, [], `changed blocks that are not a leader-prop difference of a list item in '${path}'`);
        assert.deepEqual(removed, [], `blocks removed in '${path}'`);
        const propsAfter = JSON.stringify(((wrap(copy.store, id) as unknown as ArtifactNode).props as any[] | undefined)?.map((p) => [p.key, p.value]));
        assert.equal(propsAfter, propsBefore, `front matter of '${path}' reads back the same`);
        // the second round, over the result of the first: nothing changes
        let markdown2 = (wrap(copy.store, id) as unknown as ArtifactNode).toMarkdown()!;
        if (!withAnchors) markdown2 = withoutAnchors(markdown2);
        writeFileSync(file, markdown2, 'utf-8');
        const second = ingestArtifact(copy.store, path, true, true)!.reconciliation!;
        assert.deepEqual({ changed: second.changed, added: second.added, removed: second.removed }, { changed: 0, added: 0, removed: 0 }, `a second round over '${path}' changes nothing`);
      });
    }
  }
});
