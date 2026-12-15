// `insert` and `update` store the references of the piped text in the canonical form `[title](aperas://id/<ID>)` (planning/core.md, Batch 18, piece 4): each input form of `insert`, and each branch of `update`
// (`--text-only`, the reconcile, the heading retitle, the single-item adopt, the overflow, the front matter of an artifact and of a folder), read back with `show`. A refused write leaves the tree as it was.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runUpdate } from '../../kgUpdate';
import { runIngest } from '../../kgIngest';
import { runShow } from '../../kgShow';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, writeArtifact, idOf, type Corpus } from '../support/commandsCorpus.ts';
import { runInsertText, runTreeText } from '../support/cliText.ts';

describe('insert and update: the piped text is stored in the canonical form', () => {
  let fx: FixtureStore;
  let c: Corpus;
  let bare = '';
  let canon = '';
  let piped = '';
  before(() => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    writeArtifact(fx, 'cmd_demo/piped.md', '# Piped\n\nPiped intro.\n\n## Target\n\nTarget text.\n\n- **Item**: item text.\n- Plain item.\n\n## Other\n\nOther text.\n');
    runIngest(fx.store, ['cmd_demo/piped.md'], true, false);
    bare = c.betaSec.split(':')[1];
    piped = idOf(fx, 'cmd_demo/piped.md');
    canon = `[Beta Section](aperas://id/${c.betaSec})`;
  });
  after(() => fx.cleanup());

  const shown = (id: string) => runShow(fx.store, id) as { title?: string; text?: string; children?: string[]; props?: Array<{ key: string; value: string }> };
  const created = (lines: string[]): string => lines[0].split('  ')[0].replace('aperas://id/', '');
  const snapshot = (): string[] => runTreeText(fx.store, { pathArg: '.', noHolders: false, showTombstoned: false }) as string[];
  const heading = () => idOf(fx, 'cmd_demo/piped.md/Piped/Target');

  describe('insert', () => {
    const forms: Array<[string, string]> = [
      ['a link by id', `[Beta Section](aperas://id/BETASEC)`],
      ['a link by a fragment `#id/`', `[Beta Section](./beta.md#id/BETASEC)`],
      ['a link by a path', `[Beta Section](aperas://tree/cmd_demo/beta.md/--beta/---beta-section)`],
      ['a legacy `[[code]]`', `[Beta Section]([[BARE]])`],
      ['an autolink', `<aperas://id/BETASEC>`],
      ['the id as plain text', `aperas://id/BETASEC`],
      ['an empty label', `[](aperas://id/BETASEC)`],
    ];
    for (const [name, form] of forms) {
      test(`${name} is stored as the id`, () => {
        const markdown = `See ${form.replace('BETASEC', c.betaSec).replace('BARE', bare)} here.\n`;
        const id = created(runInsertText(fx.store, { path: heading(), markdown }).lines);
        const text = shown(id).text!;
        assert.equal(text, `See ${canon} here.`, text);
      });
    }

    test('a list item with a lead-in: the text and the title are converted, the title is re-derived', () => {
      const markdown = `- **See [the section]([[${bare}]])**: body text.\n`;
      const id = created(runInsertText(fx.store, { path: heading(), markdown }).lines);
      const node = shown(id);
      assert.equal(node.text, `**See [the section](aperas://id/${c.betaSec})**: body text.`, node.text);
      assert.equal(node.title, `**See [the section](aperas://id/${c.betaSec})**`, node.title);
    });

    test('a nested block of a piped tree is converted too', () => {
      const markdown = `### Deep\n\n#### Deeper\n\nDeeper text with [x]([[${bare}]]).\n`;
      const id = created(runInsertText(fx.store, { path: heading(), markdown }).lines);
      const child = shown(id).children![0];
      assert.equal(shown(child).text, `Deeper text with [x](aperas://id/${c.betaSec}).`);
    });

    test('a link whose target is not there is stored as the id of a placeholder', () => {
      const id = created(runInsertText(fx.store, { path: heading(), markdown: 'See [x]([[NotYetWrittenAnywhere]]).\n' }).lines);
      assert.match(shown(id).text!, /^See \[x\]\(aperas:\/\/id\/BlockNode:[0-9A-Za-z]+\)\.$/);
    });

    test('a refused insert leaves the tree as it was', () => {
      const was = snapshot();
      assert.throws(() => runInsertText(fx.store, { path: heading(), markdown: `Text [bad](./beta.md#id/BlockNode:NOSUCHBLOCK).\n`, after: c.beta }));
      assert.deepEqual(snapshot(), was);
    });
  });

  describe('update', () => {
    const fresh = (markdown: string): string => created(runInsertText(fx.store, { path: heading(), markdown }).lines);

    test('--text-only, a single paragraph', () => {
      const id = fresh('Old text.\n');
      runUpdate(fx.store, { path: id, markdown: `New with [x]([[${bare}]]).\n`, textOnly: true });
      assert.equal(shown(id).text, `New with [x](aperas://id/${c.betaSec}).`);
    });

    test('--text-only, with an overflow child', () => {
      const id = fresh('Old text.\n');
      runUpdate(fx.store, { path: id, markdown: `Head with <aperas://id/${c.betaSec}>.\n\n- Child [y]([[${bare}]]).\n`, textOnly: true });
      const node = shown(id);
      assert.equal(node.text, `Head with [Beta Section](aperas://id/${c.betaSec}).`);
      assert.equal(shown(node.children![0]).text, `Child [y](aperas://id/${c.betaSec}).`);
    });

    test('the reconcile (no --text-only), a single item', () => {
      const id = fresh('Old text.\n');
      runUpdate(fx.store, { path: id, markdown: `New [x](./beta.md#id/${c.betaSec}).\n`, textOnly: false });
      assert.equal(shown(id).text, `New [x](aperas://id/${c.betaSec}).`);
    });

    test('the single-item adopt of a list item: the title is re-derived from the converted text', () => {
      const id = fresh('- **Lead**: old.\n');
      runUpdate(fx.store, { path: id, markdown: `- **See [s]([[${bare}]])**: new.\n`, textOnly: false });
      const node = shown(id);
      assert.equal(node.text, `**See [s](aperas://id/${c.betaSec})**: new.`, node.text);
      assert.equal(node.title, `**See [s](aperas://id/${c.betaSec})**`, node.title);
    });

    test('the heading retitle, with a body and an overflow', () => {
      const id = created(runInsertText(fx.store, { path: heading(), markdown: '### Sub\n\nSub text.\n' }).lines);
      runUpdate(fx.store, { path: id, markdown: `### Sub\n\nSub with [x]([[${bare}]]).\n\n#### Deeper\n\nDeeper [z]([[${bare}]]).\n`, textOnly: false });
      const node = shown(id);
      assert.equal(node.text, `Sub with [x](aperas://id/${c.betaSec}).`, node.text);
      assert.equal(shown(node.children![0]).text, `Deeper [z](aperas://id/${c.betaSec}).`);
    });

    test('several items on a block with children (the overflow)', () => {
      const id = fresh('- one\n- two\n');
      runUpdate(fx.store, { path: heading(), markdown: `Intro [x]([[${bare}]]).\n\n- **Item**: item text.\n- Last [y]([[${bare}]]).\n`, textOnly: true });
      assert.ok(id.length > 0);
      assert.equal(shown(heading()).text, `Intro [x](aperas://id/${c.betaSec}).`);
    });

    test('the description of an artifact', () => {
      runUpdate(fx.store, { path: piped, markdown: `---\ndescription: Read [s]([[${bare}]]).\n---\n\nPiped intro [x]([[${bare}]]).\n`, textOnly: true });
      const node = shown(piped);
      assert.equal(node.props?.find((p) => p.key === 'description')?.value, `Read [s](aperas://id/${c.betaSec}).`);
      assert.equal(node.text, `Piped intro [x](aperas://id/${c.betaSec}).`);
    });

    test('the description of a folder', () => {
      runUpdate(fx.store, { path: c.folder, markdown: `---\ndescription: Folder [s]([[${bare}]]).\n---\n`, textOnly: false });
      assert.equal(shown(c.folder).props?.find((p) => p.key === 'description')?.value, `Folder [s](aperas://id/${c.betaSec}).`);
    });

    test('a refused update leaves the tree as it was', () => {
      const id = fresh('Keep me.\n');
      const was = snapshot();
      assert.throws(() => runUpdate(fx.store, { path: id, markdown: `Text [bad](./beta.md#id/BlockNode:NOSUCHBLOCK).\n`, textOnly: true }));
      assert.deepEqual(snapshot(), was);
      assert.equal(shown(id).text, 'Keep me.');
    });
  });
});
