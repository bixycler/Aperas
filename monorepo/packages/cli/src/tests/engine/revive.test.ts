// The revive (design/core.md, "Tombstones"; the engine's `revive`): a tombstone is a live node again, listed in the containment field of a host of the same graph, its marker
// and its former container (the role, when the schema assigns it) cleared; what the tombstone released does not come back. Hand-written cases, each given to the engine and the
// oracle; a refusal changes nothing; the random sequences with a `revive` operation are in `tombstone.model.test.ts`.
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '@aperas/core/apeironNgn/engine';
import type { Engine } from '@aperas/core/apeironNgn/interface';
import type { SchemaSpec } from '@aperas/core/apeironNgn/schema';
import { Oracle } from '../support/oracle.ts';
import { noNode, refused } from '../support/refusals.ts';
import { TEST_SCHEMA } from '../support/engineSchema.ts';
import { checkTree } from '../support/engineTree.ts';

const G = 'default';
const OTHER = 'other';
const AT = '2026-12-11T00:00:00Z';
let n = 0;
const mint = (kind: string): string => `${kind}:${(++n).toString().padStart(13, '0')}`;

/** The test schema with a former-container role: an optional literal `was` on every `Entity`. */
const WITH_FORMER: SchemaSpec = {
  ...TEST_SCHEMA,
  kinds: TEST_SCHEMA.kinds.map((k) => (k.name === 'Entity' ? { ...k, fields: [...k.fields, { name: 'was', storage: 'literal' as const, cardinality: 'optional' as const }] } : k.name === 'Shelf' ? { ...k, order: [...k.order!, 'was'] } : k)),
  roles: { ...TEST_SCHEMA.roles, formerContainer: 'was' },
};

let e: Engine;
let o: Oracle;
const setup = (spec: SchemaSpec): void => { e = createEngine(spec); o = new Oracle(e.schema); };
const mk = (kind: string, graph = G): string => { const id = mint(kind); e.createNode(graph, id, kind); o.createNode(graph, id, kind); return id; };
const both = (run: (x: Engine) => void): void => { run(e); run(o); };
const same = <T>(read: (x: Engine) => T, expected: T, why: string): void => {
  assert.deepEqual(read(e), expected, `engine: ${why}`);
  assert.deepEqual(read(o), expected, `oracle: ${why}`);
};
const bothThrow = (run: (x: Engine) => void, check: (err: unknown) => boolean, why: string): void => {
  assert.throws(() => run(e), check, `engine: ${why}`);
  assert.throws(() => run(o), check, `oracle: ${why}`);
};
const snapshot = (x: Engine, ids: readonly string[]) => ({ records: ids.map((id) => x.record(G, id)), kinds: x.schema.kinds.map((k) => [...x.idsOfKind(G, k.name)].sort()) });
/** A tombstone made by listing a labelled leaf in a box and tombstoning it. */
const deadLeaf = (box: string): string => { const x = mk('Leaf'); both((s) => { s.addPair(G, x, 'label', 'kept'); s.insertItem(G, box, 'items', x); s.tombstone(G, x, AT); }); return x; };

beforeEach(() => setup(TEST_SCHEMA));

describe('revive', () => {
  test('the node is listed at the end of the host, or at the place given; its marker is cleared and its literals are as they were', () => {
    const box = mk('Box'); const a = mk('Leaf'); const b = mk('Leaf');
    both((s) => { s.insertItem(G, box, 'items', a); s.insertItem(G, box, 'items', b); });
    const x = deadLeaf(box);
    same((s) => s.first(G, x, 'retiredAt'), AT, 'a tombstone before');
    both((s) => s.revive(G, x, box));
    same((s) => s.items(G, box, 'items'), [a, b, x], 'at the end');
    same((s) => s.first(G, x, 'retiredAt'), undefined, 'the marker is cleared');
    same((s) => s.first(G, x, 'label'), 'kept', 'a literal is kept');
    same((s) => s.values(G, x, 'up'), [box], 'its container is the host');
    const y = deadLeaf(box);
    both((s) => s.revive(G, y, box, 1));
    same((s) => s.items(G, box, 'items'), [a, y, b, x], 'at the place given');
    checkTree(e, [box, a, b, x, y], 'after the revives');
  });

  test('a node into the host of another list than the one it was in, and a second revive of it is refused', () => {
    const box1 = mk('Box'); const box2 = mk('Box');
    const x = deadLeaf(box1);
    both((s) => s.revive(G, x, box2));
    same((s) => [s.items(G, box1, 'items'), s.items(G, box2, 'items')], [[], [x]], 'in the host named, not the old one');
    bothThrow((s) => s.revive(G, x, box1), refused, 'a live node');
    same((s) => s.items(G, box2, 'items'), [x], 'unchanged');
  });

  test('what the tombstone released does not come back, and the nodes of a tombstoned subtree come back one by one', () => {
    const box = mk('Box'); const inner = mk('Box'); const leaf = mk('Leaf');
    both((s) => { s.insertItem(G, box, 'items', inner); s.insertItem(G, inner, 'items', leaf); s.addPair(G, leaf, 'label', 'l'); s.tombstoneSubtree(G, inner, AT); });
    both((s) => s.revive(G, inner, box));
    same((s) => [s.items(G, inner, 'items'), s.first(G, leaf, 'retiredAt')], [[], AT], 'the child stays a tombstone and is not in the list');
    both((s) => s.revive(G, leaf, inner));
    same((s) => [s.items(G, inner, 'items'), s.first(G, leaf, 'label'), s.first(G, leaf, 'retiredAt')], [[leaf], 'l', undefined], 'revived on its own');
  });

  test('the former container is cleared when the schema assigns the role', () => {
    setup(WITH_FORMER);
    const box = mk('Box');
    const x = deadLeaf(box);
    both((s) => s.addPair(G, x, 'was', box));
    both((s) => s.revive(G, x, box));
    same((s) => s.first(G, x, 'was'), undefined, 'no former container');
    same((s) => s.items(G, box, 'items'), [x], 'listed');
  });

  test('a revived node is reached by the mark: the next sweep does not collect it', () => {
    const box = mk('Box');
    const x = deadLeaf(box);
    both((s) => s.revive(G, x, box));
    assert.deepEqual(e.sweep(G), []);
    assert.deepEqual(o.sweep(G), []);
    same((s) => s.record(G, x) !== undefined, true, 'still there');
  });

  test('each refusal changes nothing: a live node, no record, a kind with no marker, a tombstone host, no host, a host with no list, a place out of range, the same node as host', () => {
    const box = mk('Box'); const live = mk('Leaf'); const loose = mk('Loose'); const leafHost = mk('Leaf'); const deadBox = mk('Box');
    both((s) => { s.insertItem(G, box, 'items', live); s.tombstone(G, deadBox, AT); });
    const x = deadLeaf(box);
    const ghost = mint('Leaf'); const ghostBox = mint('Box');
    const ids = [box, live, loose, leafHost, deadBox, x];
    const before = [e, o].map((s) => snapshot(s, ids));
    bothThrow((s) => s.revive(G, live, box), refused, 'a live node');
    bothThrow((s) => s.revive(G, ghost, box), noNode, 'no record');
    bothThrow((s) => s.revive(G, loose, box), refused, 'a kind with no marker');
    bothThrow((s) => s.revive(G, x, deadBox), refused, 'a tombstone as host');
    bothThrow((s) => s.revive(G, x, ghostBox), noNode, 'a host with no record');
    bothThrow((s) => s.revive(G, x, leafHost), refused, 'a host whose kind has no list');
    bothThrow((s) => s.revive(G, x, loose), refused, 'a host with no marker and no list');
    bothThrow((s) => s.revive(G, x, box, 9), refused, 'a place the list does not have');
    bothThrow((s) => s.revive(G, x, box, -1), refused, 'a negative place');
    bothThrow((s) => s.revive(G, x, x), refused, 'itself as host');
    assert.deepEqual([e, o].map((s) => snapshot(s, ids)), before, 'nothing changed in either');
    assert.deepEqual(before[0], before[1], 'and the oracle agrees');
  });

  test('a host in another graph than the node is refused, by name, and nothing changes', () => {
    both((s) => s.createGraph(OTHER));
    const box = mk('Box', OTHER);
    const x = mk('Leaf');
    both((s) => s.tombstone(G, x, AT));
    const before = [e, o].map((s) => s.record(G, x));
    bothThrow((s) => s.revive(G, x, box), (err) => refused(err) && /is in the graph other, not in default/.test((err as Error).message), 'a host of another graph');
    assert.deepEqual([e, o].map((s) => s.record(G, x)), before);
    same((s) => s.items(OTHER, box, 'items'), [], 'the host list is unchanged');
  });

  test('a schema with no containment role or no tombstone role refuses', () => {
    const bare = (roles: object): Engine => createEngine({ ...TEST_SCHEMA, roles: { ...TEST_SCHEMA.roles, ...roles } as SchemaSpec['roles'] });
    const noContainment = bare({ containment: undefined, sweep: undefined });
    const id = mint('Leaf'); noContainment.createNode(G, id, 'Leaf'); noContainment.addPair(G, id, 'retiredAt', AT);
    const host = mint('Box'); noContainment.createNode(G, host, 'Box');
    assert.throws(() => noContainment.revive(G, id, host), refused);
    const noMarker = bare({ tombstone: undefined, sweep: undefined });
    const id2 = mint('Leaf'); noMarker.createNode(G, id2, 'Leaf');
    assert.throws(() => noMarker.revive(G, id2, host), refused);
  });
});
