/**
 * What the dev server (`vite.config.ts`) needs to stand in front of the real service: it prints one JSON
 * line, `{httpPort, tokenPath, projectId, graphId, name}`, after making sure the service of the caller's
 * project is running. A separate `tsx` process rather than code in `vite.config.ts` because Vite's config
 * loader cannot load a `.ts` file of a workspace package (`ERR_UNKNOWN_FILE_EXTENSION`), while `tsx` is the
 * loader every `kg*.ts` entrypoint already runs under.
 *
 * The page it fronts gets the same object the service's own page gets (`window.__APERAS__`, see
 * `staticServe.ts`), and its `/v1` calls are proxied to the service's TCP port with the token added.
 */
import { ensureServiceRunning } from '@aperas/cli/service/serviceClient';
import { readLock, getTokenPath } from '@aperas/cli/service/serviceLock';
import { resolveProjectConfig } from '@aperas/core/graphConfig';

await ensureServiceRunning();
const lock = readLock();
if (lock === null) throw new Error('The service is running but its lock cannot be read.');
const project = resolveProjectConfig();
console.log(JSON.stringify({
  httpPort: lock.httpPort,
  tokenPath: getTokenPath(),
  projectId: project.projectId,
  graphId: project.defaultGraph,
  name: project.name,
}));
process.exit(0);
