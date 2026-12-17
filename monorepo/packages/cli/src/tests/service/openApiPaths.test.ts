// The OpenAPI file of the HTTP API v1 (`packages/cli/openapi.yaml`) and the handler agree on the routes. Every route the handler answers (the entries of `ROUTES`, and the ones it answers itself, `settings`, `batch` and the catalog's `graphs`)
// has a path in the file with its method (POST, and for the catalog GET and DELETE), and every path in the file is a route the handler answers. The file is read by a minimal reader of `paths` with no yaml dependency, so a route added to the code without
// the file, or the file without the route, fails here.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PROJECT_TWINS, ROUTES } from '../../service/httpApi';

const FILE = fileURLToPath(new URL('../../../openapi.yaml', import.meta.url));
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** The keys of `paths` and, under each, the keys that name an HTTP method: a path is a line of two spaces of indent under `paths:`, a method a line of four. Quotes around a key are dropped. */
function readPaths(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let inPaths = false;
  let current: string | undefined;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) { inPaths = /^paths:\s*$/.test(line); current = undefined; continue; }
    if (!inPaths) continue;
    const path = /^ {2}(?:"([^"]+)"|'([^']+)'|(\S+)):\s*$/.exec(line);
    if (path !== null) { current = path[1] ?? path[2] ?? path[3]!; if (found.has(current)) assert.fail(`${current} is a path twice in the file`); found.set(current, []); continue; }
    const method = /^ {4}([a-z]+):/.exec(line);
    if (method !== null && current !== undefined && METHODS.includes(method[1]!)) found.get(current)!.push(method[1]!);
  }
  return found;
}

/** The names of the body properties of the POST of each path: under `properties:` at the indent of the request body's schema (14 spaces), the keys at 16. A path with `properties: {}` has none. */
function readBodyFields(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let inPaths = false;
  let current: string | undefined;
  let inProperties = false;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) { inPaths = /^paths:\s*$/.test(line); current = undefined; inProperties = false; continue; }
    if (!inPaths) continue;
    const path = /^ {2}(?:"([^"]+)"|'([^']+)'|(\S+)):\s*$/.exec(line);
    if (path !== null) { current = path[1] ?? path[2] ?? path[3]!; found.set(current, []); inProperties = false; continue; }
    if (current === undefined) continue;
    if (/^ {14}properties:\s*$/.test(line)) { inProperties = true; continue; }
    if (/^ {14}\S/.test(line) || /^ {0,13}\S/.test(line)) inProperties = false;
    const key = inProperties ? /^ {16}([A-Za-z][A-Za-z0-9]*):/.exec(line) : null;
    if (key !== null) found.get(current)!.push(key[1]!);
  }
  return found;
}

const P = '/v1/projects/{projectId}';
/** The paths the handler answers, with the method of each: the table, plus `settings` and `batch`. */
function codePaths(): Map<string, string[]> {
  const paths = new Map<string, string[]>();
  for (const r of ROUTES) paths.set(r.level === 'graph' ? `${P}/graphs/{graphId}/${r.route}` : `${P}/${r.route}`, ['post']);
  for (const r of PROJECT_TWINS) paths.set(`${P}/${r.route}`, ['post']);
  paths.set(`${P}/ping`, ['get', 'post']); // GET answers the identity with no parameters, POST with `{}` is kept for older callers
  paths.set(`${P}/handshake`, ['post']);
  paths.set(`${P}/settings`, ['post']);
  paths.set(`${P}/graphs/{graphId}/batch`, ['post']);
  paths.set(`${P}/graphs`, ['get', 'post']);
  paths.set(`${P}/graphs/{graphId}`, ['delete']);
  paths.set('/v1/openapi.yaml', ['get']); // the two document routes, outside the project's prefix, with no credential
  paths.set('/v1/docs', ['get']);
  return paths;
}

/** The path a route has in the file: a route on content under its graph, a project-level one at the project's prefix. */
const pathOf = (r: { level: string; route: string }, twin = false): string => (r.level === 'graph' && !twin ? `${P}/graphs/{graphId}/${r.route}` : `${P}/${r.route}`);

describe('the OpenAPI file and the handler agree on the routes', () => {
  const text = readFileSync(FILE, 'utf-8');
  const spec = readPaths(text);
  const code = codePaths();

  test('every route on a graph has a twin at the project level, and every operation with a flush or reload in its request has the fields in both', () => {
    assert.deepEqual(PROJECT_TWINS.map((r) => r.op).sort(), ROUTES.filter((r) => r.level === 'graph').map((r) => r.op).sort(), 'one twin for each route on a graph');
    const fields = readBodyFields(text);
    for (const r of ROUTES) {
      for (const path of [pathOf(r), ...(r.level === 'graph' ? [pathOf(r, true)] : [])]) {
        for (const name of ['flush', 'reload']) assert.equal((fields.get(path) ?? []).includes(name), name in r.fields, `${path}: ${name}`);
      }
    }
  });

  test('the reader finds the paths of the file', () => {
    assert.ok(spec.size > 0, 'no path found under paths:');
    assert.deepEqual(readPaths('paths:\n  /a/{x}:\n    post:\n      summary: s\n  "/b":\n    get:\n    parameters:\nother:\n  /c:\n    post:\n'), new Map([['/a/{x}', ['post']], ['/b', ['get']]]));
  });

  test('every route the handler answers has its path and method in the file', () => {
    for (const [path, methods] of code) {
      assert.ok(spec.has(path), `${path} is a route of the handler and has no path in openapi.yaml`);
      assert.deepEqual(spec.get(path), methods, `${path} has the methods ${JSON.stringify(spec.get(path))} in the file and ${JSON.stringify(methods)} in the handler`);
    }
  });

  test('every path in the file is a route the handler answers', () => {
    for (const path of spec.keys()) assert.ok(code.has(path), `${path} is a path in openapi.yaml and no route of the handler`);
  });

  test('the body fields of every route in the file are the fields of the route in the handler, the twins have the field `graph`, and flush takes `graph` and reload does not', () => {
    const fields = readBodyFields(text);
    for (const r of ROUTES) {
      const path = pathOf(r);
      assert.deepEqual([...(fields.get(path) ?? [])].sort(), Object.keys(r.fields).sort(), `${path}: the properties of the file and the fields of the route`);
    }
    for (const r of PROJECT_TWINS) {
      const path = pathOf(r, true);
      assert.deepEqual([...(fields.get(path) ?? [])].sort(), Object.keys(r.fields).sort(), `${path}: the properties of the file and the fields of the twin`);
      assert.ok(Object.keys(r.fields).includes('graph'), `${path} takes graph`);
    }
    assert.deepEqual([...(fields.get(`${P}/handshake`) ?? [])].sort(), ['ops', 'pairs', 'protocol', 'projectId', 'storedShape'].sort(), 'the fields of the handshake');
    assert.ok(readBodyFields(text).get(`${P}/flush`)!.includes('graph'), 'flush takes graph');
    assert.ok(!readBodyFields(text).get(`${P}/reload`)!.includes('graph'), 'reload takes no graph');
  });
});
