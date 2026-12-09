// The refresh of the built copy of the service (`refreshBuilt.mjs`, `buildPlan.mjs`; design/packaging.md, "The built copy of the service"), on scratch directories only: never the real `.built/`.
// A refresh builds into `next`, runs the smoke test and swaps: `current` holds `aperas.js`, `package.json`, `build.json` and `web/` (and the skills and agents the bundle's `skill install` reads), `previous` holds the build before;
// a bundle, a web build or a smoke test that fails fails the whole refresh and leaves `current` and `previous` as they were with no `next`. The shim of the built copy sets `APERAS_CWD` as the source shim does, unsets
// `LD_LIBRARY_PATH`, and with no `current` exits non-zero with the message and runs nothing. The web build is a stand-in command here (a real `vite build` is measured by hand and reported); the bundle is the real one.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CLI_DIR = join(import.meta.dirname, '..', '..', '..');
const MONOREPO = join(CLI_DIR, '..', '..');

interface Built { builtAt: string; sourceHash: string; version: string }
interface Result extends Built { seconds: { bundle: number; web: number; total: number }; builtDir: string }
interface Refresh {
  refreshBuilt(o: Record<string, unknown>): Promise<Result>;
}
interface Plan {
  sourceTreeHash(dir: string): string;
  shimText(monorepoDir: string, builtDir?: string): string;
  BUILT_FILES: string[];
}
const { refreshBuilt } = (await import(pathToFileURL(join(CLI_DIR, 'refreshBuilt.mjs')).href)) as Refresh;
const plan = (await import(pathToFileURL(join(CLI_DIR, 'buildPlan.mjs')).href)) as Plan;

describe('the refresh of the built copy', () => {
  let scratch: string;
  let webDir: string;
  let n = 0;
  const quiet = (): void => {};
  /** A web build that is a stand-in: it writes `dist/index.html` in the scratch web directory. */
  const fakeWeb = ['node', '-e', "require('fs').mkdirSync('dist',{recursive:true});require('fs').writeFileSync('dist/index.html','<html>web</html>')"];
  const fresh = (): string => join(scratch, `built${n++}`);
  const run = (builtDir: string, over: Record<string, unknown> = {}): Promise<Result> => refreshBuilt({ monorepoDir: MONOREPO, builtDir, webCommand: fakeWeb, webDir, log: quiet, ...over });
  const buildJson = (builtDir: string, which = 'current'): Built => JSON.parse(readFileSync(join(builtDir, which, 'build.json'), 'utf-8')) as Built;

  before(() => {
    scratch = mkdtempSync(join(tmpdir(), 'aperas-built-'));
    webDir = join(scratch, 'web');
    mkdirSync(webDir);
  });
  after(() => { rmSync(scratch, { recursive: true, force: true }); });

  test('a refresh builds into next, smoke-tests and swaps: current holds the bundle, package.json, build.json and web; the second refresh leaves the build before in previous', async () => {
    const dir = fresh();
    const first = await run(dir);
    assert.deepEqual(readdirSync(dir).sort(), ['aperas.built', 'current'], 'no next, no previous after the first refresh');
    for (const name of plan.BUILT_FILES) assert.ok(existsSync(join(dir, 'current', name)), `current/${name}`);
    assert.equal(readFileSync(join(dir, 'current', 'web', 'index.html'), 'utf-8'), '<html>web</html>');
    const cliVersion = (JSON.parse(readFileSync(join(CLI_DIR, 'package.json'), 'utf-8')) as { version: string }).version;
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'current', 'package.json'), 'utf-8')), { name: 'aperas', version: cliVersion, type: 'module' });
    assert.deepEqual(buildJson(dir), { builtAt: first.builtAt, sourceHash: first.sourceHash, version: cliVersion });
    assert.equal(first.sourceHash, plan.sourceTreeHash(MONOREPO), 'the hash is that of the source tree');
    assert.match(first.builtAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    const v = spawnSync(process.execPath, [join(dir, 'current', 'aperas.js'), '--version'], { encoding: 'utf8' });
    assert.equal(v.stdout.trim(), `aperas ${cliVersion}`, 'the bundle prints the version of its package.json');
    await new Promise((r) => setTimeout(r, 15));
    const second = await run(dir);
    assert.notEqual(second.builtAt, first.builtAt);
    assert.equal(buildJson(dir).builtAt, second.builtAt);
    assert.equal(buildJson(dir, 'previous').builtAt, first.builtAt, 'previous holds the build before');
    assert.equal(existsSync(join(dir, 'next')), false);
  });

  for (const [what, over] of [
    ['a bundle that fails to build', { entry: '/nonexistent/entry.ts' }],
    ['a web build that fails', { webCommand: ['node', '-e', 'process.exit(3)'] }],
    ['a smoke test that fails', { smoke: () => { throw new Error('the smoke test failed (made to)'); } }],
  ] as const) {
    test(`${what} fails the whole refresh: current and previous stay as they were and no next is left`, async () => {
      const dir = fresh();
      const good = await run(dir);
      await new Promise((r) => setTimeout(r, 15));
      const good2 = await run(dir);
      await assert.rejects(run(dir, over));
      assert.equal(existsSync(join(dir, 'next')), false, 'next is discarded');
      assert.equal(buildJson(dir).builtAt, good2.builtAt, 'current as it was');
      assert.equal(buildJson(dir, 'previous').builtAt, good.builtAt, 'previous as it was');
      for (const name of plan.BUILT_FILES) assert.ok(existsSync(join(dir, 'current', name)), `current/${name} still there`);
    });
  }

  test('a refresh that fails with no current before leaves no current and no next', async () => {
    const dir = fresh();
    await assert.rejects(run(dir, { entry: '/nonexistent/entry.ts' }));
    assert.deepEqual(readdirSync(dir), []);
  });

  test('the source tree hash is of the content, not of the times; the tests of the CLI are not in it; an edit of a source file changes it', () => {
    const root = join(scratch, 'tree');
    for (const f of ['packages/cli/src/a.ts', 'packages/core/src/b.ts', 'packages/web/src/c.tsx', 'packages/cli/src/tests/t.test.ts']) {
      mkdirSync(join(root, f, '..'), { recursive: true });
      writeFileSync(join(root, f), f);
    }
    const h = plan.sourceTreeHash(root);
    writeFileSync(join(root, 'packages/cli/src/a.ts'), 'packages/cli/src/a.ts'); // same content, new time
    assert.equal(plan.sourceTreeHash(root), h);
    writeFileSync(join(root, 'packages/cli/src/tests/t.test.ts'), 'a test changed');
    assert.equal(plan.sourceTreeHash(root), h, 'a test is not in the hash');
    writeFileSync(join(root, 'packages/web/src/c.tsx'), 'changed');
    assert.notEqual(plan.sourceTreeHash(root), h);
  });

  test('the shim of the built copy: APERAS_CWD is the caller\'s directory unless set, LD_LIBRARY_PATH is unset, there is no cd, and with no current it says a refresh is needed, exits non-zero and runs nothing', () => {
    const dir = join(scratch, 'shim');
    mkdirSync(join(dir, 'current'), { recursive: true });
    writeFileSync(join(dir, 'current', 'aperas.js'), 'console.log(JSON.stringify({ cwd: process.env.APERAS_CWD, ld: process.env.LD_LIBRARY_PATH ?? null, argv: process.argv.slice(2) }));\n');
    const shim = join(dir, 'aperas.built');
    const text = plan.shimText(MONOREPO, dir);
    writeFileSync(shim, text);
    chmodSync(shim, 0o755);
    assert.ok(text.includes('env -u LD_LIBRARY_PATH') && text.includes('APERAS_CWD="${APERAS_CWD:-$here}"'), text);
    assert.equal(/^\s*cd /m.test(text), false, 'no cd');
    assert.equal(text.includes('tsx'), false, 'it never names the source');
    const where = join(scratch, 'caller');
    mkdirSync(where);
    const env: NodeJS.ProcessEnv = { ...process.env, LD_LIBRARY_PATH: '/x' };
    delete env.APERAS_CWD;
    const a = spawnSync(shim, ['tree', 'a b'], { cwd: where, encoding: 'utf8', env });
    assert.equal(a.status, 0, a.stderr);
    assert.deepEqual(JSON.parse(a.stdout), { cwd: where, ld: null, argv: ['tree', 'a b'] });
    const b = spawnSync(shim, [], { cwd: where, encoding: 'utf8', env: { ...env, APERAS_CWD: '/elsewhere' } });
    assert.equal(JSON.parse(b.stdout).cwd, '/elsewhere', 'a set APERAS_CWD is kept');
    rmSync(join(dir, 'current'), { recursive: true });
    const c = spawnSync(shim, ['tree'], { cwd: where, encoding: 'utf8', env });
    assert.notEqual(c.status, 0);
    assert.equal(c.stdout, '', 'nothing ran');
    assert.match(c.stderr, /no built copy at .*current\/aperas\.js; run: npm run refresh:built/);
  });
});
