// The catalog of graphs (design/packaging.md, "The handshake over the catalog", "Dropping a graph"), without a service: the config reader takes the records of `aperas.catalog.json` after the config's own `graphs` (the order, the
// `source` of each, a project of one mirror that needs no `default` after a graph is made, a duplicate id, a project graph's id and a damaged file refused naming the file), and the files of `service/catalogApi.ts` (the mirror made with its
// stamp and its record, a failed make putting everything back, the rules of a drop and the record removed without a file deleted). Scratch projects only.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readProjectConfig } from '@aperas/core/graphConfig';
import { checkCreate, checkDrop, listGraphs, removeFromCatalog, writeNewGraph } from '../../service/catalogApi';

describe('the catalog of graphs', () => {
  let root: string;
  let configPath: string;
  const writeConfig = (extra: Record<string, unknown> = {}): void => writeFileSync(configPath, JSON.stringify({ projectId: 'cat.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...extra }));
  const catalogFile = (): string => join(root, 'aperas.catalog.json');
  const project = () => readProjectConfig(configPath);
  /** Makes a graph through the files, as the service does, and reads the project again. */
  const make = (id: string): ReturnType<typeof project> => { checkCreate(project(), id); writeNewGraph(project(), id); return project(); };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-catalog-')));
    configPath = join(root, 'aperas.config.json');
    mkdirSync(join(root, 'Apeiron'));
    writeConfig();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('a project with no catalog file has the config\'s graphs alone', () => {
    const p = project();
    assert.deepEqual([p.mirrors.map((m) => m.graphId), p.catalog], [['tree'], []]);
    assert.deepEqual(listGraphs(p).graphs.map((g) => [g.graphId, g.default, g.source]), [['tree', true, 'config']]);
  });

  test('a graph made is read after the config\'s, the default stays the config\'s one and a project of one mirror needs no "default" key', () => {
    const p = make('wiki.kg');
    assert.deepEqual([p.mirrors.map((m) => m.graphId), p.catalog, p.defaultGraph], [['tree', 'wiki.kg'], ['wiki.kg'], 'tree']);
    assert.deepEqual(listGraphs(p).graphs.map((g) => [g.graphId, g.default, g.source, g.apeiron, g.artifacts]), [['tree', true, 'config', 'Apeiron', 'artifacts'], ['wiki.kg', false, 'catalog', 'graphs/wiki.kg/Apeiron', 'graphs/wiki.kg/artifacts']]);
    assert.equal(readFileSync(configPath, 'utf-8').includes('wiki.kg'), false, 'the config is not written');
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'graphs', 'wiki.kg', 'Apeiron', 'aperas.graph.json'), 'utf-8')), { graphId: 'wiki.kg', storedShape: 2 });
    assert.deepEqual(make('b.kg').catalog, ['wiki.kg', 'b.kg'], 'in the order they were made');
  });

  test('a project of two config mirrors still needs "default", and a catalog graph does not count toward it', () => {
    mkdirSync(join(root, 'Other'));
    writeFileSync(join(root, 'Other', 'aperas.graph.json'), JSON.stringify({ graphId: 'other.kg' }));
    writeConfig({ graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: 'Other', artifacts: '' }] });
    assert.throws(() => project(), /"default" is required for a project of 2 content mirrors/);
  });

  test('a record of the catalog with a graph id the config has, the id of a project graph, a damaged file and a bad record are refused naming the catalog file', () => {
    make('wiki.kg');
    const record = { apeiron: 'graphs/wiki.kg/Apeiron', artifacts: 'graphs/wiki.kg/artifacts' };
    writeFileSync(join(root, 'graphs', 'wiki.kg', 'Apeiron', 'aperas.graph.json'), JSON.stringify({ graphId: 'threads.cat.test' }));
    assert.throws(() => project(), /aperas\.catalog\.json: the graph "threads\.cat\.test".*threads graph/);
    writeFileSync(join(root, 'graphs', 'wiki.kg', 'Apeiron', 'aperas.graph.json'), JSON.stringify({}));
    writeFileSync(catalogFile(), JSON.stringify({ graphs: [record] }));
    assert.throws(() => project(), /two mirrors have the graph id "tree"/);
    writeFileSync(catalogFile(), '{nope');
    assert.throws(() => project(), /aperas\.catalog\.json isn't valid JSON/);
    writeFileSync(catalogFile(), JSON.stringify({ graphs: 'x' }));
    assert.throws(() => project(), /aperas\.catalog\.json: "graphs" must be a list/);
    writeFileSync(catalogFile(), JSON.stringify({ graphs: [{ apeiron: 3 }] }));
    assert.throws(() => project(), /aperas\.catalog\.json: graphs\[0\]: "apeiron" must be a non-empty path/);
  });

  test('a graph is refused when its id is no graph name (400), is a graph already, a project graph or has its directory there (409); nothing is made', () => {
    const p = project();
    assert.throws(() => checkCreate(p, 'Not A Name'), (e: any) => e.status === 400);
    assert.throws(() => checkCreate(p, 'tree'), (e: any) => e.status === 409 && /has a graph "tree" already/.test(e.message));
    assert.throws(() => checkCreate(p, 'threads.cat.test'), (e: any) => e.status === 409);
    mkdirSync(join(root, 'graphs', 'left.kg'), { recursive: true });
    assert.throws(() => checkCreate(p, 'left.kg'), (e: any) => e.status === 409 && /by hand/.test(e.message));
    assert.equal(existsSync(catalogFile()), false);
  });

  test('a make that fails part way puts everything back: the directory removed and the catalog file as it was', () => {
    make('wiki.kg');
    const before = readFileSync(catalogFile(), 'utf-8');
    const p = project();
    mkdirSync(join(root, 'graphs', 'b.kg'), { recursive: true });
    writeFileSync(join(root, 'graphs', 'b.kg', 'Apeiron'), 'a file where the directory goes');
    // `checkCreate` would refuse the id (its directory is there), which is the point of the check; the make itself is tried straight to see that a failure undoes its own work
    assert.throws(() => writeNewGraph(p, 'b.kg'));
    assert.equal(readFileSync(catalogFile(), 'utf-8'), before, 'the catalog is as it was');
    assert.equal(existsSync(join(root, 'graphs', 'b.kg')), false, 'the directory the make was in is removed');
  });

  test('the rules of a drop: only a graph of the catalog; a graph of the config, a project graph and an unknown id are not', () => {
    const p = make('wiki.kg');
    assert.doesNotThrow(() => checkDrop(p, 'wiki.kg'));
    assert.throws(() => checkDrop(p, 'tree'), (e: any) => e.status === 422 && /by hand/.test(e.message));
    assert.throws(() => checkDrop(p, 'threads.cat.test'), (e: any) => e.status === 422);
    assert.throws(() => checkDrop(p, 'views.cat.test'), (e: any) => e.status === 422);
    assert.throws(() => checkDrop(p, 'none.kg'), (e: any) => e.status === 404);
  });

  test('the record leaves the catalog and no file is deleted; the last record takes the file with it, and the undo puts it back', () => {
    make('wiki.kg');
    const p = make('b.kg');
    const both = readFileSync(catalogFile(), 'utf-8');
    const undo = removeFromCatalog(p, 'wiki.kg');
    assert.deepEqual(project().catalog, ['b.kg']);
    undo();
    assert.equal(readFileSync(catalogFile(), 'utf-8'), both);
    removeFromCatalog(p, 'wiki.kg');
    removeFromCatalog(project(), 'b.kg');
    assert.equal(existsSync(catalogFile()), false);
    assert.deepEqual(project().catalog, []);
    assert.ok(existsSync(join(root, 'graphs', 'wiki.kg', 'Apeiron', 'aperas.graph.json')), 'the files are kept');
  });
});
