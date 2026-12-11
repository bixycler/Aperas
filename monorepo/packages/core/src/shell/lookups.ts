// The shell's maps of a literal value (planning/core.md, Batch 10; design/core.md, "Lookups by a literal value", "Handles and names", "How a path
// names one node"): a profile by its `handle`, a view by its `name`, and an artifact or a folder by its derived path. The engine keeps none of them
// ("Literal fields are properties of the record"); the shell adds them over the engine's reads, `idsOfKind` and `record`.
//   - Only a live node is in a map: the pass that builds them drops a node whose tombstone marker is set, so a tombstone, which keeps its place through `formerParent`,
//     is not found by it, and the answer for a path does not depend on the order in which two nodes came to hold it (the primitive `liveAtPath`).
//   - The `name` field is shared by a profile and a view, so the map of views is over `TreeView` alone: the lookup does not filter a kind, the map does.
//   - A key held by more than one live node answers the first holder in `compareIds` order, and `duplicates` lists the keys with more than one holder,
//     for the load to warn about. The real mirror has none.
//   - The path map is one namespace over the graphs it is told share one (the default graph alone, in the shell), and one map of its own for every other graph (a content mirror besides
//     the default one, and the threads graph: its root folder `.` and every path it shares with the default are keys of its own map, so that nothing of it is found by a path of the
//     default graph and no duplicate is raised between two graphs). A lookup with no graph asks the shared namespace; one that names a graph asks the namespace of that graph
//     (design/packaging.md, "Several content mirrors and the operations that take a path", "The address of a thread document").
//   - The key of the path map is the derived path (`derivedPath.ts`, Batch 16 piece 3): the chain of the titles along the parent chain to the marked root folder, and nothing stored. A node whose chain
//     does not reach the root has no key and is not in the map. A key depends on the titles and the containers of the ancestors, so the path maps are not kept one node at a time: a write that can change any
//     key (a node built, a `title` or the marker `root` written, an artifact or a folder put into a container or taken out of one, a tombstone, a removal, a sweep) marks them out of date, and the next
//     lookup makes them again from the engine in one pass over the artifacts and the folders. The maps of a handle and of a name are kept as before.
// The maps are rebuilt by `rebuild` (the load's) and kept by one function for each write that changes them. Nothing here writes to the engine, and
// each update is made after the engine accepted its write: it reads the engine for the state of the node and does not trust the call, so a call for a
// write the engine did not take leaves the map as the engine is. Nothing calls an update before Batch 11: the shell has no write layer yet.
import { compareIds } from '@aperas/core/apeironNgn/order';
import type { Engine, GraphName, Id, NodeRecord } from '@aperas/core/apeironNgn/interface';
import { tryDerivePath } from './derivedPath';

/** The kinds the maps hold, and the literal field each is keyed by. */
export const PROFILE_KIND = 'Profile';
export const VIEW_KIND = 'TreeView';
export const PATH_KINDS: readonly string[] = ['ArtifactNode', 'FolderNode'];
const HANDLE_FIELD = 'handle';
const NAME_FIELD = 'name';
/** The fields whose write can change the key of a node in the path map, or of one below it. */
const PATH_FIELDS: readonly string[] = ['title', 'root'];

const isPathKindId = (id: Id): boolean => id.startsWith('ArtifactNode:') || id.startsWith('FolderNode:');

/** The one place that gives the key of a node in the path map: its derived path, or `undefined` where its chain does not reach the root folder. */
export function pathKeyOf(engine: Engine, graph: GraphName, id: Id): string | undefined {
  const found = tryDerivePath({ engine }, graph, id);
  return 'path' in found ? found.path : undefined;
}

function literalOf(record: NodeRecord, field: string): string | undefined {
  const value = record.fields.find((f) => f.name === field)?.values[0];
  return typeof value === 'string' ? value : undefined;
}

export type MapName = 'handle' | 'name' | 'path';

/** A key held by more than one live node: the map, the key and every holder, by `compareIds`. */
export interface Duplicate {
  readonly map: MapName;
  readonly key: string;
  readonly ids: readonly Id[];
  /** The graph whose path map holds the key, when it is the map of one graph alone (a content mirror besides the default one); absent for the shared namespace. */
  readonly graph?: GraphName;
}

/** What a lookup by path may be limited to: the graph the node is in, and its kind (a path is a file or a directory, never both). */
export interface PathFilter {
  readonly graph?: GraphName;
  readonly kind?: string;
}

/** A key to the live ids that hold it, each list sorted by `compareIds`. */
class Holders {
  private readonly byKey = new Map<string, Id[]>();

  add(key: string, id: Id): void {
    const list = this.byKey.get(key);
    if (list === undefined) { this.byKey.set(key, [id]); return; }
    let at = list.length;
    while (at > 0 && compareIds(list[at - 1]!, id) > 0) at -= 1;
    if (list[at - 1] !== id) list.splice(at, 0, id);
  }

  delete(key: string, id: Id): void {
    const list = this.byKey.get(key);
    if (list === undefined) return;
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    if (list.length === 0) this.byKey.delete(key);
  }

  clear(): void {
    this.byKey.clear();
  }

  /** The first holder, in `compareIds` order, that the test accepts. */
  first(key: string, accept: (id: Id) => boolean = () => true): Id | undefined {
    return this.byKey.get(key)?.find(accept);
  }

  /** The keys with more than one holder, by code point. */
  many(map: MapName, graph?: GraphName): Duplicate[] {
    return [...this.byKey.entries()]
      .filter(([, ids]) => ids.length > 1)
      .sort(([a], [b]) => compareIds(a, b))
      .map(([key, ids]) => ({ map, key, ids: [...ids], ...(graph === undefined ? {} : { graph }) }));
  }

  /** The number of ids held, counting a key's every holder. */
  get count(): number {
    let n = 0;
    for (const ids of this.byKey.values()) n += ids.length;
    return n;
  }
}

/** What a node is filed under: where it lives, its kind, and its keys. */
interface Filed {
  readonly graph: GraphName;
  readonly kind: string;
  readonly handle?: string;
  readonly name?: string;
}

/** What a live artifact or folder is filed under in a path map. */
interface FiledPath {
  readonly graph: GraphName;
  readonly kind: string;
}

/** The maps, over an engine and the graphs of a mapping. */
export interface Lookups {
  /** The live profile with this handle: the first in `compareIds` order when several hold it. */
  profileByHandle(handle: string): Id | undefined;
  /** The live view with this name. A profile with the same `name` is not a view and is not found. */
  viewByName(name: string): Id | undefined;
  /** The live artifact or folder with this derived path, whatever order the nodes came to hold it in; the graph and the kind are optional filters. With no graph it answers from the shared namespace (the default graph's); with a graph, from that graph's namespace. */
  liveAtPath(path: string, filter?: PathFilter): Id | undefined;
  /** The keys with more than one live holder, in each map: by map (`handle`, `name`, `path`), then by key. */
  duplicates(): Duplicate[];
  /** The number of live nodes each map holds. */
  size(): { readonly profiles: number; readonly views: number; readonly paths: number };

  /** The load's: forget every entry and make the maps again from the graphs, in one pass over each of the four kinds. Gives the duplicates. */
  rebuild(): Duplicate[];

  /** After `build` of a node (a profile, a view, an artifact or a folder; any other kind is ignored). */
  built(graph: GraphName, id: Id): void;
  /** After a write or a clear of a field of a node, or the removal of a pair: only `handle`, `name`, `title`, `root` and the tombstone marker change a map. */
  fieldWritten(graph: GraphName, id: Id, field: string): void;
  /** After an item is put into a list or taken out of one (a move inside a list changes no key): an artifact or a folder in or out of a container changes the paths below it. */
  listChanged(item: Id): void;
  /** After `tombstone` of a node. */
  tombstoned(graph: GraphName, id: Id): void;
  /** After `revive` of a node. */
  revived(graph: GraphName, id: Id): void;
  /** After `removeNode`. */
  removed(graph: GraphName, id: Id): void;
  /** After `sweep`, with the ids it returned. */
  swept(graph: GraphName, ids: readonly Id[]): void;
  /** After `dropGraph`. */
  graphDropped(graph: GraphName): void;
}

/**
 * The maps over `engine`, for the graphs of a mapping (they must exist in the engine). Made empty; `rebuild` fills them. The kinds and the fields
 * are the shell's own (the Aperas schema), the tombstone marker is the engine's role. `shared` are the graphs whose paths are one namespace (default: the first graph of `graphs`, the default graph);
 * a graph of `graphs` that is not in it has a path map of its own.
 */
export function createLookups(engine: Engine, graphs: readonly GraphName[], shared: readonly GraphName[] = graphs.slice(0, 1)): Lookups {
  const marker = engine.schema.roles.tombstone;
  const profiles = new Holders();
  const views = new Holders();
  /** The path maps: the shared one under the key `''` (no graph name is empty), and one for each graph outside it. */
  const pathMaps = new Map<string, Holders>([['', new Holders()]]);
  const namespaceOf = (graph: GraphName): string => (shared.includes(graph) ? '' : graph);
  const pathsOf = (graph: GraphName): Holders => {
    const ns = namespaceOf(graph);
    let held = pathMaps.get(ns);
    if (held === undefined) { held = new Holders(); pathMaps.set(ns, held); }
    return held;
  };
  const filed = new Map<Id, Filed>();
  /** The live artifacts and folders in a path map, and where; made again by `ensurePaths` when `pathsStale`. */
  const pathFiled = new Map<Id, FiledPath>();
  let pathsStale = false;
  const watched = new Set<string>([HANDLE_FIELD, NAME_FIELD, ...PATH_FIELDS, ...(marker !== undefined ? [marker] : [])]);
  const isLive = (record: NodeRecord): boolean => marker === undefined || !record.fields.some((f) => f.name === marker && f.values.length > 0);

  /** Makes the path maps again from the engine: every live artifact and folder of every graph, under its derived path. */
  const ensurePaths = (): void => {
    if (!pathsStale) return;
    pathsStale = false;
    for (const held of pathMaps.values()) held.clear();
    pathFiled.clear();
    for (const graph of graphs) {
      for (const kind of PATH_KINDS) {
        for (const id of engine.idsOfKind(graph, kind)) {
          const record = engine.record(graph, id);
          if (record === undefined || !isLive(record)) continue;
          const key = pathKeyOf(engine, graph, id);
          if (key === undefined) continue;
          pathFiled.set(id, { graph, kind });
          pathsOf(graph).add(key, id);
        }
      }
    }
  };

  const drop = (id: Id): void => {
    const was = filed.get(id);
    if (was === undefined) return;
    filed.delete(id);
    if (was.handle !== undefined) profiles.delete(was.handle, id);
    if (was.name !== undefined) views.delete(was.name, id);
  };

  /** Files the node as the engine holds it now: not at all when it has no record, is not of a kind of a map, or is tombstoned. A profile or a view is filed at once; an artifact or a folder marks the path maps out of date. */
  const sync = (graph: GraphName, id: Id): void => {
    drop(id);
    const record = engine.record(graph, id);
    if (PATH_KINDS.includes(record?.kind ?? '') || pathFiled.has(id)) pathsStale = true;
    if (record === undefined) return;
    const { kind } = record;
    if (kind !== PROFILE_KIND && kind !== VIEW_KIND) return;
    if (!isLive(record)) return;
    const handle = kind === PROFILE_KIND ? literalOf(record, HANDLE_FIELD) : undefined;
    const name = kind === VIEW_KIND ? literalOf(record, NAME_FIELD) : undefined;
    filed.set(id, { graph, kind, ...(handle !== undefined ? { handle } : {}), ...(name !== undefined ? { name } : {}) });
    if (handle !== undefined) profiles.add(handle, id);
    if (name !== undefined) views.add(name, id);
  };

  /** After a removal: a removed artifact or folder that was not filed (a tombstone) can still have held the chain of a live node, so the path maps are out of date. */
  const removed = (graph: GraphName, id: Id): void => {
    sync(graph, id);
    if (isPathKindId(id)) pathsStale = true;
  };

  const duplicates = (): Duplicate[] => (ensurePaths(), [...profiles.many('handle'), ...views.many('name'), ...[...pathMaps].flatMap(([ns, held]) => held.many('path', ns === '' ? undefined : ns))]);

  return {
    profileByHandle: (handle) => profiles.first(handle),
    viewByName: (name) => views.first(name),
    liveAtPath: (path, filter = {}) => {
      ensurePaths();
      return pathMaps.get(filter.graph === undefined ? '' : namespaceOf(filter.graph))?.first(path, (id) => {
        const at = pathFiled.get(id)!;
        return (filter.graph === undefined || at.graph === filter.graph) && (filter.kind === undefined || at.kind === filter.kind);
      });
    },
    duplicates,
    size: () => (ensurePaths(), { profiles: profiles.count, views: views.count, paths: [...pathMaps.values()].reduce((n, held) => n + held.count, 0) }),

    rebuild() {
      profiles.clear(); views.clear(); filed.clear();
      for (const graph of graphs) for (const kind of [PROFILE_KIND, VIEW_KIND]) for (const id of engine.idsOfKind(graph, kind)) sync(graph, id);
      pathsStale = true;
      return duplicates();
    },

    built: sync,
    fieldWritten(graph, id, field) {
      if (watched.has(field)) sync(graph, id);
    },
    listChanged(item) {
      if (isPathKindId(item)) pathsStale = true;
    },
    tombstoned: sync,
    revived: sync,
    removed,
    swept(graph, ids) {
      for (const id of ids) removed(graph, id);
    },
    graphDropped(graph) {
      for (const [id, at] of [...filed]) if (at.graph === graph) drop(id);
      pathsStale = true;
    },
  };
}
