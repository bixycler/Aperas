// The parser hands every `aperas://<graph id>/…` destination on to the resolver, whatever the graph id, and keeps a plain `#section` an anchor to match
// (Batch 18, piece 1). Pure: no store, no files.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { collectLinkCodesFromText } from '@aperas/core/astParser';

const codesOf = (text: string) => collectLinkCodesFromText(text);

describe('link destinations the parser hands on', () => {
  test('each graph id of an address is extracted with the code as written', () => {
    for (const code of [
      'aperas://tree/design/core.md/--x--',
      'aperas://id/BlockNode:00E59VCT4R004',
      'aperas://aperas.kg/design/core.md/--x--',
      'aperas://threads.p1/coder.md/--x--',
      'aperas://aperas.kg/.threads/coder.md/--x--',
    ]) {
      const found = codesOf(`See [the target](${code}) here.`);
      assert.equal(found.length, 1, code);
      assert.equal(found[0].code, code);
      assert.equal(found[0].text, 'the target');
      assert.ok(!found[0].requiresAnchorMatch, code);
    }
  });

  test('a plain #section stays an anchor collected for matching only', () => {
    const found = codesOf('See [here](#a-section) and [there](../design/x.md#a-section).');
    assert.deepEqual(found.map((f) => [f.code, !!f.requiresAnchorMatch]), [['#a-section', true], ['../design/x.md#a-section', true]]);
  });

  test('an external URL and a bare scheme are not collected', () => {
    assert.deepEqual(codesOf('[a](https://example.com/p#s) [b](aperas://)'), []);
  });
});
