// `aperas service status` dumps the locks (design/packaging.md, "`aperas service status` only reads"): every field of the lock of the run directory (`apeironngn.lock`), in the text under the lock's own names and, in `--json`, as
// `lock`, the lock as the file holds it; and the lock beside each mirror (`<Apeiron>/.state/service.lock`, which holds the run directory only) as one element of `mirrorLocks`, `{ graph, path, lock }`, and one block of the text
// headed `mirror lock <graph id> (<path>):`, `none` when there is none. A stale or another graph's lock is dumped as it is: it is data, and the state word is the one it always was. The service is the real scratch service of
// `support/serviceHarness.ts` (scratch run directory, port and both roots, asserted before anything starts); the locks of the later cases are written by the test, with a process of the test that lives standing for the
// service. The text and the JSON are read from the command itself, run as a process under `tsx`. The status of a project of two mirrors is in `severalMirrors.test.ts`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCRATCH_PROJECT_ID, makeFixtureStore, projectPairs, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { formatStatus, serviceStatus, type ServiceStatus } from '../../kgService';
import { computeCodeFingerprint } from '../../service/codeVersion';
import { readCliVersion } from '../../cliVersion';
import { getLockPath, getRunDir, getSocketPath, getTokenPath, isProcessAlive, mirrorLockPath, readLock, realPairs, realRoot, type LockInfo } from '../../service/serviceLock';
import { resolveProjectConfig } from '@aperas/core/graphConfig';
import { PROTOCOL, STORED_SHAPE, SERVICE_OPS, sortedPairs } from '../../service/serviceProtocol';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');

describe('aperas service status: the locks', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  const children: ChildProcess[] = [];
  /** Runs the command `aperas service status [--json]` as the user would, in the scratch environment. */
  function cli(...args: string[]): { status: number | null; stdout: string; stderr: string } {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'service', 'status', ...args], { encoding: 'utf8', env, timeout: 30_000, killSignal: 'SIGKILL' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  const json = (r: { stdout: string }): ServiceStatus => {
    assert.equal(r.stdout.trimEnd().split('\n').length, 1, 'one line');
    return JSON.parse(r.stdout) as ServiceStatus;
  };
  /** A process of the test that lives for a while and answers nothing, to stand for a service whose lock exists. */
  function livePid(): number {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 120000)'], { stdio: 'ignore' });
    children.push(child);
    return child.pid!;
  }
  /** The lock file as it is, parsed. */
  const lockFile = (): Record<string, unknown> => JSON.parse(readFileSync(getLockPath(), 'utf-8'));
  const mirrorFile = (): Record<string, unknown> => JSON.parse(readFileSync(mirrorLockPath(realRoot(fx.apeironRoot)), 'utf-8'));
  /** The id of the graph of the one content mirror of the scratch project, and the ids of the threads graph and the views graph. */
  const graphId = (): string => resolveProjectConfig().mirrors[0]!.graphId;
  const graphIds = (): string[] => [graphId(), resolveProjectConfig().threads.graphId, resolveProjectConfig().views.graphId];
  /** The directory and the lock path of each graph of the project, in the order of the shell. */
  const apeirons = (): string[] => [fx.apeironRoot, fx.threadsApeiron, fx.viewsRoot];
  const mirrorLockPaths = (): string[] => apeirons().map((dir) => mirrorLockPath(realRoot(dir)));
  /** The line the text holds for a field of a dumped lock: the lock's own name, the value as a string or as JSON. */
  const line = (name: string, value: unknown): string => `    ${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`;
  const writeLock = (lock: object): void => {
    mkdirSync(getRunDir(), { recursive: true });
    writeFileSync(getLockPath(), JSON.stringify(lock));
  };
  const clearRunDir = (): void => { for (const p of [getLockPath(), getSocketPath(), getTokenPath()]) if (existsSync(p)) unlinkSync(p); };
  /** A lock of this code's shape that names the project given. */
  const lockOf = (pid: number, identity: { projectId: string; pairs: { apeiron: string; artifacts: string }[] }): LockInfo => ({ pid, socketPath: getSocketPath(), startedAt: new Date(Date.now() - 65_000).toISOString(), status: 'ready', ...identity, httpPort: iso.port, version: readCliVersion(), protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS], codeFingerprint: computeCodeFingerprint() });
  const mine = (): { projectId: string; pairs: { apeiron: string; artifacts: string }[] } => ({ projectId: SCRATCH_PROJECT_ID, pairs: realPairs(fx.pairs) });

  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
  });
  after(async () => {
    for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
    try { if (readLock() !== null && isProcessAlive(readLock()!.pid)) await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('a lock written by a scratch service: the text lists every field of it, and the JSON lock equals the file parsed', async () => {
    const pid = await startService(iso);
    const file = lockFile();
    assert.deepEqual(Object.keys(file), ['pid', 'socketPath', 'startedAt', 'status', 'projectId', 'pairs', 'httpPort', 'version', 'protocol', 'storedShape', 'ops', 'codeFingerprint', 'build'], 'the fields of a lock written by this code (build: null for a service of the source)');
    assert.equal(file.pid, pid);
    const text = cli();
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /^ready\n/);
    assert.ok(text.stdout.includes(`  lock (${getLockPath()}):\n`), text.stdout);
    for (const [name, value] of Object.entries(file)) assert.ok(text.stdout.includes(`\n${line(name, value)}\n`) || text.stdout.endsWith(`\n${line(name, value)}`), `${name} in\n${text.stdout}`);
    const j = json(cli('--json'));
    assert.deepEqual(j.lock, file, 'the lock of the JSON is the file parsed, unchanged');
    for (const key of ['state', 'pid', 'startedAt', 'httpPort', 'projectId', 'pairs', 'configPath', 'runDir', 'version', 'codeFingerprint', 'codeStale', 'settings'] as const) assert.ok(key in j, `the existing key ${key} stays`);
    assert.equal(j.state, 'ready');
    assert.equal(j.pid, pid);
    assert.deepEqual(lockFile(), file, 'the command changed nothing');
  });

  test('the lock beside each graph is dumped: its one field in the text, under a block headed by the graph id, the content mirrors first, then the threads graph, then the views graph; the JSON mirrorLocks has one element for each, whose lock equals the file parsed', () => {
    const file = mirrorFile();
    assert.deepEqual(file, { runDir: iso.runDir }, 'the run directory only');
    const paths = mirrorLockPaths();
    const text = cli().stdout;
    graphIds().forEach((id, i) => assert.ok(text.includes(`\n  mirror lock ${id} (${paths[i]}):\n${line('runDir', iso.runDir)}`), text));
    assert.deepEqual(text.split('\n').filter((l) => l.startsWith('  mirror lock')).map((l) => l.split(' ')[4]), graphIds(), 'one block for each graph, in the order of the shell');
    const j = json(cli('--json'));
    assert.deepEqual(j.mirrorLocks, graphIds().map((graph, i) => ({ graph, path: paths[i], lock: file })));
    assert.ok(!('mirrorLock' in j) && !('mirrorLockPath' in j), 'the singular pair is gone');
  });

  test('without a mirror lock the text says none and the JSON lock of the mirror is null; a stopped service leaves neither lock', async () => {
    assert.equal(await stopService(iso), true);
    const paths = mirrorLockPaths();
    for (const path of paths) assert.equal(existsSync(path), false, `a clean stop removed the mirror lock ${path}`);
    const st = await serviceStatus();
    assert.equal(st.state, 'stopped');
    assert.equal(st.lock, null);
    const none = graphIds().map((graph, i) => ({ graph, path: paths[i], lock: null }));
    assert.deepEqual(st.mirrorLocks, none);
    const text = cli();
    assert.equal(text.status, 3, text.stderr);
    assert.match(text.stdout, /^stopped\n  no service lock in /);
    graphIds().forEach((id, i) => assert.ok(text.stdout.includes(`  mirror lock ${id} (${paths[i]}): none`), text.stdout));
    assert.ok(!text.stdout.includes('\n  lock ('), 'no lock section when there is no lock');
    const j = json(cli('--json'));
    assert.equal(j.lock, null);
    assert.deepEqual(j.mirrorLocks, none);
    assert.equal(formatStatus(st).split('\n').filter((l) => l.startsWith('  mirror lock')).length, 3);
  });

  test('a stale lock (its process is gone) is dumped as it is, with the state word it always had', () => {
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
    assert.ok(!isProcessAlive(dead));
    const stale = lockOf(dead, mine());
    writeLock(stale);
    const r = cli('--json');
    assert.equal(r.status, 3, r.stderr);
    const j = json(r);
    assert.equal(j.state, 'stopped');
    assert.equal(j.staleLock, true);
    assert.deepEqual(j.lock, stale);
    assert.ok(cli().stdout.includes(`\n${line('pid', dead)}\n`));
    clearRunDir();
  });

  test('the other state dumps the lock of the other project, and says which project it serves', () => {
    const elsewhere = { projectId: 'elsewhere.test', pairs: projectPairs(join(fx.root, 'elsewhere'), join(fx.root, 'elsewhere', 'Apeiron'), join(fx.root, 'elsewhere', 'artifacts')) };
    const other = lockOf(livePid(), elsewhere);
    writeLock(other);
    const text = cli();
    assert.equal(text.status, 1, text.stderr);
    assert.match(text.stdout, /^other\n  the service in this run directory serves another project: elsewhere\.test /);
    for (const [name, value] of Object.entries(other)) assert.ok(text.stdout.includes(`\n${line(name, value)}\n`) || text.stdout.endsWith(`\n${line(name, value)}`), `${name} in\n${text.stdout}`);
    const r = cli('--json');
    assert.equal(r.status, 1, r.stderr);
    const j = json(r);
    assert.equal(j.state, 'other');
    assert.deepEqual(j.lock, other, 'the other project\'s lock as the file holds it');
    assert.equal(j.resolvedProjectId, SCRATCH_PROJECT_ID);
    assert.deepEqual(j.resolvedPairs, sortedPairs(mine().pairs));
    assert.equal(j.configPath, fx.configPath);
    assert.deepEqual(lockFile(), other, 'the command changed nothing');
    clearRunDir();
  });

  test('a lock with a field the code does not know is dumped with it, in the text and in the JSON', () => {
    const extra = { ...lockOf(livePid(), mine()), futureField: 'from a later release', futureObject: { nested: [1, 2] }, futureNumber: 7 };
    writeLock(extra);
    const text = cli().stdout;
    for (const [name, value] of Object.entries(extra)) assert.ok(text.includes(`\n${line(name, value)}\n`) || text.endsWith(`\n${line(name, value)}`), `${name} in\n${text}`);
    assert.ok(text.includes('    futureObject: {"nested":[1,2]}'), text);
    const j = json(cli('--json'));
    assert.deepEqual(j.lock, extra);
    assert.deepEqual(Object.keys(j.lock!), Object.keys(extra), 'the fields in the order of the file');
    clearRunDir();
  });

  test('a mirror lock with a field the code does not know is dumped too, a stale one is dumped as it is and left in place, and a file that is not JSON is dumped as its text', () => {
    const path = mirrorLockPath(realRoot(fx.apeironRoot));
    const mirror = { runDir: join(fx.root, 'gone-run'), futureField: true, httpPort: 1234 };
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(mirror));
    try {
      const text = cli().stdout;
      for (const [name, value] of Object.entries(mirror)) assert.ok(text.includes(`\n${line(name, value)}`), `${name} in\n${text}`);
      assert.deepEqual(json(cli('--json')).mirrorLocks[0], { graph: graphId(), path, lock: mirror });
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf-8')), mirror, 'the command left it in place');
      writeFileSync(path, 'not json at all');
      assert.ok(cli().stdout.includes(`  mirror lock ${graphId()} (${path}):\n    not json at all`));
      assert.equal(readFileSync(path, 'utf-8'), 'not json at all', 'and left it');
    } finally { unlinkSync(path); }
  });
});
