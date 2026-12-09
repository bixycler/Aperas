// The service and a project in the older layout (planning/core.md, Batch 17 step 3b, B2b; design/packaging.md, "The migration of the legacy state directory"). A project whose threads graph and views are still in the `.state/` of its
// mirror, with no `.threads` and no `.views`, is refused by `service start`, `service restart` and `serve` (REFUSING TO START, the files found, the script by its path, exit 1) and by a service run directly (a line of its log and exit 1):
// nothing is locked, spawned, made or written. The same project after `scripts/migrate-project-graphs.py --apply` starts and answers: the thread document is the stored one (`coder.md`, the parent the root folder of the threads graph),
// `check-links` is clean, a view rooted on a thread document renders, `service status` shows its three locks, and the log holds no WARNING and no ERROR. A project that has legacy files and a new directory starts and logs the WARNING
// once, and never touches the file. Two services are started here, both in the scratch project, each with its own run directory and port; the working service is never named.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { F_THREADS, B_THREAD, A_THREAD } from '../support/mirrorFixture.ts';
import { isolateService, leftoverProcesses, stopScratchServices, type ServiceIsolation } from '../support/serviceHarness.ts';
import { changedPaths, manifestOf, newFormThreads, oldFormFiles, oldFormThreads, scratchDir, writeOldFormProject } from '../support/oldFormProject.ts';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');
const SERVICE = join(import.meta.dirname, '..', '..', 'service', 'service.ts');
const SCRIPT = resolve(import.meta.dirname, '../../../../../scripts/migrate-project-graphs.py');

describe('the service and a project in the older layout', () => {
  let work: string;
  let root: string;
  let iso: ServiceIsolation<{ root: string; configPath: string }>;
  let runDir: string;
  let savedCwd: string | undefined;
  const env = (): NodeJS.ProcessEnv => {
    const e: NodeJS.ProcessEnv = { ...process.env, XDG_RUNTIME_DIR: join(root, 'xdg'), APERAS_CWD: root };
    for (const k of ['NODE_TEST_CONTEXT', 'APERAS_RUNTIME_DIR', 'APERAS_HTTP_PORT', 'APERAS_THREAD_SIZE_CAP', 'LD_LIBRARY_PATH']) delete e[k];
    return e;
  };
  const tsx = (file: string, args: string[]) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), file, ...args], { encoding: 'utf8', env: env(), cwd: work, timeout: 60_000, killSignal: 'SIGKILL' });
  const aperas = (...args: string[]) => tsx(APERAS, args);
  const migrate = (...args: string[]) => spawnSync('python3', [SCRIPT, root, ...args], { encoding: 'utf8', env: env() });
  /** The project without its run directory: what a refused start must leave as it was. */
  const project = (): Record<string, string> => manifestOf(root, ['run', 'xdg']);
  const log = (): string => (existsSync(join(runDir, 'service.log')) ? readFileSync(join(runDir, 'service.log'), 'utf8') : '');

  before(async () => {
    work = scratchDir('aperas-legacy-layout-');
    root = join(work, 'project');
    writeOldFormProject(root);
    // the harness names the run directory, the port and the project, asserts them to be scratch ones, and kills the services of the project when this process ends, by a signal as well as by exit
    savedCwd = process.env.APERAS_CWD;
    process.env.APERAS_CWD = root;
    iso = await isolateService({ root, configPath: join(root, 'aperas.config.json') });
    runDir = iso.runDir;
  });
  after(async () => {
    // however the cases ended: the service of the project is stopped through its lock, and any process the lock did not reach is killed
    await stopScratchServices(iso);
    if (savedCwd === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = savedCwd;
    rmSync(work, { recursive: true, force: true });
  });

  test('a project in the older layout is refused by start, restart and serve, and by a service run directly: nothing is locked, started or made', () => {
    const before = project();
    const files = ['ArtifactNode', 'FolderNode', 'BlockNode', 'TreeView'].map((k) => join(root, `Apeiron/.state/${k}.jsonld`));
    for (const args of [['service', 'start'], ['service', 'restart'], ['serve']]) {
      const r = aperas(...args);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.equal(r.stdout, '', args.join(' '));
      assert.ok(r.stderr.includes(`REFUSING TO START: the project ${root} holds state of the older layout (${files.join(', ')}, ${join(root, 'artifacts/.threads')}) and none of the new directories (${join(root, '.threads/Apeiron')}, ${join(root, '.views')}); `), r.stderr);
      assert.ok(r.stderr.includes(`migrate it first: python3 ${SCRIPT} ${root} (a dry run, which prints what it would do and changes nothing), then the same with --apply (add --backup <dir> to keep the old files)`), r.stderr);
    }
    assert.deepEqual(changedPaths(before, project()), [], 'the project is as it was: no .threads, no .views, no lock');
    assert.equal(existsSync(runDir), false, 'no run directory, so no lock, socket, token or log');
    assert.equal(existsSync(join(root, 'xdg')), false);
    const status = aperas('service', 'status');
    assert.equal(status.status, 3, status.stdout + status.stderr);
    assert.match(status.stdout, /^stopped/);
    // a service run directly meets the same check before it opens a graph: a line of its log, a non-zero exit, no lock
    const direct = tsx(SERVICE, []);
    assert.equal(direct.status, 1, direct.stdout + direct.stderr);
    assert.match(log(), /\[ApeironNgn service\] REFUSING TO START: the project .* holds state of the older layout .* and none of the new directories/);
    assert.equal(existsSync(join(runDir, 'apeironngn.lock')), false);
    assert.deepEqual(changedPaths(before, project()), [], 'and the project is still as it was');
    assert.deepEqual(leftoverProcesses(iso), [], 'no service is running');
    rmSync(runDir, { recursive: true, force: true });
  });

  test('the same project after the script starts and answers, and what it serves is what the older files held', () => {
    const dry = migrate();
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    const done = migrate('--apply');
    assert.equal(done.status, 0, done.stdout + done.stderr);
    // the script moves the layout and leaves the stored shape alone: the service refuses the migrated files until `aperas migrate` has stored them in the shape of this code
    const refused = aperas('service', 'start');
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /REFUSING TO START: .* is of stored shape 0, and this code stores shape 2: migrate the mirror first/);
    const shaped = aperas('migrate', '--apply');
    assert.equal(shaped.status, 0, shaped.stdout + shaped.stderr);
    const started = aperas('service', 'start');
    assert.equal(started.status, 0, started.stdout + started.stderr);
    assert.match(started.stdout, /Started — bound to project: scratch\.test/);
    // the thread document: the ids, the children and the texts of the older record, no stored path, the parent the root folder of the threads graph
    const { path: _oldPath, ...old } = oldFormThreads().ArtifactNode[0]! as Record<string, any>;
    const shown: Record<string, any> = JSON.parse(aperas('show', '.threads/coder.md').stdout);
    assert.equal(shown.parent, F_THREADS);
    assert.deepEqual(shown, old);
    const { path: _newPath, ...expected } = newFormThreads().ArtifactNode[0]! as Record<string, any>;
    assert.deepEqual(shown, expected);
    const tree = aperas('tree', '.threads/coder.md');
    assert.equal(tree.status, 0, tree.stderr);
    const blocks = oldFormThreads().BlockNode.filter((b) => b.parent === A_THREAD || old.children.includes(b['@id']) || ['## Topic', '### Task', '**Ask**', '**Report**'].includes(b.title));
    for (const b of blocks) assert.ok(tree.stdout.includes(`${b['@id']}  [${b.type}]  ${b.title}`), `${b['@id']} ${b.title}`);
    assert.ok(tree.stdout.includes(B_THREAD));
    // the links, the views and the sweep
    const links = aperas('check-links');
    assert.equal(links.status, 0, links.stdout + links.stderr);
    assert.match(links.stdout, /Clean pass: 0 link integrity discrepancies found/);
    const view = aperas('tree', '--view', 'thread view');
    assert.equal(view.status, 0, view.stdout + view.stderr);
    assert.ok(view.stdout.startsWith('aperas://tree/.threads/coder.md\n'), view.stdout);
    assert.ok(view.stdout.includes('# Coder thread'), view.stdout);
    const status = aperas('service', 'status');
    assert.equal(status.status, 0, status.stdout + status.stderr);
    for (const graph of ['tree', 'threads.scratch.test', 'views.scratch.test']) assert.match(status.stdout, new RegExp(`mirror lock ${graph.replace('.', '\\.')} \\(`), graph);
    assert.doesNotMatch(log().split('\n').filter((l) => !l.includes('is of stored shape 0')).join('\n'), /WARNING|ERROR|REFUSING/, log()); // but the one refusal of the start before `aperas migrate`
    // the older files are gone and the new service wrote nothing where they were
    for (const k of ['ArtifactNode', 'FolderNode', 'BlockNode', 'TreeView']) assert.equal(existsSync(join(root, `Apeiron/.state/${k}.jsonld`)), false, k);
    const stopped = aperas('service', 'stop');
    assert.equal(stopped.status, 0, stopped.stdout + stopped.stderr);
    for (const k of ['ArtifactNode', 'FolderNode', 'BlockNode', 'TreeView']) assert.equal(existsSync(join(root, `Apeiron/.state/${k}.jsonld`)), false, `${k} after the flush on stop`);
  });

  test('legacy files left beside a new directory: the service starts, logs the WARNING once, and never touches the file', () => {
    const left = join(root, 'Apeiron/.state/TreeView.jsonld');
    const text = oldFormFiles()['Apeiron/.state/TreeView.jsonld']!;
    mkdirSync(join(root, 'Apeiron/.state'), { recursive: true });
    writeFileSync(left, text);
    assert.deepEqual(leftoverProcesses(iso), [], 'no service is running: the run directory below is that of none');
    rmSync(runDir, { recursive: true, force: true });
    const started = aperas('service', 'start');
    assert.equal(started.status, 0, started.stdout + started.stderr);
    const lines = log().split('\n').filter((l) => l.includes('WARNING: state of the older layout is left in'));
    assert.equal(lines.length, 1, log());
    assert.ok(lines[0]!.includes(`left in ${left} and is not read; remove it by hand once the migrated state is checked`), lines[0]);
    assert.ok(lines[0]!.includes(`python3 ${SCRIPT} ${root} is a dry run`), lines[0]);
    // it serves the migrated graphs and nothing from the leftover (the views are the migrated ones)
    assert.equal(aperas('tree', '--view', 'thread view').status, 0);
    assert.equal(aperas('service', 'stop').status, 0);
    assert.equal(readFileSync(left, 'utf8'), text, 'the leftover is as it was');
    assert.equal(existsSync(join(root, 'Apeiron/.state/ArtifactNode.jsonld')), false);
  });
});
