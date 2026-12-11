// The count of live blocks of each document of the threads graph (planning/core.md, the write profile, item 1), for the `threadSize` warning that a write in a thread carries.
// `countLiveBlocks` walks the lists of containment under the document on every write, which costs 2 ms in a thread of 5000 blocks and grows with it; here the count is taken once, when the handle is made, and moved by the
// delta of each write.
//   - The engine tells the counter of every node a write may have changed (`observeChanges` of the interface); the counter keeps the blocks of the threads graph, and puts them in order when a count is asked for: for each block told, the document it stands in
//     now (climbing the container of each, as `owningArtifactId` does) is compared with the document it stood in when last seen, and if they differ the block and everything under it moves from the one count to the other. A block taken
//     out of its container (a tombstone, a removal) leaves its document; one put in comes into one; a move of a block between two documents changes the two counts. A reload makes a new handle and so counts again.
//   - What it counts is what `countLiveBlocks` counts: the nodes of the lists of containment under the document, in its graph.
//   - It counts the documents (`ArtifactNode`) of the threads graph only. For any other node the answer is `undefined` and the caller counts by the walk, as it always has.
import type { Id } from '@aperas/core/apeironNgn/interface';
import { kindOfId } from '@aperas/core/apeironNgn/ids';
import type { Db } from './db';

/** The bound on a climb, so that a cycle in the lists (a broken invariant) ends in a refusal to count and not in a hang. */
const CLIMB_LIMIT = 100_000;

export class LiveBlockCounts {
  private readonly db: Db;
  private readonly graph: string;
  private readonly containment: string | undefined;
  /** The document each counted block stood in when last seen. */
  private readonly ownerOf = new Map<Id, Id>();
  private readonly counts = new Map<Id, number>();
  /** The blocks told since the counts were last brought up to date. */
  private readonly dirty = new Set<Id>();
  private readonly stop: () => void;

  constructor(db: Db) {
    this.db = db;
    this.graph = db.threadsGraph;
    this.containment = db.engine.schema.roles.containment;
    if (this.containment !== undefined) {
      for (const artifact of db.engine.idsOfKind(this.graph, 'ArtifactNode')) this.place(artifact, artifact, false);
    }
    this.stop = db.engine.observeChanges((graph, id) => {
      if (graph === this.graph && id !== undefined && id.startsWith('BlockNode:')) this.dirty.add(id);
    });
  }

  /** Stops listening to the engine: a counter of a handle that is let go. */
  dispose(): void {
    this.stop();
    this.dirty.clear();
    this.ownerOf.clear();
    this.counts.clear();
  }

  /** The number of live blocks under the document `owner` of the threads graph; `undefined` for any other node (the caller counts it). */
  count(owner: Id): number | undefined {
    if (this.containment === undefined || kindOfId(owner) !== 'ArtifactNode' || this.db.engine.graphOf(owner) !== this.graph) return undefined;
    this.settle();
    return this.counts.get(owner) ?? 0;
  }

  /** The document the block stands in now: the first `ArtifactNode` up the containers, or `null` for a block with no document above it. */
  private climb(id: Id): Id | null {
    const { engine } = this.db;
    let current = id;
    for (let steps = 0; steps < CLIMB_LIMIT; steps++) {
      const container = engine.firstSubjectOf(this.graph, this.containment!, current);
      if (container === undefined) return null;
      const kind = kindOfId(container);
      if (kind === 'ArtifactNode') return container;
      if (kind !== 'BlockNode') return null;
      current = container;
    }
    return null;
  }

  /** Puts `root` and everything under it in the document `owner` (`null`: in none): each node's count moves from the document it stood in to this one. `self` says whether `root` itself is counted (a document is not). */
  private place(root: Id, owner: Id | null, self: boolean): void {
    const { engine } = this.db;
    const stack: Id[] = [root];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (id !== root || self) this.move(id, owner);
      if (!engine.exists(this.graph, id)) continue;
      for (const child of engine.items(this.graph, id, this.containment!)) {
        if (engine.graphOf(child) === this.graph) stack.push(child);
      }
    }
  }

  private move(id: Id, owner: Id | null): void {
    const was = this.ownerOf.get(id);
    if (was === (owner ?? undefined)) return;
    if (was !== undefined) this.counts.set(was, (this.counts.get(was) ?? 1) - 1);
    if (owner === null) this.ownerOf.delete(id);
    else {
      this.ownerOf.set(id, owner);
      this.counts.set(owner, (this.counts.get(owner) ?? 0) + 1);
    }
  }

  /** Brings the counts up to the engine, for the blocks told since the last time. */
  private settle(): void {
    if (this.dirty.size === 0) return;
    const told = [...this.dirty];
    this.dirty.clear();
    const { engine } = this.db;
    for (const id of told) {
      const now = engine.exists(this.graph, id) ? this.climb(id) : null;
      if (now === (this.ownerOf.get(id) ?? null)) continue;
      this.place(id, now, true);
    }
  }
}
