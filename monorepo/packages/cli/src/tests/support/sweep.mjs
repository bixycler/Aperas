// The runner's net under the tests' own: after a run, and when the runner is itself signalled, every `service.ts` process (or bundle service, `--__service`) that a test of this run left behind is stopped. A test stops its service in its `after` and the harness
// kills it at the process's exit, but a test process killed by the per-file timeout or from outside runs neither. A process is a test's own when its command line names `service.ts`, its environment names a project (`APERAS_CWD`)
// under the system's temporary directory and carries the marker of this run (`APERAS_VERIFY_RUN`, set by the runner for the test processes and inherited by what they start). The working service has a project outside the
// temporary directory and no marker, so it is never one; neither is a service of another run. Linux only (`/proc`); elsewhere nothing is found.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';

export const RUN_MARKER_ENV = 'APERAS_VERIFY_RUN';

const isUnder = (path, dir) => {
  const rel = relative(dir, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

/** The pids of the processes of a service of this run: see the head of this file. `parent` is the scratch parent (the temporary directory by default). */
export function scratchServicePids(marker, parent = tmpdir()) {
  if (!existsSync('/proc/self/environ') || !marker) return [];
  const dirs = new Set([resolve(parent)]);
  try { dirs.add(realpathSync(parent)); } catch { /* none */ }
  const pids = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    try {
      { const cmdline = readFileSync(`/proc/${name}/cmdline`, 'utf8'); if (!cmdline.includes('service.ts') && !cmdline.includes('--__service')) continue; } // a service of the source or of a bundle
      const env = readFileSync(`/proc/${name}/environ`, 'utf8').split('\0');
      if (!env.includes(`${RUN_MARKER_ENV}=${marker}`)) continue;
      const cwd = env.find((e) => e.startsWith('APERAS_CWD='))?.slice('APERAS_CWD='.length);
      if (cwd && [...dirs].some((d) => isUnder(resolve(cwd), d))) pids.push(Number(name));
    } catch { /* the process ended, or is not ours */ }
  }
  return pids;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Stops the services of this run that remain: SIGTERM, then SIGKILL after `graceMs` for those still there. Returns the pids that were found. */
export async function sweepScratchServices(marker, { parent = tmpdir(), graceMs = 3000 } = {}) {
  const pids = scratchServicePids(marker, parent);
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && pids.some(alive)) await wait(25);
  for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  return pids;
}
