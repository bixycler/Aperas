// Ingest stores links in the canonical form (`[title](aperas://id/<ID>)`) and converts before the reconcile compares: a file of compatible links, ingested twice,
// reports no changed block the second time; a reference to a heading that the same file creates is converted in a second pass.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getArtifactsDir } from '@aperas/core/artifacts';
import { trackArtifact, ingestArtifact } from '@aperas/core/shell/artifacts';
import { ingestFolderTree } from '@aperas/core/shell/folders';
import { wrap, type ArtifactNode, type TreeNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';

describe('ingest: links stored in the canonical form', () => {
  let fx: FixtureStore;
  let target = '';
  let source = '';
  before(() => { fx = makeFixtureStore('link_conversion'); target = `${fx.demoDir}/target.md`; source = `${fx.demoDir}/source.md`; });
  after(() => fx.cleanup());

  const ingest = (path: string, markdown: string) => {
    writeFileSync(join(getArtifactsDir(), path), markdown, 'utf-8');
    trackArtifact(fx.store, path);
    ingestFolderTree(fx.store);
    return ingestArtifact(fx.store, path, true, true)!;
  };
  const artifactAt = (path: string) => wrap(fx.store, fx.store.maps.liveAtPath(path, { graph: fx.store.defaultGraph, kind: 'ArtifactNode' })!) as unknown as ArtifactNode;
  const textsOf = (path: string): string[] => {
    const out: string[] = [];
    const walk = (node: TreeNode): void => {
      const text = (node as unknown as { text?: string }).text;
      if (text) out.push(text);
      for (const child of node.treeChildren) walk(child);
    };
    walk(artifactAt(path));
    return out;
  };
  const titlesOf = (path: string): string[] => {
    const out: string[] = [];
    const walk = (node: TreeNode): void => {
      out.push((node as unknown as { title: string }).title);
      for (const child of node.treeChildren) walk(child);
    };
    walk(artifactAt(path));
    return out;
  };

  test('compatible links to an existing document are stored as ids, and the second ingest changes no block', () => {
    ingest(target, '# Target\n\nThe target body.\n');
    const targetId = artifactAt(target).id;
    const markdown = '# Source\n\n- **See [the target](./target.md)**: a whole-file link in a lead-in.\n- Plain item with [another](./target.md) link.\n';
    const first = ingest(source, markdown);
    assert.ok((first.reconciliation === null) || first.reconciliation.added >= 0);
    const texts = textsOf(source);
    assert.ok(texts.every((t) => !t.includes('./target.md')), `no compatible link is left: ${JSON.stringify(texts)}`);
    assert.ok(texts.some((t) => t.includes(`[another](aperas://id/${targetId})`)), JSON.stringify(texts));
    assert.ok(titlesOf(source).some((t) => t === `**See [the target](aperas://id/${targetId})**`), JSON.stringify(titlesOf(source)));
    const second = ingest(source, markdown);
    assert.equal(second.reconciliation?.changed, 0);
    assert.equal(second.reconciliation?.added, 0);
    assert.equal(second.reconciliation?.removed, 0);
  });

  test('the description of the front matter is converted too', () => {
    const targetId = artifactAt(target).id;
    ingest(source, '---\ndescription: Read [the target](./target.md).\n---\n\n# Source\n\nBody.\n');
    const props = artifactAt(source).props as unknown as Array<{ key: string; value: string }>;
    assert.equal(props.find((p) => p.key === 'description')?.value, `Read [the target](aperas://id/${targetId}).`);
  });

  test('a reference to a heading that the same file creates is converted in a second pass, and the second ingest changes no block', () => {
    const markdown = '# Forward\n\nSee [the later section](aperas://tree/link_conversion/forward.md/--forward/---later-section) below.\n\n## Later section\n\nThe section body.\n';
    ingest(`${fx.demoDir}/forward.md`, markdown);
    const texts = textsOf(`${fx.demoDir}/forward.md`);
    const later = texts.find((t) => t.startsWith('See '))!;
    assert.match(later, /^See \[the later section\]\(aperas:\/\/id\/BlockNode:[0-9A-Za-z]+\) below\.$/, later);
    const second = ingest(`${fx.demoDir}/forward.md`, markdown);
    assert.equal(second.reconciliation?.changed, 0);
    assert.equal(second.reconciliation?.added, 0);
    assert.equal(second.reconciliation?.removed, 0);
  });
});
