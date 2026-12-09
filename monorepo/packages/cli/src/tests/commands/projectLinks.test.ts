// A projection writes the links as compatible links computed from where the targets are now, and reads back to the same blocks (design/linking.md: The projection): on a scratch store, `project` of a document that cites a block of
// another document, a document, a block of its own, a folder, and a thread document; no `aperas-tree` anchor and every id anchor; a second ingest of the file changes no block, and projecting again gives the same bytes;
// a target that is renamed is followed by the next projection; a reference to a node that is gone stays in the stored form; a thread document is projected with `../` to the default graph, and back; a link of the default graph to the threads graph is `../threads.<projectId>/…`; a link to the root folder is `..` (`.` from the root), read back.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ingestArtifact } from '@aperas/core/shell/artifacts';
import { runIngest } from '../../kgIngest';
import { runProject } from '../../kgProject';
import { wrap, type ArtifactNode, type TreeNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { idOf, ingestThreadDocument, projectToDisk, writeArtifact } from '../support/commandsCorpus.ts';

describe('project: the links of a projection', () => {
  let fx: FixtureStore;
  let targetDoc = '';
  let secId = '';
  let ownId = '';
  let folderId = '';
  let threadDoc = '';
  const dry = (path: string): string => {
    const r = runProject(fx.store, path, true);
    if (r.markdown === undefined) assert.fail(`held back: ${JSON.stringify(r)}`);
    return r.markdown;
  };
  const textsOf = (path: string): string[] => {
    const out: string[] = [];
    const walk = (node: TreeNode): void => {
      const text = (node as unknown as { text?: string }).text;
      if (text) out.push(text);
      for (const child of node.treeChildren) walk(child);
    };
    walk(wrap(fx.store, idOf(fx, path)) as unknown as TreeNode);
    return out;
  };

  before(() => {
    fx = makeFixtureStore('design');
    writeArtifact(fx, 'design/target.md', "# Target\n\nTarget body.\n\n## Sec\n\nSec body.\n");
    runIngest(fx.store, [], true, false);
    runIngest(fx.store, ['design/target.md'], true, false);
    targetDoc = idOf(fx, 'design/target.md');
    secId = idOf(fx, 'design/target.md/Target/Sec');
    threadDoc = ingestThreadDocument(fx, 'coder.md', '# Thread\n\nThread body.\n');
    // The source cites a block of the target, the target, a block of its own, the folder of the target and a thread document, each in a compatible form.
    writeArtifact(fx, 'issues/source.md', [
      '# Source',
      '',
      `Cites [the sec](../design/target.md#id/${secId}) and [the doc](../design/target.md).`,
      '',
      '## Own',
      '',
      '- **See [the folder](../design)**: a folder in a lead-in.',
      `- Plain item with [the thread](../.threads/coder.md).`,
      '',
    ].join('\n'));
    runIngest(fx.store, ['issues/source.md'], true, false);
    ownId = idOf(fx, 'issues/source.md/Source/Own');
    folderId = idOf(fx, 'design');
    // A reference from the target to a block of the source, to be written the other way.
    writeArtifact(fx, 'design/back.md', `# Back\n\nBack to [own](../issues/source.md#id/${ownId}) and to [itself](#id/${ownId}).\n`);
    runIngest(fx.store, ['design/back.md'], true, false);
  });
  after(() => fx.cleanup());

  test('what is stored is the id form, so that the projection has the paths to compute', () => {
    const texts = textsOf('issues/source.md');
    assert.ok(texts.every((t) => !t.includes('../design')), JSON.stringify(texts));
    assert.ok(texts.some((t) => t.includes(`[the sec](aperas://id/${secId})`)), JSON.stringify(texts));
    assert.ok(texts.some((t) => t.includes(`[the doc](aperas://id/${targetDoc})`)), JSON.stringify(texts));
    assert.ok(texts.some((t) => t.includes(`[the folder](aperas://id/${folderId})`)), JSON.stringify(texts));
    assert.ok(texts.some((t) => t.includes(`[the thread](aperas://id/${threadDoc})`)), JSON.stringify(texts));
  });

  test('a projected file has a compatible link for each, relative to the file, and no stored form, no tree anchor, every id anchor', () => {
    const md = dry('issues/source.md');
    assert.ok(md.includes(`[the sec](../design/target.md#id/${secId})`), md);
    assert.ok(md.includes('[the doc](../design/target.md)'), md);
    assert.ok(md.includes('[the folder](../design)'), md);
    assert.ok(md.includes(`[the thread](../${fx.store.threadsGraph}/coder.md)`), md);
    assert.ok(!md.includes('.threads/'), md);
    assert.ok(!md.includes('aperas://id/'), md);
    assert.ok(!md.includes('aperas-tree'), md);
    assert.ok(md.includes(`<a name='id/${ownId}' class='aperas-anchor aperas-id'></a>`), md);
  });

  test('a link between two documents is written both ways, and one to a block of the same file has no path', () => {
    const md = dry('design/back.md');
    assert.ok(md.includes(`[own](../issues/source.md#id/${ownId})`), md);
    assert.ok(md.includes(`[itself](../issues/source.md#id/${ownId})`), md);
    const own = dry('issues/source.md');
    assert.ok(!own.includes('(#id/'), 'the source cites nothing of itself');
  });

  test('a thread document cites a document of the default graph with `../`, and the projection of the thread document reads back', () => {
    // The thread document `.threads/coder.md` (the display path) cites the target; a document of the default graph cites the thread document.
    const withCite = `# Thread\n\nThread body, citing [the sec](../design/target.md#id/${secId}) and [the doc](../design/target.md).\n`;
    writeFileSync(join(fx.threadsArtifacts, 'coder.md'), withCite, 'utf-8');
    runIngest(fx.store, ['.threads/coder.md'], true, false);
    assert.ok(textsOf('.threads/coder.md').some((t) => t.includes(`[the doc](aperas://id/${targetDoc})`)), 'stored as ids');
    const md = dry('.threads/coder.md');
    assert.ok(md.includes(`[the sec](../design/target.md#id/${secId})`), md);
    assert.ok(md.includes('[the doc](../design/target.md)'), md);
  });

  test('a projection reads back: the second ingest of the file changes no block, and projecting again gives the same bytes', () => {
    const first = projectToDisk(fx, 'issues/source.md');
    assert.ok('markdown' in first);
    const bytes = readFileSync(join(fx.artifactsRoot, 'issues/source.md'), 'utf-8');
    const texts = textsOf('issues/source.md');
    const again = ingestArtifact(fx.store, 'issues/source.md', true, true)!;
    assert.deepEqual([again.reconciliation?.added, again.reconciliation?.removed, again.reconciliation?.changed], [0, 0, 0]);
    assert.deepEqual(textsOf('issues/source.md'), texts, 'the stored texts are the same');
    assert.equal(dry('issues/source.md'), bytes);
    const second = projectToDisk(fx, 'issues/source.md', true);
    assert.ok('markdown' in second);
    assert.equal(readFileSync(join(fx.artifactsRoot, 'issues/source.md'), 'utf-8'), bytes);
  });

  test('a folder README projects its links too, from the folder', () => {
    writeArtifact(fx, 'design/README.md', `# Design\n\nSee [the sec](../design/target.md#id/${secId}) and [source](../issues/source.md).\n`);
    runIngest(fx.store, ['design/README.md'], true, false);
    const md = dry('design');
    assert.ok(md.includes(`[the sec](target.md#id/${secId})`), md);
    assert.ok(md.includes('[source](../issues/source.md)'), md);
  });

  test('a target that is renamed is followed by the next projection', () => {
    const artifact = wrap(fx.store, targetDoc) as unknown as ArtifactNode;
    artifact.title = 'renamed.md'; // the path is derived from the titles
    const md = dry('issues/source.md');
    assert.ok(md.includes(`[the sec](../design/renamed.md#id/${secId})`), md);
    assert.ok(md.includes('[the doc](../design/renamed.md)'), md);
    assert.ok(!md.includes('target.md'), md);
  });

  test('a drafted link to a thread document by `../threads.<projectId>/…` is stored as the id, and the old alias form still is', () => {
    const id = fx.store.threadsGraph;
    writeArtifact(fx, 'issues/drafted.md', `# Drafted\n\nBy id [a](../${id}/coder.md), by alias [b](../.threads/coder.md).\n`);
    runIngest(fx.store, ['issues/drafted.md'], true, false);
    const texts = textsOf('issues/drafted.md');
    assert.ok(texts.some((t) => t.includes(`[a](aperas://id/${threadDoc})`) && t.includes(`[b](aperas://id/${threadDoc})`)), JSON.stringify(texts));
    const md = dry('issues/drafted.md');
    assert.ok(md.includes(`[a](../${id}/coder.md)`) && md.includes(`[b](../${id}/coder.md)`), md);
    const again = ingestArtifact(fx.store, 'issues/drafted.md', true, true)!;
    assert.deepEqual([again.reconciliation?.added, again.reconciliation?.removed, again.reconciliation?.changed], [0, 0, 0]);
  });

  test('a link to the root folder is written `..` from a document one folder down and `../..` from two, and ingest reads it back', () => {
    const rootId = idOf(fx, '.');
    writeArtifact(fx, 'issues/root.md', `# Root\n\nUp [here](..) and [there](../issues/source.md).\n`);
    writeArtifact(fx, 'issues/deep/root2.md', `# Root2\n\nUp [two](../..).\n`);
    runIngest(fx.store, ['issues/root.md', 'issues/deep/root2.md'], true, false);
    assert.ok(textsOf('issues/root.md').some((t) => t.includes(`[here](aperas://id/${rootId})`)), JSON.stringify(textsOf('issues/root.md')));
    assert.ok(textsOf('issues/deep/root2.md').some((t) => t.includes(`[two](aperas://id/${rootId})`)), JSON.stringify(textsOf('issues/deep/root2.md')));
    assert.ok(dry('issues/root.md').includes('[here](..)'));
    assert.ok(dry('issues/deep/root2.md').includes('[two](../..)'));
    const again = ingestArtifact(fx.store, 'issues/root.md', true, true)!;
    assert.deepEqual([again.reconciliation?.added, again.reconciliation?.removed, again.reconciliation?.changed], [0, 0, 0]);
  });

  test('a thread document links to the root folder of the default graph by `..` and a document links to the root folder of the threads graph by `../threads.<projectId>`', () => {
    const rootId = idOf(fx, '.');
    const threadRoot = fx.store.maps.liveAtPath('.', { graph: fx.store.threadsGraph, kind: 'FolderNode' });
    assert.ok(threadRoot, 'the threads graph has a root folder');
    writeFileSync(join(fx.threadsArtifacts, 'coder.md'), `# Thread\n\nUp [root](..).\n`, 'utf-8');
    runIngest(fx.store, ['.threads/coder.md'], true, false);
    assert.ok(textsOf('.threads/coder.md').some((t) => t.includes(`[root](aperas://id/${rootId})`)), JSON.stringify(textsOf('.threads/coder.md')));
    assert.ok(dry('.threads/coder.md').includes('[root](..)'));
    writeArtifact(fx, 'issues/toThreads.md', `# To\n\nThreads [root](../${fx.store.threadsGraph}).\n`);
    runIngest(fx.store, ['issues/toThreads.md'], true, false);
    assert.ok(textsOf('issues/toThreads.md').some((t) => t.includes(`[root](aperas://id/${threadRoot})`)), JSON.stringify(textsOf('issues/toThreads.md')));
    assert.ok(dry('issues/toThreads.md').includes(`[root](../${fx.store.threadsGraph})`));
  });

  test('a reference to a node that is gone stays in the stored form', () => {
    const gone = 'BlockNode:00ZZZZZZZZZZZ';
    writeArtifact(fx, 'issues/gone.md', '# Gone\n\nBody.\n');
    runIngest(fx.store, ['issues/gone.md'], true, false);
    const block = wrap(fx.store, idOf(fx, 'issues/gone.md/Gone')) as unknown as { text?: string };
    block.text = `Citing [nobody](aperas://id/${gone}).`;
    assert.ok(dry('issues/gone.md').includes(`[nobody](aperas://id/${gone})`));
  });
});
