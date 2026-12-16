// The unit tests of the thin client (`monorepo/packages/client`), run by `cargo test` through the package's own script. Skipped on a machine with no cargo, where the build of the client is left out.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

interface Cargo { hasCargo(): boolean; cargoEnv(): NodeJS.ProcessEnv }
const { hasCargo, cargoEnv } = (await import(pathToFileURL(join(import.meta.dirname, '..', '..', '..', '..', 'client', 'scripts', 'cargo.mjs')).href)) as Cargo;

const CLIENT_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'client');

describe('the thin client builds and its unit tests pass', { skip: !hasCargo() && 'no cargo on this machine' }, () => {
  test('cargo build --release and cargo test --release', () => {
    for (const args of [['build', '--release'], ['test', '--release']]) {
      const r = spawnSync('node', [join(CLIENT_DIR, 'scripts', 'cargo.mjs'), ...args], { encoding: 'utf8', env: cargoEnv(), timeout: 300_000 });
      assert.equal(r.status, 0, `cargo ${args.join(' ')}:\n${r.stdout}${r.stderr}`);
    }
  });

  test('the client build of `refreshBuilt` puts the binary `aperas` in a directory, executable, and it prints the version', async () => {
    const { buildClient } = (await import(pathToFileURL(join(CLIENT_DIR, '..', 'cli', 'refreshBuilt.mjs')).href)) as { buildClient(monorepoDir: string, nextDir: string): void };
    const dir = mkdtempSync(join(tmpdir(), 'aperas-client-built-'));
    try {
      buildClient(join(CLIENT_DIR, '..', '..'), dir);
      assert.ok(existsSync(join(dir, 'aperas')));
      assert.ok((statSync(join(dir, 'aperas')).mode & 0o111) !== 0);
      const r = spawnSync(join(dir, 'aperas'), ['--version'], { encoding: 'utf8' });
      assert.match(r.stdout, /^aperas \d+\.\d+\.\d+/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
