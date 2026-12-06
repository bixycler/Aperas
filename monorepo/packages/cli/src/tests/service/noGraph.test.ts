// Where there is no graph (design/packaging.md, "The caller's directory", "The service lifecycle"; the refusal of every command, Turn 70; planning/core.md, Batch 17 step 3b, piece 2). A command that needs a graph
// walks up from the caller's directory (`APERAS_CWD`, else the working directory) to the nearest `aperas.config.json`, and finds none: it is refused, in an installed bundle and in a source run alike, once, where the
// config is looked for (`resolveProjectConfig`, `graphConfig.ts`), with the same words (`noGraphText`): the directory where the search began, whether `APERAS_CWD` was set, nothing created, and `aperas init`; the
// fallback to the `AperasKG` beside the checkout is gone. The commands that need none (`--version`, `--help`, `init`, `skill install`, `identity`) run, in a bundle and in a source run. `start` (and `restart`, `serve`,
// everything that would start a service) also refuses when a mirror directory that a config names does not exist or is not a directory: it says which path, and the config that names it, says to run `aperas init`,
// exits non-zero and creates nothing; and `aperas init` in a scratch directory makes the next `start` work. A client verb has no check of the mirror directory of its own (Turn 72): with no service running for
// such a project it ends on the refusal for want of a service, `service status` reads `stopped`, and `service stop` finds nothing to stop; the refusal is the service's, which will not start on a missing directory.
// Every run sets a scratch run directory and a claimed port, and `APERAS_CWD` is taken out of the environment unless the case gives it. The bundle cases are built into the scratch directory; the test refuses to run
// unless no `aperas.config.json` stands above the scratch directory, and the refusal comes before the lock is claimed, so nothing is spawned in those cases.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { noGraphMessage } from '../../kgService';
import { NoGraphRootError } from '@aperas/core/graphConfig';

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

describe('aperas service start where there is no graph', () => {
  let scratch: string;
  let port: number;
  let bundle: string;
  const run = (name: string): string => join(scratch, name);
  /** The environment of a run: the scratch run directory and port, and `APERAS_CWD` only when `cwd` gives it. */
  const envOf = (callerDirectory?: string): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_RUNTIME_DIR: run('run'), APERAS_HTTP_PORT: String(port) };
    delete env.NODE_TEST_CONTEXT;
    delete env.APERAS_CWD;
    delete env.APERAS_RUNTIME_DIR;
    delete env.APERAS_THREAD_SIZE_CAP;
    if (callerDirectory !== undefined) env.APERAS_CWD = callerDirectory;
    return env;
  };
  const tsx = (args: string[], env: NodeJS.ProcessEnv, cwd = scratch) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, ...args], { encoding: 'utf8', env, cwd, timeout: 60_000, killSignal: 'SIGKILL' });
  const bundled = (args: string[], env: NodeJS.ProcessEnv, cwd: string) => spawnSync(process.execPath, [bundle, ...args], { encoding: 'utf8', env, cwd, timeout: 60_000, killSignal: 'SIGKILL' });
  const listing = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();

  before(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'aperas-nograph-'));
    port = await freePort();
    for (let dir = scratch; ; dir = dirname(dir)) {
      assert.equal(existsSync(join(dir, 'aperas.config.json')), false, `an aperas.config.json at ${dir} would be found by a run in the scratch directory`);
      if (dirname(dir) === dir) break;
    }
    // The bundle sits four directories below the scratch root, where the installed package finds its fallback root: `<scratch>/AperasKG`, which does not exist.
    bundle = join(scratch, 'a', 'b', 'c', 'dist', 'aperas.js');
    await build({ entryPoints: [APERAS], outfile: bundle, bundle: true, platform: 'node', format: 'esm', target: 'node20', banner: { js: '#!/usr/bin/env node' }, logLevel: 'silent' });
    writeFileSync(join(dirname(bundle), 'package.json'), JSON.stringify({ name: 'aperas', version: '0.0.0', type: 'module' }));
    for (const skill of ['aperas', 'aperas-orchestrator', 'aperas-grapher', 'aperas-coder', 'kg-doc-ingest']) { // the skills the package ships, as stand-ins: `skill install` copies them
      mkdirSync(join(dirname(bundle), 'skills', skill), { recursive: true });
      writeFileSync(join(dirname(bundle), 'skills', skill, 'SKILL.md'), `# ${skill}\n`);
    }
  });
  after(() => { rmSync(scratch, { recursive: true, force: true }); });

  /** A project directory with a config whose mirror lies in `apeiron` (not made) and a valid id. */
  const configIn = (dir: string, graphs: unknown = [{ apeiron: 'missing/Apeiron', artifacts: 'missing/artifacts' }], extra: Record<string, unknown> = {}): string => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'aperas.config.json'), JSON.stringify({ projectId: 'nograph.test', graphs, ...extra }));
    return join(dir, 'aperas.config.json');
  };

  test('a config whose mirror directory does not exist: the message names the path, the config that names it and aperas init; exit 1; nothing is created', () => {
    const dir = run('missing-mirror');
    const config = configIn(dir);
    const env = envOf(dir);
    const before = listing(scratch);
    for (const verb of ['start', 'restart']) {
      const r = tsx(['service', verb], env);
      assert.equal(r.status, 1, `${verb}: ${r.stdout}${r.stderr}`);
      assert.equal(r.stdout, '');
      assert.ok(r.stderr.includes(join(dir, 'missing', 'Apeiron')), r.stderr);
      assert.ok(r.stderr.includes(config), r.stderr);
      assert.match(r.stderr, /aperas init/);
      assert.match(r.stderr, /Nothing was created/);
    }
    assert.deepEqual(listing(scratch), before, 'no directory, lock or log was made');
    assert.equal(existsSync(run('run')), false, 'no run directory');
  });

  test('a client verb does not look at the mirror directory: with no service for such a project it ends on the missing service, status reads stopped, stop finds nothing; serve refuses on the path, as start and restart do', () => {
    const dir = run('missing-mirror-clients');
    const config = configIn(dir);
    const env = envOf(dir);
    const before = listing(scratch);
    for (const args of [['tree', '.'], ['show', 'x.md'], ['check-links']]) {
      const r = bundled(args, env, dir);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /No ApeironNgn service running\. Start one with: aperas service start/, args.join(' '));
      assert.doesNotMatch(r.stderr, /There is no graph|Nothing was created/, `${args.join(' ')}: no check of the directory`);
    }
    const status = bundled(['service', 'status'], env, dir);
    assert.equal(status.status, 3, status.stdout + status.stderr);
    assert.match(status.stdout, /^stopped/);
    assert.ok(status.stdout.includes(config) && status.stdout.includes(join(dir, 'missing', 'Apeiron')), status.stdout);
    const stop = bundled(['service', 'stop'], env, dir);
    assert.equal(stop.status, 0, stop.stdout + stop.stderr);
    assert.match(stop.stdout, /No running service found/);
    for (const args of [['serve']]) { // `start` and `restart` are pinned by the first case of this file
      const r = bundled(args, env, dir);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(join(dir, 'missing', 'Apeiron')) && r.stderr.includes(config), `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, /Nothing was created/, args.join(' '));
    }
    assert.deepEqual(listing(scratch), before, 'nothing was created: no directory, lock or log');
    assert.equal(existsSync(run('run')), false, 'and no run directory is left behind');
  });

  test('a path that is a file is not a graph either', () => {
    const dir = run('file-mirror');
    configIn(dir, [{ apeiron: 'a-file', artifacts: 'x' }]);
    writeFileSync(join(dir, 'a-file'), '');
    const r = tsx(['service', 'start'], envOf(dir));
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(join(dir, 'a-file')));
  });

  test('the message function: each record is checked, the config that names the directory is named, and a directory is a graph', () => {
    const dir = run('cfg');
    const config = configIn(dir, [{ apeiron: 'One', artifacts: 'o' }, { apeiron: 'Two', artifacts: 't' }], { default: 'one.kg' });
    mkdirSync(join(dir, 'One')); // the second mirror needs an id of its own, which only a directory that exists can give: One has one, Two is missing and so has the id tree
    writeFileSync(join(dir, 'One', 'aperas.graph.json'), JSON.stringify({ graphId: 'one.kg' }));
    const first = noGraphMessage(dir)!;
    assert.ok(first.includes(config) && first.includes(join(dir, 'Two')) && !first.includes(join(dir, 'One')), first);
    assert.match(first, /the Apeiron directory of the graph "tree" is .*Two \(named by the "graphs" of /);
    mkdirSync(join(dir, 'Two'));
    assert.equal(noGraphMessage(dir), null, 'a config whose Apeiron directories exist');
    rmSync(join(dir, 'One'), { recursive: true });
    assert.throws(() => noGraphMessage(dir), (e: Error) => /two mirrors have the graph id "tree"/.test(e.message), 'a mirror that is missing has no id file: both are read with the id tree, and the config is refused for it');
    assert.throws(() => noGraphMessage(run('no-config-here')), (e: Error) => e instanceof NoGraphRootError && /There is no graph/.test(e.message));
  });

  /** The words every refusal for want of a config has: where the search began and what named it, nothing created, and `aperas init`. */
  const assertRefusal = (label: string, r: { status: number | null; stdout: string; stderr: string }, from: string, via = 'the working directory'): void => {
    assert.equal(r.status, 1, `${label}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', label);
    assert.match(r.stderr, /There is no graph: no aperas\.config\.json was found in /, label);
    assert.ok(r.stderr.includes(`${from} (where the search began: ${via}) or in any directory above it`), `${label}: ${r.stderr}`);
    assert.match(r.stderr, via === 'APERAS_CWD' ? new RegExp(`APERAS_CWD is set to ${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) : /APERAS_CWD is not set/, label);
    assert.doesNotMatch(r.stderr, /fallback/, `${label}: there is no fallback to name`);
    assert.match(r.stderr, /Nothing was created/, label);
    assert.match(r.stderr, /aperas init/, label);
  };

  test('the installed bundle with no config refuses every command that needs a graph: the same message, exit 1, nothing is created or read', () => {
    const cwd = run('refuse-cwd');
    mkdirSync(cwd);
    const before = listing(scratch);
    const commands: string[][] = [
      ['tree', 'design/x.md'], ['show', 'design/x.md'], ['backlinks', 'design/x.md'], ['unfold', 'design/x.md'], ['path', 'design/x.md'], ['resolve', 'design/x.md'],
      ['profile', 'list', 'nobody'], ['flush'], ['reload'], ['check-links'], ['project', 'design/x.md'], ['track'], ['ingest'],
      ['service', 'status'], ['service', 'status', '--json'], ['service', 'stop'], ['service', 'start'], ['service', 'restart'], ['serve'],
    ];
    for (const args of commands) assertRefusal(args.join(' '), bundled(args, envOf(), cwd), cwd);
    assert.deepEqual(listing(scratch), before, 'no directory, lock or log was made');
    assert.equal(existsSync(run('run')), false, 'no run directory');
  });

  test('a source run with no config refuses in the same words: the fallback beside the checkout is gone', () => {
    const cwd = run('source-refuse-cwd');
    mkdirSync(cwd);
    const before = listing(scratch);
    for (const args of [['tree', 'design/x.md'], ['service', 'status'], ['service', 'start'], ['check-links'], ['serve']]) assertRefusal(`source ${args.join(' ')}`, tsx(args, envOf(), cwd), cwd);
    assert.deepEqual(listing(scratch), before, 'nothing was created');
    assert.equal(existsSync(run('run')), false, 'no run directory');
  });

  test('the search starts at the caller\'s directory: a nested directory is named, not its parent; APERAS_CWD, when set, is named instead of the working directory', () => {
    const cwd = run('nested/deeper/still');
    mkdirSync(cwd, { recursive: true });
    assertRefusal('tree', bundled(['tree', 'x.md'], envOf(), cwd), cwd);
    const elsewhere = run('elsewhere-caller');
    mkdirSync(elsewhere);
    assertRefusal('tree through APERAS_CWD', bundled(['tree', 'x.md'], envOf(elsewhere), cwd), elsewhere, 'APERAS_CWD');
    assertRefusal('source tree through APERAS_CWD', tsx(['tree', 'x.md'], envOf(elsewhere), cwd), elsewhere, 'APERAS_CWD');
    const empty = bundled(['tree', 'x.md'], { ...envOf(), APERAS_CWD: '' }, cwd);
    assertRefusal('an empty APERAS_CWD is not set', empty, cwd);
  });

  test('the installed bundle: the commands that need no graph run where there is none', () => {
    const cwd = run('free-cwd');
    mkdirSync(cwd);
    const env = { ...envOf(), XDG_CONFIG_HOME: run('config'), HOME: run('home') };
    mkdirSync(env.HOME!);
    const version = bundled(['--version'], env, cwd);
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout, 'aperas 0.0.0\n');
    for (const args of [['--help'], ['-h'], [], ['tree', '--help'], ['service', '--help'], ['check-links', '--help'], ['serve', '--help'], ['init', '--help'], ['skill', '--help']]) {
      const r = bundled(args, env, cwd);
      assert.equal(r.status, 0, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /Usage|usage/i, args.join(' '));
      assert.equal(r.stderr, '', args.join(' '));
    }
    const identity = bundled(['identity', 'show'], env, cwd);
    assert.equal(identity.status, 0, identity.stdout + identity.stderr);
    assert.match(identity.stdout, /machineNumber: not set/);
    const skill = bundled(['skill', 'install', '--no-agents'], env, cwd);
    assert.equal(skill.status, 0, skill.stdout + skill.stderr);
    assert.ok(existsSync(join(cwd, '.claude', 'skills', 'aperas', 'SKILL.md')), 'the skills were installed in the working directory');
    const init = bundled(['init', '--name', 'free graph'], env, cwd);
    assert.equal(init.status, 0, init.stdout + init.stderr);
    assert.ok(existsSync(join(cwd, 'Apeiron')) && existsSync(join(cwd, 'aperas.config.json')), 'init made the graph');
    assert.equal(JSON.parse(readFileSync(join(cwd, 'aperas.config.json'), 'utf-8')).projectId, 'free-graph');
  });

  test('a source run: the commands that need no graph run where there is none, starting from APERAS_CWD', () => {
    const cwd = run('source-free-cwd');
    const caller = run('source-free-caller');
    mkdirSync(cwd);
    mkdirSync(caller);
    const env = { ...envOf(caller), XDG_CONFIG_HOME: run('config'), HOME: run('home') };
    mkdirSync(env.HOME!, { recursive: true });
    const version = tsx(['--version'], env, cwd);
    assert.equal(version.status, 0, version.stderr);
    assert.match(version.stdout, /^aperas \d+\.\d+\.\d+/);
    const skill = tsx(['skill', 'install', '--no-agents'], env, cwd);
    assert.equal(skill.status, 0, skill.stdout + skill.stderr);
    assert.ok(existsSync(join(caller, '.claude', 'skills', 'aperas', 'SKILL.md')), 'the skills were installed in the caller\'s directory (APERAS_CWD), not in the working directory');
    assert.equal(existsSync(join(cwd, '.claude')), false);
    const init = tsx(['init', '--name', 'Source Graph'], env, cwd);
    assert.equal(init.status, 0, init.stdout + init.stderr);
    assert.ok(existsSync(join(caller, 'Apeiron')) && existsSync(join(caller, 'aperas.config.json')), 'init made the graph in the caller\'s directory');
    assert.equal(existsSync(join(cwd, 'Apeiron')), false);
    assert.equal(JSON.parse(readFileSync(join(caller, 'aperas.config.json'), 'utf-8')).projectId, 'source-graph');
  });

  test('a config above the caller\'s directory, or APERAS_CWD in the project, lets the same commands work against a scratch service', () => {
    const graph = run('worked-graph');
    const below = join(graph, 'below', 'deeper');
    const elsewhere = run('elsewhere-cwd');
    mkdirSync(graph);
    mkdirSync(below, { recursive: true });
    mkdirSync(elsewhere);
    const env = envOf();
    const ok = (label: string, r: { status: number | null; stdout: string; stderr: string }): void => assert.equal(r.status, 0, `${label}: ${r.stdout}${r.stderr}`);
    try {
      ok('init', bundled(['init', '--name', 'worked graph'], env, graph));
      // the config above the working directory
      assert.equal(bundled(['service', 'status'], env, below).status, 3, 'stopped, from a directory below the config');
      ok('start', bundled(['service', 'start'], env, below));
      const status = bundled(['service', 'status'], env, below);
      ok('status', status);
      assert.match(status.stdout, /^ready/);
      ok('check-links', bundled(['check-links'], env, below));
      const tree = bundled(['tree', 'nothing-here.md'], env, below);
      assert.doesNotMatch(tree.stderr, /There is no graph/, `a graph was found: ${tree.stdout}${tree.stderr}`);
      // APERAS_CWD in the project, from a directory with no config above it: the same project, so the same run directory
      const viaVariable = envOf(graph);
      const again = bundled(['service', 'status'], viaVariable, elsewhere);
      ok('status through APERAS_CWD', again);
      assert.match(again.stdout, /^ready/);
      ok('check-links through APERAS_CWD', bundled(['check-links'], viaVariable, elsewhere));
    } finally {
      const stop = bundled(['service', 'stop'], env, below);
      assert.match(stop.stdout, /Stopped|No running service/, stop.stdout + stop.stderr);
    }
  });

  test('aperas init in a scratch directory makes the next service start work, and the service stops', () => {
    const graph = run('graph');
    mkdirSync(graph);
    const env = envOf();
    try {
      assert.equal(bundled(['service', 'start'], env, graph).status, 1, 'refused before init');
      assert.equal(existsSync(join(graph, 'Apeiron')), false, 'and nothing made');
      const init = bundled(['init', '--name', 'scratch graph'], env, graph);
      assert.equal(init.status, 0, init.stdout + init.stderr);
      assert.ok(existsSync(join(graph, 'Apeiron')) && existsSync(join(graph, 'aperas.config.json')));
      const start = bundled(['service', 'start'], env, graph);
      assert.equal(start.status, 0, `${start.stdout}${start.stderr}`);
      assert.ok(start.stdout.includes(join(graph, 'Apeiron')) && start.stdout.includes('project: scratch-graph'), start.stdout);
      const status = bundled(['service', 'status'], env, graph);
      assert.equal(status.status, 0, status.stdout);
      assert.match(status.stdout, /^ready/);
    } finally {
      const stop = bundled(['service', 'stop'], env, graph);
      assert.match(stop.stdout, /Stopped|No running service/, stop.stdout + stop.stderr);
    }
  });
});
