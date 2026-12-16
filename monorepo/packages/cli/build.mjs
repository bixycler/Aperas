#!/usr/bin/env node
/**
 * Builds the payload of the package `aperas` into `packages/cli/dist/` (`payload.mjs`: the bundle, the webapp, the skills, the agent definitions and the documents), for a look at what ships.
 * The packages themselves, the platform binary and the tarballs are made by `packRelease.mjs` (`npm run pack:release`), which builds the payload again into its own staging directory.
 *
 * Run via `node packages/cli/build.mjs` (or `npm run build:aperas` from the repo root).
 */

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildPayload } from './payload.mjs';

const cliDir = dirname(fileURLToPath(import.meta.url));
await buildPayload({ cliDir, distDir: join(cliDir, 'dist') });
