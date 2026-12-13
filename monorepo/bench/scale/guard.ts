// The guard of the scale bench: `tsx guard.ts <scratch-dir> [--port N]`. Binds the process to the scratch project (`bindScratchProject`, which refuses unless the project found is the scratch one and
// shares no config, projectId, mirror, run directory or port with this checkout's), then prints the variables a driver must set on every call it makes, as one JSON line. Exit 1 with the refusal on stderr otherwise.
import { bindScratchProject } from '../../packages/cli/src/tests/support/scratchGuard';

const args = process.argv.slice(2);
const dir = args[0];
if (!dir) { console.error('usage: tsx guard.ts <scratch-dir> [--port N]'); process.exit(2); }
const portAt = args.indexOf('--port');
try {
  const scratch = bindScratchProject(dir, portAt >= 0 ? { httpPort: Number(args[portAt + 1]) } : {});
  console.log(JSON.stringify({ APERAS_CWD: scratch.dir, XDG_CACHE_HOME: scratch.cacheDir, APERAS_RUNTIME_DIR: scratch.runtimeDir, httpPort: scratch.httpPort }));
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
