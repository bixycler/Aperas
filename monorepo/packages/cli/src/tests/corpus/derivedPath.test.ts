// The derived path on a copy of the real mirror (planning/core.md, Batch 16 piece 1, Done when): the derived path of every live artifact and folder equals the `path` the files of the copy still store
// (the load ignores the field, so the test reads it from the files), except `concepts.md`, which has no parent and is refused. The real mirror is only read.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { NO_PARENT, derivePath } from '@aperas/core/shell/derivedPath';
import { makeCorpusCopy, type CorpusCopy } from '../support/corpus.ts';

describe('corpus: the derived path on a copy of the real mirror', () => {
  let copy: CorpusCopy;
  before(() => { copy = makeCorpusCopy(); });
  after(() => copy.cleanup());

  test('every live artifact and folder derives its stored path; `concepts.md` is refused', () => {
    const { engine } = copy.store;
    const marker = engine.schema.roles.tombstone!;
    const { storedPaths } = copy; // the `path` of each document, read from the files of the copy before the helper dropped it
    let checked = 0;
    const refused: string[] = [];
    const different: string[] = [];
    for (const graph of copy.store.graphs) {
      for (const id of engine.idsOfKind(graph, 'FolderNode')) {
        const record = engine.record(graph, id)!;
        if (record.fields.some((f) => f.name === marker)) continue;
        if (storedPaths.get(id) === '.' && !record.fields.some((f) => f.name === 'root')) engine.addPair(graph, id, 'root', true);
      }
      for (const kind of ['FolderNode', 'ArtifactNode']) {
        for (const id of engine.idsOfKind(graph, kind)) {
          const record = engine.record(graph, id)!;
          if (record.fields.some((f) => f.name === marker)) continue;
          const stored = storedPaths.get(id);
          if (stored === undefined) continue;
          try {
            const derived = derivePath(copy.store, graph, id);
            checked += 1;
            if (derived !== stored) different.push(`${id}: stored ${String(stored)}, derived ${derived}`);
          } catch (e) {
            assert.match((e as Error).message, new RegExp(NO_PARENT));
            refused.push(String(stored));
          }
        }
      }
    }
    console.log(`derived: ${checked} live nodes checked, refused: ${JSON.stringify(refused)}`);
    assert.deepEqual(different.slice(0, 10), [], `${different.length} differ`);
    assert.deepEqual(refused, ['concepts.md']);
    assert.ok(checked > 20, `only ${checked} derived`);
  });
});
