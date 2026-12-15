// The address prefix `aperas://<graph id>/<path>` (design/core.md, "Addressing"; design/packaging.md, "Several content mirrors and the operations that take a path", "The address of a thread document"):
//   - `aperas://id/<id>` names a node by its id and needs no graph.
//   - `aperas://<graph id>/<path>`: the id of the default graph resolves the path in the default graph; `aperas://tree/…`, the only prefix there was before the graphs had ids of their own, still means the default
//     graph, unless a content mirror besides the default one has the id `tree`; the id of another content mirror is the refusal `notDesignedYet` words: how several content mirrors are addressed is not designed yet.
//   - `aperas://threads.<projectId>/<path>` resolves the path in the threads graph, where it is relative to the root of that graph. The prefix `.threads` is the alias of this address: a path argument that is `.threads`
//     or begins `.threads/`, and the path part of `aperas://<default id>/.threads/<path>`, mean the threads graph with the prefix removed. A path with no such prefix means the default graph. The shell prints the
//     address of a node of the threads graph with the prefix added (`aperas://<default id>/.threads/<path>`), so that what it prints is what it reads.
//   - The paths of the threads graph are a namespace of their own: `coder.md` of the threads graph and `coder.md` of the default graph are two nodes.
//   - the views graph holds views and has no paths; an address that names it is refused.
//   - a string whose first segment is no graph of the project is not an address of this kind: it is read as it always was.
// The refusal is one function with one text, raised wherever an address, a path or a projection would reach another content mirror.
import type { GraphName } from '@aperas/core/apeironNgn/interface';
import { isPathGraph, type Db } from './db';

/** The alias of the address of the threads graph: the folder name the recipes of the skills use. */
export const THREADS_ALIAS = '.threads';

/** A node's place by path: the graph and the path inside it, from the root of that graph (`.` is the root folder, and the empty string too when it is read from an address). */
export interface GraphPath {
  readonly graph: GraphName;
  readonly path: string;
}

/** The path inside the threads graph that a path with the alias `.threads` means (the empty string for `.threads` itself), or null when the path has no such prefix: `a.threads`, `.threadsx` and `a/.threads/b` have none. */
export function threadsAliasRest(path: string): string | null {
  const normal = path.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (normal === THREADS_ALIAS) return '';
  return normal.startsWith(`${THREADS_ALIAS}/`) ? normal.slice(THREADS_ALIAS.length + 1) : null;
}

/** The prefix of an address by id: it names a node and no graph. */
export const ID_ADDRESS_PREFIX = 'aperas://id/';
/** The prefix every address of a tree had before the graphs had ids of their own, kept for the default graph. */
export const LEGACY_TREE_ADDRESS_PREFIX = 'aperas://tree/';

/** The text of the refusal of an operation that would reach another content mirror by a path, the root folder or the projection. `what` says what was asked, `graph` is the mirror it would reach. */
export function notDesignedYetRefusal(db: Db, graph: string, what: string): string {
  const mirror = db.mirrors.find((m) => m.graph === graph);
  const where = mirror === undefined ? '' : ` (${mirror.apeiron})`;
  const config = db.configPath === undefined ? 'the config of the project' : db.configPath;
  return `How several content mirrors are addressed is not designed yet, so ${what} is refused: the graph ${JSON.stringify(graph)}${where} is a content mirror of ${config} besides the default graph ${JSON.stringify(db.defaultGraph)}, `
    + `and a path, the root folder and the projection work on the default graph (${JSON.stringify(db.defaultGraph)}) and the threads graph only. An operation that names a node by its id (aperas://id/<id>) works on any mirror. Nothing was changed.`;
}

/** The error of `notDesignedYetRefusal`. */
export function notDesignedYet(db: Db, graph: string, what: string): Error {
  return new Error(notDesignedYetRefusal(db, graph, what));
}

/** The graph a content mirror of the project besides the default one has the id of, or undefined. The graph a caller scoped the operation to (`withPathGraph`) is not one: its paths are read. */
function otherMirror(db: Db, id: string): string | undefined {
  if (id === db.scope.pathGraph) return undefined;
  return db.mirrors.find((m) => m.graph === id && m.graph !== db.defaultGraph)?.graph;
}

/** The graph a plain path means: the one the caller scoped the operation to, else the default graph. */
export function pathScopeGraph(db: Db): GraphName {
  return db.scope.pathGraph ?? db.defaultGraph;
}

/**
 * Makes a plain path (and the address `aperas://<graph id>/<path>` of `graph`) mean a path inside the content mirror `graph` (design/packaging.md, "Graph id and paths": the route of the HTTP API names the graph), and gives back the
 * function that puts the scope as it was. The paths of a graph are a namespace of their own, so the same path means a node in each graph. The alias `.threads` still means the threads graph, and the address of the default graph
 * still means the default graph; the address of a third mirror is still refused. The scope is the store's and not the operation's, so the caller restores it when the operation has ended, whatever the way: one operation runs at a time.
 */
export function enterPathGraph(db: Db, graph: GraphName): () => void {
  if (!db.mirrors.some((m) => m.graph === graph)) throw new Error(`The graph ${JSON.stringify(graph)} is not a content mirror of this project, so no path means a node of it.`);
  const before = db.scope.pathGraph;
  db.scope.pathGraph = graph === db.defaultGraph ? undefined : graph;
  return () => { db.scope.pathGraph = before; };
}

/** `enterPathGraph` around a synchronous `run`. */
export function withPathGraph<T>(db: Db, graph: GraphName, run: () => T): T {
  const leave = enterPathGraph(db, graph);
  try { return run(); } finally { leave(); }
}

/** The place a path means when it is read from the default graph's address or from no address: the alias `.threads` selects the threads graph with the prefix removed, any other path is the default graph's. */
export function graphPathOf(db: Db, path: string): GraphPath {
  const rest = threadsAliasRest(path);
  return rest === null ? { graph: db.defaultGraph, path } : { graph: db.threadsGraph, path: rest };
}

/**
 * The place a path of a link means, read from the shared namespace of display paths: the first segment `threads.<projectId>` (the id of the threads graph, the form a link of the default graph to a thread document is written in) is the threads
 * graph with the segment removed (`.` for the graph's root folder), and any other path is what `graphPathOf` reads, the alias `.threads` included.
 */
export function graphPathOfLink(db: Db, path: string): GraphPath {
  if (path === db.threadsGraph) return { graph: db.threadsGraph, path: '.' };
  if (path.startsWith(`${db.threadsGraph}/`)) return { graph: db.threadsGraph, path: path.slice(db.threadsGraph.length + 1) };
  return graphPathOf(db, path);
}

/**
 * The place an address `aperas://<graph id>/<path>` means, or null when `ref` is no such address. The id of the default graph and the legacy `tree` (unless another mirror has that id) mean the default graph, or the threads graph
 * when the path has the alias `.threads`; `threads.<projectId>` means the threads graph. The id of another content mirror is refused, naming the graph, and so is the views graph; nothing is read or changed.
 */
export function graphPathOfAddress(db: Db, ref: string): GraphPath | null {
  if (!ref.startsWith('aperas://') || ref.startsWith(ID_ADDRESS_PREFIX)) return null;
  const rest = ref.slice('aperas://'.length);
  const slash = rest.indexOf('/');
  const graph = slash < 0 ? rest : rest.slice(0, slash);
  const path = slash < 0 ? '' : rest.slice(slash + 1);
  const other = otherMirror(db, graph);
  if (other !== undefined) throw notDesignedYet(db, other, `the address ${ref}`);
  if (graph === db.threadsGraph) return { graph: db.threadsGraph, path };
  if (graph === db.scope.pathGraph) return { graph, path };
  if (graph === db.viewsGraph) throw new Error(`The graph ${JSON.stringify(graph)} holds the views and has no paths, so the address ${ref} names nothing. A view is named by its name or its id (aperas://id/<id>). Nothing was changed.`);
  if (graph === db.defaultGraph || graph === 'tree') return graphPathOf(db, path);
  return null;
}

/** The path as a reference to it reads it where no graph is named: a path of the threads graph with the alias `.threads` in front (`.threads` for the root folder), any other path as it is. */
export function aliasedPath(db: Db, graph: GraphName | undefined, path: string): string {
  if (graph !== db.threadsGraph) return path;
  return path === '.' ? THREADS_ALIAS : `${THREADS_ALIAS}/${path}`;
}

/** The address of a path, as the breadcrumbs and the references of the shell print it: `aperas://<default id>/<path>` for a node of the default graph, `aperas://<default id>/.threads/<path>` for a node of the threads graph (the alias
 *  prefix added to the path inside the graph, so that the printed address is one the shell reads), and the node's own graph for a node of another content mirror (`id`, when given; an address that the input refuses, but one that says where the node is). */
export function treeAddressOf(db: Db, path: string, id?: string): string {
  const graph = id === undefined ? undefined : db.engine.graphOf(id);
  if (graph === db.threadsGraph) return `aperas://${db.defaultGraph}/${aliasedPath(db, graph, path)}`;
  return `aperas://${graph === undefined || isPathGraph(db, graph) ? db.defaultGraph : graph}/${path}`;
}

/** The id an argument names when it is an address by id (`aperas://id/<id>`) or a full node id, else null. */
export function idOfArgument(arg: string): string | null {
  if (arg.startsWith(ID_ADDRESS_PREFIX)) return arg.slice(ID_ADDRESS_PREFIX.length);
  return /^(BlockNode|ArtifactNode|FolderNode):/.test(arg) ? arg : null;
}

/**
 * An argument that must be a path (the argument of `track`, `ingest` and `project`): `aperas://<id of the default graph>/<path>` and `aperas://threads.<projectId>/<path>` give the graph and the path inside it, a plain path is
 * read by its alias (`.threads/<path>` is the threads graph's `<path>`, any other path is the default graph's), and an address of another content mirror, or the id of a node of one, is the refusal `what` words. A node named by an id
 * of the default or the threads graph, and an id that names no node, are left to the operation, which answers them as it always did.
 */
export function graphPathArgument(db: Db, arg: string, what: string): GraphPath {
  const tree = graphPathOfAddress(db, arg);
  if (tree !== null) return tree;
  const id = idOfArgument(arg);
  if (id !== null) {
    const graph = db.engine.graphOf(id);
    if (graph !== undefined && !isPathGraph(db, graph)) throw notDesignedYet(db, graph, what);
    return { graph: graph ?? db.defaultGraph, path: arg };
  }
  return graphPathOf(db, arg);
}
