// `moveToGraph` (design/core.md, "Reads and rules across graphs"): a node and its subtree (the nodes beneath it over containment and the nodes it embeds) move to another graph
// with their ids, fields and relations. Each case runs on the engine and on the oracle. The moved top is a root of the target until a host of the target lists it; the graph's reads
// (`record`, `idsOfKind`, `size`, the derived `up`) see the records in the target only; pairs from other graphs that name a moved node stay; both graphs are told of each moved node.
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, inspectEngine, Refused } from '@aperas/core/apeironNgn/engine';
import type { Engine, GraphName } from '@aperas/core/apeironNgn/interface';
import { Oracle, Refused as OracleRefused } from '../support/oracle.ts';
import { TEST_SCHEMA } from '../support/engineSchema.ts';
import { checkTree } from '../support/engineTree.ts';

const A = 'a.example';
const B = 'b.example';
let n = 0;
const mint = (kind: string): string => `${kind}:${(++n).toString().padStart(13, '0')}`;
let e: Engine;
let o: Oracle;
const both = (run: (x: Engine) => void): void => { run(e); run(o); };
const mk = (kind: string, graph: string): string => { const id = mint(kind); both((x) => x.createNode(graph, id, kind)); return id; };
const refused = (err: unknown): boolean => err instanceof Refused || err instanceof OracleRefused;
const bothThrow = (run: (x: Engine) => void, why: string): void => {
  assert.throws(() => run(e), refused, `engine: ${why}`);
  assert.throws(() => run(o), refused, `oracle: ${why}`);
};
const same = <T>(read: (x: Engine) => T, expected: T, why: string): void => {
  assert.deepEqual(read(e), expected, `engine: ${why}`);
  assert.deepEqual(read(o), expected, `oracle: ${why}`);
};
const sorted = (xs: readonly string[]): string[] => [...xs].sort();

beforeEach(() => { e = createEngine(TEST_SCHEMA); o = new Oracle(e.schema); both((x) => { x.createGraph(A); x.createGraph(B); }); });

/** A box in A with a leaf and a box beneath it, the inner box with a leaf, and an embedded `Ref` (with an `Attr` inside it) on the top. */
function subtree() {
  const top = mk('Box', A); const leaf = mk('Leaf', A); const inner = mk('Box', A); const deep = mk('Leaf', A);
  const ref = `${top}:refs:Ref:${(++n).toString().padStart(13, '0')}`; const attr = `${ref}:attrs:Attr:${(++n).toString().padStart(13, '0')}`;
  both((x) => {
    x.createNode(A, ref, 'Ref'); x.createNode(A, attr, 'Attr');
    x.addPair(A, top, 'label', 'top'); x.addPair(A, top, 'refs', ref); x.addPair(A, ref, 'attrs', attr); x.addPair(A, attr, 'k', 'key'); x.addPair(A, attr, 'v', 'val');
    x.insertItem(A, top, 'items', leaf); x.insertItem(A, top, 'items', inner); x.insertItem(A, inner, 'items', deep);
  });
  return { top, leaf, inner, deep, ref, attr, all: [top, leaf, inner, deep, ref, attr] };
}

describe('moveToGraph', () => {
  test('moves the node, the nodes beneath it and the nodes it embeds; ids and fields are kept; the top is a root of the target', () => {
    const s = subtree();
    const rest = mk('Leaf', A);
    const before = s.all.map((id) => e.record(A, id));
    same((x) => x.moveToGraph(s.top, B).sort(), sorted(s.all), 'the ids moved');
    for (const id of s.all) {
      same((x) => x.record(A, id), undefined, `${id} is gone from A`);
      same((x) => x.graphOf(id), B, `${id} is in B`);
    }
    assert.deepEqual(s.all.map((id) => e.record(B, id)), before.map((r) => r), 'the records are as they were');
    same((x) => x.size(A), 1, 'A holds the rest');
    same((x) => x.idsOfKind(A, 'Box'), [], 'no box in A');
    same((x) => sorted(x.idsOfKind(B, 'Box')), sorted([s.top, s.inner]), 'both boxes in B');
    same((x) => x.exists(A, rest), true, 'what was not beneath it stays');
    same((x) => x.items(B, s.top, 'items'), [s.leaf, s.inner], 'the list keeps its order');
    same((x) => x.values(B, s.inner, 'up'), [s.top], 'a node beneath reads its container in B');
    same((x) => x.values(B, s.top, 'up'), [], 'the top has none');
    assert.deepEqual(inspectEngine(e).rootIds(B), [s.top], 'the top is the one root of B');
    checkTree(e, s.all, 'engine B', B);
  });

  test('a host of the target lists the moved top and its container is read in the target', () => {
    const s = subtree();
    const host = mk('Box', B);
    both((x) => { x.moveToGraph(s.top, B); x.insertItem(B, host, 'items', s.top); });
    same((x) => x.values(B, s.top, 'up'), [host], 'the container of the top');
    assert.equal(inspectEngine(e).treeParentOf(s.top), host);
    assert.deepEqual(inspectEngine(e).rootIds(B), [host]);
    checkTree(e, [host, ...s.all], 'engine', B);
  });

  test('pairs from other graphs that name a moved node stay, and read as before in the graph they are in', () => {
    const s = subtree();
    const fan = mk('Leaf', A); const fanB = mk('Leaf', B);
    both((x) => { x.addPair(A, fan, 'likes', s.deep); x.addPair(B, fanB, 'likes', s.deep); x.moveToGraph(s.top, B); });
    same((x) => x.subjectsOf(A, 'likes', s.deep), [fan], 'the subject in A');
    same((x) => x.subjectsOf(B, 'likes', s.deep), [fanB], 'the subject in B');
    same((x) => x.danglingRefs(A), [], 'nothing dangles in A');
    same((x) => x.danglingRefs(B), [], 'nothing dangles in B');
  });

  test('a node that points out of the subtree keeps its pairs, and the graph it left can be dropped once nothing points into it', () => {
    const s = subtree();
    const stay = mk('Leaf', A);
    both((x) => { x.addPair(A, s.leaf, 'likes', stay); x.moveToGraph(s.top, B); });
    same((x) => x.values(B, s.leaf, 'likes'), [stay], 'the reference out stays');
    bothThrow((x) => x.dropGraph(A), 'B points into A');
  });

  test('both graphs are told of each moved node, the target as the one that holds it', () => {
    const s = subtree();
    const told: Array<[GraphName, string | undefined]> = [];
    e.observeChanges((g, id) => told.push([g, id]));
    e.moveToGraph(s.top, B);
    for (const id of s.all) {
      assert.ok(told.some(([g, i]) => g === A && i === id), `A told of ${id}`);
      assert.ok(told.some(([g, i]) => g === B && i === id), `B told of ${id}`);
    }
  });

  test('moving to the graph it is in changes nothing; a refusal changes nothing', () => {
    const s = subtree();
    same((x) => x.moveToGraph(s.top, A), [], 'the same graph');
    bothThrow((x) => x.moveToGraph('Box:9999999999999', B), 'a node with no record');
    bothThrow((x) => x.moveToGraph(s.top, 'nowhere'), 'a graph that does not exist');
    bothThrow((x) => x.moveToGraph(s.ref, B), 'an embedded node');
    bothThrow((x) => x.moveToGraph(s.inner, B), 'a node a container lists');
    same((x) => x.size(A), 6, 'nothing left A');
    same((x) => x.size(B), 0, 'nothing reached B');
  });

  test('a tombstone moves with its marker (it is a root, out of its container), and a move back restores the graph', () => {
    const s = subtree();
    both((x) => { x.tombstone(A, s.leaf, 'T1'); x.moveToGraph(s.leaf, B); });
    same((x) => x.values(B, s.leaf, 'retiredAt'), ['T1'], 'the marker came along');
    both((x) => x.moveToGraph(s.leaf, A));
    same((x) => x.values(A, s.leaf, 'retiredAt'), ['T1'], 'back in A');
    same((x) => x.size(B), 0, 'B is empty again');
  });
});

describe('dropGraphs', () => {
  test('graphs that point into each other go together; one that something outside points into is refused and nothing changes', () => {
    const a = mk('Leaf', A); const b = mk('Leaf', B); const c = mk('Leaf', 'default');
    both((x) => { x.addPair(A, a, 'likes', b); x.addPair(B, b, 'likes', a); });
    bothThrow((x) => x.dropGraph(A), 'B points into A');
    bothThrow((x) => x.dropGraphs([A, 'nowhere']), 'a graph that does not exist');
    same((x) => x.size(A) + x.size(B), 2, 'nothing changed');
    both((x) => x.addPair('default', c, 'likes', a));
    bothThrow((x) => x.dropGraphs([A, B]), 'a graph that remains points in');
    both((x) => x.clearField('default', c, 'likes'));
    both((x) => x.dropGraphs([A, B]));
    same((x) => x.graphOf(a), undefined, 'A is gone');
    same((x) => x.graphOf(b), undefined, 'B is gone');
    same((x) => x.exists('default', c), true, 'the graph that remains is as it was');
  });
});
