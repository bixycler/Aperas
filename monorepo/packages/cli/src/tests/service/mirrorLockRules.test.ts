// The rules of the lock beside the mirror, in process, with no service (design/packaging.md, "The mirror lock"; planning/core.md, Batch 17 step 3b, coder turn B1b). The lock holds the run directory only; who holds a mirror
// is read from the runtime lock (`apeironngn.lock`) of that run directory. A lock is stale, and the mirror free, when the run directory is missing, when its runtime lock is missing or unreadable or names a dead pid (a
// `starting` lock counts as live while the pid recorded for it lives), or when its pairs do not name this mirror (a copy carried the lock along); the lock of this process's own run directory is no holder; a lock file that
// cannot be read or names no run directory is stale; a lock of the earlier shape is read as its `runDir` says. The runtime locks here are fabricated in a scratch directory, with this test process or a finished one
// standing for the service.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { writeScratchConfig } from '../support/fixture.ts';
import {
  clearMirrorLock, getRunDir, mirrorLockPath, mirrorLockStaleReason, mirrorLockStanding, readMirrorLock, realRoot, writeMirrorLock, type LockInfo, type MirrorLockStanding,
} from '../../service/serviceLock';

describe('the lock beside the mirror: who holds a mirror, and when a lock is stale', () => {
  let scratch: string;
  let apeiron: string;
  let runDir: string;
  let n = 0;
  const saved: Record<string, string | undefined> = {};

  before(() => {
    scratch = mkdtempSync(join(tmpdir(), 'aperas-mirrorlock-'));
    for (const key of ['APERAS_CWD', 'APERAS_RUNTIME_DIR']) saved[key] = process.env[key];
    writeScratchConfig(scratch);
    apeiron = join(scratch, 'Apeiron');
    mkdirSync(apeiron);
    runDir = join(scratch, 'run');
    process.env.APERAS_CWD = scratch;
    process.env.APERAS_RUNTIME_DIR = runDir;
  });
  after(() => {
    for (const key of Object.keys(saved)) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A run directory of another service, with a runtime lock of the given pid and status that serves the given apeiron directories (`pairs`: the mirror by default); `null` for no runtime lock at all. */
  function otherRunDir(pid: number | null, options: { status?: 'starting' | 'ready'; serves?: string[]; raw?: string } = {}): string {
    n += 1;
    const dir = join(scratch, `other${n}`);
    mkdirSync(dir);
    if (options.raw !== undefined) writeFileSync(join(dir, 'apeironngn.lock'), options.raw);
    else if (pid !== null) {
      const lock: Partial<LockInfo> = {
        pid, socketPath: join(dir, 'apeironngn.sock'), startedAt: new Date(Date.now() - 600_000).toISOString(), status: options.status ?? 'ready', projectId: 'other.run',
        pairs: (options.serves ?? [realRoot(apeiron)]).map((a) => ({ apeiron: a, artifacts: '' })), httpPort: 1,
      };
      writeFileSync(join(dir, 'apeironngn.lock'), JSON.stringify(lock));
    }
    return dir;
  }
  const writeLockFile = (text: string): void => {
    mkdirSync(dirname(mirrorLockPath(apeiron)), { recursive: true });
    writeFileSync(mirrorLockPath(apeiron), text);
  };
  const lockNaming = (dir: string): void => writeLockFile(JSON.stringify({ runDir: dir }));
  const deadPid = (): number => { const pid = spawnSync(process.execPath, ['-e', '0']).pid!; return pid; };
  const stale = (standing: MirrorLockStanding): Extract<MirrorLockStanding, { kind: 'stale' }> => { assert.equal(standing.kind, 'stale', JSON.stringify(standing)); return standing as Extract<MirrorLockStanding, { kind: 'stale' }>; };

  test('no lock file is no holder: the standing is none', () => {
    rmSync(mirrorLockPath(apeiron), { force: true });
    assert.deepEqual(mirrorLockStanding(apeiron), { kind: 'none' });
  });

  test('a live service in another run directory that serves this mirror holds it: the pid and the run directory are read from its runtime lock, ready or starting', () => {
    for (const status of ['ready', 'starting'] as const) {
      const dir = otherRunDir(process.pid, { status });
      lockNaming(dir);
      const standing = mirrorLockStanding(apeiron);
      assert.equal(standing.kind, 'held', `${status}: ${JSON.stringify(standing)}`);
      assert.deepEqual([(standing as { pid: number }).pid, (standing as { runDir: string }).runDir], [process.pid, dir]);
    }
  });

  test('a starting runtime lock counts as live by its pid, however old it is: with the pid dead it is stale', () => {
    const dir = otherRunDir(deadPid(), { status: 'starting' });
    lockNaming(dir);
    const s = stale(mirrorLockStanding(apeiron));
    assert.deepEqual([s.why, s.runDir], ['deadPid', dir]);
  });

  test('the run directory missing, its runtime lock missing or unreadable, its pid dead, its pairs not naming this mirror: each is stale, with its own case and words', () => {
    const missing = join(scratch, 'no-such-run');
    lockNaming(missing);
    let s = stale(mirrorLockStanding(apeiron));
    assert.deepEqual([s.why, s.runDir], ['noRunDir', missing]);
    assert.equal(mirrorLockStaleReason(s), 'its run directory does not exist');

    const empty = otherRunDir(null);
    lockNaming(empty);
    s = stale(mirrorLockStanding(apeiron));
    assert.equal(s.why, 'noRuntimeLock');
    assert.match(mirrorLockStaleReason(s), /holds no readable service lock \(apeironngn\.lock\)/);

    for (const raw of ['{ not json', 'null', '[1]', '7']) {
      lockNaming(otherRunDir(null, { raw }));
      assert.equal(stale(mirrorLockStanding(apeiron)).why, 'noRuntimeLock', `an unreadable runtime lock: ${raw}`);
    }

    const dead = deadPid();
    lockNaming(otherRunDir(dead));
    s = stale(mirrorLockStanding(apeiron));
    assert.deepEqual([s.why, s.detail], ['deadPid', String(dead)]);
    assert.match(mirrorLockStaleReason(s), new RegExp(`names a process that is gone \\(pid ${dead}\\)`));

    const elsewhere = join(scratch, 'Elsewhere', 'Apeiron');
    lockNaming(otherRunDir(process.pid, { serves: [elsewhere] }));
    s = stale(mirrorLockStanding(apeiron));
    assert.deepEqual([s.why, s.detail], ['otherMirror', elsewhere]);
    assert.match(mirrorLockStaleReason(s), /serves other mirrors \(.*Elsewhere\/Apeiron\), not this one: this mirror is a copy/);
    lockNaming(otherRunDir(process.pid, { serves: [] }));
    assert.equal(stale(mirrorLockStanding(apeiron)).why, 'otherMirror', 'a runtime lock that names no pairs does not name this mirror');
  });

  test('the lock of this process\'s own run directory is no holder, even when a live process is named by the runtime lock there', () => {
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'apeironngn.lock'), JSON.stringify({ pid: process.pid, status: 'starting', pairs: [{ apeiron: realRoot(apeiron), artifacts: '' }] }));
    lockNaming(runDir);
    const s = stale(mirrorLockStanding(apeiron));
    assert.deepEqual([s.why, s.runDir], ['ownRunDir', runDir]);
    assert.match(mirrorLockStaleReason(s), /own run directory.*earlier service of it that did not stop cleanly/);
    rmSync(runDir, { recursive: true, force: true });
  });

  test('a lock file that cannot be read, or names no run directory, is stale', () => {
    for (const text of ['', '{ not json', 'null', '[]', '{}', '{"runDir":""}', '{"runDir":7}']) {
      writeLockFile(text);
      const s = stale(mirrorLockStanding(apeiron));
      assert.deepEqual([s.why, s.runDir], ['unreadable', null], JSON.stringify(text));
    }
    assert.equal(mirrorLockStaleReason({ kind: 'stale', why: 'unreadable', runDir: null }), 'the lock file cannot be read or names no run directory');
  });

  test('a lock of the earlier shape (pid, ports, version, the root of the mirror) is read as its runDir says; the other fields change nothing', () => {
    const dir = otherRunDir(process.pid);
    writeLockFile(JSON.stringify({ pid: deadPid(), runDir: dir, startedAt: '2026-01-01T00:00:00.000Z', httpPort: 9, ports: { http: 9 }, version: '0.0.1', apeironRoot: join(scratch, 'Elsewhere') }));
    const standing = mirrorLockStanding(apeiron);
    assert.equal(standing.kind, 'held', 'the dead pid of the old file is not read: the runtime lock says who lives');
    assert.deepEqual([(standing as { pid: number }).pid, (standing as { runDir: string }).runDir], [process.pid, dir]);
  });

  test('writeMirrorLock writes the run directory of this process and nothing else, over a stale lock; clearMirrorLock removes a lock that names this run directory and no other', () => {
    lockNaming(otherRunDir(deadPid()));
    const written = writeMirrorLock(apeiron);
    assert.deepEqual(written, { runDir: getRunDir() });
    assert.deepEqual(JSON.parse(readFileSync(mirrorLockPath(apeiron), 'utf-8')), { runDir: getRunDir() }, 'the file holds the run directory only');
    assert.deepEqual(readMirrorLock(apeiron), { runDir: getRunDir() });
    clearMirrorLock(apeiron);
    assert.equal(existsSync(mirrorLockPath(apeiron)), false, 'its own is removed');
    clearMirrorLock(apeiron); // none: nothing happens

    const live = otherRunDir(process.pid);
    lockNaming(live);
    clearMirrorLock(apeiron);
    assert.deepEqual(readMirrorLock(apeiron), { runDir: live }, 'the lock of a live service of another run directory is left');
    lockNaming(otherRunDir(deadPid()));
    clearMirrorLock(apeiron);
    assert.ok(existsSync(mirrorLockPath(apeiron)), 'and so is a stale one of another run directory: only the next start writes over it');
    writeLockFile('{ not json');
    clearMirrorLock(apeiron);
    assert.ok(existsSync(mirrorLockPath(apeiron)), 'and a file that names no run directory');
    rmSync(mirrorLockPath(apeiron));
  });
});
