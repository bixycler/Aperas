// The release packages (`packRelease.mjs`, `npm run pack:release`) made into tarballs, installed into scratch prefixes with `npm install -g --prefix` and run: the platform package holds the binary only; the main package installs
// the binary of the platform as its command `aperas` (the postinstall), and with `--ignore-scripts`, or with no platform package, the command is the launcher that runs the Node CLI. Each installed command prints the version,
// runs `tree` against a scratch service, and runs a verb that runs on Node (`service status`). The numbers (sizes, seconds) are printed once. Builds the client and the payload (with the webapp), so it runs in the `release` suite, outside a bare `verify`.
// A scratch service only, and scratch prefixes, a scratch HOME and a scratch npm cache: never the real service, `~/.local/bin` or the npm cache of the user.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, stopScratchServices, type ServiceIsolation } from '../support/serviceHarness.ts';

const CLI_DIR = join(import.meta.dirname, '..', '..', '..');
const MONOREPO = join(CLI_DIR, '..', '..');
interface Tarball { name: string; version: string; file: string; bytes: number; unpackedBytes: number; files: string[] }
interface Pack { packRelease(o: { monorepoDir?: string; outDir: string; web?: boolean; log?: (line: string) => void }): Promise<{ version: string; tarballs: Tarball[]; seconds: number }>; oneVersion(v: Record<string, string | undefined>): string }
const { packRelease, oneVersion } = (await import(pathToFileURL(join(CLI_DIR, 'packRelease.mjs')).href)) as Pack;
const cargoPath = (await import(pathToFileURL(join(MONOREPO, 'packages', 'client', 'scripts', 'cargo.mjs')).href)) as { hasCargo(): boolean };
type Installed = { bin: string; lib: string; seconds: number };
const VERSION = (JSON.parse(readFileSync(join(CLI_DIR, 'package.json'), 'utf8')) as { version: string }).version;

describe('the release packages, packed and installed into scratch prefixes', { skip: !cargoPath.hasCargo() && 'no cargo on this machine' }, () => {
  let scratch = '';
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let tarballs: Tarball[] = [];
  let packSeconds = 0;
  let both: Installed;
  let ignored: Installed;
  let alone: Installed;
  const numbers: string[] = [];

  const run = (command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => {
    const r = spawnSync(command, args, { cwd: options.cwd ?? scratch, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env: { ...process.env, ...options.env } });
    assert.equal(r.error, undefined, String(r.error));
    return { stdout: r.stdout, stderr: r.stderr, status: r.status ?? -1 };
  };
  /** `npm install -g` of the tarballs into a prefix of its own, with a HOME and a cache of its own and no network; gives the bin directory of the prefix and the seconds it took. */
  const install = (name: string, files: string[], flags: string[] = []): Installed => {
    const prefix = join(scratch, name);
    const home = join(scratch, `${name}-home`);
    mkdirSync(home, { recursive: true });
    const t = Date.now();
    const r = run('npm', ['install', '-g', '--prefix', prefix, '--offline', '--no-audit', '--no-fund', '--loglevel=error', ...flags, ...files], { env: { HOME: home, npm_config_cache: join(home, 'cache'), LD_LIBRARY_PATH: '' } });
    assert.equal(r.status, 0, `npm install: ${r.stdout}${r.stderr}`);
    return { bin: join(prefix, 'bin', 'aperas'), lib: join(prefix, 'lib', 'node_modules'), seconds: (Date.now() - t) / 1000 };
  };
  const aperas = (bin: string, args: string[]) => run(bin, args, { cwd: fx.root, env: { APERAS_CWD: fx.root } });
  const tar = (name: string): Tarball => { const t = tarballs.find((x) => x.name === name); assert.ok(t, `a tarball of ${name}`); return t; };
  const isElf = (file: string): boolean => readFileSync(file).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));

  before(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'aperas-release-'));
    const made = await packRelease({ outDir: join(scratch, 'tarballs'), log: () => {} });
    tarballs = made.tarballs;
    packSeconds = made.seconds;
    both = install('both', [tar('aperas').file, tar('aperas-linux-x64').file]);
    ignored = install('ignored', [tar('aperas').file, tar('aperas-linux-x64').file], ['--ignore-scripts']);
    alone = install('alone', [tar('aperas').file]);
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
    // The scratch service is started by the installed package itself: its bundle is the service, so every command below meets the code it was installed with.
    const started = aperas(both.bin, ['service', 'start']);
    assert.equal(started.status, 0, started.stdout + started.stderr);
  });
  after(async () => {
    try { await stopScratchServices(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally {
        fx.cleanup();
        rmSync(scratch, { recursive: true, force: true });
        console.log(`[release] ${numbers.join('; ')}`);
      }
    }
  });

  test('the pack makes the two tarballs, the platform one holding the binary only and the main one the launcher, the postinstall, the payload and the documents', () => {
    assert.deepEqual(tarballs.map((t) => t.name), ['aperas-linux-x64', 'aperas']);
    for (const t of tarballs) assert.equal(t.version, VERSION);
    assert.deepEqual([...tar('aperas-linux-x64').files].sort(), ['LICENSE', 'bin/aperas', 'package.json']);
    const main = tar('aperas').files;
    for (const f of ['package.json', 'install.js', 'bin/aperas', 'dist/aperas.js', 'dist/web/index.html', 'dist/skills/aperas/SKILL.md', 'dist/skills/aperas/references/documentation.md', 'dist/agents/claude/aperas-coder.md', 'README.md', 'openapi.yaml', 'LICENSE', 'CHANGELOG.md']) assert.ok(main.includes(f), `${f} is in the main package`);
    assert.ok(!main.some((f) => f === 'aperas.js' || f.endsWith('.pyc') || f.includes('__pycache__')), 'nothing outside dist/ and the listed files');
    numbers.push(`pack ${packSeconds.toFixed(1)} s`, ...tarballs.map((t) => `${t.name}-${t.version}.tgz ${t.bytes} bytes (${t.unpackedBytes} unpacked, ${t.files.length} files)`));
  });

  test('the manifests: the main package depends on the platform package at its exact version, and the platform package is for linux x64 only', () => {
    const read = (t: Tarball): Record<string, any> => {
      const r = spawnSync('tar', ['-xzOf', t.file, 'package/package.json'], { encoding: 'utf8' });
      return JSON.parse(r.stdout);
    };
    const main = read(tar('aperas'));
    assert.deepEqual(main.optionalDependencies, { 'aperas-linux-x64': VERSION });
    assert.deepEqual(main.bin, { aperas: 'bin/aperas' });
    assert.equal(main.scripts.postinstall, 'node install.js');
    const platform = read(tar('aperas-linux-x64'));
    assert.deepEqual([platform.os, platform.cpu], [['linux'], ['x64']]);
    assert.equal(platform.version, VERSION);
  });

  test('both tarballs installed: the command is the binary, and it prints the version, runs tree on a scratch service, and runs a verb that runs on Node', () => {
    const { bin, lib, seconds } = both;
    numbers.push(`install of both ${seconds.toFixed(1)} s`);
    const real = realpathSync(bin);
    assert.ok(real.startsWith(realpathSync(lib)), `the command is a link into the package: ${real}`);
    assert.ok(isElf(real), 'the postinstall replaced the launcher with the binary');
    assert.ok((statSync(real).mode & 0o111) !== 0, 'executable');
    assert.equal(statSync(real).size, statSync(join(lib, 'aperas-linux-x64', 'bin', 'aperas')).size, 'the binary of the platform package');
    const version = aperas(bin, ['--version']);
    assert.deepEqual([version.status, version.stdout.trim(), version.stderr], [0, `aperas ${VERSION}`, '']);
    let t = Date.now();
    const tree = aperas(bin, ['tree', 'cmd_demo', '--depth', '1']);
    numbers.push(`tree through the binary ${Date.now() - t} ms`);
    assert.equal(tree.status, 0, tree.stderr);
    assert.match(tree.stdout, /alpha\.md/);
    t = Date.now();
    const status = aperas(bin, ['service', 'status']);
    numbers.push(`service status (Node verb, through ../dist/aperas.js) ${Date.now() - t} ms`);
    assert.equal(status.status, 0, status.stdout + status.stderr);
    assert.match(status.stdout, /^ready/);
    assert.match(status.stdout, new RegExp(`version: ${VERSION.replace(/\./g, '\\.')}`));
    const help = aperas(bin, ['skill', '--help']);
    assert.equal(help.status, 0, help.stderr);
  });

  test('installed with --ignore-scripts, the command is the launcher: it runs the Node CLI, prints the version, runs tree, and says nothing wrong', () => {
    const { bin, seconds } = ignored;
    numbers.push(`install with --ignore-scripts ${seconds.toFixed(1)} s`);
    const real = realpathSync(bin);
    assert.ok(!isElf(real), 'the launcher stays');
    assert.match(readFileSync(real, 'utf8'), /^#!\/usr\/bin\/env node\n/);
    const version = aperas(bin, ['--version']);
    assert.deepEqual([version.status, version.stdout.trim(), version.stderr], [0, `aperas ${VERSION}`, '']);
    const t = Date.now();
    const tree = aperas(bin, ['tree', 'cmd_demo', '--depth', '1']);
    numbers.push(`tree through the launcher ${Date.now() - t} ms`);
    assert.deepEqual([tree.status, tree.stderr], [0, '']);
    assert.match(tree.stdout, /alpha\.md/);
    const binary = aperas(realpathSync(both.bin), ['tree', 'cmd_demo', '--depth', '1']);
    assert.equal(tree.stdout, binary.stdout, 'the launcher and the binary print the same tree');
    const status = aperas(bin, ['service', 'status']);
    assert.equal(status.status, 0, status.stdout + status.stderr);
    assert.match(status.stdout, /^ready/);
  });

  test('installed with no platform package, the install does not fail and the command is the launcher', () => {
    const { bin } = alone;
    assert.ok(!isElf(realpathSync(bin)));
    const version = aperas(bin, ['--version']);
    assert.deepEqual([version.status, version.stdout.trim(), version.stderr], [0, `aperas ${VERSION}`, '']);
  });

  test('the postinstall never fails an install: with the command file not replaceable it leaves the launcher and ends 0', () => {
    const dir = join(scratch, 'postinstall');
    mkdirSync(dir, { recursive: true });
    const r = spawnSync('tar', ['-xzf', tar('aperas').file, '-C', dir], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    rmSync(join(dir, 'package', 'bin'), { recursive: true });
    mkdirSync(join(dir, 'package', 'bin', 'aperas'), { recursive: true }); // a directory where the file belongs
    mkdirSync(join(dir, 'package', 'node_modules'), { recursive: true });
    const ran = run('node', ['install.js'], { cwd: join(dir, 'package') });
    assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', '']);
    assert.ok(lstatSync(join(dir, 'package', 'bin', 'aperas')).isDirectory());
  });

  test('versions that differ stop the pack, naming each place', () => {
    assert.equal(oneVersion({ a: '1.0.0', b: '1.0.0' }), '1.0.0');
    assert.throws(() => oneVersion({ 'packages/cli/package.json': '0.5.0', 'packages/client/Cargo.toml': '0.5.1' }), /the versions differ: packages\/cli\/package\.json 0\.5\.0, packages\/client\/Cargo\.toml 0\.5\.1/);
  });
});
