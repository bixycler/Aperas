// The `postinstall` of the package `aperas`: when a platform package that fits this machine is installed (an optional dependency of this package), its binary replaces `bin/aperas`, the launcher that runs the Node CLI.
// It never fails an install: with no platform package, an unreadable one or a file it cannot replace, it leaves the launcher where it is, and says nothing.
import { chmodSync, copyFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  const here = dirname(fileURLToPath(import.meta.url));
  const require = createRequire(import.meta.url);
  const own = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
  for (const name of Object.keys(own.optionalDependencies ?? {})) {
    let manifestPath;
    try { manifestPath = require.resolve(`${name}/package.json`); } catch { continue; }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!(manifest.os ?? []).includes(process.platform) || !(manifest.cpu ?? []).includes(process.arch)) continue;
    const target = join(here, 'bin', 'aperas');
    const staged = `${target}.${process.pid}.tmp`;
    try {
      copyFileSync(join(dirname(manifestPath), 'bin', 'aperas'), staged);
      chmodSync(staged, 0o755);
      renameSync(staged, target); // a rename, so that a link to the command that is already made keeps working
    } catch (e) {
      rmSync(staged, { force: true });
      throw e;
    }
    break;
  }
} catch { /* the launcher stays: the Node CLI runs */ }
