// The guard of a bench or scratch-driver script (`support/scratchGuard.ts`; issues/core.md, "A bench run reached the real service"): it sets the scratch variables in the process and refuses
// the checkout's own project, a directory below it with no config of its own, a copy that keeps the checkout's projectId or points at its mirror, and a scratch config without a port of its
// own; a scratch project of its own is bound, with the variables set. No service is started; the checkout's config is only read.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findConfigFile } from '@aperas/core/graphConfig';
import { ScratchGuardError, bindScratchProject } from '../support/scratchGuard.ts';

const VARS = ['APERAS_CWD', 'XDG_CACHE_HOME', 'APERAS_RUNTIME_DIR', 'APERAS_HTTP_PORT'] as const;
const checkoutConfig = findConfigFile(import.meta.dirname)!;
const checkoutDir = join(checkoutConfig, '..');

let saved: Partial<Record<(typeof VARS)[number], string | undefined>> = {};
let root = '';

function project(name: string, config: Record<string, unknown>): string {
  const dir = join(root, name);
  mkdirSync(join(dir, 'Apeiron'), { recursive: true });
  mkdirSync(join(dir, 'artifacts'), { recursive: true });
  writeFileSync(join(dir, 'aperas.config.json'), JSON.stringify({ graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...config }));
  return dir;
}

describe('the scratch guard of a bench script', () => {
  beforeEach(() => {
    saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
    root = realpathSync(mkdtempSync(join(tmpdir(), 'scratch-guard-')));
  });
  afterEach(() => {
    for (const k of VARS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    rmSync(root, { recursive: true, force: true });
  });

  test("refuses the checkout's own project, whatever the shell exported", () => {
    process.env.APERAS_CWD = root;
    assert.throws(() => bindScratchProject(checkoutDir, { httpPort: 52999 }), (e: unknown) => e instanceof ScratchGuardError && /checkout's own/.test(e.message));
  });

  test('refuses a directory of the checkout that has no config of its own', () => {
    assert.throws(() => bindScratchProject(join(checkoutDir, 'monorepo'), { httpPort: 52999 }), (e: unknown) => e instanceof ScratchGuardError && /not a config of the scratch directory/.test(e.message));
  });

  test("refuses a copy that keeps the checkout's projectId", () => {
    const dir = project('copy', { projectId: 'aperas.prj', httpPort: 52999 });
    assert.throws(() => bindScratchProject(dir), (e: unknown) => e instanceof ScratchGuardError && /projectId of the checkout's project/.test(e.message));
  });

  test("refuses a scratch config whose mirror is the checkout's", () => {
    const dir = join(root, 'pointing');
    mkdirSync(dir);
    writeFileSync(join(dir, 'aperas.config.json'), JSON.stringify({ projectId: 'bench.scratch', httpPort: 52999, graphs: [{ apeiron: join(checkoutDir, 'AperasKG', 'Apeiron'), artifacts: '' }] }));
    assert.throws(() => bindScratchProject(dir), (e: unknown) => e instanceof ScratchGuardError && /overlaps the checkout's mirror/.test(e.message));
  });

  test('refuses a scratch config with no port of its own', () => {
    const dir = project('noport', { projectId: 'bench.scratch' });
    assert.throws(() => bindScratchProject(dir), (e: unknown) => e instanceof ScratchGuardError && /no httpPort/.test(e.message));
  });

  test('refuses an expected projectId the config does not carry', () => {
    const dir = project('other', { projectId: 'bench.other', httpPort: 52999 });
    assert.throws(() => bindScratchProject(dir, { projectId: 'bench.scratch' }), (e: unknown) => e instanceof ScratchGuardError && /not the expected/.test(e.message));
  });

  test('binds a scratch project of its own and sets the variables in the process', () => {
    const dir = project('scratch', { projectId: 'bench.scratch', httpPort: 52999 });
    process.env.APERAS_CWD = checkoutDir;
    const bound = bindScratchProject(dir, { projectId: 'bench.scratch' });
    assert.equal(bound.dir, dir);
    assert.equal(bound.projectId, 'bench.scratch');
    assert.equal(bound.httpPort, 52999);
    assert.equal(process.env.APERAS_CWD, dir);
    assert.equal(process.env.XDG_CACHE_HOME, join(dir, '.cache'));
    assert.equal(process.env.APERAS_RUNTIME_DIR, join(dir, '.run'));
    assert.equal(bound.runtimeDir, join(dir, '.run'));
  });
});
