// The derived path (planning/core.md, Batch 16 piece 1; design/core.md, "Deriving the path", "A path that cannot be derived"): the path of a live artifact or folder from its
// parent chain and its titles, over the engine's reads; the root folder is the one that carries the marker `root`, and a node whose chain does not reach it is refused.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Engine } from '@aperas/core/apeironNgn/interface';
import { createMirrorGraphs } from '@aperas/core/shell/mirrorFiles';
import { NO_PARENT, derivePath, isRootFolder } from '@aperas/core/shell/derivedPath';
import { ALL_GRAPHS, THREADS, TREE, idOf, newEngine } from '../support/mirrorFixture.ts';

const F = (n: number) => idOf('FolderNode', n);
const A = (n: number) => idOf('ArtifactNode', n);
const db = (engine: Engine) => ({ engine });

function fresh(): Engine {
  const engine = newEngine();
  createMirrorGraphs(engine, ALL_GRAPHS);
  return engine;
}
const folder = (engine: Engine, n: number, title: string, fields: Record<string, string | boolean> = {}, graph = TREE) =>
  engine.build(graph, { id: F(n), kind: 'FolderNode', fields: { title, ...fields } });
const artifact = (engine: Engine, n: number, title: string, graph = TREE) =>
  engine.build(graph, { id: A(n), kind: 'ArtifactNode', fields: { title } });
const contain = (engine: Engine, host: string, ...items: string[]) => { for (const item of items) engine.insertItem(TREE, host, 'children', item); };

describe('the derived path', () => {
  test('a chain of folders and an artifact gives the titles joined, the root is `.`, whatever its title', () => {
    const e = fresh();
    folder(e, 1, 'Artifacts', { root: true });
    folder(e, 2, 'design'); folder(e, 3, 'sub');
    artifact(e, 1, 'core.md'); artifact(e, 2, 'top.md');
    contain(e, F(1), F(2), A(2)); contain(e, F(2), F(3)); contain(e, F(3), A(1));
    assert.equal(derivePath(db(e), TREE, F(1)), '.');
    assert.equal(derivePath(db(e), TREE, F(2)), 'design');
    assert.equal(derivePath(db(e), TREE, F(3)), 'design/sub');
    assert.equal(derivePath(db(e), TREE, A(1)), 'design/sub/core.md');
    assert.equal(derivePath(db(e), TREE, A(2)), 'top.md');
    assert.equal(isRootFolder(db(e), TREE, F(1)), true);
    assert.equal(isRootFolder(db(e), TREE, F(2)), false);
  });

  test('the title is the name: the stored path does not enter the derivation', () => {
    const e = fresh();
    folder(e, 1, 'Artifacts', { root: true });
    folder(e, 2, 'real', {});
    contain(e, F(1), F(2));
    assert.equal(derivePath(db(e), TREE, F(2)), 'real');
  });

  test('the threads graph has a root of its own', () => {
    const e = fresh();
    folder(e, 1, 'threads', { root: true }, THREADS);
    artifact(e, 1, 'coder.md', THREADS);
    e.insertItem(THREADS, F(1), 'children', A(1));
    assert.equal(derivePath(db(e), THREADS, A(1)), 'coder.md');
  });

  test('an artifact with no parent (`concepts.md`) is refused', () => {
    const e = fresh();
    folder(e, 1, 'Artifacts', { root: true });
    artifact(e, 1, 'concepts.md');
    assert.throws(() => derivePath(db(e), TREE, A(1)), new RegExp(NO_PARENT));
  });

  test('a folder with no parent that carries no marker is not taken for the root, whatever its path', () => {
    const e = fresh();
    folder(e, 1, 'Artifacts', {}); // the root as the mirror holds it now: its path is `.` and nothing marks it
    folder(e, 2, 'holder', { holder: 'true' });
    artifact(e, 1, 'core.md');
    contain(e, F(2), A(1));
    assert.throws(() => derivePath(db(e), TREE, F(1)), new RegExp(NO_PARENT));
    assert.throws(() => derivePath(db(e), TREE, F(2)), new RegExp(NO_PARENT));
    assert.throws(() => derivePath(db(e), TREE, A(1)), new RegExp(NO_PARENT));
  });

  test('a ghost (named by the `children` of its parent, with no record of its own) is refused', () => {
    const e = fresh();
    folder(e, 1, 'Artifacts', { root: true });
    contain(e, F(1), F(9)); // F(9) has no record
    assert.throws(() => derivePath(db(e), TREE, F(9)), new RegExp(NO_PARENT));
  });

  test('a marker on a folder in the middle of a chain ends it, and a node that is neither an artifact nor a folder is refused', () => {
    const e = fresh();
    folder(e, 1, 'Artifacts', { root: true });
    folder(e, 2, 'design'); artifact(e, 1, 'core.md');
    contain(e, F(1), F(2)); contain(e, F(2), A(1));
    e.build(TREE, { id: idOf('BlockNode', 1), kind: 'BlockNode', fields: { title: 'b', type: 'paragraph' } });
    assert.throws(() => derivePath(db(e), TREE, idOf('BlockNode', 1)), new RegExp(NO_PARENT));
    assert.throws(() => derivePath(db(e), TREE, F(7)), new RegExp(NO_PARENT));
  });

  test('a root folder with the marker survives a dump and a load', async () => {
    const { dumpMirror } = await import('@aperas/core/shell/mirrorDump');
    const { loadMirror } = await import('@aperas/core/shell/mirrorLoad');
    const { scratchRoot, testMapping } = await import('../support/mirrorFixture.ts');
    const e = fresh();
    folder(e, 1, 'Artifacts', { root: true });
    folder(e, 2, 'design'); contain(e, F(1), F(2));
    const { root, cleanup } = scratchRoot();
    try {
      const mapping = testMapping();
      dumpMirror(e, root, mapping);
      const back = newEngine();
      const load = loadMirror(back, root, mapping);
      assert.deepEqual({ errors: load.errors, rejected: load.rejected }, { errors: [], rejected: [] });
      assert.equal(isRootFolder(db(back), TREE, F(1)), true);
      assert.equal(derivePath(db(back), TREE, F(2)), 'design');
    } finally { cleanup(); }
  });
});
