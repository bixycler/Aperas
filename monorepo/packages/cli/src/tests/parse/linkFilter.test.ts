// The test a sweep puts to a text before it parses it (`textMayHoldLink`, planning/core.md, Batch 20, piece 2): on every form of link that `collectLinkCodes` takes, the filtered read gives the occurrences of the full parse
// (code, position, label and flag), and a filter made too tight on purpose does not. The forms are those `internalLinkOf` names and the placements `collectLinkCodes` walks; nothing is added by guess. Pure: no store, no files.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { collectLinkCodesFromText, collectLinkCodesFiltered, textMayHoldLink, type LinkOccurrence } from '@aperas/core/astParser';

const ID = 'aperas://id/BlockNode:00E59VCT4R004';

/** [label, text, whether the full parse finds an occurrence in it] */
const CORPUS: Array<[string, string, boolean]> = [
  // The destinations of `internalLinkOf`: the stored and the input forms.
  ['id form', `See [target](${ID}) here.`, true],
  ['tree form', 'See [target](aperas://tree/design/core.md/--x--) here.', true],
  ['graph form', 'See [target](aperas://aperas.kg/design/core.md/--x--) here.', true],
  ['threads graph form', 'See [target](aperas://threads.p1/coder.md/--x--) here.', true],
  ['wikilink code', 'See [target]([[design/core.md]]) here.', true],
  ['wikilink code with spaces', 'See [target](<[[design/core.md/A heading]]>) here.', true],
  ['plain section anchor', 'See [here](#a-section).', true],
  ['path and fragment', 'See [there](../design/x.md#a-section).', true],
  ['dot', 'See [here](.).', true],
  ['dot dot', 'See [up](..).', true],
  ['relative path', 'See [x](./x.md) and [y](../y.md).', true],
  ['autolink of an aperas url', `See <${ID}> here.`, true],
  ['autolink of another scheme with a fragment', 'See <foo:bar#baz> here.', true],
  ['email autolink with a fragment mark', 'Write to <a#b@example.com> today.', true],
  ['two links on a line', `[a](${ID}) and [b](#c)`, true],
  // The placements `collectLinkCodes` walks.
  ['link in a list item', `- Item: [target](${ID})`, true],
  ['link in a blockquote', `> Quote [target](${ID})`, true],
  ['link in a table cell', `| a | b |\n| - | - |\n| [target](${ID}) | x |`, true],
  ['link in a heading line', `## Heading [target](${ID})`, true],
  ['link in a description line', `A description with [target](${ID}).`, true],
  ['link after a code span', `\`code\` then [target](${ID})`, true],
  ['emphasis around a link', `**bold [target](${ID}) bold**`, true],
  ['link after a hard line', `first line\n[target](${ID})`, true],
  // Not occurrences.
  ['escaped bracket', `Not a link: \\[x\\](${ID}).`, false],
  ['link inside inline code', `Use \`[title](${ID})\` to cite.`, false],
  ['link inside a code block', `\`\`\`\n[title](${ID})\n\`\`\``, false],
  ['indented code block', `    [title](${ID})`, false],
  ['reference-style link', `A [ref][1] here.\n\n[1]: ${ID}`, false],
  ['reference-style definition only', `[1]: ${ID}`, false],
  ['image', `![alt](${ID})`, false],
  ['bare aperas id', `The id ${ID} stands bare.`, false],
  ['bare path', 'See design/core.md for it.', false],
  ['external link', 'See [a](https://example.com/p#s).', false],
  ['bare scheme', 'See [b](aperas://).', false],
  ['literal url', 'See https://example.com/p#s and www.example.com.', false],
  ['plain email', 'Write to a@example.com.', false],
  ['email with a fragment mark', 'Write to a#b@example.com today (a literal the parser links as mailto:, never as an internal form).', false],
  ['hash and at apart', 'A #tag and a @mention.', false],
  ['plain prose', 'Nothing here but words.', false],
  ['empty', '', false],
  ['whitespace', '  \n ', false],
  ['html', '<span>text</span>', false],
  ['html with an attribute', "# Late <a name='late' class='aperas-anchor'></a>", false],
  ['external autolink', 'See <https://example.com/p#s> here.', false],
  ['email autolink', 'Write to <a@example.com> today.', false],
  ['a less-than sign in prose', 'If a < b and b > c then a:b.', false],
];

const key = (o: LinkOccurrence) => JSON.stringify([o.code, o.position, o.text, !!o.requiresAnchorMatch]);

describe('the filter in front of the link parse', () => {
  test('on every form of the corpus the filtered read equals the full parse', () => {
    for (const [label, text, holds] of CORPUS) {
      const full = collectLinkCodesFromText(text);
      assert.equal(full.length > 0, holds, `${label}: the full parse ${holds ? 'finds' : 'finds no'} occurrence`);
      assert.deepEqual(collectLinkCodesFiltered(text).map(key), full.map(key), label);
      if (full.length > 0) assert.ok(textMayHoldLink(text), `${label}: the test lets a text with an occurrence through`);
    }
  });

  test('the test turns away a text with no link syntax', () => {
    for (const text of ['Nothing here but words.', 'A #tag and a @mention.', 'Use [brackets] and (parens) apart.', "A <a name='x'>tag</a> only.", '']) assert.equal(textMayHoldLink(text), false, text);
  });

  test('a filter made too tight on purpose fails the corpus', () => {
    const tooTight = (text: string): LinkOccurrence[] => (text.includes('](aperas://') ? collectLinkCodesFromText(text) : []);
    const diverging = CORPUS.filter(([, text]) => tooTight(text).map(key).join() !== collectLinkCodesFromText(text).map(key).join());
    assert.ok(diverging.length >= 5, `the corpus catches a filter that only looks for ](aperas:// (${diverging.length} forms)`);
    const noAutolink = (text: string): LinkOccurrence[] => (text.includes('](') ? collectLinkCodesFromText(text) : []);
    assert.ok(CORPUS.some(([, text]) => noAutolink(text).map(key).join() !== collectLinkCodesFromText(text).map(key).join()), 'the corpus catches a filter that leaves out the autolink');
  });
});
