// `reviveNode` across graphs: a block is revived in the graph it is in, so a container (the former one, or the container of the anchor) in another graph is refused by the shell with a
// message of its own, before the engine is asked, and nothing changes. A block whose container is in its own graph is revived through the same two mirrors.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from '@aperas/core/shell/db';
import { reviveNode } from '@aperas/core/shell/node';
import { idOf } from '../support/mirrorFixture.ts';

describe('reviveNode and graphs', () => {
  const make = () => {
    const db = newDb([{ graph: 'aperas.kg', directory: 'Apeiron' }, { graph: 'notes.kg', directory: 'Notes' }]);
    const block = (graph: string, base: number, title: string): string => {
      const id = idOf('BlockNode', base);
      db.engine.createNode(graph, id, 'BlockNode');
      db.engine.addPair(graph, id, 'title', title);
      db.engine.addPair(graph, id, 'type', 'paragraph');
      return id;
    };
    return { db, block };
  };

  test('a former container in another graph than the block is refused, and so is an anchor in another graph; nothing changes', () => {
    const { db, block } = make();
    const dead = block('aperas.kg', 1, 'dead');
    const home = block('notes.kg', 2, 'home');
    const anchor = block('notes.kg', 3, 'anchor');
    const child = block('notes.kg', 4, 'child');
    db.engine.insertItem('notes.kg', home, 'children', anchor);
    db.engine.insertItem('notes.kg', home, 'children', child);
    db.write.tombstone('aperas.kg', dead, '2026-12-11T00:00:00Z');
    db.engine.addPair('aperas.kg', dead, 'formerParent', home);
    const before = JSON.stringify([db.engine.record('aperas.kg', dead), db.engine.record('notes.kg', home)]);
    assert.throws(() => reviveNode(db, dead), /is in another graph than/);
    assert.throws(() => reviveNode(db, dead, anchor), /is in another graph than/);
    assert.equal(JSON.stringify([db.engine.record('aperas.kg', dead), db.engine.record('notes.kg', home)]), before, 'a refusal changes nothing');
  });

  test('a container in the graph of the block revives it', () => {
    const { db, block } = make();
    const home = block('notes.kg', 12, 'home');
    const gone = block('notes.kg', 13, 'gone');
    db.engine.insertItem('notes.kg', home, 'children', gone);
    db.write.tombstone('notes.kg', gone, '2026-12-11T00:00:00Z');
    db.engine.addPair('notes.kg', gone, 'formerParent', home);
    assert.equal(reviveNode(db, gone).parent, home);
    assert.deepEqual(db.engine.values('notes.kg', home, 'children'), [gone]);
    assert.equal(db.engine.first('notes.kg', gone, 'tombstonedAt'), undefined);
    assert.equal(db.engine.first('notes.kg', gone, 'formerParent'), undefined);
  });
});
