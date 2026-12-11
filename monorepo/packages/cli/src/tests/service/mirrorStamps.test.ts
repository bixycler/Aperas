// The stamps of the files of the mirror (`mirrorStamps.ts`): a stamp made at a write takes the hash of the text written; a file whose facts are as the stamp
// says has not changed; a file whose facts differ is hashed, and a change of its bytes is found whatever its size, while a file touched with the same bytes is not
// taken for a change; a file that came or went is a change.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, utimesSync, unlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeFileHash } from '@aperas/core/artifacts';
import { divergedFile, divergedFiles, stampBytes, stampOfFile, stampOfWrite } from '../../service/mirrorStamps';

describe('the stamps of the files of the mirror', () => {
  let dir = '';
  let file = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aperas-stamps-')); file = join(dir, 'BlockNode.jsonld'); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (text: string) => { writeFileSync(file, text); return stampOfWrite(file, text); };

  test('a stamp of a write is the hash of the text written and the size of the file, and the same as a stamp read from the file', () => {
    const text = '[\n  {\n    "@id": "x"\n  }\n]\n';
    const stamp = write(text);
    assert.equal(stamp!.hash, computeFileHash(text));
    assert.equal(stampBytes(stamp), Buffer.byteLength(text));
    assert.deepEqual(stampOfFile(file), stamp);
    assert.equal(divergedFile(file, stamp), false);
  });

  test('an outside change of the bytes is found, also when it keeps the size of the file', () => {
    const stamp = write('[\n  "aaaa"\n]\n');
    writeFileSync(file, '[\n  "bbbb"\n]\n');
    assert.equal(divergedFile(file, stamp), true);
    const again = write('[\n  "cccc"\n]\n');
    writeFileSync(file, readFileSync(file, 'utf-8') + '\n');
    assert.equal(divergedFile(file, again), true);
  });

  test('a file touched with its bytes unchanged is not a change, though its facts are read again', () => {
    const stamp = write('[]\n');
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    assert.equal(divergedFile(file, stamp), false);
  });

  test('a file that went, or came where none was, is a change; a file with no stamp at all is one too', () => {
    const stamp = write('[]\n');
    unlinkSync(file);
    assert.equal(divergedFile(file, stamp), true);
    assert.equal(divergedFile(file, null), false, 'no file, and the stamp says none');
    writeFileSync(file, '[]\n');
    assert.equal(divergedFile(file, null), true);
    assert.deepEqual(divergedFiles([file, join(dir, 'other.jsonld')], {}), [file, join(dir, 'other.jsonld')]);
  });
});
