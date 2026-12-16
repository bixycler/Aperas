// The client's `ingest` against the Node CLI, both run live on the same state of a scratch service, in the cases of Node's own tests (`commands/ingest.test.ts`, `commands/trackAttach.test.ts`, `ingest/givenIds.test.ts`, `ingest/linkConversion.test.ts`,
// `mirror/severalMirrorsFiles.test.ts`, `mirror/alias.test.ts`): what each prints to standard output and standard error, the exit status, every file the call leaves (the tree of the scratch project, minus the mirrors the service flushes on its own timers and its
// run directory), and what the graph says afterwards (`track --reverse`, `show` and `tree` run by Node on the state each run leaves).
//
// The project is the one of `filesLive.test.ts`: three content mirrors, the default graph `tree` (the corpus of the commands tests, a folder `proj_demo` with a README, a folder that has 15 sections to lose, a folder to remove), `notes.kg` and `bare.kg` (which has no
// files folder), and the threads graph with a document `t.md`. The prompt that a removal brings (a block, a folder, a file gone from disk) is answered through standard input with the answers Node's readline takes and the ones it does not.
// How a case is run on one state, twice, is `support/liveCompare.ts`'s. A scratch service only: nothing here touches the real service.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { buildClientBinary, cargoTools, installClient, liveHarness, GRAPH_DIRS, type LiveCase } from '../support/liveCompare.ts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, writeArtifact, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, updateScratchConfig, type ServiceIsolation } from '../support/serviceHarness.ts';
import { generateNodeId } from '@aperas/core/snowflake';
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

const SECTIONS = (n: number, text = 'Text.'): string => Array.from({ length: n }, (_, i) => `## S${i + 1}\n\n${text} ${i + 1}\n`).join('\n');

describe('ingest: the client and the Node CLI, run live on one state', { skip: !hasCargo() && 'no cargo on this machine' }, () => {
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

  const file = (rel: string): string => join(fx.root, rel);
  const edit = (rel: string, text: string) => async (): Promise<void> => { mkdirSync(join(file(rel), '..'), { recursive: true }); writeFileSync(file(rel), fill(text)); };
  const gone = (rel: string) => async (): Promise<void> => { rmSync(file(rel), { recursive: true }); };
  const moved = (from: string, to: string) => async (): Promise<void> => { renameSync(file(from), file(to)); };
  const both = (...preps: Array<() => Promise<void>>) => async (): Promise<void> => { for (const prep of preps) await prep(); };
  const tracked = (...args: string[]) => async (): Promise<void> => { await setup('track', args); };

  const A = 'proj_demo/a.md';
  const B = 'proj_demo/b.md';
  const NEW = 'proj_demo/new.md';
  const BIG = 'proj_demo/big.md';
  const A_FILE = 'artifacts/proj_demo/a.md';
  const B_FILE = 'artifacts/proj_demo/b.md';
  const BIG_FILE = 'artifacts/proj_demo/big.md';
  const NEW_FILE = 'artifacts/proj_demo/new.md';
  const NOTES_X = `aperas://${NOTES}/design/x.md`;
  const NOTES_ONLY = `aperas://${NOTES}/design/only.md`;
  const NOTES_NEW = `aperas://${NOTES}/design/new.md`;
  const NOTES_X_FILE = 'Notes/artifacts/design/x.md';
  const NOTES_ONLY_FILE = 'Notes/artifacts/design/only.md';
  const NOTES_NEW_FILE = 'Notes/artifacts/design/new.md';
  const THREAD_FILE = '.threads/artifacts/t.md';
  const THREAD_NEW_FILE = '.threads/artifacts/n.md';
  const EDITED_A = '# A\n\nA text, edited.\n\n## A Sec\n\nSec text.\n';
  const LOSES_SECTION = '# A\n\nA text.\n';
  const ADDS_SECTION = '# A\n\nA text.\n\n## A Sec\n\nSec text.\n\n## A New\n\nA new section.\n';
  const REORDERED = '# A\n\n## A Sec\n\nSec text.\n\nA text.\n';
  const writeNew = edit(NEW_FILE, '# New\n\nNew text.\n');
  const writeNewNotes = edit(NOTES_NEW_FILE, '# NewNotes\n\nNew text of notes.kg.\n');
  const writeNewThread = edit(THREAD_NEW_FILE, '# N\n\nN text.\n');

  /** What the graph says after a call: the reverse report, the stored record of the artifacts and the folder the cases touch, and the blocks of two of them. */
  const PROBES: [string, string[]][] = [
    ['track', ['--reverse']], ['show', [A]], ['show', [B]], ['show', [NEW]], ['show', [BIG]], ['show', ['proj_demo']], ['show', [NOTES_X]], ['show', [NOTES_NEW]], ['show', ['.threads/t.md']], ['show', ['.threads/n.md']],
    ['tree', [A]], ['tree', [NEW]], ['tree', ['proj_demo', '--max-depth', '2']], ['tree', [NOTES_X]],
  ];
  const check = (name: string, args: string[], options: LiveCase & { needsUser?: boolean } = {}): void => {
    const { needsUser, ...rest } = options;
    test(name, { skip: needsUser === true && IS_ROOT }, () => live.compare(name, 'ingest', args, { probes: PROBES, stdin: '', newIds: true, ...rest }));
  };
  const NOTHING = /^\[aperas ingest\] No artifacts required ingestion\.$/m;

  before(async () => {
    await buildClientBinary();
    installed = installClient();
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    writeArtifact(fx, 'proj_demo/README.md', '---\ndescription: A folder\n---\n\n# Proj demo\n\nFolder readme body.\n');
    writeArtifact(fx, 'proj_demo/a.md', '# A\n\nA text.\n\n## A Sec\n\nSec text.\n');
    writeArtifact(fx, 'proj_demo/b.md', '# B\n\nB text.\n');
    writeArtifact(fx, 'proj_demo/big.md', `# Big\n\nBig text.\n\n${SECTIONS(15)}`);
    writeArtifact(fx, 'proj_demo/sub/s.md', '# S\n\nS text.\n');
    writeArtifact(fx, 'old_dir/README.md', '---\ndescription: A folder that will go\n---\n\n# Old dir\n\nGoes.\n');
    writeArtifact(fx, 'old_dir/o.md', '# O\n\nO text.\n');
    runIngest(fx.store, [], true, false);
    ingestThreadDocument(fx, 't.md', '# T\n\n- a\n- b\n- c\n');
    dumpMirror(fx);
    for (const [dir, graph] of [['Notes', NOTES], ['Bare', BARE]] as const) {
      mkdirSync(join(fx.root, dir, 'Apeiron'), { recursive: true });
      writeFileSync(join(fx.root, dir, 'Apeiron', 'aperas.graph.json'), JSON.stringify({ graphId: graph, storedShape: STORED_SHAPE }));
    }
    mkdirSync(join(fx.root, 'Notes', 'artifacts', 'design'), { recursive: true });
    writeFileSync(join(fx.root, 'Notes', 'artifacts', 'design', 'x.md'), '# Intro\n\nHello from notes.kg.\n\n## Part\n\nPart text.\n');
    writeFileSync(join(fx.root, 'Notes', 'artifacts', 'design', 'only.md'), '# Only\n\nOnly in notes.kg.\n');
    const config = JSON.parse(readFileSync(fx.configPath, 'utf-8')) as { graphs: unknown[] };
    updateScratchConfig(fx, { graphs: [...config.graphs, { apeiron: 'Notes/Apeiron', artifacts: 'Notes/artifacts' }, { apeiron: 'Bare/Apeiron', artifacts: '' }], default: 'tree' });
    roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
    iso = await isolateService(fx);
    await startService(iso);
    live.open();
    await setup('ingest', ['--track', NOTES_X, NOTES_ONLY], '');
  });
  after(async () => {
    live.close();
    rmSync(installed.dir, { recursive: true, force: true });
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  // ---------------------------------------------------------------- the sweep (commands/ingest.test.ts)
  check('a sweep of unchanged files ingests none and rebuilds the folders', [], { mustSucceed: true, stdoutHas: NOTHING });
  check('a sweep with every flag', ['--force', '--no-prompt', '--flush', '--reload', '--track'], { mustSucceed: true });
  check('a sweep with the flags in another order', ['--reload', '--track', '--flush', '--no-prompt', '--force'], { mustSucceed: true });
  check('a sweep with a flush', ['--flush'], { mustSucceed: true });
  check('a sweep with a reload', ['--reload'], { mustSucceed: true });
  check('a sweep with a track', ['--track'], { mustSucceed: true, stdoutHas: /^\[aperas ingest\] Tracked 0 artifact\(s\), skipped \d+ unchanged, 0 renamed, 0 removed\.$/m });
  check('a sweep with a force', ['--force'], { mustSucceed: true });
  check('a sweep with a no-prompt', ['--no-prompt'], { mustSucceed: true });
  check('an edited file is invisible to a sweep without a track', [], { prep: edit(A_FILE, EDITED_A), mustSucceed: true, stdoutHas: NOTHING });
  check('an edited file is ingested by a sweep with a track, and its reconciliation is told', ['--track'], { prep: edit(A_FILE, EDITED_A), mustSucceed: true, stdoutHas: /Ingested 'proj_demo\/a\.md' fractal tree \(\d+ blocks\) \(reconciled: \d+ matched, \d+ moved, 1 changed, 0 added, 0 removed\)\./ });
  check('a file tracked and not ingested is ingested by a sweep without a track', [], { prep: both(edit(A_FILE, EDITED_A), tracked()), mustSucceed: true, stdoutHas: /Ingested 'proj_demo\/a\.md'/ });
  check('an edited file with a section added', ['--track'], { prep: edit(A_FILE, ADDS_SECTION), mustSucceed: true, stdoutHas: /1 added/ });
  check('an edited file with the sections reordered', ['--track'], { prep: edit(A_FILE, REORDERED), mustSucceed: true });
  check('three edited files, one sweep', ['--track'], { prep: both(edit(A_FILE, EDITED_A), edit(B_FILE, '# B\n\nB text, edited.\n'), edit('artifacts/cmd_demo/beta.md', '# Beta\n\nBeta intro, edited.\n\n## Beta Section\n\nBeta section text.\n\n## Other\n\nOther text.\n')), mustSucceed: true });
  check('a sweep of unchanged files after a forced one has nothing to do', [], { prep: async () => { await setup('ingest', ['--track', '--force'], ''); }, mustSucceed: true, stdoutHas: NOTHING });
  check('a new file is told as not tracked by a sweep without a track', [], { prep: writeNew, mustSucceed: true, stderrHas: /^\[aperas ingest\] 'proj_demo\/new\.md' is not tracked yet — skipping \(run aperas track, or pass --track, or pass it directly to aperas ingest\)\.$/m });
  check('a new file is tracked and ingested by a sweep with a track', ['--track'], { prep: writeNew, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)[^\n]*\n\[aperas ingest\] Ingested 'proj_demo\/new\.md'/ });
  check('a new file in each graph, a sweep with a track', ['--track'], { prep: both(writeNew, writeNewNotes), mustSucceed: true, stdoutHas: /Tracked 2 artifact\(s\)/ });
  check('a new file in each graph, a sweep without a track names both as not tracked', [], { prep: both(writeNew, writeNewNotes), mustSucceed: true, stderrHas: /'proj_demo\/new\.md'[^\n]*\n\[aperas ingest\] 'aperas:\/\/notes\.kg\/design\/new\.md' is not tracked yet/ });
  check('an edit in the other graph, a sweep with a track', ['--track'], { prep: edit(NOTES_X_FILE, '# Intro\n\nEdited in notes.kg.\n\n## Part\n\nPart text.\n'), mustSucceed: true, stdoutHas: /Ingested 'design\/x\.md'/ });
  check('an edit in each graph, a sweep with a track: the graphs in order', ['--track'], { prep: both(edit(A_FILE, EDITED_A), edit(NOTES_X_FILE, '# Intro\n\nEdited in notes.kg.\n\n## Part\n\nPart text.\n')), mustSucceed: true, stdoutHas: /Ingested 'proj_demo\/a\.md'[\s\S]*Ingested 'design\/x\.md'/ });
  check('an edit in the other graph, tracked and not ingested, a sweep', [], { prep: both(edit(NOTES_X_FILE, '# Intro\n\nEdited in notes.kg.\n'), tracked(NOTES_X)), mustSucceed: true });
  check('a file of the threads graph is no part of a sweep', ['--track'], { prep: writeNewThread, mustSucceed: true, stdoutLacks: /n\.md/ });

  // ---------------------------------------------------------------- the paths, in the default graph
  check('a path given: an unchanged one is not ingested', [A], { mustSucceed: true, stdoutHas: NOTHING });
  check('a path given with the flags', [A, '--flush', '--reload', '--force', '--no-prompt', '--track'], { mustSucceed: true });
  check('the flags before the path', ['--flush', '--reload', '--track', A], { mustSucceed: true });
  check('an edited file by its path, tracked first', [A, '--track'], { prep: edit(A_FILE, EDITED_A), mustSucceed: true, stdoutHas: /1 changed/ });
  check('an edited file by its path, with no track: the file on disk is not read again', [A], { prep: edit(A_FILE, EDITED_A), mustSucceed: true });
  check('an edited file by its path, tracked before', [A], { prep: both(edit(A_FILE, EDITED_A), tracked(A)), mustSucceed: true, stdoutHas: /Ingested 'proj_demo\/a\.md'/ });
  check('several paths', [A, B, 'cmd_demo/beta.md', '--track'], { prep: edit(B_FILE, '# B\n\nB text, edited.\n'), mustSucceed: true });
  check('the same path twice', [A, A, '--track'], { prep: edit(A_FILE, EDITED_A), mustSucceed: true });
  check('a new file is tracked and ingested by its path', [NEW], { prep: writeNew, mustSucceed: true, stdoutHas: /Ingested 'proj_demo\/new\.md' fractal tree \(\d+ blocks\)\./ });
  check('a new file by its path, with a track', [NEW, '--track'], { prep: writeNew, mustSucceed: true, stdoutHas: /Tracked 1 artifact\(s\)/ });
  check('a new file by its path, with a flush', [NEW, '--flush'], { prep: writeNew, mustSucceed: true });
  check('a new file by its path, twice', [NEW], { prep: both(writeNew, async () => { await setup('ingest', [NEW], ''); }), mustSucceed: true, stdoutHas: NOTHING });
  check('a new file in a new folder, the folder is made', ['proj_demo/deeper/more/z.md'], { prep: edit('artifacts/proj_demo/deeper/more/z.md', '# Z\n\nZ text.\n'), mustSucceed: true });
  check('a new file at the root of the files folder', ['top.md'], { prep: edit('artifacts/top.md', '# Top\n\nTop text.\n'), mustSucceed: true });
  check('two new files, one call', [NEW, 'proj_demo/two.md'], { prep: both(writeNew, edit('artifacts/proj_demo/two.md', '# Two\n\nTwo text.\n')), mustSucceed: true });
  check('a directory is expanded to every file under it', ['proj_demo'], { prep: writeNew, mustSucceed: true });
  check('a directory with the slash after it', ['proj_demo/'], { prep: writeNew, mustSucceed: true });
  check('a directory, with a track', ['proj_demo', '--track'], { prep: both(writeNew, edit(A_FILE, EDITED_A)), mustSucceed: true });
  check('the files folder, by a dot', ['.'], { prep: writeNew, mustSucceed: true });
  check('the files folder, by a dot, with a track', ['.', '--track'], { prep: both(writeNew, edit(A_FILE, EDITED_A)), mustSucceed: true });
  check('a README given as a path is reported and not ingested', ['proj_demo/README.md'], { mustSucceed: true, stderrHas: /^\[aperas ingest\] 'proj_demo\/README\.md' is a README — it's absorbed into its FolderNode, not tracked as an ordinary artifact\. Skipping\.$/m });
  check('a README and a file', ['proj_demo/README.md', A, '--track'], { prep: edit(A_FILE, EDITED_A), mustSucceed: true });
  check('a README alone, with a track', ['proj_demo/README.md', '--track'], { mustSucceed: true });
  check('a README edited, given as a path, the folder takes its blocks', ['proj_demo/README.md', '--track'], { prep: edit('artifacts/proj_demo/README.md', '---\ndescription: A folder, edited\n---\n\n# Proj demo\n\nFolder readme body, edited.\n'), mustSucceed: true });
  check('a README edited, a sweep', ['--track'], { prep: edit('artifacts/proj_demo/README.md', '---\ndescription: A folder, edited\n---\n\n# Proj demo\n\nFolder readme body, edited.\n'), mustSucceed: true });
  check('a README that is new, a sweep', ['--track'], { prep: edit('artifacts/proj_demo/sub/README.md', '---\ndescription: A sub folder\n---\n\n# Sub\n\nSub body.\n'), mustSucceed: true });
  check('a path that is nothing', ['proj_demo/nothing.md'], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  check('a path that is nothing, with a track', ['proj_demo/nothing.md', '--track'], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  check('a path that is nothing, after a good one', [A, 'proj_demo/nothing.md'], { prep: edit(A_FILE, EDITED_A), mustRefuse: true });
  check('a path with a segment that is not a name', ['..'], { mustRefuse: true });
  check('a path that goes up out of the files folder', ['proj_demo/../../x.md'], {});
  check('an empty path', [''], {});
  check('a name that is a flag', ['--nothing'], {});
  check('a file tracked and gone from disk, by its path: the failure is named and the rest goes on', [B, A], { prep: both(edit(B_FILE, '# B\n\nB text, edited.\n'), edit(A_FILE, EDITED_A), tracked(B, A), gone(B_FILE)), mustSucceed: true, stderrHas: /^\[aperas ingest\] 'proj_demo\/b\.md' failed to ingest — ENOENT: no such file or directory, open/m });
  check('a file tracked and gone from disk, alone', [B], { prep: both(edit(B_FILE, '# B\n\nB text, edited.\n'), tracked(B), gone(B_FILE)), stderrHas: /failed to ingest/ });
  check('a file tracked and gone from disk, unchanged since its ingestion: nothing to read', [B], { prep: gone(B_FILE), mustSucceed: true, stdoutHas: NOTHING });
  check('a node named by its id', ['$betaArt'], {});
  check('a node named by an address by id', ['aperas://id/$betaArt'], {});
  check('a node named by an id that is nothing', ['BlockNode:00ZZZZZZZZZZZ'], {});
  check('a path of the default graph by its address', ['aperas://tree/proj_demo/a.md', '--track'], { prep: edit(A_FILE, EDITED_A), mustSucceed: true });
  check('a new file by the address of the default graph', ['aperas://tree/proj_demo/new.md'], { prep: writeNew, mustSucceed: true });

  // ---------------------------------------------------------------- what an ingest holds back (a block lost, a folder gone, a file gone), and the answer that decides
  const lose = { prep: edit(A_FILE, LOSES_SECTION) };
  check('a block lost, the input closed: held back, listed, nothing removed', [A, '--track'], { ...lose, stdin: '', mustSucceed: true, stdoutHas: /\n\[aperas ingest\] The following would be permanently removed:\n {2}'proj_demo\/a\.md':\n {4}- \[[^\]]+\] [^\n]*\n\nAre you sure you want to remove these\? \[yes\/NO\]: \[aperas ingest\] Skipped — nothing was removed\. Re-run with --force, or answer yes, to apply\.\n/ });
  check('a block lost, yes', [A, '--track'], { ...lose, stdin: 'yes\n', mustSucceed: true, stdoutHas: /1 removed\)\./ });
  check('a block lost, y', [A, '--track'], { ...lose, stdin: 'y\n', mustSucceed: true });
  check('a block lost, YES in capitals', [A, '--track'], { ...lose, stdin: 'YES\n', mustSucceed: true });
  check('a block lost, an answer with spaces around it', [A, '--track'], { ...lose, stdin: '  Yes \n', mustSucceed: true });
  check('a block lost, yes with no newline', [A, '--track'], { ...lose, stdin: 'yes', mustSucceed: true });
  check('a block lost, yes and a carriage return and a line feed', [A, '--track'], { ...lose, stdin: 'yes\r\n', mustSucceed: true });
  check('a block lost, yes and a lone carriage return', [A, '--track'], { ...lose, stdin: 'yes\rno\n', mustSucceed: true });
  check('a block lost, more lines after the answer', [A, '--track'], { ...lose, stdin: 'y\nignored\nlines\n', mustSucceed: true });
  check('a block lost, no', [A, '--track'], { ...lose, stdin: 'no\n', mustSucceed: true, stdoutHas: /Skipped/ });
  check('a block lost, n', [A, '--track'], { ...lose, stdin: 'n\n', mustSucceed: true });
  check('a block lost, an empty line', [A, '--track'], { ...lose, stdin: '\n', mustSucceed: true });
  check('a block lost, an empty line and then yes', [A, '--track'], { ...lose, stdin: '\nyes\n', mustSucceed: true });
  check('a block lost, something else', [A, '--track'], { ...lose, stdin: 'maybe\n', mustSucceed: true });
  check('a block lost, yes and more words', [A, '--track'], { ...lose, stdin: 'yes please\n', mustSucceed: true });
  check('a block lost, an answer that is not text', [A, '--track'], { ...lose, stdin: 'ÿþ\n', mustSucceed: true });
  check('a block lost, yes, flushed', [A, '--track', '--flush'], { ...lose, stdin: 'yes\n', mustSucceed: true });
  check('a block lost, yes, reloaded', [A, '--track', '--reload'], { ...lose, stdin: 'yes\n', mustSucceed: true });
  check('a block lost, no, flushed and reloaded', [A, '--track', '--flush', '--reload'], { ...lose, stdin: 'no\n', mustSucceed: true });
  check('a block lost with --no-prompt holds it back and never reads the input', [A, '--track', '--no-prompt'], { ...lose, stdin: 'yes\n', mustSucceed: true, stdoutHas: /permanently removed:\n[\s\S]*\n\[aperas ingest\] Skipped/, stdoutLacks: /Are you sure/ });
  check('a block lost with --force removes it, no prompt', [A, '--track', '--force'], { ...lose, stdin: '', mustSucceed: true, stdoutHas: /1 removed\)\./, stdoutLacks: /Are you sure/ });
  check('a block lost with --force and --no-prompt: the force wins', [A, '--track', '--force', '--no-prompt'], { ...lose, mustSucceed: true });
  check('a forced ingest, flushed and reloaded', [A, '--track', '--force', '--flush', '--reload'], { ...lose, mustSucceed: true });
  check('a block lost, found by a sweep with a track, yes', ['--track'], { ...lose, stdin: 'yes\n', mustSucceed: true });
  check('a block lost, found by a sweep with a track, no', ['--track'], { ...lose, stdin: 'no\n', mustSucceed: true });
  check('a block lost, found by a sweep with a track, forced', ['--track', '--force'], { ...lose, mustSucceed: true });
  check('a block lost, tracked before, found by a sweep without a track', [], { prep: both(edit(A_FILE, LOSES_SECTION), tracked(A)), stdin: 'yes\n', mustSucceed: true });
  check('a block lost, after the removal is applied there is nothing left to hold back', [A, '--track'], { prep: both(edit(A_FILE, LOSES_SECTION), async () => { await setup('ingest', [A, '--track', '--force'], ''); }), mustSucceed: true, stdoutLacks: /permanently removed/ });
  check('a block lost in each graph: one list, the graphs in order', ['--track'], { prep: both(edit(A_FILE, LOSES_SECTION), edit(NOTES_X_FILE, '# Intro\n\nHello from notes.kg.\n')), stdin: 'no\n', mustSucceed: true, stdoutHas: /'proj_demo\/a\.md':[\s\S]*'design\/x\.md':/ });
  check('a block lost in each graph, yes', ['--track'], { prep: both(edit(A_FILE, LOSES_SECTION), edit(NOTES_X_FILE, '# Intro\n\nHello from notes.kg.\n')), stdin: 'yes\n', mustSucceed: true });
  check('a block lost in each graph, by their paths, yes', [A, NOTES_X, '--track'], { prep: both(edit(A_FILE, LOSES_SECTION), edit(NOTES_X_FILE, '# Intro\n\nHello from notes.kg.\n')), stdin: 'yes\n', mustSucceed: true });
  check('a block lost in each graph, forced', ['--track', '--force'], { prep: both(edit(A_FILE, LOSES_SECTION), edit(NOTES_X_FILE, '# Intro\n\nHello from notes.kg.\n')), mustSucceed: true });
  check('fifteen blocks lost: the list shows ten and counts the rest', [BIG, '--track'], { prep: edit(BIG_FILE, '# Big\n\nBig text.\n'), stdin: 'no\n', mustSucceed: true, stdoutHas: /\n {4}\.\.\.and \d+ more\n/ });
  check('fifteen blocks lost, yes', [BIG, '--track'], { prep: edit(BIG_FILE, '# Big\n\nBig text.\n'), stdin: 'yes\n', mustSucceed: true });
  check('five blocks lost: the whole list is shown', [BIG, '--track'], { prep: edit(BIG_FILE, `# Big\n\nBig text.\n\n${SECTIONS(10)}`), stdin: 'no\n', mustSucceed: true, stdoutLacks: /more\n/ });
  check('a block lost and a block added in one edit', [A, '--track'], { prep: edit(A_FILE, '# A\n\nA text.\n\n## Another\n\nAnother section.\n'), stdin: 'yes\n', mustSucceed: true });
  check('a block lost in two files, one prompt, the files in order', [A, BIG, '--track'], { prep: both(edit(A_FILE, LOSES_SECTION), edit(BIG_FILE, `# Big\n\nBig text.\n\n${SECTIONS(3)}`)), stdin: 'yes\n', mustSucceed: true });
  check('a block lost and an edit that loses none, in one call', [A, B, '--track'], { prep: both(edit(A_FILE, LOSES_SECTION), edit(B_FILE, '# B\n\nB text, edited.\n')), stdin: 'no\n', mustSucceed: true, stdoutHas: /Skipped[\s\S]*Ingested 'proj_demo\/b\.md'/ });
  // a folder that is gone
  check('a folder gone from disk, input closed: listed as a folder and held back', [], { prep: gone('artifacts/old_dir'), stdin: '', mustSucceed: true, stdoutHas: /permanently removed:\n[\s\S]*'old_dir' \(folder\)\n/ });
  check('a folder gone from disk, yes', [], { prep: gone('artifacts/old_dir'), stdin: 'yes\n', mustSucceed: true });
  check('a folder gone from disk, no', [], { prep: gone('artifacts/old_dir'), stdin: 'no\n', mustSucceed: true });
  check('a folder gone from disk, forced', ['--force'], { prep: gone('artifacts/old_dir'), mustSucceed: true });
  check('a folder gone from disk, no prompt', ['--no-prompt'], { prep: gone('artifacts/old_dir'), mustSucceed: true });
  check('a folder gone from disk, a path of another folder', [A], { prep: gone('artifacts/old_dir'), stdin: 'yes\n', mustSucceed: true });
  check('a folder gone from disk, with a track: the files are told first', ['--track'], { prep: gone('artifacts/old_dir'), stdin: 'no\n', mustSucceed: true, stdoutHas: /'old_dir\/o\.md'/ });
  check('a folder renamed on disk', ['--track'], { prep: moved('artifacts/old_dir', 'artifacts/new_dir'), stdin: 'yes\n', mustSucceed: true });
  check('a folder gone and a block lost, one list: the blocks, the folder', ['--track'], { prep: both(gone('artifacts/old_dir'), edit(A_FILE, LOSES_SECTION)), stdin: 'no\n', mustSucceed: true, stdoutHas: /'proj_demo\/a\.md':[\s\S]*\(folder\)/ });
  check('a folder gone in the other graph, with its address', ['--track'], { prep: both(edit('Notes/artifacts/dir2/w.md', '# W\n\nW text.\n'), async () => { await setup('ingest', ['--track', `aperas://${NOTES}/dir2/w.md`], ''); }, gone('Notes/artifacts/dir2')), stdin: 'no\n', mustSucceed: true, stdoutHas: /'aperas:\/\/notes\.kg\/dir2' \(folder\)/ });
  // a file gone from disk (the tracking holds the removal back, and the second call of an answer of yes does not track again)
  check('a file gone from disk, a sweep with a track lists it as untracked from disk', ['--track'], { prep: gone(B_FILE), stdin: '', mustSucceed: true, stdoutHas: /'proj_demo\/b\.md' \(untracked from disk\)\n/ });
  check('a file gone from disk, a sweep with a track, yes', ['--track'], { prep: gone(B_FILE), stdin: 'yes\n', mustSucceed: true });
  check('a file gone from disk, a sweep with a track, no', ['--track'], { prep: gone(B_FILE), stdin: 'no\n', mustSucceed: true });
  check('a file gone from disk, a sweep with a track, forced', ['--track', '--force'], { prep: gone(B_FILE), mustSucceed: true });
  check('a file gone from disk, a sweep with a track, no prompt', ['--track', '--no-prompt'], { prep: gone(B_FILE), mustSucceed: true });
  check('a file gone from disk, a sweep without a track: nothing is said', [], { prep: gone(B_FILE), mustSucceed: true });
  check('a file gone from disk and a block lost, all three lists', ['--track'], { prep: both(gone(B_FILE), gone('artifacts/old_dir'), edit(A_FILE, LOSES_SECTION)), stdin: 'no\n', mustSucceed: true });
  check('a file gone from disk and a block lost, yes', ['--track'], { prep: both(gone(B_FILE), gone('artifacts/old_dir'), edit(A_FILE, LOSES_SECTION)), stdin: 'yes\n', mustSucceed: true });
  check('a file gone from each graph, one list', ['--track'], { prep: both(gone(B_FILE), gone(NOTES_ONLY_FILE)), stdin: 'no\n', mustSucceed: true, stdoutHas: /'proj_demo\/b\.md' \(untracked from disk\)\n {2}'aperas:\/\/notes\.kg\/design\/only\.md' \(untracked from disk\)\n/ });
  check('a file gone from each graph, yes', ['--track'], { prep: both(gone(B_FILE), gone(NOTES_ONLY_FILE)), stdin: 'yes\n', mustSucceed: true });
  check('a path of a file that is gone, with a track', [B, '--track'], { prep: gone(B_FILE), mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  // a file renamed
  check('a file renamed on disk, a sweep with a track: the node follows the file', ['--track'], { prep: moved(B_FILE, 'artifacts/proj_demo/b2.md'), mustSucceed: true, stdoutHas: /1 renamed, 0 removed/ });
  check('a file renamed on disk, a sweep with a track, forced', ['--track', '--force'], { prep: moved(B_FILE, 'artifacts/proj_demo/b2.md'), mustSucceed: true });
  check('a file renamed on disk, by the new path', ['proj_demo/b2.md', '--track'], { prep: moved(B_FILE, 'artifacts/proj_demo/b2.md'), mustSucceed: true });
  check('a file renamed and edited', ['--track'], { prep: both(moved(B_FILE, 'artifacts/proj_demo/b2.md'), edit('artifacts/proj_demo/b2.md', '# B\n\nB text, other.\n')), stdin: 'yes\n', mustSucceed: true });
  check('a file renamed into another folder', ['--track'], { prep: moved(B_FILE, 'artifacts/old_dir/b.md'), mustSucceed: true });
  check('a file renamed in the other graph', ['--track'], { prep: moved(NOTES_ONLY_FILE, 'Notes/artifacts/design/only2.md'), mustSucceed: true, stdoutHas: /1 renamed/ });
  check('a file renamed in each graph', ['--track'], { prep: both(moved(B_FILE, 'artifacts/proj_demo/b2.md'), moved(NOTES_ONLY_FILE, 'Notes/artifacts/design/only2.md')), mustSucceed: true, stdoutHas: /2 renamed/ });
  check('a path reused after a removal is a new artifact', [B, '--track', '--force'], { prep: async () => { await setup('track', ['--force']); rmSync(file(B_FILE)); await setup('track', ['--force']); writeFileSync(file(B_FILE), '# B again\n\nA new text for the reused path.\n'); }, mustSucceed: true });

  // ---------------------------------------------------------------- links, anchors, folders (ingest/linkConversion.test.ts, ingest/givenIds.test.ts, mirror/alias.test.ts)
  const LINKS = edit('artifacts/proj_demo/lk.md', '# Lk\n\nTo [a]([[proj_demo/a.md]]), to [b]([[proj_demo/later.md]]) and to [beta]([[cmd_demo/beta.md]]).\n');
  check('a file with links: resolved and dangling are counted', ['proj_demo/lk.md'], { prep: LINKS, mustSucceed: true, stdoutHas: /Links: \d+ resolved, \d+ dangling, \d+ changed\./ });
  check('a file with links, a sweep', ['--track'], { prep: LINKS, mustSucceed: true });
  // a link to an id that a file of the same run gives: set aside while the file is written, stored by the retry at the end of the run (ingest/givenIds.test.ts)
  const TARGET = `BlockNode:${generateNodeId()}`;
  const NOBODY = `BlockNode:${generateNodeId()}`;
  const anchor = (id: string): string => `<a name='id/${id}' class='aperas-anchor aperas-id'></a>`;
  const LINK_A = edit('artifacts/proj_demo/link-a.md', `# A\n\nSee [there](aperas://id/${TARGET}) and [nowhere](aperas://id/${NOBODY}).\n`);
  const LINK_B = edit('artifacts/proj_demo/link-b.md', `# B\n\n- There: ${anchor(TARGET)} the target.\n`);
  const LINK_B_NOTES = edit(NOTES_NEW_FILE, `# B\n\n- There: ${anchor(TARGET)} the target.\n`);
  check('a link to an id that another file of the run gives is stored by the retry at the end', ['proj_demo/link-a.md', 'proj_demo/link-b.md'], { prep: both(LINK_A, LINK_B), mustSucceed: true, stdoutHas: /Re-resolved links in 1 artifact\(s\) whose own text didn't change but a target they reference just did: proj_demo\/link-a\.md\./ });
  check('the same, found by a sweep with a track', ['--track'], { prep: both(LINK_A, LINK_B), mustSucceed: true, stdoutHas: /Re-resolved links in 1 artifact/ });
  check('the same, the files in the other order', ['proj_demo/link-b.md', 'proj_demo/link-a.md'], { prep: both(LINK_A, LINK_B), mustSucceed: true });
  check('the same, the target in the other graph, by paths of both', ['proj_demo/link-a.md', NOTES_NEW], { prep: both(LINK_A, LINK_B_NOTES), mustSucceed: true });
  check('the same, the target in the other graph, a sweep with a track', ['--track'], { prep: both(LINK_A, LINK_B_NOTES), mustSucceed: true });
  check('the same, the target in the default graph and the link in the other graph, a sweep with a track', ['--track'], { prep: both(edit(NOTES_NEW_FILE, `# A\n\nSee [there](aperas://id/${TARGET}).\n`), LINK_B), mustSucceed: true });
  check('a dangling link of the threads graph is re-resolved with the default graph', ['--track'], { prep: both(edit(THREAD_FILE, `# T\n\n- a [l](aperas://id/${TARGET})\n`), async () => { await setup('ingest', ['--track', '--force', '.threads/t.md'], ''); }, LINK_B), mustSucceed: true });
  check('a dangling link of the other graph, re-resolved by a path of that graph', [`aperas://${NOTES}/design/later.md`], { prep: both(edit(NOTES_X_FILE, '# Intro\n\nTo [l]([[design/later.md]]).\n'), async () => { await setup('ingest', ['--track', '--force', NOTES_X], ''); }, edit('Notes/artifacts/design/later.md', '# Later\n\nLater text.\n')), mustSucceed: true });
  check('a link from the default graph to a new file of the other graph, a sweep', ['--track'], { prep: both(edit('artifacts/proj_demo/xl.md', `# Xl\n\nTo [n]([[aperas://${NOTES}/design/new.md]]).\n`), writeNewNotes), mustSucceed: true });
  check('a link from the other graph to a new file of the default graph, a sweep', ['--track'], { prep: both(edit(NOTES_X_FILE, '# Intro\n\nTo [n]([[aperas://tree/proj_demo/new.md]]).\n'), writeNew), mustSucceed: true });
  check('an anchor that names a block it does not keep: told for the file', ['proj_demo/anc.md'], { prep: edit('artifacts/proj_demo/anc.md', `# Anc <a name='id/$betaSec' class='aperas-anchor aperas-id'></a>\n\nAnc text.\n`), mustSucceed: true, stdoutHas: /The anchor of '[^']*' \[[a-z]+\] names BlockNode:[0-9A-Z]+, which it does not keep: / });
  check('an anchor that names a block it does not keep, a sweep with a track', ['--track'], { prep: edit('artifacts/proj_demo/anc.md', `# Anc <a name='id/$betaSec' class='aperas-anchor aperas-id'></a>\n\nAnc text.\n`), mustSucceed: true });
  check('an anchor that names a block of another document in the folder step', ['--track'], { prep: edit('artifacts/proj_demo/README.md', `---\ndescription: A folder\n---\n\n# Proj demo <a name='id/$betaSec' class='aperas-anchor aperas-id'></a>\n\nFolder readme body.\n`), mustSucceed: true });
  check('an anchor that names a block of the same file is kept', ['proj_demo/anc2.md'], { prep: edit('artifacts/proj_demo/anc2.md', `# Anc2 <a name='id/BlockNode:00ANCHOR2AAA' class='aperas-anchor aperas-id'></a>\n\nAnc2 text.\n`), mustSucceed: true });
  check('front matter edited: ingested again', ['proj_demo/fm.md', '--track'], { prep: edit('artifacts/proj_demo/fm.md', '---\ntitle: Fm\n---\n\n# Fm\n\nFm text.\n'), mustSucceed: true });
  check('front matter edited after the first ingest', ['proj_demo/fm.md', '--track'], { prep: both(edit('artifacts/proj_demo/fm.md', '---\ntitle: Fm\n---\n\n# Fm\n\nFm text.\n'), async () => { await setup('ingest', ['proj_demo/fm.md'], ''); }, edit('artifacts/proj_demo/fm.md', '---\ntitle: Fm2\n---\n\n# Fm\n\nFm text.\n')), mustSucceed: true });
  check('a file with an empty text', ['proj_demo/empty.md'], { prep: edit('artifacts/proj_demo/empty.md', ''), mustSucceed: true });
  check('a file with a heading only', ['proj_demo/h.md'], { prep: edit('artifacts/proj_demo/h.md', '# H\n'), mustSucceed: true });
  check('a file of the folder step: a new folder with a README and a file', ['--track'], { prep: both(edit('artifacts/fresh/README.md', '---\ndescription: Fresh\n---\n\n# Fresh\n\nFresh.\n'), edit('artifacts/fresh/f.md', '# F\n\nF text.\n')), mustSucceed: true });
  check('a file of a folder that has a README, a path', ['fresh/f.md'], { prep: both(edit('artifacts/fresh/README.md', '---\ndescription: Fresh\n---\n\n# Fresh\n\nFresh.\n'), edit('artifacts/fresh/f.md', '# F\n\nF text.\n')), mustSucceed: true });

  // ---------------------------------------------------------------- the graphs: addresses, the threads graph, a graph with no files folder
  check('a path of another graph, unchanged', [NOTES_X], { mustSucceed: true, stdoutHas: NOTHING });
  check('a new file of another graph is tracked and ingested by its address', [NOTES_NEW], { prep: writeNewNotes, mustSucceed: true, stdoutHas: /Ingested 'design\/new\.md'/ });
  check('a new file of another graph, with a track', [NOTES_NEW, '--track'], { prep: writeNewNotes, mustSucceed: true });
  check('an edited file of another graph, with a track', [NOTES_X, '--track'], { prep: edit(NOTES_X_FILE, '# Intro\n\nEdited.\n\n## Part\n\nPart text.\n'), mustSucceed: true });
  check('a directory of another graph', [`aperas://${NOTES}/design`], { prep: writeNewNotes, mustSucceed: true });
  check('the root of another graph', [`aperas://${NOTES}/.`], { prep: writeNewNotes, mustSucceed: true });
  check('the address of a graph with nothing after it', [`aperas://${NOTES}`], { prep: writeNewNotes, mustSucceed: true });
  check('a plain path is the default graph\'s, whatever the other graph has under it', ['design/x.md'], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  check('a path of the other graph that is nothing', [`aperas://${NOTES}/design/nothing.md`], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  check('paths of two graphs in one call', [NEW, NOTES_NEW], { prep: both(writeNew, writeNewNotes), mustSucceed: true });
  check('paths of two graphs, the graphs interleaved', [NEW, NOTES_NEW, A, NOTES_X, '--track'], { prep: both(writeNew, writeNewNotes, edit(A_FILE, EDITED_A)), mustSucceed: true });
  check('paths of two graphs and a thread document', [NEW, NOTES_NEW, '.threads/n.md'], { prep: both(writeNew, writeNewNotes, writeNewThread), mustSucceed: true });
  check('paths of two graphs, a block lost in each, yes', [A, NOTES_X, '--track'], { prep: both(edit(A_FILE, LOSES_SECTION), edit(NOTES_X_FILE, '# Intro\n\nHello.\n')), stdin: 'yes\n', mustSucceed: true });
  check('the READMEs of the graphs, reported in the order of the paths', [`aperas://${NOTES}/design/README.md`, 'proj_demo/README.md', '.threads/README.md', A], { prep: edit('Notes/artifacts/design/README.md', '# Design\n\nA readme.\n'), mustSucceed: true });
  check('a graph with no files folder is refused', [`aperas://${BARE}/x.md`], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: ingesting aperas:\/\/bare\.kg\/x\.md is refused: the graph "bare\.kg" \(<root>\/Bare\/Apeiron\) has no artifacts directory/ });
  check('a graph with no files folder is refused after a reload and a flush', [`aperas://${BARE}/x.md`, '--reload', '--flush'], { mustRefuse: true });
  check('a graph with no files folder, after a path that is good: nothing is ingested', [NEW, `aperas://${BARE}/x.md`], { prep: writeNew, mustRefuse: true });
  check('the graph of the views holds no paths', ['aperas://views.scratch.test/x.md'], { mustRefuse: true, stderrHas: /holds the views and has no paths/ });
  check('a thread document is unchanged', ['.threads/t.md'], { mustSucceed: true, stdoutHas: NOTHING });
  check('a thread document by its address', ['aperas://threads.scratch.test/t.md'], { mustSucceed: true });
  check('a thread document by the address of the default graph', ['aperas://tree/.threads/t.md'], { mustSucceed: true });
  check('a thread document by the alias with a dot and a slash in front', ['./.threads/t.md'], { mustSucceed: true });
  check('a thread document that is edited on disk, with a track', ['.threads/t.md', '--track'], { prep: edit(THREAD_FILE, '# T\n\nEdited.\n'), mustSucceed: true });
  check('a thread document that is edited on disk, tracked before', ['.threads/t.md'], { prep: both(edit(THREAD_FILE, '# T\n\nEdited.\n'), tracked('.threads/t.md')), mustSucceed: true });
  check('a thread document that loses a block, yes', ['.threads/t.md', '--track'], { prep: edit(THREAD_FILE, '# T\n\n- a\n'), stdin: 'yes\n', mustSucceed: true });
  check('a thread document that loses a block, no', ['.threads/t.md', '--track'], { prep: edit(THREAD_FILE, '# T\n\n- a\n'), stdin: 'no\n', mustSucceed: true });
  check('a new thread document is tracked and ingested by its path', ['.threads/n.md'], { prep: writeNewThread, mustSucceed: true });
  check('a new thread document by its address', ['aperas://threads.scratch.test/n.md', '--flush'], { prep: writeNewThread, mustSucceed: true });
  check('the threads graph by its alias alone', ['.threads'], { prep: writeNewThread, mustSucceed: true });
  check('a thread document that is nothing', ['.threads/nothing.md'], { mustRefuse: true, stderrHas: /ENOENT: no such file or directory, open/ });
  check('a thread document and a document of each other graph', ['.threads/n.md', NEW, NOTES_NEW], { prep: both(writeNewThread, writeNew, writeNewNotes), mustSucceed: true });
  check('a thread document first and a rename of the default graph', ['.threads/t.md', 'proj_demo/b2.md', '--track'], { prep: moved(B_FILE, 'artifacts/proj_demo/b2.md'), mustSucceed: true });
  check('a thread document with a track, and the README of its graph', ['.threads/t.md', '.threads/README.md', '--track'], { mustSucceed: true });
});
