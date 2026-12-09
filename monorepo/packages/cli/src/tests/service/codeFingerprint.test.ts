// The stale-code fingerprint (`service/codeVersion.ts`; planning/core.md, Batch 19, piece 2; design/core.md, "The code fingerprint, the protocol number and what the handshake does not see"): it changes with a file of `packages/cli/src` or `packages/core/src` that the service can load,
// and does not change with a file under `packages/cli/src/tests`, which it cannot. The cases run on a scratch `packages` directory of the same shape (`computeCodeFingerprint(packagesDir)`), so the source tree of this checkout, which other test files fingerprint at the same time, is never written.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { computeCodeFingerprint } from '../../service/codeVersion';

const REAL_PACKAGES = resolve(import.meta.dirname, '..', '..', '..', '..');

describe('the code fingerprint', () => {
  let packages: string;
  const write = (rel: string, text = '// a file\n'): string => {
    const file = join(packages, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const later = (file: string): void => utimesSync(file, new Date(), new Date(statSync(file).mtimeMs + 5000));

  before(() => {
    packages = mkdtempSync(join(tmpdir(), 'aperas-fingerprint-'));
    write('cli/src/aperas.ts');
    write('cli/src/service/service.ts');
    write('core/src/node.ts');
    write('cli/src/tests/commands/a.test.ts');
  });
  after(() => rmSync(packages, { recursive: true, force: true }));

  test('is the fingerprint of the source tree of this checkout by default, and the constant of a tree with no source', () => {
    assert.match(computeCodeFingerprint(), /^[0-9a-f]{12}$/);
    assert.equal(computeCodeFingerprint(), computeCodeFingerprint(REAL_PACKAGES));
    assert.equal(computeCodeFingerprint(join(packages, 'nothing-here')), 'built');
  });

  test('does not change when a file under cli/src/tests is added, edited, touched or removed', () => {
    const before = computeCodeFingerprint(packages);
    const top = write('cli/src/tests/zzScratch.ts');
    const nested = write('cli/src/tests/commands/b.test.ts');
    assert.equal(computeCodeFingerprint(packages), before, 'added at the top of tests and in a group directory');
    writeFileSync(top, '// edited, and longer than before\n');
    later(nested);
    later(join(packages, 'cli/src/tests/commands/a.test.ts'));
    assert.equal(computeCodeFingerprint(packages), before, 'edited and touched');
    rmSync(top);
    rmSync(nested);
    assert.equal(computeCodeFingerprint(packages), before, 'removed');
  });

  test('changes when a file under cli/src or core/src outside the tests is added, edited, touched or removed', () => {
    const before = computeCodeFingerprint(packages);
    for (const rel of ['cli/src/zzScratch.ts', 'cli/src/service/zzScratch.ts', 'core/src/zzScratch.ts', 'cli/src/testsLike/zzScratch.ts']) {
      const file = write(rel);
      const added = computeCodeFingerprint(packages);
      assert.notEqual(added, before, `added ${rel}`);
      writeFileSync(file, '// edited, and longer than before\n');
      const edited = computeCodeFingerprint(packages);
      assert.notEqual(edited, added, `edited ${rel}`);
      later(file);
      assert.notEqual(computeCodeFingerprint(packages), edited, `touched ${rel}`);
      rmSync(file);
      assert.equal(computeCodeFingerprint(packages), before, `removed ${rel}`);
    }
    for (const rel of ['cli/src/aperas.ts', 'core/src/node.ts']) {
      later(join(packages, rel));
      assert.notEqual(computeCodeFingerprint(packages), before, `touched ${rel}`);
      utimesSync(join(packages, rel), new Date(0), new Date(0));
      write(rel); // set a fresh mtime for the next comparison
    }
  });
});
