// `aperas init` (design/packaging.md, "aperas init"; planning/core.md, Batch 17 step 2), always in a scratch directory: the config it writes carries the hint keys `"//httpPort"`, `"//runtimeDir"`,
// `"//threadSizeCap"` and `"//perfLog"` and every reader of the config takes it as it takes the config without them (renaming a key turns the setting on); it makes the threads graph (`.threads/Apeiron`, `.threads/artifacts`)
// with the empty `coder.md` and `grapher.md` documents and their root heading, which a scratch service serves and `tree .threads/coder.md` shows and the skill's recipes work on; it writes the `./aperas` wrapper only where
// `node_modules/.bin/aperas` exists and never over a file, and the wrapper hands the directory it was called from on as `APERAS_CWD` (kept when the caller set one) before it stands in the project root; it writes
// a `.gitignore` with three entries or adds the missing ones to the one there; a second `init` writes nothing and says so. The service the thread case starts runs on a scratch run directory and a claimed port, and is stopped in `finally`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import {
  DEFAULT_HTTP_PORT, DEFAULT_THREAD_SIZE_CAP, SUGGESTED_HTTP_PORT, isHintKey, resolveProjectConfig, resolveProjectName, resolveEffectiveThreadSizeCap, resolveServiceSettings,
} from '@aperas/core/graphConfig';
import { GITIGNORE_COMMENT, GITIGNORE_ENTRIES, THREAD_DOCUMENTS, WRAPPER_TEXT, projectIdOfName, writeGitignore, type InitReport } from '../../kgInit';
import type { ServiceStatus } from '../../kgService';
import { sortedPairs } from '../../service/serviceProtocol';
import { projectPairs } from '../support/fixture.ts';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');
const uid = typeof process.getuid === 'function' ? `-${process.getuid()}` : '';
const VARS = ['APERAS_CWD', 'APERAS_HTTP_PORT', 'APERAS_RUNTIME_DIR', 'XDG_RUNTIME_DIR', 'APERAS_THREAD_SIZE_CAP'] as const;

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

describe('aperas init', () => {
  let scratch: string;
  let port: number;
  const saved: Record<string, string | undefined> = {};
  const at = (name: string): string => join(scratch, name);
  /** The environment of a child: the scratch run directory and the claimed port, and no `APERAS_CWD`: the child starts from its working directory. */
  const childEnv = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_RUNTIME_DIR: at('xdg'), APERAS_RUNTIME_DIR: at('run'), APERAS_HTTP_PORT: String(port) };
    for (const v of ['APERAS_CWD', 'APERAS_THREAD_SIZE_CAP', 'NODE_TEST_CONTEXT']) delete env[v];
    return env;
  };
  const aperas = (args: string[], cwd: string) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, ...args], { encoding: 'utf8', env: childEnv(), cwd, timeout: 60_000, killSignal: 'SIGKILL' });
  const listing = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
  const readConfig = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'aperas.config.json'), 'utf-8'));
  const writeConfig = (dir: string, body: Record<string, unknown>): void => writeFileSync(join(dir, 'aperas.config.json'), JSON.stringify(body, null, 2) + '\n');
  /** A project directory with a stub `node_modules/.bin/aperas` that echoes its arguments and its working directory. */
  const withStub = (dir: string): void => {
    mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
    const stub = join(dir, 'node_modules', '.bin', 'aperas');
    writeFileSync(stub, '#!/bin/sh\necho "stub args: $*"\necho "stub cwd: $(pwd)"\necho "stub APERAS_CWD: ${APERAS_CWD-unset}"\n');
    chmodSync(stub, 0o755);
  };
  const clearEnv = (vars: Record<string, string> = {}): void => {
    for (const v of VARS) delete process.env[v];
    for (const [k, v] of Object.entries(vars)) process.env[k] = v;
  };

  before(async () => {
    for (const v of VARS) saved[v] = process.env[v];
    scratch = mkdtempSync(join(tmpdir(), 'aperas-init-'));
    port = await freePort();
    for (let dir = scratch; ; dir = dirname(dir)) {
      assert.equal(existsSync(join(dir, 'aperas.config.json')), false, `an aperas.config.json at ${dir} would be found by a walk from the scratch directory`);
      if (dirname(dir) === dir) break;
    }
  });
  after(() => {
    for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; }
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the config carries the five hint keys, all valid JSON and all hints', () => {
    const dir = at('hints');
    mkdirSync(dir);
    const r = aperas(['init', '--name', 'My Project'], dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const config = readConfig(dir);
    assert.equal('graph' in config, false, 'the old key is not written');
    assert.deepEqual(config.graphs, [{ apeiron: 'Apeiron', artifacts: 'artifacts' }]);
    assert.equal(config.projectId, 'my-project', 'the project id is derived from the name');
    assert.equal(config.name, 'My Project');
    const hints = Object.keys(config).filter(isHintKey);
    assert.deepEqual(hints, ['//httpPort', '//runtimeDir', '//threadSizeCap', '//perfLog', '//tombstoneGraceSeconds', '//search']);
    assert.equal(config['//perfLog'], false, 'the performance detail log is off until the key is renamed');
    assert.equal(config['//tombstoneGraceSeconds'], 86400, 'the hint shows the default window of the sweep, in seconds');
    assert.equal(config['//httpPort'], SUGGESTED_HTTP_PORT);
    assert.equal(SUGGESTED_HTTP_PORT, 52736);
    assert.equal(config['//threadSizeCap'], DEFAULT_THREAD_SIZE_CAP);
    assert.equal(typeof config['//runtimeDir'], 'string');
    assert.equal(config['//runtimeDir'], join(at('xdg'), `my-project-aperas${uid}`), 'the default the run directory would have, for this project id (XDG_RUNTIME_DIR is the scratch one in the child)');
    assert.ok(r.stdout.includes(`Project "My Project" (my-project) ready, configured by ${join(dir, 'aperas.config.json')} `), 'the closing line names the project, its id and the config: ' + r.stdout);
  });

  test('the project id: derived from the name, or given with --project-id; a name that gives none is refused before anything is written', () => {
    assert.equal(projectIdOfName('My Project'), 'my-project');
    assert.equal(projectIdOfName('  AI Twin Brain!! '), 'ai-twin-brain');
    assert.equal(projectIdOfName('v1.2_x'), 'v1-2-x');
    for (const bad of ['', '!!!', 'id', 'x'.repeat(64)]) assert.equal(projectIdOfName(bad), null, JSON.stringify(bad));
    const given = at('given-id');
    mkdirSync(given);
    const ok = aperas(['init', '--name', 'Given Id', '--project-id', 'given.prj'], given);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.deepEqual([readConfig(given).projectId, readConfig(given).name], ['given.prj', 'Given Id']);
    const refused = at('refused-id');
    mkdirSync(refused);
    const before = listing(refused);
    for (const args of [['--name', '!!!'], ['--name', 'ok', '--project-id', 'Not Valid'], ['--project-id']]) {
      const r = aperas(['init', ...args], refused);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /project id|--project-id/);
    }
    assert.deepEqual(listing(refused), before, 'nothing was written');
  });

  test('every reader of the config takes the hints as if they were not there; renaming a key turns the setting on', () => {
    const dir = at('readers');
    mkdirSync(dir);
    assert.equal(aperas(['init', '--name', 'readers'], dir).status, 0);
    clearEnv({ XDG_RUNTIME_DIR: at('xdg') });
    const read = () => ({
      config: resolveProjectConfig(dir), settings: resolveServiceSettings(dir), name: resolveProjectName(dir), cap: resolveEffectiveThreadSizeCap(dir),
    });
    const withHints = read();
    const full = readConfig(dir);
    const stripped = Object.fromEntries(Object.entries(full).filter(([k]) => !isHintKey(k)));
    writeConfig(dir, stripped);
    const without = read();
    assert.deepEqual(withHints, without, 'the same project config, service settings, name and thread cap with and without the hint keys');
    assert.equal(withHints.settings.httpPort.value, DEFAULT_HTTP_PORT);
    assert.equal(withHints.settings.httpPort.via, 'default');
    assert.equal(withHints.settings.runtimeDir.via, 'default');
    // a hint key renamed turns its setting on, one at a time
    writeConfig(dir, { ...stripped, httpPort: full['//httpPort'] });
    assert.deepEqual([read().settings.httpPort.value, read().settings.httpPort.via], [52736, 'config']);
    writeConfig(dir, { ...stripped, runtimeDir: full['//runtimeDir'] });
    assert.deepEqual([read().settings.runtimeDir.value, read().settings.runtimeDir.via], [full['//runtimeDir'], 'config']);
    writeConfig(dir, { ...stripped, threadSizeCap: 7 });
    assert.equal(read().cap, 7);
    writeConfig(dir, { ...stripped, perfLog: full['//perfLog'] });
    assert.equal(read().config.perfLog, false);
    writeConfig(dir, { ...stripped, perfLog: true });
    assert.equal(read().config.perfLog, true);
    // and the whole config with the hints still in it and one of them on
    writeConfig(dir, { ...full, httpPort: 41234 });
    assert.equal(read().settings.httpPort.value, 41234);
    assert.equal(read().settings.runtimeDir.via, 'default', 'a hint key left as it is stays off');
  });

  test('service status, as a command, reads the config with the hints and reports the defaults', () => {
    const dir = at('status');
    mkdirSync(dir);
    assert.equal(aperas(['init', '--name', 'status'], dir).status, 0);
    const r = aperas(['service', 'status', '--json'], dir);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    const st = JSON.parse(r.stdout) as ServiceStatus;
    assert.equal(st.state, 'stopped');
    assert.deepEqual([st.settings.httpPort.value, st.settings.httpPort.via], [port, 'environment'], 'the port of the environment, which the child is given');
    assert.equal(st.resolvedProjectId, 'status');
    const real = realpathSync(dir);
    assert.deepEqual(st.resolvedPairs, sortedPairs(projectPairs(real, join(real, 'Apeiron'), join(real, 'artifacts'))), 'the content mirror, the threads graph and the views graph');
    assert.equal(st.configPath, join(dir, 'aperas.config.json'));
  });

  test('the thread documents: empty, with their root heading, in the threads graph of the project, served by a scratch service and reached by the alias; the skill recipe works on them', () => {
    const dir = at('threads');
    mkdirSync(dir);
    const init = aperas(['init', '--name', 'threads'], dir);
    assert.equal(init.status, 0, init.stdout + init.stderr);
    assert.deepEqual(THREAD_DOCUMENTS.map((d) => d.path), ['coder.md', 'grapher.md']);
    assert.equal(readFileSync(join(dir, '.threads', 'artifacts', 'coder.md'), 'utf-8'), '# Coder thread\n');
    assert.equal(readFileSync(join(dir, '.threads', 'artifacts', 'grapher.md'), 'utf-8'), '# Grapher thread\n');
    assert.match(init.stdout, /Wrote \.threads\/artifacts\/coder\.md/);
    assert.match(init.stdout, /Wrote \.threads\/artifacts\/grapher\.md/);
    assert.equal(existsSync(join(dir, 'artifacts', '.threads')), false, 'nothing is written under artifacts/ for the threads');
    assert.equal(existsSync(join(dir, '.views')), false, 'the views graph is made by the service at its first flush, not by init');
    assert.equal(existsSync(join(dir, 'Apeiron', '.state')), false, 'and no state directory of the content mirror: the service makes it for its lock');
    assert.deepEqual(readdirSync(join(dir, '.threads', 'Apeiron')).sort(), ['ArtifactNode.jsonld', 'BlockNode.jsonld', 'FolderNode.jsonld', 'aperas.graph.json']);
    // the threads graph holds them with the paths of its own, under a root folder of its own, and the main graph holds neither a document nor a folder
    const threadDocs = JSON.parse(readFileSync(join(dir, '.threads', 'Apeiron', 'ArtifactNode.jsonld'), 'utf-8')) as Array<{ title: string; path?: string }>;
    assert.equal(threadDocs.some((d) => 'path' in d), false, 'a document stores no path');
    assert.deepEqual(threadDocs.map((d) => d.title).sort(), ['coder.md', 'grapher.md']);
    const threadFolders = JSON.parse(readFileSync(join(dir, '.threads', 'Apeiron', 'FolderNode.jsonld'), 'utf-8')) as Array<{ root?: boolean; path?: string; children: string[] }>;
    assert.equal(threadFolders.length, 1);
    assert.equal(threadFolders[0]!.root, true, 'the root folder is marked, and stores no path');
    assert.equal('path' in threadFolders[0]!, false);
    assert.equal(threadFolders[0]!.children.length, 2);
    for (const kind of ['ArtifactNode', 'BlockNode', 'Profile']) assert.equal(readFileSync(join(dir, 'Apeiron', `${kind}.jsonld`), 'utf-8'), '[]\n', `the main graph's ${kind} file is empty`);
    const mainFolders = JSON.parse(readFileSync(join(dir, 'Apeiron', 'FolderNode.jsonld'), 'utf-8')) as Array<{ root?: boolean; children: string[] }>;
    assert.deepEqual(mainFolders.map((f) => [f.root, f.children]), [[true, []]], 'the main graph holds its root folder and nothing under it: no entry for the threads');
    try {
      const start = aperas(['service', 'start'], dir);
      assert.equal(start.status, 0, start.stdout + start.stderr);
      for (const [path, heading] of [['.threads/coder.md', '# Coder thread'], ['.threads/grapher.md', '# Grapher thread']] as const) {
        const tree = aperas(['tree', path], dir);
        assert.equal(tree.status, 0, tree.stdout + tree.stderr);
        assert.match(tree.stdout, /ArtifactNode:\S+\s+\[ArtifactNode\]\s+(coder|grapher)\.md/);
        assert.ok(tree.stdout.includes(`[heading]  ${heading}`), tree.stdout);
      }
      // Step 1 of the skill's thread recipes: resolve the id, insert a topic under the thread, then a task under the topic
      const resolved = aperas(['resolve', '.threads/coder.md'], dir);
      const threadId = /aperas:\/\/id\/(\S+)/.exec(resolved.stdout)?.[1];
      assert.ok(threadId, resolved.stdout + resolved.stderr);
      const topic = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'insert', threadId!, '--flush'], { input: '## topic\n', encoding: 'utf8', env: childEnv(), cwd: dir, timeout: 60_000, killSignal: 'SIGKILL' });
      assert.equal(topic.status, 0, topic.stdout + topic.stderr);
      const topicId = /aperas:\/\/id\/(BlockNode:\S+)/.exec(topic.stdout)?.[1];
      assert.ok(topicId, topic.stdout);
      const task = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'insert', topicId!, '--flush'], { input: '### task\n', encoding: 'utf8', env: childEnv(), cwd: dir, timeout: 60_000, killSignal: 'SIGKILL' });
      assert.equal(task.status, 0, task.stdout + task.stderr);
      const tree = aperas(['tree', '.threads/coder.md'], dir);
      assert.ok(tree.stdout.includes('## topic') && tree.stdout.includes('### task'), tree.stdout);
      // an ingest of the rest of the tree makes the root of the main graph, and the threads are no part of it
      mkdirSync(join(dir, 'artifacts', 'design'));
      writeFileSync(join(dir, 'artifacts', 'design', 'x.md'), '# X\n\ntext\n');
      assert.equal(aperas(['track'], dir).status, 0);
      assert.equal(aperas(['ingest'], dir).status, 0);
      const whole = aperas(['tree', '.'], dir).stdout;
      assert.equal((whole.match(/\[FolderNode\]\s+Artifacts/g) ?? []).length, 1, whole);
      assert.ok(whole.includes('x.md') && !whole.includes('coder.md') && !whole.includes('grapher.md'), whole);

    } finally {
      const stop = aperas(['service', 'stop'], dir);
      assert.match(stop.stdout, /Stopped|No running service/, stop.stdout + stop.stderr);
    }
  });

  test('the wrapper: written, executable, runs from another directory in the project; not written without the stub; never overwritten', () => {
    const dir = at('wrapped');
    mkdirSync(dir);
    withStub(dir);
    const init = aperas(['init', '--name', 'wrapped'], dir);
    assert.equal(init.status, 0, init.stdout + init.stderr);
    const wrapper = join(dir, 'aperas');
    assert.equal(readFileSync(wrapper, 'utf-8'), WRAPPER_TEXT);
    assert.equal(WRAPPER_TEXT, '#!/bin/sh\nROOT_DIR=$(cd "$(dirname "$0")" && pwd)\nhere=$(pwd)\ncd "$ROOT_DIR" && exec env APERAS_CWD="${APERAS_CWD:-$here}" "$ROOT_DIR/node_modules/.bin/aperas" "$@"\n');
    assert.ok(!WRAPPER_TEXT.includes('LD_LIBRARY_PATH'));
    assert.ok(!WRAPPER_TEXT.includes('export'), 'the variable is set through env for that exec, never exported');
    assert.equal(statSync(wrapper).mode & 0o777, 0o755);
    assert.match(init.stdout, /Wrote aperas\n/);
    const elsewhere = at('elsewhere');
    mkdirSync(elsewhere);
    const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => { const e = { ...process.env, ...extra }; if (!('APERAS_CWD' in extra)) delete e.APERAS_CWD; return e; };
    const run = spawnSync(wrapper, ['--version', 'x y'], { encoding: 'utf8', cwd: elsewhere, env: env() });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(run.stdout.includes('stub args: --version x y'), run.stdout);
    assert.ok(run.stdout.includes(`stub cwd: ${dir}`), run.stdout);
    assert.ok(run.stdout.includes(`stub APERAS_CWD: ${realpathSync(elsewhere)}`), `the directory it was called from, handed on: ${run.stdout}`);
    // from a subdirectory of the project, the subdirectory is what is handed on and the stub stands in the project root
    const sub = join(dir, 'a', 'b');
    mkdirSync(sub, { recursive: true });
    const fromSub = spawnSync(wrapper, [], { encoding: 'utf8', cwd: sub, env: env() });
    assert.ok(fromSub.stdout.includes(`stub APERAS_CWD: ${realpathSync(sub)}`) && fromSub.stdout.includes(`stub cwd: ${dir}`), fromSub.stdout);
    // a value set by hand survives, an empty one is replaced by the calling directory
    const byHand = spawnSync(wrapper, [], { encoding: 'utf8', cwd: elsewhere, env: env({ APERAS_CWD: '/some/where' }) });
    assert.ok(byHand.stdout.includes('stub APERAS_CWD: /some/where'), byHand.stdout);
    const empty = spawnSync(wrapper, [], { encoding: 'utf8', cwd: elsewhere, env: env({ APERAS_CWD: '' }) });
    assert.ok(empty.stdout.includes(`stub APERAS_CWD: ${realpathSync(elsewhere)}`), empty.stdout);
    // never exported into the caller's shell: the variable is still unset after the wrapper has run in it
    const shell = spawnSync('sh', ['-c', `${JSON.stringify(wrapper)} > /dev/null; echo "after: \${APERAS_CWD-unset}"`], { encoding: 'utf8', cwd: elsewhere, env: env() });
    assert.equal(shell.stdout.trim(), 'after: unset', shell.stdout + shell.stderr);

    // no stub: no wrapper, and the screen says why
    const bare = at('bare');
    mkdirSync(bare);
    const r = aperas(['init', '--name', 'bare'], bare);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(existsSync(join(bare, 'aperas')), false);
    assert.match(r.stdout, /Skipped aperas: no node_modules\/\.bin\/aperas here/);

    // a wrapper already there is left as it is, and the screen says so
    const owned = at('owned');
    mkdirSync(owned);
    withStub(owned);
    writeFileSync(join(owned, 'aperas'), '#!/bin/sh\necho mine\n');
    const o = aperas(['init', '--name', 'owned'], owned);
    assert.equal(o.status, 0, o.stdout + o.stderr);
    assert.equal(readFileSync(join(owned, 'aperas'), 'utf-8'), '#!/bin/sh\necho mine\n');
    assert.match(o.stdout, /Skipped aperas: already there/);
  });

  test('the wrapper with a real bundle: the caller\'s directory decides the project, whichever project the wrapper belongs to', async () => {
    const dir = at('bundled');
    mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
    const bundle = join(dir, 'node_modules', '.bin', 'aperas');
    await build({ entryPoints: [APERAS], outfile: bundle, bundle: true, platform: 'node', format: 'esm', target: 'node20', banner: { js: '#!/usr/bin/env node' }, logLevel: 'silent' });
    chmodSync(bundle, 0o755);
    writeFileSync(join(dir, 'node_modules', '.bin', 'package.json'), JSON.stringify({ name: 'aperas', version: '9.9.9', type: 'module' }));
    const init = spawnSync(process.execPath, [bundle, 'init', '--name', 'bundled'], { encoding: 'utf8', env: childEnv(), cwd: dir, timeout: 60_000, killSignal: 'SIGKILL' });
    assert.equal(init.status, 0, init.stdout + init.stderr);
    assert.ok(existsSync(join(dir, 'aperas')), 'the wrapper is written by the bundle');
    const other = at('bundled-other'); // a second project, with its own config
    mkdirSync(other);
    const otherInit = spawnSync(process.execPath, [bundle, 'init', '--name', 'second'], { encoding: 'utf8', env: childEnv(), cwd: other, timeout: 60_000, killSignal: 'SIGKILL' });
    assert.equal(otherInit.status, 0, otherInit.stdout + otherInit.stderr);
    const bare = at('bundled-no-config'); // a directory with no config above it
    mkdirSync(bare);
    const wrapper = join(dir, 'aperas');
    const run = (args: string[], cwd: string, vars: Record<string, string> = {}) => spawnSync(wrapper, args, { encoding: 'utf8', env: { ...childEnv(), ...vars }, cwd, timeout: 60_000 });
    const statusOf = (r: ReturnType<typeof run>): ServiceStatus => { assert.equal(r.status, 3, r.stdout + r.stderr); return JSON.parse(r.stdout) as ServiceStatus; };

    const version = run(['--version'], bare);
    assert.equal(version.status, 0, version.stdout + version.stderr);
    assert.match(version.stdout, /9\.9\.9/, '--version needs no graph');
    // (i) from a subdirectory of its own project: the project's config
    const sub = join(dir, 'a', 'b');
    mkdirSync(sub, { recursive: true });
    const fromSub = statusOf(run(['service', 'status', '--json'], sub));
    assert.equal(fromSub.configPath, join(dir, 'aperas.config.json'));
    assert.equal(fromSub.resolvedProjectId, 'bundled');
    // (ii) from the directory of a second project: that project, not the wrapper's
    const fromOther = statusOf(run(['service', 'status', '--json'], other));
    assert.equal(fromOther.configPath, join(other, 'aperas.config.json'), 'the wrapper hands on the directory it was called from, not the project root it stands in');
    assert.equal(fromOther.resolvedProjectId, 'second');
    // (iii) from a directory with no config above it: refused, naming that directory; through the wrapper the variable is set (by the wrapper), and run without it the bundle says it is not set
    const refused = run(['service', 'status', '--json'], bare);
    assert.equal(refused.status, 1, refused.stdout + refused.stderr);
    assert.ok(refused.stderr.includes(`no aperas.config.json was found in ${bare} (where the search began: APERAS_CWD)`) && refused.stderr.includes(`APERAS_CWD is set to ${bare}`), refused.stderr);
    const direct = spawnSync(process.execPath, [bundle, 'service', 'status', '--json'], { encoding: 'utf8', env: childEnv(), cwd: bare, timeout: 60_000 });
    assert.equal(direct.status, 1, direct.stdout + direct.stderr);
    assert.ok(direct.stderr.includes(`no aperas.config.json was found in ${bare} (where the search began: the working directory)`) && direct.stderr.includes('APERAS_CWD is not set'), direct.stderr);
    // (iv) APERAS_CWD set by hand survives the wrapper: the project it names, from another project's directory; a refusal names the variable as set
    const byHand = statusOf(run(['service', 'status', '--json'], other, { APERAS_CWD: dir }));
    assert.equal(byHand.configPath, join(dir, 'aperas.config.json'));
    assert.equal(byHand.resolvedProjectId, 'bundled');
    const byHandRefused = run(['service', 'status', '--json'], other, { APERAS_CWD: bare });
    assert.equal(byHandRefused.status, 1, byHandRefused.stdout + byHandRefused.stderr);
    assert.ok(byHandRefused.stderr.includes(`APERAS_CWD is set to ${bare}`), byHandRefused.stderr);
  });

  test('the .gitignore: written with the three entries under a comment; added to, line by line, when there is one; no other line is touched', () => {
    assert.deepEqual([...GITIGNORE_ENTRIES], ['.threads/', '.views/', 'Apeiron/.state/']);
    const text = (dir: string): string => readFileSync(join(dir, '.gitignore'), 'utf-8');
    // the cases run the writer itself on scratch directories (the screen lines are the report's)
    const write = (name: string, content: string | null): { dir: string; report: InitReport } => {
      const dir = at(name);
      mkdirSync(dir);
      if (content !== null) writeFileSync(join(dir, '.gitignore'), content);
      const report: InitReport = { wrote: [], skipped: [] };
      writeGitignore(dir, report);
      return { dir, report };
    };
    const tail = `${GITIGNORE_COMMENT}\n.threads/\n.views/\nApeiron/.state/\n`;
    // none there: written
    const fresh = write('ignore-fresh', null);
    assert.equal(text(fresh.dir), tail);
    assert.deepEqual(fresh.report.wrote, ['.gitignore']);
    // one there without them: appended after the old lines, which are as they were
    const old = write('ignore-old', 'node_modules/\n*.log\n\n# mine\ndist/\n');
    assert.equal(text(old.dir), `node_modules/\n*.log\n\n# mine\ndist/\n${tail}`);
    assert.deepEqual(old.report.wrote, ['.gitignore (added .threads/, .views/, Apeiron/.state/)']);
    // a file that does not end in a newline: the join is clean
    assert.equal(text(write('ignore-nonl', 'dist/').dir), `dist/\n${tail}`);
    // an empty file
    assert.equal(text(write('ignore-empty', '').dir), tail);
    // some there: only the others are added (and the comment, which is not there); an old line of an earlier layout stays
    const half = write('ignore-half', 'artifacts/.threads/\n.threads/\nbuild/\n');
    assert.equal(text(half.dir), `artifacts/.threads/\n.threads/\nbuild/\n${GITIGNORE_COMMENT}\n.views/\nApeiron/.state/\n`);
    assert.deepEqual(half.report.wrote, ['.gitignore (added .views/, Apeiron/.state/)']);
    // the lines compare whole: an entry that only contains one of them is not one of them
    assert.equal(text(write('ignore-whole', '/Apeiron/.state/\n.threads/x\n').dir), `/Apeiron/.state/\n.threads/x\n${tail}`);
    // all there (here with CRLF line ends): skipped, the file is as it was, and the screen says so
    const ownText = '.threads/\r\n.views/\r\nApeiron/.state/\r\n';
    const both = write('ignore-both', ownText);
    assert.equal(text(both.dir), ownText);
    assert.deepEqual(both.report, { wrote: [], skipped: [{ path: '.gitignore', reason: 'already holds all the entries' }] });
  });

  test('a second init writes nothing and says so; an init where parts are already there skips them and says which', () => {
    const dir = at('again');
    mkdirSync(dir);
    withStub(dir);
    const first = aperas(['init', '--name', 'again'], dir);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /Wrote \.gitignore\n/);
    const before = listing(dir);
    const contents = Object.fromEntries(before.filter((p) => statSync(join(dir, p)).isFile()).map((p) => [p, readFileSync(join(dir, p), 'utf-8')]));
    assert.equal(contents['.gitignore'], `${GITIGNORE_COMMENT}\n.threads/\n.views/\nApeiron/.state/\n`, 'the first init wrote the .gitignore, which the second leaves as it is');
    const second = aperas(['init', '--name', 'other'], dir);
    assert.equal(second.status, 1, second.stdout + second.stderr);
    assert.match(second.stderr, /already exists — this directory is already a graph root; nothing was written/);
    assert.deepEqual(listing(dir), before);
    for (const [p, text] of Object.entries(contents)) assert.equal(readFileSync(join(dir, p), 'utf-8'), text, `${p} is as it was`);

    // no config but parts of a graph already there: those are skipped, the rest is written
    const partial = at('partial');
    mkdirSync(join(partial, 'Apeiron'), { recursive: true });
    mkdirSync(join(partial, '.threads', 'artifacts'), { recursive: true });
    withStub(partial);
    writeFileSync(join(partial, 'Apeiron', 'BlockNode.jsonld'), '[]\n');
    writeFileSync(join(partial, '.threads', 'artifacts', 'coder.md'), '# My own coder thread\n');
    writeFileSync(join(partial, 'aperas'), '#!/bin/sh\necho mine\n');
    const p = aperas(['init', '--name', 'partial'], partial);
    assert.equal(p.status, 0, p.stdout + p.stderr);
    assert.match(p.stdout, /Skipped Apeiron\/BlockNode\.jsonld: already there/);
    assert.match(p.stdout, /Skipped \.threads\/artifacts\/coder\.md: already there/);
    assert.match(p.stdout, /Skipped aperas: already there/);
    assert.match(p.stdout, /Wrote \.threads\/artifacts\/grapher\.md/);
    assert.equal(readFileSync(join(partial, 'Apeiron', 'BlockNode.jsonld'), 'utf-8'), '[]\n');
    assert.equal(readFileSync(join(partial, '.threads', 'artifacts', 'coder.md'), 'utf-8'), '# My own coder thread\n');
    assert.equal(readFileSync(join(partial, 'aperas'), 'utf-8'), '#!/bin/sh\necho mine\n');
    assert.equal(readFileSync(join(partial, '.threads', 'artifacts', 'grapher.md'), 'utf-8'), '# Grapher thread\n');
  });
});
