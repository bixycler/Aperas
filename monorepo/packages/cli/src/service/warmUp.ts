/**
 * The warm-up of the service (planning/core.md, the write profile, item 6): the first writes after a start pay the JIT of the whole write path, 2 to 10 times what the same write costs a moment later (a first `update` 7 ms more, a first
 * insert of eleven nodes 12 ms more). The service runs that path once before it answers its first request, on a store of its own, a throwaway one that holds two documents it makes (one in the project's graph, one in the threads
 * graph) and no node of the project: the same `insert` and `update` the requests run (`runInsert`, `runUpdate`), under the same record of the write layer and the same check of the write (`startWriteWatch`), and the count of the
 * threads graph (`LiveBlockCounts`). Nothing of it reaches the graph of the project, a file or the log of operations. A warm-up that fails is a start that goes on: it only warms.
 */
import { newDb, type Db } from '@aperas/core/shell/db';
import { createNode, wrap } from '@aperas/core/shell/node';
import { startWriteWatch } from '@aperas/core/shell/linkIntegrity';
import { LiveBlockCounts } from '@aperas/core/shell/liveCounts';
import { generateNodeId } from '@aperas/core/snowflake';
import { runInsert } from '../kgInsert';
import { runUpdate } from '../kgUpdate';

/** How many times the path is run: the engine of the runtime promotes a function after a few calls, and the first request must find the promoted one. */
export const WARM_UP_ROUNDS = 4;

/** One write as the service runs it: under the record of the write layer, then the check of the write. */
function checked<T extends object>(db: Db, run: () => T): T {
  const watch = startWriteWatch(db);
  const { value, touched } = db.write.record(run, watch.before);
  watch.finish(touched);
  return value;
}

const createdIdOf = (line: string): string => line.split('  ')[0]!.replace('aperas://id/', '');

function warmDocument(db: Db, counts: LiveBlockCounts, graph: string | undefined): void {
  const document = createNode(db, `ArtifactNode:${generateNodeId()}`, graph === undefined ? {} : { graph });
  (document as unknown as { title: string }).title = 'warm-up.md';
  const documentId = (document as unknown as { id: string }).id;
  const first = createdIdOf(checked(db, () => runInsert(db, { path: documentId, markdown: `# Warm up\n\n- **One**: the first item, citing [the document](aperas://id/${documentId}) and some words after it\n- Two\n  - a child\n` })).lines[0]!);
  const heading = wrap(db, first) as unknown as { children?: Array<{ id: string }> };
  const item = heading.children?.[0]?.id;
  if (item === undefined) return;
  for (let i = 0; i < 6; i++) {
    checked(db, () => runUpdate(db, { path: item, markdown: `**One**: the first item, citing [the document](aperas://id/${documentId}) and some words after it ${i}`, textOnly: true }));
    counts.count(documentId);
  }
  const subtree = ['- **Bench**: a subtree', ...Array.from({ length: 10 }, (_, k) => `  - child ${k} with [a link](aperas://id/${documentId}) and some words after it`)].join('\n') + '\n';
  const created = createdIdOf(checked(db, () => runInsert(db, { path: first, markdown: subtree })).lines[0]!);
  checked(db, () => runUpdate(db, { path: created, markdown: subtree.replace('a subtree', 'a subtree again'), textOnly: false }));
  counts.count(documentId);
  checked(db, () => runUpdate(db, { path: created, markdown: '- **Bench**: only this remains\n', textOnly: false })); // the removal of blocks, as a reconcile makes it
  counts.count(documentId);
}

/** Runs the write path on a throwaway store `rounds` times; gives the milliseconds it took, and the error that stopped it, if one did. Never throws. */
export function warmUp(rounds: number = WARM_UP_ROUNDS): { ms: number; error?: string } {
  const began = performance.now();
  for (let round = 0; round < rounds; round++) {
    try {
      const db = newDb();
      const counts = new LiveBlockCounts(db);
      try {
        warmDocument(db, counts, undefined);
        warmDocument(db, counts, db.threadsGraph);
      } finally {
        counts.dispose();
      }
    } catch (err: any) {
      return { ms: performance.now() - began, error: err?.message ?? String(err) }; // it only warms
    }
  }
  return { ms: performance.now() - began };
}
