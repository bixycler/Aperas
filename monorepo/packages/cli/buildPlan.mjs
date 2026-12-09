/**
 * What `build.mjs` ships, kept apart from the build so a test can check it without a `vite build`:
 * the fields of `dist/package.json`, the explicit list of what `dist` ships, the filter that
 * keeps a Python bytecode cache out of the copied skills, and the agent definitions the package
 * carries for the hosts that read an agent directory.
 */

import { basename, join } from 'node:path';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

/** Everything `dist` ships, by name: a stray file left in `dist` cannot reach the registry. */
export const DIST_FILES = ['aperas.js', 'web', 'skills', 'agents', 'README.md', 'LICENSE', 'CHANGELOG.md'];

/** The `package.json` written into `dist` for the `aperas` package of version `version`. */
export function distPackageJson(version, license) {
  return {
    name: 'aperas',
    version,
    license: license || 'Unlicense',
    type: 'module',
    bin: { aperas: './aperas.js' },
    engines: { node: '>=22' },
    repository: { type: 'git', url: 'git+https://github.com/bixycler/Aperas.git' },
    homepage: 'https://github.com/bixycler/Aperas#readme',
    bugs: { url: 'https://github.com/bixycler/Aperas/issues' },
    files: [...DIST_FILES],
  };
}

/** `cpSync`'s `filter` for the skills: a `__pycache__` directory and a `*.pyc` file are left out. */
export function shipsFromSkill(src) {
  return basename(src) !== '__pycache__' && !src.endsWith('.pyc');
}

/** The agent definitions the package ships, by file name (`kgSkill.ts` holds the same list; a test keeps the two together). */
export const AGENT_NAMES = ['aperas-coder.md', 'aperas-grapher.md'];
/** The hosts whose agent directory the definitions are written for: each host's pair is read from `<repo>/.<host>/agents/` (the frontmatter differs by host) and shipped as `agents/<host>/<name>`. */
export const AGENT_HOSTS = ['claude', 'agents'];

/** Every agent file the build ships: where it is read from (relative to the repository root) and where it lands (relative to `dist`). */
export function agentFiles() {
  return AGENT_HOSTS.flatMap((host) => AGENT_NAMES.map((name) => ({ host, name, from: join(`.${host}`, 'agents', name), to: join('agents', host, name) })));
}

/** Copies each host's pair of definitions from `repoRoot` into `distDir`; a name the list gives and the repository lacks fails the build. Gives the `to` paths copied. */
export function copyAgentFiles(repoRoot, distDir) {
  const files = agentFiles();
  for (const { from } of files) {
    if (!existsSync(join(repoRoot, from))) throw new Error(`[build:aperas] ${from} is an agent definition the package ships, and it is missing`);
  }
  for (const { from, to } of files) {
    mkdirSync(join(distDir, to, '..'), { recursive: true });
    copyFileSync(join(repoRoot, from), join(distDir, to));
  }
  return files.map((f) => f.to);
}

/** The skills the package ships (`skills/<name>` of the repository, to `dist/skills/<name>`); the built copy of the service holds the same ones. */
export const BUNDLED_SKILLS = ['aperas', 'aperas-orchestrator', 'aperas-grapher', 'aperas-coder', 'kg-doc-ingest'];

/** The files of the built copy of the service (`monorepo/.built/current/`), by name: the bundle, the package.json `--version` reads, the record of the build, the webapp's build, and the skills and agent definitions the bundle's `skill install` reads beside itself. */
export const BUILT_FILES = ['aperas.js', 'package.json', 'build.json', 'web', 'skills', 'agents'];

/** The `package.json` of a built copy: the name and the version, what `aperas --version` reads next to the bundle. */
export function builtPackageJson(version) {
  return { name: 'aperas', version, type: 'module' };
}

function collectFiles(dir, out, skip) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (skip(full)) continue;
    if (entry.isDirectory()) collectFiles(full, out, skip);
    else out.push(full);
  }
}

/** The hash of the source tree a build is made from: the content (not the mtimes) of the source of the CLI (without its tests), of the core and of the webapp, and the `package.json` of each, with each path relative to `monorepoDir`. Two builds of one tree have one hash. */
export function sourceTreeHash(monorepoDir) {
  const packages = join(monorepoDir, 'packages');
  const testsDir = join(packages, 'cli', 'src', 'tests');
  const files = [];
  for (const dir of ['cli/src', 'core/src', 'web/src']) {
    if (existsSync(join(packages, dir))) collectFiles(join(packages, dir), files, (f) => f === testsDir);
  }
  for (const pkg of ['cli', 'core', 'web']) {
    const f = join(packages, pkg, 'package.json');
    if (existsSync(f)) files.push(f);
  }
  files.sort();
  const hash = createHash('sha1');
  for (const f of files) hash.update(`${f.slice(monorepoDir.length)}\0`).update(readFileSync(f)).update('\0');
  return hash.digest('hex').slice(0, 12);
}

/** The shim of the built copy (`aperas.built`, to be installed as `~/.local/bin/aperas`): runs the bundle with the caller's directory as `APERAS_CWD` and `LD_LIBRARY_PATH` unset, as the shim of the source does, with no `cd`. With no bundle it says that a refresh is needed and exits 1; it never falls back to the source. */
export function shimText(monorepoDir, builtDir = join(monorepoDir, '.built')) {
  const bundle = join(builtDir, 'current', 'aperas.js');
  return `#!/bin/sh
here=$(pwd)
bundle=${shellQuote(bundle)}
if [ ! -f "$bundle" ]; then
  echo "aperas: there is no built copy at $bundle; run: npm run refresh:built (in ${monorepoDir}), or use aperas-src for the source" >&2
  exit 1
fi
exec env -u LD_LIBRARY_PATH APERAS_CWD="\${APERAS_CWD:-$here}" node "$bundle" "$@"
`;
}

function shellQuote(s) { return `'${s.replace(/'/g, `'\\''`)}'`; }
