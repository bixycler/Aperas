/**
 * The payload of the package `aperas` (AperasKG/artifacts/design/packaging.md's Distribution section): `esbuild` bundles `src/aperas.ts` (pulling in `@aperas/core` transitively — nothing in
 * `packages/core` is published on its own) into one plain-JS file with no external dependency, `packages/web` is built (`vite build`) and copied to `web/` beside the bundle (`service.ts#resolveWebRoot`
 * looks there first), the end-user-facing skills (`skills/aperas` and its role skills, `skills/kg-doc-ingest`; the repository's other skills are dev-only) go to `skills/`
 * (`kgSkill.ts#resolveSkillsRoot`), the two role agents' definitions of each host to `agents/<host>/` (`resolveAgentsRoot`; a name the list gives and the repository lacks fails the build),
 * and the README, the `openapi.yaml` of the HTTP API, the LICENSE and the CHANGELOG are copied in. Web build failures are fatal, like a CLI build failure: a package with no webapp in it is not the self-contained artifact this promises.
 * `web: false` leaves the webapp out (for a caller that does not need it); `quiet` keeps the output of the web build off standard output.
 */

import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DIST_FILES, BUNDLED_SKILLS, copyAgentFiles, shipsFromSkill } from './buildPlan.mjs';
import { bundleCli } from './bundle.mjs';

/** Builds the payload into `distDir` (emptied first). `cliDir` is `packages/cli`. */
export async function buildPayload({ cliDir, distDir, web = true, quiet = false, log = console.log }) {
  const webDir = join(cliDir, '..', 'web');
  const repoRoot = join(cliDir, '..', '..', '..'); // packages/cli -> packages -> monorepo -> repo root
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  await bundleCli(cliDir, join(distDir, 'aperas.js'));

  if (web) {
    log('[build:aperas] Building packages/web (vite build)...');
    execFileSync('npm', ['run', 'build'], { cwd: webDir, stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit' });
    cpSync(join(webDir, 'dist'), join(distDir, 'web'), { recursive: true });
    log(`[build:aperas] Copied ${join(webDir, 'dist')} -> ${join(distDir, 'web')}`);
  } else {
    mkdirSync(join(distDir, 'web'), { recursive: true });
  }

  cpSync(join(cliDir, 'README.md'), join(distDir, 'README.md'));
  cpSync(join(cliDir, 'openapi.yaml'), join(distDir, 'openapi.yaml'));
  cpSync(join(repoRoot, 'LICENSE'), join(distDir, 'LICENSE'));
  cpSync(join(repoRoot, 'CHANGELOG.md'), join(distDir, 'CHANGELOG.md'));

  for (const skill of BUNDLED_SKILLS) {
    cpSync(join(repoRoot, 'skills', skill), join(distDir, 'skills', skill), {
      recursive: true,
      filter: shipsFromSkill, // a `__pycache__/` or `*.pyc` left in a skill by a local run never ships
    });
  }
  log(`[build:aperas] Copied skills/{${BUNDLED_SKILLS.join(',')}} -> ${join(distDir, 'skills')}`);

  const copiedAgents = copyAgentFiles(repoRoot, distDir);
  log(`[build:aperas] Copied the agent definitions ${copiedAgents.join(', ')} -> ${distDir}`);

  for (const name of DIST_FILES) {
    if (!existsSync(join(distDir, name))) throw new Error(`[build:aperas] dist/${name} is named in the payload and is missing`);
  }
  log(`[build:aperas] Wrote the payload ${join(distDir, 'aperas.js')}`);
}
