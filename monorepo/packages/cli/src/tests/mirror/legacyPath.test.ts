// A mirror that `aperas migrate` has not changed still stores a `path` on its artifacts and folders (planning/core.md, Batch 16 piece 7): the schema no longer declares the field, and the load is strict (decided by the
// user, 2026-12-06): it refuses each document that carries one, and the refusal names `aperas migrate`. The load also names, once, every live artifact or folder whose chain does not reach the root.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { newDb, openDb, loadRefusal } from '@aperas/core/shell/db';
import { A_DESIGN, A_EMPTY, F_DOCS, F_ROOT, fixtureDocs, idOf, scratchRoot, testMapping, textsOf, writeTexts } from '../support/mirrorFixture.ts';

let scratch: ReturnType<typeof scratchRoot>;
beforeEach(() => { scratch = scratchRoot(); });
afterEach(() => scratch.cleanup());

const withStoredPaths = (docs: Record<string, unknown[]>): Record<string, unknown[]> => {
  const stored: Record<string, string> = { [F_ROOT]: '.', [F_DOCS]: 'docs', [A_DESIGN]: 'docs/design.md', [A_EMPTY]: 'docs/empty.md' };
  for (const file of ['Apeiron/ArtifactNode.jsonld', 'Apeiron/FolderNode.jsonld']) {
    docs[file] = docs[file]!.map((d) => { const doc = d as Record<string, unknown>; return stored[doc['@id'] as string] === undefined ? doc : { ...doc, path: stored[doc['@id'] as string] }; });
  }
  return docs;
};
const open = (docs: Record<string, unknown[]>) => {
  writeTexts(scratch.root, textsOf(testMapping(), docs));
  return openDb(scratch.root, newDb().settings);
};

describe('a mirror that still stores a path', () => {
  test('is refused: each document that carries one is a load error, and the refusal names `aperas migrate`', () => {
    const { load } = open(withStoredPaths(fixtureDocs()));
    assert.equal(load.errors.length, 4, JSON.stringify(load.errors));
    for (const e of load.errors) assert.match(e.message, /path/);
    const refusal = loadRefusal(load)!;
    assert.match(refusal, /4 of them carry a stored `path`.*run `aperas migrate`/);
    assert.match(loadRefusal(load, { limit: 1 })!, /aperas migrate/);
  });

  test('a mirror with no stored path is loaded with no error and no warning', () => {
    const { load, warnings } = open(fixtureDocs());
    assert.deepEqual({ errors: load.errors, rejected: load.rejected, warnings }, { errors: [], rejected: [], warnings: [] });
    assert.equal(loadRefusal(load), undefined);
  });
});

describe('a live artifact whose chain does not reach the root', () => {
  test('is named once at the load, with the reason; a tombstone and a node that derives are not', () => {
    const docs = fixtureDocs();
    const lone = idOf('ArtifactNode', 77);
    const gone = idOf('ArtifactNode', 78);
    docs['Apeiron/ArtifactNode.jsonld']!.push({ '@id': lone, '@type': 'ArtifactNode', title: 'concepts.md', children: [] }, { '@id': gone, '@type': 'ArtifactNode', title: 'gone.md', tombstonedAt: '2026-12-06T00:00:00.000Z', children: [] });
    const { warnings } = open(docs);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0]!, new RegExp(`^1 live artifact\\(s\\) or folder\\(s\\) have no derivable path .*${lone} \\(${lone} has no parent\\)`));
    assert.equal(warnings[0]!.includes(gone), false);
  });
});
