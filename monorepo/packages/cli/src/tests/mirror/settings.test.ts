// The config of a project (design/packaging.md, "Configuration", "The mirrors of a project", "The project's id", "The graph id"; planning/core.md, Batch 17 step 3b, pieces 1, 5 and 9): `projectId`
// (required, a domain name), `name` (the `projectId` when absent), `graphs` (the list of mirrors, each `{ apeiron, artifacts, flushIntervalMs }`, with the shorthands of a plain path and a single
// record), `default` (the id of the default graph), the id of each graph from the `aperas.graph.json` in its `apeiron` directory (`tree` without it), and the refusals of the old shapes (the key
// `graph`, the table of settings keyed by graph name), and the two graphs of the project itself, `threads.<projectId>` and `views.<projectId>` (design/packaging.md, "The project graphs"): implicit as the folders
// `.threads` and `.views` beside the config, explicit as records of `graphs` found by their ids. Every case runs in a scratch directory; the reader is given the directory it starts from, and the cases that go through the caller's
// directory are in `callerDirectory.test.ts`. No test here loads or dumps the live mirror.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleApiRoute } from '../../service/apiRoutes';
import {
  DEFAULT_MAIN_FLUSH_MS, DEFAULT_PROJECT_FLUSH_MS, DEFAULT_THREAD_SIZE_CAP, graphSettingsOf, graphSettingsOfDirectory, graphsOfProject, readProjectConfig, resolveArtifactsRoot, resolveEffectiveThreadSizeCap, resolveProjectConfig,
  resolveProjectName,
} from '@aperas/core/graphConfig';
import { newDb, openDb } from '@aperas/core/shell/db';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';

let base: string;
let savedCwd: string | undefined;
let savedCap: string | undefined;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-settings-')));
  savedCwd = process.env.APERAS_CWD;
  savedCap = process.env.APERAS_THREAD_SIZE_CAP;
  delete process.env.APERAS_CWD;
  delete process.env.APERAS_THREAD_SIZE_CAP;
});
afterEach(() => {
  if (savedCwd === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = savedCwd;
  if (savedCap === undefined) delete process.env.APERAS_THREAD_SIZE_CAP; else process.env.APERAS_THREAD_SIZE_CAP = savedCap;
  rmSync(base, { recursive: true, force: true });
});

/** Writes a config file (an object, or text for a malformed one) in a directory of the scratch root and gives the directory. */
function config(content: unknown, dir = 'cfg'): string {
  const where = join(base, dir);
  mkdirSync(where, { recursive: true });
  writeFileSync(join(where, 'aperas.config.json'), typeof content === 'string' ? content : JSON.stringify(content));
  return where;
}
/** A config with the id and the one mirror every case needs, and whatever `extra` adds or overrides. */
const withId = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ projectId: 'proj.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...extra });
const file = (dir: string): string => join(dir, 'aperas.config.json');
/** Writes the `aperas.graph.json` of a mirror directory (under the scratch root), `body` being its text or its object. */
function graphFile(dir: string, apeiron: string, body: unknown): void {
  mkdirSync(join(dir, apeiron), { recursive: true });
  writeFileSync(join(dir, apeiron, 'aperas.graph.json'), typeof body === 'string' ? body : JSON.stringify(body));
}

describe('the mirrors a config lists', () => {
  test('a list of one record: the paths are taken from the directory of the config, and the interval is the field of the record', () => {
    const dir = config(withId({ graphs: [{ apeiron: 'data/A', artifacts: 'md', flushIntervalMs: 500 }] }));
    const p = resolveProjectConfig(dir);
    assert.deepEqual(p.mirrors, [{ apeiron: join(dir, 'data/A'), artifacts: join(dir, 'md'), flushIntervalMs: 500, graphId: 'tree' }]);
    assert.equal(p.projectDir, dir);
    assert.equal(p.configPath, file(dir));
  });

  test('a single record stays valid as the shorthand of a list of one, and so does a plain path (Apeiron/ and artifacts/ directly under it)', () => {
    const record = resolveProjectConfig(config(withId({ graphs: { apeiron: './A', artifacts: './M' } }), 'record'));
    assert.deepEqual(record.mirrors.map((m) => [m.apeiron, m.artifacts]), [[join(base, 'record/A'), join(base, 'record/M')]]);
    const path = resolveProjectConfig(config(withId({ graphs: './here' }), 'path'));
    assert.deepEqual(path.mirrors.map((m) => [m.apeiron, m.artifacts, m.flushIntervalMs]), [[join(base, 'path/here/Apeiron'), join(base, 'path/here/artifacts'), undefined]]);
  });

  test('artifacts "" is a mirror with no projection: its artifacts directory is null, and the default one cannot be asked for', () => {
    const dir = config(withId({ graphs: [{ apeiron: 'V', artifacts: '' }] }));
    assert.equal(resolveProjectConfig(dir).mirrors[0]!.artifacts, null);
    assert.throws(() => resolveArtifactsRoot(dir), (e: Error) => e.message.startsWith(file(dir)) && /has no artifacts directory/.test(e.message));
  });

  test('the artifacts root is the one of the default mirror', () => {
    const dir = config(withId({ default: 'two.kg', graphs: [{ apeiron: 'One', artifacts: 'one-md' }, { apeiron: 'Two', artifacts: 'two-md' }] }));
    graphFile(dir, 'Two', { graphId: 'two.kg' });
    assert.equal(resolveArtifactsRoot(dir), join(dir, 'two-md'));
  });

  test('a key that begins with // is a comment: no reader looks at it', () => {
    const dir = config(withId({ '//httpPort': 52736, '//runtimeDir': '/x', '//threadSizeCap': 5, '//graphs': 'ignored' }));
    const p = resolveProjectConfig(dir);
    assert.deepEqual([p.httpPort, p.runtimeDir, p.threadSizeCap], [undefined, undefined, undefined]);
  });

  test('the parent is a path made absolute from the config, or a URL left as it is', () => {
    assert.equal(resolveProjectConfig(config(withId({ parent: '../team' }), 'p1')).parent, join(base, 'team'));
    assert.equal(resolveProjectConfig(config(withId({ parent: 'https://example.org/corp' }), 'p2')).parent, 'https://example.org/corp');
    assert.equal(resolveProjectConfig(config(withId(), 'p3')).parent, undefined);
  });
});

describe('the project id and the name', () => {
  test('projectId is required: a config without it is refused naming the file and the field', () => {
    const dir = config({ graphs: './g' });
    assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /"projectId" is required/.test(e.message));
  });

  test('a projectId that is no domain name is refused, naming the file, the field and the value', () => {
    const bad: unknown[] = ['Aperas', 'my project', 'a_b', '-a', 'a-', 'a..b', '.a', 'a.', 'id', '', 'x'.repeat(64), 5, null, ['a'], { a: 1 }];
    for (const projectId of bad) {
      const dir = config(withId({ projectId }), `bad-${bad.indexOf(projectId)}`);
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && e.message.includes('"projectId" is not valid') && e.message.includes(JSON.stringify(projectId)), JSON.stringify(projectId));
    }
  });

  test('a valid projectId is a domain name: lowercase labels of letters, digits and hyphens joined by dots', () => {
    for (const projectId of ['aperas.prj', 'a', 'notes', 'my-notes.team.prj', '0day', 'a1.b2.c3']) {
      assert.equal(resolveProjectConfig(config(withId({ projectId }), `ok-${projectId}`)).projectId, projectId);
    }
  });

  test('the name is free-form text, and the projectId when the config has none', () => {
    assert.equal(resolveProjectConfig(config(withId({ name: 'AI Twin Brain' }), 'named')).name, 'AI Twin Brain');
    assert.equal(resolveProjectConfig(config(withId(), 'unnamed')).name, 'proj.test');
    assert.equal(resolveProjectName(config(withId({ name: 'Shown' }), 'n1')), 'Shown');
    assert.equal(resolveProjectName(config(withId(), 'n2')), 'proj.test');
  });

  test('a name that is not a non-empty string is refused', () => {
    for (const name of ['', 3, null, ['x']]) {
      const dir = config(withId({ name }), `name-${JSON.stringify(name)}`);
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /"name" must be a non-empty string/.test(e.message), JSON.stringify(name));
    }
  });

  test('the page title\'s source, /api/graph, answers the name of the project of the caller\'s directory (the projectId when the config has no name)', async () => {
    const ask = async (): Promise<unknown> => handleApiRoute('/api/graph', new URLSearchParams(), 'GET', async () => '', async () => { throw new Error('no op'); });
    process.env.APERAS_CWD = config(withId({ name: 'Webapp Title' }), 'served');
    assert.deepEqual(await ask(), { status: 200, body: { name: 'Webapp Title' } });
    process.env.APERAS_CWD = config(withId(), 'served-unnamed');
    assert.deepEqual(await ask(), { status: 200, body: { name: 'proj.test' } });
  });
});

describe('the old shapes are refused with a message that names the new one', () => {
  test('the key graph is refused, naming the rename to graphs, in both of its shapes', () => {
    for (const graph of ['./g', { apeiron: './A', artifacts: './M' }]) {
      const dir = config({ projectId: 'proj.test', graph }, `old-${typeof graph}`);
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /the key "graph" is no longer read; rename it to "graphs"/.test(e.message));
    }
  });

  test('the key graph is refused even beside a graphs of the new shape', () => {
    const dir = config(withId({ graph: './g' }));
    assert.throws(() => resolveProjectConfig(dir), /rename it to "graphs"/);
  });

  test('a graphs table keyed by graph name (the old table of settings) is refused: it is not a list', () => {
    for (const graphs of [{ tree: { mirror: './t', flushIntervalMs: 5 } }, { treeviews: {} }, {}]) {
      const dir = config(withId({ graphs }), `table-${JSON.stringify(graphs).length}`);
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /"graphs" is a table keyed by graph name \(the old shape\); it is now the list of the project's mirrors/.test(e.message), JSON.stringify(graphs));
    }
  });

  test('graphs is required', () => {
    const dir = config({ projectId: 'proj.test' });
    assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /"graphs" is required/.test(e.message));
  });
});

describe('a graphs that cannot be one is an error that names the file and the record', () => {
  const refused: [string, unknown, RegExp][] = [
    ['an empty list', [], /"graphs" must list at least one mirror/],
    ['an empty plain path', '', /"graphs" must not be an empty path/],
    ['a graphs that is a number', 7, /graphs must be a record/],
    ['a graphs that is null', null, /graphs must be a record/],
    ['an item that is a string', ['A'], /graphs\[0\] must be a record/],
    ['an item that is null', [{ apeiron: 'A', artifacts: 'a' }, null], /graphs\[1\] must be a record/],
    ['a record without apeiron', [{ artifacts: 'a' }], /graphs\[0\]: "apeiron" must be a non-empty path/],
    ['an empty apeiron', [{ apeiron: '', artifacts: 'a' }], /graphs\[0\]: "apeiron" must be a non-empty path/],
    ['an apeiron that is not a string', [{ apeiron: 3, artifacts: 'a' }], /graphs\[0\]: "apeiron" must be a non-empty path/],
    ['a record without artifacts', [{ apeiron: 'A' }], /graphs\[0\]: "artifacts" must be a path \(the directory of the projection\) or ""/],
    ['an artifacts that is not a string', [{ apeiron: 'A', artifacts: null }], /graphs\[0\]: "artifacts" must be a path/],
    ['a zero interval', [{ apeiron: 'A', artifacts: 'a', flushIntervalMs: 0 }], /graphs\[0\]: "flushIntervalMs" must be a positive finite number/],
    ['a negative interval', [{ apeiron: 'A', artifacts: 'a', flushIntervalMs: -5 }], /"flushIntervalMs" must be a positive finite number/],
    ['an interval in a string', [{ apeiron: 'A', artifacts: 'a', flushIntervalMs: '3000' }], /"flushIntervalMs" must be a positive finite number/],
    ['a null interval', [{ apeiron: 'A', artifacts: 'a', flushIntervalMs: null }], /"flushIntervalMs" must be a positive finite number/],
  ];
  for (const [why, graphs, message] of refused) {
    test(why, () => {
      const dir = config(withId({ graphs }), `g-${why.replace(/\W+/g, '-')}`);
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => message.test(e.message) && e.message.startsWith(file(dir)));
    });
  }

  test('an interval that is not finite (a number past the range of a double)', () => {
    const dir = config('{ "projectId": "proj.test", "graphs": [{ "apeiron": "A", "artifacts": "a", "flushIntervalMs": 1e999 }] }');
    assert.throws(() => resolveProjectConfig(dir), /"flushIntervalMs" must be a positive finite number/);
  });

  test('a config that is not JSON, or not an object, is refused naming the file', () => {
    const bad = config('{ not json');
    assert.throws(() => resolveProjectConfig(bad), (e: Error) => e.message.startsWith(`${file(bad)} isn't valid JSON`));
    const list = config('[1, 2]', 'list');
    assert.throws(() => resolveProjectConfig(list), (e: Error) => e.message.startsWith(file(list)) && /must be a JSON object/.test(e.message));
  });

  test('httpPort and runtimeDir keep their checks', () => {
    for (const bad of [{ httpPort: 0 }, { httpPort: 70000 }, { httpPort: '80' }, { runtimeDir: '' }, { runtimeDir: 5 }]) {
      const dir = config(withId(bad), `s-${JSON.stringify(bad)}`);
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /httpPort|runtimeDir/.test(e.message), JSON.stringify(bad));
    }
  });
});

describe('the id of a graph is defined by its mirror', () => {
  test('a mirror without aperas.graph.json has the id tree', () => {
    const dir = config(withId());
    assert.equal(resolveProjectConfig(dir).mirrors[0]!.graphId, 'tree');
    assert.equal(resolveProjectConfig(dir).defaultGraph, 'tree');
  });

  test('the graphId of the file in the apeiron directory is the id, and the file in the artifacts directory is not read', () => {
    const dir = config(withId({ graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }] }));
    graphFile(dir, 'Apeiron', { graphId: 'aperas.kg' });
    graphFile(dir, 'artifacts', { graphId: 'wrong.kg' });
    const p = resolveProjectConfig(dir);
    assert.equal(p.mirrors[0]!.graphId, 'aperas.kg');
    assert.equal(p.defaultGraph, 'aperas.kg');
  });

  test('a file without the field, or an empty object, leaves the id tree', () => {
    const dir = config(withId());
    graphFile(dir, 'Apeiron', {});
    assert.equal(resolveProjectConfig(dir).mirrors[0]!.graphId, 'tree');
  });

  test('a file that is not JSON, not an object, or whose graphId is no graph name is refused naming the file', () => {
    const cases: [unknown, RegExp][] = [
      ['{ not json', /isn't valid JSON/],
      ['[1]', /must hold a JSON object/],
      [{ graphId: 'Not_A_Name' }, /"graphId" must be a valid graph name/],
      [{ graphId: 'id' }, /"graphId" must be a valid graph name/],
      [{ graphId: 7 }, /"graphId" must be a valid graph name/],
    ];
    cases.forEach(([body, message], i) => {
      const dir = config(withId(), `gf-${i}`);
      graphFile(dir, 'Apeiron', body);
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(join(dir, 'Apeiron', 'aperas.graph.json')) && message.test(e.message), String(i));
    });
  });

  test('two graphs with one id are refused, naming both mirrors', () => {
    const dir = config(withId({ default: 'a.kg', graphs: [{ apeiron: 'One', artifacts: 'o' }, { apeiron: 'Two', artifacts: 't' }] }));
    graphFile(dir, 'One', { graphId: 'a.kg' });
    graphFile(dir, 'Two', { graphId: 'a.kg' });
    assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && e.message.includes('two mirrors have the graph id "a.kg"') && e.message.includes(join(dir, 'One')) && e.message.includes(join(dir, 'Two')));
  });

  test('two mirrors without an id are two graphs of the id tree: refused, naming both mirrors', () => {
    const dir = config(withId({ default: 'tree', graphs: [{ apeiron: 'One', artifacts: 'o' }, { apeiron: 'Two', artifacts: 't' }] }));
    assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.includes('two mirrors have the graph id "tree"') && e.message.includes(join(dir, 'One')) && e.message.includes(join(dir, 'Two')) && /without aperas\.graph\.json has the id tree/.test(e.message));
  });

  test('the loader of a mirror ignores aperas.graph.json: it is no kind file', () => {
    const dir = config(withId());
    const fx = newDb();
    dumpMirror(fx.engine, dir, fx.mapping);
    graphFile(dir, 'Apeiron', { graphId: 'aperas.kg' });
    const opened = openDb(join(dir, 'Apeiron'));
    assert.deepEqual([opened.load.errors.length, opened.load.rejected.length, opened.load.warnings.length], [0, 0, 0]);
  });
});

describe('the default graph', () => {
  const two = (extra: Record<string, unknown> = {}): string => {
    const dir = config(withId({ graphs: [{ apeiron: 'One', artifacts: 'o' }, { apeiron: 'Two', artifacts: 't', flushIntervalMs: 5000 }], ...extra }), `two-${JSON.stringify(extra).length}-${Object.keys(extra).join('')}`);
    graphFile(dir, 'One', { graphId: 'one.kg' });
    graphFile(dir, 'Two', { graphId: 'two.kg' });
    return dir;
  };

  test('is optional when the project has one graph: it is that graph', () => {
    assert.equal(resolveProjectConfig(config(withId(), 'd1')).defaultGraph, 'tree');
    assert.equal(resolveProjectConfig(config(withId({ default: 'tree' }), 'd2')).defaultGraph, 'tree');
  });

  test('is required when the project has several graphs, and the refusal lists their ids', () => {
    const dir = two();
    assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /"default" is required for a project of 2 content mirrors/.test(e.message) && e.message.includes('"one.kg"') && e.message.includes('"two.kg"'));
  });

  test('names a graph by its id, and the default mirror is its record', () => {
    const dir = two({ default: 'two.kg' });
    const p = resolveProjectConfig(dir);
    assert.equal(p.defaultGraph, 'two.kg');
    assert.deepEqual(p.mirrors.map((m) => [m.graphId, m.flushIntervalMs]), [['one.kg', undefined], ['two.kg', 5000]]);
    assert.equal(resolveArtifactsRoot(dir), join(dir, 't'));
  });

  test('must name a graph of the project: an unknown id, a path and a value that is no string are refused', () => {
    for (const bad of ['three.kg', 'One', 7, null, '']) {
      const dir = two({ default: bad });
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && /"default" .* is not the id of a content mirror of the project/.test(e.message), JSON.stringify(bad));
    }
    assert.throws(() => resolveProjectConfig(config(withId({ default: 'other.kg' }), 'd3')), /is not the id of a content mirror of the project \("tree"\)/);
  });
});

describe('the graphs of the shell, made from the records of the project', () => {
  test('a mirror is a graph of its id at its directory every flushIntervalMs of its record, else 10 s; the threads and the views graph are the folders .threads and .views beside the config every 3 s', () => {
    const one = resolveProjectConfig(config(withId(), 's1'));
    const dir = one.mirrors[0]!.apeiron;
    const project = one.projectDir;
    assert.deepEqual(graphSettingsOf(one).map((g) => [g.graph, g.directory, g.flushIntervalMs, g.role, g.artifacts]), [
      ['tree', dir, DEFAULT_MAIN_FLUSH_MS, 'default', one.mirrors[0]!.artifacts],
      ['threads.proj.test', join(project, '.threads/Apeiron'), DEFAULT_PROJECT_FLUSH_MS, 'threads', join(project, '.threads/artifacts')],
      ['views.proj.test', join(project, '.views'), DEFAULT_PROJECT_FLUSH_MS, 'views', null],
    ]);
    assert.deepEqual(graphSettingsOfDirectory('/m/Apeiron', 250).map((g) => [g.graph, g.directory, g.flushIntervalMs, g.role]), [['tree', '/m/Apeiron', 250, 'default'], ['threads.scratch.test', '/m/.threads/Apeiron', 3000, 'threads'], ['views.scratch.test', '/m/.views', 3000, 'views']]);
    assert.deepEqual([DEFAULT_MAIN_FLUSH_MS, DEFAULT_PROJECT_FLUSH_MS], [10_000, 3_000]);
  });

  test('a project of several mirrors gives the graphs in the order of the config, then the threads graph and the views graph, whichever mirror is the default', () => {
    const dir = config(withId({ default: 'b.kg', graphs: [{ apeiron: 'One', artifacts: 'o', flushIntervalMs: 200 }, { apeiron: 'Two', artifacts: '' }] }), 's2');
    graphFile(dir, 'One', { graphId: 'a.kg' });
    graphFile(dir, 'Two', { graphId: 'b.kg' });
    const project = resolveProjectConfig(dir);
    const settings = graphSettingsOf(project);
    assert.deepEqual(settings.map((g) => [g.graph, g.role, g.flushIntervalMs]), [['a.kg', 'content', 200], ['b.kg', 'default', DEFAULT_MAIN_FLUSH_MS], ['threads.proj.test', 'threads', 3000], ['views.proj.test', 'views', 3000]]);
    assert.deepEqual(settings.map((g) => g.directory), [join(dir, 'One'), join(dir, 'Two'), join(dir, '.threads/Apeiron'), join(dir, '.views')]);
    assert.deepEqual(settings.map((g) => g.artifacts), [join(dir, 'o'), null, join(dir, '.threads/artifacts'), null]);
    assert.deepEqual(graphsOfProject(project).map((g) => g.graphId), ['a.kg', 'b.kg', 'threads.proj.test', 'views.proj.test']);
  });

  test('a content mirror may have any valid id the other mirrors do not have, the names threads.tree and treeviews of the legacy graphs included', () => {
    for (const legacy of ['threads.tree', 'treeviews']) {
      const dir = config(withId(), `r-${legacy}`);
      graphFile(dir, 'Apeiron', { graphId: legacy });
      const project = resolveProjectConfig(dir);
      assert.deepEqual(project.mirrors.map((m) => m.graphId), [legacy], legacy);
      assert.equal(project.defaultGraph, legacy);
    }
  });

  test('readProjectConfig reads the file it is given, wherever it is', () => {
    const dir = config(withId({ name: 'Direct' }), 'direct');
    assert.equal(readProjectConfig(file(dir)).name, 'Direct');
  });
});

describe('the project graphs: threads.<projectId> and views.<projectId>', () => {
  const ids = { threads: 'threads.proj.test', views: 'views.proj.test' };

  test('without a record in graphs they are the folders .threads and .views beside the config, with their ids implied: the shape of ProjectConfig', () => {
    const dir = config(withId(), 'pg1');
    const p = resolveProjectConfig(dir);
    assert.deepEqual(p.threads, { apeiron: join(dir, '.threads/Apeiron'), artifacts: join(dir, '.threads/artifacts'), graphId: ids.threads, role: 'threads', implicit: true });
    assert.deepEqual(p.views, { apeiron: join(dir, '.views'), artifacts: null, graphId: ids.views, role: 'views', implicit: true });
    assert.deepEqual(p.mirrors.map((m) => m.graphId), ['tree'], 'the content mirrors alone are in mirrors');
  });

  test('the ids are functions of the project id', () => {
    const p = resolveProjectConfig(config(withId({ projectId: 'notes.team' }), 'pg2'));
    assert.deepEqual([p.threads.graphId, p.views.graphId], ['threads.notes.team', 'views.notes.team']);
  });

  test('the order of the graphs is the content mirrors, then the threads graph, then the views graph', () => {
    const dir = config(withId({ default: 'b.kg', graphs: [{ apeiron: 'One', artifacts: 'o' }, { apeiron: 'Two', artifacts: 't' }] }), 'pg3');
    graphFile(dir, 'One', { graphId: 'a.kg' });
    graphFile(dir, 'Two', { graphId: 'b.kg' });
    assert.deepEqual(graphsOfProject(resolveProjectConfig(dir)).map((g) => g.graphId), ['a.kg', 'b.kg', ids.threads, ids.views]);
  });

  test('an implicit folder with an aperas.graph.json that says its implied id is accepted; one that says another id refuses the config, naming the file', () => {
    const ok = config(withId(), 'pg4');
    graphFile(ok, '.threads/Apeiron', { graphId: ids.threads });
    graphFile(ok, '.views', { graphId: ids.views });
    assert.equal(resolveProjectConfig(ok).threads.implicit, true);
    assert.equal(resolveProjectConfig(ok).views.implicit, true);
    for (const [folder, role, implied] of [['.threads/Apeiron', 'threads', ids.threads], ['.views', 'views', ids.views]] as const) {
      const dir = config(withId(), `pg5-${role}`);
      graphFile(dir, folder, { graphId: 'other.kg' });
      assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(join(dir, folder, 'aperas.graph.json')) && e.message.includes('"other.kg"') && e.message.includes(`"${implied}"`), role);
    }
  });

  test('a record in graphs whose aperas.graph.json says threads.<projectId> is the explicit threads graph: it overrides the folder, and its kind files and projection are its apeiron and artifacts', () => {
    const dir = config(withId({ graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: 'state/T', artifacts: 'state/T-md', flushIntervalMs: 700 }] }), 'pg6');
    graphFile(dir, 'state/T', { graphId: ids.threads });
    graphFile(dir, '.threads/Apeiron', { graphId: 'other.kg' }); // the default folder is not searched when a record stands for the graph
    const p = resolveProjectConfig(dir);
    assert.deepEqual(p.threads, { apeiron: join(dir, 'state/T'), artifacts: join(dir, 'state/T-md'), flushIntervalMs: 700, graphId: ids.threads, role: 'threads', implicit: false });
    assert.deepEqual(p.mirrors.map((m) => m.graphId), ['tree'], 'and it is no content mirror');
    assert.equal(p.views.implicit, true, 'the views graph is still the folder');
    assert.deepEqual(graphSettingsOf(p).map((g) => [g.graph, g.directory, g.flushIntervalMs, g.artifacts]).slice(1), [[ids.threads, join(dir, 'state/T'), 700, join(dir, 'state/T-md')], [ids.views, join(dir, '.views'), DEFAULT_PROJECT_FLUSH_MS, null]]);
  });

  test('the explicit views graph is a record with artifacts "" and the id views.<projectId>', () => {
    const dir = config(withId({ graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: 'V', artifacts: '' }] }), 'pg7');
    graphFile(dir, 'V', { graphId: ids.views });
    const p = resolveProjectConfig(dir);
    assert.deepEqual(p.views, { apeiron: join(dir, 'V'), artifacts: null, graphId: ids.views, role: 'views', implicit: false });
  });

  test('the explicit form is found by the id, whatever its place in the list', () => {
    const dir = config(withId({ graphs: [{ apeiron: 'T', artifacts: 't' }, { apeiron: 'Apeiron', artifacts: 'artifacts' }] }), 'pg8');
    graphFile(dir, 'T', { graphId: ids.threads });
    const p = resolveProjectConfig(dir);
    assert.deepEqual(p.mirrors.map((m) => m.apeiron), [join(dir, 'Apeiron')]);
    assert.equal(p.threads.apeiron, join(dir, 'T'));
    assert.equal(p.defaultGraph, 'tree');
  });

  test('the default graph cannot be a project graph: refused, naming the config; and a project of project graphs alone has no content mirror', () => {
    const dir = config(withId({ default: ids.threads }), 'pg9');
    assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.startsWith(file(dir)) && e.message.includes(`"default" "${ids.threads}" is the threads graph of the project`));
    const views = config(withId({ default: ids.views }), 'pg10');
    assert.throws(() => resolveProjectConfig(views), (e: Error) => e.message.includes('is the views graph of the project'));
    const none = config(withId({ graphs: [{ apeiron: 'T', artifacts: 't' }] }), 'pg11');
    graphFile(none, 'T', { graphId: ids.threads });
    assert.throws(() => resolveProjectConfig(none), (e: Error) => e.message.startsWith(file(none)) && /must list at least one content mirror/.test(e.message));
  });

  test('two records with the id of a project graph are refused, naming both', () => {
    const dir = config(withId({ graphs: [{ apeiron: 'Apeiron', artifacts: 'a' }, { apeiron: 'T1', artifacts: 't1' }, { apeiron: 'T2', artifacts: 't2' }] }), 'pg12');
    graphFile(dir, 'T1', { graphId: ids.threads });
    graphFile(dir, 'T2', { graphId: ids.threads });
    assert.throws(() => resolveProjectConfig(dir), (e: Error) => e.message.includes(`two mirrors have the graph id "${ids.threads}"`) && e.message.includes(join(dir, 'T1')) && e.message.includes(join(dir, 'T2')));
  });

  test('the ids belong to the project: a record of another project\'s threads graph is a content mirror', () => {
    const dir = config(withId({ default: 'threads.other.prj', graphs: [{ apeiron: 'X', artifacts: 'x' }] }), 'pg13');
    graphFile(dir, 'X', { graphId: 'threads.other.prj' });
    const p = resolveProjectConfig(dir);
    assert.deepEqual(p.mirrors.map((m) => m.graphId), ['threads.other.prj']);
    assert.equal(p.threads.implicit, true);
  });
});

describe('the cap on the size of a thread: the environment, then the config found, then the built-in', () => {
  const CAP = 'APERAS_THREAD_SIZE_CAP';

  test('a config that sets no threadSizeCap gets the built-in 200', () => {
    assert.equal(DEFAULT_THREAD_SIZE_CAP, 200);
    assert.equal(resolveEffectiveThreadSizeCap(config(withId())), 200);
  });

  test('a config that sets it gets its value', () => {
    assert.equal(resolveEffectiveThreadSizeCap(config(withId({ threadSizeCap: 37 }), 'with')), 37);
  });

  test('a config found by the walk up from below is the config found', () => {
    const dir = config(withId({ threadSizeCap: 11 }), 'walk');
    const below = join(dir, 'a/b');
    mkdirSync(below, { recursive: true });
    assert.equal(resolveEffectiveThreadSizeCap(below), 11);
  });

  test('the variable wins over the config, and an unusable variable is passed over for the config', () => {
    const dir = config(withId({ threadSizeCap: 37 }), 'env');
    process.env[CAP] = '9';
    assert.equal(resolveEffectiveThreadSizeCap(dir), 9);
    process.env[CAP] = 'many';
    assert.equal(resolveEffectiveThreadSizeCap(dir), 37);
  });
});
