/**
 * Where the migration script of the project graphs is, for the messages that name it (`@aperas/core/legacyState`): `monorepo/scripts/migrate-project-graphs.py` of a checkout of the Aperas repository. The
 * running file is in `monorepo/packages/cli/src/` there; the published package (`aperas.js`) ships no scripts, so a bundle finds none and the messages name the script by its place in the repository.
 */
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATION_SCRIPT_NAME } from '@aperas/core/legacyState';

/** The absolute path of the script when the running code lives in a checkout that has it, else null. `fromUrl` is the location of the running file (`import.meta.url`), a parameter for a test. */
export function migrationScriptPath(fromUrl: string = import.meta.url): string | null {
  const monorepo = resolve(dirname(fileURLToPath(fromUrl)), '..', '..', '..');
  const script = join(monorepo, 'scripts', MIGRATION_SCRIPT_NAME);
  return basename(monorepo) === 'monorepo' && existsSync(script) ? script : null;
}
