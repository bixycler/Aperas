// The graph a new node takes (planning/core.md, Batch 9 step 2; design/core.md, "Written by graph and kind"): a profile is in the main graph, a
// view in the graph of the views, an artifact or a folder in the graph the caller gives it (the graph the address it was resolved from selected; the main graph when it gives none, whatever its path is),
// and a block, a link or a property in the graph of the node it is built under. The rule reads the engine's `graphOf`; the alias `.threads` that selects the threads graph on input is in `alias.test.ts`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { graphOfNewNode as graphOfNewNodeIn } from '@aperas/core/shell/graphOfPath';
import { ALL_GRAPHS, THREADS, TREE, VIEWS, idOf, newEngine } from '../support/mirrorFixture.ts';
import { createMirrorGraphs } from '@aperas/core/shell/mirrorFiles';

describe('the graph of a new node', () => {
  const engine = newEngine();
  createMirrorGraphs(engine, ALL_GRAPHS);
  const graphOfNewNode = (e: Parameters<typeof graphOfNewNodeIn>[0], node: Parameters<typeof graphOfNewNodeIn>[1]) => graphOfNewNodeIn(e, node, { defaultGraph: TREE, viewsGraph: VIEWS });
  const block = idOf('BlockNode', 1);
  const threadBlock = idOf('BlockNode', 2);
  const view = idOf('TreeView', 3);
  engine.build(TREE, { id: block, kind: 'BlockNode', fields: { title: 'x', type: 'p' } });
  engine.build(THREADS, { id: threadBlock, kind: 'BlockNode', fields: { title: 'y', type: 'p' } });
  engine.build(VIEWS, { id: view, kind: 'TreeView', fields: { profile: idOf('Profile', 4), name: 'v' } });

  test('a profile is in the main graph and a view in the graph of the views, whatever else is given', () => {
    assert.equal(graphOfNewNode(engine, { kind: 'Profile' }), TREE);
    assert.equal(graphOfNewNode(engine, { kind: 'Profile', under: threadBlock }), TREE);
    assert.equal(graphOfNewNode(engine, { kind: 'TreeView' }), VIEWS);
    assert.equal(graphOfNewNode(engine, { kind: 'TreeView', under: threadBlock }), VIEWS);
  });

  test('an artifact or a folder is in the graph it is given, and in the main graph when it is given none, since a path decides nothing', () => {
    for (const kind of ['ArtifactNode', 'FolderNode']) {
      assert.equal(graphOfNewNode(engine, { kind, graph: THREADS }), THREADS, `${kind} given the threads graph`);
      assert.equal(graphOfNewNode(engine, { kind }), TREE, `${kind} given none`);
    }
  });

  test('a block under a container takes the container\'s graph, not a path', () => {
    assert.equal(graphOfNewNode(engine, { kind: 'BlockNode', under: block }), TREE);
    assert.equal(graphOfNewNode(engine, { kind: 'BlockNode', under: threadBlock }), THREADS);
    assert.equal(graphOfNewNode(engine, { kind: 'Link', under: threadBlock }), THREADS, 'nor does a link\'s: it takes its owner\'s graph');
    assert.equal(graphOfNewNode(engine, { kind: 'StringProp', under: view }), VIEWS);
  });

  test('a profile and an artifact or a folder given no graph take the default graph the rule is given, whatever its id: tree is only the id of a mirror that defines none', () => {
    const graphs = { defaultGraph: 'aperas.kg', viewsGraph: VIEWS };
    assert.equal(graphOfNewNodeIn(engine, { kind: 'Profile' }, graphs), 'aperas.kg');
    assert.equal(graphOfNewNodeIn(engine, { kind: 'ArtifactNode' }, graphs), 'aperas.kg');
    assert.equal(graphOfNewNodeIn(engine, { kind: 'FolderNode' }, graphs), 'aperas.kg');
    assert.equal(graphOfNewNodeIn(engine, { kind: 'ArtifactNode', graph: THREADS }, graphs), THREADS, 'and one given the threads graph the threads graph');
    assert.equal(graphOfNewNodeIn(engine, { kind: 'TreeView' }, graphs), VIEWS);
  });

  test('is an error for what the rule cannot place: a block with no container, a container in no graph', () => {
    assert.throws(() => graphOfNewNode(engine, { kind: 'BlockNode' }), /needs the node it is built under/);
    assert.throws(() => graphOfNewNode(engine, { kind: 'BlockNode', under: idOf('BlockNode', 99) }), /in no graph/);
  });
});
