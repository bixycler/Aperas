#!/usr/bin/env node
/**
 * The refresh of the built copy of the service (AperasKG design/packaging.md, "The built copy of the service"): `npm run refresh:built` in `monorepo/`.
 *
 * It builds into `.built/next/` — the esbuild call of `build.mjs` (`bundle.mjs`), the webapp's `vite build` copied to `next/web/` (unless `--no-web`), the skills and agent definitions beside
 * the bundle as in `dist/`, a `package.json` with the version, a `build.json` with the time and the source hash of the build — runs `node next/aperas.js --version` as a smoke test, and swaps
 * with two renames (`current` to `previous`, `next` to `current`, since a directory does not replace a non-empty directory in one rename). A build, a web build or a smoke test that fails
 * fails the whole refresh: `next/` is discarded and `current` stays as it was. The client, the Rust binary of `packages/client`, is built in release mode and copied to `next/aperas`, beside the bundle: it is the one entry `aperas`,
 * and runs `aperas.js` from its own directory for the verbs that need Node. It is the file to install as `aperas` (a symbolic link to `.built/current/aperas`, since the client looks for `aperas.js` beside the path it runs from, links followed).
 *
 * A running service holds its bundle open and reads only `web/` by path, so a refresh changes nothing it runs; `--restart` adds `aperas service restart` (given only after the user's yes).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLED_SKILLS, builtPackageJson, copyAgentFiles, shipsFromSkill, sourceTreeHash } from './buildPlan.mjs';
import { bundleCli } from './bundle.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** The environment of a command of the built copy: the same as the shim's, with `LD_LIBRARY_PATH` out of it. */
function cleanEnv() {
  const env = { ...process.env };
  delete env.LD_LIBRARY_PATH;
  return env;
}

/** The default client build: `cargo build --release` of `packages/client` (through its own script, which finds cargo) and the binary `aperas` copied to `<nextDir>/aperas`. Throws when there is no cargo or the build fails. */
export function buildClient(monorepoDir, nextDir) {
  const clientDir = join(monorepoDir, 'packages', 'client');
  const r = spawnSync(process.execPath, [join(clientDir, 'scripts', 'cargo.mjs'), 'build', '--release', '--locked'], { encoding: 'utf8', env: cleanEnv(), timeout: 600_000, killSignal: 'SIGKILL' });
  if (r.status !== 0) throw new Error(`the build of the client failed (exit ${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(-8).join('\n')}`);
  copyFileSync(join(clientDir, 'target', 'release', 'aperas'), join(nextDir, 'aperas'));
  chmodSync(join(nextDir, 'aperas'), 0o755);
}

/** The default smoke test: the new bundle runs and prints its own version, and so does the client beside it (its own, the crate's version, which a test keeps equal to the package's). */
export function smokeTest(nextDir, version) {
  const r = spawnSync(process.execPath, [join(nextDir, 'aperas.js'), '--version'], { encoding: 'utf8', env: cleanEnv(), timeout: 30_000, killSignal: 'SIGKILL' });
  if (r.status !== 0) throw new Error(`the smoke test failed: node ${join(nextDir, 'aperas.js')} --version exited ${r.status}: ${(r.stderr || r.stdout).trim()}`);
  if (!r.stdout.includes(version)) throw new Error(`the smoke test failed: node aperas.js --version printed "${r.stdout.trim()}", not the version ${version}`);
  if (existsSync(join(nextDir, 'aperas'))) {
    const c = spawnSync(join(nextDir, 'aperas'), ['--version'], { encoding: 'utf8', env: cleanEnv(), timeout: 30_000, killSignal: 'SIGKILL' });
    if (c.status !== 0 || !c.stdout.includes(version)) throw new Error(`the smoke test failed: ${join(nextDir, 'aperas')} --version exited ${c.status} and printed "${c.stdout.trim()}", not the version ${version}`);
  }
}

/**
 * Builds `<builtDir>/next`, smoke-tests it and swaps it in. Options, all but `monorepoDir` optional (the rest are for a test on a scratch directory):
 * `builtDir` (default `<monorepoDir>/.built`); `web` (default true: build the webapp); `webCommand` (default `npm run build` in `packages/web`, a `[file, ...args]`) and `webDir`; `entry` (the bundle's entry file);
 * `client(monorepoDir, nextDir)` (default `buildClient`: puts the client binary at `<nextDir>/aperas`); `smoke(nextDir, version)`; `log(line)`. Gives `{ builtAt, sourceHash, version, seconds: { bundle, web, total }, builtDir }`; throws, with `next/` discarded and `current` as it was, when a step fails.
 */
export async function refreshBuilt({ monorepoDir, builtDir = join(monorepoDir, '.built'), web = true, webCommand = ['npm', 'run', 'build'], webDir = join(monorepoDir, 'packages', 'web'), entry, client = buildClient, smoke = smokeTest, log = console.log }) {
  const cliDir = join(monorepoDir, 'packages', 'cli');
  const repoRoot = join(monorepoDir, '..');
  const nextDir = join(builtDir, 'next');
  const currentDir = join(builtDir, 'current');
  const previousDir = join(builtDir, 'previous');
  const t0 = Date.now();
  const seconds = { bundle: 0, web: 0, total: 0 };
  const version = JSON.parse(readFileSync(join(cliDir, 'package.json'), 'utf-8')).version;
  mkdirSync(builtDir, { recursive: true });
  rmSync(nextDir, { recursive: true, force: true });
  mkdirSync(nextDir, { recursive: true });
  let info;
  try {
    const sourceHash = sourceTreeHash(monorepoDir); // the tree as it is when the build starts
    await bundleCli(cliDir, join(nextDir, 'aperas.js'), { ...(entry ? { entry } : {}), logLevel: 'warning' });
    seconds.bundle = (Date.now() - t0) / 1000;
    log(`[refresh:built] bundle built in ${seconds.bundle.toFixed(1)} s`);
    const tc = Date.now();
    client(monorepoDir, nextDir);
    log(`[refresh:built] client built in ${((Date.now() - tc) / 1000).toFixed(1)} s`);
    if (web) {
      const tw = Date.now();
      execFileSync(webCommand[0], webCommand.slice(1), { cwd: webDir, stdio: 'inherit', env: cleanEnv() });
      cpSync(join(webDir, 'dist'), join(nextDir, 'web'), { recursive: true });
      seconds.web = (Date.now() - tw) / 1000;
      log(`[refresh:built] web build done in ${seconds.web.toFixed(1)} s`);
    }
    for (const skill of BUNDLED_SKILLS) cpSync(join(repoRoot, 'skills', skill), join(nextDir, 'skills', skill), { recursive: true, filter: shipsFromSkill });
    copyAgentFiles(repoRoot, nextDir);
    for (const doc of ['README.md', 'openapi.yaml']) copyFileSync(join(cliDir, doc), join(nextDir, doc));
    writeFileSync(join(nextDir, 'package.json'), JSON.stringify(builtPackageJson(version), null, 2) + '\n');
    info = { builtAt: new Date().toISOString(), sourceHash, version };
    writeFileSync(join(nextDir, 'build.json'), JSON.stringify(info, null, 2) + '\n');
    smoke(nextDir, version);
  } catch (err) {
    rmSync(nextDir, { recursive: true, force: true });
    throw err;
  }
  // The swap: two renames, with the first undone if the second fails.
  rmSync(previousDir, { recursive: true, force: true });
  const hadCurrent = existsSync(currentDir);
  if (hadCurrent) renameSync(currentDir, previousDir);
  try {
    renameSync(nextDir, currentDir);
  } catch (err) {
    if (hadCurrent) renameSync(previousDir, currentDir);
    rmSync(nextDir, { recursive: true, force: true });
    throw err;
  }
  seconds.total = (Date.now() - t0) / 1000;
  log(`[refresh:built] ${currentDir} is now the build of ${info.builtAt} (source ${info.sourceHash}), refreshed in ${seconds.total.toFixed(1)} s${hadCurrent ? `; the build before is in ${previousDir}` : ''}`);
  return { ...info, seconds, builtDir };
}

/** What `aperas service status --json` of the built copy says of the running service, for the message after a refresh; null when it cannot be read (no service, no project at this directory). It only looks. */
function runningBuild(builtDir, cwd) {
  const r = spawnSync(process.execPath, [join(builtDir, 'current', 'aperas.js'), 'service', 'status', '--json'], { cwd, encoding: 'utf8', env: cleanEnv(), timeout: 20_000, killSignal: 'SIGKILL' });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return null; }
}

async function main() {
  const args = process.argv.slice(2);
  const known = new Set(['--no-web', '--restart']);
  for (const a of args) if (!known.has(a)) { console.error(`refresh:built: unknown option ${a} (known: --no-web, --restart)`); process.exit(2); }
  const monorepoDir = join(here, '..', '..');
  let result;
  try {
    result = await refreshBuilt({ monorepoDir, web: !args.includes('--no-web') });
  } catch (err) {
    console.error(`[refresh:built] FAILED, the build in current is as it was: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const st = runningBuild(result.builtDir, monorepoDir);
  if (args.includes('--restart')) {
    const r = spawnSync(process.execPath, [join(result.builtDir, 'current', 'aperas.js'), 'service', 'restart'], { cwd: monorepoDir, stdio: 'inherit', env: cleanEnv() });
    process.exit(r.status ?? 1);
  }
  if (st && st.state && st.state !== 'stopped') {
    const running = st.build ? `the build of ${st.build.builtAt}` : `a source build (code ${st.codeFingerprint ?? 'unknown'})`;
    console.log(`[refresh:built] the running service (pid ${st.pid}) still runs ${running}; the new build of ${result.builtAt} runs after: aperas service restart (the user's to approve), or npm run refresh:built -- --restart`);
  } else {
    console.log('[refresh:built] no service is running: the next service start takes the new build');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
