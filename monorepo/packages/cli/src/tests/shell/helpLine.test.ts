// The pointer to the HTTP API at the end of the help: `aperas --help`, `aperas serve --help` and `aperas service --help` each print it as their last line, and the line names the routes the service serves. The help needs no service
// and no project: the scratch directory has no config and the runtime directory is a scratch one that must still not exist afterwards.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HTTP_API_HELP_LINE } from '../../kgHelp';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');
const LINE = 'HTTP API: /v1 on the port of the service (httpPort, default 2736); docs at /v1/docs and the OpenAPI file at /v1/openapi.yaml, both with no credential; see the README.';

describe('the HTTP API line of the help', () => {
  let scratch: string;
  let env: NodeJS.ProcessEnv;
  before(() => {
    scratch = mkdtempSync(join(tmpdir(), 'aperas-helpline-'));
    env = { ...process.env, XDG_RUNTIME_DIR: join(scratch, 'run'), APERAS_HTTP_PORT: '45988', APERAS_CWD: scratch };
    delete env.NODE_TEST_CONTEXT;
  });
  after(() => { rmSync(scratch, { recursive: true, force: true }); });

  test('the line is the one the user asked for', () => { assert.equal(HTTP_API_HELP_LINE, LINE); });

  for (const args of [['--help'], ['serve', '--help'], ['service', '--help']]) {
    test(`aperas ${args.join(' ')} ends with it`, () => {
      const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, ...args], { encoding: 'utf8', env, timeout: 30_000, killSignal: 'SIGKILL' });
      assert.equal(r.status, 0, r.stderr);
      const lines = r.stdout.trimEnd().split('\n');
      assert.equal(lines[lines.length - 1], LINE);
      assert.equal(lines[lines.length - 2], '', 'set apart by a blank line');
    });
  }

  test('no run directory was made: the service was not looked at', () => { assert.equal(existsSync(join(scratch, 'run')), false); });
});
