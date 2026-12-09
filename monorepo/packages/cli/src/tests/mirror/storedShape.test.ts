// The stored shape of a mirror (planning/core.md, piece 3 of Batch 19): `storedShape` in the `aperas.graph.json` of its directory, read as shape 0 when a directory holds documents and says none and as the current one when it holds none; written with the other fields kept; stamped
// by the first dump into a directory with no stamp and never over another; and the words of the refusal for an older and a newer mirror.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STORED_SHAPE, holdsDocuments, readStoredShape, shapeOfMirror, stampIfUnstamped, storedShapeRefusal, writeStoredShape } from '@aperas/core/storedShape';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { newDb } from '@aperas/core/shell/db';

describe('the stored shape of a mirror', () => {
  let root: string;
  let dir: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'aperas-shape-')); dir = join(root, 'Apeiron'); mkdirSync(dir); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const withDocument = (): void => writeFileSync(join(dir, 'BlockNode.jsonld'), '[\n  {\n    "@id": "BlockNode:X",\n    "@type": "BlockNode"\n  }\n]\n');

  test('a directory with no document, or none at all, reads as the current shape; one with a document and no stamp is shape 0; a stamp says its number', () => {
    assert.equal(shapeOfMirror(join(root, 'absent')), STORED_SHAPE);
    assert.equal(shapeOfMirror(dir), STORED_SHAPE);
    writeFileSync(join(dir, 'BlockNode.jsonld'), '[]\n');
    assert.equal(holdsDocuments(dir), false);
    withDocument();
    assert.equal(holdsDocuments(dir), true);
    assert.equal(shapeOfMirror(dir), 0);
    writeFileSync(join(dir, 'aperas.graph.json'), JSON.stringify({ graphId: 'a.kg', storedShape: 7 }));
    assert.equal(shapeOfMirror(dir), 7);
  });

  test('a stamp is written with the other fields kept, beside the file and renamed, and a value that is no whole number of at least 1 is an error that names the file', () => {
    writeFileSync(join(dir, 'aperas.graph.json'), JSON.stringify({ graphId: 'a.kg' }));
    writeStoredShape(dir);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'aperas.graph.json'), 'utf-8')), { graphId: 'a.kg', storedShape: STORED_SHAPE });
    assert.deepEqual(readdirSync(dir), ['aperas.graph.json'], 'no temporary file is left');
    for (const bad of [0, -1, 1.5, '1', null]) {
      writeFileSync(join(dir, 'aperas.graph.json'), JSON.stringify({ storedShape: bad }));
      assert.throws(() => readStoredShape(dir), new RegExp(`${join(dir, 'aperas.graph.json').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: "storedShape" must be a whole number of at least 1`));
    }
    writeFileSync(join(dir, 'aperas.graph.json'), '[]');
    assert.throws(() => readStoredShape(dir), /must hold a JSON object/);
  });

  test('a dump stamps a directory that has no stamp and leaves a stamp that is there', () => {
    const db = newDb();
    dumpMirror(db.engine, root, db.mapping);
    assert.equal(readStoredShape(dir), STORED_SHAPE, 'the first dump stamps the main graph');
    writeFileSync(join(dir, 'aperas.graph.json'), JSON.stringify({ graphId: 'tree', storedShape: 3 }));
    dumpMirror(db.engine, root, db.mapping);
    assert.equal(readStoredShape(dir), 3, 'a stamp that is there is not written over');
    assert.equal(stampIfUnstamped(dir), false);
  });

  test('the refusal names an older mirror with aperas migrate and a newer one as newer than the code; a mirror of the number of the code is not refused', () => {
    const old = join(root, 'Old'); const cur = join(root, 'Cur'); const next = join(root, 'Next');
    for (const d of [old, cur, next]) { mkdirSync(d); writeFileSync(join(d, 'BlockNode.jsonld'), '[{"@id":"BlockNode:X","@type":"BlockNode"}]\n'); }
    writeStoredShape(cur);
    writeStoredShape(next, STORED_SHAPE + 1);
    assert.equal(storedShapeRefusal([{ graphId: 'cur.kg', apeiron: cur }]), null);
    const older = storedShapeRefusal([{ graphId: 'cur.kg', apeiron: cur }, { graphId: 'old.kg', apeiron: old }])!;
    assert.match(older, new RegExp(`old\\.kg \\(${old}\\) is of stored shape 0, and this code stores shape ${STORED_SHAPE}: migrate the mirror first, with the service stopped: aperas migrate \\(a dry run, which changes nothing\\), then aperas migrate --apply`));
    assert.equal(older.includes('cur.kg'), false);
    const newer = storedShapeRefusal([{ graphId: 'old.kg', apeiron: old }, { graphId: 'next.kg', apeiron: next }])!;
    assert.match(newer, /next\.kg \(.*\) is of stored shape 3, and this code stores shape 2: the mirror is newer than the code; run the service from a newer version of aperas/);
  });
});
