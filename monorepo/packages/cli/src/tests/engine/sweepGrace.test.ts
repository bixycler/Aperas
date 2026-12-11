// The grace window of the sweep: `sweep(graph, olderThan)` deletes an unreached tombstone only when its marker stamp is less than `olderThan` (by the order of the stamps themselves, as text);
// one that is kept is not marked and stays for a later sweep, and the mark is the same. Each case is given to the engine and the oracle. Without `olderThan` the sweep is the one of `sweep.test.ts`.
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '@aperas/core/apeironNgn/engine';
import type { Engine } from '@aperas/core/apeironNgn/interface';
import { Oracle } from '../support/oracle.ts';
import { TEST_SCHEMA } from '../support/engineSchema.ts';

const G = 'default';
const OLD = '2026-12-09T00:00:00.000Z';
const YOUNG = '2026-12-11T12:00:00.000Z';
const CUTOFF = '2026-12-10T12:00:00.000Z';
let n = 0;
const mint = (kind: string): string => `${kind}:${(++n).toString().padStart(13, '0')}`;
let e: Engine;
let o: Oracle;
const both = (run: (x: Engine) => void): void => { run(e); run(o); };
const mk = (kind: string): string => { const id = mint(kind); both((x) => x.createNode(G, id, kind)); return id; };
const dead = (at: string): string => { const id = mk('Leaf'); both((x) => x.tombstone(G, id, at)); return id; };
const sweep = (olderThan?: string): string[] => {
  const got = e.sweep(G, olderThan);
  assert.deepEqual(o.sweep(G, olderThan), got, 'the oracle gave other ids');
  return got;
};
const there = (id: string): [boolean, boolean] => [e.record(G, id) !== undefined, o.record(G, id) !== undefined];

beforeEach(() => { e = createEngine(TEST_SCHEMA); o = new Oracle(e.schema); });

describe('sweep with a grace window', () => {
  test('a tombstone past the cutoff is deleted and one inside it is kept, and the kept one goes in a later sweep once it is old enough', () => {
    const old = dead(OLD); const young = dead(YOUNG);
    assert.deepEqual(sweep(CUTOFF), [old]);
    assert.deepEqual([there(old), there(young)], [[false, false], [true, true]]);
    assert.deepEqual(sweep(CUTOFF), [], 'nothing more at the same cutoff');
    assert.deepEqual(sweep('2026-12-12T00:00:00.000Z'), [young]);
  });

  test('a stamp equal to the cutoff is kept: only a stamp less than it is old enough', () => {
    const at = dead(CUTOFF);
    assert.deepEqual(sweep(CUTOFF), []);
    assert.deepEqual(there(at), [true, true]);
  });

  test('with no cutoff every unreached tombstone goes, whatever its stamp; a cutoff past every stamp does the same', () => {
    const a = dead(OLD); const b = dead(YOUNG);
    assert.deepEqual(sweep(), [a, b].sort());
    const c = dead(YOUNG);
    assert.deepEqual(sweep('2999-01-01T00:00:00.000Z'), [c]);
  });

  test('a live node is never swept, and a tombstone that a live node reaches stays, old or not', () => {
    const live = mk('Leaf'); const box = mk('Box'); const held = dead(OLD);
    both((x) => x.insertItem(G, box, 'items', live));
    both((x) => x.insertItem(G, box, 'items', held));
    assert.deepEqual(sweep(CUTOFF), []);
    assert.deepEqual([there(live), there(held)], [[true, true], [true, true]]);
  });
});
