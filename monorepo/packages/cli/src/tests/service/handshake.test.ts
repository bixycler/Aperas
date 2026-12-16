// The identity handshake (design/packaging.md, "The service's identity and the handshake"; planning/core.md, Batch 17 step 1 and step 3b, piece 11): the lock and the answer to `ping` carry the
// service's `projectId` and the list of its real (`apeiron`, `artifacts`) pairs, its version, protocol (5), stored shape, operations and code fingerprint; every request carries the client's project id, real pairs and protocol.
// A client of another project that reaches this run directory is refused before any command, with both projects named, the difference (the project ids when they differ, else the pairs that one side has
// and the other has not) and the setting to change; the same pairs reached through another symlink (the two shims of this repository), or listed in another order, are allowed; the service refuses a request
// without the fields (older code), with another protocol, or naming another project; `stop` and `restart` refuse before the SIGTERM; `start` refuses a `ready` and a `starting` lock of another project and joins
// neither; `service status` reads `other` (exit 1); and a service of older code (its answer has no identity, or speaks protocol 1) is refused with the word to restart it.
// The service is the real one, in the scratch directory of `support/serviceHarness.ts` (run directory, port and project asserted before anything starts); the other projects are scratch projects beside it whose
// configs name the same run directory and port, so that their clients reach this service, and the clients are the commands run under `tsx` with `APERAS_CWD` in the project they speak for.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { SCRATCH_PROJECT_ID, makeFixtureStore, projectPairs, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, rawRequest, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { getLockPath, getSocketPath, getTokenPath, isProcessAlive, readLock, realPairs, realRoot, type LockInfo } from '../../service/serviceLock';
import { assertLockIsMine, clientIdentity, ping, pingIdentity, HandshakeRefusal, projectIdentityOf } from '../../service/serviceClient';
import { PROTOCOL, STORED_SHAPE, SERVICE_OPS, clientRefusal, clientRefusalOf, identityDifference, sameProject, sortedPairs, type GraphPair, type ProjectIdentity } from '../../service/serviceProtocol';
import { readProjectConfig } from '@aperas/core/graphConfig';
import { readCliVersion } from '../../cliVersion';
import { computeCodeFingerprint } from '../../service/codeVersion';
import { newDb } from '@aperas/core/shell/db';
import { dumpMirror as dumpEngineMirror } from '@aperas/core/shell/mirrorDump';
import type { ServiceStatus } from '../../kgService';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');

describe('the identity handshake', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let pid = 0;
  /** A second scratch project, beside the fixture's, and one with the fixture's project id over that other mirror: both name this run directory and port, so their clients reach this service. */
  let other: { dir: string; apeiron: string; artifacts: string; pairs: GraphPair[] };
  let sameId: string;
  const children: ChildProcess[] = [];
  /** Writes a scratch project whose config names the run directory and the port of the service under test, and gives its directory. */
  function project(dir: string, projectId: string, graphs: unknown): string {
    const where = join(fx.root, dir);
    mkdirSync(where, { recursive: true });
    writeFileSync(join(where, 'aperas.config.json'), JSON.stringify({ projectId, graphs, httpPort: iso.port, runtimeDir: iso.runDir }));
    return where;
  }
  /** Runs `aperas <args>` as a client would, in the scratch environment, for the project in `caller` (the fixture's by default). */
  function cli(args: string[], caller = fx.root): { status: number | null; stdout: string; stderr: string } {
    const env: NodeJS.ProcessEnv = { ...process.env, APERAS_CWD: caller };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, ...args], { encoding: 'utf8', env, cwd: fx.root, timeout: 30_000, killSignal: 'SIGKILL' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  /** The same, without blocking this process: for a case whose server is this very process (`spawnSync` would hold the event loop, and the client's ping would get no answer). */
  function cliAsync(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
      child.on('error', reject);
      child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
  }
  /** Names both projects of the other-project cases: the ids, and the pairs. */
  const namesBoth = (text: string): boolean => text.includes(SCRATCH_PROJECT_ID) && text.includes('other.test') && text.includes(realRoot(fx.apeironRoot)) && text.includes(realRoot(other.apeiron));
  const unchanged = (): void => {
    assert.ok(isProcessAlive(pid), 'the service lives');
    assert.equal(readLock()?.pid, pid, 'its lock is as it was');
  };

  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
    const otherRoot = join(fx.root, 'other');
    other = { dir: otherRoot, apeiron: join(otherRoot, 'Apeiron'), artifacts: join(otherRoot, 'artifacts'), pairs: projectPairs(otherRoot, join(otherRoot, 'Apeiron'), join(otherRoot, 'artifacts')) };
    mkdirSync(other.artifacts, { recursive: true });
    const db = newDb();
    dumpEngineMirror(db.engine, otherRoot, db.mapping);
    project('other', 'other.test', [{ apeiron: 'Apeiron', artifacts: 'artifacts' }]);
    sameId = project('sameid', SCRATCH_PROJECT_ID, [{ apeiron: '../other/Apeiron', artifacts: '../other/artifacts' }]);
    // Two "code roots" that reach the one graph through two symlinks, as `Aperas/AperasKG` and `Aperas.dev/AperasKG` do: each holds a config whose mirror is its own symlink.
    for (const code of ['codeA', 'codeB']) {
      mkdirSync(join(fx.root, code));
      symlinkSync(fx.root, join(fx.root, code, 'AperasKG'));
      // the project graphs are listed through the same symlink, as explicit records found by their ids
      project(code, SCRATCH_PROJECT_ID, [{ apeiron: 'AperasKG/Apeiron', artifacts: 'AperasKG/artifacts' }, { apeiron: 'AperasKG/.threads/Apeiron', artifacts: 'AperasKG/.threads/artifacts' }, { apeiron: 'AperasKG/.views', artifacts: '' }]);
    }
    for (const dir of [fx.threadsApeiron, fx.viewsRoot]) writeFileSync(join(dir, 'aperas.graph.json'), JSON.stringify({ graphId: dir === fx.viewsRoot ? `views.${SCRATCH_PROJECT_ID}` : `threads.${SCRATCH_PROJECT_ID}` }));
    pid = await startService(iso);
  });
  after(async () => {
    for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
    try { if (readLock() !== null && isProcessAlive(readLock()!.pid)) await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  test('the lock and the ping carry the identity: project id, real pairs, version, protocol 5, stored shape, operations, fingerprint', async () => {
    const lock = readLock()!;
    const pairs = realPairs(fx.pairs);
    assert.equal(pairs.length, 3, 'the pairs are the content mirror, the threads graph and the views graph');
    assert.deepEqual([lock.projectId, lock.pairs, lock.version, lock.protocol, lock.storedShape, lock.ops, lock.codeFingerprint], [SCRATCH_PROJECT_ID, pairs, readCliVersion(), PROTOCOL, STORED_SHAPE, [...SERVICE_OPS], computeCodeFingerprint()]);
    assert.equal(PROTOCOL, 5);
    assert.equal('apeironRoot' in lock || 'artifactsRoot' in lock, false, 'the two roots are not in the lock any more');
    const id = await pingIdentity();
    assert.ok(id);
    assert.deepEqual([id.projectId, id.pairs, id.version, id.protocol, id.storedShape, id.ops, id.codeFingerprint], [lock.projectId, lock.pairs, lock.version, lock.protocol, lock.storedShape, lock.ops, lock.codeFingerprint]);
    assert.deepEqual(clientIdentity(), { projectId: lock.projectId, pairs: lock.pairs, protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS] });
  });

  test('the same pairs through two symlinks are allowed: a status and a command from each code root', () => {
    for (const code of ['codeA', 'codeB']) {
      const st = cli(['service', 'status', '--json'], join(fx.root, code));
      assert.equal(st.status, 0, st.stdout + st.stderr);
      const j = JSON.parse(st.stdout) as ServiceStatus;
      assert.equal(j.state, 'ready');
      assert.deepEqual(j.resolvedPairs, sortedPairs(realPairs(fx.pairs)), `${code} resolved the real paths`);
      const tree = cli(['tree', 'cmd_demo/beta.md'], join(fx.root, code));
      assert.equal(tree.status, 0, tree.stdout + tree.stderr);
      assert.match(tree.stdout, /Beta/);
    }
    unchanged();
  });

  test('a client of another project id that reaches this run directory is refused before any command: exit 1, both projects named, the project ids as the difference, the setting to change; and status reads other, exit 1', () => {
    const r = cli(['tree', 'cmd_demo/beta.md'], other.dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(namesBoth(r.stderr), r.stderr);
    assert.ok(r.stderr.includes(`the service in ${iso.runDir} serves project ${SCRATCH_PROJECT_ID}`), r.stderr);
    assert.match(r.stderr, /the project ids differ: the service is project scratch\.test, this command is project other\.test/);
    assert.ok(r.stderr.includes(`from ${join(other.dir, 'aperas.config.json')}`), 'the config that was found is named');
    assert.match(r.stderr, /set runtimeDir or httpPort in /);
    const st = cli(['service', 'status'], other.dir);
    assert.equal(st.status, 1, st.stdout + st.stderr);
    assert.match(st.stdout, /^other\n  the service in this run directory serves another project: scratch\.test /);
    assert.ok(namesBoth(st.stdout), st.stdout);
    assert.ok(st.stdout.includes(join(other.dir, 'aperas.config.json')), st.stdout);
    const j = JSON.parse(cli(['service', 'status', '--json'], other.dir).stdout) as ServiceStatus;
    assert.equal(j.state, 'other');
    assert.equal(j.projectId, SCRATCH_PROJECT_ID);
    assert.deepEqual(j.pairs, sortedPairs(realPairs(fx.pairs)));
    assert.equal(j.resolvedProjectId, 'other.test');
    assert.deepEqual(j.resolvedPairs, sortedPairs(realPairs(other.pairs)));
    assert.equal(j.pid, pid);
    unchanged();
  });

  test('the same project id over other pairs is refused too, and the difference names the pairs that one side has and the other has not', () => {
    const r = cli(['tree', 'cmd_demo/beta.md'], sameId);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /project scratch\.test has other graphs: only the service has /);
    const [serviceSide, commandSide] = r.stderr.split('and only this command has ') as [string, string];
    const shown = (p: GraphPair): string => `${realRoot(p.apeiron)} (artifacts ${p.artifacts === '' ? 'none' : realRoot(p.artifacts)})`;
    for (const pair of fx.pairs) assert.ok(serviceSide.includes(shown(pair)), `the service has ${shown(pair)} alone: ${r.stderr}`);
    for (const pair of projectPairs(sameId, other.apeiron, other.artifacts)) assert.ok(commandSide?.includes(shown(pair)), `this command has ${shown(pair)} alone: ${r.stderr}`);
    assert.equal(r.stderr.includes('the project ids differ'), false, r.stderr);
    unchanged();
  });

  test('the pairs are compared as a set: the same pairs in another order are one project, a pair missing or added is not (the identity functions and a lock of two pairs)', () => {
    const a = { apeiron: '/p/A', artifacts: '/p/a' };
    const b = { apeiron: '/p/B', artifacts: '' };
    const served: ProjectIdentity = { projectId: 'two.prj', pairs: [a, b] };
    assert.equal(identityDifference(served, { projectId: 'two.prj', pairs: [b, a] }), null);
    assert.equal(sameProject(served, { projectId: 'two.prj', pairs: [b, a] }), true);
    assert.equal(sameProject(served, { projectId: 'two.prj', pairs: [a] }), false);
    assert.match(identityDifference(served, { projectId: 'two.prj', pairs: [a] })!, /only the service has \/p\/B \(artifacts none\)/);
    assert.match(identityDifference({ projectId: 'two.prj', pairs: [a] }, served)!, /only the caller has \/p\/B \(artifacts none\)/);
    assert.match(identityDifference(served, { projectId: 'other.prj', pairs: [a, b] })!, /the project ids differ: the service is project two\.prj, the caller is project other\.prj/);
    assert.equal(clientRefusal({ projectId: 'two.prj', pairs: [b, a], protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS] }, served), null, 'the service accepts the other order');
    const mineOf = { protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS] };
    assert.match(clientRefusal({ projectId: 'two.prj', pairs: [a, b], ...mineOf, storedShape: STORED_SHAPE + 1 }, served)!, /the caller stores shape 3 and this service stored shape 2; restart the service from the caller's code: aperas service restart/);
    assert.match(clientRefusal({ projectId: 'two.prj', pairs: [a, b], ...mineOf, ops: SERVICE_OPS.filter((o) => o !== 'checkLinks') }, served)!, /the operations differ: only this service has checkLinks; restart the service from the caller's code/);
    assert.match(clientRefusal({ projectId: 'two.prj', pairs: [a, b], ...mineOf, ops: [...SERVICE_OPS, 'someNewOp'] }, served)!, /only the caller has someNewOp/);
    assert.match(clientRefusal({ projectId: 'two.prj', pairs: [a, b], protocol: PROTOCOL, storedShape: STORED_SHAPE } as never, served)!, /sends no list of operations/);
    assert.match(clientRefusal({ projectId: 'two.prj', pairs: [a], protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS] }, served)!, /only the service has/);
    // the kind of a refusal (`POST …/handshake`): another protocol, shape or list of operations is `stale`, another project or graph set is `other`, and the reason is the text `clientRefusal` gives
    const kinds: Array<[string, unknown, 'other' | 'stale']> = [
      ['no identity', undefined, 'stale'],
      ['another protocol', { projectId: 'two.prj', pairs: [a, b], ...mineOf, protocol: PROTOCOL - 1 }, 'stale'],
      ['another shape', { projectId: 'two.prj', pairs: [a, b], ...mineOf, storedShape: STORED_SHAPE + 1 }, 'stale'],
      ['another list of operations', { projectId: 'two.prj', pairs: [a, b], ...mineOf, ops: [...SERVICE_OPS, 'someNewOp'] }, 'stale'],
      ['no list of operations', { projectId: 'two.prj', pairs: [a, b], protocol: PROTOCOL, storedShape: STORED_SHAPE }, 'stale'],
      ['another project', { projectId: 'other.prj', pairs: [a, b], ...mineOf }, 'other'],
      ['another set of graphs', { projectId: 'two.prj', pairs: [a], ...mineOf }, 'other'],
    ];
    for (const [what, client, kind] of kinds) {
      const refusal = clientRefusalOf(client, served);
      assert.equal(refusal?.kind, kind, what);
      assert.equal(refusal?.reason, clientRefusal(client, served), `${what}: the reason is the text of clientRefusal`);
    }
    assert.equal(clientRefusalOf({ projectId: 'two.prj', pairs: [b, a], ...mineOf }, served), null);
    // a lock of two pairs in one order, a client whose config lists them in the other: the lock is its own
    const config = project('two-mirrors', 'two.prj', [{ apeiron: 'B', artifacts: '' }, { apeiron: 'A', artifacts: 'a' }]);
    for (const [name, graphId] of [['A', 'a.kg'], ['B', 'b.kg']]) { // two mirrors need two ids
      mkdirSync(join(config, name));
      writeFileSync(join(config, name, 'aperas.graph.json'), JSON.stringify({ graphId }));
    }
    writeFileSync(join(config, 'aperas.config.json'), JSON.stringify({ projectId: 'two.prj', default: 'a.kg', graphs: [{ apeiron: 'B', artifacts: '' }, { apeiron: 'A', artifacts: 'a' }] }));
    const mine = projectIdentityOf(readProjectConfig(join(config, 'aperas.config.json')));
    assert.equal(mine.pairs.length, 4, 'the two mirrors, the threads graph and the views graph');
    const [pa, pb, pt, pv] = [{ apeiron: join(config, 'A'), artifacts: join(config, 'a') }, { apeiron: join(config, 'B'), artifacts: '' }, { apeiron: join(config, '.threads', 'Apeiron'), artifacts: join(config, '.threads', 'artifacts') }, { apeiron: join(config, '.views'), artifacts: '' }];
    const lock = { pid: process.pid, socketPath: '', startedAt: '', status: 'ready', projectId: 'two.prj', pairs: [pv, pa, pt, pb], httpPort: 1, version: '', protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS], codeFingerprint: '' } as LockInfo;
    assert.doesNotThrow(() => assertLockIsMine(lock, mine));
    assert.throws(() => assertLockIsMine({ ...lock, pairs: [pa, pb] }, mine), HandshakeRefusal, 'a lock without the pairs of the project graphs is another project');
    assert.throws(() => assertLockIsMine({ ...lock, pairs: [pv, pa, pt] }, mine), HandshakeRefusal);
    assert.throws(() => assertLockIsMine({ ...lock, projectId: 'x.prj' }, mine), HandshakeRefusal);
  });

  test('the service refuses a request without the fields, with another protocol (an older client), or naming another project, and answers the next proper one', async () => {
    const bare = await rawRequest({ op: 'ping' }, null);
    assert.ok(!bare.ok && bare.refused === 'protocol' && /protocol error: the request carries no client identity/.test(bare.error), JSON.stringify(bare));
    assert.equal(bare.ok || bare.service?.projectId, SCRATCH_PROJECT_ID, 'the refusal names the service');
    const proto = await rawRequest({ op: 'ping' }, { ...clientIdentity(), protocol: 99 });
    assert.ok(!proto.ok && proto.refused === 'protocol' && /protocol 99/.test(proto.error), JSON.stringify(proto));
    const older = await rawRequest({ op: 'ping' }, { apeironRoot: realRoot(fx.apeironRoot), artifactsRoot: realRoot(fx.artifactsRoot), protocol: 1 } as never);
    assert.ok(!older.ok && older.refused === 'protocol' && /the caller speaks protocol 1 and this service protocol 5/.test(older.error), JSON.stringify(older));
    const noFields = await rawRequest({ op: 'ping' }, { protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS] } as never);
    assert.ok(!noFields.ok && noFields.refused === 'protocol' && /names no project id and no list of graph pairs/.test(noFields.error), JSON.stringify(noFields));
    const elsewhere = await rawRequest({ op: 'tree', pathArg: 'cmd_demo/beta.md', noHolders: false, showTombstoned: false, reload: false }, { projectId: 'other.test', pairs: realPairs(other.pairs), protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS] });
    assert.ok(!elsewhere.ok && elsewhere.refused === 'protocol' && namesBoth(elsewhere.error), JSON.stringify(elsewhere));
    const proper = await rawRequest({ op: 'ping' });
    assert.ok(proper.ok, JSON.stringify(proper));
    assert.equal(await ping(), true);
    unchanged();
  });

  test('stop and restart from another project are refused before the SIGTERM, and start against its ready lock is an error, not "Already running": the service runs on', () => {
    for (const verb of ['stop', 'restart', 'start']) {
      const r = cli(['service', verb], other.dir);
      assert.equal(r.status, 1, `${verb}: ${r.stdout}${r.stderr}`);
      assert.ok(namesBoth(r.stderr), `${verb}: ${r.stderr}`);
      assert.equal(r.stdout.includes('Stopping'), false, `${verb} stopped nothing`);
      assert.equal(r.stdout.includes('Already running'), false, `${verb}: ${r.stdout}`);
      unchanged();
    }
    assert.ok(existsSync(getSocketPath()) && existsSync(getTokenPath()), 'the socket and the token are as they were');
  });

  test('start against a starting lock of another project is an error at once, and the wait is not joined', async () => {
    assert.equal(await stopService(iso), true);
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 120000)'], { stdio: 'ignore' });
    children.push(child);
    const lock: LockInfo = { pid: child.pid!, socketPath: getSocketPath(), startedAt: new Date().toISOString(), status: 'starting', projectId: 'other.test', pairs: realPairs(other.pairs), httpPort: iso.port, version: readCliVersion(), protocol: PROTOCOL, storedShape: STORED_SHAPE, ops: [...SERVICE_OPS], codeFingerprint: computeCodeFingerprint() };
    writeFileSync(getLockPath(), JSON.stringify(lock));
    const began = Date.now();
    const r = cli(['service', 'start']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(namesBoth(r.stderr), r.stderr);
    assert.ok(Date.now() - began < 10_000, 'no wait for the other start');
    assert.deepEqual(readLock(), lock, 'the other lock is untouched');
    assert.ok(isProcessAlive(child.pid!));
    unlinkSync(getLockPath());
    child.kill('SIGKILL');
  });

  test('a service of older code is refused with the word to restart it: an answer without the identity, and an answer of protocol 1 that names two roots', async () => {
    // A scratch server on the scratch socket answers as the old service did; the lock is an old one, without the identity fields.
    let answer: unknown = { ok: true, result: { pong: true, codeFingerprint: 'old' } };
    const server: Server = createServer((socket) => {
      socket.on('data', () => socket.end(JSON.stringify(answer) + '\n'));
      socket.on('error', () => {});
    });
    await new Promise<void>((res) => server.listen(getSocketPath(), res));
    const old = { pid: process.pid, socketPath: getSocketPath(), startedAt: new Date().toISOString(), status: 'ready', apeironRoot: fx.apeironRoot, artifactsRoot: fx.artifactsRoot, httpPort: iso.port };
    writeFileSync(getLockPath(), JSON.stringify(old));
    try {
      for (const reply of [
        { ok: true, result: { pong: true, codeFingerprint: 'old' } },
        { ok: true, result: { pong: true, apeironRoot: realRoot(fx.apeironRoot), artifactsRoot: realRoot(fx.artifactsRoot), version: '0.3.0', protocol: 1, codeFingerprint: 'old' } },
      ]) {
        answer = reply;
        await assert.rejects(pingIdentity(), (e: unknown) => e instanceof HandshakeRefusal && /runs older code/.test(e.message) && /aperas service restart/.test(e.message));
        const r = await cliAsync(['tree', 'cmd_demo/beta.md']);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stderr, /runs older code.*aperas service restart/);
        const start = await cliAsync(['service', 'start']);
        assert.equal(start.status, 1, `a start against it is an error too: ${start.stdout}${start.stderr}`);
        assert.match(start.stderr, /runs older code/);
      }
    } finally {
      await new Promise<void>((res) => server.close(() => res()));
      unlinkSync(getLockPath());
      if (existsSync(getSocketPath())) unlinkSync(getSocketPath());
    }
  });
});
