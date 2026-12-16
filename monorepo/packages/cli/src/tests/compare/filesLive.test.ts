// The client's `project` and `track` (with and without `--reverse`) against the Node CLI, both run live on the same state of a scratch service, in the cases of Node's own tests (`commands/project.test.ts`, `commands/track.test.ts`, `mirror/severalMirrorsFiles.test.ts`): what each prints
// to standard output and standard error, the exit status, every file the call leaves (the tree of the scratch project, minus the mirrors the service flushes on its own timers and its run directory), and what the graph says afterwards (`track --reverse` and `show` run by Node on the state each run leaves).
//
// The project has three content mirrors, the default graph `tree` (the corpus of the commands tests, and a folder `proj_demo` with a README), `notes.kg` and `bare.kg` (which has no files folder), and the threads graph with a document `t.md`: so a path is sorted into each of them,
// `track --reverse` has several graphs to sweep and merge, and a graph with no files folder is refused. The prompt of `project` (a projection over a file that changed on disk) is answered through standard input, with the answers Node's readline takes and the ones it does not.
// How a case is run on one state, twice, is `support/liveCompare.ts`'s; here the snapshots hold the folders of the files too, and a case compares the files and the graph after the call as well as what it prints. A scratch service only: nothing here touches the real service.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { buildClientBinary, cargoTools, installClient, liveHarness, GRAPH_DIRS, type Accepted, type LiveCase } from '../support/liveCompare.ts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, writeArtifact, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, updateScratchConfig, type ServiceIsolation } from '../support/serviceHarness.ts';
import { runIngest } from '../../kgIngest';

const { hasCargo } = await cargoTools();
const IS_ROOT = process.getuid?.() === 0;
const NOTES = 'notes.kg';
const BARE = 'bare.kg';

/** What the call leaves in the project: every file and folder with its mode and bytes, except the mirrors (flushed on timers of the service), its run directory and the cache. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const skip = new Set(['Apeiron', '.views', 'run', 'cache', 'aperas.config.json']);
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (skip.has(name)) continue;
      const full = join(dir, name);
      const rel = full.slice(root.length);
      const st = lstatSync(full);
      if (st.isDirectory()) { out[rel] = `dir ${(st.mode & 0o777).toString(8)}`; walk(full); }
      else if (st.isSymbolicLink()) out[rel] = 'symlink';
      else if (name.startsWith('aperas.graph') || name.startsWith('aperas.catalog')) continue;
      else out[rel] = `file ${(st.mode & 0o777).toString(8)} ${readFileSync(full).toString('base64')}`;
    }
  };
  walk(root);
  return out;
}

describe('project and track: the client and the Node CLI, run live on one state', { skip: !hasCargo() && 'no cargo on this machine' }, () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let c: Corpus;
  let roots: string[] = [];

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
  const dirs = [...GRAPH_DIRS, 'artifacts', 'Notes', 'Bare'];
  let installed: { dir: string; binary: string };
  const live = liveHarness({ root: () => fx.root, binary: () => installed.binary, normal, fill, dirs, tree: () => tree(fx.root) });
  const { setup } = live;

  /** What the graph says after a call: the reverse report, and the stored hashes of the artifacts and the folder the cases write. */
  const PROBES: [string, string[]][] = [['track', ['--reverse']], ['show', ['proj_demo/a.md']], ['show', ['proj_demo']], ['show', ['aperas://notes.kg/design/x.md']], ['show', ['.threads/t.md']]];
  const file = (rel: string): string => join(fx.root, rel);
  const edit = (rel: string, text: string) => async (): Promise<void> => { writeFileSync(file(rel), text); };
  const A = 'proj_demo/a.md';
  const A_FILE = 'artifacts/proj_demo/a.md';

  /** Projects what `track --reverse` lists, with Node, until nothing is listed (the nodes that cannot be projected are left). */
  const projectAll = async (): Promise<void> => {
    for (let round = 0; round < 4; round++) {
      const listed = await live.runNode('track', ['--reverse']);
      const paths = [...listed.stdout.matchAll(/^ {2}\[(?:ArtifactNode|FolderNode)\] '([^']+)'$/gm)].map((m) => m[1]!).filter((p) => !p.includes('no derivable path'));
      if (paths.length === 0) return;
      for (const p of paths) await live.runNode('project', [p, '--force'], '');
    }
  };

  /** The accepted differences of this file: the error of a file write that `project` reports. The client says what Rust's `std::io::Error` says, with the path; Node says the code and the words of `errno`. The files left are still compared. */
  const denied = (path: string): Accepted => ({
    node: { status: 1, stderr: `[aperas] Failed: EACCES: permission denied, open '${path}'\n` },
    client: { status: 1, stderr: `[aperas] Failed: cannot write ${path}: Permission denied (os error 13)\n` },
    reason: "the error of the file system is the client's own sentence: Rust's message and the OS's wording, where Node gives the errno code and its words",
  });
  const exists = (path: string): Accepted => ({
    node: { status: 1, stderr: `[aperas] Failed: EEXIST: file already exists, mkdir '${path}'\n` },
    client: { status: 1, stderr: `[aperas] Failed: cannot make the directory ${path}: File exists (os error 17)\n` },
    reason: "the error of the file system is the client's own sentence: Rust's message and the OS's wording, where Node gives the errno code and its words",
  });

  const check = (name: string, verb: string, args: string[], options: LiveCase & { needsUser?: boolean } = {}): void => {
    const { needsUser, ...rest } = options;
    test(name, { skip: needsUser === true && IS_ROOT }, () => live.compare(name, verb, args, { probes: PROBES, stdin: '', ...rest }));
  };

  before(async () => {
    await buildClientBinary();
    installed = installClient();
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    writeArtifact(fx, 'proj_demo/README.md', '---\ndescription: A folder\n---\n\n# Proj demo\n\nFolder readme body.\n');
    writeArtifact(fx, 'proj_demo/a.md', '# A\n\nA text.\n\n## A Sec\n\nSec text.\n');
    writeArtifact(fx, 'proj_demo/b.md', '# B\n\nB text.\n');
    runIngest(fx.store, [], true, false);
    ingestThreadDocument(fx, 't.md', '# T\n\n- a\n- b\n- c\n');
    dumpMirror(fx);
    // Two more content mirrors, empty: `notes.kg` has a files folder, `bare.kg` has none (`"artifacts": ""`). What `notes.kg` holds is made by the Node CLI once the service runs.
    for (const [dir, graph] of [['Notes', NOTES], ['Bare', BARE]] as const) {
      mkdirSync(join(fx.root, dir, 'Apeiron'), { recursive: true });
      writeFileSync(join(fx.root, dir, 'Apeiron', 'aperas.graph.json'), JSON.stringify({ graphId: graph, storedShape: STORED_SHAPE }));
    }
    mkdirSync(join(fx.root, 'Notes', 'artifacts', 'design'), { recursive: true });
    writeFileSync(join(fx.root, 'Notes', 'artifacts', 'design', 'x.md'), '# Intro\n\nHello from notes.kg.\n');
    writeFileSync(join(fx.root, 'Notes', 'artifacts', 'design', 'only.md'), '# Only\n\nOnly in notes.kg.\n');
    const config = JSON.parse(readFileSync(fx.configPath, 'utf-8')) as { graphs: unknown[] };
    updateScratchConfig(fx, { graphs: [...config.graphs, { apeiron: 'Notes/Apeiron', artifacts: 'Notes/artifacts' }, { apeiron: 'Bare/Apeiron', artifacts: '' }], default: 'tree' });
    roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
    iso = await isolateService(fx);
    await startService(iso);
    live.open();
    await setup('ingest', ['--track', `aperas://${NOTES}/design/x.md`, `aperas://${NOTES}/design/only.md`]);
  });
  after(async () => {
    live.close();
    rmSync(installed.dir, { recursive: true, force: true });
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  // ---------------------------------------------------------------- project: an artifact (commands/project.test.ts)
  check('a dry run prints the markdown and writes nothing', 'project', [A, '--dry-run'], { mustSucceed: true, stdoutHas: /^# A <a name='id\// });
  check('a projection writes the file and says where', 'project', [A], { mustSucceed: true, stdoutHas: /^\[aperas project\] Projected 'proj_demo\/a\.md' to '<root>\/artifacts\/proj_demo\/a\.md'\.$/m });
  check('the flags before the path', 'project', ['--flush', '--reload', A], { mustSucceed: true });
  check('flush', 'project', [A, '--flush'], { mustSucceed: true });
  check('reload', 'project', [A, '--reload'], { mustSucceed: true });
  check('a dry run with flush and reload', 'project', [A, '--dry-run', '--flush', '--reload'], { mustSucceed: true });
  check('force with nothing to force', 'project', [A, '--force'], { mustSucceed: true });
  check('only the first path is read', 'project', [A, 'proj_demo/b.md'], { mustSucceed: true });
  check('a second projection over what the first wrote', 'project', [A], { prep: async () => { await setup('project', [A], ''); }, mustSucceed: true });
  check('a projection after an edit in the graph', 'project', [A], { prep: async () => { await setup('project', [A], ''); await setup('update', ['proj_demo/a.md/A'], 'A text, edited in the graph.\n'); }, mustSucceed: true });
  check('a second artifact', 'project', ['proj_demo/b.md'], { mustSucceed: true });
  check('an artifact of the corpus', 'project', ['cmd_demo/beta.md'], { mustSucceed: true });
  check('an artifact with links', 'project', ['cmd_demo/alpha.md'], { mustSucceed: true });

  // a file that changed on disk since the graph last knew it: the prompt, and the answers to it
  const edited = { prep: edit(A_FILE, '# A\n\nHand edited.\n') };
  check('a file edited on disk, input closed: no', 'project', [A], { ...edited, stdin: '', stdoutHas: /has changed on disk since this artifact\/folder's last known content[^\n]*\nOverwrite anyway\? \[yes\/NO\]: \[aperas project\] Skipped/ });
  check('a file edited on disk, yes', 'project', [A], { ...edited, stdin: 'yes\n', mustSucceed: true, stdoutHas: /Projected/ });
  check('a file edited on disk, y', 'project', [A], { ...edited, stdin: 'y\n', mustSucceed: true });
  check('a file edited on disk, YES in capitals', 'project', [A], { ...edited, stdin: 'YES\n', mustSucceed: true });
  check('a file edited on disk, an answer with spaces around it', 'project', [A], { ...edited, stdin: '  Yes \n', mustSucceed: true });
  check('a file edited on disk, yes with no newline', 'project', [A], { ...edited, stdin: 'yes', mustSucceed: true });
  check('a file edited on disk, yes and a carriage return and a line feed', 'project', [A], { ...edited, stdin: 'yes\r\n', mustSucceed: true });
  check('a file edited on disk, yes and a lone carriage return', 'project', [A], { ...edited, stdin: 'yes\rno\n', mustSucceed: true });
  check('a file edited on disk, more lines after the answer', 'project', [A], { ...edited, stdin: 'y\nignored\nlines\n', mustSucceed: true });
  check('a file edited on disk, no', 'project', [A], { ...edited, stdin: 'no\n', stdoutHas: /Skipped/ });
  check('a file edited on disk, n', 'project', [A], { ...edited, stdin: 'n\n' });
  check('a file edited on disk, an empty line', 'project', [A], { ...edited, stdin: '\n' });
  check('a file edited on disk, an empty line and then yes', 'project', [A], { ...edited, stdin: '\nyes\n' });
  check('a file edited on disk, something else', 'project', [A], { ...edited, stdin: 'maybe\n' });
  check('a file edited on disk, yes and more words', 'project', [A], { ...edited, stdin: 'yes please\n' });
  check('a file edited on disk, an answer that is not text', 'project', [A], { ...edited, stdin: 'ÿþ\n' });
  check('a file edited on disk, flush asked', 'project', [A, '--flush'], { ...edited, stdin: 'yes\n', mustSucceed: true });
  check('a file edited on disk, reload asked', 'project', [A, '--reload'], { ...edited, stdin: 'yes\n', mustSucceed: true });
  check('a file edited on disk, forced: no prompt', 'project', [A, '--force'], { ...edited, stdin: '', mustSucceed: true, stdoutHas: /^\[aperas project\] Projected/ });
  check('a file edited on disk, a dry run is not held back', 'project', [A, '--dry-run'], { ...edited, mustSucceed: true });
  check('a file edited on disk and then the graph edited', 'project', [A], { prep: async () => { await edit(A_FILE, 'x\n')(); await setup('update', ['proj_demo/a.md/A'], 'Edited.\n'); }, stdin: 'y\n', mustSucceed: true });
  check('a file deleted on disk is no conflict', 'project', [A], { prep: async () => { rmSync(file(A_FILE)); }, mustSucceed: true });
  check('the folder of the file deleted on disk is made again', 'project', [A], { prep: async () => { rmSync(file('artifacts/proj_demo'), { recursive: true }); }, mustSucceed: true });
  check('a file the graph never read, over a file that is there (a placeholder made real)', 'project', ['proj_demo/hold.md'], {
    prep: async () => {
      await setup('resolve', ['--create-holder', 'proj_demo/hold.md/Hold', '--titles', '# Hold']);
      await setup('insert', ['proj_demo/hold.md/Hold']);
      writeArtifact(fx, 'proj_demo/hold.md', '# Hold\n\nA file the graph never read.\n');
    },
    stdin: 'y\n', mustSucceed: true,
  });
  check('a placeholder artifact is made real by its first projection', 'project', ['proj_demo/hold.md'], {
    prep: async () => { await setup('resolve', ['--create-holder', 'proj_demo/hold.md/Hold', '--titles', '# Hold']); await setup('insert', ['proj_demo/hold.md/Hold']); },
    mustSucceed: true,
  });

  // a folder (commands/project.test.ts)
  check('a folder, dry run: the README with the front matter', 'project', ['proj_demo', '--dry-run'], { mustSucceed: true, stdoutHas: /^---\ndescription: A folder\n---\n/ });
  check('a folder: the first projection over a README the graph has not projected is no conflict', 'project', ['proj_demo'], { mustSucceed: true });
  check('a folder: a README edited since is held back', 'project', ['proj_demo'], { prep: async () => { await setup('project', ['proj_demo'], ''); await edit('artifacts/proj_demo/README.md', 'Hand edited README.\n')(); }, stdin: '', stdoutHas: /Skipped/ });
  check('a folder: a README edited since, yes', 'project', ['proj_demo'], { prep: async () => { await setup('project', ['proj_demo'], ''); await edit('artifacts/proj_demo/README.md', 'Hand edited README.\n')(); }, stdin: 'yes\n', mustSucceed: true });
  check('a folder: a README edited since, forced', 'project', ['proj_demo', '--force'], { prep: async () => { await setup('project', ['proj_demo'], ''); await edit('artifacts/proj_demo/README.md', 'Hand edited README.\n')(); }, mustSucceed: true });
  check('a folder with the slash after it', 'project', ['proj_demo/'], {});
  check('a folder with no README on disk', 'project', ['proj_demo'], { prep: async () => { rmSync(file('artifacts/proj_demo/README.md')); }, mustSucceed: true });
  check('the root of the artifacts is held back by the placeholder of the corpus', 'project', ['.'], { mustRefuse: true, stderrHas: /still has a placeholder \(holder\) node somewhere in its subtree/ });

  // refusals of the graph (commands/project.test.ts)
  check('a placeholder in the subtree of an artifact', 'project', ['cmd_demo/gamma.md'], { mustRefuse: true, stderrHas: /still has a placeholder \(holder\) node/ });
  check('a placeholder in the subtree of an artifact, a dry run', 'project', ['cmd_demo/gamma.md', '--dry-run'], { mustRefuse: true });
  check('a placeholder in the subtree of a folder', 'project', ['cmd_demo'], { mustRefuse: true });
  check('a path that resolves to nothing', 'project', ['proj_demo/nothing.md'], { mustRefuse: true, stderrHas: /No ingested ArtifactNode or FolderNode found for 'proj_demo\/nothing\.md'\./ });
  check('a path that resolves to a block', 'project', ['proj_demo/a.md/A'], { mustRefuse: true, stderrHas: /No ingested ArtifactNode or FolderNode found for/ });
  check('a node named by its id', 'project', ['$betaArt'], { mustRefuse: true });
  check('a node named by an address by id', 'project', ['aperas://id/$betaArt'], { mustRefuse: true });
  check('a node named by an id that is nothing', 'project', ['BlockNode:00ZZZZZZZZZZZ'], { mustRefuse: true });
  check('a path with a segment that is not a name', 'project', ['..'], { mustRefuse: true });
  check('a name that is a flag', 'project', ['--nothing'], { mustRefuse: true });
  check('no path prints the usage', 'project', [], { mustRefuse: true, stderrHas: /^Usage: aperas project <path> \[--dry-run\] \[--force\] \[--flush\] \[--reload\]$/m });
  check('only flags print the usage', 'project', ['--dry-run', '--force', '--flush', '--reload'], { mustRefuse: true, stderrHas: /^Usage: aperas project/ });
  check('an empty path prints the usage', 'project', [''], { mustRefuse: true, stderrHas: /^Usage: aperas project/ });
  check('an empty path and then a path prints the usage', 'project', ['', A], { mustRefuse: true });

  // the graphs a path means (mirror/severalMirrorsFiles.test.ts, address.ts)
  const NOTES_X = `aperas://${NOTES}/design/x.md`;
  check('a path of the default graph by its address', 'project', ['aperas://tree/proj_demo/a.md'], { mustSucceed: true });
  check('a path of the default graph by the old address', 'project', ['aperas://tree/proj_demo/a.md', '--dry-run'], { mustSucceed: true });
  check('a path of another graph, dry run', 'project', [NOTES_X, '--dry-run'], { mustSucceed: true, stdoutHas: /^# Intro/ });
  check('a path of another graph is written to the files folder of that graph', 'project', [NOTES_X], { mustSucceed: true, stdoutHas: /to '<root>\/Notes\/artifacts\/design\/x\.md'/ });
  check('a path of another graph, edited on disk, yes', 'project', [NOTES_X], { prep: edit('Notes/artifacts/design/x.md', '# Intro\n\nEdited.\n'), stdin: 'y\n', mustSucceed: true });
  check('a path of another graph, edited on disk, no', 'project', [NOTES_X], { prep: edit('Notes/artifacts/design/x.md', '# Intro\n\nEdited.\n'), stdin: 'n\n' });
  check('a path of another graph, edited on disk, forced and flushed', 'project', [NOTES_X, '--force', '--flush'], { prep: edit('Notes/artifacts/design/x.md', '# Intro\n\nEdited.\n'), mustSucceed: true });
  check('another artifact of that graph', 'project', [`aperas://${NOTES}/design/only.md`], { mustSucceed: true });
  check('a path of another graph that is a plain path of the default graph', 'project', ['design/x.md'], { mustRefuse: true, stderrHas: /No ingested ArtifactNode or FolderNode found for 'design\/x\.md'\./ });
  check('a path of another graph that is nothing', 'project', [`aperas://${NOTES}/design/nothing.md`], { mustRefuse: true, stderrHas: /found for 'design\/nothing\.md'/ });
  check('the folder of another graph', 'project', [`aperas://${NOTES}/design`], {});
  check('the root of another graph', 'project', [`aperas://${NOTES}/.`, '--dry-run'], {});
  check('the address of a graph with nothing after it', 'project', [`aperas://${NOTES}`], {});
  check('an address of a graph that is none', 'project', ['aperas://nothing.kg/x.md'], { mustRefuse: true, stderrHas: /found for 'aperas:\/\/nothing\.kg\/x\.md'/ });
  check('a graph with no files folder is refused', 'project', [`aperas://${BARE}/x.md`], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: projecting aperas:\/\/bare\.kg\/x\.md is refused: the graph "bare\.kg" \(<root>\/Bare\/Apeiron\) has no artifacts directory/ });
  check('a graph with no files folder is refused after a reload', 'project', [`aperas://${BARE}/x.md`, '--reload'], { mustRefuse: true });
  check('a graph with no files folder is refused after a flush', 'project', [`aperas://${BARE}/x.md`, '--flush', '--dry-run'], { mustRefuse: true });
  check('the graph of the views holds no paths', 'project', ['aperas://views.scratch.test/x.md'], { mustRefuse: true, stderrHas: /holds the views and has no paths/ });
  check('the threads graph by its address', 'project', ['aperas://threads.scratch.test/t.md', '--dry-run'], { mustSucceed: true });

  // the threads graph, by the alias (commands/commandsCorpus.ts, `ingestThreadDocument`)
  check('a thread document, dry run', 'project', ['.threads/t.md', '--dry-run'], { mustSucceed: true, stdoutHas: /^# T <a name='id\// });
  check('a thread document is written to the files folder of the threads graph', 'project', ['.threads/t.md'], { mustSucceed: true, stdoutHas: /to '<root>\/\.threads\/artifacts\/t\.md'/ });
  check('a thread document, edited on disk, yes', 'project', ['.threads/t.md'], { prep: edit('.threads/artifacts/t.md', '# T\n\nEdited.\n'), stdin: 'yes\n', mustSucceed: true });
  check('a thread document, edited on disk, no', 'project', ['.threads/t.md'], { prep: edit('.threads/artifacts/t.md', '# T\n\nEdited.\n'), stdin: '' });
  check('a thread document by the alias with a dot and a slash in front', 'project', ['./.threads/t.md', '--dry-run'], { mustSucceed: true });
  check('a thread document by the address of the default graph', 'project', ['aperas://tree/.threads/t.md', '--dry-run'], { mustSucceed: true });
  check('a thread document that is nothing', 'project', ['.threads/nothing.md'], { mustRefuse: true });
  check('the root of the threads graph', 'project', ['.threads', '--dry-run'], {});
  check('the alias alone, written', 'project', ['.threads'], {});

  // the refusals of the file system (the decided words: EACCES, EISDIR and the others as Node says them; the ENOENT and the ENOSPC of a write are pinned by the unit tests of the client)
  check('a file that cannot be written (EACCES)', 'project', [A], { prep: async () => { chmodSync(file(A_FILE), 0o444); }, mustRefuse: true, needsUser: true, stderrHas: /^\[aperas\] Failed: EACCES: permission denied, open '<root>\/artifacts\/proj_demo\/a\.md'$/m, accepted: denied('<root>/artifacts/proj_demo/a.md') });
  check('a file that cannot be written, forced after an edit (EACCES)', 'project', [A, '--force'], { prep: async () => { await edit(A_FILE, 'x\n')(); chmodSync(file(A_FILE), 0o444); }, mustRefuse: true, needsUser: true, accepted: denied('<root>/artifacts/proj_demo/a.md') });
  check('a file that cannot be written, a dry run writes nothing', 'project', [A, '--dry-run'], { prep: async () => { chmodSync(file(A_FILE), 0o444); }, mustSucceed: true });
  check('a file that cannot be written, in a folder (EACCES)', 'project', ['proj_demo'], { prep: async () => { chmodSync(file('artifacts/proj_demo/README.md'), 0o444); }, mustRefuse: true, needsUser: true, accepted: denied('<root>/artifacts/proj_demo/README.md') });
  check('a file that cannot be written, another graph (EACCES)', 'project', [NOTES_X], { prep: async () => { chmodSync(file('Notes/artifacts/design/x.md'), 0o444); }, mustRefuse: true, needsUser: true, accepted: denied('<root>/Notes/artifacts/design/x.md') });
  check('the target is a directory (EISDIR)', 'project', [A], { prep: async () => { rmSync(file(A_FILE)); mkdirSync(file(A_FILE)); }, mustRefuse: true, stderrHas: /EISDIR: illegal operation on a directory/ });
  check('the target is a directory, a dry run', 'project', [A, '--dry-run'], { prep: async () => { rmSync(file(A_FILE)); mkdirSync(file(A_FILE)); }, mustSucceed: true });
  check('the folder of the target is a file (EEXIST)', 'project', [A], { prep: async () => { rmSync(file('artifacts/proj_demo'), { recursive: true }); writeFileSync(file('artifacts/proj_demo'), 'a file'); }, mustRefuse: true, stderrHas: /EEXIST: file already exists, mkdir '<root>\/artifacts\/proj_demo'/, accepted: exists('<root>/artifacts/proj_demo') });
  check('a folder above the folder of the target is a file (ENOTDIR)', 'project', [`aperas://${NOTES}/design/x.md`], { prep: async () => { rmSync(file('Notes/artifacts/design'), { recursive: true }); writeFileSync(file('Notes/artifacts/design'), 'a file'); }, mustRefuse: true, accepted: exists('<root>/Notes/artifacts/design') });

  // ---------------------------------------------------------------- track --reverse (commands/track.test.ts, mirror/severalMirrorsFiles.test.ts)
  check('track --reverse: everything listed, the graphs one after the other, the threads graph last', 'track', ['--reverse'], { mustSucceed: true, stdoutHas: /Never projected[\s\S]*aperas:\/\/notes\.kg\/[\s\S]*'\.threads/ });
  check('track --reverse with a reload', 'track', ['--reverse', '--reload'], { mustSucceed: true });
  check('track --reverse with a flush it does not read', 'track', ['--reverse', '--flush'], { mustSucceed: true });
  check('track --reverse with the flag first', 'track', ['--reload', '--reverse'], { mustSucceed: true });
  check('track --reverse with words it does not read', 'track', ['--reverse', 'proj_demo', '--force', '--no-prompt'], { mustSucceed: true });
  check('track --reverse after one artifact is projected', 'track', ['--reverse'], { prep: async () => { await setup('project', [A], ''); }, mustSucceed: true });
  check('track --reverse after an edit in the graph: changed', 'track', ['--reverse'], { prep: async () => { await setup('project', [A], ''); await setup('update', ['proj_demo/a.md/A'], 'A text, edited in the graph.\n'); }, mustSucceed: true, stdoutHas: /Changed since last projection:\n {2}\[ArtifactNode\] 'proj_demo\/a\.md'/ });
  check('track --reverse after a folder is projected and then edited', 'track', ['--reverse'], { prep: async () => { await setup('project', ['proj_demo'], ''); await setup('update', ['proj_demo'], '---\ndescription: A scratch folder\n---\n'); }, mustSucceed: true });
  check('track --reverse after an artifact is removed and its file is still there: stale', 'track', ['--reverse'], { prep: async () => { await setup('project', [A], ''); await setup('remove', ['proj_demo/a.md']); }, mustSucceed: true, stdoutHas: /Removed in-graph but still on disk[^\n]*\n {2}'proj_demo\/a\.md'/ });
  check('track --reverse after an artifact is removed and its file is gone too', 'track', ['--reverse'], { prep: async () => { await setup('project', [A], ''); await setup('remove', ['proj_demo/a.md']); rmSync(file(A_FILE)); }, mustSucceed: true });
  check('track --reverse: a change in the other graph is named by its address', 'track', ['--reverse'], { prep: async () => { await setup('project', [NOTES_X], ''); await setup('update', [`aperas://${NOTES}/design/x.md/Intro`], 'Edited in the notes graph.\n'); }, mustSucceed: true, stdoutHas: /Changed since last projection:\n {2}\[ArtifactNode\] 'aperas:\/\/notes\.kg\/design\/x\.md'/ });
  check('track --reverse: an artifact of the other graph removed and its file there', 'track', ['--reverse'], { prep: async () => { await setup('remove', [`aperas://${NOTES}/design/only.md`]); }, mustSucceed: true });
  check('track --reverse: a change in the threads graph', 'track', ['--reverse'], { prep: async () => { await setup('project', ['.threads/t.md'], ''); await setup('update', ['.threads/t.md/T'], 'Edited in the threads graph.\n'); }, mustSucceed: true, stdoutHas: /Changed since last projection:[\s\S]*'\.threads\/t\.md'/ });
  check('track --reverse: changes in all three graphs, in the three lists', 'track', ['--reverse'], {
    prep: async () => {
      await setup('project', [A], ''); await setup('project', [NOTES_X], ''); await setup('project', ['.threads/t.md'], '');
      await setup('update', ['proj_demo/a.md/A'], 'Edited.\n'); await setup('update', [`aperas://${NOTES}/design/x.md/Intro`], 'Edited.\n'); await setup('update', ['.threads/t.md/T'], 'Edited.\n');
      await setup('remove', ['proj_demo/b.md']);
    },
    mustSucceed: true,
  });
  check('track --reverse: all that can be projected is projected (the root folder of the threads graph cannot be)', 'track', ['--reverse'], { prep: async () => { await setup('remove', ['$gammaArt']); rmSync(file('artifacts/cmd_demo/gamma.md')); await projectAll(); }, mustSucceed: true, stdoutHas: /Never projected[^\n]*\n {2}\[FolderNode\] '\.threads'\n$/ });
  // ---------------------------------------------------------------- track (commands/track.test.ts, mirror/severalMirrorsFiles.test.ts, mirror/alias.test.ts)
  const TRACK_PROBES: [string, string[]][] = [
    ...PROBES, ['show', ['proj_demo/b.md']], ['show', ['proj_demo/b2.md']], ['show', ['proj_demo/new.md']], ['show', ['proj_demo/a.md']], ['show', [`aperas://${NOTES}/design/new.md`]], ['show', [`aperas://${NOTES}/design/only.md`]], ['show', ['.threads/n.md']],
  ];
  const trackCase = (name: string, args: string[], options: LiveCase = {}): void => check(name, 'track', args, { probes: TRACK_PROBES, newIds: true, ...options });
  const NEW = 'proj_demo/new.md';
  const NEW_NOTES = 'Notes/artifacts/design/new.md';
  const writeNew = async (): Promise<void> => { writeArtifact(fx, NEW, '# New\n\nNew text.\n'); };
  const writeNewNotes = async (): Promise<void> => { writeFileSync(file(NEW_NOTES), '# NewNotes\n\nNew text of notes.kg.\n'); };
  const writeNewThread = async (): Promise<void> => { mkdirSync(file('.threads/artifacts'), { recursive: true }); writeFileSync(file('.threads/artifacts/n.md'), '# N\n\nN text.\n'); };
  const gone = (rel: string) => async (): Promise<void> => { rmSync(file(rel)); };
  const moved = (from: string, to: string) => async (): Promise<void> => { renameSync(file(from), file(to)); };
  const both = (...preps: Array<() => Promise<void>>) => async (): Promise<void> => { for (const prep of preps) await prep(); };
  const B_FILE = 'artifacts/proj_demo/b.md';
  const ONLY_FILE = 'Notes/artifacts/design/only.md';

  // what is tracked
  trackCase('a sweep of unchanged files tracks none and skips each', [], { mustSucceed: true, stdoutHas: /^\[aperas track\] Tracked 0 artifact\(s\)/m });
  trackCase('a sweep with every flag', ['--force', '--no-prompt', '--flush', '--reload'], { mustSucceed: true });
  trackCase('a sweep with the flags in another order', ['--reload', '--no-prompt', '--flush', '--force'], { mustSucceed: true });
  trackCase('a sweep with a flush', ['--flush'], { mustSucceed: true });
  trackCase('a sweep with a reload', ['--reload'], { mustSucceed: true });
  trackCase('a path given: an unchanged one is skipped', [A], { mustSucceed: true, stdoutHas: /Tracked 0 artifact\(s\), skipped 1 unchanged, 0 renamed, 0 removed\./ });
  trackCase('a path given with the flags', [A, '--flush', '--reload', '--force', '--no-prompt'], { mustSucceed: true });
  trackCase('the flags before the path', ['--flush', '--reload', A], { mustSucceed: true });
  trackCase('several paths', [A, 'proj_demo/b.md', 'cmd_demo/beta.md'], { mustSucceed: true, stdoutHas: /skipped 3 unchanged/ });
  trackCase('the same path twice', [A, A], { mustSucceed: true });
  trackCase('a new file is tracked by its path', [NEW], { prep: writeNew, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('a new file is tracked by a sweep', [], { prep: writeNew, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('a new file is tracked by its path, with a flush', [NEW, '--flush'], { prep: writeNew, mustSucceed: true });
  trackCase('a new file, tracked twice, is skipped the second time', [NEW], { prep: both(writeNew, async () => { await setup('track', [NEW]); }), mustSucceed: true, stdoutHas: /Tracked 0 artifact\(s\), skipped 1/ });
  trackCase('a directory is expanded to every file under it', ['proj_demo'], { prep: writeNew, mustSucceed: true });
  trackCase('the folder of the files folder, by a dot', ['.'], { prep: writeNew, mustSucceed: true });
  trackCase('a directory with the slash after it', ['proj_demo/'], { prep: writeNew, mustSucceed: true });
  trackCase('an edited file is tracked again by a sweep', [], { prep: edit(A_FILE, '# A\n\nA text, edited.\n'), mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('an edited file is tracked again by its path', [A], { prep: edit(A_FILE, '# A\n\nA text, edited.\n'), mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('a README given as a path is reported and not tracked', ['proj_demo/README.md'], { mustSucceed: true, stderrHas: /^\[aperas track\] 'proj_demo\/README\.md' is a README \u2014 it's absorbed into its FolderNode, not tracked as an ordinary artifact\. Skipping\.$/m, stdoutHas: /Tracked 0 artifact\(s\), skipped 0 unchanged/ });
  trackCase('a README and a file', ['proj_demo/README.md', A], { mustSucceed: true });
  trackCase('a README of the other graph', [`aperas://${NOTES}/design/README.md`], { prep: edit('Notes/artifacts/design/README.md', '# Design\n\nA readme.\n'), mustSucceed: true, stderrHas: /'design\/README\.md' is a README/ });
  trackCase('the READMEs of two graphs, in the order of the graphs', ['proj_demo/README.md', `aperas://${NOTES}/design/README.md`, '.threads/README.md'], { prep: edit('Notes/artifacts/design/README.md', '# Design\n\nA readme.\n'), mustSucceed: true });

  // a file renamed on disk
  const renamed = moved(B_FILE, 'artifacts/proj_demo/b2.md');
  trackCase('a sweep finds the same content at a new path, and the node follows the file', [], { prep: renamed, mustSucceed: true, stdoutHas: /1 renamed, 0 removed/ });
  trackCase('a sweep that finds a rename, forced', ['--force'], { prep: renamed, mustSucceed: true });
  trackCase('a track of the new path alone finds the rename', ['proj_demo/b2.md'], { prep: renamed, mustSucceed: true, stdoutHas: /1 renamed/ });
  trackCase('a track of the old path after a rename', ['proj_demo/b.md'], { prep: renamed, mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  trackCase('a rename in the other graph', [], { prep: moved(ONLY_FILE, 'Notes/artifacts/design/only2.md'), mustSucceed: true, stdoutHas: /1 renamed/ });
  trackCase('a rename in the other graph, by the path of the new file', [`aperas://${NOTES}/design/only2.md`], { prep: moved(ONLY_FILE, 'Notes/artifacts/design/only2.md'), mustSucceed: true });
  trackCase('a rename in each graph', [], { prep: both(renamed, moved(ONLY_FILE, 'Notes/artifacts/design/only2.md')), mustSucceed: true, stdoutHas: /2 renamed/ });

  // a file gone from disk: the removal is listed and held back, and the answer decides
  const goneB = gone(B_FILE);
  trackCase('a track of other paths does not remove a file that is gone', [A], { prep: goneB, mustSucceed: true, stdoutLacks: /would be permanently removed/ });
  trackCase('a sweep lists the removal and, the input closed, holds it back', [], { prep: goneB, stdin: '', mustSucceed: true, stdoutHas: /\n\[aperas track\] The following would be permanently removed \(no matching file found on disk\):\n {2}'proj_demo\/b\.md'\n\nAre you sure you want to remove these\? \[yes\/NO\]: \[aperas track\] Skipped \u2014 nothing was removed\. Re-run with --force, or answer yes, to apply\.\n\[aperas track\] Tracked/ });
  trackCase('a sweep, yes', [], { prep: goneB, stdin: 'yes\n', mustSucceed: true, stdoutHas: /1 removed/ });
  trackCase('a sweep, y', [], { prep: goneB, stdin: 'y\n', mustSucceed: true });
  trackCase('a sweep, YES in capitals', [], { prep: goneB, stdin: 'YES\n', mustSucceed: true });
  trackCase('a sweep, an answer with spaces around it', [], { prep: goneB, stdin: '  Yes \n', mustSucceed: true });
  trackCase('a sweep, yes with no newline', [], { prep: goneB, stdin: 'yes', mustSucceed: true });
  trackCase('a sweep, yes and a carriage return and a line feed', [], { prep: goneB, stdin: 'yes\r\n', mustSucceed: true });
  trackCase('a sweep, more lines after the answer', [], { prep: goneB, stdin: 'y\nignored\n', mustSucceed: true });
  trackCase('a sweep, no', [], { prep: goneB, stdin: 'no\n' });
  trackCase('a sweep, n', [], { prep: goneB, stdin: 'n\n' });
  trackCase('a sweep, an empty line', [], { prep: goneB, stdin: '\n' });
  trackCase('a sweep, an empty line and then yes', [], { prep: goneB, stdin: '\nyes\n' });
  trackCase('a sweep, something else', [], { prep: goneB, stdin: 'maybe\n' });
  trackCase('a sweep, yes and more words', [], { prep: goneB, stdin: 'yes please\n' });
  trackCase('a sweep, an answer that is not text', [], { prep: goneB, stdin: 'ÿþ\n' });
  trackCase('a sweep, yes, flushed', ['--flush'], { prep: goneB, stdin: 'yes\n', mustSucceed: true });
  trackCase('a sweep, yes, reloaded', ['--reload'], { prep: goneB, stdin: 'yes\n', mustSucceed: true });
  trackCase('a sweep, no, flushed and reloaded', ['--flush', '--reload'], { prep: goneB, stdin: 'no\n', mustSucceed: true });
  trackCase('a sweep with --no-prompt holds the removal back and never reads the input', ['--no-prompt'], { prep: goneB, stdin: 'yes\n', mustSucceed: true, stdoutHas: /permanently removed[^\n]*\n {2}'proj_demo\/b\.md'\n\[aperas track\] Skipped/ });
  trackCase('a sweep with --force applies the removal, no prompt', ['--force'], { prep: goneB, stdin: '', mustSucceed: true, stdoutHas: /1 removed/, stdoutLacks: /Are you sure/ });
  trackCase('a sweep with --force and --no-prompt: the force wins', ['--force', '--no-prompt'], { prep: goneB, mustSucceed: true, stdoutHas: /1 removed/ });
  trackCase('a forced sweep, flushed and reloaded', ['--force', '--flush', '--reload'], { prep: goneB, mustSucceed: true });
  trackCase('a sweep after the removal is applied has nothing left to hold back', [], { prep: both(goneB, async () => { await setup('track', ['--force']); }), mustSucceed: true, stdoutLacks: /permanently removed/ });
  trackCase('a forced track of paths removes nothing', [A, '--force'], { prep: goneB, mustSucceed: true });
  trackCase('a track of the path of a file that is gone', ['proj_demo/b.md'], { prep: goneB, mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  trackCase('a removal and a new file in one sweep', [], { prep: both(goneB, writeNew), stdin: 'yes\n', mustSucceed: true });
  trackCase('a removal and a rename in one sweep', [], { prep: both(goneB, moved('artifacts/proj_demo/a.md', 'artifacts/proj_demo/a2.md')), stdin: 'yes\n', mustSucceed: true });
  trackCase('two removals in one sweep, listed in order', [], { prep: both(goneB, gone(A_FILE)), stdin: 'no\n', mustSucceed: true });
  trackCase('two removals in one sweep, yes', [], { prep: both(goneB, gone(A_FILE)), stdin: 'yes\n', mustSucceed: true, stdoutHas: /2 removed/ });

  // the graphs: a sweep covers every graph that has a files folder, each against the files folder of its own, and prints one combined answer
  trackCase('a new file in the other graph, a sweep tracks it', [], { prep: writeNewNotes, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('a new file in each graph, a sweep tracks both', [], { prep: both(writeNew, writeNewNotes), mustSucceed: true, stdoutHas: /Tracked 2 artifact\(s\)/ });
  trackCase('a file gone from the other graph is listed with its address', [], { prep: gone(ONLY_FILE), stdin: 'no\n', mustSucceed: true, stdoutHas: /'aperas:\/\/notes\.kg\/design\/only\.md'/ });
  trackCase('a file gone from the other graph, yes', [], { prep: gone(ONLY_FILE), stdin: 'yes\n', mustSucceed: true, stdoutHas: /1 removed/ });
  trackCase('a file gone from each graph: one list, the graphs in order', [], { prep: both(goneB, gone(ONLY_FILE)), stdin: 'no\n', mustSucceed: true, stdoutHas: /\n {2}'proj_demo\/b\.md'\n {2}'aperas:\/\/notes\.kg\/design\/only\.md'\n/ });
  trackCase('a file gone from each graph, yes: both are removed', [], { prep: both(goneB, gone(ONLY_FILE)), stdin: 'yes\n', mustSucceed: true, stdoutHas: /2 removed/ });
  trackCase('a file gone from each graph, forced', ['--force'], { prep: both(goneB, gone(ONLY_FILE)), mustSucceed: true, stdoutHas: /2 removed/ });
  trackCase('a file gone from each graph, no prompt', ['--no-prompt'], { prep: both(goneB, gone(ONLY_FILE)), mustSucceed: true });
  trackCase('a new file, a rename and a removal across the graphs', [], { prep: both(writeNew, writeNewNotes, renamed, gone(ONLY_FILE)), stdin: 'yes\n', mustSucceed: true });
  trackCase('the files of the other graph are no part of a sweep of the default one: the same file name is two nodes', [], { prep: both(writeNew, async () => { writeFileSync(file('Notes/artifacts/proj_demo.md'), '# Own\n\nOwn text.\n'); }), mustSucceed: true });
  trackCase('the threads graph is not swept: a new thread document waits for its path', [], { prep: writeNewThread, mustSucceed: true, stdoutHas: /Tracked 0 artifact\(s\)/ });

  // a path is a path of a graph (graph addresses, the alias of the threads graph)
  trackCase('a path of the default graph by its address', ['aperas://tree/proj_demo/a.md'], { mustSucceed: true });
  trackCase('a path of the default graph by the address of its id', [`aperas://tree/${NEW}`], { prep: writeNew, mustSucceed: true });
  trackCase('a path of another graph, unchanged', [`aperas://${NOTES}/design/x.md`], { mustSucceed: true, stdoutHas: /Tracked 0 artifact\(s\), skipped 1/ });
  trackCase('a new file of another graph is tracked by its address', [`aperas://${NOTES}/design/new.md`], { prep: writeNewNotes, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('a directory of another graph', [`aperas://${NOTES}/design`], { prep: writeNewNotes, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\), skipped 2/ });
  trackCase('the root of another graph', [`aperas://${NOTES}/.`], { prep: writeNewNotes, mustSucceed: true });
  trackCase('the address of a graph with nothing after it', [`aperas://${NOTES}`], { prep: writeNewNotes, mustSucceed: true });
  trackCase('a plain path is the default graph\'s, whatever the other graph has under it', ['design/x.md'], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  trackCase('an edited file of another graph', [`aperas://${NOTES}/design/x.md`], { prep: edit('Notes/artifacts/design/x.md', '# Intro\n\nEdited.\n'), mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('a rename in another graph found by a path of the new name', [`aperas://${NOTES}/design/x2.md`], { prep: moved('Notes/artifacts/design/x.md', 'Notes/artifacts/design/x2.md'), mustSucceed: true });
  trackCase('paths of two graphs in one call', [NEW, `aperas://${NOTES}/design/new.md`], { prep: both(writeNew, writeNewNotes), mustSucceed: true, stdoutHas: /Tracked 2 artifact\(s\)/ });
  trackCase('paths of two graphs, the graphs interleaved', [NEW, `aperas://${NOTES}/design/new.md`, A, `aperas://${NOTES}/design/x.md`], { prep: both(writeNew, writeNewNotes), mustSucceed: true, stdoutHas: /Tracked 2 artifact\(s\), skipped 2/ });
  trackCase('paths of the three graphs with their READMEs, the READMEs listed in the order of the graphs', [`aperas://${NOTES}/design/README.md`, 'proj_demo/README.md', '.threads/README.md', A], { prep: edit('Notes/artifacts/design/README.md', '# Design\n\nA readme.\n'), mustSucceed: true });
  trackCase('a path of the other graph that is nothing', [`aperas://${NOTES}/design/nothing.md`], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  trackCase('a path that is nothing', ['proj_demo/nothing.md'], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  trackCase('an address of a graph that is none is a plain path of the default graph', ['aperas://nothing.kg/x.md'], {});
  trackCase('a path with a segment that is not a name', ['..'], { mustRefuse: true });
  trackCase('a path that goes up out of the files folder', ['proj_demo/../../x.md'], {});
  trackCase('an empty path', [''], {});
  trackCase('a name that is a flag', ['--nothing'], {});
  trackCase('a node named by its id', ['$betaArt'], {});
  trackCase('a node named by an address by id', ['aperas://id/$betaArt'], {});
  trackCase('a node named by an id that is nothing', ['BlockNode:00ZZZZZZZZZZZ'], {});
  trackCase('a graph with no files folder is refused', [`aperas://${BARE}/x.md`], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: tracking aperas:\/\/bare\.kg\/x\.md is refused: the graph "bare\.kg" \(<root>\/Bare\/Apeiron\) has no artifacts directory/ });
  trackCase('a graph with no files folder is refused after a reload and a flush', [`aperas://${BARE}/x.md`, '--reload', '--flush'], { mustRefuse: true });
  trackCase('a graph with no files folder, after a path that is good: nothing is tracked', [NEW, `aperas://${BARE}/x.md`], { prep: writeNew, mustRefuse: true });
  trackCase('the graph of the views holds no paths', ['aperas://views.scratch.test/x.md'], { mustRefuse: true, stderrHas: /holds the views and has no paths/ });

  // the threads graph, by the alias or by its address
  trackCase('a thread document is unchanged', ['.threads/t.md'], { mustSucceed: true, stdoutHas: /Tracked 0 artifact\(s\), skipped 1/ });
  trackCase('a thread document by its address', ['aperas://threads.scratch.test/t.md'], { mustSucceed: true });
  trackCase('a thread document by the address of the default graph', ['aperas://tree/.threads/t.md'], { mustSucceed: true });
  trackCase('a thread document by the alias with a dot and a slash in front', ['./.threads/t.md'], { mustSucceed: true });
  trackCase('a thread document that is edited on disk is tracked again', ['.threads/t.md'], { prep: edit('.threads/artifacts/t.md', '# T\n\nEdited.\n'), mustSucceed: true });
  trackCase('a new thread document is tracked by its path', ['.threads/n.md'], { prep: writeNewThread, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  trackCase('a new thread document by its address', ['aperas://threads.scratch.test/n.md', '--flush'], { prep: writeNewThread, mustSucceed: true });
  trackCase('the threads graph by its alias alone', ['.threads'], { prep: writeNewThread, mustSucceed: true });
  trackCase('a thread document that is nothing', ['.threads/nothing.md'], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  trackCase('a thread document and a document of each other graph', ['.threads/n.md', NEW, `aperas://${NOTES}/design/new.md`], { prep: both(writeNewThread, writeNew, writeNewNotes), mustSucceed: true, stdoutHas: /Tracked 3 artifact\(s\)/ });
  trackCase('a thread document first and a rename of the default graph', ['.threads/t.md', 'proj_demo/b2.md'], { prep: renamed, mustSucceed: true });
});
