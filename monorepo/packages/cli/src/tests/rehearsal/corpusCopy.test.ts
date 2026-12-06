// The copy of the real mirror that the corpus checks of the `demand` suite work on (`support/corpus.ts`, `makeCorpusCopy`): it is migrated by the rules of `scripts/migrate-mirror.py` and then moved to the layout of the project graphs by
// `scripts/migrate-project-graphs.py`, in a scratch project with a config of its own, and loaded with the settings of that project. This case runs the helper on a scratch mirror in the older layout (a project built by
// `support/oldFormProject.ts` with the profile the rules need), because the real mirror is read by no test of the ordinary suites: the threads graph and the views are found in `.threads/Apeiron` and `.views`, the older
// files are gone from the copy's `.state/`, the load reports nothing, and the scratch mirror is as it was.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { documentsText } from '@aperas/core/shell/mirrorFiles';
import { makeCorpusCopy } from '../support/corpus.ts';
import { A_THREAD, F_THREADS } from '../support/mirrorFixture.ts';
import { changedPaths, manifestOf, scratchDir, writeOldFormProject } from '../support/oldFormProject.ts';

describe('the copy of the corpus checks on a mirror in the older layout', () => {
  let work: string;
  before(() => { work = scratchDir('aperas-corpus-copy-'); });
  after(() => rmSync(work, { recursive: true, force: true }));

  test('is a project with the threads graph in .threads/Apeiron and the views in .views, loaded with nothing to report', () => {
    const source = join(work, 'mirror');
    writeOldFormProject(source);
    const profiles = JSON.parse(readFileSync(join(source, 'Apeiron/Profile.jsonld'), 'utf8')) as Array<Record<string, unknown>>;
    profiles.push({ '@id': 'Profile:00CJC4S69R000', '@type': 'Profile', handle: 'dinhlx', name: 'dinhlx' });
    profiles.sort((a, b) => ((a['@id'] as string) < (b['@id'] as string) ? -1 : 1));
    writeFileSync(join(source, 'Apeiron/Profile.jsonld'), documentsText(profiles));
    const before = manifestOf(join(source, 'Apeiron'));
    const copy = makeCorpusCopy(join(source, 'Apeiron'));
    try {
      assert.deepEqual(changedPaths(before, manifestOf(join(source, 'Apeiron'))), [], 'the scratch mirror was only read');
      assert.deepEqual({ errors: copy.load.errors, rejected: copy.load.rejected, warnings: copy.load.warnings, dangling: copy.danglingRefs }, { errors: [], rejected: [], warnings: [], dangling: [] });
      const { store } = copy;
      assert.equal(store.maps.liveAtPath('.', { graph: store.threadsGraph, kind: 'FolderNode' }), F_THREADS, 'the root folder of the threads graph');
      assert.equal(store.maps.liveAtPath('coder.md', { graph: store.threadsGraph, kind: 'ArtifactNode' }), A_THREAD, 'the stored path of a thread document');
      for (const kind of ['ArtifactNode', 'FolderNode', 'BlockNode']) assert.equal(existsSync(join(copy.root, 'Apeiron/.state', `${kind}.jsonld`)), false, `${kind} left in .state`);
      assert.equal(existsSync(join(copy.root, '.threads/Apeiron/BlockNode.jsonld')), true);
      assert.equal(existsSync(join(copy.root, '.views/TreeView.jsonld')), true);
      const config = JSON.parse(readFileSync(join(copy.root, 'aperas.config.json'), 'utf8')) as { runtimeDir: string; httpPort: number };
      assert.ok(config.runtimeDir.startsWith(copy.root) && config.httpPort >= 40_000, 'a run directory in the scratch root and a port of its own');
    } finally {
      copy.cleanup();
    }
  });
});
