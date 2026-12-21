// The parent rule for a repeated id under the start-anyway option (design/core.md, "A repeated `@id` at load"; `keepByParent` of `loadMirror`): an id carried by two documents keeps the copy whose `parent` names a container
// that lists it and drops the other, which `skippedDocuments` gives for the side file; the state a crash between the two writes of a move across graphs leaves (the record in both files, each under its own container) is
// told apart by the file modified last, the graph that received the record. No copy that fits, copies that cannot be told apart, and a load without the option leave the id rejected on every copy, and a mirror that holds no
// repeated id loads the same with the option and without it.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '@aperas/core/apeironNgn/engine';
import { APERAS_SCHEMA } from '@aperas/core/shell/aperasSchema';
import { newDb, openDb, closeDb, type Db } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { loadMirror, skippedDocuments } from '@aperas/core/shell/mirrorLoad';
import { createNode, wrap, type BlockNode } from '@aperas/core/shell/node';
import { generateNodeId } from '@aperas/core/snowflake';
import { runInsert } from '../../kgInsert';

const MAIN = 'main.test';
const CONCEPTS = 'concepts.test';
const TWO = [{ graph: MAIN, directory: 'Apeiron' }, { graph: CONCEPTS, directory: 'Concepts' }];
const mk = (db: Db, graph: string, kind: string, under: string | undefined, title: string, type = 'paragraph'): string => {
  const id = `${kind}:${generateNodeId()}`;
  const node = createNode(db, id, { graph, ...(under === undefined ? {} : { under }) }) as unknown as BlockNode;
  node.type = type as never; node.title = title; node.text = title; node.children = [];
  db.write.insertItem(graph, under ?? id, 'children', under === undefined ? id : id);
  return id;
};

describe('a repeated id under the parent rule', () => {
  let root = '';
  let before = '';
  let after = '';
  let db: Db;
  let moved = '';
  let sub = '';
  let stays = '';
  let host = '';
  let top = '';
  let below = '';
  let art = '';
  const file = (dir: string, graph: string): string => join(dir, graph === MAIN ? 'Apeiron' : 'Concepts', 'BlockNode.jsonld');
  const stamp = (path: string, seconds: number): void => utimesSync(path, seconds, seconds);
  const docs = (path: string): Array<Record<string, unknown>> => JSON.parse(readFileSync(path, 'utf8')) as Array<Record<string, unknown>>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aperas-repeat-'));
    db = newDb(TWO);
    art = `ArtifactNode:${generateNodeId()}`;
    createNode(db, art, { graph: MAIN }); (wrap(db, art) as unknown as BlockNode).title = 'A'; (wrap(db, art) as unknown as BlockNode).children = [];
    const cart = `ArtifactNode:${generateNodeId()}`;
    createNode(db, cart, { graph: CONCEPTS }); (wrap(db, cart) as unknown as BlockNode).title = 'C'; (wrap(db, cart) as unknown as BlockNode).children = [];
    const old = mk(db, MAIN, 'BlockNode', art, 'Old host', 'heading');
    moved = mk(db, MAIN, 'BlockNode', old, 'Moved');
    sub = mk(db, MAIN, 'BlockNode', moved, 'Under moved');
    stays = mk(db, MAIN, 'BlockNode', art, 'Stays');
    host = mk(db, CONCEPTS, 'BlockNode', cart, 'New host', 'heading');
    top = mk(db, MAIN, 'BlockNode', art, 'Top of the artifact', 'heading'); // its old container is an ArtifactNode, as in the state S3
    below = mk(db, MAIN, 'BlockNode', top, 'Under the top');
    for (const [p, c, g] of [[art, old, MAIN], [old, moved, MAIN], [moved, sub, MAIN], [art, stays, MAIN], [art, top, MAIN], [top, below, MAIN], [cart, host, CONCEPTS]] as const) if (!db.engine.values(g, p, 'children').includes(c)) db.write.insertItem(g, p, 'children', c);
    before = join(root, 'before');
    after = join(root, 'after');
    for (const d of [before, after]) mkdirSync(d, { recursive: true });
    dumpMirror(db.engine, before, db.mapping);
    runInsert(db, { path: moved, after: host }); // the subtree goes to the graph of the host
    dumpMirror(db.engine, after, db.mapping);
    // the state a crash between the two writes leaves: the target's files as written, the source's as it was
    cpSync(join(after, 'Concepts'), join(before, 'Concepts'), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const load = (keepByParent: boolean) => { const engine = createEngine(APERAS_SCHEMA); return { engine, result: loadMirror(engine, before, db.mapping, { keepByParent }) }; };
  const carriers = (id: string): number => [MAIN, CONCEPTS].filter((g) => docs(file(before, g)).some((d) => d['@id'] === id)).length;

  test('the crash state carries the moved ids in both files', () => {
    assert.equal(carriers(moved), 2);
    assert.equal(carriers(sub), 2);
    assert.equal(carriers(stays), 1);
  });

  test('without the option every copy is rejected', () => {
    const { result } = load(false);
    assert.deepEqual(result.rejected.map((r) => r.id).sort(), [moved, sub].sort());
    assert.deepEqual(result.resolved, []);
  });

  test('with the option the copy in the file modified last is kept and the other goes to the side file, whole subtree', () => {
    stamp(file(before, MAIN), 1_000);
    stamp(file(before, CONCEPTS), 2_000);
    const { engine, result } = load(true);
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.resolved.map((r) => r.id).sort(), [moved, sub].sort());
    assert.ok(result.resolved.every((r) => r.kept === file(before, CONCEPTS) && r.dropped.length === 1 && r.dropped[0] === file(before, MAIN)));
    assert.equal(engine.exists(CONCEPTS, moved), true, 'the target keeps it');
    assert.equal(engine.exists(MAIN, moved), false, 'the source copy is not in memory');
    assert.equal(engine.first(CONCEPTS, moved, 'parent'), engine.first(CONCEPTS, host, 'parent'), 'under the container of the anchor it was put after');
    assert.equal(engine.first(CONCEPTS, sub, 'parent'), moved);
    const skipped = skippedDocuments(before, db.mapping, result);
    assert.deepEqual(skipped.map((s) => s.file), [file(before, MAIN)], 'only the file whose copy was dropped');
    assert.deepEqual(skipped[0]!.documents.map((d) => (d as { '@id': string })['@id']).sort(), [moved, sub].sort(), 'the side file holds the dropped copies and nothing else');
    assert.equal(result.warnings.some((w) => w.includes(moved) && w.includes('is kept')), true);
  });

  test('the file modified last decides, whichever graph it is', () => {
    stamp(file(before, MAIN), 2_000);
    stamp(file(before, CONCEPTS), 1_000);
    const { engine, result } = load(true);
    assert.deepEqual(result.resolved.map((r) => r.id).sort(), [moved, sub].sort());
    assert.equal(engine.exists(MAIN, moved), true);
    assert.equal(engine.exists(CONCEPTS, moved), false);
  });

  test('copies that fit and were modified at one time stay rejected on both', () => {
    stamp(file(before, MAIN), 1_500);
    stamp(file(before, CONCEPTS), 1_500);
    const { result } = load(true);
    assert.deepEqual(result.rejected.map((r) => r.id).sort(), [moved, sub].sort());
    assert.deepEqual(result.resolved, []);
  });

  test('a copy whose parent lists it is kept over a copy whose parent does not, whatever the files say', () => {
    stamp(file(before, MAIN), 1_000);
    stamp(file(before, CONCEPTS), 2_000);
    const stale = docs(file(before, CONCEPTS));
    const top = stale.find((d) => d['@id'] === moved)!;
    top['parent'] = stays; // the target's copy now names a container that does not list it
    for (const d of stale) if (Array.isArray(d['children'])) d['children'] = (d['children'] as string[]).filter((c) => c !== moved);
    writeFileSync(file(before, CONCEPTS), JSON.stringify(stale, null, 2) + '\n');
    stamp(file(before, CONCEPTS), 2_000);
    const { engine, result } = load(true);
    assert.deepEqual(result.resolved.filter((r) => r.id === moved).map((r) => r.kept), [file(before, MAIN)]);
    assert.equal(engine.exists(MAIN, moved), true, 'the copy that fits is the source');
    assert.equal(engine.exists(CONCEPTS, moved), false);
  });

  test('no copy that fits leaves the id rejected on both', () => {
    for (const g of [MAIN, CONCEPTS]) {
      const all = docs(file(before, g));
      for (const d of all) {
        if (d['@id'] === moved) d['parent'] = 'BlockNode:00000000000NOWHERE';
        if (Array.isArray(d['children'])) d['children'] = (d['children'] as string[]).filter((c) => c !== moved);
      }
      writeFileSync(file(before, g), JSON.stringify(all, null, 2) + '\n');
    }
    stamp(file(before, MAIN), 1_000);
    stamp(file(before, CONCEPTS), 2_000);
    const { result } = load(true);
    assert.equal(result.rejected.some((r) => r.id === moved), true);
    assert.equal(result.resolved.some((r) => r.id === moved), false);
  });

  test('a descendant follows its top block, and the file times that disagree with it do not split the subtree (S3)', () => {
    // The state S3: the target's files whole, and the source's file of containers written (the top block is no longer listed by the artifact it left) with its file of blocks not.
    const later = join(root, 'later');
    mkdirSync(later);
    runInsert(db, { path: top, after: host });
    dumpMirror(db.engine, later, db.mapping);
    cpSync(join(later, 'Concepts'), join(before, 'Concepts'), { recursive: true });
    cpSync(join(later, 'Apeiron', 'ArtifactNode.jsonld'), join(before, 'Apeiron', 'ArtifactNode.jsonld'));
    stamp(file(before, MAIN), 2_000); // the source's file of blocks is the newer one
    stamp(file(before, CONCEPTS), 1_000);
    assert.equal(carriers(top), 2);
    assert.equal(carriers(below), 2);
    const { engine, result } = load(true);
    assert.deepEqual(result.rejected, []);
    assert.equal(engine.exists(CONCEPTS, top), true, 'the top block is kept where only its copy fits, whatever the times say');
    assert.equal(engine.exists(MAIN, top), false);
    assert.equal(engine.exists(CONCEPTS, below), true, 'the descendant is kept from the same graph as its top block');
    assert.equal(engine.exists(MAIN, below), false, 'the subtree is not split between two graphs');
    assert.equal(engine.first(CONCEPTS, below, 'parent'), top);
    assert.equal(result.resolved.find((r) => r.id === below)!.kept, file(before, CONCEPTS));
    // The top block of the other move (the state S2) is chosen by the file time alone, the source's: that move is undone, and its descendant follows it.
    assert.equal(engine.exists(MAIN, moved), true);
    assert.equal(engine.exists(MAIN, sub), true);
    assert.equal(engine.exists(CONCEPTS, sub), false);
    const skipped = skippedDocuments(before, db.mapping, result);
    const dropped = (graph: string): string[] => (skipped.find((f) => f.file === file(before, graph))?.documents ?? []).map((d) => (d as { '@id': string })['@id']).sort();
    assert.deepEqual(dropped(MAIN), [top, below].sort(), 'the side file of the source holds the moved subtree');
    assert.deepEqual(dropped(CONCEPTS), [moved, sub].sort(), 'the side file of the receiver holds the other subtree');
  });

  test('a descendant is left to the strict rule when its top block is', () => {
    stamp(file(before, MAIN), 1_500);
    stamp(file(before, CONCEPTS), 1_500);
    const { result } = load(true);
    assert.deepEqual(result.rejected.map((r) => r.id).sort(), [moved, sub].sort(), 'equal times: the top block and its descendant are both rejected');
    assert.deepEqual(result.resolved, []);
  });

  test('one warning for each top block names the id and the count beneath it, and says the move is undone when the time chose the source\'s copy', () => {
    stamp(file(before, MAIN), 2_000);
    stamp(file(before, CONCEPTS), 1_000);
    const undone = load(true).result.warnings.filter((w) => w.includes(moved) && w.includes('is kept'));
    assert.equal(undone.length, 1, 'one warning for the subtree, none for its descendant');
    assert.match(undone[0]!, /1 block\(s\) beneath it are kept from the same file/);
    assert.match(undone[0]!, /file time alone chose/);
    assert.match(undone[0]!, /the move to the other graph is undone/);
    assert.equal(load(true).result.warnings.some((w) => w.includes(`id ${sub} `)), false, 'no warning of its own for the descendant');
  });

  test('a copy chosen by the parent alone carries no word of an undone move', () => {
    stamp(file(before, MAIN), 1_000);
    stamp(file(before, CONCEPTS), 2_000);
    const stale = docs(file(before, CONCEPTS));
    const topCopy = stale.find((d) => d['@id'] === moved)!;
    topCopy['parent'] = stays;
    for (const d of stale) if (Array.isArray(d['children'])) d['children'] = (d['children'] as string[]).filter((c) => c !== moved);
    writeFileSync(file(before, CONCEPTS), JSON.stringify(stale, null, 2) + '\n');
    stamp(file(before, CONCEPTS), 2_000);
    const warning = load(true).result.warnings.find((w) => w.includes(moved) && w.includes('is kept'))!;
    assert.doesNotMatch(warning, /undone/);
  });

  test('a mirror that holds no repeated id loads the same with the option and without it', () => {
    const plain = join(root, 'plain');
    mkdirSync(plain);
    cpSync(after, plain, { recursive: true });
    const a = openDb(plain, db.settings);
    const b = openDb(plain, db.settings, undefined, { keepByParent: true });
    assert.deepEqual(b.load.resolved, []);
    assert.deepEqual(b.load.rejected, a.load.rejected);
    assert.equal(b.load.documents, a.load.documents);
    assert.deepEqual(b.load.warnings, a.load.warnings);
    closeDb(a.db); closeDb(b.db);
  });
});
