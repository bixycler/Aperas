// `atomicWriteFile` (`core/src/shell/atomicWrite.ts`): the text is whole under the final name, an older file is replaced and no temporary file is left behind; a write that fails leaves the final name as it was and removes its
// temporary file; the temporary name is one no reader of the mirror takes for a file of its own.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, statSync, symlinkSync, lstatSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFile, crashHookOf, removeLeftoverTemporaries, temporaryNameOf } from '@aperas/core/shell/atomicWrite';

describe('atomicWriteFile', () => {
  let dir: string;
  before(() => { dir = mkdtempSync(join(tmpdir(), 'aperas-atomic-')); });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('writes the whole text, replaces an older file and leaves nothing beside it', () => {
    const path = join(dir, 'one.json');
    atomicWriteFile(path, 'first');
    assert.equal(readFileSync(path, 'utf-8'), 'first');
    const text = 'second ' + 'é'.repeat(100_000);
    atomicWriteFile(path, text);
    assert.equal(readFileSync(path, 'utf-8'), text);
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('one')), ['one.json']);
  });

  test('makes the directory, and the temporary name is not a mirror file name', () => {
    const path = join(dir, 'deep', 'er', 'cache.json');
    atomicWriteFile(path, '{}');
    assert.equal(readFileSync(path, 'utf-8'), '{}');
    assert.ok(!temporaryNameOf('BlockNode.jsonld').endsWith('.jsonld'), 'the temporary name does not end in .jsonld');
    assert.match(temporaryNameOf('x'), new RegExp(`\\.tmp-${process.pid}$`));
  });

  test('a write that fails (the rename cannot replace a directory) removes its temporary file and leaves the name as it was', () => {
    const path = join(dir, 'taken.json');
    mkdirSync(path);
    writeFileSync(join(path, 'inside'), 'x');
    assert.throws(() => atomicWriteFile(path, 'new'));
    assert.ok(statSync(path).isDirectory(), 'the name is still the directory');
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('taken')), ['taken.json'], 'no temporary file is left');
  });

  test('a link to the file is followed: the file it leads to is replaced, the link stays, and the temporary file is made beside the file', () => {
    const real = join(dir, 'real');
    mkdirSync(real);
    writeFileSync(join(real, 'target.json'), 'old');
    const linked = join(dir, 'linked.json');
    symlinkSync(join(real, 'target.json'), linked);
    atomicWriteFile(linked, 'new');
    assert.ok(lstatSync(linked).isSymbolicLink(), 'the link is still a link');
    assert.equal(readFileSync(join(real, 'target.json'), 'utf-8'), 'new');
    assert.deepEqual(readdirSync(real), ['target.json']);
  });

  test('a link to the directory is followed: the file is whole in the directory it leads to', () => {
    const real = join(dir, 'real-dir');
    mkdirSync(real);
    const linkedDir = join(dir, 'linked-dir');
    symlinkSync(real, linkedDir);
    atomicWriteFile(join(linkedDir, 'f.json'), 'text');
    assert.equal(readFileSync(join(real, 'f.json'), 'utf-8'), 'text');
    assert.deepEqual(readdirSync(real), ['f.json']);
  });

  test('the leftovers of a killed write are removed: only `<name of a mirror file>.tmp-<digits>` beside a mirror file', () => {
    const d = join(dir, 'leftovers');
    mkdirSync(d);
    for (const name of ['BlockNode.jsonld', 'BlockNode.jsonld.tmp-123', 'BlockNode.jsonld.tmp-9', 'Other.jsonld.tmp-1', 'BlockNode.jsonld.tmp-x', 'BlockNode.jsonld.rejected-1.json']) writeFileSync(join(d, name), 'x');
    const removed = removeLeftoverTemporaries([join(d, 'BlockNode.jsonld'), join(d, 'Missing.jsonld'), join(dir, 'nowhere', 'F.jsonld')]);
    assert.deepEqual(removed.map((p) => p.split('/').pop()).sort(), ['BlockNode.jsonld.tmp-123', 'BlockNode.jsonld.tmp-9']);
    assert.deepEqual(readdirSync(d).sort(), ['BlockNode.jsonld', 'BlockNode.jsonld.rejected-1.json', 'BlockNode.jsonld.tmp-x', 'Other.jsonld.tmp-1']);
  });

  test('the crash hook is inert without its variable, rejects an unknown point, and counts the files of a flush', () => {
    assert.equal(crashHookOf({}), undefined);
    assert.equal(crashHookOf({ APERAS_TEST_CRASH_AT: '' }), undefined);
    assert.throws(() => crashHookOf({ APERAS_TEST_CRASH_AT: 'nowhere' }), /no crash point/);
    const hook = crashHookOf({ APERAS_TEST_CRASH_AT: 'after-rename:2' })!;
    hook('temporary-written'); hook('after-rename'); // the first file: no kill
    assert.ok(existsSync(dir), 'the process is still here');
  });
});
