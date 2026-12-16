#!/usr/bin/env node
// Runs `cargo <args>` in this package with `~/.cargo/bin` on the PATH (the Rust installer of the project was run with `--no-modify-path`, so a shell does not have it), never editing a profile.
// Exits 127 with a plain message when there is no cargo at all.
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export function cargoEnv() {
  return { ...process.env, PATH: `${join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin')}${delimiter}${process.env.PATH ?? ''}` };
}

/** Whether a cargo can be run with the PATH of `cargoEnv`. */
export function hasCargo() {
  return spawnSync('cargo', ['--version'], { env: cargoEnv(), encoding: 'utf8' }).status === 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!hasCargo()) { console.error('client: no cargo found (looked on the PATH and in ~/.cargo/bin)'); process.exit(127); }
  const r = spawnSync('cargo', process.argv.slice(2), { cwd: join(dirname(fileURLToPath(import.meta.url)), '..'), env: cargoEnv(), stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
