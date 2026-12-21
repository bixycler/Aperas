// The write layer (planning/core.md, Batch 11 steps 1 and 2; design/core.md, "Lookups by a literal value", "Enforcement"): the one object whose functions
// are the writes of the engine that the shell makes, each followed by the call that tells the maps of Batch 10 (`lookups.ts`). The shell writes through it
// and through nothing else, so that a map is told for every write and told only for a write the engine took.
//   - Each function calls the engine first and the map after: the engine throws before the map is touched when it refuses (`Refused`, which passes
//     through to the caller: the shell obeys the schema and writes to nodes that have a record, so a throw is a finding), and a map is never updated for a
//     write that did not happen. The maps read the node back from the engine, so a call for a write the engine took in part leaves them as the engine is.
//   - `createNode` is the one function that does not take a graph: a new node takes the graph of `graphOfNewNode` (a profile in the default graph, a view in
//     the views graph, an artifact or a folder in the graph the caller gives it, a block and what a node owns in the graph of the node they are built under). It gives the graph.
//   - `tombstoneSubtree` collects the ids of the subtree before the write, because the write takes each member out of the lists that held it and empties
//     its own, and tells the maps by id after it. The walk is the engine's: containment inside the graph, a member of another graph is not in the subtree and is not told,
//     since the engine did not tombstone it.
//   - Each function that changes the engine tells `touch` which graphs it changed, after the engine took the write and before the maps are told, so the service
//     flushes a graph that was written and none other (planning/core.md, Batch 11 step 8). A write of a graph touches that graph; a list splice also touches the graph
//     of the item, whose document states its container (`parent`); a tombstone, a removal and a sweep that removed something touch every graph, because they leave
//     the lists and the `unfolds` of the other graphs too (design/core.md, "Reads and rules across graphs"). `undefined` means every graph.
//   - `record` runs a function and gives the set of nodes the writes it made named (planning/core.md, Batch 20, piece 1), which the check of a write reads; it adds no write and changes no map.
//   - `watch`, when the caller gives one, is told every node that a write named, as a recording is, whether or not one is open (planning/core.md, Batch 21): the index of anchor names keeps itself in step by it.
//   - Nothing here reads a map.
import type { Engine, GraphName, Id, Value } from '@aperas/core/apeironNgn/interface';
import { graphOfNewNode, type NewNode } from './graphOfPath';
import type { Lookups } from './lookups';

export interface WriteLayer {
  /** Create a node in the graph the rule gives it and tell the maps; gives the graph. The kind is `node.kind`. */
  createNode(id: Id, node: NewNode): GraphName;
  /** Add a pair, or set a literal. A map that is keyed by the field is told. */
  addPair(graph: GraphName, subject: Id, field: string, value: Value): void;
  /** Clear a field of a subject. A map that is keyed by the field is told. */
  clearField(graph: GraphName, subject: Id, field: string): void;
  /** Remove one pair of a field; on an embed field the embedded node goes with it. A map that is keyed by the field is told. */
  removePair(graph: GraphName, subject: Id, field: string, value: Value): void;
  /** Insert an item into an ordered field. No map is keyed by a list. */
  insertItem(graph: GraphName, host: Id, field: string, item: Id, at?: number): void;
  /** Move an item inside an ordered field. No map is keyed by a list. */
  moveItem(graph: GraphName, host: Id, field: string, item: Id, to: number): void;
  /** Take an item out of an ordered field; the item is detached and not deleted. No map is keyed by a list. */
  removeItem(graph: GraphName, host: Id, field: string, item: Id): void;
  /** Move a node and its subtree to another graph (`Engine.moveToGraph`) and tell the maps; both graphs are written, the target as the one that receives, so that a flush writes it first. Gives the ids moved. */
  moveToGraph(id: Id, toGraph: GraphName): Id[];
  /** Tombstone a node and tell the maps. */
  tombstone(graph: GraphName, id: Id, at: string): void;
  /** Tombstone a node and its subtree over containment, and tell the maps of each member by id. */
  tombstoneSubtree(graph: GraphName, id: Id, at: string): void;
  /** Make a tombstone live again, listed in the container `host` of the same graph at `at` (the end when omitted), and tell the maps. */
  revive(graph: GraphName, id: Id, host: Id, at?: number): void;
  /** Remove a node outright and tell the maps. */
  removeNode(graph: GraphName, id: Id): void;
  /** Sweep the unreachable tombstones of a graph and tell the maps of each id removed; gives the ids. */
  sweep(graph: GraphName, olderThan?: string): Id[];
  /**
   * Runs `fn` and gives what it gives. When `fn` throws, the nodes created through this layer while it ran are taken out, newest first (the list that holds one lets it go, the
   * maps are told), and the error passes on: a command that made records and then met a refusal leaves no record of its own behind. Only the nodes `fn` created are
   * undone; a change to a node that was there before is not. A guard inside a guard undoes its own nodes when it throws, and the outer one the rest when it throws in turn.
   */
  guard<T>(fn: () => T): T;
  /**
   * Runs `fn` and gives what it gives with the set of nodes it changed (planning/core.md, Batch 20, piece 1): every node a write of the layer named while `fn` ran, as the subject of a pair or a field, the item and the host of a list change, a node created,
   * tombstoned or removed (each member of a tombstoned subtree). `before` is called once for each node that was there when `fn` began, just before the first write that names it and with `how` saying what kind of write that is
   * (`change`, or `remove` for a tombstone or a removal), so that a reader can keep what the node was; it is not called for a node `fn` created. Recordings nest: the outer one sees what the inner one saw. A throw passes through and the recording ends.
   */
  record<T>(fn: () => T, before?: (id: Id, how: ChangeKind) => void): { value: T; touched: Set<Id> };
}

/** The kind of write that first names a node in a recording: a change to it or to what it holds, or its removal. */
export type ChangeKind = 'change' | 'remove';

/** The ids of the subtree of `id` over the containment of the schema, the node first, in pre-order; the members of this graph only, each once. */
function subtreeIds(engine: Engine, graph: GraphName, id: Id): Id[] {
  const containment = engine.schema.roles.containment;
  const members: Id[] = [];
  const seen = new Set<Id>([id]);
  for (const stack = [id]; stack.length > 0; ) {
    const next = stack.pop()!;
    members.push(next);
    if (containment === undefined) continue;
    const listed = engine.values(graph, next, containment) as Id[];
    for (let i = listed.length - 1; i >= 0; i--) { // reversed, so that the first item is the next out
      const child = listed[i]!;
      if (!seen.has(child) && engine.graphOf(child) === graph) { seen.add(child); stack.push(child); }
    }
  }
  return members;
}

/** Which graphs a write changed: one graph, or `undefined` for every graph. */
export type Touch = (graph: GraphName | undefined, receiving?: boolean) => void;

/** The write layer over an engine and its maps; `touch` is told the graphs each write changed. `graphs` are the graphs of the mapping, which `guard` looks through for the container of a node it takes out; `defaultGraph` is the graph a profile and an
 *  artifact or a folder with no graph given take, and `viewsGraph` the graph of the views. */
export function createWriteLayer(engine: Engine, maps: Lookups, touch: Touch = () => {}, graphs: readonly GraphName[] = [], defaultGraph: GraphName = graphs[0] ?? 'tree', viewsGraph: GraphName = defaultGraph, watch: (id: Id) => void = () => {}): WriteLayer {
  /** The graph of an item whose document states its container; a ghost, which no graph holds, changes no file. */
  const touchItem = (item: Id): void => {
    const graph = engine.graphOf(item);
    if (graph !== undefined) touch(graph);
  };
  /** The nodes created through this layer while a guard is open, in the order they were made; a guard that ends truncates it to where it began. */
  const created: Array<{ graph: GraphName; id: Id }> = [];
  let guards = 0;
  const containment = engine.schema.roles.containment;
  /** Takes a node made by the guarded function out: from the list that holds it, then outright. An embedded node goes with its owner's pair, so its record may be gone already. */
  const undo = (graph: GraphName, id: Id): void => {
    if (!engine.exists(graph, id)) return;
    if (containment !== undefined) {
      for (const g of graphs.includes(graph) ? graphs : [graph, ...graphs]) {
        for (const host of engine.subjectsOf(g, containment, id)) {
          engine.removeItem(g, host, containment, id);
          touch(g);
          maps.listChanged(id);
        }
      }
    }
    engine.removeNode(graph, id);
    touch(undefined);
    maps.removed(graph, id);
  };
  /** The container each of `ids` is listed in, for the ones that are live now, and only when the schema has a former-container role; read before the tombstone, because the tombstone takes the node out of its container. */
  const formerContainers = (graph: GraphName, ids: readonly Id[]): Array<[Id, Id]> => {
    const field = engine.schema.roles.formerContainer;
    const marker = engine.schema.roles.tombstone;
    const out: Array<[Id, Id]> = [];
    if (field === undefined || marker === undefined || containment === undefined) return out;
    for (const id of ids) {
      const rec = engine.record(graph, id);
      if (rec === undefined || rec.fields.some((f) => f.name === marker)) continue; // no record, or a tombstone already: its former container stays as it is
      if (!engine.schema.kinds.find((k) => k.name === rec.kind)?.fields.some((f) => f.name === field)) continue; // a kind that does not declare it keeps none
      for (const g of graphs.includes(graph) ? graphs : [graph, ...graphs]) {
        const host = engine.subjectsOf(g, containment, id)[0];
        if (host !== undefined) { out.push([id, host]); break; }
      }
    }
    return out;
  };
  /** Writes the former container of each node that `formerContainers` read, now that the nodes are tombstones. */
  const keepFormer = (graph: GraphName, former: Array<[Id, Id]>): void => {
    const field = engine.schema.roles.formerContainer;
    if (field === undefined) return;
    for (const [id, host] of former) engine.addPair(graph, id, field, host);
  };
  /** The recordings that are open, the innermost last. */
  const recordings: Array<{ touched: Set<Id>; before?: (id: Id, how: ChangeKind) => void }> = [];
  /** Names `id` to every open recording; the first time a recording sees it, and not as a node it created, its reader is called, before the write. */
  const named = (id: Id, how: ChangeKind): void => {
    watch(id);
    for (const rec of recordings) {
      if (rec.touched.has(id)) continue;
      rec.touched.add(id);
      rec.before?.(id, how);
    }
  };
  return {
    record(fn, before) {
      const rec = { touched: new Set<Id>(), before };
      recordings.push(rec);
      try {
        return { value: fn(), touched: rec.touched };
      } finally {
        recordings.pop();
      }
    },
    createNode(id, node) {
      const graph = graphOfNewNode(engine, node, { defaultGraph, viewsGraph });
      watch(id);
      for (const rec of recordings) rec.touched.add(id); // a node `fn` made: there is nothing of it to keep
      engine.createNode(graph, id, node.kind);
      if (guards > 0) created.push({ graph, id });
      touch(graph);
      maps.built(graph, id);
      return graph;
    },
    guard(fn) {
      const from = created.length;
      guards++;
      try {
        return fn();
      } catch (error) {
        for (const { graph, id } of created.splice(from).reverse()) undo(graph, id);
        throw error;
      } finally {
        guards--;
        if (guards === 0) created.length = 0;
      }
    },
    addPair(graph, subject, field, value) {
      named(subject, 'change');
      engine.addPair(graph, subject, field, value);
      touch(graph);
      maps.fieldWritten(graph, subject, field);
    },
    clearField(graph, subject, field) {
      named(subject, 'change');
      engine.clearField(graph, subject, field);
      touch(graph);
      maps.fieldWritten(graph, subject, field);
    },
    removePair(graph, subject, field, value) {
      named(subject, 'change');
      engine.removePair(graph, subject, field, value);
      touch(graph);
      maps.fieldWritten(graph, subject, field);
    },
    insertItem(graph, host, field, item, at) {
      named(host, 'change');
      named(item, 'change');
      engine.insertItem(graph, host, field, item, at);
      touch(graph);
      touchItem(item);
      maps.listChanged(item);
    },
    moveItem(graph, host, field, item, to) {
      named(host, 'change');
      named(item, 'change');
      engine.moveItem(graph, host, field, item, to);
      touch(graph);
    },
    removeItem(graph, host, field, item) {
      named(host, 'change');
      named(item, 'change');
      engine.removeItem(graph, host, field, item);
      touch(graph);
      touchItem(item);
      maps.listChanged(item);
    },
    moveToGraph(id, toGraph) {
      const from = engine.graphOf(id);
      named(id, 'change');
      const moved = engine.moveToGraph(id, toGraph);
      if (moved.length === 0 || from === undefined) return moved;
      touch(toGraph, true); // the graph that receives is written before the graph that gives
      touch(from);
      for (const member of moved) { named(member, 'change'); maps.built(toGraph, member); }
      return moved;
    },
    tombstone(graph, id, at) {
      named(id, 'remove');
      const former = formerContainers(graph, [id]);
      engine.tombstone(graph, id, at);
      keepFormer(graph, former);
      touch(undefined);
      maps.tombstoned(graph, id);
    },
    revive(graph, id, host, at) {
      named(id, 'change');
      named(host, 'change');
      engine.revive(graph, id, host, at);
      touch(graph);
      maps.revived(graph, id);
      maps.listChanged(id);
    },
    tombstoneSubtree(graph, id, at) {
      const members = subtreeIds(engine, graph, id);
      for (const member of members) named(member, 'remove');
      const former = formerContainers(graph, members); // before the write: the first member leaves its container and releases its children, so the containers of the rest are gone after it
      engine.tombstoneSubtree(graph, id, at);
      keepFormer(graph, former);
      touch(undefined);
      for (const member of members) maps.tombstoned(graph, member);
    },
    removeNode(graph, id) {
      if (!engine.exists(graph, id)) return; // no record: the engine changes nothing, and so no file and no map
      named(id, 'remove');
      engine.removeNode(graph, id);
      touch(undefined);
      maps.removed(graph, id);
    },
    sweep(graph, olderThan) {
      const ids = engine.sweep(graph, olderThan);
      if (ids.length > 0) touch(undefined);
      maps.swept(graph, ids);
      return ids;
    },
  };
}
