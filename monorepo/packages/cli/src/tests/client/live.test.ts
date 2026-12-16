// The client (`monorepo/packages/client`, a Rust binary) run against a real scratch service: the read verbs and the verbs that only report, each run twice on one state, by the Node CLI (in this process) and by the binary, with standard output, standard error and the exit
// status compared; the verbs that write, with the lines they print checked against what the call has to say; the questions of `project` and `track`, answered on standard input; the six verbs that run on Node, through a fake bundle beside a copy of the binary; and `--version`.
// A scratch service only: the writes go to a copy of the corpus in a scratch directory, never to the real service. The paths of the scratch directory and the times are replaced in what is compared.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readCliVersion } from '../../cliVersion.ts';
import { STORED_SHAPE, SERVICE_OPS } from '../../service/serviceProtocol.ts';
import { runVerb } from '../support/runVerb.ts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';

interface Cargo { hasCargo(): boolean; cargoEnv(): NodeJS.ProcessEnv }
const CLIENT_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'client');
const { hasCargo, cargoEnv } = (await import(pathToFileURL(join(CLIENT_DIR, 'scripts', 'cargo.mjs')).href)) as Cargo;
const BINARY = join(CLIENT_DIR, 'target', 'release', 'aperas');
const APERAS_TS = join(import.meta.dirname, '..', '..', 'aperas.ts');

interface Ran { stdout: string; stderr: string; status: number }

describe('the client and the Node CLI, run live on a scratch service', { skip: !hasCargo() && 'no cargo on this machine' }, () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let c: Corpus;
  let roots: string[] = [];
  let scratch = '';
  /** The binary the verbs are run by: a copy with the Node bundle beside it, as installed, the bundle here being a script that runs the source of the Node CLI. */
  let installed = BINARY;

  const normal = (text: string): string => {
    let out = text;
    for (const root of roots) out = out.split(root).join('<root>');
    return out.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>');
  };
  const fill = (text: string): string => text.replace(/\$([A-Za-z]+)/g, (_, key: string) => {
    const id = (c as unknown as Record<string, string>)[key];
    if (id === undefined) throw new Error(`the corpus has no '${key}'`);
    return id;
  });
  const runNode = async (verb: string, args: string[]): Promise<Ran> => {
    const r = await runVerb(verb, args.map(fill));
    return { stdout: normal(r.stdout), stderr: normal(r.stderr), status: r.status };
  };
  const runBinary = (args: string[], options: { stdin?: string; binary?: string; env?: NodeJS.ProcessEnv } = {}): Ran => {
    const r = spawnSync(options.binary ?? installed, args.map(fill), { cwd: fx.root, encoding: 'utf8', input: options.stdin ?? '', env: { ...process.env, APERAS_CWD: fx.root, ...options.env }, timeout: 20_000 });
    assert.equal(r.error, undefined, String(r.error));
    return { stdout: normal(r.stdout), stderr: normal(r.stderr), status: r.status ?? -1 };
  };
  /** The call made by both, on the one state, and the two answers equal. Only for a call that changes nothing. */
  const same = (name: string, verb: string, args: string[], expect: { status?: number; stdout?: RegExp; stderr?: RegExp } = {}): void => {
    test(name, async () => {
      const node = await runNode(verb, args);
      const binary = runBinary([verb, ...args]);
      assert.deepEqual(binary, node, `what the client prints for '${name}' differs from what the Node CLI prints`);
      assert.equal(node.status, expect.status ?? 0, `${node.stdout}${node.stderr}`);
      if (expect.stdout) assert.match(node.stdout, expect.stdout);
      if (expect.stderr) assert.match(node.stderr, expect.stderr);
    });
  };

  before(() => {
    const built = spawnSync('node', [join(CLIENT_DIR, 'scripts', 'cargo.mjs'), 'build', '--release'], { encoding: 'utf8', env: cargoEnv(), timeout: 300_000 });
    assert.equal(built.status, 0, built.stdout + built.stderr);
  });
  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    dumpMirror(fx);
    roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
    iso = await isolateService(fx);
    await startService(iso);
    scratch = mkdtempSync(join(tmpdir(), 'aperas-client-live-'));
    const bin = join(scratch, 'installed');
    mkdirSync(bin, { recursive: true });
    installed = join(bin, 'aperas');
    copyFileSync(BINARY, installed);
    chmodSync(installed, 0o755);
    writeFileSync(join(bin, 'aperas.js'), `const { spawnSync } = require('node:child_process');\nconst r = spawnSync(process.execPath, ['--import', ${JSON.stringify(import.meta.resolve('tsx'))}, ${JSON.stringify(APERAS_TS)}, ...process.argv.slice(2)], { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n`);
  });
  after(async () => {
    rmSync(scratch, { recursive: true, force: true });
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  // The verbs that change nothing, as the Node CLI prints them
  same('tree of the root', 'tree', [], { stdout: /cmd_demo/ });
  same('tree of a folder, one level deep', 'tree', ['cmd_demo', '--depth', '1'], { stdout: /alpha\.md/ });
  same('tree of an artifact without holders', 'tree', ['cmd_demo/alpha.md', '--no-holders']);
  same('tree of a node by its id', 'tree', ['$beta']);
  same('tree, long', 'tree', ['cmd_demo/beta.md', '--detail', 'long'], { stdout: /║/ });
  same('tree in a graph named by the flag', 'tree', ['cmd_demo', '--graph', 'tree']);
  same('show', 'show', ['cmd_demo/alpha.md/Alpha'], { stdout: /"text"/ });
  same('show --text', 'show', ['$beta', '--text'], { stdout: /Beta intro|Beta/ });
  same('unfold, a peek', 'unfold', ['cmd_demo/alpha.md/Alpha']);
  same('resolve', 'resolve', ['cmd_demo/alpha.md/Alpha', 'cmd_demo/beta.md']);
  same('path', 'path', ['$betaSec'], { stdout: /^aperas:\/\/tree\// });
  same('backlinks with the text', 'backlinks', ['$betaSec', '--text'], { stdout: /║/ });
  same('check-links', 'check-links', [], { stdout: /Scanned \d+ live blocks/ });
  same('check-links as json', 'check-links', ['--json'], { stdout: /"totalLiveBlocks"/ });
  same('profile list with none yet', 'profile', ['list'], { stdout: /No profiles yet/ });
  same('track --reverse', 'track', ['--reverse']);
  same('flush', 'flush', [], { stdout: /^\[aperas flush\] Flushed/ });
  same('reload', 'reload', [], { stdout: /^\[aperas reload\] Reloaded/ });
  same('show of a node that is not there is refused', 'show', ['cmd_demo/nowhere.md'], { status: 1, stderr: /^\[aperas\] Failed: / });
  same('show with no argument prints the usage', 'show', [], { status: 1, stderr: /^Usage: aperas show / });
  same('profile with no subcommand prints the usage', 'profile', [], { status: 1, stderr: /^Usage: aperas profile \{create/ });

  test('a bad detail is refused by both', async () => {
    const node = await runNode('tree', ['cmd_demo', '--detail', 'full']);
    const binary = runBinary(['tree', 'cmd_demo', '--detail', 'full']);
    assert.deepEqual([node.status, binary.status, binary.stdout], [1, 1, '']);
    assert.match(binary.stderr, /^\[aperas\] Failed: .*detail/);
  });

  test('a bad format is refused by both, in the words of each', async () => {
    const node = await runNode('tree', ['cmd_demo', '--format', 'xml']);
    const binary = runBinary(['tree', 'cmd_demo', '--format', 'xml']);
    assert.deepEqual([node.status, binary.status, binary.stdout], [1, 1, '']);
    assert.match(binary.stderr, /^\[aperas\] Failed: .*format/);
  });
  test('a graph the project does not have is refused', () => {
    const binary = runBinary(['tree', 'cmd_demo', '--graph', 'nothing.here']);
    assert.equal(binary.status, 1);
    assert.match(binary.stderr, /^\[aperas\] Failed: .*nothing\.here/);
  });
  test('a flag with no graph after it is refused before the service is asked', () => {
    const binary = runBinary(['tree', '--graph']);
    assert.deepEqual([binary.status, binary.stderr], [1, "[aperas] Failed: '--graph' needs the id of a graph of the project: --graph <id>.\n"]);
  });

  // The verbs that write
  test('insert, update, remove and revive print the lines of their results', () => {
    const inserted = runBinary(['insert', 'cmd_demo/dup.md/Dup', '--flush'], { stdin: '- one\n' });
    assert.equal(inserted.status, 0, inserted.stderr);
    const id = /^aperas:\/\/id\/(BlockNode:[0-9A-Z]+)  \[listItem\]  \S+  \(created\)$/m.exec(inserted.stdout)?.[1];
    assert.ok(id, inserted.stdout);
    const updated = runBinary(['update', id, '--text-only'], { stdin: 'changed\n' });
    assert.match(updated.stdout, /^\[aperas update\] Updated '/);
    const removed = runBinary(['remove', id]);
    assert.equal(removed.stdout, `[aperas remove] Tombstoned '${id}' (${id}).\n`);
    const revived = runBinary(['revive', id, '--flush']);
    assert.match(revived.stdout, /^\[aperas revive\] Revived /);
    assert.deepEqual([updated.status, removed.status, revived.status], [0, 0, 0]);
  });
  test('update with nothing piped is refused by the client', () => {
    const r = runBinary(['update', '$beta']);
    assert.deepEqual([r.status, r.stdout, r.stderr.startsWith('[aperas] Failed: No markdown was piped to stdin')], [1, '', true]);
  });
  test('profiles and views, zoom and fold', () => {
    assert.match(runBinary(['profile', 'create', 'p1', '--name', 'One', '--kind', 'agent']).stdout, /^\[aperas profile\] Created 'p1' \(Profile:/);
    assert.match(runBinary(['profile', 'create-view', 'v1', '--profile', 'p1']).stdout, /Created view 'v1' \(TreeView:[0-9A-Z]+\) under profile 'p1'/);
    assert.match(runBinary(['zoom', '$alpha', '--view', 'v1']).stdout, /\(view 'v1' rooted here\)/);
    assert.match(runBinary(['unfold', '$alphaSec', '--view', 'v1']).stdout, /Alpha Sec/);
    assert.match(runBinary(['fold', '$alphaSec', '--view', 'v1']).stdout, /^\[aperas fold\] Folded /);
    assert.match(runBinary(['profile', 'list']).stdout, /^p1  \[agent\]  One  \(1 view\(s\)\)  Profile:/);
    assert.match(runBinary(['tree', '--view', 'v1']).stdout, /Alpha/);
    assert.match(runBinary(['profile', 'remove-view', 'v1']).stdout, /^\[aperas profile\] Removed view 'v1'\./);
    const missing = runBinary(['profile', 'remove', 'nobody']);
    assert.deepEqual([missing.status, missing.stdout], [1, "[aperas profile] No profile 'nobody' found.\n"]);
    assert.match(runBinary(['profile', 'remove', 'p1']).stdout, /Removed 'p1'/);
  });
  test('retype changes the type of a block', () => {
    const r = runBinary(['retype', '$itemTwo', '--to', 'h3']);
    assert.match(r.stdout, /^\[aperas retype\] BlockNode:[0-9A-Z]+: /);
    assert.equal(r.status, 0, r.stderr);
  });

  // The questions
  test('project writes the file, asks before it overwrites a file that changed, and a no writes nothing', () => {
    const file = join(fx.artifactsRoot, 'cmd_demo', 'alpha.md');
    const dry = runBinary(['project', 'cmd_demo/alpha.md', '--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /^# Alpha/);
    const first = runBinary(['project', 'cmd_demo/alpha.md', '--force']);
    assert.match(first.stdout, /^\[aperas project\] Projected 'cmd_demo\/alpha\.md' to '<root>\/artifacts\/cmd_demo\/alpha\.md'\.\n$/);
    assert.match(readFileSync(file, 'utf8'), /^# Alpha/);
    writeFileSync(file, '# Alpha edited by hand\n');
    const no = runBinary(['project', 'cmd_demo/alpha.md'], { stdin: 'no\n' });
    assert.match(no.stdout, /has changed on disk[\s\S]*Overwrite anyway\? \[yes\/NO\]: \[aperas project\] Skipped/);
    assert.equal(readFileSync(file, 'utf8'), '# Alpha edited by hand\n');
    const closed = runBinary(['project', 'cmd_demo/alpha.md'], { stdin: '' });
    assert.match(closed.stdout, /Overwrite anyway\? \[yes\/NO\]: \[aperas project\] Skipped/);
    const yes = runBinary(['project', 'cmd_demo/alpha.md'], { stdin: 'yes\n' });
    assert.match(yes.stdout, /Overwrite anyway\? \[yes\/NO\]: \[aperas project\] Projected /);
    assert.match(readFileSync(file, 'utf8'), /^# Alpha /);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /edited by hand/);
  });
  test('track holds back a removal, asks, and applies it on yes', () => {
    runBinary(['track']);
    rmSync(join(fx.artifactsRoot, 'cmd_demo', 'gamma.md'));
    const noPrompt = runBinary(['track', '--no-prompt']);
    assert.match(noPrompt.stdout, /would be permanently removed[\s\S]*'cmd_demo\/gamma\.md'[\s\S]*\[aperas track\] Skipped/);
    assert.doesNotMatch(noPrompt.stdout, /Are you sure/);
    const no = runBinary(['track'], { stdin: 'no\n' });
    assert.match(no.stdout, /Are you sure you want to remove these\? \[yes\/NO\]: \[aperas track\] Skipped/);
    const yes = runBinary(['track'], { stdin: 'y\n' });
    assert.match(yes.stdout, /Are you sure you want to remove these\? \[yes\/NO\]: \[aperas track\] Tracked \d+ artifact\(s\), skipped \d+ unchanged, \d+ renamed, 1 removed\./);
    assert.doesNotMatch(runBinary(['track']).stdout, /permanently removed/);
  });
  test('ingest of a file that changed on disk', () => {
    const file = join(fx.artifactsRoot, 'cmd_demo', 'beta.md');
    writeFileSync(file, '# Beta\n\nBeta intro, changed.\n');
    const r = runBinary(['ingest', 'cmd_demo/beta.md', '--track', '--no-prompt']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^\[aperas ingest\] Tracked \d+ artifact\(s\)/);
  });

  // The facts of the handshake: asked of Node once per service, kept in a file of the run directory
  describe('the identity of the client in its handshake', () => {
    const cacheFile = (): string => join(iso.runDir, 'client-identity.json');
    const lock = (): { pid: number; startedAt: string } => JSON.parse(readFileSync(join(iso.runDir, 'apeironngn.lock'), 'utf8')) as { pid: number; startedAt: string };
    const facts = (): { pairs: unknown[]; storedShape: number; ops: string[] } => {
      const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS_TS, 'service', 'status', '--client-identity'], { cwd: fx.root, encoding: 'utf8', env: { ...process.env, APERAS_CWD: fx.root }, timeout: 20_000 });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout) as { pairs: unknown[]; storedShape: number; ops: string[] };
    };

    test('the facts are those the Node CLI sends, and are cached under the lock of the service', () => {
      rmSync(cacheFile(), { force: true });
      assert.equal(runBinary(['flush']).status, 0);
      const cached = JSON.parse(readFileSync(cacheFile(), 'utf8')) as { pid: number; startedAt: string; facts: unknown };
      assert.deepEqual({ pid: cached.pid, startedAt: cached.startedAt }, { pid: lock().pid, startedAt: lock().startedAt });
      assert.deepEqual(cached.facts, facts());
      assert.equal(facts().storedShape, STORED_SHAPE);
      assert.deepEqual(facts().ops, [...SERVICE_OPS]);
    });
    test('a cache of the service that runs is used: facts the service refuses are refused', () => {
      const { pid, startedAt } = lock();
      writeFileSync(cacheFile(), JSON.stringify({ pid, startedAt, facts: { ...facts(), storedShape: 99 } }));
      const r = runBinary(['flush']);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /stores shape 99/);
    });
    test('a service that refuses drops the cache', () => {
      assert.equal(existsSync(cacheFile()), false);
    });
    test('a cache of another start of the service is not used, and is replaced', () => {
      const { pid } = lock();
      writeFileSync(cacheFile(), JSON.stringify({ pid, startedAt: '2001-01-01T00:00:00.000Z', facts: { ...facts(), storedShape: 99 } }));
      assert.equal(runBinary(['flush']).status, 0);
      assert.deepEqual((JSON.parse(readFileSync(cacheFile(), 'utf8')) as { startedAt: string }).startedAt, lock().startedAt);
    });
    test('no bundle beside the binary and no cache is a message, and the service is not asked a verb', () => {
      rmSync(cacheFile(), { force: true });
      const lone = join(scratch, 'lone-handshake');
      mkdirSync(lone, { recursive: true });
      copyFileSync(BINARY, join(lone, 'aperas'));
      chmodSync(join(lone, 'aperas'), 0o755);
      const r = runBinary(['flush'], { binary: join(lone, 'aperas') });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /^\[aperas\] Failed: \[aperas\] The Node CLI .*aperas\.js was not found/);
      assert.equal(existsSync(cacheFile()), false);
    });
  });

  // The verbs on Node, and the version
  describe('what runs on Node', () => {
    let dir = '';
    let binary = '';
    before(() => {
      dir = mkdtempSync(join(tmpdir(), 'aperas-client-node-'));
      binary = join(dir, 'aperas');
      copyFileSync(BINARY, binary);
      chmodSync(binary, 0o755);
      writeFileSync(join(dir, 'aperas.js'), "process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n'); process.stderr.write('from node\\n'); process.exit(3);\n");
    });
    after(() => rmSync(dir, { recursive: true, force: true }));

    for (const args of [['service', 'status', '--x'], ['init'], ['identity', 'show'], ['skill', 'install', '--help'], ['serve'], ['migrate', '--apply'], ['tree', '--help'], ['flush', '-h'], ['--help'], ['-h'], [], ['nothing', 'here']]) {
      test(`aperas ${args.join(' ')} is run by Node with the same arguments, and its status is the client's`, () => {
        const r = runBinary(args, { binary });
        assert.deepEqual([r.stdout, r.stderr, r.status], [`${JSON.stringify(args)}\n`, 'from node\n', 3]);
      });
    }
    test('no Node on the PATH is one fixed message', () => {
      const r = runBinary(['service', 'status'], { binary, env: { PATH: join(dir, 'nowhere') } });
      assert.deepEqual([r.stdout, r.stderr, r.status], ['', '[aperas] This command runs on Node.js, which was not found on the PATH. Install Node.js to use it.\n', 1]);
    });
    test('no bundle beside the binary is named', () => {
      const lone = join(scratch, 'lone');
      mkdirSync(lone, { recursive: true });
      copyFileSync(BINARY, join(lone, 'aperas'));
      chmodSync(join(lone, 'aperas'), 0o755);
      const r = runBinary(['service', 'status'], { binary: join(lone, 'aperas') });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /aperas\.js was not found/);
    });
    test('--version is the version of the Node CLI, and of the crate', () => {
      const r = runBinary(['--version']);
      assert.deepEqual([r.stdout, r.stderr, r.status], [`aperas ${readCliVersion()}\n`, '', 0]);
      const cargo = readFileSync(join(CLIENT_DIR, 'Cargo.toml'), 'utf8');
      assert.match(cargo, new RegExp(`^version = "${readCliVersion().replace(/\./g, '\\.')}"$`, 'm'));
      assert.ok(existsSync(join(CLIENT_DIR, 'package.json')));
      assert.equal((JSON.parse(readFileSync(join(CLIENT_DIR, 'package.json'), 'utf8')) as { version: string }).version, readCliVersion());
    });
  });
});
