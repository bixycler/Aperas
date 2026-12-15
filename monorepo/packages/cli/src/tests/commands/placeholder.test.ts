// A reference to a target that does not exist yet is stored at once as the id of a placeholder (a node with the `holder` flag), in `insert`, `update` and ingest alike
// (planning/core.md, Batch 18, piece 5; design/linking.md, A target that does not exist yet). A compatible form stays as written, and an id of no node is still refused.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runUpdate } from '../../kgUpdate';
import { runIngest } from '../../kgIngest';
import { runShow } from '../../kgShow';
import { wrap } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, writeArtifact, idOf } from '../support/commandsCorpus.ts';
import { runInsertText } from '../support/cliText.ts';

describe('a placeholder for a target that does not exist yet', () => {
  let fx: FixtureStore;
  before(() => {
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    writeArtifact(fx, 'cmd_demo/holders.md', '# Holders\n\nIntro.\n\n## Host\n\nHost text.\n');
    runIngest(fx.store, ['cmd_demo/holders.md'], true, false);
  });
  after(() => fx.cleanup());

  const shown = (id: string) => runShow(fx.store, id) as { text?: string };
  const created = (lines: string[]): string => lines[0].split('  ')[0].replace('aperas://id/', '');
  const host = () => idOf(fx, 'cmd_demo/holders.md/Holders/Host');
  const isHolder = (id: string): boolean => (wrap(fx.store, id) as unknown as { holder?: boolean }).holder === true;
  const idsIn = (text: string): string[] => [...text.matchAll(/\]\(aperas:\/\/id\/([A-Za-z]+:[0-9A-Za-z]+)\)/g)].map((m) => m[1]);

  test('insert: a path to a target that never exists is stored as the id of a placeholder, and the same path again finds it', () => {
    const markdown = 'See [later](aperas://tree/cmd_demo/holders.md/--holders/---never-written).\n';
    const first = shown(created(runInsertText(fx.store, { path: host(), markdown }).lines)).text!;
    const [placeholder] = idsIn(first);
    assert.ok(placeholder, first);
    assert.equal(first, `See [later](aperas://id/${placeholder}).`);
    assert.ok(isHolder(placeholder), 'the target is a placeholder');
    const second = shown(created(runInsertText(fx.store, { path: host(), markdown }).lines)).text!;
    assert.equal(second, first, 'the same path is the same placeholder');
  });

  test('insert: a legacy `[[code]]` to a target that never exists is stored as the id of a placeholder', () => {
    const text = shown(created(runInsertText(fx.store, { path: host(), markdown: 'See [x]([[NeverAnywhere]]).\n' }).lines)).text!;
    const [placeholder] = idsIn(text);
    assert.ok(placeholder, text);
    assert.ok(isHolder(placeholder));
  });

  test('insert: a target that the same draft creates is stored as the id of that block, with no placeholder and no collision', () => {
    const markdown = 'See [below](aperas://tree/cmd_demo/holders.md/--holders/---host/----made-here).\n\n### Made here\n\nBody.\n';
    const ids = runInsertText(fx.store, { path: host(), markdown }).lines.map((l) => l.split('  ')[0].replace('aperas://id/', ''));
    const link = ids.map((id) => shown(id).text ?? '').find((t) => t.startsWith('See '))!;
    const [target] = idsIn(link);
    assert.ok(target, link);
    assert.ok(ids.includes(target), `the link names a block the draft made: ${link} / ${ids.join(',')}`);
    assert.equal(isHolder(target), false);
  });

  test('update, --text-only: a target that never exists is stored as the id of a placeholder', () => {
    const id = created(runInsertText(fx.store, { path: host(), markdown: 'Old.\n' }).lines);
    runUpdate(fx.store, { path: id, markdown: 'New [x](aperas://tree/cmd_demo/holders.md/--holders/---gone-for-good).\n', textOnly: true });
    const [placeholder] = idsIn(shown(id).text!);
    assert.ok(placeholder);
    assert.ok(isHolder(placeholder));
  });

  test('update, the reconcile: a target that never exists is stored as the id of a placeholder', () => {
    const id = created(runInsertText(fx.store, { path: host(), markdown: 'Old.\n' }).lines);
    runUpdate(fx.store, { path: id, markdown: 'New [x]([[AlsoNever]]).\n', textOnly: false });
    const [placeholder] = idsIn(shown(id).text!);
    assert.ok(placeholder);
    assert.ok(isHolder(placeholder));
  });

  test('ingest: a target that never exists is stored as the id of a placeholder that nothing replaces, and a second ingest changes no block', () => {
    const markdown = '# Ingested\n\nSee [nowhere](aperas://tree/cmd_demo/ingested.md/--ingested/---nowhere-ever) and [x]([[ElsewhereNever]]).\n';
    writeArtifact(fx, 'cmd_demo/ingested.md', markdown);
    runIngest(fx.store, ['cmd_demo/ingested.md'], true, false);
    const paragraph = (wrap(fx.store, idOf(fx, 'cmd_demo/ingested.md')) as unknown as { treeChildren: Array<{ id: string }> }).treeChildren[0];
    const text = shown(paragraph.id).text ?? '';
    const found = idsIn(text);
    assert.equal(found.length, 2, text);
    assert.ok(found.every(isHolder), 'both targets are placeholders');
    writeArtifact(fx, 'cmd_demo/ingested.md', markdown + '\nMore.\n');
    runIngest(fx.store, ['cmd_demo/ingested.md'], true, false);
    assert.equal(shown(paragraph.id).text, text, 'the stored reference is the same');
  });

  test('a compatible form with no target stays as written, and no placeholder is made for it', () => {
    const markdown = 'See [x](./nowhere-at-all.md) and [y](#no-such-heading).\n';
    const text = shown(created(runInsertText(fx.store, { path: host(), markdown }).lines)).text!;
    assert.equal(text, 'See [x](./nowhere-at-all.md) and [y](#no-such-heading).');
  });

  test('an id of a node that does not exist is still refused', () => {
    assert.throws(() => runInsertText(fx.store, { path: host(), markdown: 'See [x](aperas://id/BlockNode:NOSUCHBLOCK).\n' }), /names no node/);
  });
});
