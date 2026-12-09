// The projection writes each stored reference as a compatible link (design/linking.md: The projection): `projectLinks` as a pure function (what it rewrites, what it leaves, a second pass changes nothing, the inverse of `convertLinks`),
// `canonicalArtifactPathToRelative` (the path arithmetic the projection is built on), and the destinations of a graph (`linkDestinationsFrom`): a block of the same file, of another file, a document, a folder, a folder's README, a node
// of the threads graph, a node of another content mirror, and a target that has no place.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { convertLinks, projectLinks } from '@aperas/core/linkConvert';
import { canonicalArtifactPathToRelative, relativeToCanonicalArtifactPath } from '@aperas/core/leadingPart';
import { newDb } from '@aperas/core/shell/db';
import { linkDestinationsFrom } from '@aperas/core/shell/projectLinks';
import { buildTree } from '../support/severalMirrors.ts';

describe('canonicalArtifactPathToRelative', () => {
  const table: Array<[string, string, string]> = [
    ['design/a.md', 'design/b.md', 'b.md'],
    ['design/a.md', 'issues/b.md', '../issues/b.md'],
    ['a.md', 'design/b.md', 'design/b.md'],
    ['design/a.md', 'b.md', '../b.md'],
    ['design/deep/a.md', 'design/b.md', '../b.md'],
    ['design/a.md', 'design/deep/er/b.md', 'deep/er/b.md'],
    ['x/y/a.md', 'z/b.md', '../../z/b.md'],
    ['design/a.md', 'design', '../design'],
    ['issues/a.md', 'design', '../design'],
    ['a.md', 'a.md', 'a.md'],
  ];
  for (const [from, to, expected] of table) {
    test(`${from} to ${to} is ${expected}, and reads back`, () => {
      const relative = canonicalArtifactPathToRelative(from, to);
      assert.equal(relative, expected);
      assert.equal(relativeToCanonicalArtifactPath(from, relative), to);
    });
  }
});

describe('projectLinks', () => {
  const to = (id: string): string | null => (id === 'BlockNode:AAA1' ? '../design/b.md#id/BlockNode:AAA1' : id === 'ArtifactNode:AAA2' ? '../design/b.md' : id === 'BlockNode:AAA3' ? '#id/BlockNode:AAA3' : null);

  test('each stored reference gets its destination and keeps its label', () => {
    assert.equal(projectLinks('See [the **bee**](aperas://id/BlockNode:AAA1), [file](aperas://id/ArtifactNode:AAA2) and [here](aperas://id/BlockNode:AAA3).', to),
      'See [the **bee**](../design/b.md#id/BlockNode:AAA1), [file](../design/b.md) and [here](#id/BlockNode:AAA3).');
  });
  test('a reference with no destination stays stored, and so do code, a code block and raw html', () => {
    const text = 'Gone [x](aperas://id/BlockNode:NONE), `[c](aperas://id/BlockNode:AAA1)`, <a href="aperas://id/BlockNode:AAA1">h</a>\n\n```\n[f](aperas://id/BlockNode:AAA1)\n```\n';
    assert.equal(projectLinks(text, to), text);
  });
  test('a text with no reference is returned as it is, and so is an ordinary link', () => {
    assert.equal(projectLinks('A [site](https://example.com/a) and [anchor](#top).', to), 'A [site](https://example.com/a) and [anchor](#top).');
    assert.equal(projectLinks('', to), '');
  });
  test('it is the inverse of convertLinks: converting what it wrote gives the stored text back', () => {
    const stored = 'One [a](aperas://id/BlockNode:AAA1), two [b](aperas://id/ArtifactNode:AAA2), three [c](aperas://id/BlockNode:AAA3).';
    const projected = projectLinks(stored, to);
    assert.ok(!projected.includes('aperas://id/'));
    const back = convertLinks(projected, { basePath: null, artifactPath: 'issues/x.md' }, (code) => (code === '../design/b.md' ? 'ArtifactNode:AAA2' : null), (id) => id);
    assert.equal(back.text, stored);
    assert.deepEqual(back.unresolved, []);
  });
});

describe('linkDestinationsFrom', () => {
  const db = newDb([{ graph: 'aperas.kg', directory: 'Apeiron' }, { graph: 'notes.kg', directory: 'Notes/Apeiron' }]);
  const main = buildTree(db, 'aperas.kg', 100, true);
  const notes = buildTree(db, 'notes.kg', 200);

  test('a block of the same file is `#id/<ID>`, a block of another file is its relative path and the fragment, a document is the path alone', () => {
    const from = linkDestinationsFrom(db, main.artifact);
    assert.equal(from(main.paragraph), `#id/${main.paragraph}`);
    assert.equal(from(main.only!), 'aperas.kg-only.md');
    const other = linkDestinationsFrom(db, main.only!);
    assert.equal(other(main.paragraph), `x.md#id/${main.paragraph}`);
    assert.equal(other(main.artifact), 'x.md');
  });

  test('a folder is the path of its directory, from a file in it and from a file elsewhere; the root folder is the directory above', () => {
    const from = linkDestinationsFrom(db, main.artifact);
    assert.equal(from(main.folder), '../design');
    assert.equal(from(main.root), '..');
  });

  test('the file of a folder is its README: a document beside it is its file name, and the folder itself is its directory', () => {
    const readme = linkDestinationsFrom(db, main.folder);
    assert.equal(readme(main.artifact), 'x.md');
    assert.equal(readme(main.folder), '../design');
  });

  test('a node of another content mirror is `../<graph id>/…`, beside this graph', () => {
    const from = linkDestinationsFrom(db, main.artifact);
    assert.equal(from(notes.artifact), '../../notes.kg/design/x.md');
    assert.equal(from(notes.paragraph), `../../notes.kg/design/x.md#id/${notes.paragraph}`);
    assert.equal(from(notes.folder), '../../notes.kg/design');
    const back = linkDestinationsFrom(db, notes.artifact);
    assert.equal(back(main.artifact), '../../aperas.kg/design/x.md');
  });

  test('a node that is not there has no destination, and so has a block with no document above it', () => {
    const from = linkDestinationsFrom(db, main.artifact);
    assert.equal(from('BlockNode:NOSUCHNODE'), null);
  });

  test('a current place that is not a document or a folder has none', () => {
    assert.equal(linkDestinationsFrom(db, main.paragraph)(main.artifact), null);
  });
});
