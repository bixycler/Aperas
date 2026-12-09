// The maps of a literal value (planning/core.md, Batch 10; design/core.md, "Lookups by a literal value"): a profile by its handle, a view by its name,
// an artifact or a folder by its derived path. Hand-written cases: the issue of the first node found (the primitive answers the live node), the maps built from a loaded fixture (the shared string `default`, the profile named like a view, an absent
// key, the two graphs and the kind filter), a tombstoned and a live node at one path built in each order, a key held by two live nodes, each update
// function, and the update for a write the engine did not take. The random sequences are in `lookups.model.test.ts`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Engine, GraphName, Id } from '@aperas/core/apeironNgn/interface';
import { createLookups, pathKeyOf, type Lookups } from '@aperas/core/shell/lookups';
import { createMirrorGraphs } from '@aperas/core/shell/mirrorFiles';
import { loadMirror } from '@aperas/core/shell/mirrorLoad';
import { ALL_GRAPHS, A_DESIGN, A_EMPTY, A_THREAD, F_DOCS, F_ROOT, F_THREADS, P_BARE, P_HUMAN, THREADS, TREE, V_BARE, V_MAIN, V_THREAD, VIEWS, fixtureDocs, idOf, newEngine, scratchRoot, testMapping, textsOf, writeTexts } from '../support/mirrorFixture.ts';

const AT = '2026-10-19T00:00:00.000Z';

/** A fresh engine with the three graphs, and the maps over it, empty. */
function fresh(): { engine: Engine; maps: Lookups } {
  const engine = newEngine();
  createMirrorGraphs(engine, ALL_GRAPHS);
  return { engine, maps: createLookups(engine, ALL_GRAPHS) };
}
const base = (path: string): string => path.split('/').pop()!;
const artifact = (n: number, path: string, extra: Record<string, string> = {}) => ({ id: idOf('ArtifactNode', n), kind: 'ArtifactNode', fields: { title: base(path), path, ...extra } });
const bare = (record: Parameters<Engine['build']>[1]): Parameters<Engine['build']>[1] => { const { path: _path, ...fields } = record.fields; return { ...record, fields }; }; // the path a helper names places the node: the record stores none
const folder = (n: number, path: string) => ({ id: idOf('FolderNode', n), kind: 'FolderNode', fields: { title: base(path), path } });

/** The folders `put` made, for each engine: the id of the folder at a path of a graph. */
const madeFolders = new WeakMap<Engine, Map<string, Id>>();
let nextFolder = 900;
/**
 * Builds the record of an artifact or a folder in `graph` and puts it in the folder its stored path names, making the root folder `.` of the graph (marked `root`) and the folders of the chain that are not there yet,
 * so that the key of the node in the path map, which is its derived path (the chain of the titles), is that path. A folder is built with the title of its last segment, an artifact with the title of its file.
 */
function put(engine: Engine, graph: GraphName, record: Parameters<Engine['build']>[1]): void {
  const made = madeFolders.get(engine) ?? new Map<string, Id>();
  madeFolders.set(engine, made);
  const folderAt = (path: string): Id => {
    const key = `${graph}\0${path}`;
    const known = made.get(key);
    if (known !== undefined) return known;
    const id = idOf('FolderNode', nextFolder++);
    engine.build(graph, { id, kind: 'FolderNode', fields: path === '.' ? { title: 'root', root: true } : { title: base(path) } });
    if (path !== '.') engine.addPair(graph, folderAt(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'), 'children', id);
    made.set(key, id);
    return id;
  };
  engine.build(graph, bare(record));
  const path = record.fields.path as string;
  if (record.kind === 'FolderNode') made.set(`${graph}\0${path}`, record.id);
  if (path === '.') return;
  engine.addPair(graph, folderAt(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'), 'children', record.id);
}
const profile = (n: number, handle: string, name?: string) => ({ id: idOf('Profile', n), kind: 'Profile', fields: { handle, ...(name !== undefined ? { name } : {}) } });
const view = (n: number, name: string, owner: Id = idOf('Profile', 1)) => ({ id: idOf('TreeView', n), kind: 'TreeView', fields: { profile: owner, name } });

describe('the first node found at a path', () => {
  const live = idOf('ArtifactNode', 1);
  const dead = idOf('ArtifactNode', 2);

  test('the primitive returns the live one under both orders of building, and under both orders of the tombstone', () => {
    for (const [first, second] of [[live, dead], [dead, live]] as const) {
      const { engine, maps } = fresh();
      for (const id of [first, second]) put(engine, TREE, { id, kind: 'ArtifactNode', fields: { title: 'b.md', path: 'a/b.md', ...(id === dead ? { tombstonedAt: AT } : {}) } });
      maps.rebuild();
      assert.equal(maps.liveAtPath('a/b.md'), live, `built ${first === live ? 'live' : 'dead'} first`);
    }
    for (const [first, second] of [[live, dead], [dead, live]] as const) {
      const { engine, maps } = fresh();
      for (const id of [first, second]) { put(engine, TREE, { id, kind: 'ArtifactNode', fields: { title: 'b.md', path: 'a/b.md' } }); maps.built(TREE, id); }
      assert.equal(maps.duplicates().length, 1, 'two live holders to start with');
      engine.tombstone(TREE, dead, AT);
      maps.tombstoned(TREE, dead);
      assert.equal(maps.liveAtPath('a/b.md'), live, `tombstoned after both were built, ${first === live ? 'live' : 'dead'} first`);
      assert.deepEqual(maps.duplicates(), []);
    }
  });

  test('a tombstone alone holds the path for nobody, and a path reused after a removal is the new node\'s', () => {
    const { engine, maps } = fresh();
    put(engine, TREE, artifact(1, 'x.md'));
    maps.built(TREE, idOf('ArtifactNode', 1));
    engine.tombstone(TREE, idOf('ArtifactNode', 1), AT);
    maps.tombstoned(TREE, idOf('ArtifactNode', 1));
    assert.equal(maps.liveAtPath('x.md'), undefined);
    put(engine, TREE, artifact(2, 'x.md'));
    maps.built(TREE, idOf('ArtifactNode', 2));
    assert.equal(maps.liveAtPath('x.md'), idOf('ArtifactNode', 2));
    assert.equal(engine.first(TREE, idOf('ArtifactNode', 1), 'title'), 'x.md', 'the tombstone keeps its title');
  });
});

describe('the maps built from a loaded mirror', () => {
  function loaded(extra?: (docs: Record<string, unknown[]>) => void): { engine: Engine; maps: Lookups } {
    const docs = fixtureDocs();
    extra?.(docs);
    const { root, cleanup } = scratchRoot();
    try {
      const mapping = testMapping();
      writeTexts(root, textsOf(mapping, docs));
      const engine = newEngine();
      const result = loadMirror(engine, root, mapping);
      assert.deepEqual({ errors: result.errors, rejected: result.rejected }, { errors: [], rejected: [] });
      const maps = createLookups(engine, ALL_GRAPHS);
      assert.deepEqual(maps.rebuild(), []);
      return { engine, maps };
    } finally {
      cleanup();
    }
  }

  test('a profile by its handle, a view by its name, an artifact or a folder by its derived path', () => {
    const { maps } = loaded();
    assert.equal(maps.profileByHandle('will'), P_HUMAN);
    assert.equal(maps.profileByHandle('default'), P_BARE);
    assert.equal(maps.viewByName('main'), V_MAIN);
    assert.equal(maps.viewByName('bare'), V_BARE);
    assert.equal(maps.viewByName('thread view'), V_THREAD);
    assert.deepEqual(['.', 'docs', 'docs/design.md', 'docs/empty.md'].map((p) => maps.liveAtPath(p)), [F_ROOT, F_DOCS, A_DESIGN, A_EMPTY]);
    assert.deepEqual(['.', 'coder.md'].map((p) => maps.liveAtPath(p, { graph: THREADS })), [F_THREADS, A_THREAD], 'the paths of the threads graph are a namespace of their own, and the root folder is `.` in it');
    assert.deepEqual(maps.size(), { profiles: 2, views: 3, paths: 6 });
  });

  test('an absent key is nothing, whatever it looks like', () => {
    const { maps } = loaded();
    for (const key of ['', 'nobody', 'WILL', 'will ', 'constructor', '__proto__', 'toString', 'docs/', './docs', 'docs/design.MD']) {
      assert.equal(maps.profileByHandle(key), undefined, `handle ${key}`);
      assert.equal(maps.viewByName(key), undefined, `name ${key}`);
      assert.equal(maps.liveAtPath(key), undefined, `path ${key}`);
    }
  });

  test('a string shared by a profile and a view is told apart: the view map is over views, the profile map over profiles', () => {
    const { maps } = loaded((docs) => {
      docs['.views/TreeView.jsonld']!.push({ '@id': idOf('TreeView', 60), '@type': 'TreeView', profile: P_BARE, name: 'default' }, { '@id': idOf('TreeView', 61), '@type': 'TreeView', profile: P_BARE, name: 'Will' });
    });
    assert.equal(maps.viewByName('default'), idOf('TreeView', 60), 'the view `default`, with a profile whose handle is `default`');
    assert.equal(maps.profileByHandle('default'), P_BARE);
    assert.equal(maps.viewByName('Will'), idOf('TreeView', 61), 'a view named like the name of a profile');
    assert.equal(maps.viewByName('main'), V_MAIN);
    assert.equal(maps.profileByHandle('main'), undefined, 'a view name is no handle');
    assert.equal(maps.viewByName('will'), undefined, 'a handle is no view name');
  });

  test('a profile\'s own name is not in any map', () => {
    const { maps } = loaded();
    assert.equal(maps.viewByName('Will'), undefined);
    assert.equal(maps.profileByHandle('Will'), undefined);
  });

  test('the paths of the default graph are one namespace, those of the threads graph another: the graph and the kind are optional filters', () => {
    const { maps } = loaded();
    assert.equal(maps.liveAtPath('coder.md', { graph: THREADS }), A_THREAD);
    assert.equal(maps.liveAtPath('coder.md', { graph: TREE }), undefined, 'the node is in the other graph');
    assert.equal(maps.liveAtPath('coder.md'), undefined, 'and a lookup with no graph asks the namespace of the default graph');
    assert.equal(maps.liveAtPath('docs/design.md', { graph: TREE }), A_DESIGN);
    assert.equal(maps.liveAtPath('docs/design.md', { graph: THREADS }), undefined);
    assert.equal(maps.liveAtPath('docs', { kind: 'FolderNode' }), F_DOCS);
    assert.equal(maps.liveAtPath('docs', { kind: 'ArtifactNode' }), undefined, 'a path is a directory or a file');
    assert.equal(maps.liveAtPath('docs/design.md', { kind: 'ArtifactNode', graph: TREE }), A_DESIGN);
    assert.equal(maps.liveAtPath('.', { kind: 'FolderNode', graph: THREADS }), F_THREADS);
    assert.equal(maps.liveAtPath('.', { kind: 'FolderNode', graph: TREE }), F_ROOT, 'the root folder of each graph is `.` in its own namespace');
    assert.deepEqual(maps.duplicates(), [], 'and the same path in the two graphs is no duplicate');
  });

  test('a tombstoned artifact holds no path for anybody', () => {
    const { engine, maps } = loaded((docs) => {
      docs['Apeiron/ArtifactNode.jsonld']!.push({ '@id': idOf('ArtifactNode', 62), '@type': 'ArtifactNode', tombstonedAt: AT, title: 'Gone' });
    });
    assert.equal(engine.first(TREE, idOf('ArtifactNode', 62), 'title'), 'Gone');
    assert.equal(maps.liveAtPath('docs/gone.md'), undefined);
    assert.equal(maps.size().paths, 6);
  });

  test('a rebuild forgets what it held', () => {
    const { engine, maps } = loaded();
    engine.build(TREE, bare(artifact(70, 'later.md')));
    engine.addPair(TREE, F_ROOT, 'children', idOf('ArtifactNode', 70));
    maps.built(TREE, idOf('ArtifactNode', 70));
    assert.equal(maps.liveAtPath('later.md'), idOf('ArtifactNode', 70));
    engine.removeNode(TREE, idOf('ArtifactNode', 70));
    assert.equal(maps.liveAtPath('later.md'), idOf('ArtifactNode', 70), 'no update was called: the map still holds it');
    maps.rebuild();
    assert.equal(maps.liveAtPath('later.md'), undefined);
    assert.equal(maps.size().paths, 6);
  });
});

describe('a key held by two live nodes', () => {
  test('answers the first holder in compareIds order, whichever was built first, and is listed', () => {
    for (const order of [[1, 2, 3], [3, 2, 1], [2, 3, 1]]) {
      const { engine, maps } = fresh();
      for (const n of order) put(engine, TREE, artifact(n, 'dup.md'));
      maps.rebuild();
      assert.equal(maps.liveAtPath('dup.md'), idOf('ArtifactNode', 1), `built ${order}`);
      assert.deepEqual(maps.duplicates(), [{ map: 'path', key: 'dup.md', ids: [1, 2, 3].map((n) => idOf('ArtifactNode', n)) }]);
    }
  });

  test('is listed per map and by key, a profile handle and a view name too, and leaves the list when a holder is tombstoned', () => {
    const { engine, maps } = fresh();
    for (const r of [profile(2, 'dup'), profile(1, 'dup'), profile(3, 'solo'), view(5, 'v'), view(4, 'v'), artifact(8, 'z.md'), artifact(7, 'z.md'), artifact(9, 'a.md'), artifact(10, 'a.md')]) {
      if (r.kind === 'ArtifactNode') put(engine, TREE, r); else engine.build(r.kind === 'TreeView' ? VIEWS : TREE, r);
    }
    assert.deepEqual(maps.rebuild(), [
      { map: 'handle', key: 'dup', ids: [idOf('Profile', 1), idOf('Profile', 2)] },
      { map: 'name', key: 'v', ids: [idOf('TreeView', 4), idOf('TreeView', 5)] },
      { map: 'path', key: 'a.md', ids: [idOf('ArtifactNode', 9), idOf('ArtifactNode', 10)] },
      { map: 'path', key: 'z.md', ids: [idOf('ArtifactNode', 7), idOf('ArtifactNode', 8)] },
    ]);
    assert.equal(maps.profileByHandle('dup'), idOf('Profile', 1));
    assert.equal(maps.viewByName('v'), idOf('TreeView', 4));
    engine.tombstone(TREE, idOf('ArtifactNode', 9), AT);
    maps.tombstoned(TREE, idOf('ArtifactNode', 9));
    assert.equal(maps.liveAtPath('a.md'), idOf('ArtifactNode', 10));
    assert.deepEqual(maps.duplicates().map((d) => d.key), ['dup', 'v', 'z.md']);
  });

  test('with the graph filter the first holder in that graph is the answer; a path held in two graphs is held by one node in each namespace', () => {
    const { engine, maps } = fresh();
    put(engine, TREE, artifact(2, 'both.md'));
    put(engine, THREADS, artifact(1, 'both.md'));
    put(engine, TREE, artifact(3, 'both.md'));
    maps.rebuild();
    assert.equal(maps.liveAtPath('both.md'), idOf('ArtifactNode', 2), 'the shared namespace is the default graph\'s, and its first holder by id');
    assert.equal(maps.liveAtPath('both.md', { graph: TREE }), idOf('ArtifactNode', 2));
    assert.equal(maps.liveAtPath('both.md', { graph: THREADS }), idOf('ArtifactNode', 1));
    assert.deepEqual(maps.duplicates(), [{ map: 'path', key: 'both.md', ids: [idOf('ArtifactNode', 2), idOf('ArtifactNode', 3)] }], 'the two nodes of the default graph are a duplicate, the node of the threads graph is not one with them');
  });
});

describe('the update functions', () => {
  test('built files a node of the four kinds and ignores another', () => {
    const { engine, maps } = fresh();
    const records: [string, ReturnType<typeof artifact>][] = [[TREE, artifact(1, 'a.md')], [TREE, folder(2, 'd')], [TREE, profile(3, 'h') as never], [VIEWS, view(4, 'v') as never]];
    for (const [graph, r] of records) { if (r.kind === 'ArtifactNode' || r.kind === 'FolderNode') put(engine, graph, r); else engine.build(graph, r); maps.built(graph, r.id); }
    engine.build(TREE, { id: idOf('BlockNode', 5), kind: 'BlockNode', fields: { title: 'b', type: 'paragraph' } });
    maps.built(TREE, idOf('BlockNode', 5));
    assert.deepEqual([maps.liveAtPath('a.md'), maps.liveAtPath('d'), maps.profileByHandle('h'), maps.viewByName('v')], [idOf('ArtifactNode', 1), idOf('FolderNode', 2), idOf('Profile', 3), idOf('TreeView', 4)]);
    assert.deepEqual(maps.size(), { profiles: 1, views: 1, paths: 3 }, 'the root folder, a.md and d');
  });

  test('fieldWritten moves a node to the key its field was written, cleared or removed to', () => {
    const { engine, maps } = fresh();
    const a = idOf('ArtifactNode', 1); const p = idOf('Profile', 2); const v = idOf('TreeView', 3);
    put(engine, TREE, artifact(1, 'old.md')); engine.build(TREE, profile(2, 'old') as never); engine.build(VIEWS, view(3, 'old') as never);
    maps.rebuild();
    engine.clearField(TREE, a, 'title'); engine.addPair(TREE, a, 'title', 'new.md'); maps.fieldWritten(TREE, a, 'title');
    engine.clearField(TREE, p, 'handle'); engine.addPair(TREE, p, 'handle', 'new'); maps.fieldWritten(TREE, p, 'handle');
    engine.clearField(VIEWS, v, 'name'); engine.addPair(VIEWS, v, 'name', 'new'); maps.fieldWritten(VIEWS, v, 'name');
    assert.deepEqual([maps.liveAtPath('old.md'), maps.profileByHandle('old'), maps.viewByName('old')], [undefined, undefined, undefined], 'the old keys are gone');
    assert.deepEqual([maps.liveAtPath('new.md'), maps.profileByHandle('new'), maps.viewByName('new')], [a, p, v]);
    engine.removePair(TREE, a, 'title', 'new.md'); maps.fieldWritten(TREE, a, 'title');
    assert.equal(maps.liveAtPath('new.md'), undefined, 'a title removed leaves the map: the node has no path');
    engine.clearField(TREE, p, 'handle'); maps.fieldWritten(TREE, p, 'handle');
    assert.equal(maps.profileByHandle('new'), undefined, 'a handle cleared leaves it');
  });

  test('fieldWritten of a field no map is keyed by does not read the engine', () => {
    const { engine, maps } = fresh();
    put(engine, TREE, artifact(1, 'a.md'));
    maps.rebuild();
    assert.equal(maps.liveAtPath('a.md'), idOf('ArtifactNode', 1));
    engine.removeNode(TREE, idOf('ArtifactNode', 1));
    maps.fieldWritten(TREE, idOf('ArtifactNode', 1), 'text');
    assert.equal(maps.liveAtPath('a.md'), idOf('ArtifactNode', 1), 'a write of the text is not the maps\' business');
    maps.fieldWritten(TREE, idOf('ArtifactNode', 1), 'title');
    assert.equal(maps.liveAtPath('a.md'), undefined);
  });

  test('tombstoned, removed and swept drop a node; the sweep gives the ids and the map drops those', () => {
    const { engine, maps } = fresh();
    for (const n of [1, 2, 3, 4]) put(engine, TREE, artifact(n, `p${n}.md`));
    maps.rebuild();
    assert.equal(maps.size().paths, 5, 'the root folder and four files');
    engine.tombstone(TREE, idOf('ArtifactNode', 1), AT); maps.tombstoned(TREE, idOf('ArtifactNode', 1));
    engine.removeNode(TREE, idOf('ArtifactNode', 2)); maps.removed(TREE, idOf('ArtifactNode', 2));
    assert.deepEqual([1, 2, 3, 4].map((n) => maps.liveAtPath(`p${n}.md`)), [undefined, undefined, idOf('ArtifactNode', 3), idOf('ArtifactNode', 4)]);
    const gone = engine.sweep(TREE);
    assert.deepEqual(gone, [idOf('ArtifactNode', 1)], 'the tombstone, which no live root reaches');
    maps.swept(TREE, gone);
    assert.deepEqual(maps.size(), { profiles: 0, views: 0, paths: 3 }, 'the root folder and two files');
  });

  test('swept drops the ids it is given, though a sweep removes tombstones only and a told tombstone is out of the map already', () => {
    const { engine, maps } = fresh();
    put(engine, TREE, artifact(1, 'a.md'));
    maps.rebuild();
    assert.equal(maps.liveAtPath('a.md'), idOf('ArtifactNode', 1));
    engine.tombstone(TREE, idOf('ArtifactNode', 1), AT); // not told
    assert.equal(maps.liveAtPath('a.md'), idOf('ArtifactNode', 1));
    maps.swept(TREE, engine.sweep(TREE));
    assert.equal(maps.liveAtPath('a.md'), undefined);
  });

  test('tombstoned, told for each member of a tombstoned subtree, drops the nodes that have left the containment, and no other', () => {
    const { engine, maps } = fresh();
    const [root, mid, leaf, other] = [1, 2, 3, 4].map((n) => idOf('FolderNode', n));
    for (const [n, path] of [[1, 'r'], [2, 'r/m'], [3, 'r/m/l'], [4, 'o']] as const) put(engine, TREE, folder(n, path));
    maps.rebuild();
    assert.deepEqual(['r', 'r/m', 'r/m/l', 'o'].map((p) => maps.liveAtPath(p)), [root, mid, leaf, other]);
    engine.tombstoneSubtree(TREE, mid!, AT);
    assert.deepEqual(engine.items(TREE, mid!, 'children'), [], 'the walk from the root would find nothing');
    for (const member of [mid!, leaf!]) maps.tombstoned(TREE, member);
    assert.deepEqual(['r', 'r/m', 'r/m/l', 'o'].map((p) => maps.liveAtPath(p)), [root, undefined, undefined, other]);
  });

  test('graphDropped drops the nodes of the graph and no other', () => {
    const { engine, maps } = fresh();
    put(engine, TREE, artifact(1, 'a.md')); put(engine, THREADS, artifact(2, '.threads/b.md'));
    maps.rebuild();
    engine.dropGraph(THREADS);
    maps.graphDropped(THREADS);
    assert.deepEqual([maps.liveAtPath('a.md'), maps.liveAtPath('.threads/b.md')], [idOf('ArtifactNode', 1), undefined]);
  });

  test('an update for a write the engine did not take leaves the map as the engine is', () => {
    const { engine, maps } = fresh();
    const a = idOf('ArtifactNode', 1);
    put(engine, TREE, artifact(1, 'a.md'));
    maps.rebuild();
    for (const [write, call] of [
      [() => engine.removeNode(TREE, idOf('ArtifactNode', 99)), () => maps.removed(TREE, a)],
      [() => engine.tombstone(THREADS, a, AT), () => maps.tombstoned(TREE, a)],
      [() => engine.addPair(TREE, a, 'title', 'second.md'), () => maps.fieldWritten(TREE, a, 'title')],
      [() => engine.addPair(TREE, a, 'nonesuch', 'x'), () => maps.fieldWritten(TREE, a, 'title')],
    ] as const) {
      try { write(); } catch { /* the engine did not take it */ }
      call();
      const held = engine.first(TREE, a, 'title');
      assert.equal(maps.liveAtPath('a.md'), held === 'a.md' ? a : undefined, 'the node is where the engine says');
    }
  });
});

describe('the key of the path map', () => {
  test('is made by one function, over the engine: the derived path, the chain of the titles up to the marked root folder', () => {
    const { engine } = fresh();
    put(engine, TREE, artifact(1, 'docs/design.md'));
    engine.build(TREE, { id: idOf('BlockNode', 2), kind: 'BlockNode', fields: { title: 'x', type: 'paragraph' } });
    assert.equal(pathKeyOf(engine, TREE, idOf('ArtifactNode', 1)), 'docs/design.md');
    assert.equal(pathKeyOf(engine, TREE, idOf('BlockNode', 2)), undefined, 'a block has no derived path');
  });

  test('a node whose chain does not reach the root has no key, and a rename of a folder moves every key below it', () => {
    const { engine, maps } = fresh();
    engine.build(TREE, bare(artifact(1, 'loose/x.md')));
    put(engine, TREE, artifact(2, 'docs/design.md'));
    maps.rebuild();
    assert.equal(pathKeyOf(engine, TREE, idOf('ArtifactNode', 1)), undefined, 'no container, no key');
    assert.equal(maps.liveAtPath('loose/x.md'), undefined);
    assert.equal(maps.liveAtPath('docs/design.md'), idOf('ArtifactNode', 2));
    const docs = maps.liveAtPath('docs', { kind: 'FolderNode' })!;
    engine.clearField(TREE, docs, 'title'); engine.addPair(TREE, docs, 'title', 'guides'); maps.fieldWritten(TREE, docs, 'title');
    assert.equal(maps.liveAtPath('docs/design.md'), undefined);
    assert.equal(maps.liveAtPath('guides/design.md'), idOf('ArtifactNode', 2), 'the key of a node below follows the title of its ancestor');
  });

  test('the removal and the sweep of a tombstoned root take the keys of the live nodes below it, which it was never filed in the map to drop', () => {
    for (const how of ['removed', 'swept'] as const) {
      const { engine, maps } = fresh();
      put(engine, TREE, artifact(1, 'docs/design.md'));
      maps.rebuild();
      const root = maps.liveAtPath('.', { kind: 'FolderNode' })!;
      const docs = maps.liveAtPath('docs', { kind: 'FolderNode' })!;
      engine.tombstone(TREE, root, 'T'); maps.tombstoned(TREE, root);
      assert.equal(maps.liveAtPath('docs/design.md'), undefined, `${how}: the tombstone let go of its list, so the chain is broken`);
      engine.insertItem(TREE, root, 'children', docs); maps.listChanged(docs);
      assert.equal(maps.liveAtPath('docs/design.md'), idOf('ArtifactNode', 1), `${how}: a tombstoned root with a list again holds the chain of the nodes below it`);
      if (how === 'removed') { engine.removeNode(TREE, root); maps.removed(TREE, root); } else maps.swept(TREE, engine.sweep(TREE));
      assert.equal(engine.record(TREE, root), undefined, `${how}: the root is gone`);
      assert.equal(maps.liveAtPath('docs/design.md'), undefined, `${how}: the chain is broken and the node has no key`);
    }
  });
});
