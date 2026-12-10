// The index of anchor names (planning/core.md, Batch 21): for each graph, the names that a live `BlockNode` carries as an embedded anchor (`<a name='X' class='aperas-anchor ...'>`), each name to the live blocks that hold it.
// The slug-path collision guard of a write (`rejectSlugPathCollisions`, `shell/node.ts`) reads it, so that it asks about the names of the changed blocks and no longer derives the path of every block of the graph.
//   - A name is held by a heading in its `treeAnchor` prop and by a list item or a paragraph in its `text`, outside a code span (`extractAnchorNames`); no other block type holds one (design/linking.md, "Anchors").
//   - It is kept in step through the changed set of the write layer: the layer names every node that a write touched (`WriteLayer.watch`), and the index files the block again before it answers, so that a query never sees a write the layer
//     did not tell it. A node that is not a block is read as the owner of a prop (an embedded `StringProp` that is changed alone). A node with no record, or a tombstone, is not in the index.
//   - It is made from the store at load (`rebuild`, which `openDb` and the migration call) and again when more nodes have been named than a rebuild costs.
//   - The index holds the anchor names only. A path is derived from the title chain and is never stored, and a rename of a heading changes the paths of every block below it without a write to them, so no map of paths could be kept in step by a changed set.
import { compareIds } from '@aperas/core/apeironNgn/order';
import type { Engine, GraphName, Id } from '@aperas/core/apeironNgn/interface';
import { extractAnchorNames, HEADING_TREE_ANCHOR_PROP } from '../astParser';

export interface AnchorIndex {
  /** The live blocks of the graph that hold the anchor name, sorted by `compareIds`; none when no block holds it. */
  holders(graph: GraphName, name: string): readonly Id[];
  /** The anchor names of a live block as the store holds them now. */
  namesOf(graph: GraphName, id: Id): string[];
  /** Makes the index again from the store: every live block of every graph. */
  rebuild(): void;
  /** The write layer's: a write named this node. */
  mark(id: Id): void;
  /** The number of (name, block) entries the index holds, after it has taken what the layer named. */
  size(): number;
  /** Every entry as a line `graph<TAB>name<TAB>id`, sorted: what a test compares with the index of a rebuild. */
  dump(): string[];
}

/** More nodes named since the last query than this make it cheaper to read every block again than to read each node named. */
const REBUILD_AFTER = 20_000;

export function createAnchorIndex(engine: Engine, graphs: readonly GraphName[]): AnchorIndex {
  const marker = engine.schema.roles.tombstone;
  const byName = new Map<GraphName, Map<string, Id[]>>();
  const filed = new Map<Id, { graph: GraphName; names: string[] }>();
  const dirty = new Set<Id>();
  let stale = true;

  const holdersOf = (graph: GraphName): Map<string, Id[]> => {
    let held = byName.get(graph);
    if (held === undefined) { held = new Map(); byName.set(graph, held); }
    return held;
  };
  const add = (graph: GraphName, name: string, id: Id): void => {
    const held = holdersOf(graph);
    const list = held.get(name);
    if (list === undefined) { held.set(name, [id]); return; }
    let at = list.length;
    while (at > 0 && compareIds(list[at - 1]!, id) > 0) at -= 1;
    if (list[at - 1] !== id) list.splice(at, 0, id);
  };
  const remove = (graph: GraphName, name: string, id: Id): void => {
    const held = byName.get(graph);
    const list = held?.get(name);
    if (held === undefined || list === undefined) return;
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    if (list.length === 0) held.delete(name);
  };

  /** The anchor names a block carries, read from the engine: the `treeAnchor` prop of a heading, the text of a list item or a paragraph. */
  const readNames = (graph: GraphName, id: Id): string[] | undefined => {
    if (!engine.exists(graph, id)) return undefined;
    if (marker !== undefined && engine.first(graph, id, marker) !== undefined) return undefined; // a tombstone is no live block
    const type = engine.first(graph, id, 'type');
    if (type === 'heading') {
      for (const prop of engine.values(graph, id, 'props') as Id[]) {
        if (engine.first(graph, prop, 'key') !== HEADING_TREE_ANCHOR_PROP) continue;
        const value = engine.first(graph, prop, 'value');
        return typeof value === 'string' && value !== '' ? extractAnchorNames(value) : [];
      }
      return [];
    }
    if (type === 'paragraph' || type === 'listItem') {
      const text = engine.first(graph, id, 'text');
      return typeof text === 'string' && text !== '' ? extractAnchorNames(text) : [];
    }
    return [];
  };

  const unfile = (id: Id): void => {
    const was = filed.get(id);
    if (was === undefined) return;
    filed.delete(id);
    for (const name of was.names) remove(was.graph, name, id);
  };

  /** Files the block as the store holds it now: not at all when it is gone, dead or holds no anchor. */
  const sync = (id: Id): void => {
    unfile(id);
    const graph = engine.graphOf(id);
    if (graph === undefined) return;
    const names = readNames(graph, id);
    if (names === undefined || names.length === 0) return;
    const unique = [...new Set(names)];
    filed.set(id, { graph, names: unique });
    for (const name of unique) add(graph, name, id);
  };

  const rebuild = (): void => {
    byName.clear(); filed.clear(); dirty.clear();
    stale = false;
    for (const graph of graphs) for (const id of engine.idsOfKind(graph, 'BlockNode')) {
      const names = readNames(graph, id);
      if (names === undefined || names.length === 0) continue;
      const unique = [...new Set(names)];
      filed.set(id, { graph, names: unique });
      for (const name of unique) add(graph, name, id);
    }
  };

  /** The block that owns a node a write named, when it is not a block itself: the host of an embedded prop. */
  const ownerOf = (id: Id): Id | undefined => {
    const graph = engine.graphOf(id);
    if (graph === undefined) return undefined;
    return engine.subjectsOf(graph, 'props', id)[0];
  };

  const ensure = (): void => {
    if (stale) { rebuild(); return; }
    if (dirty.size === 0) return;
    const ids = [...dirty];
    dirty.clear();
    for (const id of ids) {
      if (id.startsWith('BlockNode:')) { sync(id); continue; }
      const owner = ownerOf(id);
      if (owner !== undefined && owner.startsWith('BlockNode:')) sync(owner);
    }
  };

  return {
    holders(graph, name) {
      ensure();
      return byName.get(graph)?.get(name) ?? [];
    },
    namesOf(graph, id) {
      ensure();
      const was = filed.get(id);
      return was !== undefined && was.graph === graph ? was.names : [];
    },
    rebuild,
    mark(id) {
      if (stale) return; // the next query reads every block
      dirty.add(id);
      if (dirty.size > REBUILD_AFTER) { dirty.clear(); stale = true; }
    },
    dump() {
      ensure();
      const lines: string[] = [];
      for (const [graph, held] of byName) for (const [name, list] of held) for (const id of list) lines.push(`${graph}\t${name}\t${id}`);
      return lines.sort();
    },
    size() {
      ensure();
      let n = 0;
      for (const held of byName.values()) for (const list of held.values()) n += list.length;
      return n;
    },
  };
}
