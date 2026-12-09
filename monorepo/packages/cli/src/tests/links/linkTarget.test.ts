// The id a link's destination names, as the webapp reads it (`packages/web/src/linkTarget.ts`, behind `Inline.tsx`): the stored form
// `aperas://id/<ID>` and a `#id/<ID>` fragment name one; a bare path, a slug anchor and another scheme do not.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { linkTargetId } from '../../../../web/src/linkTarget.ts';

describe('the webapp reads the id of a link destination', () => {
  test('the stored form names its id, for each of the three kinds', () => {
    for (const id of ['BlockNode:00E5BR67Z0001', 'ArtifactNode:00E5BR67Z0002', 'FolderNode:00E5BR67Z0003']) assert.equal(linkTargetId(`aperas://id/${id}`), id);
  });

  test('a `#id/<ID>` fragment names its id, whatever path stands before it', () => {
    assert.equal(linkTargetId('#id/BlockNode:AB12'), 'BlockNode:AB12');
    assert.equal(linkTargetId('../design/linking.md#id/BlockNode:AB12'), 'BlockNode:AB12');
    assert.equal(linkTargetId('../design/linking.md#a-slug/id/BlockNode:AB12'), 'BlockNode:AB12');
  });

  test('a destination that names no id gives null', () => {
    for (const url of ['../design/linking.md', '#a-slug', 'https://example.com/id/BlockNode:AB12', 'aperas://id/Link:AB12', 'aperas://id/BlockNode:AB12/extra', 'aperas://tree/design/linking.md', 'aperas://id/BlockNode:']) {
      assert.equal(linkTargetId(url), null, url);
    }
  });
});
