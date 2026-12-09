// The `description` of an artifact and of a folder in `aperas migrate`, and in `check-links` (planning/core.md, Batch 19): a description holds links as the text of a block does, so the step that converts the links of the text converts it
// to the stored form, keeps its prop's id and its `Link` records, and leaves the other props as they were; and `check-links` reports a description that holds an id of no live node or a link in a form other than the id form.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { resolveProjectConfig, graphSettingsOf } from '@aperas/core/graphConfig';
import { closeDb, openDb } from '@aperas/core/shell/db';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { applyPlan, planMigration } from '@aperas/core/shell/migrate/run';
import { makeOldShapeProject, readDocs, writeDocs, type Doc, type OldShapeProject } from '../support/oldShapeProject.ts';

/** A `description` prop and the `Link` record 0.3.x made for it, put on the node `doc`; the doc's other props stay. */
function describe_(doc: Doc, text: string, target: string, tag: string): void {
  doc.props = [...(doc.props ?? []), { '@id': `${doc['@id']}:props:StringProp:00${tag}D000`, '@type': 'StringProp', key: 'description', value: text }];
  doc.links = [...(doc.links ?? []), { '@id': `${doc['@id']}:links:Link:00${tag}K000`, '@type': 'Link', target, props: [{ '@id': `${doc['@id']}:links:Link:00${tag}K000:props:StringProp:00${tag}M000`, '@type': 'StringProp', key: 'position', value: '7' }] }];
}

describe('the description of an artifact and of a folder', () => {
  let p: OldShapeProject;
  beforeEach(() => { p = makeOldShapeProject(); });
  afterEach(() => p.cleanup());
  const file = (kind: string): string => join(p.fx.apeironRoot, `${kind}.jsonld`);
  const doc = (kind: string, id: string): Doc => readDocs(file(kind)).find((d) => d['@id'] === id)!;
  const descriptionOf = (d: Doc): string => (d.props as Array<Record<string, string>>).find((x) => x.key === 'description')!.value;
  const edit = (kind: string, id: string, fn: (d: Doc) => void): void => {
    const docs = readDocs(file(kind));
    fn(docs.find((d) => d['@id'] === id)!);
    writeDocs(file(kind), docs);
  };

  test('migrate converts the description of an artifact and of a folder, keeping the id of its prop and of its Link', () => {
    const old = (tail: string): string => `see [section](./beta.md#id/${p.corpus.betaSec}) ${tail}`;
    edit('ArtifactNode', p.corpus.alphaArt, (d) => describe_(d, old('A'), p.corpus.betaSec, 'AAAAAAA'));
    edit('FolderNode', p.corpus.folder, (d) => describe_(d, old('F'), p.corpus.betaSec, 'FFFFFFF'));
    const otherProps = (doc('ArtifactNode', p.corpus.alphaArt).props as Doc[]).filter((x) => x.key !== 'description');
    const plan = planMigration(resolveProjectConfig());
    try {
      assert.equal(plan.links.descriptionsChanged, 2);
      applyPlan(plan);
    } finally { closeDb(plan.db); }
    const art = doc('ArtifactNode', p.corpus.alphaArt);
    const fol = doc('FolderNode', p.corpus.folder);
    assert.equal(descriptionOf(art), `see [section](aperas://id/${p.corpus.betaSec}) A`);
    assert.equal(descriptionOf(fol), `see [section](aperas://id/${p.corpus.betaSec}) F`);
    assert.equal((art.props as Doc[]).find((x) => x.key === 'description')!['@id'], `${p.corpus.alphaArt}:props:StringProp:00AAAAAAAD000`, 'the prop keeps its id');
    assert.deepEqual((art.props as Doc[]).filter((x) => x.key !== 'description'), otherProps, 'the other props are as they were');
    assert.deepEqual((art.links as Doc[]).map((l) => l['@id']).filter((i: string) => i.endsWith('00AAAAAAAK000')), [`${p.corpus.alphaArt}:links:Link:00AAAAAAAK000`], 'the Link record is kept');
    assert.deepEqual((fol.links as Doc[]).map((l) => l['@id']), [`${p.corpus.folder}:links:Link:00FFFFFFFK000`]);
    const opened = openDb(p.fx.apeironRoot, graphSettingsOf(resolveProjectConfig()), undefined);
    try {
      const report = checkLinkIntegrity(opened.db);
      assert.deepEqual([report.deadIdTargets.length, report.nonIdForms.length], [0, 0]);
    } finally { closeDb(opened.db); }
  });

  test('check-links reports a description with a dead id or a form other than the id form, as it does for a block', () => {
    const plan = planMigration(resolveProjectConfig());
    try { applyPlan(plan); } finally { closeDb(plan.db); }
    edit('ArtifactNode', p.corpus.alphaArt, (d) => describe_(d, `[gone](aperas://id/BlockNode:00ZZZZZZZZ000) and [ok](aperas://id/${p.corpus.betaSec})`, p.corpus.betaSec, 'BBBBBBB'));
    edit('FolderNode', p.corpus.folder, (d) => describe_(d, `[old](../design/x.md#id/${p.corpus.betaSec}) and [beta](./beta.md)`, p.corpus.betaSec, 'CCCCCCC'));
    const opened = openDb(p.fx.apeironRoot, graphSettingsOf(resolveProjectConfig()), undefined);
    try {
      const report = checkLinkIntegrity(opened.db);
      const dead = report.deadIdTargets.filter((d) => d.field === 'description');
      assert.deepEqual(dead.map((d) => [d.blockId, d.targetId, d.kind]), [[p.corpus.alphaArt, 'BlockNode:00ZZZZZZZZ000', 'missing']]);
      const forms = report.nonIdForms.filter((n) => n.field === 'description');
      assert.deepEqual(forms.map((n) => n.blockId), [p.corpus.folder, p.corpus.folder].sort(), 'both references of the folder description are in another form');
      assert.deepEqual(report.deadIdTargets.filter((d) => d.field === undefined), [], 'no block of the corpus holds a dead id');
    } finally { closeDb(opened.db); }
  });
});
