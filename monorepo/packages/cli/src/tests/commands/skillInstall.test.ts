// `aperas skill install` and the agent definitions (planning/core.md, Batch 17 step 3): by default the skills and, for the hosts that read an agent directory (`claude`, `agents`), the two role agents'
// definitions; `--no-agents` skips them; `codex`, `cursor` and `opencode` get the skills only and the screen says only that no agent definitions are installed for the host; `--global` installs the definitions for `claude` only (the home-level directory of `agents` is not verified), and says so for `agents`; `--force` overwrites and without it an existing skill or definition is skipped, and
// the screen says so; the project is the directory that holds the nearest `aperas.config.json` found from the caller's directory (so an install run from a subdirectory, or through the wrapper that hands a
// subdirectory on, lands in the project root), else the caller's directory, and the first line of the output says which directory it installs into and how it was found (the config, the caller's directory, or the home directory of `--global`); with an executable `./aperas` in the project root (not for `--global`) each installed definition has one added line after its frontmatter, never doubled by a second install. Every
// case runs in scratch directories: the install in a scratch project directory as the caller's directory (`APERAS_CWD`), `--global` with `HOME` pointed at a scratch directory; the one end-to-end case runs the CLI itself.
import { describe, test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGENT_HOSTS, AGENT_NAMES, CALLER_LINE, resolveAgentsRoot, runInstall, withCallerLine } from '../../kgSkill';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');
const CLI_DIR = join(import.meta.dirname, '..', '..', '..');
const SKILLS = ['aperas', 'aperas-orchestrator', 'aperas-grapher', 'aperas-coder', 'kg-doc-ingest'];

describe('aperas skill install: the agent definitions', () => {
  let scratch: string;
  let project: string;
  let home: string;
  let savedCwd: string | undefined;
  let savedHome: string | undefined;
  let n = 0;

  before(() => { scratch = mkdtempSync(join(tmpdir(), 'aperas-skillinstall-')); savedCwd = process.env.APERAS_CWD; savedHome = process.env.HOME; });
  after(() => { if (savedCwd === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = savedCwd; if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome; rmSync(scratch, { recursive: true, force: true }); });
  beforeEach(() => {
    n += 1;
    project = join(scratch, `project${n}`);
    home = join(scratch, `home${n}`);
    mkdirSync(project);
    mkdirSync(home);
    process.env.APERAS_CWD = project;
    process.env.HOME = home;
  });
  afterEach(() => { if (savedCwd === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = savedCwd; });

  /** Runs the install in `project` (`APERAS_CWD`; `HOME` the scratch home) and gives what it printed. */
  function install(...args: string[]): string {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
    try { runInstall(args); } finally { console.log = log; }
    return lines.join('\n');
  }
  const wrapper = (mode = 0o755): void => { writeFileSync(join(project, 'aperas'), '#!/bin/sh\nexec true\n'); chmodSync(join(project, 'aperas'), mode); };
  const packaged = (host: 'claude' | 'agents', name: string): string => readFileSync(join(resolveAgentsRoot(host), name), 'utf-8');
  const installed = (dir: string, name: string): string => readFileSync(join(dir, name), 'utf-8');
  const countOf = (text: string): number => text.split('\n').filter((l) => l === CALLER_LINE).length;

  test('the package ships the pair of each host, and the hosts differ in their frontmatter', () => {
    assert.deepEqual(AGENT_NAMES, ['aperas-coder.md', 'aperas-grapher.md']);
    assert.deepEqual([...AGENT_HOSTS], ['claude', 'agents']);
    for (const name of AGENT_NAMES) {
      assert.match(packaged('claude', name), /^---\nname: aperas-(coder|grapher)\n/);
      assert.match(packaged('agents', name), /\nsubagent: true\n/);
      assert.doesNotMatch(packaged('claude', name), /subagent: true/);
    }
  });

  for (const host of ['claude', 'agents'] as const) {
    test(`host ${host}: by default the skills and both definitions are installed into .${host}/, equal to the package's (no ./aperas, no added line)`, () => {
      const out = install('--host', host);
      for (const skill of SKILLS) assert.ok(existsSync(join(project, `.${host}`, 'skills', skill, 'SKILL.md')), skill);
      const dir = join(project, `.${host}`, 'agents');
      assert.deepEqual(readdirSync(dir).sort(), [...AGENT_NAMES]);
      for (const name of AGENT_NAMES) {
        assert.equal(installed(dir, name), packaged(host, name));
        assert.equal(countOf(installed(dir, name)), 0);
        assert.ok(out.includes(`Installed agent ${name} -> ${join(dir, name)}`), out);
      }
      assert.doesNotMatch(out, /\.\/aperas is executable/);
    });
  }

  test('the default host is claude', () => {
    install();
    assert.ok(existsSync(join(project, '.claude', 'agents', 'aperas-coder.md')));
    assert.equal(existsSync(join(project, '.agents')), false);
  });

  test('--no-agents installs the skills only, and says so', () => {
    for (const host of ['claude', 'agents']) {
      const out = install('--host', host, '--no-agents');
      assert.ok(existsSync(join(project, `.${host}`, 'skills', 'aperas', 'SKILL.md')));
      assert.equal(existsSync(join(project, `.${host}`, 'agents')), false);
      assert.match(out, /Agent definitions not installed \(--no-agents\)/);
    }
  });

  for (const host of ['codex', 'cursor', 'opencode']) {
    test(`host ${host}: the skills only, in the project and with --global, and the screen says only that no agent definitions are installed`, () => {
      wrapper();
      const out = install('--host', host);
      assert.ok(existsSync(join(project, `.${host}`, 'skills', 'aperas', 'SKILL.md')));
      assert.equal(existsSync(join(project, `.${host}`, 'agents')), false);
      assert.match(out, new RegExp(`No agent definitions are installed for \`${host}\`\\.`));
      assert.doesNotMatch(out, /because|no agent directory|dispatched|written for/, 'no reason is claimed');
      const globalOut = install('--host', host, '--global');
      assert.ok(existsSync(join(home, `.${host}`, 'skills', 'aperas', 'SKILL.md')));
      assert.equal(existsSync(join(home, `.${host}`, 'agents')), false);
      assert.match(globalOut, new RegExp(`No agent definitions are installed for \`${host}\`\\.`));
    });
  }

  test('--global installs into the home for claude: the skills and the definitions, with nothing in the project, and no added line even with an executable ./aperas here', () => {
    wrapper();
    const out = install('--host', 'claude', '--global');
    assert.deepEqual(readdirSync(project), ['aperas'], 'nothing is written in the project');
    assert.ok(existsSync(join(home, '.claude', 'skills', 'aperas-coder', 'SKILL.md')));
    for (const name of AGENT_NAMES) assert.equal(installed(join(home, '.claude', 'agents'), name), packaged('claude', name));
    assert.doesNotMatch(out, /No agent definitions are installed/);
  });

  test('--global for agents (Antigravity) installs the skills and no definitions: the home-level directory is not verified, and the screen says only that none are installed', () => {
    wrapper();
    const out = install('--host', 'agents', '--global');
    assert.deepEqual(readdirSync(project), ['aperas'], 'nothing is written in the project');
    assert.ok(existsSync(join(home, '.agents', 'skills', 'aperas-coder', 'SKILL.md')));
    assert.equal(existsSync(join(home, '.agents', 'agents')), false);
    assert.match(out, /No agent definitions are installed for `agents` with `--global`\./);
    assert.doesNotMatch(out, /because|no agent directory|dispatched|written for/, 'no reason is claimed');
    assert.deepEqual(readdirSync(home).sort(), ['.agents'], 'nothing else is written in the home');
  });

  test('agents in the project still gets the definitions, with --global the only case without them', () => {
    wrapper();
    const out = install('--host', 'agents');
    for (const name of AGENT_NAMES) assert.ok(existsSync(join(project, '.agents', 'agents', name)));
    assert.doesNotMatch(out, /No agent definitions are installed/);
  });

  test('without --force an existing skill and an existing definition are skipped, the screen says so, and nothing is changed; --force overwrites both', () => {
    install();
    const agent = join(project, '.claude', 'agents', 'aperas-coder.md');
    const skill = join(project, '.claude', 'skills', 'aperas-coder', 'SKILL.md');
    writeFileSync(agent, 'changed agent');
    writeFileSync(skill, 'changed skill');
    const again = install();
    assert.equal(readFileSync(agent, 'utf-8'), 'changed agent');
    assert.equal(readFileSync(skill, 'utf-8'), 'changed skill');
    assert.match(again, /Skipped agent aperas-coder\.md: .* already exists — pass --force to overwrite it\./);
    assert.match(again, /Skipped agent aperas-grapher\.md: /);
    assert.match(again, /Skipped aperas-coder: .* already exists — pass --force/);
    assert.doesNotMatch(again, /Installed/);
    const forced = install('--force');
    assert.equal(readFileSync(agent, 'utf-8'), packaged('claude', 'aperas-coder.md'));
    assert.notEqual(readFileSync(skill, 'utf-8'), 'changed skill');
    assert.match(forced, /Installed agent aperas-coder\.md/);
    assert.doesNotMatch(forced, /Skipped/);
  });

  test('a skill that is missing is installed beside the skipped ones, and a missing definition beside a skipped one', () => {
    install();
    rmSync(join(project, '.claude', 'skills', 'kg-doc-ingest'), { recursive: true });
    rmSync(join(project, '.claude', 'agents', 'aperas-grapher.md'));
    const out = install();
    assert.ok(existsSync(join(project, '.claude', 'skills', 'kg-doc-ingest', 'SKILL.md')));
    assert.match(out, /Installed kg-doc-ingest/);
    assert.match(out, /Installed agent aperas-grapher\.md/);
    assert.match(out, /Skipped agent aperas-coder\.md/);
  });

  test('an executable ./aperas adds one line right after the frontmatter, and the screen says so; the installed copy and the package are otherwise equal', () => {
    wrapper();
    const out = install();
    assert.match(out, /\.\/aperas is executable here: each installed definition carries the line "Run the Aperas CLI as \.\/aperas from the project root, never as the bare aperas\."/);
    for (const host of ['claude', 'agents'] as const) {
      if (host === 'agents') install('--host', 'agents');
      for (const name of AGENT_NAMES) {
        const text = installed(join(project, `.${host}`, 'agents'), name);
        const original = packaged(host, name);
        assert.equal(countOf(text), 1);
        const lines = text.split('\n');
        const at = lines.indexOf(CALLER_LINE);
        assert.equal(lines[at - 1], '---', 'right after the closing line of the frontmatter');
        assert.equal(lines[at + 1], '', 'the blank line of the package follows');
        assert.equal([...lines.slice(0, at), ...lines.slice(at + 1)].join('\n'), original, 'the package, plus that one line');
      }
    }
  });

  test('a second install does not double the line: not without --force (skipped), not with --force (regenerated from the package)', () => {
    wrapper();
    install();
    install();
    install('--force');
    install('--force');
    for (const name of AGENT_NAMES) assert.equal(countOf(installed(join(project, '.claude', 'agents'), name)), 1);
  });

  test('--force regenerates the definition: without the ./aperas it had when installed, the line is gone', () => {
    wrapper();
    install();
    rmSync(join(project, 'aperas'));
    install('--force');
    for (const name of AGENT_NAMES) assert.equal(installed(join(project, '.claude', 'agents'), name), packaged('claude', name));
  });

  test('without ./aperas, or with one that is not executable, or a directory of that name, there is no added line', () => {
    install();
    for (const name of AGENT_NAMES) assert.equal(countOf(installed(join(project, '.claude', 'agents'), name)), 0);
    wrapper(0o644);
    install('--force');
    for (const name of AGENT_NAMES) assert.equal(countOf(installed(join(project, '.claude', 'agents'), name)), 0, 'not executable');
    rmSync(join(project, 'aperas'));
    mkdirSync(join(project, 'aperas'));
    chmodSync(join(project, 'aperas'), 0o755);
    install('--force');
    for (const name of AGENT_NAMES) assert.equal(countOf(installed(join(project, '.claude', 'agents'), name)), 0, 'a directory');
  });

  test('the project is the directory of the nearest config found from the caller\'s directory; with no config, the caller\'s directory itself', () => {
    const config = (dir: string): void => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'aperas.config.json'), JSON.stringify({ projectId: 'install.test' })); };
    // run from a subdirectory of a project: the install lands in the project root, and the root's ./aperas is the one looked for
    config(project);
    wrapper();
    const sub = join(project, 'a', 'b');
    mkdirSync(sub, { recursive: true });
    process.env.APERAS_CWD = sub;
    const out = install();
    assert.equal(out.split('\n')[0], `[aperas skill] Installing into ${project}, the project root: ${join(project, 'aperas.config.json')}`, 'the first line says where the install is made and which config decided it, from a subdirectory too');
    assert.ok(existsSync(join(project, '.claude', 'skills', 'aperas', 'SKILL.md')), 'the skills are in the project root');
    assert.equal(existsSync(join(sub, '.claude')), false, 'and not in the subdirectory');
    assert.equal(countOf(installed(join(project, '.claude', 'agents'), 'aperas-coder.md')), 1, 'the wrapper of the root adds its line');
    assert.match(out, /\.\/aperas is executable here/);
    // the nearest config wins: a nested project is its own root
    const nested = join(project, 'nested');
    config(nested);
    const deeper = join(nested, 'x');
    mkdirSync(deeper);
    process.env.APERAS_CWD = deeper;
    assert.equal(install('--host', 'agents').split('\n')[0], `[aperas skill] Installing into ${nested}, the project root: ${join(nested, 'aperas.config.json')}`, 'the nearest config is the one named');
    assert.ok(existsSync(join(nested, '.agents', 'skills', 'aperas', 'SKILL.md')));
    assert.equal(existsSync(join(project, '.agents')), false);
    assert.equal(countOf(installed(join(nested, '.agents', 'agents'), 'aperas-coder.md')), 0, 'the nested project has no ./aperas, whatever the parent has');
    // no config above the caller's directory: that directory is the project
    const bare = join(scratch, `bare${n}`);
    mkdirSync(join(bare, 'sub'), { recursive: true });
    process.env.APERAS_CWD = join(bare, 'sub');
    assert.equal(install().split('\n')[0], `[aperas skill] Installing into ${join(bare, 'sub')}, the caller's directory: no aperas.config.json found from ${join(bare, 'sub')}`);
    assert.ok(existsSync(join(bare, 'sub', '.claude', 'skills', 'aperas', 'SKILL.md')), 'the install is in the caller\'s directory');
    assert.equal(existsSync(join(bare, '.claude')), false);
    // --global is the home, whatever the project
    process.env.APERAS_CWD = sub;
    assert.equal(install('--global').split('\n')[0], `[aperas skill] Installing into ${home}, the home directory (--global; no aperas.config.json is looked for)`, 'the home directory, found by no config');
    assert.ok(existsSync(join(home, '.claude', 'skills', 'aperas', 'SKILL.md')));
  });

  test('withCallerLine puts the line after the frontmatter, before a body that has none, and leaves a text that has the line as it is', () => {
    const text = '---\nname: x\n---\n\nBody\n';
    assert.equal(withCallerLine(text), `---\nname: x\n---\n${CALLER_LINE}\n\nBody\n`);
    assert.equal(withCallerLine(withCallerLine(text)), withCallerLine(text));
    assert.equal(withCallerLine('Body\n'), `${CALLER_LINE}\n\nBody\n`);
  });

  test('the CLI itself: aperas skill install writes the pair, and --help names --no-agents', () => {
    wrapper();
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
    delete env.NODE_TEST_CONTEXT;
    const run = (args: string[]) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'skill', ...args], { encoding: 'utf8', env, cwd: project, timeout: 60_000, killSignal: 'SIGKILL' });
    const r = run(['install', '--host', 'agents']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^\[aperas skill\] Installing into .*, the caller's directory: no aperas\.config\.json found from /, 'the first line names where it installs');
    assert.match(r.stdout, /Installed agent aperas-grapher\.md -> .*\.agents\/agents\/aperas-grapher\.md/);
    assert.equal(countOf(installed(join(project, '.agents', 'agents'), 'aperas-grapher.md')), 1);
    const h = run(['install', '--help']);
    assert.match(h.stdout, /--no-agents/);
  });

  test('kgSkill and buildPlan name the same hosts and files', async () => {
    const plan = (await import(pathToFileURL(join(CLI_DIR, 'buildPlan.mjs')).href)) as { AGENT_NAMES: string[]; AGENT_HOSTS: string[] };
    assert.deepEqual(plan.AGENT_NAMES, AGENT_NAMES);
    assert.deepEqual(plan.AGENT_HOSTS, [...AGENT_HOSTS]);
  });
});
