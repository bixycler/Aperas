// The client's `insert`, `update`, `fold`, `zoom` and `profile` against the Node CLI, both run live on the same state of a scratch service, in the cases of Node's own tests (`commands/insert.test.ts`, `commands/update.test.ts`, `commands/views.test.ts`,
// `service/cliText.test.ts`): the text on standard input (a list, escapes, links, a heading with an anchor), the anchors (`--after`, `--before`, `--base`), the moves and the promotions, the refusals, the usage lines, and the views and profiles the other four make.
// A write cannot be run twice, so each case runs on a state that is put back between the two runs (`support/liveCompare.ts`). An insert makes ids from the clock, so a case that inserts replaces the ids that the state before did not hold with `<new id n>` (`newIds`),
// and compares what the graph says after the call (`tree` of the artifact, and `show` of what the call changed) as well as what it prints. The paths of the scratch directory and the times are replaced. A scratch service only.
import { describe, test, before, after } from 'node:test';
import { realpathSync, rmSync } from 'node:fs';
import { buildClientBinary, cargoTools, installClient, liveHarness, type LiveCase } from '../support/liveCompare.ts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import assert from 'node:assert/strict';

const { hasCargo } = await cargoTools();
const THREAD_CAP = 3;

describe('insert, update, fold, zoom and profile: the client and the Node CLI, run live on one state', { skip: !hasCargo() && 'no cargo on this machine' }, () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let c: Corpus;
  let roots: string[] = [];
  /** The ids the last insert printed, in order: `$createdA` and `$createdB` in an argument are its first and second. */
  let created: string[] = [];

  const normal = (text: string): string => {
    let out = text;
    for (const root of roots) out = out.split(root).join('<root>');
    // The id of a profile or a view that a call made is the clock's: the two runs of a case make two.
    return out.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>').replace(/\b(Profile|TreeView):[0-9A-Z]{13}\b/g, '$1:<id>');
  };
  const remember = (stdout: string): void => {
    const ids = [...stdout.matchAll(/^aperas:\/\/id\/(BlockNode:[0-9A-Z]{13})  /gm)].map((m) => m[1]!);
    if (ids.length > 0) created = ids;
  };
  const fill = (text: string): string => text.replace(/\$([A-Za-z]+)/g, (_, key: string) => {
    if (key === 'createdA' || key === 'createdB') {
      const made = created[key === 'createdA' ? 0 : 1];
      if (made === undefined) throw new Error(`no insert has made ${key} yet`);
      return made;
    }
    const id = (c as unknown as Record<string, string>)[key];
    if (id === undefined) throw new Error(`the corpus has no '${key}'`);
    return id;
  });

  let installed: { dir: string; binary: string };
  const live = liveHarness({ root: () => fx.root, binary: () => installed.binary, normal, fill, remember });
  const { setup } = live;

  /** What the graph says after a call: the tree of the three artifacts the cases write (the ids of nodes made by the call masked, with `newIds`). */
  const PROBES: [string, string[]][] = [['tree', ['cmd_demo/beta.md']], ['tree', ['cmd_demo/dup.md']], ['tree', ['cmd_demo/alpha.md']], ['profile', ['list']], ['profile', ['list-view']]];
  const check = (name: string, verb: string, args: string[], options: LiveCase = {}): void => {
    test(name, () => live.compare(name, verb, args, { probes: PROBES, newIds: true, ...options }));
  };

  before(async () => {
    await buildClientBinary();
    installed = installClient();
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    ingestThreadDocument(fx, 't.md', '# T\n\n- a\n- b\n- c\n');
    dumpMirror(fx);
    roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
    live.open();
    iso = await isolateService(fx, { threadSizeCap: THREAD_CAP });
    await startService(iso);
  });
  after(async () => {
    live.close();
    rmSync(installed.dir, { recursive: true, force: true });
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  // insert: creating, with props, with escapes, at an anchor (commands/insert.test.ts)
  check('insert creates an ordered list', 'insert', ['cmd_demo/beta.md/Beta/Other'], { stdin: '1. first\n2. second\n', mustSucceed: true, stdoutHas: /\(created\)/ });
  check('insert creates text with escapes', 'insert', ['cmd_demo/beta.md/Beta/Other'], { stdin: 'He said "hi", a \\ backslash, a tab\there, <b>bold</b> & more: café, 日本語, 😀, `code`.\n', mustSucceed: true });
  check('insert creates a heading after a block', 'insert', ['cmd_demo/beta.md/Beta', '--after', 'cmd_demo/beta.md/Beta/Beta Section'], { stdin: '## Middle\n\nMiddle text.\n', mustSucceed: true });
  check('insert creates a heading before a block', 'insert', ['cmd_demo/beta.md/Beta', '--before', 'cmd_demo/beta.md/Beta/Beta Section'], { stdin: '## Early\n', mustSucceed: true });
  check('insert creates with a base', 'insert', ['--base', 'cmd_demo/beta.md', 'Beta/Other'], { stdin: '- under the base\n', mustSucceed: true });
  check('insert creates with a base after the path', 'insert', ['Beta/Other', '--base', 'cmd_demo/beta.md'], { stdin: '- under the base\n', mustSucceed: true });
  check('insert creates with links', 'insert', ['cmd_demo/alpha.md/Alpha/Alpha Sec'], { stdin: '- To [section](aperas://id/$betaSec) and [dup](aperas://id/$dup).\n', mustSucceed: true });
  check('insert creates with a link to nothing', 'insert', ['cmd_demo/alpha.md/Alpha/Alpha Sec'], { stdin: '- To [later]([[NotYetWritten]]).\n', mustSucceed: true });
  check('insert creates and flushes', 'insert', ['cmd_demo/dup.md/Dup', '--flush'], { stdin: '## Flushed\n', mustSucceed: true });
  check('insert creates and reloads first', 'insert', ['cmd_demo/dup.md/Dup', '--reload'], { stdin: '## Reloaded\n', mustSucceed: true });
  check('insert creates, reloads and flushes', 'insert', ['--reload', 'cmd_demo/dup.md/Dup', '--flush'], { stdin: '## Both\n', mustSucceed: true });
  check('insert creates a heading with an anchor', 'insert', ['cmd_demo/dup.md/Dup'], { stdin: "## Anchored <a name='dup/anchored' class='aperas-anchor aperas-tree'></a>\n\nBody.\n", mustSucceed: true });
  check('insert of text with no lead-in', 'insert', ['cmd_demo/dup.md/Dup'], { stdin: 'Plain prose, no lead-in term at all.\n', mustSucceed: true });
  check('insert a new artifact by the path of its holders', 'insert', ['cmd_demo/fresh.md/Top'], { stdin: '- one\n' });
  check('insert in a thread over its cap carries the note', 'insert', ['.threads/t.md'], { stdin: '# Four\n', mustSucceed: true, stderrHas: /THREAD SIZE/ });
  check('insert with an empty text', 'insert', ['cmd_demo/dup.md/Dup'], { stdin: '' });
  check('insert with a blank text', 'insert', ['cmd_demo/dup.md/Dup'], { stdin: '\n\n' });

  // insert: moving, promoting, refusing, the usage
  check('insert moves before a block', 'insert', ['cmd_demo/dup.md/Dup/Item-Two', '--before', 'cmd_demo/dup.md/Dup/Item-One'], { stdin: '', mustSucceed: true });
  check('insert moves after a block, and flushes', 'insert', ['cmd_demo/dup.md/Dup/Item-One', '--after', 'cmd_demo/dup.md/Dup/Item-Two', '--flush'], { stdin: '', mustSucceed: true });
  check('insert moves by ids', 'insert', ['$itemTwo', '--before', '$itemOne'], { stdin: '', mustSucceed: true });
  check('insert moves into a parent that is its own child is refused', 'insert', ['cmd_demo/dup.md/Dup', '--after', 'cmd_demo/dup.md/Dup/Item-One'], { stdin: '', mustRefuse: true });
  check('insert refuses two anchors', 'insert', ['cmd_demo/dup.md/Dup/Item-Two', '--after', '$itemOne', '--before', '$itemOne'], { stdin: '', mustRefuse: true });
  check('insert refuses a missing parent', 'insert', ['cmd_demo/nowhere.md/X'], { stdin: '- x\n', mustRefuse: true });
  check('insert refuses a missing anchor', 'insert', ['cmd_demo/dup.md/Dup', '--after', 'cmd_demo/nowhere.md/Y'], { stdin: '- x\n', mustRefuse: true });
  check('insert refuses an artifact as the anchor', 'insert', ['cmd_demo/dup.md/Dup', '--after', 'cmd_demo/beta.md'], { stdin: '- x\n', mustRefuse: true });
  check('insert with no path prints the usage', 'insert', ['--after', '$itemOne'], { stdin: '', mustRefuse: true, stderrHas: /^Usage: aperas insert/ });
  check('insert with an anchor and no value inserts at the end', 'insert', ['cmd_demo/dup.md/Dup', '--after'], { stdin: '- x\n' });
  check('insert with an empty path prints the usage', 'insert', [''], { stdin: '- x\n', mustRefuse: true });
  check('insert with a tombstone as the anchor is refused', 'insert', ['cmd_demo/dup.md/Dup', '--after', '$itemOne'], { stdin: '- x\n', prep: async () => { await setup('remove', ['$itemOne']); }, mustRefuse: true });

  // update (commands/update.test.ts)
  check('update', 'update', ['cmd_demo/beta.md/Beta/Beta Section'], { stdin: '## Beta Section\n\nBeta section, changed.\n', mustSucceed: true, stdoutHas: /^\[aperas update\] / });
  check('update the text only', 'update', ['cmd_demo/beta.md/Beta/Beta Section', '--text-only'], { stdin: 'Beta section text, changed.\n', mustSucceed: true });
  check('update by an id', 'update', ['$betaSec', '--text-only'], { stdin: 'Changed by id.\n', mustSucceed: true });
  check('update with a link', 'update', ['cmd_demo/dup.md/Dup/Item-One'], { stdin: '## Item One\n\nSee [alpha](aperas://id/$alpha).\n', mustSucceed: true });
  check('update with a base, flushed', 'update', ['--base', 'cmd_demo/dup.md', 'Dup/Item-Two', '--flush'], { stdin: '## Item Two\n\nTwo, changed.\n', mustSucceed: true });
  check('update after a reload', 'update', ['--reload', 'cmd_demo/dup.md/Dup/Item-Two'], { stdin: '## Item Two\n\nTwo, changed again.\n', mustSucceed: true });
  check('update with the same text', 'update', ['cmd_demo/dup.md/Dup/Item-One'], { stdin: '## Item One\n' });
  check('update with a longer text, which adds children', 'update', ['cmd_demo/dup.md/Dup/Item-One'], { stdin: '## Item One\n\nA.\n\n### Deep\n\nB.\n', mustSucceed: true });
  check('update in a thread over its cap carries the note', 'update', ['.threads/t.md/T'], { stdin: '# T\n\n- a\n- b\n- c\n- d\n', prep: async () => { await setup('insert', ['.threads/t.md'], '# Four\n'); } });
  check('update refuses a missing node', 'update', ['cmd_demo/nowhere.md/X'], { stdin: 'x\n', mustRefuse: true });
  check('update refuses a link to nothing', 'update', ['cmd_demo/dup.md/Dup/Item-One'], { stdin: 'See [gone](aperas://id/BlockNode:00000000000ZZ).\n', mustRefuse: true });
  check('update refuses a removed node', 'update', ['$itemOne'], { stdin: 'x\n', prep: async () => { await setup('remove', ['$itemOne']); } });
  check('update with nothing piped', 'update', ['cmd_demo/dup.md/Dup/Item-One'], { stdin: '', mustRefuse: true, accepted: {
    node: { status: 1, stderr: '[aperas] Failed: No markdown was piped to stdin — did you forget to pipe content? (e.g. `cat file.md | npm run aperas update ...`)\n' },
    client: { status: 1, stderr: '[aperas] Failed: No markdown was piped to stdin — did you forget to pipe content? (e.g. `cat file.md | aperas update ...`)\n' },
    reason: "the client's own sentence names the command as it is run (`aperas update`); Node's names the script of a checkout (`npm run aperas update`)",
  } });
  check('update with no path prints the usage', 'update', ['--text-only'], { stdin: 'x\n', mustRefuse: true, stderrHas: /^Usage: cat content\.md \| aperas update/ });
  check('update with a base and no value prints the usage', 'update', ['--base'], { stdin: 'x\n', mustRefuse: true });

  // fold and zoom (commands/views.test.ts)
  const inView = async (): Promise<void> => {
    await setup('profile', ['create', 'p1', '--name', 'One', '--kind', 'agent']);
    await setup('profile', ['create-view', 'v1', '--profile', 'p1']);
    await setup('unfold', ['$alpha', '--view', 'v1']);
    await setup('unfold', ['$alphaSec', '--view', 'v1']);
  };
  check('zoom in the default view', 'zoom', ['cmd_demo/alpha.md'], { mustSucceed: true });
  check('zoom with a flush', 'zoom', ['cmd_demo/beta.md', '--flush'], { mustSucceed: true });
  check('zoom with a reload', 'zoom', ['--reload', 'cmd_demo/alpha.md/Alpha'], { mustSucceed: true });
  check('zoom with a flush, a reload and a view that is new', 'zoom', ['--view', 'fresh', '$alpha', '--flush', '--reload']);
  check('zoom into a view', 'zoom', ['$alphaSec', '--view', 'v1'], { prep: inView, mustSucceed: true, stdoutHas: /\(view 'v1' rooted here\)/ });
  check('zoom onto a link', 'zoom', ['$alphaLinkToBeta'], { mustRefuse: true });
  check('zoom onto nothing', 'zoom', ['cmd_demo/nowhere.md'], { mustRefuse: true });
  check('zoom with a view and no value', 'zoom', ['cmd_demo/alpha.md', '--view']);
  check('zoom with no ref prints the usage', 'zoom', ['--view', 'fresh', '--flush'], { mustRefuse: true, stderrHas: /^Usage: aperas zoom/ });
  check('zoom with an empty ref prints the usage', 'zoom', [''], { mustRefuse: true });
  check('zoom onto a removed node', 'zoom', ['$itemOne'], { prep: async () => { await setup('remove', ['$itemOne']); } });
  check('fold in the default view', 'fold', ['cmd_demo/alpha.md']);
  check('fold again', 'fold', ['cmd_demo/alpha.md'], { prep: async () => { await setup('fold', ['cmd_demo/alpha.md']); } });
  check('fold with a flush', 'fold', ['cmd_demo/beta.md', '--flush']);
  check('fold with a reload', 'fold', ['--reload', 'cmd_demo/alpha.md/Alpha']);
  check('fold in a view', 'fold', ['$alphaSec', '--view', 'v1'], { prep: inView, mustSucceed: true, stdoutHas: /^\[aperas fold\] Folded / });
  check('unfold in a view, and fold the same', 'fold', ['$alpha', '--view', 'v1', '--flush', '--reload'], { prep: inView, mustSucceed: true });
  check('fold onto a link', 'fold', ['$alphaLinkToBeta']);
  check('fold of nothing', 'fold', ['cmd_demo/nowhere.md'], { mustRefuse: true });
  check('fold with a view and no value', 'fold', ['cmd_demo/alpha.md', '--view']);
  check('fold with no ref prints the usage', 'fold', ['--view', 'fresh'], { mustRefuse: true, stderrHas: /^Usage: aperas fold/ });

  // profile: the six subcommands (service/cliText.test.ts, commands/views.test.ts)
  const withProfiles = async (): Promise<void> => {
    await setup('profile', ['create', 'p1', '--name', 'Profile One', '--kind', 'agent']);
    await setup('profile', ['create', 'p2']);
    await setup('profile', ['create-view', 'v1', '--profile', 'p1']);
    await setup('profile', ['create-view', 'v2', '--profile', 'p1']);
    await setup('unfold', ['$alpha', '--view', 'v1']);
    await setup('unfold', ['$betaSec', '--view', 'v1']);
  };
  check('profile list with none yet', 'profile', ['list'], { mustSucceed: true, stdoutHas: /No profiles yet/ });
  check('profile list-view with none yet', 'profile', ['list-view'], { mustSucceed: true, stdoutHas: /No views yet/ });
  check('profile list one that is not there', 'profile', ['list', 'nobody'], { mustRefuse: true, stderrHas: /Profile 'nobody' not found/ });
  check('profile list with an empty handle', 'profile', ['list', '']);
  check('profile list-view with an empty name', 'profile', ['list-view', '']);
  check('profile list-view one that is not there', 'profile', ['list-view', 'nothing'], { mustRefuse: true, stderrHas: /TreeView 'nothing' not found/ });
  check('profile remove one that is not there', 'profile', ['remove', 'nobody'], { mustRefuse: true, stdoutHas: /No profile 'nobody' found/ });
  check('profile remove-view one that is not there', 'profile', ['remove-view', 'nothing'], { mustRefuse: true, stdoutHas: /No view 'nothing' found/ });
  check('profile create', 'profile', ['create', 'p1', '--name', 'Profile One', '--kind', 'agent'], { mustSucceed: true, stdoutHas: /^\[aperas profile\] Created 'p1' \(Profile:/ });
  check('profile create with the options before the handle', 'profile', ['create', '--kind', 'human', '--name', 'Profile Two', 'p2'], { mustSucceed: true });
  check('profile create with only a handle', 'profile', ['create', 'p3'], { mustSucceed: true });
  check('profile create with a name and no kind', 'profile', ['create', 'p3', '--name', 'Three'], { mustSucceed: true });
  check('profile create with a kind and no name', 'profile', ['create', 'p3', '--kind', 'agent'], { mustSucceed: true });
  check('profile create with an empty name and an empty kind', 'profile', ['create', 'p3', '--name', '', '--kind', ''], { mustSucceed: true });
  check('profile create with a name that is the flag after it', 'profile', ['create', 'p3', '--name', '--flush'], { accepted: {
    node: { status: 0, stdout: /^\[aperas profile\] Created 'p3'/ },
    client: { status: 0, stdout: /^\[aperas profile\] Created 'p3'/ },
    reason: "options are taken out one after the other where Node takes them by position: Node reads `--flush` as the value of `--name` (the profile is named '--flush'), the client reads it as the flag and leaves the name empty",
    stateDiffers: true,
  } });
  check('profile create with a name and no value', 'profile', ['create', 'p3', '--name']);
  check('profile create and flush', 'profile', ['create', 'p3', '--flush'], { mustSucceed: true });
  check('profile create and reload first', 'profile', ['create', '--reload', 'p3'], { mustSucceed: true });
  check('profile create, reload and flush, the flags between the arguments', 'profile', ['create', '--flush', 'p3', '--reload', '--name', 'N'], { mustSucceed: true });
  check('profile create twice is refused', 'profile', ['create', 'p1'], { prep: withProfiles, mustRefuse: true, stderrHas: /Profile 'p1' already exists/ });
  check('profile create with no handle prints the usage', 'profile', ['create', '--name', 'x'], { mustRefuse: true, stderrHas: /^Usage: aperas profile create/ });
  check('profile create with an empty handle prints the usage', 'profile', ['create', ''], { mustRefuse: true });
  check('profile create with only flags prints the usage', 'profile', ['create', '--flush', '--reload'], { mustRefuse: true });
  check('profile create-view', 'profile', ['create-view', 'v1', '--profile', 'p1'], { prep: async () => { await setup('profile', ['create', 'p1']); }, mustSucceed: true, stdoutHas: /Created view 'v1' \(TreeView:/ });
  check('profile create-view, the option first, flushed and reloaded', 'profile', ['create-view', '--profile', 'p1', 'v1', '--flush', '--reload'], { prep: async () => { await setup('profile', ['create', 'p1']); }, mustSucceed: true });
  check('profile create-view for a profile that is not there is refused', 'profile', ['create-view', 'v1', '--profile', 'nobody'], { mustRefuse: true });
  check('profile create-view twice is refused', 'profile', ['create-view', 'v1', '--profile', 'p1'], { prep: withProfiles, mustRefuse: true });
  check('profile create-view with no profile prints the usage', 'profile', ['create-view', 'v1'], { mustRefuse: true, stderrHas: /^Usage: aperas profile create-view/ });
  check('profile create-view with a profile and no value prints the usage', 'profile', ['create-view', 'v1', '--profile'], { mustRefuse: true });
  check('profile create-view with an empty profile prints the usage', 'profile', ['create-view', 'v1', '--profile', ''], { mustRefuse: true });
  check('profile create-view with no name prints the usage', 'profile', ['create-view', '--profile', 'p1'], { mustRefuse: true });
  check('profile list', 'profile', ['list'], { prep: withProfiles, mustSucceed: true, stdoutHas: /p1  \[agent\]  Profile One  \(2 view\(s\)\)  Profile:/ });
  check('profile list with a reload', 'profile', ['list', '--reload'], { prep: withProfiles, mustSucceed: true });
  check('profile list with a flush it does not use', 'profile', ['list', '--flush'], { prep: withProfiles, mustSucceed: true });
  check('profile list one', 'profile', ['list', 'p1'], { prep: withProfiles, mustSucceed: true, stdoutHas: /  view: TreeView:/ });
  check('profile list one with no kind and no name', 'profile', ['list', 'p2'], { prep: withProfiles, mustSucceed: true });
  check('profile list-view', 'profile', ['list-view'], { prep: withProfiles, mustSucceed: true, stdoutHas: /v1  profile: p1  \(2 unfold\(s\)\)/ });
  check('profile list-view one', 'profile', ['list-view', 'v1'], { prep: withProfiles, mustSucceed: true, stdoutHas: /  unfolds: / });
  check('profile list-view one with no unfolds', 'profile', ['list-view', 'v2'], { prep: withProfiles, mustSucceed: true });
  check('profile list-view with a reload', 'profile', ['list-view', '--reload'], { prep: withProfiles, mustSucceed: true });
  check('profile list-view the view of a zoom', 'profile', ['list-view', 'zoomed'], { prep: async () => { await setup('profile', ['create', 'p1']); await setup('profile', ['create-view', 'zoomed', '--profile', 'p1']); await setup('zoom', ['$alpha', '--view', 'zoomed']); } });
  check('profile remove-view', 'profile', ['remove-view', 'v1'], { prep: withProfiles, mustSucceed: true, stdoutHas: /^\[aperas profile\] Removed view 'v1'\./ });
  check('profile remove-view, flushed and reloaded', 'profile', ['remove-view', '--flush', 'v2', '--reload'], { prep: withProfiles, mustSucceed: true });
  check('profile remove-view twice', 'profile', ['remove-view', 'v1'], { prep: async () => { await withProfiles(); await setup('profile', ['remove-view', 'v1']); }, mustRefuse: true });
  check('profile remove-view with no name prints the usage', 'profile', ['remove-view'], { mustRefuse: true, stderrHas: /^Usage: aperas profile remove-view/ });
  check('profile remove', 'profile', ['remove', 'p1'], { prep: withProfiles, mustSucceed: true, stdoutHas: /Removed 'p1' \(and 2 view\(s\) it owned\)/ });
  check('profile remove one with no views', 'profile', ['remove', 'p2'], { prep: withProfiles, mustSucceed: true });
  check('profile remove, flushed and reloaded', 'profile', ['remove', 'p1', '--flush', '--reload'], { prep: withProfiles, mustSucceed: true });
  check('profile remove twice', 'profile', ['remove', 'p1'], { prep: async () => { await withProfiles(); await setup('profile', ['remove', 'p1']); }, mustRefuse: true });
  check('profile remove with no handle prints the usage', 'profile', ['remove', '--flush'], { mustRefuse: true, stderrHas: /^Usage: aperas profile remove/ });
  check('profile with no subcommand prints the usage', 'profile', [], { mustRefuse: true, stderrHas: /^Usage: aperas profile \{create\|list/ });
  check('profile with an unknown subcommand prints the usage', 'profile', ['nothing'], { mustRefuse: true });
  check('profile with a flag for a subcommand prints the usage', 'profile', ['--flush', 'list'], { mustRefuse: true });
});
