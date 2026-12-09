// The last readers of the stored `path` read the derived one (planning/core.md, Batch 16 piece 6; design/core.md, "Deriving the path", "A path that cannot be derived"): `track --reverse`, the folder step of an
// ingest and its record by path, the refusal to remove the root, `update` of a folder, the no-op check of `track` and the file an ingest reads all name a node by the path its parent chain gives,
// (a node stores no `path` since piece 7). A node whose chain does not reach the root has no file to project to: `track --reverse` lists it by its id.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runIngest } from '../../kgIngest';
import { runReverseTrack } from '../../kgTrack';
import { runRemove } from '../../kgRemove';
import { trackArtifact } from '@aperas/core/shell/artifacts';
import { getFolderRecord } from '@aperas/core/shell/folders';
import { createNode, type ArtifactNode, type BlockNode } from '@aperas/core/shell/node';
import { generateNodeId } from '@aperas/core/snowflake';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';

describe('the readers of a path read the derived path', () => {
  let fx: FixtureStore;
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(fx.artifactsRoot, path)), { recursive: true });
    writeFileSync(join(fx.artifactsRoot, path), text, 'utf-8');
  };
  const at = (path: string, kind: 'ArtifactNode' | 'FolderNode' = 'ArtifactNode'): string => fx.store.maps.liveAtPath(path, { kind })!;
  before(() => {
    fx = makeFixtureStore('spr_demo');
    write('spr_demo/sub/a.md', '# A\n\nText.\n');
    write('spr_demo/b.md', '# B\n\nBee.\n');
    runIngest(fx.store, ['spr_demo'], true, false);
  });
  after(() => fx.cleanup());

  test('track --reverse names an artifact that was never projected by its derived path', () => {
    const r = runReverseTrack(fx.store);
    const mine = r.neverProjected.filter((e) => e.kind === 'ArtifactNode' && e.path.startsWith('spr_demo/')).map((e) => e.path).sort();
    assert.deepEqual(mine, ['spr_demo/b.md', 'spr_demo/sub/a.md']);
  });

  test('track --reverse lists a node whose chain does not reach the root by its id', () => {
    const orphan = `ArtifactNode:${generateNodeId()}`;
    const node = createNode(fx.store, orphan) as unknown as ArtifactNode;
    node.title = 'spr_orphan.md';
    const text = createNode(fx.store, `BlockNode:${generateNodeId()}`, { under: orphan }) as unknown as BlockNode;
    text.type = 'paragraph';
    text.title = 'Orphan';
    node.appendChild(text.id);
    const r = runReverseTrack(fx.store);
    assert.ok([...r.neverProjected, ...r.changed].some((e) => e.path === `${orphan} (no derivable path)`));
  });

  test('a folder record by path carries the path asked', () => {
    assert.equal(getFolderRecord(fx.store, 'spr_demo/sub')?.path, 'spr_demo/sub');
  });

  test('the root folder is refused for removal by its marker, not by a stored `.`', () => {
    const root = at('.', 'FolderNode');
    assert.throws(() => runRemove(fx.store, { path: `aperas://id/${root}` }), /artifacts root/);
  });

  test('a second track of an unchanged file is a no-op, by the derived path', () => {
    assert.equal(trackArtifact(fx.store, 'spr_demo/b.md').tracked, false);
  });

  test('ingest reads the file of the derived path', () => {
    write('spr_demo/b.md', '# B\n\nBee, changed.\n');
    trackArtifact(fx.store, 'spr_demo/b.md');
    const r = runIngest(fx.store, ['spr_demo/b.md'], false, false) as { ingested: Array<{ path: string }> };
    assert.deepEqual(r.ingested.map((i) => i.path), ['spr_demo/b.md']);
  });
});
