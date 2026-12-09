// Project, resolution and link integrity read the derived path (planning/core.md, Batch 16 piece 5; design/core.md, "Deriving the path", "A path that cannot be derived"): a node stores no `path` since piece 7,
// and a projection of a folder, a `..` of the deep-path grammar (read-only and creating), the deep path of a block, the destinations of the links of a projection and a check of the links give what the parent chain gives. A node
// whose chain does not reach the root (`concepts.md`, a parentless artifact) is refused by project and by ingest with "path undeterminable: no parent", and ingest makes no duplicate of it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runIngest } from '../../kgIngest';
import { runProject } from '../../kgProject';
import { checkLinkIntegrity } from '@aperas/core/shell/linkIntegrity';
import { NO_PARENT } from '@aperas/core/shell/derivedPath';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { resolveDeepPathDetail } from '@aperas/core/shell/resolveCreate';
import { linkDestinationsFrom } from '@aperas/core/shell/projectLinks';
import { allIdsOfKind } from '@aperas/core/shell/db';
import { createNode, wrap, type ArtifactNode, type BlockNode, type FolderNode } from '@aperas/core/shell/node';
import { generateNodeId } from '@aperas/core/snowflake';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';

describe('project, resolution and links read the derived path', () => {
  let fx: FixtureStore;
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(fx.artifactsRoot, path)), { recursive: true });
    writeFileSync(join(fx.artifactsRoot, path), text, 'utf-8');
  };
  const at = (path: string, kind: 'ArtifactNode' | 'FolderNode' = 'ArtifactNode'): string => fx.store.maps.liveAtPath(path, { kind })!;
  before(() => {
    fx = makeFixtureStore('drd_demo');
    write('drd_demo/sub/a.md', '# A\n\n## Part\n\nSee [b](../b.md).\n');
    write('drd_demo/b.md', '# B\n\nBee.\n');
    runIngest(fx.store, ['drd_demo'], true, false);
  });
  after(() => fx.cleanup());

  test('a folder is projected to the README of its derived directory, and an artifact to its file', () => {
    const folder = runProject(fx.store, 'drd_demo/sub', true) as { targetFile: string };
    assert.equal(folder.targetFile, join(fx.artifactsRoot, 'drd_demo/sub/README.md'));
    const artifact = runProject(fx.store, 'drd_demo/sub/a.md', true) as { targetFile: string };
    assert.equal(artifact.targetFile, join(fx.artifactsRoot, 'drd_demo/sub/a.md'));
  });

  test('`..` from an artifact, from a folder and from a block lands by the derived path', () => {
    assert.equal(resolveDeepPath(fx.store, '..', { base: 'drd_demo/sub/a.md' }), at('drd_demo/sub', 'FolderNode'));
    assert.equal(resolveDeepPath(fx.store, '..', { base: 'drd_demo/sub' }), at('drd_demo', 'FolderNode'));
    assert.equal(resolveDeepPath(fx.store, '../../b.md', { base: 'drd_demo/sub/a.md' }), at('drd_demo/b.md'));
    const part = resolveDeepPath(fx.store, 'drd_demo/sub/a.md/a/part')!;
    assert.ok(part, 'the heading is found');
    assert.equal(resolveDeepPath(fx.store, '../../../../b.md', { base: part }), at('drd_demo/b.md'));
  });

  test('the creating resolver reads the derived path too: `..` and a holder made under a folder', () => {
    assert.equal(resolveDeepPathDetail(fx.store, '..', { base: 'drd_demo/sub/a.md', createHolder: true })?.id, at('drd_demo/sub', 'FolderNode'));
    const made = resolveDeepPathDetail(fx.store, 'drd_demo/sub/holder.md', { createHolder: true })!;
    assert.equal((wrap(fx.store, made.id) as unknown as ArtifactNode).toPath(), 'drd_demo/sub/holder.md');
  });

  test('the deep path of a block starts from the derived path of its artifact', () => {
    const part = resolveDeepPath(fx.store, 'drd_demo/sub/a.md/a/part')!;
    assert.ok((wrap(fx.store, part) as unknown as BlockNode).toPath()!.startsWith('drd_demo/sub/a.md/'), 'the path of the block begins with the derived path of the artifact');
  });

  test('the destinations of a projection are built from the derived paths', () => {
    const part = resolveDeepPath(fx.store, 'drd_demo/sub/a.md/a/part')!;
    const dest = linkDestinationsFrom(fx.store, at('drd_demo/b.md'));
    assert.equal(dest(part), `sub/a.md#id/${part}`);
    assert.equal(dest(at('drd_demo/sub/a.md')), 'sub/a.md');
    assert.equal(dest(at('drd_demo/sub', 'FolderNode')), 'sub');
  });

  test('a check of the links finds the relative link of a file one folder down, by the derived path', () => {
    const report = checkLinkIntegrity(fx.store);
    assert.deepEqual(report.discrepancies, []);
    assert.deepEqual(report.unresolvedTargets, []);
    assert.deepEqual(report.nonIdForms, []);
  });

  describe('a node whose chain does not reach the root', () => {
    let orphan: string;
    before(() => {
      orphan = `ArtifactNode:${generateNodeId()}`;
      const node = createNode(fx.store, orphan) as unknown as ArtifactNode;
      node.title = 'concepts.md';
      write('concepts.md', '# Concepts\n\nText.\n');
    });

    test('project refuses it with the reason', () => {
      assert.throws(() => runProject(fx.store, 'concepts.md', true), new RegExp(NO_PARENT));
    });

    test('ingest of its path refuses it, and makes no second artifact', () => {
      const before = allIdsOfKind(fx.store, 'ArtifactNode');
      assert.throws(() => runIngest(fx.store, ['concepts.md'], false, false), new RegExp(NO_PARENT));
      assert.deepEqual(allIdsOfKind(fx.store, 'ArtifactNode'), before);
    });

    test('a path that no node names is still an ordinary miss, and a folder is not affected', () => {
      assert.throws(() => runProject(fx.store, 'drd_demo/none.md', true), /No ingested ArtifactNode or FolderNode found/);
      assert.ok((wrap(fx.store, at('drd_demo/sub', 'FolderNode')) as unknown as FolderNode).title);
    });
  });
});
