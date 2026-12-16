// Several content mirrors in the shell (planning/core.md, Batch 17 step 3b, coder turn B1a; design/packaging.md, "Several content mirrors and the operations that take a path"), in process: a project of two
// mirrors, the default graph `aperas.kg` and `notes.kg`, written to disk and opened from its config. The graphs of the shell are the mirrors, then the threads graph and the views graph of the project; the second mirror holds no
// Profile file; a path both mirrors hold is two keys of two path maps, not a duplicate; a new node is in the graph it is given (the default graph when none); a flush of one graph writes its files only; an address
// of the other mirror is the refusal "not designed yet"; a sweep that compares the nodes with the files of the artifacts root leaves the other mirror's nodes alone. The real service on such a project is in
// `service/severalMirrors.test.ts`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { graphSettingsOf, resolveProjectConfig } from '@aperas/core/graphConfig';
import { artifactsRootOf, filesGraphs, graphOfId, newDb, openDb, pathGraphs, type Db } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { fileOf, graphsOf } from '@aperas/core/shell/mirrorFiles';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { resolveDeepPathDetail } from '@aperas/core/shell/resolveCreate';
import { graphPathOfAddress, treeAddressOf } from '@aperas/core/shell/address';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { wrap, type TreeNode } from '@aperas/core/shell/node';
import { runTrack } from '../../kgTrack';
import { runIngest } from '../../kgIngest';
import { runProject } from '../../kgProject';
import { runShow } from '../../kgShow';
import { MAIN_ID, NOTES_ID, makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';

describe('a project of two content mirrors, opened from its config', () => {
  let tm: TwoMirrors;
  let db: Db;
  let saved: string | undefined;

  before(() => {
    tm = makeTwoMirrors({ notesFlushMs: 200 });
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    const project = resolveProjectConfig();
    const opened = openDb(tm.mainApeiron, graphSettingsOf(project), project.configPath);
    assert.deepEqual([opened.load.rejected, opened.load.errors, opened.warnings], [[], [], []], 'both mirrors load whole, with no warning');
    db = opened.db;
  });
  after(() => {
    if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
    tm.cleanup();
  });

  test('the graphs are the mirrors in the order of the config, then the threads graph and the views graph; the default graph and each mirror are data', () => {
    const [THREADS, VIEWS] = [db.threadsGraph, db.viewsGraph];
    assert.deepEqual([THREADS, VIEWS], ['threads.scratch.test', 'views.scratch.test']);
    assert.deepEqual(db.graphs, [MAIN_ID, NOTES_ID, THREADS, VIEWS]);
    assert.equal(db.defaultGraph, MAIN_ID);
    assert.deepEqual(db.mirrors.map((m) => [m.graph, m.apeiron, m.artifacts]), [[MAIN_ID, tm.mainApeiron, tm.mainArtifacts], [NOTES_ID, tm.notesApeiron, tm.notesArtifacts]]);
    assert.deepEqual(db.settings.map((s) => [s.graph, s.flushIntervalMs]), [[MAIN_ID, 10_000], [NOTES_ID, 200], [THREADS, 3000], [VIEWS, 3000]]);
    assert.equal(db.configPath, tm.configPath);
    assert.equal(db.engine.graphOf(tm.main.paragraph), MAIN_ID);
    assert.equal(db.engine.graphOf(tm.notes.paragraph), NOTES_ID);
  });

  test('the second mirror has no Profile file in its mapping, and the project graphs lie in .threads/Apeiron and .views beside the config', () => {
    assert.deepEqual(graphsOf(db.mapping), db.graphs);
    assert.equal(fileOf(db.mapping, MAIN_ID, 'Profile'), join(tm.mainApeiron, 'Profile.jsonld'));
    assert.equal(fileOf(db.mapping, NOTES_ID, 'Profile'), undefined);
    assert.equal(fileOf(db.mapping, NOTES_ID, 'BlockNode'), join(tm.notesApeiron, 'BlockNode.jsonld'));
    assert.equal(fileOf(db.mapping, db.threadsGraph, 'BlockNode'), join(tm.root, '.threads', 'Apeiron', 'BlockNode.jsonld'));
    assert.equal(fileOf(db.mapping, db.viewsGraph, 'TreeView'), join(tm.root, '.views', 'TreeView.jsonld'));
  });

  test('a path both mirrors hold raises no duplicate: the root folder and design/x.md are keys of two path maps, and a lookup with no graph answers the default graph', () => {
    assert.deepEqual(db.maps.duplicates(), []);
    assert.equal(db.maps.liveAtPath('.'), tm.main.root);
    assert.equal(db.maps.liveAtPath('design/x.md'), tm.main.artifact);
    assert.equal(db.maps.liveAtPath('design'), tm.main.folder);
    assert.equal(db.maps.liveAtPath('.', { graph: NOTES_ID }), tm.notes.root);
    assert.equal(db.maps.liveAtPath('design/x.md', { graph: NOTES_ID }), tm.notes.artifact);
    assert.equal(db.maps.liveAtPath('design/x.md', { graph: MAIN_ID }), tm.main.artifact);
    assert.equal(db.maps.liveAtPath('design/x.md', { graph: db.threadsGraph }), undefined, 'the threads graph holds none');
    assert.equal(db.maps.size().paths, 7, 'the three nodes of each mirror and the one more of the second are in some map');
    assert.deepEqual(pathGraphs(db), [MAIN_ID, NOTES_ID, db.threadsGraph], 'a path means a node of a mirror that has a files folder, or of the threads graph');
  });

  test('a new artifact is in the default graph unless it is given a graph, whatever its path; a profile is in the default graph', () => {
    const made = db.write.createNode('ArtifactNode:00T5MX0000901', { kind: 'ArtifactNode' });
    assert.equal(made, MAIN_ID);
    assert.equal(db.write.createNode('ArtifactNode:00T5MX0000902', { kind: 'ArtifactNode', graph: db.threadsGraph }), db.threadsGraph);
    assert.equal(db.write.createNode('Profile:00T5MX0000903', { kind: 'Profile' }), MAIN_ID);
    assert.equal(db.write.createNode('FolderNode:00T5MX0000904', { kind: 'FolderNode' }), MAIN_ID);
    for (const id of ['ArtifactNode:00T5MX0000901', 'ArtifactNode:00T5MX0000902', 'Profile:00T5MX0000903', 'FolderNode:00T5MX0000904']) db.write.removeNode(graphOfId(db, id)!, id);
    db.changed.clear();
  });

  test('a flush of the second graph writes its files only', () => {
    const filesOf = (dir: string): Record<string, string> => Object.fromEntries(['ArtifactNode', 'FolderNode', 'BlockNode'].map((k) => [k, readFileSync(join(dir, `${k}.jsonld`), 'utf-8')]));
    const mainBefore = filesOf(tm.mainApeiron);
    const notesBefore = filesOf(tm.notesApeiron);
    db.write.clearField(NOTES_ID, tm.notes.paragraph, 'text');
    db.write.addPair(NOTES_ID, tm.notes.paragraph, 'text', 'Hello again from notes.kg.');
    assert.deepEqual([...db.changed], [NOTES_ID], 'only the graph written is marked');
    dumpMirror(db.engine, tm.root, db.mapping, (m) => m.graph === NOTES_ID);
    assert.deepEqual(filesOf(tm.mainApeiron), mainBefore, 'the default mirror\'s files are byte for byte as they were');
    assert.notEqual(filesOf(tm.notesApeiron).BlockNode, notesBefore.BlockNode);
    assert.match(filesOf(tm.notesApeiron).BlockNode, /Hello again from notes\.kg\./);
    assert.deepEqual(filesOf(tm.notesApeiron).ArtifactNode, notesBefore.ArtifactNode);
    assert.equal(existsSync(join(tm.notesApeiron, 'Profile.jsonld')), false, 'no Profile file is written beside the second mirror');
    db.changed.clear();
  });

  test('the address aperas://<graph id>/<path>: the default graph\'s id and the legacy tree resolve in the default graph; the id of the other mirror resolves in that mirror, and the views graph has no paths', () => {
    for (const ref of [`aperas://${MAIN_ID}/design/x.md`, 'aperas://tree/design/x.md']) {
      assert.equal(resolveDeepPath(db, ref), tm.main.artifact, ref);
      assert.equal(resolveDeepPathDetail(db, ref)?.id, tm.main.artifact, ref);
    }
    assert.equal(resolveDeepPath(db, `aperas://${MAIN_ID}/.`), tm.main.root);
    assert.equal(resolveDeepPath(db, `aperas://id/${tm.notes.heading}`), tm.notes.heading, 'an address by id names a node of any mirror');
    assert.equal(resolveDeepPath(db, tm.notes.heading), tm.notes.heading);
    for (const ref of [`aperas://${NOTES_ID}/design/x.md`]) {
      assert.equal(resolveDeepPath(db, ref), tm.notes.artifact, ref);
      assert.equal(resolveDeepPathDetail(db, ref)?.id, tm.notes.artifact, ref);
    }
    assert.equal(resolveDeepPath(db, `aperas://${NOTES_ID}/.`), tm.notes.root);
    assert.equal(resolveDeepPath(db, `aperas://${NOTES_ID}/design/notes.kg-only.md`), tm.notes.only);
    assert.equal(resolveDeepPath(db, `aperas://${MAIN_ID}/design/notes.kg-only.md`), null, 'the path only the other mirror has is no node of the default graph');
    const before = JSON.stringify([...db.changed]);
    assert.throws(() => resolveDeepPath(db, `aperas://${db.viewsGraph}/x`), /holds the views and has no paths/);
    assert.equal(JSON.stringify([...db.changed]), before);
    assert.equal(graphPathOfAddress(db, 'aperas://unknown.kg/design/x.md'), null, 'a first segment that is no graph of the project is read as it always was');
    assert.equal(graphPathOfAddress(db, 'design/x.md'), null);
    assert.deepEqual(graphPathOfAddress(db, `aperas://${NOTES_ID}/design/x.md`), { graph: NOTES_ID, path: 'design/x.md' });
    assert.equal(treeAddressOf(db, 'design/x.md', tm.main.artifact), `aperas://${MAIN_ID}/design/x.md`);
    assert.equal(treeAddressOf(db, 'design/x.md', tm.notes.artifact), `aperas://${NOTES_ID}/design/x.md`, 'the breadcrumb of a node of the other mirror says where it is');
  });

  test('the artifacts root is the one of the mirror the operation acts on', () => {
    assert.equal(artifactsRootOf(db), tm.mainArtifacts);
    assert.equal(artifactsRootOf(db, db.threadsGraph), join(tm.root, '.threads', 'artifacts'), 'the threads graph has the projection of its own, beside the config');
    assert.throws(() => artifactsRootOf(db, db.viewsGraph), (e: unknown) => e instanceof Error && e.message.includes(JSON.stringify(db.viewsGraph)) && /has no artifacts directory/.test(e.message), 'and the views graph has none');
    assert.equal(artifactsRootOf(db, NOTES_ID), tm.notesArtifacts);
  });

  test('project reads a path of the other mirror by its address and projects the node of that mirror', () => {
    assert.match(runProject(db, `aperas://${NOTES_ID}/design/x.md`, true).markdown ?? '', /notes\.kg/);
    assert.match(runProject(db, `aperas://${MAIN_ID}/design/x.md`, true).markdown ?? '', /Hello from aperas\.kg/, 'the default graph\'s prefix works for project');
    assert.equal(runProject(db, `aperas://${NOTES_ID}/design/x.md`, true).targetFile, join(tm.notesArtifacts, 'design', 'x.md'), 'the file is under the files folder of the mirror');
    assert.equal(runProject(db, 'design/x.md', true).targetFile, join(tm.mainArtifacts, 'design', 'x.md'), 'a plain path is the default graph\'s, as the command line has it');
  });

  test('a node of the other mirror is reached by its id: show answers it', () => {
    const doc = runShow(db, tm.notes.heading) as unknown as Record<string, unknown>;
    assert.equal(doc['@id'], tm.notes.heading);
    assert.equal((wrap(db, tm.notes.paragraph) as unknown as TreeNode).toPath(), 'design/x.md/intro/hello', 'its path is its own parent chain');
  });

  test('track and ingest with no argument, even forced, sweep each mirror against the files folder of its own and tombstone nothing that has a file', () => {
    // Each mirror has its own `design/x.md` on its own disk; a node of one mirror is never compared with the files of the other.
    writeFileSync(join(tm.mainArtifacts, 'design', 'x.md'), '# Intro\n\nHello from aperas.kg.\n');
    writeFileSync(join(tm.notesArtifacts, 'design', 'x.md'), '# Intro\n\nHello from notes.kg.\n');
    writeFileSync(join(tm.notesArtifacts, 'design', 'notes.kg-only.md'), '# Only\n\nOnly in notes.kg.\n');
    const track = runTrack(db, [], true);
    assert.deepEqual([track.removed, track.pendingRemovals ?? []], [0, []], 'nothing was taken for removed');
    runIngest(db, [], true, true);
    for (const id of [tm.notes.root, tm.notes.folder, tm.notes.artifact, tm.notes.only!, tm.notes.heading, tm.notes.paragraph]) {
      assert.equal(graphOfId(db, id), NOTES_ID, id);
      assert.equal((wrap(db, id) as unknown as TreeNode).tombstonedAt, undefined, `${id} is live`);
    }
    assert.equal(db.maps.liveAtPath('design/x.md', { graph: NOTES_ID }), tm.notes.artifact);
    assert.equal(db.maps.liveAtPath('design/x.md'), tm.main.artifact, 'and the default mirror\'s artifact is still the one a path means');
    assert.deepEqual(db.maps.duplicates(), []);
  });

  test('a sweep with no argument skips a mirror that has no files folder, and an explicit path of it is the refusal that names the graph', () => {
    const bare = newDb([{ graph: MAIN_ID, directory: 'Apeiron', artifacts: tm.mainArtifacts }, { graph: NOTES_ID, directory: 'Notes/Apeiron', artifacts: null }]);
    assert.deepEqual(filesGraphs(bare), [MAIN_ID], 'only the mirror with a files folder is swept');
    assert.deepEqual(pathGraphs(bare), [MAIN_ID, bare.threadsGraph]);
    assert.deepEqual(runTrack(bare, []).pendingRemovals ?? [], []);
    const noFolder = (e: unknown): boolean => e instanceof Error && e.message.includes(JSON.stringify(NOTES_ID)) && /has no artifacts directory \("artifacts": ""\)/.test(e.message);
    assert.throws(() => runTrack(bare, [`aperas://${NOTES_ID}/design/x.md`]), noFolder);
    assert.throws(() => runIngest(bare, [`aperas://${NOTES_ID}/design/x.md`]), noFolder);
    assert.throws(() => runProject(bare, `aperas://${NOTES_ID}/design/x.md`, true), noFolder);
    const id = 'ArtifactNode:00T5MX0000911';
    bare.write.createNode(id, { kind: 'ArtifactNode', graph: NOTES_ID });
    assert.throws(() => runProject(bare, id, true), (e: unknown) => e instanceof Error && e.message.includes(JSON.stringify(NOTES_ID)) && /has no files folder/.test(e.message) && /Nothing was changed/.test(e.message));
  });

  test('check-links sweeps every graph that has paths: the default graph, the other mirror and the threads graph', () => {
    const report = checkLinkIntegrity(db);
    assert.deepEqual(report.discrepancies, []);
  });
});

describe('a default mirror with no projection', () => {
  test('is served: the operations that need the artifacts root (track, ingest and project by path) refuse, naming the graph and `artifacts: ""`; the others do not need it', () => {
    const db = newDb([{ graph: MAIN_ID, directory: 'Apeiron', artifacts: null }]);
    for (const run of [() => runTrack(db, []), () => runTrack(db, ['design/x.md']), () => runIngest(db, []), () => artifactsRootOf(db)]) {
      assert.throws(run, (e: unknown) => e instanceof Error && e.message.includes(JSON.stringify(MAIN_ID)) && /has no artifacts directory \("artifacts": ""\)/.test(e.message));
    }
    assert.equal(db.maps.liveAtPath('.'), undefined);
  });
});
