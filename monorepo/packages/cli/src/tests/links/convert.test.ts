// The conversion of the references of a text to the stored form `[title](aperas://id/<ID>)`, as a pure function (design/linking.md: The conversion, The label): the six input forms, what is left alone, a title kept as typed, a bare reference that takes its label once, a second pass that changes nothing, and offsets that each point at a `[`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { convertLinks, type LinkPlace } from '@aperas/core/linkConvert';

const place: LinkPlace = { basePath: null, artifactPath: 'design/a.md' };
const known: Record<string, string> = {
  'aperas://tree/design/b.md/B': 'BlockNode:AAA1',
  'aperas://threads.p1/x.md/X': 'BlockNode:AAA2',
  '#slug-path': 'BlockNode:AAA3',
  '../design/c.md#Sec': 'BlockNode:AAA4',
  '../design/c.md': 'ArtifactNode:AAA5',
  '[[legacy/code]]': 'BlockNode:AAA6', // never seen as such: the parser hands the inside
  'legacy/code': 'BlockNode:AAA6',
};
const resolve = (code: string): string | null => known[code] ?? null;
const titles: Record<string, string> = { 'BlockNode:AAA1': 'Bee', 'BlockNode:ID01': 'The Id' };
const titleOf = (id: string): string => titles[id] ?? `T-${id}`;
const run = (text: string) => convertLinks(text, place, resolve, titleOf);

describe('convertLinks', () => {
  test('the six forms each become [title](aperas://id/<ID>), with the title as typed', () => {
    const table: Array<[string, string]> = [
      ['[mine](aperas://id/BlockNode:ID01)', '[mine](aperas://id/BlockNode:ID01)'],
      ['[mine](aperas://tree/design/b.md/B)', '[mine](aperas://id/BlockNode:AAA1)'],
      ['[mine](aperas://threads.p1/x.md/X)', '[mine](aperas://id/BlockNode:AAA2)'],
      ['[mine](../design/a.md#id/BlockNode:ID01)', '[mine](aperas://id/BlockNode:ID01)'],
      ['[mine](#id/BlockNode:ID01)', '[mine](aperas://id/BlockNode:ID01)'],
      ['[mine](#slug-path)', '[mine](aperas://id/BlockNode:AAA3)'],
      ['[mine](../design/c.md#Sec)', '[mine](aperas://id/BlockNode:AAA4)'],
      ['[mine](../design/c.md)', '[mine](aperas://id/ArtifactNode:AAA5)'],
      ['[mine]([[legacy/code]])', '[mine](aperas://id/BlockNode:AAA6)'],
    ];
    for (const [input, expected] of table) {
      const r = run(`See ${input} here.`);
      assert.equal(r.text, `See ${expected} here.`, input);
      assert.equal(r.unresolved.length, 0, input);
      assert.equal(r.links.length, 1, input);
      assert.equal(r.links[0].label, 'mine', input);
      assert.equal(r.text[r.links[0].position], '[', input);
    }
  });

  test('a #id/<ID> form converts by its text, without the resolver', () => {
    const r = convertLinks('[x](../any/where.md#id/BlockNode:ZZ9)', place, () => assert.fail('resolver called'), titleOf);
    assert.equal(r.text, '[x](aperas://id/BlockNode:ZZ9)');
  });

  test('a bare reference takes its label from the target, once: autolink, plain URL, empty label', () => {
    const r = run('A <aperas://id/BlockNode:ID01>, B aperas://id/BlockNode:AAA1. C [](aperas://id/BlockNode:ID01) D [](aperas://tree/design/b.md/B).');
    assert.equal(r.text, 'A [The Id](aperas://id/BlockNode:ID01), B [Bee](aperas://id/BlockNode:AAA1). C [The Id](aperas://id/BlockNode:ID01) D [Bee](aperas://id/BlockNode:AAA1).');
    assert.deepEqual(r.links.map((l) => l.label), ['The Id', 'Bee', 'The Id', 'Bee']);
  });

  test('a link in inline code or in a code block is left alone', () => {
    const text = 'Write `[t](aperas://id/BlockNode:ID01)` or `aperas://id/BlockNode:ID01` like so:\n\n```\n[t](aperas://tree/design/b.md/B)\n<aperas://id/BlockNode:ID01>\n```\n';
    const r = run(text);
    assert.equal(r.text, text);
    assert.deepEqual(r.links, []);
  });

  test('a link in a title, a title with markup and an external link', () => {
    const r = run('**Ask**: see [**bold** title](aperas://tree/design/b.md/B) and [site](https://example.com/p#s) and [plain](#nothing).');
    assert.equal(r.text, '**Ask**: see [**bold** title](aperas://id/BlockNode:AAA1) and [site](https://example.com/p#s) and [plain](#nothing).');
    assert.deepEqual(r.links.map((l) => l.label), ['**bold** title']);
    assert.deepEqual(r.unresolved.map((u) => [u.code, u.requiresAnchorMatch]), [['#nothing', true]]);
  });

  test('a code that does not resolve is left as written and reported at its offset', () => {
    const r = run('x [a](aperas://tree/design/b.md/B) y [b](aperas://tree/no/such) z');
    assert.equal(r.text, 'x [a](aperas://id/BlockNode:AAA1) y [b](aperas://tree/no/such) z');
    assert.equal(r.unresolved.length, 1);
    assert.equal(r.text[r.unresolved[0].position], '[');
    assert.equal(r.text.slice(r.unresolved[0].position, r.unresolved[0].position + 3), '[b]');
  });

  test('a second pass changes nothing, and every offset points at a [', () => {
    const input = 'a <aperas://id/BlockNode:ID01> b [m](aperas://tree/design/b.md/B) c aperas://id/BlockNode:ID01 d [n](#id/BlockNode:ID01) e [k](aperas://id/BlockNode:ID01) f [](#slug-path) g [z](aperas://tree/no/such)';
    const first = run(input);
    assert.equal(first.links.length, 6);
    for (const l of first.links) assert.equal(first.text[l.position], '[');
    for (const u of first.unresolved) assert.equal(first.text[u.position], '[');
    const second = run(first.text);
    assert.equal(second.text, first.text);
    assert.deepEqual(second.links, first.links);
    assert.deepEqual(second.unresolved, first.unresolved);
  });

  test('a text with no reference is returned unchanged', () => {
    const r = run('Nothing here, only **text** and a [site](https://example.com).\n');
    assert.equal(r.text, 'Nothing here, only **text** and a [site](https://example.com).\n');
    assert.deepEqual(r.links, []);
  });
});
