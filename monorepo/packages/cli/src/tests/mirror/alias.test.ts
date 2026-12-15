// The alias `.threads` of the address of a thread document (design/packaging.md, "The address of a thread document"; planning/core.md, Batch 17 step 3b, coder turn B2a), in process on a handle of a scratch project:
// `.threads/coder.md`, `aperas://threads.<projectId>/coder.md` and `aperas://<default id>/.threads/coder.md` mean one node of the threads graph, whose stored path is `coder.md` and which may share that path
// with a document of the default graph without colliding; the shell prints the address of a node of the threads graph with the prefix added; the threads graph has a root folder of its own, `.threads` reads it, and the
// root folder of the default graph holds no entry for it; `project` writes the projection of the threads graph, beside the config, and not under `artifacts/`; a sweep compares each graph with the artifacts root of its own;
// `closeDb` drops every graph. The same recipes against the real service are in `commands/init.test.ts` and `service/flush.test.ts`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aliasedPath, graphPathOf, graphPathOfAddress, threadsAliasRest, treeAddressOf } from '@aperas/core/shell/address';
import { closeDb, isThreadScoped } from '@aperas/core/shell/db';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { derivedPathOrNull } from '@aperas/core/shell/artifacts';
import { resolveDeepPathDetail } from '@aperas/core/shell/resolveCreate';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { ingestFolderTree } from '@aperas/core/shell/folders';
import { wrap, type FolderNode, type TreeNode } from '@aperas/core/shell/node';
import { runIngest } from '../../kgIngest';
import { runPath, runPathAddress } from '../../kgPath';
import { runProject } from '../../kgProject';
import { runShow } from '../../kgShow';
import { runTrack, runReverseTrack } from '../../kgTrack';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { ingestThreadDocument, projectToDisk, writeArtifact } from '../support/commandsCorpus.ts';
import { runTreeText } from '../support/cliText.ts';

describe('the alias .threads on input', () => {
  test('is `.threads` or a path under `.threads/`, from the root of the tree, with the prefix removed', () => {
    const cases: Array<[string, string]> = [['.threads', ''], ['.threads/', ''], ['.threads/coder.md', 'coder.md'], ['.threads/deep/er/x.md', 'deep/er/x.md'], ['./.threads/coder.md', 'coder.md'], ['.threads\\coder.md', 'coder.md']];
    for (const [path, rest] of cases) assert.equal(threadsAliasRest(path), rest, path);
  });

  test('is not a path with `.threads` inside a name, or deeper in the tree', () => {
    for (const path of ['a.threads', '.threadsx', '.threadsx/coder.md', 'threads', 'threads/coder.md', 'docs/.threads', 'docs/.threads/x.md', 'a.threads/x.md', '', '.', 'design/core.md', '.thread/x.md']) assert.equal(threadsAliasRest(path), null, path);
  });
});

describe('one thread document and one document of the default graph, both at the path coder.md', () => {
  let fx: FixtureStore;
  let thread = '';
  let plain = '';
  const db = (): FixtureStore['store'] => fx.store;
  const THREADS = (): string => fx.store.threadsGraph;
  before(() => {
    fx = makeFixtureStore('alias_demo');
    writeArtifact(fx, 'coder.md', '# Plain coder\n\nA document of the default graph.\n');
    runIngest(fx.store, ['coder.md'], true, false);
    plain = fx.store.maps.liveAtPath('coder.md', { kind: 'ArtifactNode' })!;
    thread = ingestThreadDocument(fx, 'coder.md', '# Coder thread\n\n## Turn 1\n\nA turn.\n');
  });
  after(() => fx.cleanup());

  test('the three forms of the address mean the one node of the threads graph, with the path coder.md; the plain path means the default graph\'s', () => {
    assert.notEqual(thread, plain);
    assert.equal(THREADS(), 'threads.scratch.test');
    for (const ref of ['.threads/coder.md', './.threads/coder.md', '/.threads/coder.md', 'aperas://threads.scratch.test/coder.md', 'aperas://tree/.threads/coder.md']) {
      assert.equal(resolveDeepPath(db(), ref), thread, ref);
      assert.equal(resolveDeepPathDetail(db(), ref)?.id, thread, `${ref} (the resolver that can create)`);
    }
    for (const ref of ['coder.md', 'aperas://tree/coder.md', '/coder.md']) assert.equal(resolveDeepPath(db(), ref), plain, ref);
    assert.equal(derivedPathOrNull(db(), thread), 'coder.md', 'the path of the threads graph has no prefix');
    assert.equal(derivedPathOrNull(db(), plain), 'coder.md');
    assert.deepEqual(db().maps.duplicates(), [], 'and the same path in the two graphs is no duplicate');
    assert.deepEqual([db().engine.graphOf(thread), db().engine.graphOf(plain)], [THREADS(), 'tree']);
    assert.equal(isThreadScoped(db(), thread), true);
    assert.equal(isThreadScoped(db(), plain), false);
  });

  /** The second heading of the thread document, `## Turn 1`, under its root heading. */
  const turnOf = (): string => (wrap(db(), thread) as unknown as TreeNode).treeChildren[0]!.treeChildren[0]!.id;

  test('a heading of a thread is reached through the alias, by its path and by a path relative to it', () => {
    const turn = turnOf();
    const inside = runPath(db(), turn); // the path inside the threads graph: `coder.md/<slug of the root heading>/<slug of the heading>`
    assert.ok(inside.startsWith('coder.md/'), inside);
    assert.equal(resolveDeepPath(db(), `.threads/${inside}`), turn);
    assert.equal(resolveDeepPath(db(), inside.slice('coder.md/'.length), { base: '.threads/coder.md' }), turn);
    assert.equal(resolveDeepPath(db(), `aperas://threads.scratch.test/${inside}`), turn);
    assert.equal(resolveDeepPath(db(), `.threads/${inside}/../..`), thread, 'a `..` from a node of the threads graph stays in its graph');
  });

  test('the printed address has the prefix, and what is printed is read back: the breadcrumbs, the path op, and the address of a node of the default graph is as it was', () => {
    const turn = turnOf();
    const inside = runPath(db(), turn);
    assert.equal(runPathAddress(db(), thread).address, 'aperas://tree/.threads/coder.md');
    assert.equal(runPathAddress(db(), turn).address, `aperas://tree/.threads/${inside}`);
    assert.equal(runPathAddress(db(), plain).address, 'aperas://tree/coder.md');
    for (const id of [thread, turn, plain]) assert.equal(resolveDeepPath(db(), runPathAddress(db(), id).address), id, `${id} is found again by the address printed for it`);
    const lines = runTreeText(db(), { pathArg: '.threads/coder.md', noHolders: false, showTombstoned: false });
    assert.equal(lines[0], 'aperas://tree/.threads/coder.md');
    assert.equal(treeAddressOf(db(), '.', fx.store.maps.liveAtPath('.', { graph: THREADS() })), 'aperas://tree/.threads');
    assert.equal((wrap(db(), turn) as unknown as TreeNode).toDisplayPath(), `.threads/${inside}`);
    assert.equal((wrap(db(), plain) as unknown as TreeNode).toDisplayPath(), 'coder.md');
    assert.equal(aliasedPath(db(), THREADS(), '.'), '.threads');
  });

  test('the threads graph has a root folder of its own, which `.threads` reads, and the root folder of the default graph holds no entry for it', () => {
    ingestFolderTree(db());
    const root = resolveDeepPath(db(), '.threads')!;
    assert.ok(root.startsWith('FolderNode:'));
    assert.equal(db().engine.graphOf(root), THREADS());
    assert.equal(derivedPathOrNull(db(), root), '.');
    assert.deepEqual((wrap(db(), root) as unknown as FolderNode).treeChildren.map((c) => c.id), [thread]);
    const mainRoot = resolveDeepPath(db(), '.')!;
    assert.notEqual(mainRoot, root);
    assert.equal(db().engine.graphOf(mainRoot), 'tree');
    const children = (wrap(db(), mainRoot) as unknown as FolderNode).treeChildren.map((c) => c.id);
    assert.equal(children.includes(root), false, 'no `.threads` folder in the default graph');
    assert.equal(children.includes(plain), true);
    assert.equal(runShow(db(), mainRoot).children && (runShow(db(), mainRoot).children as string[]).some((c) => db().engine.graphOf(c) !== 'tree'), false, 'and nothing the default graph\'s root lists is in another graph');
  });

  test('a holder chain made under the alias is made in the threads graph, under its root', () => {
    const made = resolveDeepPathDetail(db(), '.threads/more/notes.md', { createHolder: true })!;
    assert.deepEqual(made.trace.map((t) => [t.kind, t.title, t.created]), [['FolderNode', 'more', true], ['ArtifactNode', 'notes.md', true]]);
    for (const t of made.trace) assert.equal(db().engine.graphOf(t.id), THREADS(), t.id);
    assert.equal(db().maps.liveAtPath('more/notes.md', { graph: THREADS(), kind: 'ArtifactNode' }), made.id);
    assert.equal(db().maps.liveAtPath('more/notes.md'), undefined, 'and not in the default graph');
  });

  test('project writes the projection of the threads graph and of the default graph each into its own root', () => {
    const threadResult = projectToDisk(fx, '.threads/coder.md', true);
    assert.equal(threadResult.targetFile, join(fx.threadsArtifacts, 'coder.md'));
    assert.match(readFileSync(join(fx.threadsArtifacts, 'coder.md'), 'utf-8'), /^# Coder thread/);
    const plainResult = projectToDisk(fx, 'coder.md', true);
    assert.equal(plainResult.targetFile, join(fx.artifactsRoot, 'coder.md'));
    assert.match(readFileSync(join(fx.artifactsRoot, 'coder.md'), 'utf-8'), /^# Plain coder/);
    assert.equal(existsSync(join(fx.artifactsRoot, '.threads')), false, 'nothing under artifacts/.threads');
    assert.equal(runProject(db(), 'aperas://threads.scratch.test/coder.md', true).targetFile, join(fx.threadsArtifacts, 'coder.md'));
    assert.equal(runProject(db(), 'aperas://tree/.threads/coder.md', true).targetFile, join(fx.threadsArtifacts, 'coder.md'));
  });

  test('the sweeps compare each graph with its own root: a forced track and an ingest of the whole tree leave the other graph\'s nodes alone, and the reverse track names both', () => {
    const result = runTrack(db(), [], true);
    assert.deepEqual([result.removed, result.pendingRemovals ?? []], [0, []]);
    runIngest(db(), [], true, true);
    for (const id of [thread, plain]) assert.equal((wrap(db(), id) as unknown as TreeNode).tombstonedAt, undefined, `${id} is live`);
    assert.equal(db().maps.liveAtPath('coder.md', { graph: THREADS() }), thread);
    assert.equal(db().maps.liveAtPath('coder.md'), plain);
    const reverse = runReverseTrack(db());
    const listed = [...reverse.neverProjected, ...reverse.changed].map((e) => e.path);
    assert.ok(!listed.includes('.threads/coder.md') && !listed.includes('coder.md'), `both were projected: ${listed.join(', ')}`);
    assert.ok(listed.includes('.threads/more/notes.md') || listed.includes('.threads/more'), `a thread path is named with the alias: ${listed.join(', ')}`);
    assert.equal(runTrack(db(), ['.threads/coder.md']).skippedCount, 1, 'an explicit thread path is tracked in the threads graph: unchanged');
  });

  test('the check-links sweep covers the default graph and the threads graph, and a link from a thread to a document of the default graph is by id', () => {
    const report = checkLinkIntegrity(db());
    assert.deepEqual(report.discrepancies, []);
    assert.equal(report.totalLiveBlocks, 3, 'the live blocks of both graphs: two of the thread, one of the plain document (a paragraph is the text of its heading)');
  });

  test('graphPathOf and graphPathOfAddress say the graph and the path inside it; the views graph has no paths', () => {
    assert.deepEqual(graphPathOf(db(), '.threads/coder.md'), { graph: THREADS(), path: 'coder.md' });
    assert.deepEqual(graphPathOf(db(), 'coder.md'), { graph: 'tree', path: 'coder.md' });
    assert.deepEqual(graphPathOfAddress(db(), 'aperas://threads.scratch.test/coder.md'), { graph: THREADS(), path: 'coder.md' });
    assert.deepEqual(graphPathOfAddress(db(), 'aperas://tree/.threads'), { graph: THREADS(), path: '' });
    assert.equal(graphPathOfAddress(db(), '.threads/coder.md'), null, 'a plain path is no address');
    assert.throws(() => graphPathOfAddress(db(), 'aperas://views.scratch.test/x'), /holds the views and has no paths/);
  });

  test('closeDb drops every graph: no pair is left across the graphs that keeps one of them', () => {
    const dropped = closeDb(db());
    assert.deepEqual([...dropped].sort(), ['threads.scratch.test', 'tree', 'views.scratch.test']);
  });
});
