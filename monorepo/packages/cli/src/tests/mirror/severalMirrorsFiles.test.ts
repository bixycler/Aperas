// The file operations on a project of two content mirrors that both have a files folder (`track`, `ingest`, `project`, `track --reverse`), in process, through the command line's form (no route) and through a route
// (`enterPathGraph`, which is what a route of the HTTP API does): a path is relative to the files folder of the graph it means, an address `aperas://<graph id>/<path>` names the graph, a plain path means the graph the route
// names (the default graph from the command line), and a call with no path sweeps the graph of the route alone, or every graph that has a files folder from the command line.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { graphSettingsOf, resolveProjectConfig } from '@aperas/core/graphConfig';
import { openDb, type Db } from '@aperas/core/shell/db';
import { enterPathGraph } from '@aperas/core/shell/address';
import { wrap, type ArtifactNode, type TreeNode } from '@aperas/core/shell/node';
import { computeFileHash } from '@aperas/core/artifacts';
import { runTrack, runReverseTrack } from '../../kgTrack';
import { runIngest } from '../../kgIngest';
import { runProject } from '../../kgProject';
import { MAIN_ID, NOTES_ID, makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';

describe('the file operations on two content mirrors that both have a files folder', () => {
  let tm: TwoMirrors;
  let db: Db;
  let saved: string | undefined;
  const MAIN_X = '# Intro\n\nHello from aperas.kg.\n';
  const NOTES_X = '# Intro\n\nHello from notes.kg.\n';
  const NOTES_ONLY = '# Only\n\nOnly in notes.kg.\n';
  const STRAY = '# Stray\n\nA file of the default files folder that nothing tracks.\n';
  const hashOf = (id: string): string | undefined => (wrap(db, id) as unknown as ArtifactNode).fileHash;
  const addressOf = (graph: string, path: string): string => `aperas://${graph}/${path}`;

  before(() => {
    tm = makeTwoMirrors();
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    const project = resolveProjectConfig();
    db = openDb(tm.mainApeiron, graphSettingsOf(project), project.configPath).db;
    writeFileSync(join(tm.mainArtifacts, 'design', 'x.md'), MAIN_X);
    writeFileSync(join(tm.notesArtifacts, 'design', 'x.md'), NOTES_X);
    writeFileSync(join(tm.notesArtifacts, 'design', 'notes.kg-only.md'), NOTES_ONLY);
  });
  after(() => {
    if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
    tm.cleanup();
  });

  test('track by a plain path is the default graph\'s, and by an address is the graph the address names, each against the files folder of its own', () => {
    const result = runTrack(db, ['design/x.md', addressOf(NOTES_ID, 'design/x.md')]);
    assert.deepEqual([result.trackedCount, result.skippedCount], [2, 0]);
    assert.equal(hashOf(tm.main.artifact), computeFileHash(MAIN_X));
    assert.equal(hashOf(tm.notes.artifact), computeFileHash(NOTES_X));
    assert.deepEqual(db.maps.duplicates(), []);
  });

  test('ingest by an address reads the file of that graph into that graph alone, and by a plain path the default graph\'s', () => {
    const notesBlocksBefore = (wrap(db, tm.notes.artifact) as unknown as TreeNode).treeChildren.map((c) => c.id);
    const mainRun = runIngest(db, ['design/x.md']);
    assert.deepEqual(mainRun.ingested.map((r) => r.path), ['design/x.md']);
    assert.deepEqual((wrap(db, tm.notes.artifact) as unknown as TreeNode).treeChildren.map((c) => c.id), notesBlocksBefore, 'the other mirror is untouched');
    const notesRun = runIngest(db, [addressOf(NOTES_ID, 'design/x.md'), addressOf(NOTES_ID, 'design/notes.kg-only.md')], true);
    assert.deepEqual(notesRun.ingested.map((r) => r.path).sort(), ['design/notes.kg-only.md', 'design/x.md']);
    for (const id of (wrap(db, tm.notes.artifact) as unknown as TreeNode).treeChildren.map((c) => c.id)) assert.equal(db.engine.graphOf(id), NOTES_ID, `${id} is a node of the notes graph`);
    assert.match(JSON.stringify(db.engine.record(NOTES_ID, tm.notes.paragraph) ?? ''), /notes\.kg/);
  });

  test('project writes each graph\'s file to the files folder of that graph, and the reverse track names a graph\'s changes with its address', () => {
    const main = runProject(db, 'design/x.md', false);
    const notes = runProject(db, addressOf(NOTES_ID, 'design/x.md'), false);
    assert.equal('markdown' in main && main.targetFile, join(tm.mainArtifacts, 'design', 'x.md'));
    assert.equal('markdown' in notes && notes.targetFile, join(tm.notesArtifacts, 'design', 'x.md'));
    assert.deepEqual(runReverseTrack(db).changed.map((e) => e.path).filter((p) => /design\/x\.md$/.test(p)), []);
    const paragraph = wrap(db, (wrap(db, tm.notes.artifact) as unknown as TreeNode).treeChildren[0]!.id) as unknown as TreeNode & { text?: string };
    paragraph.text = 'Edited in the notes graph.';
    const reverse = runReverseTrack(db);
    assert.ok(reverse.changed.some((e) => e.path === addressOf(NOTES_ID, 'design/x.md')), 'a change of the notes graph is reported');
    assert.ok([...reverse.changed, ...reverse.neverProjected].every((e) => !e.path.startsWith('aperas://') || e.path.startsWith(`aperas://${NOTES_ID}/`)), 'a path of another mirror is named by its address');
  });

  test('from the command line a call with no path sweeps every graph that has a files folder; through a route it sweeps the graph the route names alone', () => {
    writeFileSync(join(tm.mainArtifacts, 'design', 'stray.md'), STRAY);
    const leave = enterPathGraph(db, NOTES_ID);
    try {
      const routed = runTrack(db, []);
      assert.equal(db.maps.liveAtPath('design/stray.md'), undefined, 'a file of the default files folder is not tracked by a sweep of the notes graph');
      assert.equal(db.maps.liveAtPath('design/stray.md', { graph: NOTES_ID }), undefined);
      assert.deepEqual(routed.pendingRemovals ?? [], []);
      const ingested = runIngest(db, []);
      assert.deepEqual(ingested.untracked, [], 'the default graph\'s stray file is no part of a notes sweep');
    } finally { leave(); }
    const swept = runIngest(db, [], true);
    assert.deepEqual(swept.untracked, [], 'a sweep that tracks first leaves nothing untracked');
    assert.notEqual(db.maps.liveAtPath('design/stray.md'), undefined, 'the command line\'s sweep tracked the stray file of the default graph');
  });

  test('through a route a plain path is the route\'s graph, the reverse track reports that graph alone, and the default graph\'s route reports the default graph with the threads graph', () => {
    const leave = enterPathGraph(db, NOTES_ID);
    try {
      const track = runTrack(db, ['design/x.md']);
      assert.equal(track.skippedCount, 1, 'design/x.md is the notes graph\'s file, tracked and unchanged');
      const project = runProject(db, 'design/x.md', true);
      assert.equal('markdown' in project && project.targetFile, join(tm.notesArtifacts, 'design', 'x.md'));
      const reverse = runReverseTrack(db);
      for (const e of [...reverse.changed, ...reverse.neverProjected]) assert.ok(e.path.startsWith(`aperas://${NOTES_ID}/`) || e.path.includes('no derivable path'), `${e.path} is a node of the notes graph`);
    } finally { leave(); }
    const leaveMain = enterPathGraph(db, MAIN_ID);
    try {
      const project = runProject(db, 'design/x.md', true);
      assert.equal('markdown' in project && project.targetFile, join(tm.mainArtifacts, 'design', 'x.md'));
      for (const e of runReverseTrack(db).changed) assert.ok(!e.path.startsWith('aperas://'), `${e.path} is not a path of another mirror`);
    } finally { leaveMain(); }
  });
});
