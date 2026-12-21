// A move of a block to a host in another graph (`aperas insert <block> --after <anchor>`, `placeUnder` of the shell): the block and everything beneath it and embedded in it move
// to the graph of the host with their ids, so the record is in the target's mirror file and gone from the source's, a reload and the link check are clean, links by id into the
// moved nodes from both graphs and from the threads graph still resolve, the target graph loads alone with the moved text, and the moved top block has the `parent` of its new host.
// A second case holds two content graphs that link to each other by id, closes the handle the way a reload does (`closeDb`) and reads what stays undropped.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '@aperas/core/apeironNgn/engine';
import { APERAS_SCHEMA } from '@aperas/core/shell/aperasSchema';
import { newDb, openDb, closeDb, type Db } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { loadMirror } from '@aperas/core/shell/mirrorLoad';
import { checkLinkIntegrity, findingCount } from '@aperas/core/shell/linkIntegrity';
import { createNode, wrap, type BlockNode, type ApeironNode } from '@aperas/core/shell/node';
import { generateNodeId } from '@aperas/core/snowflake';
import { runInsert } from '../../kgInsert';
import { runBacklinks } from '../../kgBacklinks';

const MAIN = 'main.test';
const CONCEPTS = 'concepts.test';
const mk = (db: Db, graph: string, kind: string, extra: { under?: string }, fields: { title: string; type?: string; text?: string }): string => {
  const id = `${kind}:${generateNodeId()}`;
  const node = createNode(db, id, { graph, ...extra }) as unknown as BlockNode;
  node.type = (fields.type ?? 'paragraph') as never; node.title = fields.title; if (fields.text !== undefined) node.text = fields.text; node.children = [];
  return id;
};
const link = (db: Db, from: string, to: string): void => {
  const owner = wrap(db, from) as unknown as BlockNode;
  owner.links = [owner.mintWikilink(to, [0])] as unknown as ApeironNode[];
};
const put = (db: Db, parent: string, child: string): void => db.write.insertItem(db.engine.graphOf(parent)!, parent, 'children', child);
const idsIn = (path: string): string[] => [...readFileSync(path, 'utf8').matchAll(/^ {4}"@id": "([^"]+)"/gm)].map((m) => m[1]!);
const TWO = [{ graph: MAIN, directory: 'Apeiron' }, { graph: CONCEPTS, directory: 'Concepts' }];

describe('a move of a block to another graph', () => {
  let root = '';
  before(() => { root = mkdtempSync(join(tmpdir(), 'aperas-xmove-')); });
  after(() => rmSync(root, { recursive: true, force: true }));

  test('carries the record: the target file holds it and the source file does not; a reload and the link check are clean; links resolve; the target loads alone', () => {
    const db = newDb(TWO);
    const art = mk(db, MAIN, 'ArtifactNode', {}, { title: 'Gamma', type: 'artifact' });
    const gamma = mk(db, MAIN, 'BlockNode', { under: art }, { title: 'Gamma', type: 'heading' });
    const sub = mk(db, MAIN, 'BlockNode', { under: gamma }, { title: 'Sub', type: 'heading' });
    const para = mk(db, MAIN, 'BlockNode', { under: sub }, { title: 'Para', text: 'Moved text.' });
    const other = mk(db, MAIN, 'BlockNode', { under: art }, { title: 'Other', text: 'Stays.' });
    const cart = mk(db, CONCEPTS, 'ArtifactNode', {}, { title: 'Concepts', type: 'artifact' });
    const concepts = mk(db, CONCEPTS, 'BlockNode', { under: cart }, { title: 'Concepts', type: 'heading' });
    const one = mk(db, CONCEPTS, 'BlockNode', { under: concepts }, { title: 'One', type: 'heading' });
    const fromConcepts = mk(db, CONCEPTS, 'BlockNode', { under: one }, { title: 'FromConcepts', text: 'points at sub' });
    const tart = mk(db, db.threadsGraph, 'ArtifactNode', {}, { title: 'thread', type: 'artifact' });
    const fromThread = mk(db, db.threadsGraph, 'BlockNode', { under: tart }, { title: 'FromThread', text: 'points at sub' });
    for (const [parent, child] of [[art, gamma], [gamma, sub], [sub, para], [art, other], [cart, concepts], [concepts, one], [one, fromConcepts], [tart, fromThread]] as const) put(db, parent, child);
    link(db, other, sub); link(db, fromConcepts, sub); link(db, fromThread, sub); link(db, para, other); // para links out of the moved subtree, other links in
    assert.equal(findingCount(checkLinkIntegrity(db) as never), 0, 'the baseline is clean');

    const moved = runInsert(db, { path: sub, after: one });
    assert.equal(moved.mode, 'moved');
    for (const id of [sub, para]) {
      assert.equal(db.engine.exists(MAIN, id), false, `${id} is gone from the source graph`);
      assert.equal(db.engine.exists(CONCEPTS, id), true, `${id} is in the target graph`);
    }
    assert.equal((wrap(db, sub) as unknown as BlockNode).parent?.id, concepts, 'the top block has the parent of its new host');
    assert.deepEqual(db.engine.values(CONCEPTS, sub, 'parent'), [concepts], 'the target graph reads it as the parent too');
    assert.equal(db.engine.values(MAIN, gamma, 'children').includes(sub), false, 'the old host lost it');
    assert.ok(db.changed.has(MAIN) && db.changed.has(CONCEPTS), 'both graphs are written');
    assert.deepEqual([...db.receiving], [CONCEPTS], 'the target is the graph that receives, which a flush writes before the source');

    // The mirror files: the record in the target's file and not in the source's.
    const dir = join(root, 'a');
    mkdirSync(dir, { recursive: true });
    dumpMirror(db.engine, dir, db.mapping);
    const mainFile = idsIn(join(dir, 'Apeiron', 'BlockNode.jsonld'));
    const conceptsFile = idsIn(join(dir, 'Concepts', 'BlockNode.jsonld'));
    for (const id of [sub, para]) {
      assert.ok(!mainFile.includes(id), `${id} is not in the source's BlockNode.jsonld`);
      assert.ok(conceptsFile.includes(id), `${id} is in the target's BlockNode.jsonld`);
    }
    assert.ok(mainFile.includes(other) && mainFile.includes(gamma), 'what did not move stays in the source file');

    // A reload: clean, links resolve from both graphs and the threads graph.
    const reloaded = openDb(dir, db.settings);
    assert.deepEqual(reloaded.load.errors, [], 'no load error');
    assert.deepEqual(reloaded.load.rejected, [], 'no repeated id');
    assert.deepEqual(reloaded.load.dangling, [], 'nothing dangles');
    assert.equal(findingCount(checkLinkIntegrity(reloaded.db) as never), 0, 'check-links is clean after the reload');
    const owners = runBacklinks(reloaded.db, sub, false).map((b) => b.ownerId).sort();
    assert.deepEqual(owners, [other, fromConcepts, fromThread].sort(), 'links by id from the source graph, the target graph and the threads graph');
    assert.equal(runBacklinks(reloaded.db, other, false).some((b) => b.ownerId === para), true, 'the link out of the moved subtree still points home');
    assert.equal((wrap(reloaded.db, sub) as unknown as BlockNode).parent?.id, concepts, 'the parent after the reload');
    closeDb(reloaded.db);

    // The target graph alone: its file holds the moved text and the moved block's parent.
    const engine = createEngine(APERAS_SCHEMA);
    const alone = loadMirror(engine, dir, db.mapping.filter((m) => m.graph === CONCEPTS));
    assert.deepEqual(alone.errors, [], 'the target loads alone without an error');
    assert.equal(engine.first(CONCEPTS, para, 'text'), 'Moved text.', 'the moved text is there');
    assert.equal(engine.first(CONCEPTS, sub, 'parent'), concepts, 'the moved top block has its new host as parent');
  });

  test('two content graphs that link to each other by id are closed together by closeDb', () => {
    const db = newDb(TWO);
    const aart = mk(db, MAIN, 'ArtifactNode', {}, { title: 'A', type: 'artifact' });
    const a = mk(db, MAIN, 'BlockNode', { under: aart }, { title: 'a', text: 'a' });
    const bart = mk(db, CONCEPTS, 'ArtifactNode', {}, { title: 'B', type: 'artifact' });
    const b = mk(db, CONCEPTS, 'BlockNode', { under: bart }, { title: 'b', text: 'b' });
    put(db, aart, a); put(db, bart, b);
    link(db, a, b); link(db, b, a);
    const dir = join(root, 'b');
    mkdirSync(dir, { recursive: true });
    dumpMirror(db.engine, dir, db.mapping);
    const reloaded = openDb(dir, db.settings);
    assert.deepEqual(reloaded.load.errors, []);
    assert.deepEqual(reloaded.load.dangling, []);
    const dropped = closeDb(reloaded.db);
    assert.deepEqual([...dropped].sort(), [...reloaded.db.graphs].sort(), `every graph was dropped; dropped: ${dropped.join(', ')}`);
  });
});
