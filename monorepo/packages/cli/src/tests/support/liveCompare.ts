// The harness of the tests that run the client and the Node CLI live on one state of a scratch service (`compare/*.test.ts`).
//
// A write cannot be run twice, so each case is run on a state that is put back between the two runs: the service is flushed and the directories of its graphs are copied (the snapshot); the case's set-up writes run (by Node); the snapshot is taken again (`case`);
// the state is put back from it (so that both runs start from a store that has just read the same files, and what the service says at a reload, the standing link warning, is the same for both); the Node verb runs in this process (`runVerb`, ended as the dispatcher ends it);
// the state is put back again; then the client binary runs the same call on the same state. Standard output, standard error and the exit status must be equal. After the case, whether it passed or an assertion failed, the first snapshot (`base`) is put back, so every case starts from the corpus and none depends on another.
// A scratch service only: the writes go to a copy of the corpus in a scratch directory, never to the real service.
import assert from 'node:assert/strict';
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runVerb } from './runVerb.ts';

/** The directories of the graphs of a scratch project that a service writes: the content mirror, the threads graph and the views graph. */
export const GRAPH_DIRS = ['Apeiron', '.threads', '.views'];

const CLIENT_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'client');
const APERAS_TS = join(import.meta.dirname, '..', '..', 'aperas.ts');
/** The release build of the client, the binary `aperas`. */
export const CLIENT_BINARY = join(CLIENT_DIR, 'target', 'release', 'aperas');

interface Cargo { hasCargo(): boolean; cargoEnv(): NodeJS.ProcessEnv }
/** Whether this machine can build the client, and the environment to build it in. */
export async function cargoTools(): Promise<Cargo> {
  return (await import(pathToFileURL(join(CLIENT_DIR, 'scripts', 'cargo.mjs')).href)) as Cargo;
}
/** Builds the client in release mode (a no-op when it is up to date); throws with the output when the build fails. */
export async function buildClientBinary(): Promise<void> {
  const { cargoEnv } = await cargoTools();
  const built = spawnSync('node', [join(CLIENT_DIR, 'scripts', 'cargo.mjs'), 'build', '--release'], { encoding: 'utf8', env: cargoEnv(), timeout: 300_000 });
  assert.equal(built.status, 0, built.stdout + built.stderr);
}

/** The client as installed: a copy of the binary named `aperas` with an `aperas.js` beside it that runs the source of the Node CLI (the client reads the facts of its handshake from that bundle, and runs it for the verbs that need Node). Remove `dir` when done. */
export function installClient(): { dir: string; binary: string } {
  const dir = mkdtempSync(join(tmpdir(), 'aperas-compare-bin-'));
  mkdirSync(dir, { recursive: true });
  const binary = join(dir, 'aperas');
  copyFileSync(CLIENT_BINARY, binary);
  chmodSync(binary, 0o755);
  writeFileSync(join(dir, 'aperas.js'), `const { spawnSync } = require('node:child_process');\nconst r = spawnSync(process.execPath, ['--import', ${JSON.stringify(import.meta.resolve('tsx'))}, ${JSON.stringify(APERAS_TS)}, ...process.argv.slice(2)], { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n`);
  return { dir, binary };
}

export interface Ran { stdout: string; stderr: string; status: number }

const ID_TEXT = /\b[A-Za-z]+(?:Node|Prop):[0-9A-Z]{8,}\b/g;

/** Every id that the files under `dir` hold. */
function idsUnder(dir: string, found = new Set<string>()): Set<string> {
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, name.name);
    if (name.isDirectory()) idsUnder(full, found);
    else for (const m of readFileSync(full, 'utf8').matchAll(ID_TEXT)) found.add(m[0]);
  }
  return found;
}

/** `ran` with the ids that are not in `known` replaced by `<new id n>`, the numbers running over `runs` in order: what each run printed, and then what each probe printed. The id of a node is also written without its kind (`tree` shows the id of a paragraph as its title), and that form of a new id is replaced by the same number. */
function maskNewIds(known: Set<string>, runs: Ran[]): Ran[] {
  const numbered = new Map<string, number>();
  for (const r of runs) {
    for (const text of [r.stdout, r.stderr]) {
      for (const m of text.matchAll(ID_TEXT)) if (!known.has(m[0]) && !numbered.has(m[0])) numbered.set(m[0], numbered.size + 1);
    }
  }
  const bare = new Map([...numbered].map(([id, n]) => [id.slice(id.lastIndexOf(':') + 1), n]));
  const mask = (text: string): string => text
    .replace(ID_TEXT, (id) => (known.has(id) ? id : `<new id ${numbered.get(id)}>`))
    .replace(/\b[0-9A-Z]{8,}\b/g, (word) => (bare.has(word) ? `<new id ${bare.get(word)}>` : word));
  return runs.map((r) => ({ stdout: mask(r.stdout), stderr: mask(r.stderr), status: r.status }));
}

/** Runs the built binary with standard input as given (a file with nothing in it when there is none). The input is a file and not a pipe, so a call that ends on its usage without reading it cannot fail the write with EPIPE; the child never shares the parent's standard input. */
export function runClientBinary(binary: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; stdin?: string }): Ran {
  const inFile = join(tmpdir(), `aperas-client-stdin-${process.pid}`);
  writeFileSync(inFile, options.stdin ?? '');
  const fd = openSync(inFile, 'r');
  let r;
  try {
    r = spawnSync(binary, args, { cwd: options.cwd, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], env: { ...process.env, APERAS_CWD: options.cwd, ...options.env }, timeout: 20_000 });
  } finally {
    closeSync(fd);
    rmSync(inFile, { force: true });
  }
  assert.equal(r.error, undefined, String(r.error));
  return { stdout: r.stdout, stderr: r.stderr, status: r.status ?? -1 };
}

export interface LiveCase {
  /** Text for standard input; `$name` in it is filled in. */
  stdin?: string;
  /** Set-up writes, run by Node and left in the state. */
  prep?: () => Promise<void>;
  mustSucceed?: boolean;
  mustRefuse?: boolean;
  stdoutHas?: RegExp;
  stderrHas?: RegExp;
  stderrLacks?: RegExp;
  stdoutLacks?: RegExp;
  /** The case makes nodes (a file `track` has not seen), and an id is made from the clock, so the two runs make different ones: an id that the state before the call did not hold is replaced, in what each run printed and in the probes, by `<new id n>` (n: its place among the new ids in the order they appear), so the runs are equal when they made the same nodes in the same places. */
  newIds?: boolean;
  /** The call is an accepted difference: instead of equal output, each CLI says what `accepted` gives (a pair of the table `ACCEPTED` of `compare/accepted.test.ts`, each with its reason). */
  accepted?: Accepted;
  /** Read-only calls that the Node CLI runs on the state after each run, whose outputs must be equal too: what the graph says after the call (`track --reverse`, `show`). */
  probes?: [verb: string, args: string[]][];
}

/** What one CLI says in an accepted difference: the exit status and, for each stream, the exact text or a pattern. A stream left out is not looked at. */
export interface Says { status?: number; stdout?: string | RegExp; stderr?: string | RegExp }

/** An accepted difference: a call whose output the Node CLI and the client do not make equal, with what each one says and the reason the difference is accepted (the client's own sentence, or a value read the way Rust reads it). The files the call leaves and what the graph says after it must still be equal. */
export interface Accepted { node: Says; client: Says; reason: string; /** The difference reaches the graph or the files (the call reads its arguments differently), so what they say afterwards is not compared. */ stateDiffers?: boolean }

export interface LiveConfig {
  /** The root of the scratch project the service runs on (read when used, since the project is made in a `before`). */
  root: () => string;
  /** The client as installed (`installClient`), read when used. */
  binary: () => string;
  /** What a test replaces in what a call printed: the scratch directory, times, ids. */
  normal: (text: string) => string;
  /** What a test replaces in an argument and in standard input: `$name` of the corpus. */
  fill: (text: string) => string;
  /** Called with what Node printed, so that a case can read the ids an insert made. */
  remember?: (stdout: string) => void;
  /** The directories of the scratch project, relative to its root, that a snapshot holds and puts back (default `GRAPH_DIRS`): a test whose verbs write files names the folders of the files too. */
  dirs?: string[];
  /** What the project's files are after a run (the paths, modes and bytes of its tree), compared between the two runs: the files a verb leaves are as much its output as what it prints. */
  tree?: () => unknown;
}

export interface LiveHarness {
  /** The two snapshots of a run: the corpus as it was before the case and the state the case's set-up left. Made by `open`, removed by `close`. */
  snapshots: { base: string; case: string };
  open(): void;
  close(): void;
  runNode(verb: string, args: string[], stdin?: string): Promise<Ran>;
  runBinary(verb: string, args: string[], stdin?: string): Ran;
  copyGraphsTo(into: string): void;
  takeSnapshot(into: string): Promise<void>;
  restoreSnapshot(from: string): Promise<void>;
  /** A write that sets a case up, run by Node and left in the state. */
  setup(verb: string, args: string[], stdin?: string): Promise<void>;
  /** The case itself: runs both and compares. */
  compare(name: string, verb: string, args: string[], options?: LiveCase): Promise<void>;
}

export function liveHarness(config: LiveConfig): LiveHarness {
  const harness: LiveHarness = {
    snapshots: { base: '', case: '' },
    open() {
      const dir = mkdtempSync(join(tmpdir(), 'aperas-live-snapshot-'));
      harness.snapshots = { base: join(dir, 'base'), case: join(dir, 'case') };
    },
    close() {
      if (harness.snapshots.base) rmSync(join(harness.snapshots.base, '..'), { recursive: true, force: true });
    },
    async runNode(verb, args, stdin) {
      const r = await runVerb(verb, args.map(config.fill), stdin === undefined ? undefined : config.fill(stdin));
      config.remember?.(r.stdout);
      return { stdout: config.normal(r.stdout), stderr: config.normal(r.stderr), status: r.status };
    },
    runBinary(verb, args, stdin) {
      const r = runClientBinary(config.binary(), [verb, ...args.map(config.fill)], { cwd: config.root(), stdin: stdin === undefined ? undefined : config.fill(stdin) });
      config.remember?.(r.stdout);
      return { stdout: config.normal(r.stdout), stderr: config.normal(r.stderr), status: r.status };
    },
    copyGraphsTo(into) {
      rmSync(into, { recursive: true, force: true });
      for (const dir of config.dirs ?? GRAPH_DIRS) if (existsSync(join(config.root(), dir))) cpSync(join(config.root(), dir), join(into, dir), { recursive: true });
    },
    async takeSnapshot(into) {
      const flushed = await harness.runNode('flush', []);
      assert.equal(flushed.status, 0, flushed.stderr);
      harness.copyGraphsTo(into);
    },
    async restoreSnapshot(from) {
      // The service flushes a graph that has unwritten changes on a timer of its own (10 s). A flush that falls between the removal of a mirror and the reload would write the state the run before left over the snapshot being put back, and the reload would then read that. So whatever the run left is written first, and the timer finds nothing to write while the directories are replaced.
      const flushed = await harness.runNode('flush', []);
      assert.equal(flushed.status, 0, flushed.stderr);
      for (const dir of config.dirs ?? GRAPH_DIRS) {
        rmSync(join(config.root(), dir), { recursive: true, force: true });
        if (existsSync(join(from, dir))) cpSync(join(from, dir), join(config.root(), dir), { recursive: true });
      }
      const reloaded = await harness.runNode('reload', ['--discard']);
      assert.equal(reloaded.status, 0, `the state was not put back: ${reloaded.stdout}${reloaded.stderr}`);
    },
    async setup(verb, args, stdin) {
      const r = await harness.runNode(verb, args, stdin);
      assert.equal(r.status, 0, `setup ${verb} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    },
    async compare(name, verb, args, options = {}) {
      await harness.takeSnapshot(harness.snapshots.base);
      // A failed assertion puts the base snapshot back as well, so that the case that failed leaves nothing for the next one (a file left read-only, a node it wrote).
      try {
        await options.prep?.();
        await harness.takeSnapshot(harness.snapshots.case);
        const known = options.newIds ? idsUnder(harness.snapshots.case) : undefined;
        await harness.restoreSnapshot(harness.snapshots.case);
        const observe = async (): Promise<{ tree: unknown; probes: Ran[] }> => {
          const probes: Ran[] = [];
          for (const [probeVerb, probeArgs] of options.probes ?? []) probes.push(await harness.runNode(probeVerb, probeArgs));
          return { tree: config.tree?.(), probes };
        };
        const node = await harness.runNode(verb, args, options.stdin);
        const nodeAfter = await observe();
        if (options.mustSucceed) assert.equal(node.status, 0, `the Node CLI refused: ${node.stdout}${node.stderr}`);
        if (options.mustRefuse) assert.notEqual(node.status, 0, `the Node CLI did not refuse: ${node.stdout}${node.stderr}`);
        if (options.stdoutHas) assert.match(node.stdout, options.stdoutHas, `the Node CLI does not print what the case is about: ${node.stdout}${node.stderr}`);
        if (options.stderrHas) assert.match(node.stderr, options.stderrHas, `the Node CLI does not print what the case is about: ${node.stdout}${node.stderr}`);
        if (options.stderrLacks) assert.doesNotMatch(node.stderr, options.stderrLacks, 'the Node CLI prints what the case is not about');
        if (options.stdoutLacks) assert.doesNotMatch(node.stdout, options.stdoutLacks, 'the Node CLI prints what the case is not about');
        await harness.restoreSnapshot(harness.snapshots.case);
        const client = harness.runBinary(verb, args, options.stdin);
        const clientAfter = await observe();
        if (known !== undefined) {
          // the new ids of each run are numbered over what that run printed and then what its probes printed
          const [n, ...nProbes] = maskNewIds(known, [node, ...nodeAfter.probes]);
          const [c, ...cProbes] = maskNewIds(known, [client, ...clientAfter.probes]);
          Object.assign(node, n);
          Object.assign(client, c);
          nodeAfter.probes.splice(0, nodeAfter.probes.length, ...nProbes);
          clientAfter.probes.splice(0, clientAfter.probes.length, ...cProbes);
        }
        if (options.accepted) {
          const say = (who: string, ran: Ran, says: Says): void => {
            if (says.status !== undefined) assert.equal(ran.status, says.status, `${who} status for '${name}': ${ran.stdout}${ran.stderr}`);
            for (const stream of ['stdout', 'stderr'] as const) {
              const want = says[stream];
              if (want === undefined) continue;
              if (typeof want === 'string') assert.equal(ran[stream], want, `${who} ${stream} for '${name}'`);
              else assert.match(ran[stream], want, `${who} ${stream} for '${name}'`);
            }
          };
          say('the Node CLI', node, options.accepted.node);
          say('the client', client, options.accepted.client);
        } else assert.deepEqual(client, node, `what the client prints for '${name}' differs from what the Node CLI prints`);
        if (options.accepted?.stateDiffers) return;
        assert.deepEqual(clientAfter.tree, nodeAfter.tree, `the files the client leaves for '${name}' differ from the ones the Node CLI leaves`);
        assert.deepEqual(clientAfter.probes, nodeAfter.probes, `what the graph says after '${name}' differs between the client and the Node CLI`);
      } finally {
        await harness.restoreSnapshot(harness.snapshots.base);
      }
    },
  };
  return harness;
}
