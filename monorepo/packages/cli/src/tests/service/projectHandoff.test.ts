// The service is handed the project (design/packaging.md, "The project's id and name", "The caller's directory"; planning/core.md, Batch 17 step 3b, piece 2): the service is not started in the
// project's directory, so `spawnService` gives it `APERAS_CWD` set to the directory of the config the claimer found, and no root and no name; the service finds the same config through the same
// function. A service started by a caller whose working directory has no config above it, with `APERAS_CWD` in the project, reads the config of the project: what shows is the service's environment
// (`APERAS_CWD` and none of the retired variables), its log (the flush intervals and the cap it read at boot), the HTTP listener's route of the views with the token, and `aperas service
// status --json` run in a directory with no config, which finds the service through `APERAS_CWD`. The service is real, in the scratch directory of `support/serviceHarness.ts`, which asserts the
// run directory, the port and the project before anything starts.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, serviceLog, startService, stopService, updateScratchConfig, writeGraphIntervals, type ServiceIsolation } from '../support/serviceHarness.ts';
import { getTokenPath, readLock, realPairs } from '../../service/serviceLock';
import { sortedPairs } from '../../service/serviceProtocol';
import type { ServiceStatus } from '../../kgService';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');
const SETTING_VARS = ['APERAS_HTTP_PORT', 'APERAS_RUNTIME_DIR', 'APERAS_THREAD_SIZE_CAP', 'APERAS_CWD'] as const;

describe('a service started for a project reads the config of that project', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let cwdDir: string;
  let savedCwd: string;

  before(async () => {
    savedCwd = process.cwd();
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    dumpMirror(fx);
    updateScratchConfig(fx, { name: 'Scratch Proj', threadSizeCap: 7 });
    writeGraphIntervals(fx, { main: 4321, projectGraphs: 8765 });
    iso = await isolateService(fx);
    // the working directory of the test, and so of the command that starts the service: a directory with no config above it
    cwdDir = mkdtempSync(join(tmpdir(), 'aperas-nocfg-'));
    for (let dir = cwdDir; ; dir = dirname(dir)) {
      assert.equal(existsSync(join(dir, 'aperas.config.json')), false, `an aperas.config.json at ${dir} would be found by a walk from the working directory`);
      if (dirname(dir) === dir) break;
    }
    process.chdir(cwdDir);
    await startService(iso);
  });
  after(async () => {
    process.chdir(savedCwd);
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); rmSync(cwdDir, { recursive: true, force: true }); }
    }
  });

  test('the service was handed the directory of the config in APERAS_CWD, and none of the retired variables', () => {
    const environ = readFileSync(`/proc/${readLock()!.pid}/environ`, 'utf-8').split('\0');
    assert.ok(environ.includes(`APERAS_CWD=${fx.root}`), 'APERAS_CWD is the directory of the config the claimer found');
    assert.ok(!environ.some((e) => /^APERAS_(APEIRON_ROOT|ARTIFACTS_ROOT|GRAPH_NAME)=/.test(e)), 'no root and no name is passed');
    assert.ok(environ.includes(`APERAS_HTTP_PORT=${iso.port}`) && environ.includes(`APERAS_RUNTIME_DIR=${iso.runDir}`), 'the settings the claimer resolved ride along');
  });

  test('the service read the flush intervals and the thread cap of the project at its boot', () => {
    const log = serviceLog(iso);
    assert.ok(log.some((l) => l.includes('Flush intervals: tree 4321 ms, threads.scratch.test 8765 ms, views.scratch.test 8765 ms.')), log.join('\n'));
    assert.ok(log.some((l) => l.includes('Thread size cap: 7 blocks.')), log.join('\n'));
  });

  test('the HTTP listener answers the page\'s call of the views with the token, in the project\'s own route, and has no /api/graph', async () => {
    const lock = readLock()!;
    const token = readFileSync(getTokenPath(), 'utf-8').trim();
    const views = await fetch(`http://127.0.0.1:${lock.httpPort}/v1/projects/scratch.test/views/list`, { method: 'POST', headers: { 'x-aperas-token': token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(views.status, 200);
    assert.equal(((await views.json()) as { ok: boolean }).ok, true);
    const old = await fetch(`http://127.0.0.1:${lock.httpPort}/api/graph`, { headers: { 'x-aperas-token': token } });
    assert.equal(old.status, 404);
  });

  test('`aperas service status` in a directory with no config, with APERAS_CWD in the project, finds the service: the project\'s port and run directory, the project id and the pairs', () => {
    const env: NodeJS.ProcessEnv = { ...process.env, APERAS_CWD: fx.root };
    for (const v of SETTING_VARS) if (v !== 'APERAS_CWD') delete env[v];
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'service', 'status', '--json'], { encoding: 'utf8', env, cwd: cwdDir, timeout: 30_000, killSignal: 'SIGKILL' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const st = JSON.parse(run.stdout) as ServiceStatus;
    assert.equal(st.state, 'ready');
    assert.deepEqual(st.settings.httpPort, { value: iso.port, via: 'config', source: fx.configPath });
    assert.deepEqual(st.settings.runtimeDir, { value: iso.runDir, via: 'config', source: fx.configPath });
    assert.equal(st.runDir, iso.runDir);
    assert.equal(st.configPath, fx.configPath);
    assert.equal(st.projectId, 'scratch.test');
    assert.deepEqual(st.pairs, sortedPairs(realPairs(fx.pairs)));
    assert.deepEqual(st.resolvedPairs, st.pairs);
    assert.equal(st.pid, readLock()!.pid);
  });
});
