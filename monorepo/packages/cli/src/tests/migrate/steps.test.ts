// `aperas migrate` on a project in stored shape 0 (planning/core.md, piece 9 of Batch 18): what the steps do to the texts, the Link records, the roots, the stored path, the tombstone and the parentless artifact; what a dry run leaves; what the apply writes, reads back and stamps;
// and that a failed read-back puts every file back. The project is the commands corpus changed in its files (`support/oldShapeProject.ts`); every case has one of its own.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveProjectConfig } from '@aperas/core/graphConfig';
import { closeDb, openDb } from '@aperas/core/shell/db';
import { graphSettingsOf } from '@aperas/core/graphConfig';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { applyPlan, backUp, planMigration, mirrorShapes } from '@aperas/core/shell/migrate/run';
import { STORED_SHAPE, readStoredShape } from '@aperas/core/storedShape';
import { manifestOf, changedPaths } from '../support/oldFormProject.ts';
import { makeOldShapeProject, readDocs, writeDocs, type OldShapeProject } from '../support/oldShapeProject.ts';

describe('aperas migrate: the steps and the write', () => {
  let p: OldShapeProject;
  beforeEach(() => { p = makeOldShapeProject(); });
  afterEach(() => p.cleanup());
  const block = (id: string): Record<string, any> => readDocs(join(p.fx.apeironRoot, 'BlockNode.jsonld')).find((d) => d['@id'] === id)!;

  test('the mirror reads as shape 0 before, and the plan finds what the files hold', () => {
    assert.deepEqual(mirrorShapes(resolveProjectConfig()).map((m) => m.shape), [0, 0, STORED_SHAPE], 'the main and the threads graphs hold documents and no stamp; the views graph holds none and reads as the current shape');
    const plan = planMigration(resolveProjectConfig());
    try {
      assert.equal(plan.storedPaths.size, p.storedPaths.size, 'every stored path is taken out and counted');
      assert.equal(plan.links.textsChanged >= 1, true, 'the Alpha text is converted');
      assert.deepEqual(plan.links.lost, [], 'no Link record is lost');
      assert.deepEqual(plan.parentless.map((x) => x.id), [p.parentless], 'the live artifact with no parent is reported');
      assert.equal(plan.parentless[0]!.storedPath, 'cmd_demo/gamma.md');
      assert.deepEqual(plan.formerParents.set, [p.tombstoned], 'the tombstoned artifact gets the folder it stood in');
      assert.deepEqual(plan.links.crossGraph.map((c) => [c.owner, c.target]), [[p.thread.block, p.corpus.alpha]], 'the thread block links into the main graph, and the link is kept as an id');
      assert.deepEqual(plan.pathDifferences, [], 'the derived path is the stored one everywhere');
    } finally { closeDb(plan.db); }
  });

  test('a dry run changes nothing: the plan holds the new texts and no file is written', () => {
    const before = manifestOf(p.fx.root);
    const plan = planMigration(resolveProjectConfig());
    closeDb(plan.db);
    assert.ok(plan.changes.length > 0);
    assert.deepEqual(changedPaths(before, manifestOf(p.fx.root)), []);
  });

  test('apply: the text is in the stored form, every Link keeps its id and gets its offset from the text, no path is stored, the tombstone has its formerParent, and every graph is stamped', () => {
    const plan = planMigration(resolveProjectConfig());
    try { applyPlan(plan); } finally { closeDb(plan.db); }
    const alpha = block(p.corpus.alpha);
    assert.match(String(alpha.text), new RegExp(`^To \\[beta\\]\\(aperas://id/${p.corpus.betaArt}\\) and \\[section\\]\\(aperas://id/${p.corpus.betaSec}\\)\\.$`));
    assert.deepEqual((alpha.links as Array<Record<string, any>>).map((l) => l['@id']).sort(), [...p.rewritten.linkIds].sort(), 'the Link ids are those of before');
    for (const link of alpha.links) {
      const positions = (link.props as Array<Record<string, string>>).filter((x) => x.key === 'position').map((x) => Number(x.value));
      assert.ok(positions.every((at) => String(alpha.text)[at] === '['), `every offset of ${link['@id']} points at a [`);
    }
    for (const dir of [p.fx.apeironRoot, p.fx.threadsApeiron, p.fx.viewsRoot]) assert.equal(readStoredShape(dir), STORED_SHAPE, `${dir} is stamped`);
    for (const file of [join(p.fx.apeironRoot, 'ArtifactNode.jsonld'), join(p.fx.apeironRoot, 'FolderNode.jsonld'), join(p.fx.threadsApeiron, 'ArtifactNode.jsonld')]) assert.ok(readDocs(file).every((d) => !('path' in d)), `${file} stores no path`);
    const dup = readDocs(join(p.fx.apeironRoot, 'ArtifactNode.jsonld')).find((d) => d['@id'] === p.tombstoned)!;
    assert.equal(dup.formerParent, p.corpus.folder);
    // the strict load reads it and the links check clean
    const opened = openDb(p.fx.apeironRoot, graphSettingsOf(resolveProjectConfig()), undefined);
    try {
      assert.deepEqual([opened.load.errors, opened.load.rejected], [[], []]);
      const report = checkLinkIntegrity(opened.db);
      assert.deepEqual([report.discrepancies.length, report.deadIdTargets.length, report.nonIdForms.length], [0, 0, 0]);
      assert.equal(readdirSync(p.fx.apeironRoot).some((n) => n.includes('.migrate-')), false, 'no temporary file is left');
    } finally { closeDb(opened.db); }
    // a second plan has the shapes at the current one
    assert.deepEqual(mirrorShapes(resolveProjectConfig()).map((m) => m.shape).filter((s) => s !== STORED_SHAPE), []);
  });

  test('a read-back that fails puts every file back as it was and the stamp is not written', () => {
    const before = manifestOf(p.fx.root);
    const plan = planMigration(resolveProjectConfig());
    try {
      assert.throws(() => applyPlan({ ...plan, documents: plan.documents + 1 }), /the written files hold \d+ documents and the plan \d+; every file is put back as it was/);
    } finally { closeDb(plan.db); }
    assert.deepEqual(changedPaths(before, manifestOf(p.fx.root)), [], 'every file is as it was, and no stamp or temporary file is left');
  });

  test('a backup copies the files that change and each graph file, and refuses a directory inside a mirror or one that is not empty', () => {
    const plan = planMigration(resolveProjectConfig());
    try {
      assert.throws(() => backUp(plan, join(p.fx.apeironRoot, 'bk')), /inside the mirror/);
      const dir = join(p.fx.root, '..', `bk-${process.pid}-${Date.now()}`);
      const copied = backUp(plan, dir);
      assert.ok(copied.length >= 2);
      assert.throws(() => backUp(plan, dir), /not empty/);
      assert.equal(readFileSync(copied.find((f) => f.endsWith('ArtifactNode.jsonld') && f.includes(plan.project.defaultGraph))!, 'utf-8'), readFileSync(join(p.fx.apeironRoot, 'ArtifactNode.jsonld'), 'utf-8'), 'the copy is the old file');
      assert.equal(existsSync(join(dir, plan.project.defaultGraph)), true);
    } finally { closeDb(plan.db); }
  });

  test('a mirror whose load rejects a document is refused and nothing is written', () => {
    const docs = readDocs(join(p.fx.apeironRoot, 'BlockNode.jsonld'));
    docs.push({ ...docs[0] });
    writeDocs(join(p.fx.apeironRoot, 'BlockNode.jsonld'), docs);
    const before = manifestOf(p.fx.root);
    assert.throws(() => planMigration(resolveProjectConfig()), /the mirror was not read in full/);
    assert.deepEqual(changedPaths(before, manifestOf(p.fx.root)), []);
  });
});
