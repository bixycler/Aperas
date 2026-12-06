// The fixture helper itself: a scratch project with its config, `APERAS_CWD` set to it and put back afterwards, removal afterwards, and the refusal to touch the real mirror.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getArtifactsDir } from '@aperas/core/artifacts';
import { resolveProjectConfig } from '@aperas/core/graphConfig';
import { SCRATCH_PROJECT_ID, assertNotRealMirror, makeFixtureStore } from '../support/fixture.ts';

describe('fixture helper', () => {
  test('makeFixtureStore makes a scratch project, points APERAS_CWD at it for this process, and cleanup removes it and puts the variable back', () => {
    const before = process.env.APERAS_CWD;
    const fx = makeFixtureStore('fx_demo');
    try {
      assert.equal(process.env.APERAS_CWD, fx.root);
      assert.equal(fx.configPath, join(fx.root, 'aperas.config.json'));
      const project = resolveProjectConfig();
      assert.equal(project.configPath, fx.configPath);
      assert.equal(project.projectId, SCRATCH_PROJECT_ID);
      assert.deepEqual(project.mirrors.map((m) => [m.apeiron, m.artifacts, m.graphId]), [[fx.apeironRoot, fx.artifactsRoot, 'tree']]);
      assert.equal(getArtifactsDir(), fx.artifactsRoot);
      assert.ok(existsSync(join(fx.artifactsRoot, 'fx_demo')));
      assert.ok(existsSync(fx.apeironRoot));
    } finally {
      fx.cleanup();
    }
    assert.equal(existsSync(fx.root), false);
    assert.equal(process.env.APERAS_CWD, before);
    fx.cleanup(); // a second call is harmless
  });

  test('assertNotRealMirror refuses the real graph and anything inside it', () => {
    const real = join(import.meta.dirname, '../../../../../..', 'AperasKG');
    assert.throws(() => assertNotRealMirror(real), /real mirror/);
    assert.throws(() => assertNotRealMirror(join(real, 'Apeiron')), /real mirror/);
    assert.throws(() => assertNotRealMirror(join(real, 'artifacts', 'nope')), /real mirror/);
    assert.doesNotThrow(() => assertNotRealMirror('/tmp/somewhere-else'));
  });
});
