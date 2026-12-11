// The parses of a write (planning/core.md, the write profile, items 2 to 4): the text a write reads once is not parsed again by the conversion of its links or by the check of the write, and what is skipped changes no answer.
//   - `isStoredForm` says a text is in the stored form from the occurrences of its parse; when it says so, `convertLinks` gives the text back as it is and leaves nothing as written; and a text that is not sure to be so is not said to be.
//   - `rememberTreeLinkCodes` tells the occurrences of the nodes of a parse, by their text, and `collectLinkCodesRemembered` gives what a parse of that text standing alone gives (the code, the label and the anchor flag of each).
//   - the check of a write reads the old text of a block only for a block with a finding, and gives the findings it gave.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { collectLinkCodesFromText, collectLinkCodesFiltered, collectLinkCodesRemembered, forgetLinkCodes, parseMarkdownTree, rememberTreeLinkCodes, type ParsedBlockNode } from '@aperas/core/astParser';
import { convertLinks } from '@aperas/core/linkConvert';
import { isStoredForm } from '@aperas/core/storedForm';
import { startWriteWatch } from '@aperas/core/shell/linkIntegrity';
import { runUpdate } from '../../kgUpdate';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';

const ID = 'BlockNode:00E84WR8S0001';
const TEXTS: Array<{ text: string; stored: boolean }> = [
  { text: `A [plain label](aperas://id/${ID}) in a sentence.`, stored: true },
  { text: `[First](aperas://id/${ID}) and [second](aperas://id/BlockNode:00E84WR8V0001), both stored.`, stored: true },
  { text: `Starts with [one](aperas://id/${ID})`, stored: true },
  { text: `[A label with: punctuation, (parens) and digits 123](aperas://id/${ID})`, stored: true },
  { text: 'No link here at all.', stored: false },
  { text: `An autolink <aperas://id/${ID}> is converted to a label.`, stored: false },
  { text: `The id as plain text aperas://id/${ID} is converted.`, stored: false },
  { text: `A stored [link](aperas://id/${ID}) and one in plain text aperas://id/BlockNode:00E84WR8V0001.`, stored: false },
  { text: `[**Bold** label](aperas://id/${ID})`, stored: false },
  { text: `[\`code\` label](aperas://id/${ID})`, stored: false },
  { text: `[ spaced label ](aperas://id/${ID})`, stored: false },
  { text: `[](aperas://id/${ID}) an empty label`, stored: false },
  { text: `[snake_case label](aperas://id/${ID})`, stored: false },
  { text: `[label](aperas://id/${ID}) and a legacy [[Some/Path]] code`, stored: false },
  { text: '[a path link](./other.md) is not stored', stored: false },
  { text: `[a compatible link](./other.md#id/${ID})`, stored: false },
  { text: `Inline \`aperas://id/${ID}\` code and a [real one](aperas://id/${ID}).`, stored: false },
  { text: '[external](https://example.org/x) link', stored: false },
  { text: `[label](aperas://id/${ID} "a title")`, stored: false },
  { text: `Line one [a](aperas://id/${ID})\n  line two [b](aperas://id/BlockNode:00E84WR8V0001)`, stored: true },
];

const refuse = (): never => { throw new Error('resolve is asked for a text in the stored form'); };

describe('isStoredForm', () => {
  for (const { text, stored } of TEXTS) {
    test(`${stored ? 'says' : 'does not say'} stored: ${JSON.stringify(text).slice(0, 70)}`, () => {
      const said = isStoredForm(text, collectLinkCodesFromText(text));
      assert.equal(said, stored);
      if (said) {
        const result = convertLinks(text, { basePath: null, artifactPath: null }, refuse, () => 'title');
        assert.equal(result.text, text, 'converting a text in the stored form gives it back');
        assert.equal(result.unresolved.length, 0);
      }
    });
  }

  test('says nothing for no occurrence, a position outside the text and an occurrence read at the wrong place', () => {
    assert.equal(isStoredForm('text', undefined), false);
    assert.equal(isStoredForm('text', []), false);
    assert.equal(isStoredForm(`[a](aperas://id/${ID})`, [{ code: `aperas://id/${ID}`, position: 5 }]), false);
    assert.equal(isStoredForm(`[a](aperas://id/${ID})`, [{ code: `aperas://id/${ID}`, position: 99 }]), false);
    assert.equal(isStoredForm(`[a](aperas://id/${ID})`, [{ code: `aperas://id/${ID}`, position: -1 }]), false);
    assert.equal(isStoredForm(`[a](aperas://id/${ID})`, [{ code: 'aperas://id/BlockNode:00E84WR8V0001', position: 0 }]), false);
  });
});

const DOCUMENT = [
  '# Heading with a lead-in',
  '',
  `Lead paragraph citing [one](aperas://id/${ID}) and [a path](./x.md#id/${ID}).`,
  '',
  `## Second [not a link here]`,
  '',
  `- **Item**: with a [stored](aperas://id/${ID}) link and an [external](https://example.org/a#frag) one`,
  `  - nested with <aperas://id/${ID}> autolink`,
  '- plain item',
  '',
  `> a quote with [a link](aperas://id/${ID})`,
  '',
  'A paragraph with `inline [code](aperas://id/x)` and an [anchor](#some-anchor).',
  '',
].join('\n');

describe('the occurrences a write tells the check', () => {
  test('the occurrences of every node of a parse equal those of its text parsed on its own', () => {
    forgetLinkCodes();
    const { root } = parseMarkdownTree(DOCUMENT);
    const nodes: ParsedBlockNode[] = [];
    const walk = (node: ParsedBlockNode): void => { nodes.push(node); for (const child of node.children ?? []) walk(child); };
    for (const child of root.children ?? []) walk(child);
    const withText = nodes.filter((n) => n.text);
    assert.ok(withText.length >= 6, `${withText.length} nodes with text`);
    const shape = (xs: Array<{ code: string; text?: string; requiresAnchorMatch?: boolean }>) => xs.map((o) => [o.code, o.text, o.requiresAnchorMatch === true]);
    const own = new Map(withText.map((n) => [n.text!, shape(collectLinkCodesFiltered(n.text!))]));
    rememberTreeLinkCodes(root);
    for (const n of withText) assert.deepEqual(shape(collectLinkCodesRemembered(n.text!)), own.get(n.text!), `the node ${JSON.stringify(n.text)}`);
    forgetLinkCodes();
  });

  test('a text nobody told is parsed, and a text told is not', () => {
    forgetLinkCodes();
    const told = `A text [told](aperas://id/${ID}) to the memo.`;
    const codes = collectLinkCodesFromText(told).map((c) => ({ ...c, code: 'aperas://id/TOLD' }));
    assert.equal(collectLinkCodesRemembered(told)[0]!.code, `aperas://id/${ID}`, 'nothing told: parsed');
    rememberTreeLinkCodes({ children: [{ text: told, linkCodes: codes, children: [] }] } as unknown as ParsedBlockNode);
    assert.equal(collectLinkCodesRemembered(told)[0]!.code, 'aperas://id/TOLD', 'told: not parsed');
    forgetLinkCodes();
  });
});

describe('the check of a write reads the old text of a block with a finding only', () => {
  let fx: FixtureStore;
  before(() => { fx = makeFixtureStore('write_parses'); });
  after(() => fx.cleanup());

  test('a write that breaks nothing parses no old text, a write that breaks something does', () => {
    const c = buildCorpus(fx);
    const read: string[] = [];
    const occurrencesOf = (text: string) => { read.push(text); return collectLinkCodesFiltered(text); };
    const run = (write: () => unknown): ReturnType<ReturnType<typeof startWriteWatch>['finish']> => {
      read.length = 0;
      const watch = startWriteWatch(fx.store, { occurrencesOf });
      const { touched } = fx.store.write.record(write, watch.before);
      return watch.finish(touched);
    };
    const clean = run(() => runUpdate(fx.store, { path: c.itemOne, markdown: 'A clean text with no link at all.', textOnly: true }));
    assert.equal(clean.introduced.length, 0);
    assert.deepEqual(read, ['A clean text with no link at all.'], 'the new text is read, the old one is not');
    const dead = run(() => { (wrap(fx.store, c.itemOne) as unknown as BlockNode).text = 'A dead [reference](aperas://id/BlockNode:00ZZZZZZZZZZZ) now.'; }); // a write the command would refuse, made to the block
    assert.equal(dead.introduced.length, 1, 'the dead reference is found');
    assert.equal(read.length, 2, 'the old text is read for the block that has a finding');
  });
});
