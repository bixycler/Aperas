// The engine-side handle of the shell (planning/core.md, Batch 11 steps 1 and 2; design/core.md, "Existence", "Handles and names", "No set of live ids"):
// the engine, the maps of Batch 10, the mapping of the mirror's files, the graph list and the write layer, in one value; `openDb` makes it from a mirror
// on disk and `newDb` makes an empty one for tests. Beside it, the reads the shell makes of the engine that no engine operation gives alone:
//   - `graphOfId` and `nodeExists`: a node exists when a document stands for it (`graphOf(id) !== undefined`); a ghost, named only by the `children` of its
//     parent or by a pair, does not exist.
//   - `allIdsOfKind` and `liveIdsOfKind`: the ids of a kind over all the graphs of the mapping, sorted by id (the engine lists a graph in insertion order and
//     keeps no set of live ids); the live ones are those without the tombstone marker.
//   - `liveDocumentIdsOfKind`: the live ids of a kind whose document has a record and a title, sorted by id; the list a sweep of artifacts or of folders
//     walks (a node named only by the `children` of its parent has no record and is in no list of the engine, so it is not in this one either).
//   - `backlinksOf`: the subjects whose field holds a node, from every graph, sorted by id (the engine's `subjectsOf` names one graph).
//   - `isThreadScoped`: whether the node is in the threads graph, the project's own graph of the thread documents (`threads.<projectId>`).
// The shell runs on it (Batch 11, the flip). Settings, warnings and the problems of the load are returned and not printed: what the service does with
// `rejected` and `errors` is the service's; `loadRefusal` words the refusal.
import { createEngine } from '@aperas/core/apeironNgn/engine';
import type { Engine, GraphName, Id } from '@aperas/core/apeironNgn/interface';
import { compareIds } from '@aperas/core/apeironNgn/order';
import { getArtifactsDir } from '../artifacts';
import { DEFAULT_GRAPH_ID, DEFAULT_MAIN_FLUSH_MS, HELPER_PROJECT_ID, graphSettingsOfDirectory, implicitProjectGraphSettings, resolveProjectConfig, type GraphSettings } from '../graphConfig';
import { APERAS_SCHEMA } from './aperasSchema';
import { tryDerivePath } from './derivedPath';
import { createLookups, type Duplicate, type Lookups } from './lookups';
import { createMirrorGraphs, graphsOf, mirrorMapping, type MirrorMapping } from './mirrorFiles';
import { loadMirror, type LoadOptions, type LoadResult } from './mirrorLoad';
import { createWriteLayer, type WriteLayer } from './writeLayer';
import { createAnchorIndex, type AnchorIndex } from './anchorIndex';

/** A content mirror of the project as the shell holds it: its graph, its directory and its artifacts root (see `GraphSettings.artifacts`). */
export interface DbMirror {
  readonly graph: GraphName;
  readonly apeiron: string;
  readonly artifacts: string | null | undefined;
}

/** The handle: everything the shell holds of the graph in memory. */
export interface Db {
  readonly engine: Engine;
  readonly maps: Lookups;
  /** The anchor names of the live blocks, kept in step by the write layer (`anchorIndex.ts`). */
  readonly anchors: AnchorIndex;
  /** The files of the mirror. A relative file is taken from the root a dump or a load is given. */
  readonly mapping: MirrorMapping;
  /** The settings the mapping was made from: the directory and the flush interval of each graph. */
  readonly settings: readonly GraphSettings[];
  /** The graphs of the mapping, in the order it names them. */
  readonly graphs: readonly GraphName[];
  /** The content mirrors, in the order of the config: the default one and the others. */
  readonly mirrors: readonly DbMirror[];
  /** The id of the default graph: the one a path without a graph means. */
  readonly defaultGraph: GraphName;
  /** The id of the threads graph, `threads.<projectId>`: the graph of the thread documents, which the alias `.threads` selects. */
  readonly threadsGraph: GraphName;
  /** The id of the views graph, `views.<projectId>`: the graph of the `TreeView` nodes. It has no paths. */
  readonly viewsGraph: GraphName;
  /** The config the settings were made from, for the words of a refusal; absent for a handle that was given none (the tests'). */
  readonly configPath?: string;
  /** The writes of the engine that the shell makes, each telling the maps. */
  readonly write: WriteLayer;
  /** The graphs written through `write` since the caller last took one out: the service flushes a graph that is here and takes it out when its files are written. A load changes none. */
  readonly changed: Set<GraphName>;
  /** The graphs among `changed` that received a node moved out of another graph (`write.moveToGraph`): a flush writes these first, so that a crash between the files leaves the moved record in both and in none missing. Taken out when the graph's files are written. */
  readonly receiving: Set<GraphName>;
  /** The callbacks told, as each write is made, the id of every node the write named (the write layer's `watch`, whether or not a recording is open). A holder of derived state (the link status of the service) adds its own and settles what it was told when the operation ends; a callback must only note the id. */
  readonly watchers: Array<(id: Id) => void>;
  /** The graph the operation running now was scoped to by its caller (the route of the HTTP API names one): a path without a graph means that graph's path and not the default graph's. Unset, a path means the default graph, as the command line has it. Only `withPathGraph` sets it.
   *  `routeGraph` is the graph a route named, the default graph included (where `pathGraph` is then unset): a no-path sweep of the file operations covers that graph alone, and with no route (the command line) every graph that has a files folder. */
  readonly scope: { pathGraph?: GraphName; routeGraph?: GraphName };
}

/** The settings of a mirror at `root` with the layout of an implicit project: the main graph at `root`, the threads graph in `.threads/Apeiron` and the views graph in `.views`, in the directory that holds `root`. */
export function defaultSettings(root: string, projectId: string = HELPER_PROJECT_ID): GraphSettings[] {
  return graphSettingsOfDirectory(root, undefined, DEFAULT_GRAPH_ID, projectId);
}

function handle(engine: Engine, settings: readonly GraphSettings[], configPath?: string): Db {
  const mapping = mirrorMapping(settings);
  const graphs = graphsOf(mapping);
  const mirrors = settings.filter((s) => s.role === 'default' || s.role === 'content').map((s): DbMirror => ({ graph: s.graph, apeiron: s.directory, artifacts: s.artifacts }));
  const defaultGraph = settings.find((s) => s.role === 'default')?.graph;
  if (defaultGraph === undefined) throw new Error('the settings of the graphs name no default graph');
  const threadsGraph = settings.find((s) => s.role === 'threads')?.graph;
  const viewsGraph = settings.find((s) => s.role === 'views')?.graph;
  if (threadsGraph === undefined || viewsGraph === undefined) throw new Error('the settings of the graphs name no threads graph or no views graph');
  const maps = createLookups(engine, graphs, [defaultGraph]); // the paths of the default graph are the shared namespace; every other graph (a content mirror, the threads graph) has one of its own
  const changed = new Set<GraphName>();
  const receiving = new Set<GraphName>();
  const touch = (graph: GraphName | undefined, receives?: boolean): void => { if (graph === undefined) for (const g of graphs) changed.add(g); else { changed.add(graph); if (receives) receiving.add(graph); } };
  const anchors = createAnchorIndex(engine, graphs);
  const watchers: Array<(id: Id) => void> = [];
  return { engine, maps, anchors, mapping, settings, graphs, mirrors, defaultGraph, threadsGraph, viewsGraph, ...(configPath === undefined ? {} : { configPath }), write: createWriteLayer(engine, maps, touch, graphs, defaultGraph, viewsGraph, (id) => { anchors.mark(id); for (const w of watchers) w(id); }), changed, receiving, watchers, scope: {} };
}

/** What `openDb` gives besides the handle. */
export interface Opened {
  readonly db: Db;
  /** The load's result: `rejected` and `errors` are the caller's to act on. */
  readonly load: LoadResult;
  /** Every warning to print once: the load's, then one for each key held by more than one live node. */
  readonly warnings: readonly string[];
  /** The keys held by more than one live node, as the maps give them. */
  readonly duplicates: readonly Duplicate[];
}

/** How many ids a refusal printed on a terminal names: the rest is counted, and the full list goes to the log. */
export const REFUSAL_SHOWN_IDS = 20;

/**
 * The refusal a load that did not read the mirror in full deserves, naming the files and ids; nothing when it read every document. A flush after such a load would write each file whole and remove what was skipped.
 * With `limit`, the text names at most that many ids in all (the duplicated ones first, then the ones the engine refused) and says how many are left out, and `fullListIn` (where the full text is written) is named in it;
 * without it, every id is named, for the log.
 */
export function loadRefusal(load: LoadResult, options: { limit?: number; fullListIn?: string } = {}): string | undefined {
  const total = load.rejected.length + load.errors.length;
  if (total === 0) return undefined;
  const limit = options.limit ?? Infinity;
  const rejected = load.rejected.slice(0, limit);
  const errors = load.errors.slice(0, Math.max(0, limit - rejected.length));
  const parts: string[] = [];
  if (load.rejected.length > 0) parts.push(`${load.rejected.length} id(s) carried by more than one document, none kept: ${rejected.map((r) => `${r.id} (${r.files.join(', ')})`).join('; ')}`);
  if (load.errors.length > 0 && errors.length > 0) parts.push(`${load.errors.length} document(s) the engine refused: ${errors.map((e) => `${e.subject} (${e.class}: ${e.message})`).join('; ')}`);
  else if (load.errors.length > 0) parts.push(`${load.errors.length} document(s) the engine refused (not listed here)`);
  const shown = rejected.length + errors.length;
  const left = shown < total ? ` — ${shown} of ${total} named, ${total - shown} more not shown${options.fullListIn ? `; the full list is in ${options.fullListIn}` : ''}` : '';
  // A stored `path` is the mark of a mirror that `aperas migrate` has not changed: the schema no longer declares it, and the load is strict about it.
  const stored = load.errors.filter((e) => / declares no field path$/.test(e.message)).length;
  const hint = stored === 0 ? '' : ` — ${stored} of them carry a stored \`path\`, which a mirror that \`aperas migrate\` has not changed still holds: run \`aperas migrate\` on it first`;
  return `the mirror was not read in full — ${parts.join(' — ')}${left}${hint}`;
}

/** The one warning of the load for the live artifacts and folders whose path cannot be derived (design/core.md, "A path that cannot be derived"): each is named with why; nothing when every one derives. */
function warningOfUnderivable(db: Db): string | undefined {
  const { engine } = db;
  const marker = engine.schema.roles.tombstone;
  const named: string[] = [];
  for (const graph of pathGraphs(db)) {
    for (const kind of ['ArtifactNode', 'FolderNode']) {
      for (const id of engine.idsOfKind(graph, kind)) {
        if (marker !== undefined && engine.first(graph, id, marker) !== undefined) continue;
        const found = tryDerivePath(db, graph, id);
        if ('why' in found) named.push(`${id} (${found.why})`);
      }
    }
  }
  return named.length === 0 ? undefined : `${named.length} live artifact(s) or folder(s) have no derivable path and cannot be projected or ingested until they have a parent: ${named.join('; ')}`;
}

const warningOfDuplicate = (d: Duplicate): string => `the ${d.map} ${JSON.stringify(d.key)}${d.graph === undefined ? '' : ` of the graph ${d.graph}`} is held by ${d.ids.length} live nodes (${d.ids.join(', ')}): a lookup answers the first`;

/**
 * Opens the mirror at `root`: the engine under the Aperas schema, the files of the mapping loaded (`settings` default to today's layout under `root`;
 * the service passes the settings of `graphSettingsOf`), the maps built. The caller reads `load.rejected` and `load.errors`; `warnings` holds the
 * load's and one for each duplicated key.
 */
export function openDb(root: string, settings: readonly GraphSettings[] = defaultSettings(root), configPath?: string, options: LoadOptions = {}): Opened {
  const db = handle(createEngine(APERAS_SCHEMA), settings, configPath);
  const load = loadMirror(db.engine, root, db.mapping, options);
  const duplicates = db.maps.rebuild();
  db.anchors.rebuild();
  // The reverses the loaded graphs hold pairs of are built now, graph by graph and by the schema alone, and not by the first request that reads or writes the field (13 to 22 ms each).
  for (const graph of db.graphs) db.engine.buildReverses(graph);
  const underivable = warningOfUnderivable(db);
  return { db, load, warnings: [...load.warnings, ...(underivable === undefined ? [] : [underivable]), ...duplicates.map(warningOfDuplicate)], duplicates };
}

/**
 * Frees a handle that is replaced (the service's reload builds a new one and lets go of the old): drops its graphs through the engine, so that the records of the old
 * graphs are released and no read of the old handle can answer from them. The engine drops a graph only if no pair from the graphs that remain points into it, so the graphs
 * go in an order that satisfies that: each round drops the graphs that can go, starting with the views and the later graphs of the mapping, until a round drops none. Graphs that only point into one another (two content graphs that link both ways) go together at the end. A graph
 * the engine still refuses is kept. Gives the graphs dropped, in the order they were dropped. The handle is not to be used after.
 */
export function closeDb(db: Db): GraphName[] {
  const { engine } = db;
  const dropped: GraphName[] = [];
  const remaining = (): GraphName[] => [...db.graphs].reverse().filter((g) => !dropped.includes(g));
  for (let progress = true; progress && remaining().length > 0; ) {
    progress = false;
    for (const graph of remaining()) {
      try { engine.dropGraph(graph); } catch { continue; }
      dropped.push(graph);
      progress = true;
    }
  }
  // What is left points into itself in a ring (two content graphs that link to each other by id): nothing outside it points in, so the engine drops it together.
  const ring = remaining();
  if (ring.length > 0) {
    try { engine.dropGraphs(ring); dropped.push(...ring); } catch { /* kept */ }
  }
  return dropped;
}

/** An empty handle for tests: one mirror with the id `tree` (or the mirrors given), the two project graphs of an implicit project (`projectId`, default `HELPER_PROJECT_ID`), the mapping with relative directories (`Apeiron/`,
 *  `.threads/Apeiron/`, `.views/`) for any root a test dumps to. Each mirror after the first is `{ graph, directory }` (the first is the default one). */
export function newDb(mirrors: readonly { graph: GraphName; directory: string; flushIntervalMs?: number; artifacts?: string | null }[] = [{ graph: DEFAULT_GRAPH_ID, directory: 'Apeiron' }], projectId: string = HELPER_PROJECT_ID): Db {
  if (mirrors.length === 0) throw new Error('newDb needs at least one mirror');
  const settings: GraphSettings[] = [
    ...mirrors.map((m, index): GraphSettings => ({ graph: m.graph, directory: m.directory, flushIntervalMs: m.flushIntervalMs ?? DEFAULT_MAIN_FLUSH_MS, role: index === 0 ? 'default' : 'content', ...(m.artifacts === undefined ? {} : { artifacts: m.artifacts }) })),
    ...implicitProjectGraphSettings(mirrors[0]!.directory, projectId),
  ];
  const engine = createEngine(APERAS_SCHEMA);
  createMirrorGraphs(engine, settings.map((s) => s.graph));
  const db = handle(engine, settings);
  db.maps.rebuild();
  return db;
}

/** The artifacts root of the graph: the one its settings give, else (a handle of the tests that was given none) the root of the config, `getArtifactsDir()` for a content mirror and the config's threads graph for the threads graph.
 *  An error that names the graph for a graph with no projection (the views graph, a mirror with `artifacts: ""`). */
export function artifactsRootOf(db: Db, graph: GraphName = db.defaultGraph): string {
  const settings = db.settings.find((s) => s.graph === graph) ?? db.settings.find((s) => s.graph === db.defaultGraph)!;
  if (settings.artifacts === null || (settings.artifacts === undefined && settings.role === 'views')) {
    throw new Error(`the graph ${JSON.stringify(settings.graph)} (${settings.directory}) has no artifacts directory${settings.role === 'views' ? '' : ' ("artifacts": "")'}, so there is no projection to read or write`);
  }
  if (settings.artifacts !== undefined) return settings.artifacts;
  if (settings.role === 'threads') {
    const threads = resolveProjectConfig().threads;
    return threads.artifacts!;
  }
  return getArtifactsDir();
}

/** The graph whose record has the id, or nothing. */
export function graphOfId(db: Db, id: Id): GraphName | undefined {
  return db.engine.graphOf(id);
}

/** Whether a node exists: a document stands for it. A ghost does not. */
export function nodeExists(db: Db, id: Id): boolean {
  return graphOfId(db, id) !== undefined;
}

/** Whether the graph has a files folder (the `artifacts` of its entry in the config), the folder that `track`, `ingest` and `project` read and write by a path. A content mirror has one unless its entry says `"artifacts": ""`; the threads graph has one beside the config;
 *  the views graph has none. */
export function hasFilesFolder(db: Db, graph: GraphName): boolean {
  const settings = db.settings.find((s) => s.graph === graph);
  if (settings === undefined) return false;
  if (settings.artifacts === null) return false;
  return settings.artifacts !== undefined || settings.role !== 'views';
}

/** The content mirrors that have a files folder, in the order of the config: the graphs that a sweep of the file operations with no path covers. */
export function filesGraphs(db: Db): GraphName[] {
  return db.mirrors.filter((m) => hasFilesFolder(db, m.graph)).map((m) => m.graph);
}

/** The graphs a path can mean a node of: the default graph (with a files folder or not), every other content mirror that has a files folder, and the threads graph, each with the namespace of paths of its own (the threads graph is selected by the alias `.threads`,
 *  another mirror by the graph the route names or by the address `aperas://<graph id>/<path>`). A sweep that covers all is link-by-id (`check-links`); one that compares nodes with the files of an artifacts root takes one graph and its own root. */
export function pathGraphs(db: Db): GraphName[] {
  return [db.defaultGraph, ...filesGraphs(db).filter((g) => g !== db.defaultGraph), db.threadsGraph];
}

/** Whether a path of the shell can mean a node of this graph: a content mirror that has a files folder, or the threads graph. */
export function isPathGraph(db: Db, graph: GraphName): boolean {
  return pathGraphs(db).includes(graph);
}

/** Whether the graph's paths are the shared namespace of display paths (the default graph, and the threads graph with the alias `.threads`), as against a content mirror besides the default one, whose paths are a namespace of its own. */
export function inSharedNamespace(db: Db, graph: GraphName): boolean {
  return graph === db.defaultGraph || graph === db.threadsGraph;
}

/** The ids of a kind in the graphs of the mapping (`graphs`, default: every graph), sorted by id. */
export function allIdsOfKind(db: Db, kind: string, graphs: readonly GraphName[] = db.graphs): Id[] {
  return graphs.flatMap((graph) => db.engine.idsOfKind(graph, kind)).sort(compareIds);
}

/** The ids of a kind that are not tombstones, sorted by id. A kind with no tombstone marker has only live nodes. */
export function liveIdsOfKind(db: Db, kind: string, graphs: readonly GraphName[] = db.graphs): Id[] {
  const marker = db.engine.schema.roles.tombstone;
  return graphs
    .flatMap((graph) => db.engine.idsOfKind(graph, kind).filter((id) => marker === undefined || db.engine.first(graph, id, marker) === undefined))
    .sort(compareIds);
}

/** The ids of a kind whose document stands (a record) and has a title, that are not tombstones, sorted by id: the nodes a sweep of artifacts or folders may list.
 *  A real artifact or folder always has a title (the name of its file or directory); a node with a record and no title is one a write is still building. */
export function liveDocumentIdsOfKind(db: Db, kind: string, graphs: readonly GraphName[] = db.graphs): Id[] {
  const marker = db.engine.schema.roles.tombstone;
  const live: Id[] = [];
  for (const graph of graphs) {
    for (const id of db.engine.idsOfKind(graph, kind)) {
      const record = db.engine.record(graph, id);
      if (record === undefined) continue;
      if (marker !== undefined && record.fields.some((f) => f.name === marker && f.values.length > 0)) continue;
      if (!record.fields.some((f) => f.name === 'title' && f.values.length > 0)) continue;
      live.push(id);
    }
  }
  return live.sort(compareIds);
}

/** The subjects, in every graph, whose reference or embed field `field` holds `id`, sorted by id. */
export function backlinksOf(db: Db, id: Id, field: string): Id[] {
  return db.graphs.flatMap((graph) => db.engine.subjectsOf(graph, field, id)).sort(compareIds);
}

/** Whether a node is thread-scoped: it is in the threads graph. */
export function isThreadScoped(db: Db, id: Id): boolean {
  return graphOfId(db, id) === db.threadsGraph;
}
