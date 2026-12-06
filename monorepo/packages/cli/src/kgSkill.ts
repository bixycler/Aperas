/**
 * `aperas skill` — installs the end-user-facing skills bundled with this package (`aperas` and its
 * three role skills, `kg-doc-ingest`) into an agent's skill directory. Without this, an agent
 * working against an installed `aperas` binary has the CLI but none of the graph-first discipline
 * the skill encodes (dense linking, deep read/write, the update/insert edge cases) — found live
 * installing `aperas` into a fresh project with no equivalent of this repo's own
 * `.claude/skills/aperas`.
 *
 * `build.mjs` copies each of `BUNDLED_SKILLS` (this repo's own skill sources — not its other,
 * dev-only skills) to `dist/skills/`, sibling to the bundle; `resolveSkillsRoot` below finds that
 * in a built/packaged install, falling back to the source location for dev (`tsx`) runs, the same
 * built-vs-source shape as `service.ts#resolveWebRoot`.
 *
 * It also installs the two role agents' definitions (`aperas-coder.md`, `aperas-grapher.md`) for the
 * hosts that read an agent directory — `claude` (`.claude/agents/`) and `agents` (Antigravity,
 * `.agents/agents/`) — by default; `--no-agents` skips them. The definitions differ by host (their
 * frontmatter), so the package ships each host's pair: `build.mjs` copies this repo's own
 * `.claude/agents/` and `.agents/agents/` to `dist/agents/<host>/`, `resolveAgentsRoot` finds them
 * there and falls back to the source directories. `codex`, `cursor` and `opencode` get the skills
 * only, and the screen says only that no agent definitions are installed for the host (no reason is
 * claimed: the conventions of those hosts are not verified here). With `--global` the definitions go
 * to `~/.claude/agents/` only: the home-level directory of Antigravity is not verified, so for
 * `agents` the screen says that none are installed with `--global`. A project-level install into a directory with an executable
 * `./aperas` adds one line, `CALLER_LINE`, right after the frontmatter of each installed definition
 * (the installed copy and the package differ in nothing else), so that a dispatched agent calls the
 * project's own wrapper and not a bare `aperas` of another install.
 *
 * The project is the directory that holds the config the walk-up finds from the caller's directory (`APERAS_CWD`, else the working directory), so an install run from a subdirectory of a
 * project, or through its wrapper (which hands the subdirectory on), lands in the project root; with no config above the caller's directory, the caller's directory is the project.
 */

import { accessSync, constants, existsSync, mkdirSync, cpSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { callerDirectory, findConfigFile } from '@aperas/core/graphConfig';
import { wantsHelp, printHelp } from './kgHelp';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILLS = ['aperas', 'aperas-orchestrator', 'aperas-grapher', 'aperas-coder', 'kg-doc-ingest'];
// Every host below expects the same `<dot-dir>/skills/<name>/SKILL.md` layout Claude Code does —
// confirmed for `.claude`/`.agents` (this repo's own `.agents/skills/` mirrors `.claude/skills/`
// verbatim, one already proven to work for Antigravity), assumed but unverified for the rest.
const HOSTS = ['claude', 'agents', 'codex', 'cursor', 'opencode'] as const;
type Host = (typeof HOSTS)[number];

function resolveSkillsRoot(): string {
  const builtPath = resolve(__dirname, 'skills');
  if (existsSync(builtPath)) return builtPath;
  return resolve(__dirname, '..', '..', '..', '..', 'skills'); // src -> cli -> packages -> monorepo -> repo root
}

/** The agent definitions the package ships, by file name; the same list as `buildPlan.mjs`'s `AGENT_NAMES` (a test holds the two together). */
export const AGENT_NAMES = ['aperas-coder.md', 'aperas-grapher.md'];
/** The hosts that read an agent directory (`<dot-dir>/agents/`), for which the definitions are installed. */
export const AGENT_HOSTS: readonly Host[] = ['claude', 'agents'];
/** The hosts whose home-level agent directory (`~/.<host>/agents/`) is known: only `claude`'s. Nothing in this repository or in a project that uses it shows where Antigravity (`agents`) reads agent definitions from at the home level, so `--global` installs none for it. */
export const GLOBAL_AGENT_HOSTS: readonly Host[] = ['claude'];

/** The one line an installed agent definition has more than the package's, right after its frontmatter, when the project has an executable `./aperas`. */
export const CALLER_LINE = 'Run the Aperas CLI as ./aperas from the project root, never as the bare aperas.';

/** Where the package's definitions for `host` are: `dist/agents/<host>/` in a build, else this repository's own `.<host>/agents/`. */
export function resolveAgentsRoot(host: Host): string {
  const builtPath = resolve(__dirname, 'agents', host);
  if (existsSync(builtPath)) return builtPath;
  return resolve(__dirname, '..', '..', '..', '..', `.${host}`, 'agents');
}

/** `text` (an agent definition) with `CALLER_LINE` right after its frontmatter; unchanged when it already has the line. */
export function withCallerLine(text: string): string {
  if (text.split('\n').includes(CALLER_LINE)) return text;
  const close = text.startsWith('---\n') ? text.indexOf('\n---\n', 3) : -1;
  if (close < 0) return `${CALLER_LINE}\n\n${text}`;
  const end = close + '\n---\n'.length;
  return `${text.slice(0, end)}${CALLER_LINE}\n${text.slice(end)}`;
}

/** The project root an install is made in: the directory that holds the nearest `aperas.config.json` at or above the caller's directory, else the caller's directory itself (a project that has no config yet). */
export function installRoot(): string {
  const config = findConfigFile(callerDirectory());
  return config === null ? callerDirectory() : dirname(config);
}

/** The line `aperas skill install` prints before it installs anything: the directory it installs into and how that directory was found. `--global` is the home directory, found by no config; otherwise it is the
 *  project root (`installRoot`), named with the config that decided it, or the caller's directory when no config is found above it. */
export function installTargetLine(global: boolean): string {
  if (global) return `[aperas skill] Installing into ${homedir()}, the home directory (--global; no aperas.config.json is looked for)`;
  const caller = callerDirectory();
  const config = findConfigFile(caller);
  return config === null
    ? `[aperas skill] Installing into ${caller}, the caller's directory: no aperas.config.json found from ${caller}`
    : `[aperas skill] Installing into ${dirname(config)}, the project root: ${config}`;
}

/** Whether `dir` holds an executable `./aperas` (the project's wrapper, which `aperas init` writes). */
function hasLocalWrapper(dir: string): boolean {
  const wrapper = join(dir, 'aperas');
  try {
    if (!statSync(wrapper).isFile()) return false;
    accessSync(wrapper, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function installSkills(targetDir: string, force: boolean): void {
  const skillsRoot = resolveSkillsRoot();
  mkdirSync(targetDir, { recursive: true });
  for (const skill of SKILLS) {
    const src = join(skillsRoot, skill);
    const dest = join(targetDir, skill);
    if (existsSync(dest)) {
      if (!force) {
        console.log(`[aperas skill] Skipped ${skill}: ${dest} already exists — pass --force to overwrite it.`);
        continue;
      }
      rmSync(dest, { recursive: true, force: true });
    }
    cpSync(src, dest, { recursive: true });
    console.log(`[aperas skill] Installed ${skill} -> ${dest}`);
  }
}

function installAgents(host: Host, targetDir: string, force: boolean, callerLine: boolean): void {
  const agentsRoot = resolveAgentsRoot(host);
  const sources = AGENT_NAMES.map((name) => {
    const src = join(agentsRoot, name);
    if (!existsSync(src)) throw new Error(`the agent definition ${src} is missing from the package.`);
    return { name, src };
  });
  mkdirSync(targetDir, { recursive: true });
  for (const { name, src } of sources) {
    const dest = join(targetDir, name);
    if (existsSync(dest) && !force) {
      console.log(`[aperas skill] Skipped agent ${name}: ${dest} already exists — pass --force to overwrite it.`);
      continue;
    }
    const text = readFileSync(src, 'utf-8');
    writeFileSync(dest, callerLine ? withCallerLine(text) : text);
    console.log(`[aperas skill] Installed agent ${name} -> ${dest}${callerLine ? ' (with the line that names ./aperas as the caller)' : ''}`);
  }
}

/** `aperas skill install`'s work, on the arguments after `install`; the project root (`installRoot`) is the project and `HOME` the home of `--global`. */
export function runInstall(rawArgs: string[]): void {
  const global = rawArgs.includes('--global');
  const force = rawArgs.includes('--force');
  const noAgents = rawArgs.includes('--no-agents');
  const hostFlagIdx = rawArgs.indexOf('--host');
  const hostArg = hostFlagIdx >= 0 ? rawArgs[hostFlagIdx + 1] : 'claude';
  if (!(HOSTS as readonly string[]).includes(hostArg)) {
    throw new Error(`--host must be one of: ${HOSTS.join(', ')} (got '${hostArg}').`);
  }
  const host = hostArg as Host;
  const dotDir = `.${host}`;
  const base = global ? join(homedir(), dotDir) : join(installRoot(), dotDir);

  console.log(installTargetLine(global));
  installSkills(join(base, 'skills'), force);

  if (noAgents) {
    console.log('[aperas skill] Agent definitions not installed (--no-agents).');
  } else if (!AGENT_HOSTS.includes(host)) {
    console.log(`[aperas skill] No agent definitions are installed for \`${host}\`.`);
  } else if (global && !GLOBAL_AGENT_HOSTS.includes(host)) {
    console.log(`[aperas skill] No agent definitions are installed for \`${host}\` with \`--global\`.`);
  } else {
    const callerLine = !global && hasLocalWrapper(installRoot());
    installAgents(host, join(base, 'agents'), force, callerLine);
    if (callerLine) console.log(`[aperas skill] ./aperas is executable here: each installed definition carries the line "${CALLER_LINE}" after its frontmatter.`);
  }
}

export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: "Install this package's bundled skills (aperas, aperas-orchestrator, aperas-grapher, aperas-coder, kg-doc-ingest) into an agent's skill directory, so it knows how to work the CLI's graph correctly, and the role agents' definitions (aperas-coder, aperas-grapher) for the hosts that read an agent directory (claude, agents).",
      usage: 'aperas skill install [--host claude|agents|codex|cursor|opencode] [--global] [--force] [--no-agents]',
      args: [
        { name: 'install', description: 'Copy the bundled skills into a <host>/skills/ directory and, for claude and agents (for agents not with --global), the agent definitions into <host>/agents/. The first line it prints names the directory it installs into and how it was found: the project root (the config), the caller\'s directory (no config), or the home directory (--global).' },
      ],
      flags: [
        { name: '--host <name>', description: 'Which agent host to install for — claude (default), agents (Antigravity), codex, cursor, or opencode. Selects the .<name>/ directory.' },
        { name: '--global', description: "Install to ~/.<host>/ instead of <project>/.<host>/ (the project's skills and agents). The project is the directory that holds the aperas.config.json found from the caller's directory, else the caller's directory." },
        { name: '--force', description: 'Overwrite an already-installed skill or agent definition of the same name (without it an existing one is skipped and the screen says so).' },
        { name: '--no-agents', description: 'Install the skills only, not the agent definitions. The agent definitions are not installed for codex, cursor and opencode, nor for agents with --global. With an executable ./aperas in the project root (not with --global) each installed agent definition carries one added line naming ./aperas as the caller.' },
      ],
    });
    return;
  }
  const [subcommand, ...rest] = rawArgs;
  if (subcommand === 'install') return runInstall(rest);
  console.error('Usage: aperas skill install [--host claude|agents|codex|cursor|opencode] [--global] [--force] [--no-agents]');
  process.exit(1);
}

if (process.argv[1]?.endsWith('kgSkill.ts')) {
  main().catch((err) => {
    console.error('[aperas skill] Failed:', err.message || err);
    process.exit(1);
  });
}
