// The two tools of the migration in their order on a copy of the real mirror (planning/core.md, Batch 18, piece 10): `scripts/migrate-project-graphs.py` first, with no service, then `aperas migrate`. The real project is already in the
// layout and in the stored shape, so on its copy both say there is nothing to do and change no byte, in that order; the script's own run on the older layout and the order on it are the cases of `rehearsal/migrateProjectGraphs.test.ts`,
// of `rehearsal/cutoverRehearsal.test.ts` (steps 6 and 6b) and of `service/legacyLayout.test.ts`. Reads the real mirror through `makeCorpusCopy()` into a copy of its own and writes nothing outside that copy.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { makeCorpusCopy, type CorpusCopy } from '../support/corpus.ts';
import { changedPaths, manifestOf } from '../support/oldFormProject.ts';

const SCRIPT = resolve(import.meta.dirname, '../../../../../scripts/migrate-project-graphs.py');
const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');

describe('corpus: the layout script and `aperas migrate` in order on a copy of the real mirror', () => {
  let copy: CorpusCopy;
  before(() => { copy = makeCorpusCopy(); });
  after(() => copy.cleanup());

  test('the script, then `aperas migrate --apply`: each says there is nothing to do, and no byte of the copy changes', () => {
    const env = { ...process.env, APERAS_CWD: copy.root } as NodeJS.ProcessEnv;
    for (const k of ['NODE_TEST_CONTEXT', 'LD_LIBRARY_PATH']) delete env[k];
    const before = manifestOf(copy.root, ['run']);
    const script = spawnSync('python3', [SCRIPT, copy.root, '--apply'], { encoding: 'utf8', env, timeout: 120_000 });
    assert.equal(script.status, 0, script.stdout + script.stderr);
    assert.match(script.stdout, /MIGRATION: nothing to do$/m);
    assert.deepEqual(changedPaths(before, manifestOf(copy.root, ['run'])), [], 'the script changed nothing');
    const shape = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'migrate', '--apply'], { encoding: 'utf8', env, cwd: copy.root, timeout: 300_000, killSignal: 'SIGKILL' });
    assert.equal(shape.status, 0, shape.stdout + shape.stderr);
    assert.match(shape.stdout, /Nothing to do/);
    assert.deepEqual(changedPaths(before, manifestOf(copy.root, ['run'])), [], '`aperas migrate` changed nothing');
  });
});
