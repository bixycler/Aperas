// The takeover of a placeholder keeps its id (design/core.md, A placeholder document and A heading placeholder from a link path; planning/core.md, Batch 18, piece 12): a link to a target that does not exist yet stores the id of a
// placeholder (a document and the headings of its path, each written with its marks and its depth), and the file that later creates the target gives its headings the ids of the placeholders that its titles match, so that the stored
// `aperas://id/<ID>` still reaches the real heading, no orphan placeholder stays live, and a placeholder that no heading matched is kept. The cases: the title of a heading placeholder (E1: marks and depth taken from the path), a file ingested onto
// a placeholder document (E1b and E3: the document keeps its node, each heading takes its placeholder's id, the referrer's Link follows), the unmatched placeholder, a heading of another depth or place that does not match, `update` by the id of a
// placeholder with its depth, and a second ingest that changes nothing. Scratch store and files only.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { runIngest } from '../../kgIngest';
import { runRemove } from '../../kgRemove';
import { runShow } from '../../kgShow';
import { runUpdate } from '../../kgUpdate';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { writeArtifact } from '../support/commandsCorpus.ts';
import { runResolveText } from '../support/cliText.ts';

describe('the takeover of a placeholder keeps its id', () => {
  let fx: FixtureStore;
  before(() => { fx = makeFixtureStore('tk'); });
  after(() => fx.cleanup());

  const node = (id: string) => wrap(fx.store, id) as unknown as BlockNode & { holder?: boolean };
  const shown = (id: string) => runShow(fx.store, id) as { text?: string; title?: string; links?: Array<{ target: string }> };
  const idsIn = (text: string): string[] => [...text.matchAll(/\]\(aperas:\/\/id\/([A-Za-z]+:[0-9A-Za-z]+)\)/g)].map((m) => m[1]);
  const artifactAt = (path: string): string | undefined => fx.store.maps.liveAtPath(path, { kind: 'ArtifactNode' });
  /** The blocks of a document, depth first, with their titles. */
  const headings = (path: string): Array<{ id: string; title: string; holder: boolean }> => {
    const out: Array<{ id: string; title: string; holder: boolean }> = [];
    const walk = (n: { treeChildren: Array<{ id: string }> }): void => {
      for (const c of n.treeChildren) {
        const b = node(c.id);
        if (b.type === 'heading') out.push({ id: b.id, title: b.title as string, holder: b.holder === true });
        walk(b as unknown as { treeChildren: Array<{ id: string }> });
      }
    };
    walk(wrap(fx.store, artifactAt(path)!) as unknown as { treeChildren: Array<{ id: string }> });
    return out;
  };

  test('E1: a heading placeholder from a link path is written with its marks and a depth taken from the path', () => {
    writeArtifact(fx, 'tk/ref.md', [
      '# Ref',
      '',
      'See [section](aperas://tree/tk/target.md/--target/---section), [deeper](aperas://tree/tk/target.md/--target/---section/----deeper)',
      'and [extra](aperas://tree/tk/target.md/--target/---extra).',
    ].join('\n'));
    const r = runIngest(fx.store, ['tk/ref.md'], true, false);
    assert.deepEqual(r.failed, []);
    const placeholders = headings('tk/target.md');
    assert.deepEqual(placeholders.map((h) => [h.title, h.holder]), [['# target', true], ['## section', true], ['### deeper', true], ['## extra', true]]);
    assert.equal(node(artifactAt('tk/target.md')!).holder, true, 'the document is a placeholder too');
    // the same path again finds the same placeholders, and a heading of the path with a bare name gets the depth that its place gives
    const again = runResolveText(fx.store, { paths: ['tk/target.md/--target/---section'], createHolder: true });
    assert.equal(again.lines[again.lines.length - 1]!.split('  ')[0], `aperas://id/${placeholders[1]!.id}`);
    runResolveText(fx.store, { paths: ['tk/target.md/--target/Bare'], createHolder: true, titles: ['Bare'] });
    assert.deepEqual(headings('tk/target.md').map((h) => h.title), ['# target', '## section', '### deeper', '## extra', '## Bare']);
    // (taken out again: it is no part of the cases below)
    runRemove(fx.store, { path: headings('tk/target.md').find((h) => h.title === '## Bare')!.id });
  });

  let referrerText = '';
  let ids: Record<string, string> = {};

  test('E1b and E3: a file ingested onto the placeholder document keeps the node and gives its headings the ids of the placeholders its titles match', () => {
    ids = Object.fromEntries(headings('tk/target.md').map((h) => [h.title.replace(/^#+\s*/, ''), h.id]));
    const document = artifactAt('tk/target.md')!;
    const ref = artifactAt('tk/ref.md')!;
    referrerText = shown(headings('tk/ref.md')[0]!.id).text ?? '';
    assert.deepEqual(idsIn(referrerText).sort(), [ids.section, ids.deeper, ids.extra].sort());
    writeArtifact(fx, 'tk/target.md', '# Target\n\nIntro.\n\n## Section\n\nSection text.\n\n### Deeper\n\nDeeper text.\n\n## Unrelated\n\nOther text.\n');
    const r = runIngest(fx.store, ['tk/target.md'], true, false);
    assert.deepEqual(r.failed, []);
    assert.equal(artifactAt('tk/target.md'), document, 'the document keeps its node');
    const real = headings('tk/target.md');
    const byTitle = (t: string) => real.find((h) => h.title.replace(/^#+\s*/, '') === t)!;
    assert.equal(byTitle('Target').id, ids.target, 'a heading takes the id of the placeholder its title matches, whatever the case and the marks');
    assert.equal(byTitle('Section').id, ids.section);
    assert.equal(byTitle('Deeper').id, ids.deeper);
    assert.notEqual(byTitle('Unrelated').id, ids.extra, 'a title that no placeholder has gets an id of its own');
    for (const h of ['Target', 'Section', 'Deeper']) assert.equal(byTitle(h).holder, false, `${h} is real now`);
    // the referrer's text and its Link are as they were, and reach the real heading
    assert.equal(shown(headings('tk/ref.md')[0]!.id).text, referrerText);
    const links = shown(headings('tk/ref.md')[0]!.id).links!.map((l) => l.target).sort();
    assert.deepEqual(links, [ids.section, ids.deeper, ids.extra].sort());
    assert.equal(node(ids.section!).text, 'Section text.');
    assert.equal(node(ids.section!).title, '## Section');
    // no placeholder that a heading matched is left live beside it: every holder of the document is one that nothing matched
    assert.deepEqual(real.filter((h) => h.holder).map((h) => h.id), [ids.extra]);
    void ref;
  });

  test('a placeholder that no heading matched is kept, with its id and its flag, and a second ingest changes nothing', () => {
    assert.equal(node(ids.extra!).holder, true);
    assert.equal(node(ids.extra!).tombstonedAt, undefined);
    assert.equal((node(artifactAt('tk/target.md')!).treeChildren ?? []).some((c) => c.id === ids.extra) || headings('tk/target.md').some((h) => h.id === ids.extra), true, 'it is still in the document');
    const before = headings('tk/target.md');
    writeArtifact(fx, 'tk/target.md', '# Target\n\nIntro.\n\n## Section\n\nSection text.\n\n### Deeper\n\nDeeper text.\n\n## Unrelated\n\nOther text, edited.\n');
    const r = runIngest(fx.store, ['tk/target.md'], true, false);
    assert.deepEqual(r.failed, []);
    assert.deepEqual(headings('tk/target.md').map((h) => h.id), before.map((h) => h.id));
    assert.equal(node(ids.extra!).holder, true);
    // a file that later has the heading takes the placeholder over then
    writeArtifact(fx, 'tk/target.md', '# Target\n\nIntro.\n\n## Section\n\nSection text.\n\n### Deeper\n\nDeeper text.\n\n## Extra\n\nNow written.\n\n## Unrelated\n\nOther text, edited.\n');
    runIngest(fx.store, ['tk/target.md'], true, false);
    assert.equal(headings('tk/target.md').find((h) => h.title === '## Extra')!.id, ids.extra);
    assert.notEqual(node(ids.extra!).holder, true);
  });

  test('a heading at another place than the placeholder does not take it', () => {
    writeArtifact(fx, 'tk/ref2.md', '# Ref2\n\nSee [only](aperas://tree/tk/other.md/--other/---only).\n');
    runIngest(fx.store, ['tk/ref2.md'], true, false);
    const only = headings('tk/other.md').find((h) => h.title === '## only')!;
    assert.ok(only?.holder);
    // `Only` is written at the top of the document, not under `Other`: its path is not the placeholder's
    writeArtifact(fx, 'tk/other.md', '# Other\n\nText.\n\n# Only\n\nText.\n');
    runIngest(fx.store, ['tk/other.md'], true, false);
    const real = headings('tk/other.md').find((h) => h.title === '# Only')!;
    assert.notEqual(real.id, only.id);
    assert.equal(node(only.id).holder, true, 'the placeholder is kept');
  });

  test('update by the id of a heading placeholder accepts a heading of its depth, and the id stays', () => {
    writeArtifact(fx, 'tk/ref3.md', '# Ref3\n\nSee [later](aperas://tree/tk/third.md/--third/---later).\n');
    runIngest(fx.store, ['tk/ref3.md'], true, false);
    const later = headings('tk/third.md').find((h) => h.title === '## later')!;
    runUpdate(fx.store, { path: later.id, markdown: '## Later\n\nNow written.\n', textOnly: false });
    assert.equal(node(later.id).title, '## Later');
    assert.equal(node(later.id).holder, undefined);
    assert.equal(node(later.id).text, 'Now written.');
  });
});
