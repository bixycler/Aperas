// The net under a test's service (planning/core.md, Batch 19, piece 4; design/core.md, "A service that a test starts is stopped when the test ends, however it ends"): a test process that starts a scratch service through the harness and then fails, is told to end (SIGTERM, SIGINT) or is killed (SIGKILL)
// leaves no `service.ts` of its scratch directory. The first three are the harness's own net (`registerNet`, on exit and on the two signals); a SIGKILL cannot be caught, so it leaves the service and the runner's sweep (`support/sweep.mjs`) stops it by the marker of its run.
// The services here are scratch ones, each in its own scratch directory, found by `APERAS_CWD`; the working service is never named.
import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { leftoverProcesses } from '../support/serviceHarness.ts';
import { RUN_MARKER_ENV, scratchServicePids, sweepScratchServices } from '../support/sweep.mjs';

const CHILD = join(import.meta.dirname, '..', 'support', 'netChild.ts');
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what: () => boolean, ms = 10_000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !what()) await new Promise((r) => setTimeout(r, 25));
  return what();
};

interface Started { child: ChildProcess; root: string; service: number; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> }
const roots: string[] = [];

/** Starts the child process and waits for its READY line. `marker` is the run marker it carries, as a process of the runner does. */
async function startChild(mode: string, marker?: string): Promise<Started> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'APERAS_RUNTIME_DIR', 'APERAS_HTTP_PORT', 'LD_LIBRARY_PATH', 'APERAS_CWD', RUN_MARKER_ENV]) delete env[k];
  if (marker !== undefined) env[RUN_MARKER_ENV] = marker;
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), CHILD, mode], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.on('exit', (code, signal) => r({ code, signal })));
  let out = '';
  let err = '';
  child.stderr!.on('data', (c) => { err += c; });
  const line = await new Promise<string>((done, fail) => {
    child.stdout!.on('data', (c) => { out += c; const m = /^READY .*$/m.exec(out); if (m) done(m[0]); });
    child.on('exit', () => fail(new Error(`the child ended before READY: ${out}${err}`)));
    setTimeout(() => fail(new Error(`no READY in 30 s: ${out}${err}`)), 30_000).unref();
  });
  const [, root, pid] = /^READY (.*) (\d+)$/.exec(line)!;
  roots.push(root!);
  return { child, root: root!, service: Number(pid), exited };
}
const left = (root: string): number[] => leftoverProcesses({ fx: { root, configPath: '' } } as never);

describe('a service that a test process starts is stopped when the process ends', () => {
  afterEach(() => {
    for (const root of roots.splice(0)) {
      for (const pid of left(root)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('an uncaught error after the start (a failing case) leaves no service', async () => {
    const t = await startChild('throw');
    const ended = await t.exited;
    assert.notEqual(ended.code, 0);
    assert.ok(await until(() => left(t.root).length === 0), `left: ${left(t.root)}`);
    assert.equal(alive(t.service), false);
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    test(`${signal} on the test process leaves no service`, async () => {
      const t = await startChild('wait');
      assert.ok(left(t.root).length > 0, 'the service is up');
      t.child.kill(signal);
      const ended = await t.exited;
      assert.equal(ended.code, signal === 'SIGTERM' ? 143 : 130);
      assert.ok(await until(() => left(t.root).length === 0), `left: ${left(t.root)}`);
      assert.equal(alive(t.service), false);
    });
  }

  test('SIGKILL on the test process leaves the service, and the runner sweep by its marker stops it and no other', async () => {
    const marker = `net-${process.pid}-${Date.now()}`;
    const t = await startChild('wait', marker);
    const other = await startChild('wait', `${marker}-other`); // a service of another run: not this sweep's
    t.child.kill('SIGKILL');
    await t.exited;
    assert.ok(left(t.root).length > 0, 'a SIGKILL cannot be caught: the service stays');
    assert.ok(scratchServicePids(marker).length > 0);
    assert.ok(scratchServicePids(marker).every((p) => left(t.root).includes(p)), 'the sweep finds this scratch directory\'s processes only');
    const swept = await sweepScratchServices(marker);
    assert.ok(swept.length > 0);
    assert.ok(await until(() => left(t.root).length === 0), `left: ${left(t.root)}`);
    assert.ok(alive(other.service), 'the service of another run is untouched');
    other.child.kill('SIGTERM');
    await other.exited;
  });
});
