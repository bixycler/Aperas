// The page the service serves (`service/staticServe.ts`): `index.html` gets the object `window.__APERAS__` with the project id, the default graph id, the project name and the token (design/packaging.md,
// "Injected object"), the name is free text and cannot end the script element or be read as a replacement pattern, and the other files come as they are.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { injectionScript, serveStatic, type InjectedPage } from '../../service/staticServe';

const page: InjectedPage = { projectId: 'scratch.test', graphId: 'aperas.kg', name: 'Scratch', token: 'tok123' };

/** Reads the object back the way the browser does: the text of the script element, run with a `window`. */
function objectOf(html: string): InjectedPage {
  const match = /<script>(window\.__APERAS__ = [^]*?);<\/script>/.exec(html);
  assert.ok(match, html);
  const window: { __APERAS__?: InjectedPage } = {};
  new Function('window', match[1]!)(window);
  return window.__APERAS__!;
}

describe('the page served with its injected object', () => {
  let root = '';
  before(() => {
    root = mkdtempSync(join(tmpdir(), 'aperas-static-'));
    writeFileSync(join(root, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>');
    writeFileSync(join(root, 'app.js'), 'console.log(1);');
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test('index.html carries the project id, the graph id, the name and the token, and is never cached', async () => {
    const served = await serveStatic(root, '/', page);
    assert.equal(served!.status, 200);
    assert.equal(served!.headers['cache-control'], 'no-store');
    assert.deepEqual(objectOf(String(served!.body)), page);
    assert.ok(String(served!.body).indexOf('window.__APERAS__') < String(served!.body).indexOf('</head>'), 'the object is in the head, before the page\'s own script');
  });

  test('a name with </script> or a replacement pattern arrives as the name, and the element does not end early', async () => {
    const nasty = { ...page, name: '</script><b>$& $1 $$ x' };
    assert.ok(!injectionScript(nasty).slice('<script>'.length, -'</script>'.length).includes('<'), 'no < inside the script');
    const served = await serveStatic(root, '/index.html', nasty);
    assert.deepEqual(objectOf(String(served!.body)), nasty);
  });

  test('another file is served as it is, and a path outside the root or missing is null', async () => {
    const js = await serveStatic(root, '/app.js', page);
    assert.equal(String(js!.body), 'console.log(1);');
    assert.equal(js!.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(await serveStatic(root, '/nope.js', page), null);
    assert.equal(await serveStatic(root, '/../etc/passwd', page), null);
  });
});
