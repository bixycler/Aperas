/**
 * What `build.mjs` ships, kept apart from the build so a test can check it without a `vite build`:
 * the fields of `dist/package.json`, the explicit list of what `dist` ships, the filter that
 * keeps a Python bytecode cache out of the copied skills, and the agent definitions the package
 * carries for the hosts that read an agent directory.
 */

import { basename, join } from 'node:path';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

/** What the build of the payload (`payload.mjs`, `dist/` of the CLI package) holds, by name: the bundle and what it reads beside itself, and the documents. A stray file left in `dist` cannot reach the registry. */
export const DIST_FILES = ['aperas.js', 'web', 'skills', 'agents', 'README.md', 'openapi.yaml', 'LICENSE', 'CHANGELOG.md'];

/** The payload files that go to `dist/` of the package `aperas` (the bundle and what it reads beside itself); the documents go to the package root. */
export const PAYLOAD_DIR_FILES = ['aperas.js', 'web', 'skills', 'agents'];

/** The platforms that have a package of their own: the one place that names them. The package of a platform is `aperas-<os>-<cpu>` (`platformPackageName`) and holds the binary of the client built for `target`. */
export const PLATFORMS = [{ os: 'linux', cpu: 'x64', target: 'x86_64-unknown-linux-gnu' }];

/** The name of the package that holds the binary of a platform. */
export function platformPackageName({ os, cpu }) {
  return `aperas-${os}-${cpu}`;
}

const REPOSITORY = { type: 'git', url: 'git+https://github.com/bixycler/Aperas.git' };

/** The files of the package `aperas` (by name, as `files` of its `package.json`): the launcher, the postinstall, the payload in `dist/` and the documents. */
export const PACKAGE_FILES = ['bin', 'install.js', 'dist', 'README.md', 'openapi.yaml', 'LICENSE', 'CHANGELOG.md'];

/** The `package.json` of the package `aperas` of version `version`: its command is `bin/aperas` (the launcher of the Node CLI, which `install.js` replaces with the binary of the platform when a platform package is installed), and each platform package is an optional dependency at the same version. */
export function distPackageJson(version, license) {
  return {
    name: 'aperas',
    version,
    license: license || 'Unlicense',
    type: 'module',
    bin: { aperas: 'bin/aperas' },
    scripts: { postinstall: 'node install.js' },
    optionalDependencies: Object.fromEntries(PLATFORMS.map((p) => [platformPackageName(p), version])),
    engines: { node: '>=22' },
    repository: { ...REPOSITORY },
    homepage: 'https://github.com/bixycler/Aperas#readme',
    bugs: { url: 'https://github.com/bixycler/Aperas/issues' },
    files: [...PACKAGE_FILES],
  };
}

/** The `package.json` of the package of a platform: the binary only, installed on that operating system and processor and no other. */
export function platformPackageJson(platform, version, license) {
  return {
    name: platformPackageName(platform),
    version,
    description: `The \`aperas\` command for ${platform.os} on ${platform.cpu}: the binary that the package \`aperas\` installs as its command.`,
    license: license || 'Unlicense',
    os: [platform.os],
    cpu: [platform.cpu],
    repository: { ...REPOSITORY },
    homepage: 'https://github.com/bixycler/Aperas#readme',
    bugs: { url: 'https://github.com/bixycler/Aperas/issues' },
    files: ['bin', 'LICENSE'],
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

/** The files of the built copy of the service (`monorepo/.built/current/`), by name: the client (the Rust binary `aperas`, the one entry), the bundle (`aperas.js`, which the client runs for the verbs that need Node and the service), the package.json `--version` reads, the record of the build, the webapp's build, the skills and agent definitions the bundle's `skill install` reads beside itself, and the two documents the service serves at `/v1/docs` and `/v1/openapi.yaml` (the package README and `openapi.yaml`). */
export const BUILT_FILES = ['aperas', 'aperas.js', 'package.json', 'build.json', 'web', 'skills', 'agents', 'README.md', 'openapi.yaml'];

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

