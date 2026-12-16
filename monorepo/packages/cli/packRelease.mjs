#!/usr/bin/env node
/**
 * The release packages of `aperas`, written as tarballs and never published: `npm run pack:release -- --out <dir>` in `monorepo/` (`--no-web` leaves the webapp out of the payload).
 *
 * Two kinds of package come out (design/packaging.md's Distribution section):
 * - `aperas-<os>-<cpu>-<version>.tgz` for each platform of `PLATFORMS` (`buildPlan.mjs`): the binary of the client, built from `packages/client` with `cargo build --release`, as `bin/aperas`, restricted by `os` and `cpu`;
 * - `aperas-<version>.tgz`: the Node CLI as the payload in `dist/` (`payload.mjs`), a command `bin/aperas` that is a launcher of the Node CLI, and a `postinstall` (`install.js`) that replaces the launcher with the binary of the
 *   platform package when that package is installed. Each platform package is an optional dependency at the exact version.
 *
 * The build fails when the versions of the packages and of the crate differ, or when this machine is not the platform a package is for (the binary is built for the machine it runs on).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_FILES, PAYLOAD_DIR_FILES, PLATFORMS, distPackageJson, platformPackageJson, platformPackageName } from './buildPlan.mjs';
import { buildPayload } from './payload.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function cleanEnv() {
  const env = { ...process.env };
  delete env.LD_LIBRARY_PATH;
  return env;
}

/** The versions the release is made of: the packages of the workspace and the crate of the client, by where each is read. */
export function releaseVersions(monorepoDir) {
  const pkg = (...parts) => JSON.parse(readFileSync(join(monorepoDir, ...parts, 'package.json'), 'utf8')).version;
  const cargo = readFileSync(join(monorepoDir, 'packages', 'client', 'Cargo.toml'), 'utf8');
  const crate = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/ms.exec(cargo)?.[1];
  return { 'monorepo/package.json': pkg(), 'packages/cli/package.json': pkg('packages', 'cli'), 'packages/client/package.json': pkg('packages', 'client'), 'packages/client/Cargo.toml': crate };
}

/** The one version of the release; throws, naming each place and its version, when they differ. */
export function oneVersion(versions) {
  const distinct = new Set(Object.values(versions));
  if (distinct.size !== 1 || distinct.has(undefined)) {
    throw new Error(`[pack:release] the versions differ: ${Object.entries(versions).map(([where, v]) => `${where} ${v ?? '(none)'}`).join(', ')}`);
  }
  return [...distinct][0];
}

/** `cargo build --release --locked` of `packages/client` through its own script, and the path of the binary it makes. Throws when the build fails. */
export function buildBinary(monorepoDir) {
  const clientDir = join(monorepoDir, 'packages', 'client');
  const r = spawnSync(process.execPath, [join(clientDir, 'scripts', 'cargo.mjs'), 'build', '--release', '--locked'], { encoding: 'utf8', env: cleanEnv(), timeout: 600_000, killSignal: 'SIGKILL' });
  if (r.status !== 0) throw new Error(`[pack:release] the build of the client failed (exit ${r.status}): ${(r.stderr || r.stdout).trim().split('\n').slice(-8).join('\n')}`);
  return join(clientDir, 'target', 'release', 'aperas');
}

/** `npm pack` of `dir` into `outDir`: the tarball's path, size and file list. */
function pack(dir, outDir) {
  const r = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', outDir], { cwd: dir, encoding: 'utf8', env: cleanEnv(), timeout: 120_000, killSignal: 'SIGKILL' });
  if (r.status !== 0) throw new Error(`[pack:release] npm pack in ${dir} failed (exit ${r.status}): ${(r.stderr || r.stdout).trim()}`);
  const [info] = JSON.parse(r.stdout);
  return { name: info.name, version: info.version, file: join(outDir, info.filename), bytes: statSync(join(outDir, info.filename)).size, unpackedBytes: info.unpackedSize, files: info.files.map((f) => f.path) };
}

/**
 * Builds the packages and writes their tarballs into `outDir`. Gives `{ version, tarballs: [{ name, version, file, bytes, unpackedBytes, files }], seconds }` (the platform packages first, the main package last);
 * throws, leaving no tarball in `outDir`, when a version differs, the machine is not a platform of the list, or a build fails. `web: false` leaves the webapp out of the payload; `log(line)`.
 */
export async function packRelease({ monorepoDir = resolve(here, '..', '..'), outDir, web = true, log = console.log }) {
  const t0 = Date.now();
  const cliDir = join(monorepoDir, 'packages', 'cli');
  const version = oneVersion(releaseVersions(monorepoDir));
  const license = JSON.parse(readFileSync(join(cliDir, 'package.json'), 'utf8')).license;
  for (const platform of PLATFORMS) {
    if (platform.os !== process.platform || platform.cpu !== process.arch) {
      throw new Error(`[pack:release] the binary of ${platformPackageName(platform)} is built on ${platform.os} ${platform.cpu} and this machine is ${process.platform} ${process.arch}`);
    }
  }
  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(out, '.stage-')); // inside `outDir`: nothing is made anywhere else
  try {
    const binary = buildBinary(monorepoDir);
    const probe = spawnSync(binary, ['--version'], { encoding: 'utf8', env: cleanEnv(), timeout: 30_000, killSignal: 'SIGKILL' });
    if (probe.status !== 0 || !probe.stdout.includes(version)) throw new Error(`[pack:release] the binary prints "${(probe.stdout || probe.stderr).trim()}" for --version, not the version ${version}`);
    log(`[pack:release] the client is built (${(statSync(binary).size / 1024).toFixed(0)} KiB)`);

    const staged = [];
    for (const platform of PLATFORMS) {
      const dir = join(stage, platformPackageName(platform));
      mkdirSync(join(dir, 'bin'), { recursive: true });
      copyFileSync(binary, join(dir, 'bin', 'aperas'));
      chmodSync(join(dir, 'bin', 'aperas'), 0o755);
      copyFileSync(join(monorepoDir, '..', 'LICENSE'), join(dir, 'LICENSE'));
      writeFileSync(join(dir, 'package.json'), JSON.stringify(platformPackageJson(platform, version, license), null, 2) + '\n');
      staged.push(dir);
    }

    const payload = join(stage, 'payload');
    await buildPayload({ cliDir, distDir: payload, web, quiet: true, log });
    const main = join(stage, 'aperas');
    mkdirSync(join(main, 'bin'), { recursive: true });
    mkdirSync(join(main, 'dist'), { recursive: true });
    copyFileSync(join(cliDir, 'npm', 'launcher.mjs'), join(main, 'bin', 'aperas'));
    chmodSync(join(main, 'bin', 'aperas'), 0o755);
    copyFileSync(join(cliDir, 'npm', 'install.js'), join(main, 'install.js'));
    for (const name of PAYLOAD_DIR_FILES) cpSync(join(payload, name), join(main, 'dist', name), { recursive: true });
    for (const name of PACKAGE_FILES.filter((n) => !['bin', 'install.js', 'dist'].includes(n))) copyFileSync(join(payload, name), join(main, name));
    writeFileSync(join(main, 'package.json'), JSON.stringify(distPackageJson(version, license), null, 2) + '\n');
    staged.push(main);
    rmSync(payload, { recursive: true, force: true });

    // The tarballs are made in the staging directory and moved, so that a failure leaves no tarball in `outDir`.
    const made = join(stage, 'tarballs');
    mkdirSync(made);
    const tarballs = staged.map((dir) => pack(dir, made));
    for (const t of tarballs) {
      const target = join(out, t.file.slice(made.length + 1));
      try { renameSync(t.file, target); } catch { copyFileSync(t.file, target); }
      t.file = target;
      log(`[pack:release] ${target} (${t.bytes} bytes, ${t.files.length} files)`);
    }
    return { version, tarballs, seconds: (Date.now() - t0) / 1000 };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const outDir = at >= 0 ? args[at + 1] : undefined;
  if (!outDir) { console.error('Usage: npm run pack:release -- --out <directory> [--no-web]'); process.exit(2); }
  try {
    const r = await packRelease({ outDir, web: !args.includes('--no-web') });
    console.log(`[pack:release] ${r.tarballs.length} tarballs of version ${r.version} in ${r.seconds.toFixed(1)} s, none published`);
  } catch (e) {
    console.error(e.message ?? e);
    process.exit(1);
  }
}
