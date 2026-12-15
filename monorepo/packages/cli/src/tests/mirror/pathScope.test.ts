// The scope of a path to a graph (design/packaging.md, "Graph id and paths"): the resolver reads a plain path in the default graph, and in the content mirror that `withPathGraph` scoped it to, which is how a route of the
// HTTP API names a graph. The same path is a node of each mirror (the paths of a graph are a namespace of their own); the address of the scoped graph is read and the address of a third graph is still refused; the alias `.threads`
// and the address of the default graph keep their meaning; the scope is put back as it was whether the run returns or throws; a graph that is no content mirror is refused. Straight on a handle, no service.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { graphSettingsOf, resolveProjectConfig } from '@aperas/core/graphConfig';
import { newDb, openDb, type Db } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { resolveDeepPathDetail } from '@aperas/core/shell/resolveCreate';
import { enterPathGraph, pathScopeGraph, withPathGraph } from '@aperas/core/shell/address';
import { MAIN_ID, NOTES_ID, buildTree, type MirrorTree } from '../support/severalMirrors.ts';

const THIRD_ID = 'third.kg';
const DIRS: Array<[string, string]> = [[MAIN_ID, 'Apeiron'], [NOTES_ID, 'Notes/Apeiron'], [THIRD_ID, 'Third/Apeiron']];

describe('a path scoped to a graph', () => {
  let root: string;
  let db: Db;
  let saved: string | undefined;
  let main: MirrorTree;
  let notes: MirrorTree;
  let third: MirrorTree;

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'aperas-scope-'));
    const built = newDb(DIRS.map(([graph, directory]) => ({ graph, directory })));
    main = buildTree(built, MAIN_ID, 100);
    notes = buildTree(built, NOTES_ID, 200, true);
    third = buildTree(built, THIRD_ID, 300);
    for (const [, directory] of DIRS) mkdirSync(join(root, directory), { recursive: true });
    dumpMirror(built.engine, root, built.mapping);
    for (const [graph, directory] of DIRS) writeFileSync(join(root, directory, 'aperas.graph.json'), JSON.stringify({ graphId: graph, storedShape: STORED_SHAPE }));
    writeFileSync(join(root, 'aperas.config.json'), JSON.stringify({ projectId: 'scope.test', default: MAIN_ID, graphs: DIRS.map(([, directory]) => ({ apeiron: directory, artifacts: directory.replace('Apeiron', 'artifacts') })) }));
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = root;
    const project = resolveProjectConfig();
    const opened = openDb(join(root, 'Apeiron'), graphSettingsOf(project), project.configPath);
    assert.deepEqual([opened.load.rejected, opened.load.errors], [[], []]);
    db = opened.db;
  });
  after(() => {
    if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
    rmSync(root, { recursive: true, force: true });
  });
  test('with no scope a path is the default graph\'s, and with the scope it is the scoped graph\'s: the same path is a node in each', () => {
    assert.equal(resolveDeepPath(db, 'design/x.md'), main.artifact);
    assert.equal(resolveDeepPath(db, 'design/notes.kg-only.md'), null);
    withPathGraph(db, NOTES_ID, () => {
      assert.equal(pathScopeGraph(db), NOTES_ID);
      assert.equal(resolveDeepPath(db, 'design/x.md'), notes.artifact);
      assert.equal(resolveDeepPath(db, 'design/x.md/Intro'), notes.heading);
      assert.equal(resolveDeepPath(db, 'design/notes.kg-only.md'), notes.only);
      assert.equal(resolveDeepPath(db, '.'), notes.root);
      assert.equal(resolveDeepPath(db, 'x.md', { base: 'design' }), notes.artifact, 'a path relative to a base');
    });
    assert.equal(pathScopeGraph(db), MAIN_ID);
    assert.equal(resolveDeepPath(db, 'design/x.md'), main.artifact);
    assert.equal(resolveDeepPath(db, 'design/notes.kg-only.md'), null);
  });

  test('the address of the scoped graph is read, the address of the default graph keeps its meaning, the address of a third graph is still refused, and an id works as it always did', () => {
    assert.throws(() => resolveDeepPath(db, `aperas://${NOTES_ID}/design/x.md`), /not designed yet/, 'no scope: refused, as the command line has it');
    withPathGraph(db, NOTES_ID, () => {
      assert.equal(resolveDeepPath(db, `aperas://${NOTES_ID}/design/x.md`), notes.artifact);
      assert.equal(resolveDeepPath(db, `aperas://${MAIN_ID}/design/x.md`), main.artifact);
      assert.throws(() => resolveDeepPath(db, `aperas://${THIRD_ID}/design/x.md`), (e: Error) => /not designed yet/.test(e.message) && e.message.includes(JSON.stringify(THIRD_ID)));
      assert.equal(resolveDeepPath(db, third.artifact), third.artifact);
    });
  });

  test('the alias .threads keeps meaning the threads graph under a scope', () => {
    withPathGraph(db, NOTES_ID, () => { assert.equal(resolveDeepPath(db, '.threads/coder.md'), null, 'the threads graph has no such document, and the notes graph is not asked'); });
    assert.equal(db.scope.pathGraph, undefined);
  });

  test('the resolver that makes holders resolves in the scoped graph too', () => {
    const found = withPathGraph(db, NOTES_ID, () => resolveDeepPathDetail(db, 'design/x.md/Intro', { createHolder: false }));
    assert.equal(found?.id, notes.heading);
    const none = withPathGraph(db, NOTES_ID, () => resolveDeepPathDetail(db, 'design/notes.kg-only.md', {}));
    assert.equal(none?.id, notes.only);
  });

  test('the scope is put back when the run throws, nests, and the default graph is no scope; a graph that is no content mirror is refused and changes nothing', () => {
    assert.throws(() => withPathGraph(db, NOTES_ID, () => { throw new Error('boom'); }), /boom/);
    assert.equal(db.scope.pathGraph, undefined);
    withPathGraph(db, NOTES_ID, () => {
      withPathGraph(db, THIRD_ID, () => assert.equal(pathScopeGraph(db), THIRD_ID));
      assert.equal(pathScopeGraph(db), NOTES_ID);
      withPathGraph(db, MAIN_ID, () => assert.equal(db.scope.pathGraph, undefined, 'the default graph is the unscoped meaning'));
      assert.equal(pathScopeGraph(db), NOTES_ID);
    });
    for (const graph of ['nowhere.kg', db.threadsGraph, db.viewsGraph]) {
      assert.throws(() => enterPathGraph(db, graph), /not a content mirror/, graph);
      assert.equal(db.scope.pathGraph, undefined);
    }
    const leave = enterPathGraph(db, NOTES_ID);
    assert.equal(db.scope.pathGraph, NOTES_ID);
    leave();
    assert.equal(db.scope.pathGraph, undefined);
  });
});
