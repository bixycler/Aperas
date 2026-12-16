// The ready-made lines of the service (`render` on the routes of the HTTP API v1, `service/cliLines.ts`) are what the Node CLI prints. The golden text of the CLI (`cliText.golden.json`, recorded from the code that printed it) is replayed against a real service: each
// case of the verbs that have lines is sent to the project-level route with `render: true`, in the order of `cliText.test.ts`, on the same corpus, and the lines and the error lines the answer holds are compared with what the CLI printed to standard output and standard error;
// a case the CLI ended in an error is an error answer with the same message. Every verb that prints is replayed. A question the service leaves to the caller (`afterNo`) is answered no, as the CLI of the golden file was run with `--no-prompt`, and what it prints is `afterNo` after the
// lines; `project` of a real write answers the line that follows the write in `write.afterWrite`, which is what the CLI printed. The numbering of the ids of the golden file counts the ids of the whole run, so each case is numbered again by the first appearance of
// each id in its own text, on both sides (standard output then standard error).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request as httpRequest } from 'node:http';
import { makeFixtureStore, SCRATCH_PROJECT_ID, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, writeArtifact, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';
import { getSocketPath } from '../../service/serviceLock';

const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), 'cliText.golden.json');
const prefix = `/v1/projects/${SCRATCH_PROJECT_ID}`;

interface Golden { stdout: string; stderr: string; error?: string }
interface Answer { status: number; json: any }

describe('the lines the service returns are the text the Node CLI prints', () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let c: Corpus;
  let roots: string[] = [];
  const golden: Record<string, Golden> = JSON.parse(readFileSync(GOLDEN, 'utf-8'));
  const compared = new Set<string>();

  const normal = (text: string): string => {
    let out = text;
    for (const root of roots) out = out.split(root).join('<root>');
    return out.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>');
  };
  /** The texts of one case with each id replaced by its number, first met first numbered, across the texts in the order given: an id of the golden file (`<id12>`) and an id of the run are told apart by nothing but where they stand. */
  const numbered = (texts: string[]): string[] => {
    const seen = new Map<string, number>();
    const number = (key: string): string => {
      let n = seen.get(key);
      if (n === undefined) { n = seen.size + 1; seen.set(key, n); }
      return `<id${n}>`;
    };
    return texts.map((text) => normal(text).replace(/<id\d+>|(?<![0-9A-Za-z])[0-9A-Z]{13}(?![0-9A-Za-z])/g, (id) => number(id)));
  };
  const fill = (text: string): string => text.replace(/\$([A-Za-z]+)/g, (_, key: string) => {
    const id = (c as unknown as Record<string, string>)[key];
    if (id === undefined) throw new Error(`the corpus has no '${key}'`);
    return id;
  });

  const send = (route: string, body: unknown): Promise<Answer> => new Promise((resolve, reject) => {
    const payload = JSON.stringify(JSON.parse(fill(JSON.stringify(body))));
    const req = httpRequest({ socketPath: getSocketPath(), path: `${prefix}/${route}`, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf-8')) }));
    });
    req.on('error', reject);
    req.end(payload);
  });

  /** A case of the golden file: the route is called with `render` and the answer is what the CLI printed. */
  const same = (name: string, route: string, body: Record<string, unknown>, prep?: () => void, then?: (json: any) => void): void => {
    test(name, async () => {
      prep?.();
      const want = golden[name];
      assert.ok(want !== undefined, `the golden file has no case '${name}'`);
      compared.add(name);
      const a = await send(route, { ...body, render: true });
      if (want.error !== undefined) {
        assert.notEqual(a.status, 200, `'${name}' ends in an error`);
        assert.equal(numbered([a.json.error.message])[0], numbered([want.error])[0], 'the message of the error');
        assert.deepEqual([want.stdout, want.stderr], ['', ''], 'the CLI printed nothing before it failed');
        return;
      }
      assert.equal(a.status, 200, JSON.stringify(a.json));
      assert.deepEqual(Object.keys(a.json).filter((key) => key !== 'write' && key !== 'afterNo').sort(), ['errLines', 'exit', 'lines', 'ok'], 'the answer holds the lines and no result');
      assert.equal(a.json.exit, 0);
      const joined = (lines: string[]): string => lines.map((l: string) => `${l}\n`).join('');
      // The CLI ran with `--no-prompt` where a question stood, which answers no: it printed the lines of `afterNo` after the lines.
      const printed = joined([...a.json.lines, ...(a.json.afterNo ?? []), ...(a.json.write?.afterWrite ?? [])]);
      const [gotOut, gotErr] = numbered([printed, joined(a.json.errLines)]);
      const [wantOut, wantErr] = numbered([want.stdout, want.stderr]);
      assert.equal(gotOut, wantOut, 'standard output');
      assert.equal(gotErr, wantErr, 'standard error');
      then?.(a.json);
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
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  same('path of a section', 'path', { idArg: 'cmd_demo/beta.md/Beta/Beta Section' });
  same('path of a folder', 'path', { idArg: 'cmd_demo' });
  same('path of an id', 'path', { idArg: '$betaSec' });
  same('path of nothing', 'path', { idArg: 'cmd_demo/nowhere.md' });

  same('tree of the folder', 'tree', { pathArg: 'cmd_demo' });
  same('tree of an artifact, one level', 'tree', { pathArg: 'cmd_demo/beta.md', maxDepth: 1 });
  same('tree of the folder, depth zero', 'tree', { pathArg: 'cmd_demo', maxDepth: 0 });
  same('tree with holders left out', 'tree', { pathArg: 'cmd_demo', noHolders: true });
  same('tree of an artifact that has holders', 'tree', { pathArg: 'cmd_demo/gamma.md' });
  same('tree of the root', 'tree', { pathArg: '.', maxDepth: 2 });
  same('tree of a node by id', 'tree', { pathArg: '$alphaSec' });
  same('tree of nothing', 'tree', { pathArg: 'cmd_demo/nowhere.md' });
  same('tree, long', 'tree', { pathArg: 'cmd_demo/beta.md', detail: 'long' });
  same('tree, short', 'tree', { pathArg: 'cmd_demo/beta.md', detail: 'short' });

  same('profile create', 'profiles/create', { handle: 'p1', name: 'Profile One', kind: 'agent' });
  same('profile create view', 'views/create', { name: 'v1', profileHandle: 'p1' });
  same('profile list', 'profiles/list', {});
  same('profile list one', 'profiles/list', { handle: 'p1' });
  same('profile list views', 'views/list', {});
  same('profile list one view', 'views/list', { name: 'v1' });

  same('unfold peek of a heading with links', 'unfold', { ref: 'cmd_demo/alpha.md/Alpha', peek: true });
  same('unfold peek of an artifact', 'unfold', { ref: 'cmd_demo/beta.md', peek: true });
  same('unfold peek of a folder', 'unfold', { ref: 'cmd_demo', peek: true });
  same('unfold peek of a link', 'unfold', { ref: '$alphaLinkToBeta', peek: true });
  same('unfold peek of a link to a section', 'unfold', { ref: '$alphaLinkToSec', peek: true });
  same('unfold peek of nothing', 'unfold', { ref: 'cmd_demo/nowhere.md', peek: true });
  same('unfold in a view', 'unfold', { ref: 'cmd_demo/alpha.md/Alpha', view: 'v1', peek: false });
  same('unfold a link in a view', 'unfold', { ref: '$alphaLinkToBeta', view: 'v1', peek: false });
  same('unfold the folder in a view', 'unfold', { ref: 'cmd_demo', view: 'v1', peek: false });
  same('unfold a second artifact in a view', 'unfold', { ref: 'cmd_demo/dup.md', view: 'v1', peek: false });

  same('tree in a view', 'tree', { pathArg: 'cmd_demo', view: 'v1' });
  same('tree in a view, one level', 'tree', { pathArg: 'cmd_demo', view: 'v1', maxDepth: 1 });
  same('tree in a view with holders left out', 'tree', { pathArg: 'cmd_demo', view: 'v1', noHolders: true });
  same('tree from the root of a view', 'tree', { view: 'v1' });
  same('tree in a view, long', 'tree', { pathArg: 'cmd_demo', view: 'v1', detail: 'long' });
  same('tree as the structured render', 'tree', { pathArg: 'cmd_demo', view: 'v1', format: 'render-tree' });
  same('tree as the structured render without a view', 'tree', { pathArg: 'cmd_demo', format: 'render-tree' });

  same('zoom', 'zoom', { ref: 'cmd_demo/alpha.md', view: 'v1' });
  same('tree from the zoomed root', 'tree', { view: 'v1' });
  same('fold', 'fold', { ref: 'cmd_demo/dup.md', view: 'v1' });
  same('tree after the fold', 'tree', { pathArg: 'cmd_demo', view: 'v1' });

  same('backlinks', 'backlinks', { pathArg: 'cmd_demo/beta.md/Beta/Beta Section' });
  same('backlinks with text', 'backlinks', { pathArg: 'cmd_demo/beta.md/Beta/Beta Section', includeText: true });
  same('backlinks of none', 'backlinks', { pathArg: 'cmd_demo/dup.md/Dup/Item-One' });
  same('show', 'show', { pathArg: 'cmd_demo/beta.md/Beta/Beta Section' });
  same('show a heading with links', 'show', { pathArg: 'cmd_demo/alpha.md/Alpha' });
  same('show the text', 'show', { pathArg: 'cmd_demo/beta.md/Beta/Beta Section', text: true });
  same('show nothing', 'show', { pathArg: 'cmd_demo/nowhere.md' });

  same('resolve one', 'resolve', { paths: ['cmd_demo/beta.md/Beta/Beta Section'] });
  same('resolve several', 'resolve', { paths: ['cmd_demo/beta.md', 'cmd_demo/alpha.md/Alpha', '$itemTwo'] });
  same('resolve with a base', 'resolve', { base: 'cmd_demo/beta.md', paths: ['Beta/Other'] });
  same('resolve a miss after a hit', 'resolve', { paths: ['cmd_demo/beta.md', 'cmd_demo/nowhere.md'] });
  same('resolve an ambiguous prefix', 'resolve', { paths: ['cmd_demo/dup.md/Dup/Item'] });
  same('resolve and make holders', 'resolve', { createHolder: true, paths: ['cmd_demo/new.md/Top/Inner'], titles: ['# Top', '## Inner'] });
  same('resolve holders that exist', 'resolve', { createHolder: true, paths: ['cmd_demo/new.md/Top/Inner'], titles: ['# Top', '## Inner'] });

  same('insert creates', 'insert', { path: 'cmd_demo/beta.md/Beta/Other', markdown: '- first\n- second\n' });
  same('insert creates after a block', 'insert', { path: 'cmd_demo/beta.md/Beta', after: 'cmd_demo/beta.md/Beta/Beta Section', markdown: '## Middle\n\nMiddle text.\n' });
  same('insert creates before a block', 'insert', { path: 'cmd_demo/beta.md/Beta', before: 'cmd_demo/beta.md/Beta/Beta Section', markdown: '## Early\n' });
  same('insert creates with links', 'insert', { path: 'cmd_demo/alpha.md/Alpha/Alpha Sec', markdown: '- To [section](aperas://id/$betaSec) and [dup](aperas://id/$dup).\n' });
  same('insert creates with a link to nothing', 'insert', { path: 'cmd_demo/alpha.md/Alpha/Alpha Sec', markdown: '- To [later]([[NotYetWritten]]).\n' });
  same('insert moves', 'insert', { path: 'cmd_demo/dup.md/Dup/Item-Two', before: 'cmd_demo/dup.md/Dup/Item-One' });
  same('insert moves after', 'insert', { path: 'cmd_demo/dup.md/Dup/Item-Two', after: 'cmd_demo/dup.md/Dup/Item-One' });
  same('insert promotes a block', 'insert', { path: 'cmd_demo/new.md/Top/Inner' });
  same('resolve and make a folder holder', 'resolve', { createHolder: true, paths: ['cmd_demo2/x.md/Top'], titles: ['# Top'] });
  same('insert promotes a folder', 'insert', { path: 'cmd_demo2' });
  same('insert refuses two anchors', 'insert', { path: 'cmd_demo/dup.md/Dup/Item-Two', after: '$itemOne', before: '$itemOne' });
  same('insert refuses a missing parent', 'insert', { path: 'cmd_demo/nowhere.md/X', markdown: '- x\n' });

  same('update', 'update', { path: 'cmd_demo/beta.md/Beta/Other', markdown: '## Other\n\nOther text, changed.\n' });
  same('update the text only', 'update', { path: 'cmd_demo/beta.md/Beta/Beta Section', textOnly: true, markdown: 'Beta section text, changed.\n' });
  same('update with a link', 'update', { path: 'cmd_demo/dup.md/Dup/Item-One', markdown: '## Item One\n\nSee [alpha](aperas://id/$alpha).\n' });
  same('retype', 'retype', { path: 'cmd_demo/dup.md/Dup/Item-Two', to: 'h3' });
  same('retype to the same', 'retype', { path: 'cmd_demo/dup.md/Dup/Item-Two', to: 'h3' });
  same('remove', 'remove', { path: 'cmd_demo/dup.md/Dup/Item-Two' });
  same('tree hides what was removed', 'tree', { pathArg: 'cmd_demo/dup.md' });
  same('tree shows what was removed', 'tree', { pathArg: 'cmd_demo/dup.md', showTombstoned: true });
  same('unfold of what was removed', 'unfold', { ref: '$itemTwo', peek: true });
  same('unfold of what was removed, shown', 'unfold', { ref: '$itemTwo', peek: true, showTombstoned: true });
  same('revive', 'revive', { path: '$itemTwo' });
  same('tree after the revive', 'tree', { pathArg: 'cmd_demo/dup.md' });
  same('remove with a base', 'remove', { base: 'cmd_demo/dup.md', path: 'Dup/Item-One' });
  same('revive after a sibling', 'revive', { path: '$itemOne', after: '$itemTwo' });

  same('track', 'track', { paths: ['cmd_demo/delta.md'] }, () => writeArtifact(fx, 'cmd_demo/delta.md', '# Delta\n\nDelta intro.\n\n## Delta Section\n\nText.\n'), (json) => assert.equal(json.afterNo, undefined, 'no question'));
  same('track in reverse', 'trackReverse', {});
  same('ingest', 'ingest', { paths: ['cmd_demo/delta.md'], track: true }, undefined, (json) => assert.equal(json.afterNo.length >= 2, true, 'the folder that the sweep would remove is a question'));
  same('project a dry run', 'project', { path: 'cmd_demo/beta.md', dryRun: true });
  same('project', 'project', { path: 'cmd_demo/beta.md' }, undefined, (json) => {
    assert.deepEqual(json.lines, [], 'nothing is printed before the write');
    assert.equal(typeof json.write.markdown, 'string');
    assert.equal(json.write.file.endsWith('/beta.md'), true, 'the file the caller writes');
  });

  same('check-links', 'checkLinks', {});
  same('check-links verbose', 'checkLinks', { verbose: true });
  same('check-links as json', 'checkLinks', { json: true });
  same('check-links repair', 'checkLinks', { repair: true, flush: true });

  same('flush', 'flush', {});
  same('reload', 'reload', {});
  same('tree after the reload', 'tree', { pathArg: 'cmd_demo' });

  same('remove the target of links', 'remove', { path: '$betaSec' });
  same('tree in a view past a removed target', 'tree', { pathArg: 'cmd_demo/alpha.md', view: 'v1' });
  same('tree in a view past a removed target, shown', 'tree', { pathArg: 'cmd_demo/alpha.md', view: 'v1', showTombstoned: true });
  same('unfold peek of a link to a removed target', 'unfold', { ref: '$alphaLinkToSec', peek: true });
  same('unfold peek of a link to a removed target, shown', 'unfold', { ref: '$alphaLinkToSec', peek: true, showTombstoned: true });
  same('unfold peek of a heading that links to a removed target', 'unfold', { ref: 'cmd_demo/alpha.md/Alpha', peek: true });
  same('unfold peek of a heading that links to a removed target, shown', 'unfold', { ref: 'cmd_demo/alpha.md/Alpha', peek: true, showTombstoned: true });
  same('backlinks of a removed target', 'backlinks', { pathArg: '$betaSec' });

  same('profile remove view', 'views/remove', { name: 'v1' });
  same('profile remove', 'profiles/remove', { handle: 'p1' });
  same('profile list after', 'profiles/list', {});

  test('a profile or a view that is not there answers its line and the exit status 1', async () => {
    for (const [route, body, line] of [
      ['profiles/remove', { handle: 'nobody' }, "[aperas profile] No profile 'nobody' found."],
      ['views/remove', { name: 'nothing' }, "[aperas profile] No view 'nothing' found."],
    ] as const) {
      const a = await send(route, { ...body, render: true });
      assert.equal(a.status, 200, JSON.stringify(a.json));
      assert.deepEqual([a.json.lines, a.json.exit], [[line], 1]);
    }
  });

  test('a sweep that holds a removal back answers the question, and the call that follows a yes prints no warning twice', async () => {
    writeArtifact(fx, 'cmd_demo/gone.md', '# Gone\n\nText.\n');
    assert.equal((await send('track', { paths: ['cmd_demo/gone.md'] })).status, 200);
    unlinkSync(join(fx.artifactsRoot, 'cmd_demo', 'gone.md'));
    const first = await send('track', { render: true });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.lines[0], '', 'the list of removals follows a blank line');
    assert.match(first.json.lines[1], /would be permanently removed/);
    assert.ok(first.json.lines.includes("  'cmd_demo/gone.md'"), 'the file that is gone is listed');
    assert.deepEqual(first.json.afterNo.length, 2);
    assert.match(first.json.afterNo[0], /Skipped — nothing was removed/);
    assert.match(first.json.afterNo[1], /^\[aperas track\] Tracked \d+ artifact\(s\)/);
    const second = await send('track', { render: true, force: true, confirmed: true });
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(second.json.afterNo, undefined);
    assert.equal(second.json.lines.length, 1);
    assert.match(second.json.lines[0], /, [1-9]\d* removed\./);
  });

  test('a file that changed on disk is a question, and a forced call answers the write', async () => {
    writeFileSync(join(fx.artifactsRoot, 'cmd_demo', 'beta.md'), '# Beta\n\nChanged by hand.\n', 'utf-8');
    const first = await send('project', { path: 'cmd_demo/beta.md', render: true });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.write, undefined);
    assert.equal(first.json.lines[0], '');
    assert.match(first.json.lines[1], /has changed on disk/);
    assert.deepEqual(first.json.afterNo, ['[aperas project] Skipped — nothing was written. Re-run with --force, or answer yes, to overwrite.']);
    const second = await send('project', { path: 'cmd_demo/beta.md', render: true, force: true });
    assert.equal(second.json.afterNo, undefined);
    assert.match(second.json.write.afterWrite[0], /^\[aperas project\] Projected 'cmd_demo\/beta.md' to /);
  });

  test('the fields that choose what the lines say belong to their verbs and to render', async () => {
    for (const [route, body] of [['checkLinks', { json: true }], ['track', { confirmed: true }], ['ingest', { confirmed: true }]] as const) {
      const a = await send(route, body);
      assert.equal(a.status, 400, `${route} without render`);
    }
    const a = await send('flush', { render: true, json: true });
    assert.equal(a.status, 400, 'a field of another verb');
  });

  test('every golden case of a verb that prints was replayed, and the one left is the one the CLI answers itself', () => {
    const verbs = ['path', 'tree', 'unfold', 'fold', 'zoom', 'backlinks', 'show', 'resolve', 'insert', 'update', 'retype', 'remove', 'revive', 'flush', 'reload', 'profile', 'track', 'ingest', 'project', 'check-links'];
    const left = Object.keys(golden).filter((name) => !compared.has(name) && verbs.some((v) => name === v || name.startsWith(`${v} `) || name.startsWith(`${v}s `)));
    assert.deepEqual(left, ['tree with a bad format'], 'the format xml is refused by the CLI before the call, and by the schema of the route in the service');
  });
});
