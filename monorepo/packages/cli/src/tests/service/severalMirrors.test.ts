// The real service on a project of several content mirrors (planning/core.md, Batch 17 step 3b, coder turn B1a; design/packaging.md, "Several content mirrors and the operations that take a path"): the
// default graph `aperas.kg` and `notes.kg` (flushed every 200 ms), served together. Both are loaded, locked beside the mirror, flushed on their own timers and at the stop; the identity of the service carries
// both pairs; a path operation works on the default graph, an address of the other mirror and the projection of a node of it are named by their address, and an operation by id works on
// the other mirror's nodes. A duplicate graph id, and a default graph that is a project graph, stop the start before anything is created. The project graphs (the threads graph and the views graph, implicit here) are locked and flushed beside them. The service is the real one, started in the scratch directory of `support/serviceHarness.ts`.
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatStatus, runStart, serviceStatus } from '../../kgService';
import { isolateService, leftoverProcesses, rawRequest, serviceLog, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { MAIN_ID, NOTES_ID, makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';
import { getLockPath, getRunDir, getSocketPath, getTokenPath, mirrorLockPath, readLock, readMirrorLock, realRoot, type LockInfo } from '../../service/serviceLock';
import { clientIdentity, request } from '../../service/serviceClient';
import type { PingResult } from '../../service/serviceProtocol';
import { treeLines, type TreeResult } from '../../kgTree';

describe('the service on a project of two content mirrors', () => {
  let tm: TwoMirrors;
  let iso: ServiceIsolation<TwoMirrors>;
  let saved: string | undefined;
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const read = (dir: string, kind: string): string => readFileSync(join(dir, `${kind}.jsonld`), 'utf-8');
  const filesOf = (dir: string): Array<string | null> => ['ArtifactNode', 'FolderNode', 'BlockNode', 'Profile'].map((k) => (existsSync(join(dir, `${k}.jsonld`)) ? read(dir, k) : null));
  /** `spawned`: the service process was started and ended itself, so its run directory holds its log; the lock, the socket, the token and the mirror locks are gone all the same. */
  /** The `apeiron` directories of the project graphs (the implicit folders beside the config), and of every graph of the project in the order of the shell. */
  const projectGraphDirs = (): string[] => [join(tm.root, '.threads', 'Apeiron'), join(tm.root, '.views')];
  const allDirs = (): string[] => [tm.mainApeiron, tm.notesApeiron, ...projectGraphDirs()];
  const assertNothingLeft = async (spawned = false): Promise<void> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline && leftoverProcesses(iso).length > 0; ) await sleep(20);
    assert.deepEqual(leftoverProcesses(iso), [], 'no process is left');
    for (const path of spawned ? [getLockPath(), getSocketPath(), getTokenPath()] : [getLockPath(), getSocketPath(), getTokenPath(), getRunDir()]) assert.equal(existsSync(path), false, `${path} is left`);
    assert.equal(readLock(), null);
    for (const dir of allDirs()) assert.equal(existsSync(mirrorLockPath(dir)), false, `no mirror lock beside ${dir}`);
  };

  before(async () => {
    tm = makeTwoMirrors({ notesFlushMs: 200 });
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    iso = await isolateService(tm);
  });
  after(async () => {
    try { await stopService(iso); } catch { /* none was running */ }
    if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
    tm.cleanup();
  });

  test('two mirrors with one graph id, written or by default, and a default graph that is a project graph are refused at the start, naming the mirrors or the config, before anything is created', async () => {
    const graphFile = (apeiron: string): string => join(apeiron, 'aperas.graph.json');
    const restore = (): void => {
      writeFileSync(graphFile(tm.mainApeiron), JSON.stringify({ graphId: MAIN_ID, storedShape: STORED_SHAPE }));
      writeFileSync(graphFile(tm.notesApeiron), JSON.stringify({ graphId: NOTES_ID, storedShape: STORED_SHAPE }));
    };
    /** `aperas service start` itself, quietly: the config is refused where it is read, so no lock is claimed and no process is spawned. */
    const start = async (): Promise<void> => {
      const log = console.log;
      console.log = () => {};
      try { await runStart({}); } finally { console.log = log; }
    };
    const cases: Array<[string, string, string, RegExp, string[]]> = [
      ['both without an id', '{}', '{}', /two mirrors have the graph id "tree"/, []],
      ['one written id for both', JSON.stringify({ graphId: 'same.kg' }), JSON.stringify({ graphId: 'same.kg' }), /two mirrors have the graph id "same.kg"/, []],
    ];
    for (const [what, main, notes, pattern, named] of cases) {
      writeFileSync(graphFile(tm.mainApeiron), main);
      writeFileSync(graphFile(tm.notesApeiron), notes);
      await assert.rejects(start(), (e: unknown) => e instanceof Error && pattern.test(e.message) && e.message.includes(tm.configPath) && (named.length > 0 ? named : [tm.mainApeiron, tm.notesApeiron]).every((dir) => (e as Error).message.includes(dir)), what);
      restore();
      await assertNothingLeft();
    }
    // a default graph that is the threads graph of the project: refused where the config is read, naming the config
    const config = JSON.parse(readFileSync(tm.configPath, 'utf-8')) as Record<string, unknown>;
    writeFileSync(tm.configPath, JSON.stringify({ ...config, default: 'threads.scratch.test' }));
    try {
      await assert.rejects(start(), (e: unknown) => e instanceof Error && e.message.includes(tm.configPath) && /"default" "threads\.scratch\.test" is the threads graph of the project/.test(e.message));
    } finally {
      writeFileSync(tm.configPath, JSON.stringify(config));
    }
    await assertNothingLeft();
  });

  test('a live holder of the second mirror alone refuses the start, naming that mirror and the pid read from the holder\'s runtime lock, and no lock is written beside the first', async () => {
    // A lock beside `notes.kg` that names a run directory whose runtime lock names this test process (alive, and not the service) and the mirror: another service serves that mirror.
    const holderRun = join(tm.root, 'holder-run');
    mkdirSync(holderRun, { recursive: true });
    const runtime: Partial<LockInfo> = { pid: process.pid, status: 'ready', startedAt: new Date().toISOString(), projectId: 'holder.test', pairs: [{ apeiron: realRoot(tm.notesApeiron), artifacts: '' }], httpPort: 1 };
    writeFileSync(join(holderRun, 'apeironngn.lock'), JSON.stringify(runtime));
    const lock = mirrorLockPath(tm.notesApeiron);
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, JSON.stringify({ runDir: holderRun }));
    await assert.rejects(startService(iso), (e: unknown) => e instanceof Error && e.message.includes(`REFUSING TO START: another service (pid ${process.pid}, run directory ${holderRun}) serves the mirror notes.kg `) && e.message.includes(tm.notesApeiron));
    assert.equal(existsSync(mirrorLockPath(tm.mainApeiron)), false, 'no lock was written beside the default mirror');
    assert.deepEqual(JSON.parse(readFileSync(lock, 'utf-8')), { runDir: holderRun }, 'the holder\'s lock is as it was');
    rmSync(lock);
    rmSync(holderRun, { recursive: true });
    await assertNothingLeft(true);
  });

  test('the service starts: its identity carries the pairs of both mirrors and of the two project graphs, every graph is locked beside its directory, and the log says which graphs it serves', async () => {
    const pid = await startService(iso);
    const answer = await rawRequest({ op: 'ping' });
    assert.ok(answer.ok && (answer.result as PingResult).pairs.length === 4, 'the ping carries the four pairs');
    assert.equal(clientIdentity().pairs.length, 4);
    assert.deepEqual((answer.result as PingResult).pairs.map((p) => p.apeiron).sort(), allDirs().sort());
    for (const dir of allDirs()) assert.deepEqual(readMirrorLock(dir), { runDir: iso.runDir }, `the lock beside ${dir} holds this service's run directory and nothing else`);
    assert.equal(readLock()?.pid, pid, 'the pid is in the runtime lock');
    // the status dumps one block for each graph, the content mirrors in the order of the config first, then the threads graph, then the views graph, and its JSON has one element for each
    const graphs = [MAIN_ID, NOTES_ID, 'threads.scratch.test', 'views.scratch.test'];
    const st = await serviceStatus();
    assert.deepEqual(st.mirrorLocks, graphs.map((graph, i) => ({ graph, path: mirrorLockPath(allDirs()[i]!), lock: { runDir: iso.runDir } })));
    const text = formatStatus(st).split('\n');
    for (const m of st.mirrorLocks) assert.ok(text.includes(`  mirror lock ${m.graph} (${m.path}):`) && text.includes(`    runDir: ${iso.runDir}`), text.join('\n'));
    assert.deepEqual(text.filter((l) => l.startsWith('  mirror lock')).map((l) => l.split(' ')[4]), graphs);
    const log = serviceLog(iso).join('\n');
    assert.match(log, /Serving 2 content mirror\(s\): aperas\.kg \(default\): .*Apeiron; notes\.kg: .*Notes\/Apeiron; the project graphs: threads\.scratch\.test \(implicit\): .*\.threads\/Apeiron; views\.scratch\.test \(implicit\): .*\.views\./);
    assert.match(log, /Flush intervals: aperas\.kg 10000 ms, notes\.kg 200 ms, threads\.scratch\.test 3000 ms, views\.scratch\.test 3000 ms/);
  });

  test('a path operation works on the default graph, and the address of the other mirror names that mirror: the tree and the projection read it, a track by its address reads its files folder, and a track with no path sweeps both', async () => {
    const tree = treeLines(await request<TreeResult>({ op: 'tree', pathArg: 'design/x.md', noHolders: false, showTombstoned: false, reload: false }));
    assert.equal(tree[0], `aperas://${MAIN_ID}/design/x.md`, 'the breadcrumb prints the default graph\'s id');
    assert.ok(tree.join('\n').includes('Intro'));
    const viaPrefix = treeLines(await request<TreeResult>({ op: 'tree', pathArg: `aperas://${MAIN_ID}/design/x.md`, noHolders: false, showTombstoned: false, reload: false }));
    assert.deepEqual(viaPrefix, tree);
    const show = await request<{ '@id': string; path: string }>({ op: 'show', pathArg: 'design/x.md', reload: false });
    assert.equal(show['@id'], tm.main.artifact);
    const notesTree = treeLines(await request<TreeResult>({ op: 'tree', pathArg: `aperas://${NOTES_ID}/design/x.md`, noHolders: false, showTombstoned: false, reload: false }));
    assert.equal(notesTree[0], `aperas://${NOTES_ID}/design/x.md`, 'the address of the other mirror names that mirror');
    const dry = await request<{ markdown: string; targetFile: string }>({ op: 'project', path: `aperas://${NOTES_ID}/design/x.md`, dryRun: true, force: false, flush: false, reload: false });
    assert.equal(dry.targetFile, join(tm.notesArtifacts, 'design', 'x.md'), 'the file of a node of the other mirror is in its own files folder');
    writeFileSync(join(tm.mainArtifacts, 'design', 'x.md'), '# Intro\n\nHello from aperas.kg.\n');
    writeFileSync(join(tm.notesArtifacts, 'design', 'x.md'), '# Intro\n\nHello from notes.kg.\n');
    writeFileSync(join(tm.notesArtifacts, 'design', 'notes.kg-only.md'), '# Only\n\nOnly in notes.kg.\n');
    const tracked = await request<{ trackedCount: number; removed: number; pendingRemovals?: string[] }>({ op: 'track', paths: [], flush: false, reload: false, force: false });
    assert.deepEqual([tracked.trackedCount, tracked.removed, tracked.pendingRemovals ?? []], [3, 0, []], 'one sweep of both mirrors, each against its own files folder, and nothing is held back');
    const byAddress = await request<{ trackedCount: number }>({ op: 'track', paths: [`aperas://${NOTES_ID}/design/x.md`], flush: false, reload: false, force: false });
    assert.equal(byAddress.trackedCount, 0, 'the file of the other mirror is already tracked, and unchanged');
  });

  test('an operation by id works on a node of the other mirror, and the update reaches that mirror\'s file by its own timer, with no flush, while the default mirror\'s files stay as they were', async () => {
    const show = await request<{ '@id': string; title: string }>({ op: 'show', pathArg: tm.notes.heading, reload: false });
    assert.equal(show['@id'], tm.notes.heading);
    const mainBefore = filesOf(tm.mainApeiron);
    const notesBefore = read(tm.notesApeiron, 'BlockNode');
    await request({ op: 'update', path: tm.notes.paragraph, markdown: 'Changed in the other mirror.', textOnly: true, flush: false, reload: false });
    let after = notesBefore;
    for (const deadline = Date.now() + 2_000; Date.now() < deadline && after === notesBefore; ) { await sleep(50); after = read(tm.notesApeiron, 'BlockNode'); }
    assert.match(after, /Changed in the other mirror\./, 'the timer of the second graph flushed it (200 ms)');
    assert.deepEqual(filesOf(tm.mainApeiron), mainBefore, 'the default mirror\'s files are byte for byte as they were');
    // a reload reads both mirrors back: the change made in the other mirror is still there, and the first mirror is as it was
    await request({ op: 'reload', discard: false });
    const reread = await request<{ text?: string }>({ op: 'show', pathArg: tm.notes.paragraph, reload: false });
    assert.equal(reread.text, 'Changed in the other mirror.');
    assert.equal((await request<{ '@id': string }>({ op: 'show', pathArg: tm.main.paragraph, reload: false }))['@id'], tm.main.paragraph);
  });

  test('the stop flushes both mirrors and clears both locks and the run directory\'s lock, socket and token', async () => {
    await request({ op: 'update', path: tm.main.paragraph, markdown: 'Changed in the default mirror.', textOnly: true, flush: false, reload: false });
    await request({ op: 'update', path: tm.notes.paragraph, markdown: 'Changed again in the other mirror.', textOnly: true, flush: false, reload: false });
    assert.equal(await stopService(iso), true);
    assert.match(read(tm.mainApeiron, 'BlockNode'), /Changed in the default mirror\./, 'the default mirror was flushed at the stop (its interval is 10 s)');
    assert.match(read(tm.notesApeiron, 'BlockNode'), /Changed again in the other mirror\./);
    for (const dir of allDirs()) assert.equal(existsSync(mirrorLockPath(dir)), false, `the lock beside ${dir} is gone`);
    for (const path of [getLockPath(), getSocketPath(), getTokenPath()]) assert.equal(existsSync(path), false, `${path} is left`);
    assert.deepEqual(leftoverProcesses(iso), []);
    const stopped = await serviceStatus();
    assert.equal(stopped.state, 'stopped');
    assert.deepEqual(stopped.mirrorLocks.map((m) => [m.graph, m.lock]), [[MAIN_ID, null], [NOTES_ID, null], ['threads.scratch.test', null], ['views.scratch.test', null]], 'a stopped service leaves no mirror lock');
    assert.equal(formatStatus(stopped).split('\n').filter((l) => /^  mirror lock .*: none$/.test(l)).length, 4, 'four blocks of none');
  });
});
