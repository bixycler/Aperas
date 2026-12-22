// `aperas project --dry-run` prints exactly the bytes a real projection writes: the lines of the output, each followed by the newline that printing adds, give the markdown back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectOutput } from '../../service/cliLines.ts';

const asPrinted = (lines: string[]) => lines.map((l) => l + '\n').join('');

test('a dry run prints the markdown byte for byte when it ends in a newline', () => {
  const markdown = '# Title\n\nText.\n';
  const out = projectOutput('a.md', { markdown, targetFile: '/x/a.md' }, true);
  assert.equal(asPrinted(out.lines), markdown);
});

test('a dry run of markdown with a blank last line keeps that line', () => {
  const markdown = '# Title\n\n';
  const out = projectOutput('a.md', { markdown, targetFile: '/x/a.md' }, true);
  assert.equal(asPrinted(out.lines), markdown);
});
