// The reverses built for a loaded graph (planning/core.md, the write profile, item 5; design/core.md, "Build the reverses"): the engine's `buildReverses` builds, for a graph, the reverse of every reference or embed field that some record of the graph holds a pair of,
// by the schema alone; a field the graph holds none of is left alone, a reverse built is left, and a reverse built answers as one built on first use does.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, inspectEngine } from '@aperas/core/apeironNgn/engine';
import { TEST_SCHEMA } from '../support/engineSchema.ts';

const G = 'default';
let n = 0;
const mint = (kind: string): string => `${kind}:${(++n).toString().padStart(13, '0')}`;

describe('buildReverses', () => {
  test('builds the reverse of each field the graph holds a pair of, and no other', () => {
    const e = createEngine(TEST_SCHEMA);
    const a = mint('Leaf'); const b = mint('Leaf'); const box = mint('Box');
    for (const [id, kind] of [[a, 'Leaf'], [b, 'Leaf'], [box, 'Box']] as const) e.createNode(G, id, kind);
    e.addPair(G, a, 'likes', b);
    e.addPair(G, a, 'mate', b);
    assert.deepEqual(inspectEngine(e).reversesBuilt(), []);
    const built = e.buildReverses(G);
    assert.deepEqual([...built].sort(), ['likes', 'mate'], 'the fields with a pair');
    assert.deepEqual(inspectEngine(e).reversesBuilt().sort(), ['likes', 'mate']);
    assert.deepEqual(e.subjectsOf(G, 'likes', b), [a]);
    assert.deepEqual(e.subjectsOf(G, 'mate', b), [a]);
    assert.deepEqual(e.buildReverses(G), [], 'a reverse already built is left');
  });

  test('a graph with no pair builds nothing, and a graph is asked on its own', () => {
    const e = createEngine(TEST_SCHEMA);
    e.createGraph('other');
    const a = mint('Leaf'); const b = mint('Leaf');
    e.createNode('other', a, 'Leaf'); e.createNode(G, b, 'Leaf');
    e.addPair('other', a, 'likes', b);
    assert.deepEqual(e.buildReverses(G), [], 'the default graph holds no pair');
    assert.deepEqual(inspectEngine(e).reversesBuilt(), []);
    assert.deepEqual(e.buildReverses('other'), ['likes']);
    assert.deepEqual(e.subjectsOf('other', 'likes', b), [a]);
  });

  test('a reverse built early is kept up by the writes after it, as one built on first use is', () => {
    const e = createEngine(TEST_SCHEMA);
    const a = mint('Leaf'); const b = mint('Leaf'); const c = mint('Leaf');
    for (const id of [a, b, c]) e.createNode(G, id, 'Leaf');
    e.addPair(G, a, 'likes', b);
    e.buildReverses(G);
    e.addPair(G, c, 'likes', b);
    assert.deepEqual(e.subjectsOf(G, 'likes', b).sort(), [a, c].sort());
    e.removePair(G, a, 'likes', b);
    assert.deepEqual(e.subjectsOf(G, 'likes', b), [c]);
  });

  test('a reverse the writes built already is not built again, the other fields with a pair are', () => {
    const e = createEngine(TEST_SCHEMA);
    const box = mint('Box'); const leaf = mint('Leaf');
    e.createNode(G, box, 'Box'); e.createNode(G, leaf, 'Leaf');
    e.insertItem(G, box, 'items', leaf); // the first write of a partitioning field builds its reverse
    e.addPair(G, box, 'pinned', leaf);
    assert.deepEqual(inspectEngine(e).reversesBuilt(), ['items']);
    assert.deepEqual(e.buildReverses(G), ['pinned']);
  });
});
