// Corpus check, Batch 20 piece 2: the filter in front of the link parse (`textMayHoldLink`) against the full parse on the real graphs, copied to a scratch mirror (`makeCorpusCopy()`; the real mirror is only read).
// Every block text and every `description` of an artifact or a folder gives the same occurrences (code, position, label, flag) by both, the report of the whole sweep is equal, and a filter made too tight on purpose fails. The form-by-form
// version, which needs no copy, is `parse/linkFilter.test.ts`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { collectLinkCodesFromText, collectLinkCodesFiltered, textMayHoldLink, type LinkOccurrence } from '@aperas/core/astParser';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { allIdsOfKind, pathGraphs } from '@aperas/core/shell/db';
import { wrap } from '@aperas/core/shell/node';
import { getProp, type HasProps } from '@aperas/core/props';
import { makeCorpusCopy, type CorpusCopy } from '../support/corpus.ts';

const key = (o: LinkOccurrence) => JSON.stringify([o.code, o.position, o.text, !!o.requiresAnchorMatch]);

describe('corpus: the filter in front of the link parse, on the real graphs', () => {
  let copy: CorpusCopy;
  before(() => { copy = makeCorpusCopy(); });
  after(() => copy?.cleanup());

  /** Every text a sweep reads: the text of each block and the description of each artifact and folder. */
  function texts(): string[] {
    const out: string[] = [];
    for (const id of allIdsOfKind(copy.store, 'BlockNode', pathGraphs(copy.store))) {
      const text = (wrap(copy.store, id) as unknown as { text?: string }).text;
      if (text) out.push(text);
    }
    for (const kind of ['ArtifactNode', 'FolderNode']) {
      for (const id of allIdsOfKind(copy.store, kind, pathGraphs(copy.store))) {
        const description = getProp(wrap(copy.store, id) as unknown as HasProps, 'description');
        if (description) out.push(description);
      }
    }
    return out;
  }

  test('every text gives the same occurrences by the filtered read and by the full parse', () => {
    let withLinks = 0;
    let passed = 0;
    const all = texts();
    for (const text of all) {
      const full = collectLinkCodesFromText(text);
      const filtered = collectLinkCodesFiltered(text);
      assert.deepEqual(filtered.map(key), full.map(key), `occurrences differ for: ${text.slice(0, 120)}`);
      if (full.length > 0) withLinks++;
      if (textMayHoldLink(text)) passed++;
    }
    assert.ok(all.length > 10000, `the corpus covered the texts of the graphs (${all.length})`);
    assert.ok(withLinks > 1000, `the corpus holds blocks with links (${withLinks})`);
    assert.ok(passed < all.length, `the test turns some texts away (${passed} of ${all.length} let through)`);
  });

  test('the report of the whole sweep is equal with the filter and with the full parse', () => {
    const filtered = checkLinkIntegrity(copy.store);
    const full = checkLinkIntegrity(copy.store, { occurrencesOf: collectLinkCodesFromText });
    assert.deepEqual(filtered, full);
    assert.ok(full.blocksWithLinkText > 1000, `the sweep saw blocks with link text (${full.blocksWithLinkText})`);
  });

  test('a filter made too tight on purpose gives a different report', () => {
    const tooTight = (text: string): LinkOccurrence[] => (text.includes('](aperas://id/') ? collectLinkCodesFromText(text) : []);
    const tight = checkLinkIntegrity(copy.store, { occurrencesOf: tooTight });
    const full = checkLinkIntegrity(copy.store, { occurrencesOf: collectLinkCodesFromText });
    assert.notDeepEqual(tight.blocksWithLinkText, full.blocksWithLinkText, 'the count of blocks with link text differs');
    assert.ok(texts().some((t) => tooTight(t).map(key).join() !== collectLinkCodesFromText(t).map(key).join()), 'some real text tells the tight filter from the full parse');
  });
});
