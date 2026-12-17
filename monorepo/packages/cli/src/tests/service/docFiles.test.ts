// `findDoc` (`service/docFiles.ts`): where the document routes find `openapi.yaml` and `README.md` for each layout of the code, the first place that has the file winning, and null when none has it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findDoc } from '../../service/docFiles';

describe('findDoc: each layout of the code finds the documents', () => {
  const root = mkdtempSync(join(tmpdir(), 'aperas-docfiles-'));
  const put = (...parts: string[]): string => { const p = join(root, ...parts); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, 'x'); return p; };

  test('beside the bundle (the built copy), one level above it (the npm package) and two above the source directory', () => {
    const built = put('built', 'README.md');
    assert.equal(findDoc('README.md', join(root, 'built')), built);
    const pkg = put('pkg', 'openapi.yaml');
    mkdirSync(join(root, 'pkg', 'dist'), { recursive: true });
    assert.equal(findDoc('openapi.yaml', join(root, 'pkg', 'dist')), pkg);
    const src = put('cli', 'README.md');
    mkdirSync(join(root, 'cli', 'src', 'service'), { recursive: true });
    assert.equal(findDoc('README.md', join(root, 'cli', 'src', 'service')), src);
  });

  test('the nearest one wins, and a missing file is null', () => {
    const near = put('near', 'dist', 'README.md');
    put('near', 'README.md');
    assert.equal(findDoc('README.md', join(root, 'near', 'dist')), near);
    assert.equal(findDoc('openapi.yaml', join(root, 'near', 'dist')), null);
    rmSync(root, { recursive: true, force: true });
  });
});
