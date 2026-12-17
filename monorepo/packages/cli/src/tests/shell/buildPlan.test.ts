// What `build.mjs` ships (`buildPlan.mjs`, which the build imports): the fields of `dist/package.json` and the explicit list of what `dist` ships, the filter that keeps a Python bytecode cache
// out of the copied skills, and the agent definitions (each host's pair, listed, copied to `dist/agents/<host>/`, and a missing one failing the build). `build:aperas` also runs a `vite build` of the webapp, which is too slow for a test, so the copy is run here with the same `cpSync` options on a scratch tree; the real build and
// `npm pack --dry-run` in `dist` are run by hand before a release. The last case reads the repository: every name the list gives exists at the place the build copies it from.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CLI_DIR = join(import.meta.dirname, '..', '..', '..');
const REPO = join(CLI_DIR, '..', '..', '..');

interface BuildPlan {
  DIST_FILES: string[];
  PAYLOAD_DIR_FILES: string[];
  PACKAGE_FILES: string[];
  PLATFORMS: { os: string; cpu: string; target: string }[];
  platformPackageName(p: { os: string; cpu: string }): string;
  platformPackageJson(p: { os: string; cpu: string }, version: string, license?: string): Record<string, any>;
  distPackageJson(version: string, license?: string): Record<string, any>;
  shipsFromSkill(src: string): boolean;
  AGENT_NAMES: string[];
  AGENT_HOSTS: string[];
  agentFiles(): { host: string; name: string; from: string; to: string }[];
  copyAgentFiles(repoRoot: string, distDir: string): string[];
}
const plan = (await import(pathToFileURL(join(CLI_DIR, 'buildPlan.mjs')).href)) as BuildPlan;

describe('the package that the build ships', () => {
  let scratch: string;
  before(() => { scratch = mkdtempSync(join(tmpdir(), 'aperas-buildplan-')); });
  after(() => { rmSync(scratch, { recursive: true, force: true }); });

  test('the package.json of the package aperas carries the name, the version, the command, the postinstall, the platform packages at the exact version, the node it runs on, the repository, the homepage, the bug tracker and the explicit list of files', () => {
    const cli = JSON.parse(readFileSync(join(CLI_DIR, 'package.json'), 'utf-8')) as { version: string; license: string };
    const pkg = plan.distPackageJson(cli.version, cli.license);
    assert.equal(pkg.name, 'aperas');
    assert.equal(pkg.version, cli.version);
    assert.equal(pkg.license, 'Unlicense');
    assert.deepEqual(pkg.bin, { aperas: 'bin/aperas' });
    assert.deepEqual(pkg.scripts, { postinstall: 'node install.js' });
    assert.deepEqual(pkg.optionalDependencies, { 'aperas-linux-x64': cli.version });
    assert.deepEqual(pkg.engines, { node: '>=22' });
    assert.deepEqual(pkg.repository, { type: 'git', url: 'git+https://github.com/bixycler/Aperas.git' });
    assert.equal(pkg.homepage, 'https://github.com/bixycler/Aperas#readme');
    assert.deepEqual(pkg.bugs, { url: 'https://github.com/bixycler/Aperas/issues' });
    assert.deepEqual(pkg.files, ['bin', 'install.js', 'dist', 'README.md', 'openapi.yaml', 'LICENSE', 'CHANGELOG.md']);
    assert.notEqual(pkg.files, plan.PACKAGE_FILES, 'a copy, so that a caller cannot change the list');
    assert.equal(plan.distPackageJson('1.2.3').license, 'Unlicense', 'the license defaults');
  });

  test('the platforms: the one table names each platform package, and the package of a platform is for that operating system and processor only', () => {
    assert.deepEqual(plan.PLATFORMS, [{ os: 'linux', cpu: 'x64', target: 'x86_64-unknown-linux-gnu' }]);
    assert.equal(plan.platformPackageName(plan.PLATFORMS[0]), 'aperas-linux-x64');
    const pkg = plan.platformPackageJson(plan.PLATFORMS[0], '1.2.3');
    assert.deepEqual([pkg.name, pkg.version, pkg.os, pkg.cpu, pkg.license, pkg.files], ['aperas-linux-x64', '1.2.3', ['linux'], ['x64'], 'Unlicense', ['bin', 'LICENSE']]);
    assert.deepEqual(plan.PAYLOAD_DIR_FILES.filter((n) => !plan.DIST_FILES.includes(n)), [], 'every file that goes to dist/ of the package is one the payload builds');
    for (const name of ['launcher.mjs', 'install.js']) assert.ok(existsSync(join(CLI_DIR, 'npm', name)), `packages/cli/npm/${name}`);
    assert.match(readFileSync(join(CLI_DIR, 'npm', 'launcher.mjs'), 'utf8'), /^#!\/usr\/bin\/env node\n/);
  });

  test('a __pycache__ directory and a .pyc file in a skill are not copied, and the rest is', () => {
    const skill = join(scratch, 'skills', 'aperas');
    mkdirSync(join(skill, 'scripts', '__pycache__'), { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), 'skill');
    writeFileSync(join(skill, 'scripts', 'tool.py'), 'print()');
    writeFileSync(join(skill, 'scripts', 'stray.pyc'), 'x');
    writeFileSync(join(skill, 'scripts', '__pycache__', 'tool.cpython-314.pyc'), 'x');
    writeFileSync(join(skill, 'scripts', '__pycache__', 'note.txt'), 'x');
    const out = join(scratch, 'dist', 'skills', 'aperas');
    cpSync(skill, out, { recursive: true, filter: plan.shipsFromSkill });
    assert.equal(readFileSync(join(out, 'SKILL.md'), 'utf-8'), 'skill');
    assert.equal(readFileSync(join(out, 'scripts', 'tool.py'), 'utf-8'), 'print()');
    assert.equal(existsSync(join(out, 'scripts', '__pycache__')), false, 'the directory');
    assert.equal(existsSync(join(out, 'scripts', 'stray.pyc')), false, 'the file');
  });

  test('the agent definitions: the list names each host\'s pair, the copy puts them in dist/agents/<host>/ as they are, and a missing one fails the build', () => {
    assert.deepEqual(plan.agentFiles().map((f) => f.to), [
      'agents/claude/aperas-coder.md', 'agents/claude/aperas-grapher.md', 'agents/agents/aperas-coder.md', 'agents/agents/aperas-grapher.md',
    ]);
    assert.deepEqual(plan.agentFiles().map((f) => f.from), [
      '.claude/agents/aperas-coder.md', '.claude/agents/aperas-grapher.md', '.agents/agents/aperas-coder.md', '.agents/agents/aperas-grapher.md',
    ]);
    assert.ok(plan.DIST_FILES.includes('agents'), 'dist/agents is in the files the package ships, so that npm pack lists it');
    const dist = join(scratch, 'agentdist');
    const copied = plan.copyAgentFiles(REPO, dist);
    assert.deepEqual(copied, plan.agentFiles().map((f) => f.to));
    for (const f of plan.agentFiles()) assert.equal(readFileSync(join(dist, f.to), 'utf-8'), readFileSync(join(REPO, f.from), 'utf-8'), f.to);
    assert.deepEqual(readdirSync(join(dist, 'agents')).sort(), ['agents', 'claude']);

    const fake = join(scratch, 'fakerepo');
    mkdirSync(join(fake, '.claude', 'agents'), { recursive: true });
    mkdirSync(join(fake, '.agents', 'agents'), { recursive: true });
    for (const f of plan.agentFiles()) writeFileSync(join(fake, f.from), 'x');
    rmSync(join(fake, '.agents', 'agents', 'aperas-grapher.md'));
    assert.throws(() => plan.copyAgentFiles(fake, join(scratch, 'faildist')), /\.agents\/agents\/aperas-grapher\.md is an agent definition the package ships, and it is missing/);
    assert.equal(existsSync(join(scratch, 'faildist')), false, 'nothing is copied when one is missing');
  });

  test('the files the build copies from the repository are there: the package README, the openapi.yaml, the license and the changelog', () => {
    for (const name of ['README.md', 'openapi.yaml']) assert.ok(existsSync(join(CLI_DIR, name)), `packages/cli/${name}`);
    for (const name of ['LICENSE', 'CHANGELOG.md']) assert.ok(existsSync(join(REPO, name)), name);
  });
});
