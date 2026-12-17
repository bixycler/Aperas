// `projectionRefusal` (`service/projectionPath.ts`): a path argument that is a file of the projection of a graph is refused with the graph and the address that names it. The default graph, an explicit threads graph at
// `docs/graph/.threads`, the longest root winning, an argument read from inside the folder of a projection, and a path under no root (no refusal: the message stays the old one).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { projectionRefusal, type ProjectionRoot } from '../../service/projectionPath';

const roots: ProjectionRoot[] = [
  { graph: 'tree', root: '/p/artifacts', threads: false },
  { graph: 'threads.p.test', root: '/p/docs/graph/.threads', threads: true },
  { graph: 'notes.kg', root: '/p/artifacts/notes', threads: false },
];

describe('the refusal of a file of a projection', () => {
  test('the default graph: the graph and the address of the file', () => {
    assert.equal(projectionRefusal('artifacts/design/core.md', '/p', roots), "'artifacts/design/core.md' is a file of the projection of graph tree; name it by its address: aperas://tree/design/core.md");
    assert.equal(projectionRefusal('/p/artifacts/design/core.md', '/elsewhere', roots), "'/p/artifacts/design/core.md' is a file of the projection of graph tree; name it by its address: aperas://tree/design/core.md");
    assert.equal(projectionRefusal('../artifacts/design/core.md', '/p/sub', roots), "'../artifacts/design/core.md' is a file of the projection of graph tree; name it by its address: aperas://tree/design/core.md");
  });

  test('an explicit threads graph at docs/graph/.threads also gets the alias', () => {
    assert.equal(projectionRefusal('docs/graph/.threads/grapher.md', '/p', roots), "'docs/graph/.threads/grapher.md' is a file of the projection of graph threads.p.test; name it by its address: aperas://threads.p.test/grapher.md (or .threads/grapher.md)");
  });

  test('the longest root wins', () => {
    assert.match(projectionRefusal('artifacts/notes/a.md', '/p', roots)!, /graph notes\.kg; .*aperas:\/\/notes\.kg\/a\.md$/);
  });

  test('a path under no root, an address, a node id and a root itself are no file of a projection', () => {
    for (const arg of ['design/core.md', 'src/x.ts', 'aperas://tree/design/core.md', 'BlockNode:00ABC', 'artifacts', '', '../outside/artifacts.md']) assert.equal(projectionRefusal(arg, '/p', roots), null, arg);
  });

  test('read from inside the folder of a projection, a relative argument is a path of that graph as written; an absolute one is not', () => {
    assert.equal(projectionRefusal('design/core.md', '/p/artifacts', roots), null);
    assert.equal(projectionRefusal('design/core.md', '/p/artifacts/design', roots), null);
    assert.match(projectionRefusal('/p/artifacts/design/core.md', '/p/artifacts', roots)!, /aperas:\/\/tree\/design\/core\.md$/);
  });
});
