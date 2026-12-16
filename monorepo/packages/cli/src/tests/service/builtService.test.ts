// The service of a built copy (planning/core.md, Batch 19, piece 5; design/packaging.md, "The built copy of the service"): a service started from a bundle that `refreshBuilt` made in a scratch directory,
// in a scratch project with a scratch run directory and port (`support/serviceHarness.ts`, asserted before anything starts). (3) It answers a read and the ping, its lock says the fingerprint `built` and the `build.json`
// it started from, `service status` shows both, and a built client prints no stale line, also after a source file beside the bundle (a `cli/src` tree where a source checkout would have one) is touched. (4) A refresh over
// the running service leaves it answering, with its pid and lock unchanged; the status of the new build then says that a newer build is on disk, and after the restart (the test's own, `service restart` of the bundle: on the real
// service it is the user's to approve) the status shows the new build. (5) Agreement: the operations of the bundle's service are those of the source, and a fixed list of commands gives the same status, output and
// error text against a bundle service and a source service on the same scratch corpus. The bundle is the real one, the web build a stand-in; the source service is started the way the status test does.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { assertIsolated, dumpMirror, isolateService, leftoverProcesses, stopScratchServices, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { isProcessAlive, readLock, getLockPath } from '../../service/serviceLock';
import { SERVICE_OPS } from '../../service/serviceProtocol';
import type { ServiceStatus } from '../../kgService';

const CLI_DIR = join(import.meta.dirname, '..', '..', '..');
const MONOREPO = join(CLI_DIR, '..', '..');
const APERAS_SRC = join(CLI_DIR, 'src', 'aperas.ts');
const { refreshBuilt } = (await import(pathToFileURL(join(CLI_DIR, 'refreshBuilt.mjs')).href)) as { refreshBuilt(o: Record<string, unknown>): Promise<{ builtAt: string }> };

describe('the service of a built copy', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let corpus: Corpus;
  let scratch: string;
  let builtDir: string;
  let bundle: string;
  /** The directory three above the bundle, where `computeCodeFingerprint` looks for `cli/src` and `core/src`: a scratch tree is made there, so that a source tree is "found" beside the bundle. */
  let around: string;
  const fakeWeb = ['node', '-e', "require('fs').mkdirSync('dist',{recursive:true});require('fs').writeFileSync('dist/index.html','<html>web</html>')"];

  const refresh = (): Promise<{ builtAt: string }> => refreshBuilt({ monorepoDir: MONOREPO, builtDir, webCommand: fakeWeb, webDir: join(scratch, 'web'), client: () => {}, log: () => {} });
  /** Runs `aperas <args>` as the user would, in the scratch project and its scratch environment: through the bundle, or through the source under `tsx`. */
  function cli(kind: 'built' | 'source', args: string[]): { status: number | null; stdout: string; stderr: string } {
    assertIsolated(iso);
    const env: NodeJS.ProcessEnv = { ...process.env, APERAS_CWD: fx.root };
    delete env.NODE_TEST_CONTEXT;
    delete env.LD_LIBRARY_PATH;
    const argv = kind === 'built' ? [bundle, ...args] : ['--import', import.meta.resolve('tsx'), APERAS_SRC, ...args];
    const r = spawnSync(process.execPath, argv, { encoding: 'utf8', env, cwd: fx.root, timeout: 60_000, killSignal: 'SIGKILL' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  const status = (kind: 'built' | 'source' = 'built'): ServiceStatus => JSON.parse(cli(kind, ['service', 'status', '--json']).stdout) as ServiceStatus;
  /** The record of the build on disk, as the lock and the status carry it (the time and the source hash; `build.json` holds the version as well). */
  const buildJson = (): { builtAt: string; sourceHash: string } => {
    const { builtAt, sourceHash } = JSON.parse(readFileSync(join(builtDir, 'current', 'build.json'), 'utf-8')) as { builtAt: string; sourceHash: string };
    return { builtAt, sourceHash };
  };

  before(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'aperas-builtsvc-'));
    mkdirSync(join(scratch, 'web'));
    builtDir = join(scratch, 'x', '.built');
    bundle = join(builtDir, 'current', 'aperas.js');
    around = scratch;
    fx = makeFixtureStore();
    corpus = buildCorpus(fx);
    dumpMirror(fx);
    iso = await isolateService(fx);
    await refresh();
  });
  after(async () => {
    try { await stopScratchServices(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); rmSync(scratch, { recursive: true, force: true }); }
    }
  });

  test('a service started from the bundle answers a read and the ping, its lock says built and the build.json it started from, and a built client prints no stale line, also after a source file beside the bundle is touched', () => {
    const started = cli('built', ['service', 'start']);
    assert.equal(started.status, 0, started.stdout + started.stderr);
    const lock = readLock()!;
    assert.equal(lock.status, 'ready');
    assert.equal(lock.codeFingerprint, 'built');
    assert.deepEqual(lock.build, buildJson());
    assert.ok(readFileSync(`/proc/${lock.pid}/cmdline`, 'utf-8').includes(bundle), 'the service process is the bundle, not tsx');
    const tree = cli('built', ['tree', 'cmd_demo/beta.md']);
    assert.equal(tree.status, 0, tree.stdout + tree.stderr);
    assert.match(tree.stdout, /Beta Section/);
    assert.equal(tree.stderr, '', 'no stale line');
    // a source tree where a checkout has one, three directories above the bundle, and a touch of one of its files
    mkdirSync(join(around, 'cli', 'src'), { recursive: true });
    mkdirSync(join(around, 'core', 'src'), { recursive: true });
    const file = join(around, 'cli', 'src', 'x.ts');
    writeFileSync(file, 'export {};\n');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const again = cli('built', ['tree', 'cmd_demo/beta.md']);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(again.stderr, '', 'no stale line after a touch of a source file');
    const st = status();
    assert.equal(st.state, 'ready');
    assert.equal(st.codeFingerprint, 'built');
    assert.equal(st.currentCodeFingerprint, 'built');
    assert.equal(st.codeStale, false);
    assert.deepEqual(st.build, buildJson());
    const text = cli('built', ['service', 'status']).stdout;
    assert.match(text, /service code: built \(the code on disk now\)/);
    assert.ok(text.includes(`build: ${buildJson().builtAt} (source ${buildJson().sourceHash})`), text);
  });

  test('a refresh over the running service leaves it answering with the same pid and lock; the status then names the newer build on disk, and after the restart it shows the new build', async () => {
    const before = readFileSync(getLockPath(), 'utf-8');
    const pid = readLock()!.pid;
    const first = buildJson().builtAt;
    await new Promise((r) => setTimeout(r, 15));
    const next = await refresh();
    assert.notEqual(next.builtAt, first);
    assert.equal(readFileSync(getLockPath(), 'utf-8'), before, 'the lock is unchanged');
    assert.equal(readLock()!.pid, pid);
    assert.ok(isProcessAlive(pid));
    const tree = cli('built', ['tree', 'cmd_demo/beta.md']);
    assert.equal(tree.status, 0, tree.stdout + tree.stderr);
    assert.match(tree.stdout, /Beta Section/, 'it answers');
    const st = status();
    assert.equal(st.build?.builtAt, first, 'the service runs the build it started from');
    assert.equal(st.currentBuild?.builtAt, next.builtAt);
    assert.match(cli('built', ['service', 'status']).stdout, new RegExp(`build: ${first.replace(/[.]/g, '\\.')} .*a newer build is on disk \\(${next.builtAt.replace(/[.]/g, '\\.')}\\)`));
    const restarted = cli('built', ['service', 'restart']);
    assert.equal(restarted.status, 0, restarted.stdout + restarted.stderr);
    const after = readLock()!;
    assert.notEqual(after.pid, pid, 'a new process');
    assert.equal(after.build?.builtAt, next.builtAt);
    assert.equal(status().build?.builtAt, next.builtAt);
    assert.doesNotMatch(cli('built', ['service', 'status']).stdout, /a newer build is on disk/);
  });

  test('agreement: the operations of the bundle service are those of the source, and a fixed list of commands gives the same status, output and error text against a bundle service and a source service', async () => {
    assert.deepEqual(readLock()!.ops, [...SERVICE_OPS], 'the set of operations');
    const commands: string[][] = [
      ['tree', 'cmd_demo/beta.md'],
      ['tree', 'cmd_demo/alpha.md'],
      ['tree', 'cmd_demo'],
      ['show', corpus.beta],
      ['show', corpus.beta, '--text'],
      ['unfold', corpus.alpha],
      ['resolve', 'cmd_demo/beta.md/Beta/Beta Section'],
      ['path', corpus.betaSec],
      ['backlinks', corpus.betaSec],
      ['backlinks', corpus.betaSec, '--text'],
      ['check-links'],
      ['tree', 'cmd_demo/nothing_here.md'],
      ['show', 'BlockNode:NoSuchNode'],
      ['resolve', 'cmd_demo/beta.md/Beta/No Such'],
      ['frobnicate'],
    ];
    const run = (kind: 'built' | 'source'): string[] => commands.map((c) => {
      const r = cli(kind, c);
      return JSON.stringify({ c, status: r.status, out: r.stdout.split(fx.root).join('<root>'), err: r.stderr.split(fx.root).join('<root>') });
    });
    const builtResults = run('built');
    await stopService(iso);
    assert.equal(readLock(), null, 'the bundle service is gone');
    const started = cli('source', ['service', 'start']);
    assert.equal(started.status, 0, started.stdout + started.stderr);
    assert.notEqual(readLock()!.codeFingerprint, 'built', 'a source service');
    assert.equal(readLock()!.build ?? null, null);
    assert.equal(status('source').state, 'ready');
    const sourceResults = run('source');
    assert.deepEqual(builtResults, sourceResults);
    assert.ok(builtResults.some((r) => (JSON.parse(r) as { status: number }).status !== 0), 'the list has refusals too');
    assert.ok(existsSync(fx.root));
  });
});
