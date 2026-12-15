// The settings of the service (design/packaging.md, "Settings of the service"; planning/core.md, Batch 17 step 3b): `httpPort` and `runtimeDir`, each read with the precedence environment,
// then the config the walk-up finds, then the default; the default run directory `${XDG_RUNTIME_DIR:-<tmpdir>}/<projectId>-aperas-<uid>`, made from the `projectId` of the config and from
// nothing else (the `name` is free text for the UI and identifies nothing). No service is started: the resolver is called on scratch configs, and `aperas service status --json` is run once,
// in a scratch project and a scratch run directory, for the settings and the identity it shows (it only looks, and there is no lock in that directory).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveServiceSettings, DEFAULT_HTTP_PORT, type ServiceSettings } from '@aperas/core/graphConfig';
import { getRunDir, resolveHttpPort } from '../../service/serviceLock';
import type { ServiceStatus } from '../../kgService';
import { sortedPairs } from '../../service/serviceProtocol';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');
const VARS = ['APERAS_CWD', 'APERAS_HTTP_PORT', 'APERAS_RUNTIME_DIR', 'XDG_RUNTIME_DIR', 'APERAS_TOMBSTONE_GRACE_SECONDS'] as const;
const uid = typeof process.getuid === 'function' ? `-${process.getuid()}` : '';

describe('the settings of the service', () => {
  let scratch: string;
  const saved: Record<string, string | undefined> = {};
  const config = (dir: string, body: Record<string, unknown>): string => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'aperas.config.json');
    writeFileSync(path, JSON.stringify({ projectId: 'proj.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...body }, null, 2));
    return path;
  };
  /** Clears every variable the resolver reads, then sets `vars`. */
  const env = (vars: Record<string, string> = {}): void => {
    for (const v of VARS) delete process.env[v];
    for (const [k, v] of Object.entries(vars)) process.env[k] = v;
  };

  before(() => {
    for (const v of VARS) saved[v] = process.env[v];
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-settings-')));
    for (let dir = scratch; ; dir = dirname(dir)) {
      assert.equal(existsSync(join(dir, 'aperas.config.json')), false, `an aperas.config.json at ${dir} would be found by a walk from the scratch directory`);
      if (dirname(dir) === dir) break;
    }
  });
  after(() => {
    for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; }
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the defaults: 2736 and $XDG_RUNTIME_DIR/<projectId>-aperas-<uid>, made from the projectId and not from the name; the temporary directory when XDG_RUNTIME_DIR is not set', () => {
    const path = config(join(scratch, 'named'), { projectId: 'my-graph.prj', name: 'A Name: Not Used!' });
    mkdirSync(join(scratch, 'named', 'deep', 'er'), { recursive: true });
    env({ XDG_RUNTIME_DIR: join(scratch, 'xdg') });
    const s = resolveServiceSettings(join(scratch, 'named', 'deep', 'er'));
    assert.equal(s.configPath, path, 'the config is found by the walk up from the starting directory');
    assert.deepEqual([s.projectId, s.name], ['my-graph.prj', 'A Name: Not Used!']);
    assert.deepEqual(s.httpPort, { value: DEFAULT_HTTP_PORT, via: 'default', source: `the built-in ${DEFAULT_HTTP_PORT}` });
    assert.equal(s.runtimeDir.value, join(scratch, 'xdg', `my-graph.prj-aperas${uid}`));
    assert.equal(s.runtimeDir.via, 'default');
    assert.match(s.runtimeDir.source, /XDG_RUNTIME_DIR\/<projectId>-aperas-<uid>, the projectId being my-graph\.prj/);
    env();
    const t = resolveServiceSettings(join(scratch, 'named'));
    assert.equal(t.runtimeDir.value, join(tmpdir(), `my-graph.prj-aperas${uid}`));
    assert.match(t.runtimeDir.source, /^the temporary directory\//);
  });

  test('two projects of one user get two run directories, and the name of the directory of the config plays no part', () => {
    config(join(scratch, 'same-dir-name', 'a'), { projectId: 'a.prj' });
    config(join(scratch, 'same-dir-name', 'b'), { projectId: 'b.prj' });
    env({ XDG_RUNTIME_DIR: join(scratch, 'xdg') });
    assert.equal(resolveServiceSettings(join(scratch, 'same-dir-name', 'a')).runtimeDir.value, join(scratch, 'xdg', `a.prj-aperas${uid}`));
    assert.equal(resolveServiceSettings(join(scratch, 'same-dir-name', 'b')).runtimeDir.value, join(scratch, 'xdg', `b.prj-aperas${uid}`));
  });

  test('the config rung: httpPort and runtimeDir of the config, a relative runtimeDir taken from the directory of the config, an absolute one as it is', () => {
    const path = config(join(scratch, 'cfg'), { httpPort: 52736, runtimeDir: './run' });
    env({ XDG_RUNTIME_DIR: join(scratch, 'xdg') });
    const s = resolveServiceSettings(join(scratch, 'cfg'));
    assert.deepEqual(s.httpPort, { value: 52736, via: 'config', source: path });
    assert.deepEqual(s.runtimeDir, { value: join(scratch, 'cfg', 'run'), via: 'config', source: path });
    config(join(scratch, 'cfg-abs'), { runtimeDir: join(scratch, 'elsewhere') });
    assert.equal(resolveServiceSettings(join(scratch, 'cfg-abs')).runtimeDir.value, join(scratch, 'elsewhere'));
  });

  test('the environment rung: APERAS_HTTP_PORT and APERAS_RUNTIME_DIR over the config over the default; a port that is no port number in the environment is passed over', () => {
    const path = config(join(scratch, 'env'), { httpPort: 52736, runtimeDir: './run' });
    env({ APERAS_HTTP_PORT: '45001', APERAS_RUNTIME_DIR: join(scratch, 'envrun'), XDG_RUNTIME_DIR: join(scratch, 'xdg') });
    const s = resolveServiceSettings(join(scratch, 'env'));
    assert.deepEqual(s.httpPort, { value: 45001, via: 'environment', source: 'APERAS_HTTP_PORT' });
    assert.deepEqual(s.runtimeDir, { value: join(scratch, 'envrun'), via: 'environment', source: 'APERAS_RUNTIME_DIR' });
    env({ APERAS_HTTP_PORT: 'abc', APERAS_RUNTIME_DIR: ' ' });
    const t = resolveServiceSettings(join(scratch, 'env'));
    assert.deepEqual([t.httpPort.value, t.httpPort.via, t.runtimeDir.via], [52736, 'config', 'config'], 'the config rung is next');
    assert.equal(t.configPath, path);
    // the two lock-side readers answer the same, from the caller's directory
    env({ APERAS_HTTP_PORT: '45002', APERAS_RUNTIME_DIR: join(scratch, 'envrun2'), APERAS_CWD: join(scratch, 'env') });
    assert.equal(resolveHttpPort(), 45002);
    assert.equal(getRunDir(), join(scratch, 'envrun2'));
  });

  test('a hint key ("//httpPort") is a comment: the default applies; a value that cannot be the setting is an error that names the file', () => {
    const path = config(join(scratch, 'hint'), { '//httpPort': 52736, '//runtimeDir': './run' });
    env({ XDG_RUNTIME_DIR: join(scratch, 'xdg') });
    const s = resolveServiceSettings(join(scratch, 'hint'));
    assert.equal(s.httpPort.via, 'default');
    assert.equal(s.runtimeDir.via, 'default');
    for (const bad of [{ httpPort: 'abc' }, { httpPort: 0 }, { httpPort: 70000 }, { httpPort: 1.5 }, { runtimeDir: '' }, { runtimeDir: 7 }]) {
      config(join(scratch, 'bad'), bad);
      assert.throws(() => resolveServiceSettings(join(scratch, 'bad')), (e: Error) => e.message.includes(join(scratch, 'bad', 'aperas.config.json')) && /httpPort|runtimeDir/.test(e.message), JSON.stringify(bad));
    }
    assert.equal(path, join(scratch, 'hint', 'aperas.config.json'));
  });

  test('the window of the sweep: 86400 seconds by default, `tombstoneGraceSeconds` of the config over it, `APERAS_TOMBSTONE_GRACE_SECONDS` over both, 0 allowed; a value that is no count of seconds is an error that names the file', () => {
    env();
    const dir = join(scratch, 'grace');
    const path = config(dir, {});
    assert.deepEqual(resolveServiceSettings(dir).tombstoneGraceSeconds, { value: 86400, via: 'default', source: 'the built-in 86400' });
    config(dir, { tombstoneGraceSeconds: 3600 });
    assert.deepEqual(resolveServiceSettings(dir).tombstoneGraceSeconds, { value: 3600, via: 'config', source: path });
    config(dir, { tombstoneGraceSeconds: 0 });
    assert.equal(resolveServiceSettings(dir).tombstoneGraceSeconds.value, 0, 'zero is the immediate delete');
    config(dir, { '//tombstoneGraceSeconds': 5 });
    assert.equal(resolveServiceSettings(dir).tombstoneGraceSeconds.via, 'default', 'a hint key is a comment');
    config(dir, { tombstoneGraceSeconds: 3600 });
    env({ APERAS_TOMBSTONE_GRACE_SECONDS: '60' });
    assert.deepEqual(resolveServiceSettings(dir).tombstoneGraceSeconds, { value: 60, via: 'environment', source: 'APERAS_TOMBSTONE_GRACE_SECONDS' });
    env({ APERAS_TOMBSTONE_GRACE_SECONDS: 'soon' });
    assert.equal(resolveServiceSettings(dir).tombstoneGraceSeconds.via, 'config', 'an environment value that is no count is passed over');
    env();
    for (const bad of [-1, '1d', true]) {
      config(dir, { tombstoneGraceSeconds: bad });
      assert.throws(() => resolveServiceSettings(dir), (err: Error) => err.message.includes(path) && err.message.includes('tombstoneGraceSeconds'));
    }
  });

  test('`aperas service status --json` run from a directory with no config above it refuses and creates nothing; run with APERAS_CWD in a project it names the config, the project id, the pairs and the run directory of the projectId', () => {
    const project = join(scratch, 'status-proj');
    const path = config(project, { projectId: 'status.prj', name: 'Status Project' });
    mkdirSync(join(project, 'Apeiron'), { recursive: true });
    mkdirSync(join(project, 'artifacts'));
    mkdirSync(join(scratch, 'elsewhere'));
    const childEnv: NodeJS.ProcessEnv = { ...process.env, XDG_RUNTIME_DIR: join(scratch, 'xdg') };
    for (const v of VARS) if (v !== 'XDG_RUNTIME_DIR') delete childEnv[v];
    delete childEnv.NODE_TEST_CONTEXT;
    const status = (extra: NodeJS.ProcessEnv, cwd: string) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'service', 'status', '--json'], { encoding: 'utf8', env: { ...childEnv, ...extra }, cwd, timeout: 30_000, killSignal: 'SIGKILL' });

    const refused = status({}, join(scratch, 'elsewhere'));
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /There is no graph: no aperas\.config\.json was found in /);
    assert.ok(refused.stderr.includes(`${join(scratch, 'elsewhere')} (where the search began: the working directory)`), refused.stderr);
    assert.match(refused.stderr, /APERAS_CWD is not set/);
    assert.equal(existsSync(join(scratch, 'xdg')), false, 'the refusal created no run directory');

    const run = status({ APERAS_CWD: project }, join(scratch, 'elsewhere'));
    assert.equal(run.status, 3, run.stdout + run.stderr);
    const st = JSON.parse(run.stdout) as ServiceStatus;
    assert.equal(st.state, 'stopped');
    assert.equal(st.configPath, path);
    assert.equal(st.resolvedProjectId, 'status.prj');
    assert.deepEqual(st.resolvedPairs, sortedPairs([{ apeiron: join(project, 'Apeiron'), artifacts: join(project, 'artifacts') }, { apeiron: join(project, '.threads', 'Apeiron'), artifacts: join(project, '.threads', 'artifacts') }, { apeiron: join(project, '.views'), artifacts: '' }]));
    assert.equal(st.runDir, join(scratch, 'xdg', `status.prj-aperas${uid}`));
    assert.equal(st.settings.runtimeDir.via, 'default');
    assert.deepEqual([st.settings.httpPort.value, st.settings.httpPort.via], [DEFAULT_HTTP_PORT, 'default']);
    assert.deepEqual([st.settings.tombstoneGraceSeconds.value, st.settings.tombstoneGraceSeconds.via], [86400, 'default']);
    assert.equal(existsSync(join(scratch, 'xdg')), false, 'the status created no run directory');
  });

  test('the text of the status names each source, the config found, the project id and the pairs', async () => {
    const { formatStatus, describeSource } = await import('../../kgService');
    const settings: ServiceSettings['httpPort'] = { value: 52736, via: 'config', source: '/p/aperas.config.json' };
    assert.equal(describeSource(settings), 'config /p/aperas.config.json');
    assert.equal(describeSource({ value: 1, via: 'environment', source: 'APERAS_HTTP_PORT' }), 'environment APERAS_HTTP_PORT');
    assert.equal(describeSource({ value: 1, via: 'default', source: 'the built-in 2736' }), 'default: the built-in 2736');
    const st: ServiceStatus = {
      state: 'stopped', staleLock: false, lockStatus: null, pid: null, startedAt: null, uptimeSeconds: null, httpPort: null, projectId: null, pairs: null,
      runDir: '/r', warnings: [], version: '0', codeFingerprint: null, currentCodeFingerprint: 'x', build: null, currentBuild: null, codeStale: false, configPath: '/p/aperas.config.json', resolvedProjectId: 'p.prj',
      resolvedPairs: [{ apeiron: '/g/Apeiron', artifacts: '/g/artifacts' }, { apeiron: '/g/V', artifacts: '' }],
      settings: { httpPort: settings, runtimeDir: { value: '/r', via: 'environment', source: 'APERAS_RUNTIME_DIR' }, tombstoneGraceSeconds: { value: 86400, via: 'default', source: 'the built-in 86400' }, heapMb: { value: 4096, via: 'default', source: 'test' }, search: { value: 'off', via: 'default', source: 'the built-in off' }, perfLog: { value: false, via: 'api', source: '/p/aperas.settings.json' } },
      lockPath: '/r/apeironngn.lock', lock: null, perf: null, runningSearch: null,
      mirrorLocks: [{ graph: 'g.kg', path: '/g/Apeiron/.state/service.lock', lock: null }, { graph: 'threads.p.prj', path: '/g/.threads/Apeiron/.state/service.lock', lock: { runDir: '/r' } }, { graph: 'views.p.prj', path: '/g/V/.state/service.lock', lock: null }],
    };
    const text = formatStatus(st);
    assert.ok(text.includes('  http port: 52736 (config /p/aperas.config.json)'), text);
    assert.ok(text.includes('  tombstone window: 86400 s (default: the built-in 86400)'), text);
    assert.ok(text.includes('  heap: 4096 MB (default: test); the value a start gives the service'), text);
    assert.ok(text.includes('  search: off (default: the built-in off); the value a start gives the service'), text);
    assert.ok(text.includes('  performance log detail: off (api /p/aperas.settings.json); the value a start or a reload gives the service'), text);
    assert.ok(text.includes('  run directory: /r (environment APERAS_RUNTIME_DIR)'), text);
    assert.ok(text.includes('  config: /p/aperas.config.json'), text);
    assert.ok(text.includes('  project id: p.prj'), text);
    assert.ok(text.includes('  graph: /g/Apeiron (artifacts /g/artifacts)') && text.includes('  graph: /g/V (artifacts none)'), text);
    const blocks = text.split('\n').filter((l) => l.startsWith('  mirror lock '));
    assert.deepEqual(blocks, ['  mirror lock g.kg (/g/Apeiron/.state/service.lock): none', '  mirror lock threads.p.prj (/g/.threads/Apeiron/.state/service.lock):', '  mirror lock views.p.prj (/g/V/.state/service.lock): none'], 'one block for each graph, in the order of the list');
    assert.ok(text.endsWith('\n  mirror lock views.p.prj (/g/V/.state/service.lock): none'), text);
    assert.ok(text.includes('  mirror lock threads.p.prj (/g/.threads/Apeiron/.state/service.lock):\n    runDir: /r\n'), text);
    assert.ok(!text.includes('  warning:'), 'no warning line when nothing was passed over');
    assert.ok(formatStatus({ ...st, warnings: ['/p/aperas.settings.json is not valid JSON. It is passed over.'] }).includes('  warning: /p/aperas.settings.json is not valid JSON. It is passed over.'), 'a passed-over file is a line of the status');
  });
});
