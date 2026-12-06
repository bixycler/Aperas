#!/usr/bin/env node
/**
 * Builds the publishable `aperas` bundle (AperasKG/artifacts/design/packaging.md's Distribution
 * section): `esbuild` bundles `src/aperas.ts` (pulling in `@aperas/core` transitively — nothing in
 * `packages/core` is published on its own) into one plain-JS file with no external dependency. The result is a self-contained
 * `dist/` — its own minimal `package.json` (name `aperas`, a `bin` entry, no dependency) — never touching this package's own dev-mode `package.json`/`exports` (still
 * pointing at `.ts` source for the workspace, unaffected by any of this).
 *
 * Also builds `packages/web` (`vite build`) and copies its `dist/` to `dist/web/`, sibling to the
 * CLI bundle itself (Slice 16, planning/webapp.md) — `aperas serve`'s production listener
 * (`service.ts#resolveWebRoot`) looks there first, so the packaged binary can serve the webapp with
 * no separate install step. Web build failures are fatal here, same as a CLI build failure: a
 * package with no webapp in it isn't the self-contained artifact this script promises.
 *
 * Also copies the end-user-facing skills (`skills/aperas` and its three role skills,
 * `skills/kg-doc-ingest` — this repo's own other skills, e.g. `solidjs`/`terminusdb`, are dev-only
 * and never bundled) to `dist/skills/`,
 * sibling to the bundle — `kgSkill.ts#resolveSkillsRoot` looks there first, the same
 * built-vs-source-fallback shape as `resolveWebRoot()`. Without this, an agent working against an
 * `npm install`ed `aperas` has the binary but none of the graph-first discipline the skill encodes —
 * `aperas skill install` (below) is what actually closes that gap for an end user.
 *
 * Also copies the two role agents' definitions, each host's pair from this repo's own
 * `.claude/agents/` and `.agents/agents/` (their frontmatter differs), to `dist/agents/<host>/` —
 * `kgSkill.ts#resolveAgentsRoot` looks there first; a name the list gives and the repository lacks
 * fails the build.
 *
 * Run via `node packages/cli/build.mjs` (or `npm run build:aperas` from the repo root).
 */

import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, rmSync, cpSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DIST_FILES, copyAgentFiles, distPackageJson, shipsFromSkill } from './buildPlan.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliDir = __dirname;
const distDir = join(cliDir, 'dist');
const webDir = join(cliDir, '..', 'web');

const cliPkg = JSON.parse(readFileSync(join(cliDir, 'package.json'), 'utf-8'));

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

await build({
  entryPoints: [join(cliDir, 'src', 'aperas.ts')],
  outfile: join(distDir, 'aperas.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'info',
});
chmodSync(join(distDir, 'aperas.js'), 0o755);

console.log('[build:aperas] Building packages/web (vite build)...');
execFileSync('npm', ['run', 'build'], { cwd: webDir, stdio: 'inherit' });
cpSync(join(webDir, 'dist'), join(distDir, 'web'), { recursive: true });
console.log(`[build:aperas] Copied ${join(webDir, 'dist')} -> ${join(distDir, 'web')}`);

cpSync(join(cliDir, 'README.md'), join(distDir, 'README.md'));

const repoRoot = join(cliDir, '..', '..', '..'); // packages/cli -> packages -> monorepo -> repo root
cpSync(join(repoRoot, 'LICENSE'), join(distDir, 'LICENSE'));
cpSync(join(repoRoot, 'CHANGELOG.md'), join(distDir, 'CHANGELOG.md'));

const BUNDLED_SKILLS = ['aperas', 'aperas-orchestrator', 'aperas-grapher', 'aperas-coder', 'kg-doc-ingest'];
for (const skill of BUNDLED_SKILLS) {
  cpSync(join(repoRoot, 'skills', skill), join(distDir, 'skills', skill), {
    recursive: true,
    filter: shipsFromSkill, // a `__pycache__/` or `*.pyc` left in a skill by a local run never ships
  });
}
console.log(`[build:aperas] Copied skills/{${BUNDLED_SKILLS.join(',')}} -> ${join(distDir, 'skills')}`);

const copiedAgents = copyAgentFiles(repoRoot, distDir);
console.log(`[build:aperas] Copied the agent definitions ${copiedAgents.join(', ')} -> ${distDir}`);

const distPkg = distPackageJson(cliPkg.version, cliPkg.license);
writeFileSync(join(distDir, 'package.json'), JSON.stringify(distPkg, null, 2) + '\n', 'utf-8');

for (const name of DIST_FILES) {
  if (!existsSync(join(distDir, name))) throw new Error(`[build:aperas] dist/${name} is named in "files" and is missing`);
}

console.log(`[build:aperas] Wrote ${join(distDir, 'aperas.js')} + ${join(distDir, 'package.json')}`);
