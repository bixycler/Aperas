// `track` attaches at once (planning/core.md, Batch 16 piece 4; design/core.md, Hole 1): a tracked file is under the folder its directory names, with the folders of the chain made, from the moment it is made, so a second `track`
// of the file finds the same node, and its path is derived. A file whose chain cannot reach the root is refused and leaves nothing made. A rename found by a track, a scoped one or a full sweep, moves the node under the folder
// of the new place; a removal is read by the derived path; a tombstone whose container was pruned by the sweep of the service is still read, with no path, and breaks nothing.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runTrack } from '../../kgTrack';
import { runIngest } from '../../kgIngest';
import { runReverseTrack } from '../../kgTrack';
import { trackArtifact, trackAllArtifacts, derivedPathOrNull } from '@aperas/core/shell/artifacts';
import { allIdsOfKind } from '@aperas/core/shell/db';
import { sweepTombstones, wrap, type ArtifactNode, type FolderNode } from '@aperas/core/shell/node';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';

describe('track attaches the artifact at once', () => {
  let fx: FixtureStore;
  const write = (path: string, text = `# ${path.split('/').pop()}\n\nText of ${path.split('/').pop()!.replace('.md', '')}.\n`): void => {
    mkdirSync(dirname(join(fx.artifactsRoot, path)), { recursive: true });
    writeFileSync(join(fx.artifactsRoot, path), text, 'utf-8');
  };
  const at = (path: string): string | undefined => fx.store.maps.liveAtPath(path, { kind: 'ArtifactNode' });
  const parentOf = (id: string): string | undefined => (wrap(fx.store, id) as unknown as ArtifactNode).parent?.id;
  const count = (kind: 'ArtifactNode' | 'FolderNode'): number => allIdsOfKind(fx.store, kind).length;
  before(() => { fx = makeFixtureStore('att_demo'); });
  after(() => fx.cleanup());

  test('a file in a folder that is not there yet: the chain of folders is made, the file is under the last one, and its derived path is its path', () => {
    write('att_demo/deep/er/a.md');
    runTrack(fx.store, ['att_demo/deep/er/a.md']);
    const a = at('att_demo/deep/er/a.md')!;
    assert.ok(a, 'tracked');
    assert.equal(derivedPathOrNull(fx.store, a), 'att_demo/deep/er/a.md');
    const er = parentOf(a)!;
    assert.equal((wrap(fx.store, er) as unknown as FolderNode).title, 'er');
    assert.equal(derivedPathOrNull(fx.store, er), 'att_demo/deep/er');
    assert.equal(derivedPathOrNull(fx.store, parentOf(parentOf(er)!)!), 'att_demo');
    assert.equal(derivedPathOrNull(fx.store, parentOf(parentOf(parentOf(er)!)!)!), '.', 'up to the root folder, made when the graph had none');
  });

  test('a second track of the same file finds the same node and makes no other, and the folder step of an ingest keeps the folders', () => {
    const a = at('att_demo/deep/er/a.md')!;
    const [artifacts, folders] = [count('ArtifactNode'), count('FolderNode')];
    trackArtifact(fx.store, 'att_demo/deep/er/a.md');
    runTrack(fx.store, ['att_demo/deep/er/a.md']);
    assert.equal(at('att_demo/deep/er/a.md'), a);
    assert.deepEqual([count('ArtifactNode'), count('FolderNode')], [artifacts, folders]);
    const folderOf = parentOf(a);
    runIngest(fx.store, ['att_demo/deep/er/a.md'], false, false);
    assert.equal(parentOf(a), folderOf, 'the folder step finds the folder the track made');
    assert.equal(count('FolderNode'), folders);
    assert.equal(derivedPathOrNull(fx.store, a), 'att_demo/deep/er/a.md');
  });

  test('a file whose chain cannot reach the root is refused, and nothing is made', () => {
    write('att_demo/file.md');
    runTrack(fx.store, ['att_demo/file.md']);
    const before = [count('ArtifactNode'), count('FolderNode')];
    const file = at('att_demo/file.md')!;
    for (const path of ['../outside.md', 'att_demo/../x.md', 'att_demo//x.md', './x.md']) {
      assert.throws(() => trackArtifact(fx.store, path), /cannot be tracked|ENOENT|EISDIR/, path);
    }
    // A directory segment that an artifact holds: `att_demo/file.md/x.md` has no folder `file.md` to go through.
    mkdirSync(join(fx.artifactsRoot, 'att_demo', 'file.md.d'), { recursive: true });
    assert.throws(() => trackArtifact(fx.store, 'att_demo/file.md/x.md'), /cannot be tracked|ENOENT|ENOTDIR/);
    assert.deepEqual([count('ArtifactNode'), count('FolderNode')], before);
    assert.equal(at('att_demo/file.md'), file);
  });

  test('a rename into another folder is found by a scoped track and by a sweep, and the node follows the file under the folder of the new place, with its id', () => {
    write('att_demo/m1.md');
    write('att_demo/m2.md');
    runIngest(fx.store, ['att_demo/m1.md', 'att_demo/m2.md'], true, false); // the match is by the abstract an ingest stored
    const [m1, m2] = [at('att_demo/m1.md')!, at('att_demo/m2.md')!];
    mkdirSync(join(fx.artifactsRoot, 'att_demo', 'moved'), { recursive: true });
    renameSync(join(fx.artifactsRoot, 'att_demo/m1.md'), join(fx.artifactsRoot, 'att_demo/moved/m1.md'));
    const scoped = runTrack(fx.store, ['att_demo/moved/m1.md']);
    assert.equal(scoped.renamed, 1);
    assert.equal(at('att_demo/moved/m1.md'), m1);
    assert.equal(derivedPathOrNull(fx.store, m1), 'att_demo/moved/m1.md', 'derived through the new folder, not the old one');
    // The text names the file, so that the rename is found by the text and by nothing else.
    renameSync(join(fx.artifactsRoot, 'att_demo/m2.md'), join(fx.artifactsRoot, 'att_demo/moved/m2b.md'));
    const swept = runTrack(fx.store, []);
    assert.equal(swept.renamed, 1);
    assert.equal(at('att_demo/moved/m2b.md'), m2);
    assert.equal(derivedPathOrNull(fx.store, m2), 'att_demo/moved/m2b.md');
  });

  test('a removal is read by the derived path: held back, then forced, and the tombstone keeps its container', () => {
    write('att_demo/gone/g.md');
    runTrack(fx.store, ['att_demo/gone/g.md']);
    const g = at('att_demo/gone/g.md')!;
    const container = parentOf(g)!;
    rmSync(join(fx.artifactsRoot, 'att_demo/gone/g.md'));
    assert.ok(trackAllArtifacts(fx.store).pendingRemovals.includes('att_demo/gone/g.md'));
    assert.equal(wrap(fx.store, g).tombstonedAt, undefined);
    trackAllArtifacts(fx.store, true);
    assert.ok((wrap(fx.store, g) as unknown as ArtifactNode).tombstonedAt);
    assert.equal((wrap(fx.store, g) as unknown as { formerParent?: string }).formerParent, container);
  });

  test('a pruned ancestor: the folder and the file are removed, a link keeps the file as a tombstone, the folder is swept, and the sweeps and the report go on', () => {
    write('att_demo/pr/p.md');
    write('att_demo/lnk.md', '# Lnk\n\nSee [p](../att_demo/pr/p.md).\n');
    runIngest(fx.store, ['att_demo/pr/p.md', 'att_demo/lnk.md'], true, false);
    const p = at('att_demo/pr/p.md')!;
    const folder = parentOf(p)!;
    rmSync(join(fx.artifactsRoot, 'att_demo/pr'), { recursive: true });
    trackAllArtifacts(fx.store, true);
    runIngest(fx.store, [], false, true);
    assert.ok((wrap(fx.store, p) as unknown as ArtifactNode).tombstonedAt, 'the artifact is a tombstone');
    sweepTombstones(fx.store);
    const exists = (id: string, kind: 'ArtifactNode' | 'FolderNode'): boolean => allIdsOfKind(fx.store, kind).includes(id);
    assert.equal(exists(folder, 'FolderNode'), false, 'the folder is pruned');
    assert.equal(exists(p, 'ArtifactNode'), true, 'the link keeps the removed file');
    assert.equal((wrap(fx.store, p) as unknown as { formerParent?: string }).formerParent, folder, 'it still names the container it left, which has no record now');
    assert.doesNotThrow(() => trackAllArtifacts(fx.store));
    assert.doesNotThrow(() => runReverseTrack(fx.store));
  });
});
