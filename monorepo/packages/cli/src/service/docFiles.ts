/**
 * Where a document the package ships (`openapi.yaml`, `README.md`) is, for the document routes of the HTTP API (`/v1/openapi.yaml`, `/v1/docs`). `from` is the directory of the running code: the directory of
 * the bundle `aperas.js` once built (esbuild flattens every module's own location to it), `src/service` in the source. The first place that has the file wins:
 * beside the bundle (the built copy `.built/current/`, and `dist/` of the cli package), one level above it (the npm package, `<pkg>/dist/aperas.js` with the documents at `<pkg>/`),
 * or two levels above (the source: `src/service` -> `src` -> `packages/cli/`).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function findDoc(name: string, from: string): string | null {
  for (const candidate of [resolve(from, name), resolve(from, '..', name), resolve(from, '..', '..', name)]) if (existsSync(candidate)) return candidate;
  return null;
}
