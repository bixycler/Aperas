/**
 * The one esbuild call that makes the `aperas` bundle: `build.mjs` (the release package, `dist/`) and `refreshBuilt.mjs` (the built copy of the service, `.built/`) both call it, so the
 * two bundles are the same file made the same way. `src/aperas.ts` pulls in `@aperas/core` transitively; the result is one plain-JS file with no external dependency.
 */
import { build } from 'esbuild';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';

/** Bundles `<cliDir>/src/aperas.ts` (or `entry`, for a test that makes a bundle fail) into `outfile`, executable. */
export async function bundleCli(cliDir, outfile, { entry = join(cliDir, 'src', 'aperas.ts'), logLevel = 'info' } = {}) {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    banner: { js: '#!/usr/bin/env node' },
    logLevel,
  });
  chmodSync(outfile, 0o755);
}
