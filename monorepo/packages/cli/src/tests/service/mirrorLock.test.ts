// The lock beside the mirror, `<apeiron>/.state/service.lock`, beside every graph of the project: the content mirror, the threads graph (`.threads/Apeiron/.state/service.lock`) and the views graph (`.views/.state/service.lock`)
// (design/packaging.md, "The mirror lock"; planning/core.md, Batch 17 step 3b, coder turns B1b and B2a): the run directory of the service and nothing else, written by the service
// once it has read the mirror and before it binds anything, removed at a clean stop. A second service on the same mirror through another run directory finds the holder from the runtime lock of the run directory
// the lock names, and refuses to start naming the pid read from there, with the reason in its log and in the text of `aperas service start`, leaving the first lock as it was; the lock of a killed service is stale
// (the run directory is the new service's own, or its runtime lock names a dead pid) and is written over, with the words of its case in the log; a lock carried along by a copy of the mirror is stale there
// (the pairs of the runtime lock do not name the copy) and is written over too. The file is no file of the mirror: the mapping names `.jsonld` files only. The rules themselves, case by case, are in
// `mirrorLockRules.test.ts`. The service is the real one, in the scratch directory of `support/serviceHarness.ts`; the second service is `aperas service start` run under `tsx` with another scratch run directory and port
// and the same project (`APERAS_CWD` is the fixture's).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { SCRATCH_PROJECT_ID, makeFixtureStore, writeScratchConfig, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, serviceLog, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { getLockPath, getSocketPath, getTokenPath, isProcessAlive, mirrorLockPath, readLock, readMirrorLock, realRoot } from '../../service/serviceLock';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });
}

describe('the lock beside the mirror', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let pid = 0;
  const lockFile = (): string => mirrorLockPath(fx.apeironRoot);
  /** The directories of the three graphs of the scratch project, in the order of the shell, and their locks. */
  const apeirons = (): string[] => [fx.apeironRoot, fx.threadsApeiron, fx.viewsRoot];
  const lockFiles = (): string[] => apeirons().map(mirrorLockPath);
  const graphIds = ['tree', `threads.${SCRATCH_PROJECT_ID}`, `views.${SCRATCH_PROJECT_ID}`];
  /** `aperas service <verb>` under `tsx`, with another run directory and port and the same project (the `APERAS_CWD` of this process, which the fixture set). */
  function cli(verb: string, runDir: string, port: number): { status: number | null; stdout: string; stderr: string } {
    const env: NodeJS.ProcessEnv = { ...process.env, APERAS_RUNTIME_DIR: runDir, APERAS_HTTP_PORT: String(port) };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'service', verb], { encoding: 'utf8', env, timeout: 60_000, killSignal: 'SIGKILL' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  const waitDead = async (p: number): Promise<void> => { for (const deadline = Date.now() + 5_000; Date.now() < deadline && isProcessAlive(p); ) await new Promise((r) => setTimeout(r, 20)); };
  /** The processes of this test's own service (`tsx` and its child), as they were after its start: a second service is gone when no other is left. */
  let ours = new Set<number>();
  const start = async (): Promise<number> => { const p = await startService(iso); ours = new Set(leftoverProcesses(iso)); return p; };
  const onlyOurs = async (): Promise<void> => { for (const deadline = Date.now() + 5_000; Date.now() < deadline && leftoverProcesses(iso).some((p) => !ours.has(p)); ) await new Promise((r) => setTimeout(r, 20)); };

  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
  });
  after(async () => {
    try { if (readLock() !== null && isProcessAlive(readLock()!.pid)) await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('a running service holds the lock beside every graph of the project: the run directory and no other field, beside a runtime lock that names the service; the mapping names no such file', async () => {
    for (const file of lockFiles()) assert.equal(existsSync(file), false, `no lock before the start: ${file}`);
    pid = await start();
    for (const dir of apeirons()) {
      assert.deepEqual(JSON.parse(readFileSync(mirrorLockPath(dir), 'utf-8')), { runDir: iso.runDir }, `the file beside ${dir} holds the run directory only`);
      assert.deepEqual(readMirrorLock(dir), { runDir: iso.runDir });
      assert.deepEqual(readdirSync(join(dir, '.state')), ['service.lock'], 'and the .state/ directory holds the lock and nothing else');
    }
    const runtime = readLock();
    assert.deepEqual([runtime?.pid, runtime?.httpPort, runtime?.pairs.map((p) => p.apeiron)], [pid, iso.port, apeirons().map(realRoot)], 'the pid, the port and the real roots of the three graphs are in the runtime lock');
    assert.ok(fx.store.mapping.every((m) => m.file.endsWith('.jsonld')), 'the dump writes the files of the mapping only, which are .jsonld files');
    assert.ok(readdirSync(fx.threadsApeiron).every((n) => n === '.state' || n === 'aperas.graph.json' || n.endsWith('.jsonld')) && readdirSync(fx.viewsRoot).every((n) => n === '.state' || n === 'aperas.graph.json' || n.endsWith('.jsonld')), 'the service writes nothing else in the project graphs');
  });

  test('a second service on the same mirror through another run directory refuses to start: exit 1, the reason names the first (the pid read from its runtime lock, its run directory), and nothing it wrote is left', async () => {
    const runDir2 = join(fx.root, 'run2');
    const before = readFileSync(lockFile(), 'utf-8');
    const r = cli('start', runDir2, await freePort());
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /REFUSING TO START: another service \(pid \d+, run directory .*\) serves the mirror tree \(.*\); stop it first/);
    assert.ok(r.stderr.includes(`pid ${readLock()!.pid}, run directory ${iso.runDir}`) && readLock()!.pid === pid, r.stderr);
    assert.ok(r.stderr.includes(`its lock is ${lockFile()}`), r.stderr);
    const log = readFileSync(join(runDir2, 'service.log'), 'utf-8');
    assert.ok(log.includes('REFUSING TO START: another service'), log);
    assert.equal(existsSync(join(runDir2, 'apeironngn.lock')), false, 'the refused start cleared the lock it claimed');
    await onlyOurs();
    assert.equal(readFileSync(lockFile(), 'utf-8'), before, 'the first lock is still the first\'s, byte for byte: nothing was written over it');
    assert.deepEqual(readdirSync(runDir2).sort(), ['service.log'], 'the run directory of the refused start holds its log only');
    assert.ok(isProcessAlive(pid));
    assert.equal(readLock()?.pid, pid);
  });

  test('the lock beside a project graph alone is enough to refuse: a service of another content mirror that shares the threads graph is refused naming that graph, and writes no lock beside its own mirror', async () => {
    // A project of its own over a content mirror of its own, whose threads graph is the explicit record that names the folder of the first project's threads graph.
    writeFileSync(join(fx.threadsApeiron, 'aperas.graph.json'), JSON.stringify({ graphId: graphIds[1] }));
    const second = join(fx.root, 'second');
    mkdirSync(join(second, 'Apeiron'), { recursive: true });
    mkdirSync(join(second, 'artifacts'), { recursive: true });
    writeScratchConfig(second, { graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: fx.threadsApeiron, artifacts: fx.threadsArtifacts }] });
    const runDir2 = join(second, 'run');
    const env: NodeJS.ProcessEnv = { ...process.env, APERAS_CWD: second, APERAS_RUNTIME_DIR: runDir2, APERAS_HTTP_PORT: String(await freePort()) };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'service', 'start'], { encoding: 'utf8', env, timeout: 60_000, killSignal: 'SIGKILL' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`REFUSING TO START: another service \\(pid ${pid}, run directory .*\\) serves the mirror ${graphIds[1]!.replace(/\./g, '\\.')} \\(`));
    assert.ok(r.stderr.includes(`its lock is ${mirrorLockPath(fx.threadsApeiron)}`), r.stderr);
    assert.equal(existsSync(mirrorLockPath(join(second, 'Apeiron'))), false, 'no lock was written beside the mirror this service does not hold the graphs of, since the holder of any one refuses the start before any is written');
    assert.deepEqual(readMirrorLock(fx.threadsApeiron), { runDir: iso.runDir });
    await onlyOurs();
    assert.ok(isProcessAlive(pid));
    rmSync(join(fx.threadsApeiron, 'aperas.graph.json'));
  });

  test('a clean stop removes the three locks', async () => {
    assert.equal(await stopService(iso), true);
    for (const file of lockFiles()) assert.equal(existsSync(file), false, file);
    assert.equal(readLock(), null);
  });

  test('a service killed leaves a stale lock, which the next start writes over, saying in its log which case it was: the run directory of the new service, then the dead pid of another run directory', async () => {
    const clearRunDir = (): void => { for (const p of [getLockPath(), getSocketPath(), getTokenPath()]) if (existsSync(p)) unlinkSync(p); }; // the stale runtime lock `runStart` would clear on its own; the harness's start wants none there
    pid = await start();
    process.kill(pid, 'SIGKILL');
    await waitDead(pid);
    await onlyOurs();
    for (const dir of apeirons()) assert.deepEqual(readMirrorLock(dir), { runDir: iso.runDir }, `the killed service left its lock beside ${dir}`);
    clearRunDir();
    pid = await start(); // the mirror locks are left as the killed service left them: the service's to overwrite
    for (const dir of apeirons()) assert.deepEqual(readMirrorLock(dir), { runDir: iso.runDir });
    for (const id of graphIds) assert.ok(serviceLog(iso).some((l) => l.includes(`A stale service lock beside the mirror ${id} (run directory ${iso.runDir}) is written over: it names this service's own run directory`) && l.includes('did not stop cleanly')), `${id}: ${serviceLog(iso).join('\n')}`);
    // killed again, and the next service runs through another run directory: the runtime lock it left names a dead pid
    const dead = pid;
    process.kill(pid, 'SIGKILL');
    await waitDead(pid);
    await onlyOurs();
    const runDir2 = join(fx.root, 'run-after-kill');
    const port2 = await freePort();
    const started = cli('start', runDir2, port2);
    try {
      assert.equal(started.status, 0, started.stdout + started.stderr);
      for (const dir of apeirons()) assert.deepEqual(readMirrorLock(dir), { runDir: runDir2 }, `written over with the new run directory: ${dir}`);
      const log = readFileSync(join(runDir2, 'service.log'), 'utf-8');
      for (const id of graphIds) assert.ok(log.includes(`A stale service lock beside the mirror ${id} (run directory ${iso.runDir}) is written over: the service lock of its run directory names a process that is gone (pid ${dead})`), log);
    } finally {
      const stop = cli('stop', runDir2, port2);
      assert.match(stop.stdout, /Stopped/, stop.stdout + stop.stderr);
    }
    for (const file of lockFiles()) assert.equal(existsSync(file), false, file);
    clearRunDir();
  });

  test('a lock carried along by a copy of the mirror names another mirror: a service on the copy writes it over and starts', async () => {
    pid = await start();
    const copyRoot = join(fx.root, 'copy');
    mkdirSync(copyRoot);
    cpSync(fx.apeironRoot, join(copyRoot, 'Apeiron'), { recursive: true });
    cpSync(fx.artifactsRoot, join(copyRoot, 'artifacts'), { recursive: true });
    cpSync(join(fx.root, '.threads'), join(copyRoot, '.threads'), { recursive: true });
    cpSync(fx.viewsRoot, join(copyRoot, '.views'), { recursive: true });
    const original = lockFiles().map((f) => readFileSync(f, 'utf-8'));
    const copied = [join(copyRoot, 'Apeiron'), join(copyRoot, '.threads', 'Apeiron'), join(copyRoot, '.views')];
    for (const dir of copied) assert.deepEqual(readMirrorLock(dir), { runDir: iso.runDir }, `the copy carries the live lock of the original: ${dir}`);
    const runDir2 = join(fx.root, 'run-copy');
    const port2 = await freePort();
    writeScratchConfig(copyRoot); // the copy is a project of its own, with the config of a scratch project
    const env: NodeJS.ProcessEnv = { ...process.env, APERAS_CWD: copyRoot, APERAS_RUNTIME_DIR: runDir2, APERAS_HTTP_PORT: String(port2) };
    delete env.NODE_TEST_CONTEXT;
    const tsx = (verb: string) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'service', verb], { encoding: 'utf8', env, timeout: 60_000, killSignal: 'SIGKILL' });
    const started = tsx('start');
    try {
      assert.equal(started.status, 0, started.stdout + started.stderr);
      for (const dir of copied) assert.deepEqual(readMirrorLock(dir), { runDir: runDir2 });
      const log = readFileSync(join(runDir2, 'service.log'), 'utf-8');
      const served = apeirons().map(realRoot).join(', ');
      for (const id of graphIds) assert.ok(log.includes(`A stale service lock beside the mirror ${id} (run directory ${iso.runDir}) is written over: the service of its run directory serves other mirrors (${served}), not this one: this mirror is a copy`), log);
      assert.deepEqual(lockFiles().map((f) => readFileSync(f, 'utf-8')), original, 'the original locks are untouched');
      assert.equal(readLock()?.pid, pid, 'and so is its service');
    } finally {
      const stop = tsx('stop');
      assert.match(stop.stdout, /Stopped/, stop.stdout + stop.stderr);
      for (const dir of copied) assert.equal(existsSync(mirrorLockPath(dir)), false, `cleared at the stop: ${dir}`);
      rmSync(copyRoot, { recursive: true, force: true });
    }
  });
});
