// The front matter of a document survives an ingest over blocks already ingested: a second ingest that leaves the description as it was keeps the
// description, with the same prop, and does not leave a prop with no key and no value (it read back as `undefined: undefined` in a projection).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getArtifactsDir } from '@aperas/core/artifacts';
import { trackArtifact, ingestArtifact } from '@aperas/core/shell/artifacts';
import { ingestFolderTree } from '@aperas/core/shell/folders';
import { wrap, type ArtifactNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';

describe('ingest: front matter over an earlier ingest', () => {
  let fx: FixtureStore;
  let path = '';
  before(() => { fx = makeFixtureStore('frontmatter_reingest'); path = `${fx.demoDir}/front.md`; });
  after(() => fx.cleanup());

  const ingest = (markdown: string) => {
    writeFileSync(join(getArtifactsDir(), path), markdown, 'utf-8');
    trackArtifact(fx.store, path);
    ingestFolderTree(fx.store);
    return ingestArtifact(fx.store, path, true, true);
  };
  const propsOf = () => {
    const id = fx.store.maps.liveAtPath(path, { graph: fx.store.defaultGraph, kind: 'ArtifactNode' })!;
    return ((wrap(fx.store, id) as unknown as ArtifactNode).props as unknown as Array<{ id: string; key: string; value: string }>).map((p) => ({ id: p.id, key: p.key, value: p.value }));
  };

  test('an ingest with the same description keeps the prop, its key, its value and its id; a changed one replaces the value', () => {
    ingest('---\ndescription: A short description.\n---\n\n# Front\n\nFirst body.\n');
    const first = propsOf();
    assert.deepEqual(first.map(({ key, value }) => ({ key, value })), [{ key: 'description', value: 'A short description.' }]);
    ingest('---\ndescription: A short description.\n---\n\n# Front\n\nSecond body, edited.\n');
    assert.deepEqual(propsOf(), first);
    ingest('---\ndescription: Another description.\n---\n\n# Front\n\nSecond body, edited.\n');
    assert.deepEqual(propsOf().map(({ key, value }) => ({ key, value })), [{ key: 'description', value: 'Another description.' }]);
  });

  test('a document that drops its front matter ends with no props', () => {
    ingest('# Front\n\nNo front matter now.\n');
    const id = fx.store.maps.liveAtPath(path, { graph: fx.store.defaultGraph, kind: 'ArtifactNode' })!;
    assert.equal(((wrap(fx.store, id) as unknown as ArtifactNode).props ?? []).length, 0);
  });
});
