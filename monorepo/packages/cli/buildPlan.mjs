/**
 * What `build.mjs` ships, kept apart from the build so a test can check it without a `vite build`:
 * the fields of `dist/package.json`, the explicit list of what `dist` ships, the filter that
 * keeps a Python bytecode cache out of the copied skills, and the agent definitions the package
 * carries for the hosts that read an agent directory.
 */

import { basename, join } from 'node:path';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';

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
