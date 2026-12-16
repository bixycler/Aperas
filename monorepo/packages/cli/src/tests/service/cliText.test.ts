// The golden text of the Node CLI: every verb that prints is run in this process against a real service on a scratch project (the corpus of `support/commandsCorpus.ts`, a few commands at a time, in order, each on the state the
// one before left), with what it prints to standard output and standard error, and the message of the error it ends in, recorded byte for byte in `cliText.golden.json`. The ids of nodes (every code of thirteen
// capitals and digits, first met first numbered), the times and the scratch directory are the only things replaced, as they differ from one run to the next.
//
// The file was recorded from the code that answered the operations with text for the terminal (protocol 3), and it passes unchanged on the code that answers them with data and builds the text in the CLI (protocol 4): it is
// what shows that moving the text from the service to the CLI changed nothing a caller of the CLI reads. A change of what the CLI prints on purpose is made by recording the file again: `APERAS_GOLDEN_WRITE=1 npm run verify -- --group service`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, writeArtifact, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';

const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), 'cliText.golden.json');
const WRITE = process.env.APERAS_GOLDEN_WRITE === '1';

interface Recorded { stdout: string; stderr: string; error?: string }

const VERBS: Record<string, () => Promise<{ main: () => Promise<void> }>> = {
  path: () => import('../../kgPath'),
  tree: () => import('../../kgTree'),
  unfold: () => import('../../kgUnfold'),
  fold: () => import('../../kgFold'),
  zoom: () => import('../../kgZoom'),
  backlinks: () => import('../../kgBacklinks'),
  show: () => import('../../kgShow'),
  resolve: () => import('../../kgResolve'),
  insert: () => import('../../kgInsert'),
  update: () => import('../../kgUpdate'),
  remove: () => import('../../kgRemove'),
  revive: () => import('../../kgRevive'),
  retype: () => import('../../kgRetype'),
  profile: () => import('../../kgProfile'),
  track: () => import('../../kgTrack'),
  ingest: () => import('../../kgIngest'),
  project: () => import('../../kgProject'),
  'check-links': () => import('../../kgCheckLinks'),
  flush: () => import('../../kgFlush'),
  reload: () => import('../../kgReload'),
};

describe('the text of the Node CLI, recorded byte for byte', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let c: Corpus;
  let roots: string[] = [];
  const recorded: Record<string, Recorded> = {};
  const golden: Record<string, Recorded> = !WRITE && existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf-8')) : {};
  const codes = new Map<string, string>();

  /** What differs from one run to the next, replaced: the scratch directory, times and the ids of nodes. */
  const normal = (text: string): string => {
    let out = text;
    for (const root of roots) out = out.split(root).join('<root>');
    return out
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>')
      .replace(/(?<![0-9A-Za-z])[0-9A-Z]{13}(?![0-9A-Za-z])/g, (code) => {
        let n = codes.get(code);
        if (n === undefined) { n = `<id${codes.size + 1}>`; codes.set(code, n); }
        return n;
      });
  };

  /** `$betaSec`, `$alpha` and the like in an argument or in the piped text are the ids of the corpus, filled in from the corpus of the run. */
  const fill = (text: string): string => text.replace(/\$([A-Za-z]+)/g, (_, key: string) => {
    const id = (c as unknown as Record<string, string>)[key];
    if (id === undefined) throw new Error(`the corpus has no '${key}'`);
    return id;
  });

  /** Runs `aperas <verb> <args>` in this process: argv set as the dispatcher sets it, standard input as piped text (or as a terminal when there is none), standard output and error taken. */
  async function run(name: string, verb: string, args: string[], stdin?: string): Promise<Recorded> {
    const { main } = await VERBS[verb]!();
    const out: string[] = [];
    const err: string[] = [];
    const saved = { log: console.log, error: console.error, warn: console.warn, write: process.stdout.write, argv: process.argv, stdin: Object.getOwnPropertyDescriptor(process, 'stdin') };
    console.log = (...a: unknown[]) => { out.push(`${a.map(String).join(' ')}\n`); };
    console.error = (...a: unknown[]) => { err.push(`${a.map(String).join(' ')}\n`); };
    console.warn = console.error;
    // `show --text` writes to standard output directly. The test runner writes its own events there too, while the case runs, so only a write made from inside a command's own module (`kg*.ts`) is taken.
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      if (/[\\/]kg[A-Za-z]+\.ts/.test(new Error().stack ?? '')) { out.push(String(chunk)); return true; }
      return (saved.write as (...a: unknown[]) => boolean).call(process.stdout, chunk, ...rest);
    }) as typeof process.stdout.write;
    process.argv = ['node', `kg-${verb}.ts`, ...args.map(fill)];
    Object.defineProperty(process, 'stdin', { value: stdin === undefined ? { isTTY: true } : Readable.from([Buffer.from(fill(stdin))]), configurable: true });
    let error: string | undefined;
    try { await main(); } catch (e) { error = e instanceof Error ? e.message : String(e); } finally {
      console.log = saved.log; console.error = saved.error; console.warn = saved.warn; process.stdout.write = saved.write; process.argv = saved.argv;
      if (saved.stdin) Object.defineProperty(process, 'stdin', saved.stdin);
    }
    const result: Recorded = { stdout: normal(out.join('')), stderr: normal(err.join('')), ...(error !== undefined ? { error: normal(error) } : {}) };
    recorded[name] = result;
    return result;
  }

  /** One case: the verb run, and what it printed compared with the golden file (or taken into it, when it is being recorded). */
  const check = (name: string, verb: string, args: string[], stdin?: string, prep?: () => void): void => {
    test(name, async () => {
      prep?.();
      const result = await run(name, verb, args, stdin);
      if (WRITE) return;
      const want = golden[name];
      assert.ok(want !== undefined, `no golden text for '${name}': record the file with APERAS_GOLDEN_WRITE=1`);
      assert.deepEqual(result, want, `the text of '${name}' differs from the golden text`);
    });
  };

  before(async () => {
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    dumpMirror(fx);
    roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
    iso = await isolateService(fx);
    await startService(iso);
  });
  after(async () => {
    try {
      if (WRITE) {
        mkdirSync(dirname(GOLDEN), { recursive: true });
        writeFileSync(GOLDEN, `${JSON.stringify(recorded, null, 2)}\n`, 'utf-8');
      } else {
        for (const name of Object.keys(golden)) assert.ok(name in recorded, `the golden file has a case '${name}' that no test ran`);
      }
    } finally {
      try { await stopService(iso); } finally {
        try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
      }
    }
  });

  // path
  check('path of a section', 'path', ['cmd_demo/beta.md/Beta/Beta Section']);
  check('path of a folder', 'path', ['cmd_demo']);
  check('path of an id', 'path', ['$betaSec']);
  check('path of nothing', 'path', ['cmd_demo/nowhere.md']);

  // tree, plain
  check('tree of the folder', 'tree', ['cmd_demo']);
  check('tree of an artifact, one level', 'tree', ['cmd_demo/beta.md', '--depth', '1']);
  check('tree of the folder, depth zero', 'tree', ['cmd_demo', '--depth', '0']);
  check('tree with holders left out', 'tree', ['cmd_demo', '--no-holders']);
  check('tree of an artifact that has holders', 'tree', ['cmd_demo/gamma.md']);
  check('tree of the root', 'tree', ['.', '--depth', '2']);
  check('tree of a node by id', 'tree', ['$alphaSec']);
  check('tree of nothing', 'tree', ['cmd_demo/nowhere.md']);
  check('tree, long', 'tree', ['cmd_demo/beta.md', '--detail', 'long']);
  check('tree, short', 'tree', ['cmd_demo/beta.md', '--detail', 'short']);

  // profile and views
  check('profile create', 'profile', ['create', 'p1', '--name', 'Profile One', '--kind', 'agent']);
  check('profile create view', 'profile', ['create-view', 'v1', '--profile', 'p1']);
  check('profile list', 'profile', ['list']);
  check('profile list one', 'profile', ['list', 'p1']);
  check('profile list views', 'profile', ['list-view']);
  check('profile list one view', 'profile', ['list-view', 'v1']);

  // unfold
  check('unfold peek of a heading with links', 'unfold', ['cmd_demo/alpha.md/Alpha']);
  check('unfold peek of an artifact', 'unfold', ['cmd_demo/beta.md']);
  check('unfold peek of a folder', 'unfold', ['cmd_demo']);
  check('unfold peek of a link', 'unfold', ['$alphaLinkToBeta']);
  check('unfold peek of a link to a section', 'unfold', ['$alphaLinkToSec']);
  check('unfold peek of nothing', 'unfold', ['cmd_demo/nowhere.md']);
  check('unfold in a view', 'unfold', ['cmd_demo/alpha.md/Alpha', '--view', 'v1']);
  check('unfold a link in a view', 'unfold', ['$alphaLinkToBeta', '--view', 'v1']);
  check('unfold the folder in a view', 'unfold', ['cmd_demo', '--view', 'v1']);
  check('unfold a second artifact in a view', 'unfold', ['cmd_demo/dup.md', '--view', 'v1']);

  // tree, in a view
  check('tree in a view', 'tree', ['cmd_demo', '--view', 'v1']);
  check('tree in a view, long', 'tree', ['cmd_demo', '--view', 'v1', '--detail', 'long']);
  check('tree in a view, one level', 'tree', ['cmd_demo', '--view', 'v1', '--depth', '1']);
  check('tree in a view with holders left out', 'tree', ['cmd_demo', '--view', 'v1', '--no-holders']);
  check('tree from the root of a view', 'tree', ['--view', 'v1']);
  check('tree as the structured render', 'tree', ['cmd_demo', '--view', 'v1', '--format', 'render-tree']);
  check('tree as the structured render without a view', 'tree', ['cmd_demo', '--format', 'render-tree']);
  check('tree with a bad format', 'tree', ['cmd_demo', '--format', 'xml']);

  // zoom and fold
  check('zoom', 'zoom', ['cmd_demo/alpha.md', '--view', 'v1']);
  check('tree from the zoomed root', 'tree', ['--view', 'v1']);
  check('fold', 'fold', ['cmd_demo/dup.md', '--view', 'v1']);
  check('tree after the fold', 'tree', ['cmd_demo', '--view', 'v1']);

  // backlinks and show
  check('backlinks', 'backlinks', ['cmd_demo/beta.md/Beta/Beta Section']);
  check('backlinks with text', 'backlinks', ['cmd_demo/beta.md/Beta/Beta Section', '--text']);
  check('backlinks of none', 'backlinks', ['cmd_demo/dup.md/Dup/Item-One']);
  check('show', 'show', ['cmd_demo/beta.md/Beta/Beta Section']);
  check('show a heading with links', 'show', ['cmd_demo/alpha.md/Alpha']);
  check('show the text', 'show', ['cmd_demo/beta.md/Beta/Beta Section', '--text']);
  check('show nothing', 'show', ['cmd_demo/nowhere.md']);

  // resolve
  check('resolve one', 'resolve', ['cmd_demo/beta.md/Beta/Beta Section']);
  check('resolve several', 'resolve', ['cmd_demo/beta.md', 'cmd_demo/alpha.md/Alpha', '$itemTwo']);
  check('resolve with a base', 'resolve', ['--base', 'cmd_demo/beta.md', 'Beta/Other']);
  check('resolve a miss after a hit', 'resolve', ['cmd_demo/beta.md', 'cmd_demo/nowhere.md']);
  check('resolve an ambiguous prefix', 'resolve', ['cmd_demo/dup.md/Dup/Item']);
  check('resolve and make holders', 'resolve', ['--create-holder', 'cmd_demo/new.md/Top/Inner', '--titles', '# Top', '## Inner']);
  check('resolve holders that exist', 'resolve', ['--create-holder', 'cmd_demo/new.md/Top/Inner', '--titles', '# Top', '## Inner']);

  // insert
  check('insert creates', 'insert', ['cmd_demo/beta.md/Beta/Other'], '- first\n- second\n');
  check('insert creates after a block', 'insert', ['cmd_demo/beta.md/Beta', '--after', 'cmd_demo/beta.md/Beta/Beta Section'], '## Middle\n\nMiddle text.\n');
  check('insert creates before a block', 'insert', ['cmd_demo/beta.md/Beta', '--before', 'cmd_demo/beta.md/Beta/Beta Section'], '## Early\n');
  check('insert creates with links', 'insert', ['cmd_demo/alpha.md/Alpha/Alpha Sec'], '- To [section](aperas://id/$betaSec) and [dup](aperas://id/$dup).\n');
  check('insert creates with a link to nothing', 'insert', ['cmd_demo/alpha.md/Alpha/Alpha Sec'], '- To [later]([[NotYetWritten]]).\n');
  check('insert moves', 'insert', ['cmd_demo/dup.md/Dup/Item-Two', '--before', 'cmd_demo/dup.md/Dup/Item-One']);
  check('insert moves after', 'insert', ['cmd_demo/dup.md/Dup/Item-Two', '--after', 'cmd_demo/dup.md/Dup/Item-One']);
  check('insert promotes a block', 'insert', ['cmd_demo/new.md/Top/Inner']);
  check('resolve and make a folder holder', 'resolve', ['--create-holder', 'cmd_demo2/x.md/Top', '--titles', '# Top']);
  check('insert promotes a folder', 'insert', ['cmd_demo2']);
  check('insert refuses two anchors', 'insert', ['cmd_demo/dup.md/Dup/Item-Two', '--after', '$itemOne', '--before', '$itemOne']);
  check('insert refuses a missing parent', 'insert', ['cmd_demo/nowhere.md/X'], '- x\n');

  // update, retype, remove, revive
  check('update', 'update', ['cmd_demo/beta.md/Beta/Other'], '## Other\n\nOther text, changed.\n');
  check('update the text only', 'update', ['cmd_demo/beta.md/Beta/Beta Section', '--text-only'], 'Beta section text, changed.\n');
  check('update with a link', 'update', ['cmd_demo/dup.md/Dup/Item-One'], '## Item One\n\nSee [alpha](aperas://id/$alpha).\n');
  check('retype', 'retype', ['cmd_demo/dup.md/Dup/Item-Two', '--to', 'h3']);
  check('retype to the same', 'retype', ['cmd_demo/dup.md/Dup/Item-Two', '--to', 'h3']);
  check('remove', 'remove', ['cmd_demo/dup.md/Dup/Item-Two']);
  check('tree hides what was removed', 'tree', ['cmd_demo/dup.md']);
  check('tree shows what was removed', 'tree', ['cmd_demo/dup.md', '--tombstoned']);
  check('unfold of what was removed', 'unfold', ['$itemTwo']);
  check('unfold of what was removed, shown', 'unfold', ['$itemTwo', '--tombstoned']);
  check('revive', 'revive', ['$itemTwo']);
  check('tree after the revive', 'tree', ['cmd_demo/dup.md']);
  check('remove with a base', 'remove', ['--base', 'cmd_demo/dup.md', 'Dup/Item-One']);
  check('revive after a sibling', 'revive', ['$itemOne', '--after', '$itemTwo']);

  // track, ingest, project
  check('track', 'track', ['cmd_demo/delta.md', '--no-prompt'], undefined, () => writeArtifact(fx, 'cmd_demo/delta.md', '# Delta\n\nDelta intro.\n\n## Delta Section\n\nText.\n'));
  check('track in reverse', 'track', ['--reverse']);
  check('ingest', 'ingest', ['cmd_demo/delta.md', '--track', '--no-prompt']);
  check('project a dry run', 'project', ['cmd_demo/beta.md', '--dry-run']);
  check('project', 'project', ['cmd_demo/beta.md']);

  // the standing conditions, flush and reload
  check('check-links', 'check-links', []);
  check('check-links verbose', 'check-links', ['--verbose']);
  check('check-links as json', 'check-links', ['--json']);
  check('check-links repair', 'check-links', ['--repair']);
  check('flush', 'flush', []);
  check('reload', 'reload', []);
  check('tree after the reload', 'tree', ['cmd_demo']);

  // a node that is the target of links, removed
  check('remove the target of links', 'remove', ['$betaSec']);
  check('tree in a view past a removed target', 'tree', ['cmd_demo/alpha.md', '--view', 'v1']);
  check('tree in a view past a removed target, shown', 'tree', ['cmd_demo/alpha.md', '--view', 'v1', '--tombstoned']);
  check('unfold peek of a link to a removed target', 'unfold', ['$alphaLinkToSec']);
  check('unfold peek of a link to a removed target, shown', 'unfold', ['$alphaLinkToSec', '--tombstoned']);
  check('unfold peek of a heading that links to a removed target', 'unfold', ['cmd_demo/alpha.md/Alpha']);
  check('unfold peek of a heading that links to a removed target, shown', 'unfold', ['cmd_demo/alpha.md/Alpha', '--tombstoned']);
  check('backlinks of a removed target', 'backlinks', ['$betaSec']);

  // profile, removed
  check('profile remove view', 'profile', ['remove-view', 'v1']);
  check('profile remove', 'profile', ['remove', 'p1']);
  check('profile list after', 'profile', ['list']);

});
