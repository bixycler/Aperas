// The load (planning/core.md, Batch 9 step 3; design/core.md, "A repeated `@id` at load", "A file whose `parent` and `children` disagree",
// "Containment in the file", "Persistence"): the shell builds the engine's graphs from the files of a mapping through the persistence API.
//   - One `createGraph` for each graph the mapping names, then one `build` for each document, in file order: the graph of a record is the
//     graph of the file it is read from (a document holds no `graph` field), its kind is the `@type`, a reference to a node not built yet
//     is accepted, and an embedded `Link` or `StringProp` is built as a node of its own, with the id it carries and the graph of its
//     owner; its id is the value of the owner's embed field.
//   - A repeated `@id`, at the top or embedded, across all the files together: every document that carries it is rejected, none is kept,
//     the id is reported, and the load goes on. With `keepByParent` (the start-anyway option) an id carried by documents that each stand for it
//     at the top is settled first (`settleRepeats`): the copy whose `parent` names a container that lists it is kept and the others are dropped
//     and reported as `resolved`; no copy that fits, or several that fit and cannot be told apart, leaves the id rejected on every copy. A repeated id beneath a repeated id follows its top block's graph.
//   - `parent` and `children` are the file's two statements of one containment. `parent` wins: a node is put at the end of the `children`
//     of the container its `parent` names, and its entry in any other container is dropped, each with a warning that names both. A `parent`
//     that names no document that can hold the node leaves it with no container, and the id is returned among the dangling ones. A node
//     that a container lists and that has no `parent` stays in that container (the list is the source); the first container in file order
//     keeps it when several list it. The `parent` is never put in `fields`, as the engine skips a derived entry: it is read here only for this rule.
//   - What the engine refuses for a document (a key outside the shape, a value of the wrong sort, a doubled `one` field) makes the document an
//     error of the load, reported with the id and the class and message of the refusal, by `problemOf` alone.
//   - Once the graphs are built the load asks the engine for the ids referenced and never defined and returns them. What the shell does
//     with them is the service's (design/core.md, "The service lifecycle").
// A file that is absent is not an error (a fresh checkout has no `.state/`). A file that is not a JSON array stops the load: dumping
// over it afterwards would lose what it holds.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { compareIds } from '@aperas/core/apeironNgn/order';
import { DEFAULT_GRAPH, type BuildRecord, type Engine, type FieldInput, type GraphName, type Id, type Value } from '@aperas/core/apeironNgn/interface';
import { checkMapping, checkMappingKinds, graphsOf, type MirrorMapping } from './mirrorFiles';

/** A file of the mirror that cannot be read as an array of documents. */
export class MirrorFileError extends Error {
  readonly file: string;
  constructor(file: string, message: string) {
    super(`mirror file ${file}: ${message}`);
    this.name = 'MirrorFileError';
    this.file = file;
  }
}

/** A document or a file the load could not build, with what the engine said. */
export interface LoadProblem {
  /** The id of the document (or embedded entry), or the path of the file. */
  readonly subject: string;
  /** The class of the error: `Refused`. */
  readonly class: string;
  readonly message: string;
}

/** An id carried by more than one document, and the files of the documents that carried it. */
export interface RejectedId {
  readonly id: Id;
  readonly files: readonly string[];
}

/** An id carried by several documents that the load settled by the parent rule: the copy kept stands in `kept`, a copy dropped in each of `dropped` (a document of a file; the copy is the raw document of that file, for the side file). */
export interface ResolvedId {
  readonly id: Id;
  readonly kept: string;
  readonly dropped: readonly string[];
}

export interface LoadResult {
  /** The graphs the mapping names. */
  readonly graphs: readonly GraphName[];
  /** The documents built, and the embedded nodes built with them. */
  readonly documents: number;
  readonly embedded: number;
  readonly rejected: readonly RejectedId[];
  /** The repeated ids the parent rule settled (only with `keepByParent`): the copy kept and the files whose copy was dropped. */
  readonly resolved: readonly ResolvedId[];
  /** The graphs whose container listed an id that is recorded in another graph (the entry is dropped): the graphs to write again, so that the entry is not met at the next start. */
  readonly stale: readonly GraphName[];
  readonly warnings: readonly string[];
  readonly errors: readonly LoadProblem[];
  /** The ids referenced and never defined, sorted by code point: the engine's, and the `parent` that names no document. */
  readonly dangling: readonly Id[];
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The one place that turns an error of the engine for a document into a problem. Another sort of error is not the document's and is thrown on. */
export function problemOf(subject: string, error: unknown): LoadProblem {
  if (!(error instanceof Error)) throw error;
  if (error.name !== 'Refused') throw error;
  return { subject, class: error.name, message: error.message };
}

/**
 * The engine at the start of the shell: the graphs of the mapping are created and the graph the engine starts with is dropped, unless
 * the mapping names it or it already holds a record.
 */
export function startGraphs(engine: Engine, graphs: readonly GraphName[]): string[] {
  const warnings: string[] = [];
  for (const graph of graphs) if (graph !== DEFAULT_GRAPH) engine.createGraph(graph);
  if (!graphs.includes(DEFAULT_GRAPH)) {
    if (engine.schema.kinds.some((k) => engine.idsOfKind(DEFAULT_GRAPH, k.name).length > 0)) warnings.push(`the graph ${DEFAULT_GRAPH} holds records and is not dropped`);
    else engine.dropGraph(DEFAULT_GRAPH);
  }
  return warnings;
}

interface Source {
  readonly graph: GraphName;
  readonly file: string;
  readonly fileKind: string;
  readonly doc: Json;
  readonly id: Id;
  readonly kind: string;
  /** When the file was last modified, in ms: the one fact the parent rule reads of a file. */
  readonly mtimeMs: number;
}

/** Every `@id` a value carries, the value's own and those of the entries nested in it, with repeats. */
function idsIn(value: unknown, into: string[]): void {
  if (Array.isArray(value)) for (const item of value) idsIn(item, into);
  else if (isObject(value)) {
    if (typeof value['@id'] === 'string') into.push(value['@id']);
    for (const [k, v] of Object.entries(value)) if (k !== '@id') idsIn(v, into);
  }
}

/** What a per-document transform is told of the document it is given. */
export interface DocumentOrigin {
  readonly graph: GraphName;
  readonly kind: string;
  readonly file: string;
}

/** The options of a load. `transform` is given each document as the file holds it, before anything else reads it, and gives the document to build (the same one, or a changed copy): the one raw read of `aperas migrate`, which takes a stored `path` out in memory. The default load has none and is strict. */
export interface LoadOptions {
  readonly transform?: (doc: Record<string, unknown>, origin: DocumentOrigin) => Record<string, unknown>;
  /** The parent rule for a repeated id (the option `--start-anyway`; design/core.md, "A repeated `@id` at load"). Off, every document that carries a repeated id is rejected. */
  readonly keepByParent?: boolean;
}

/** Reads the files of a mapping into the engine. */
export function loadMirror(engine: Engine, root: string, mapping: MirrorMapping, options: LoadOptions = {}): LoadResult {
  checkMapping(mapping);
  checkMappingKinds(engine.schema, mapping);
  const warnings: string[] = [];
  const errors: LoadProblem[] = [];

  // 1. The documents of every file that is there.
  const sources: Source[] = [];
  for (const { graph, kind: fileKind, file } of mapping) {
    const path = resolve(root, file);
    if (!existsSync(path)) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new MirrorFileError(path, `not JSON (${(e as Error).message})`); }
    if (!Array.isArray(parsed)) throw new MirrorFileError(path, 'not a JSON array');
    const mtimeMs = statSync(path).mtimeMs;
    parsed.forEach((doc, index) => {
      if (!isObject(doc) || typeof doc['@id'] !== 'string' || typeof doc['@type'] !== 'string') {
        errors.push({ subject: path, class: 'Refused', message: `the document at position ${index} has no @id and @type as strings` });
        return;
      }
      if (doc['@type'] !== fileKind) warnings.push(`${doc['@id']} is of the type ${doc['@type']} and stands in the file of ${fileKind} (${path})`);
      const built = options.transform === undefined ? doc : options.transform(doc, { graph, kind: fileKind, file: path });
      sources.push({ graph, file: path, fileKind, doc: built, id: doc['@id'], kind: doc['@type'], mtimeMs });
    });
  }

  // 2. A repeated @id, top-level or embedded, across all the files: with the option the parent rule settles the ids it can first; every document that still carries a repeated id is rejected.
  const containment = engine.schema.roles.containment;
  const derived = containment === undefined ? undefined : engine.schema.kinds.flatMap((k) => k.fields).find((f) => f.name === containment)?.reverse;
  const droppedAt = new Set<number>();
  const resolved: ResolvedId[] = [];
  if (options.keepByParent === true && containment !== undefined && derived !== undefined) settleRepeats(engine, containment, derived, sources, droppedAt, resolved, warnings);
  const carriers = new Map<Id, { count: number; at: Set<number> }>();
  sources.forEach((s, index) => {
    if (droppedAt.has(index)) return;
    const ids: string[] = [];
    idsIn(s.doc, ids);
    for (const id of ids) {
      const seen = carriers.get(id) ?? { count: 0, at: new Set<number>() };
      carriers.set(id, seen);
      seen.count++;
      seen.at.add(index);
    }
  });
  const rejectedAt = new Set<number>();
  const rejected: RejectedId[] = [];
  for (const [id, { count, at }] of [...carriers].sort(([a], [b]) => compareIds(a, b))) {
    if (count < 2) continue;
    for (const index of at) rejectedAt.add(index);
    const files = [...new Set([...at].map((index) => sources[index]!.file))];
    rejected.push({ id, files });
    warnings.push(`the id ${id} is carried ${count} times (${[...at].map((index) => `${sources[index]!.id} in ${sources[index]!.file}`).join('; ')}): every document that carries it is rejected`);
  }
  const live = sources.filter((_, index) => !rejectedAt.has(index) && !droppedAt.has(index));

  // 3. Containment: the final `children` of each container, with `parent` winning.
  const children = new Map<Id, Id[]>();
  const unplaced: Id[] = [];
  const staleIn = new Set<GraphName>();
  if (containment !== undefined && derived !== undefined) {
    resolveContainment(engine, containment, derived, live, children, warnings, unplaced, staleIn);
  }

  // 4. The graphs, then the documents.
  const graphs = graphsOf(mapping);
  warnings.push(...startGraphs(engine, graphs));
  let documents = 0;
  let embedded = 0;
  const buildEntry = (graph: GraphName, entry: Json, extra: ((fields: Record<string, FieldInput>) => void) | undefined, top: boolean): void => {
    const id = entry['@id'] as string;
    const kind = entry['@type'];
    const fields: Record<string, FieldInput> = {};
    const queue: Json[] = [];
    const convert = (item: unknown): Value => {
      if (isObject(item) && typeof item['@id'] === 'string') { queue.push(item); return item['@id']; }
      return item as Value;
    };
    for (const [name, value] of Object.entries(entry)) {
      if (name === '@id' || name === '@type' || name === derived) continue;
      fields[name] = Array.isArray(value) ? value.map(convert) : convert(value);
    }
    extra?.(fields);
    try {
      engine.build(graph, { id, kind: kind as string, fields } satisfies BuildRecord);
    } catch (e) {
      errors.push(problemOf(id, e));
      return; // what it embeds is not built: there is no owner
    }
    if (top) documents++; else embedded++;
    for (const child of queue) {
      if (typeof child['@type'] !== 'string') { errors.push({ subject: child['@id'] as string, class: 'Refused', message: `the embedded entry has no @type as a string (owner ${id})` }); continue; }
      buildEntry(graph, child, undefined, false);
    }
  };
  for (const s of live) {
    buildEntry(s.graph, s.doc, containment === undefined ? undefined : (fields) => {
      const final = children.get(s.id);
      if (final !== undefined) fields[containment] = final;
    }, true);
  }

  // 5. The ids referenced and never defined.
  const dangling = new Set<Id>(unplaced);
  for (const graph of graphs) for (const id of engine.danglingRefs(graph)) dangling.add(id);
  return { graphs, documents, embedded, rejected, resolved, stale: [...staleIn], warnings, errors, dangling: [...dangling].sort(compareIds) };
}

/**
 * The parent rule for an id that several documents carry at the top (the option `--start-anyway`): of the copies, the one whose `parent` names a container that lists the id is kept and the others are dropped
 * (`droppedAt`, with a `resolved` entry for each id and one warning for each top block). A container is looked for in the file of the copy first, as the copies of a moved subtree are each in the file of their own graph.
 * Several copies that fit (a move across graphs that a crash cut between the two writes leaves the record under a container in each file) are told apart by the file: the one modified last is the graph a flush
 * writes first, the one that receives, so its copy is kept; copies that fit and are of files modified at one time, or no copy that fits, leave the id to the strict rule.
 * A repeated id whose copies all name one repeated id as their `parent` is a descendant of that block, not a top block: it is kept from the graph of the copy kept for its parent, and its own `parent` and the time of its files
 * are never read (its copies are equal, so they say nothing, and a subtree is not split between two graphs); a descendant of a block the rule left to the strict rule is left to it too.
 * An id that is also carried embedded (a document that carries it but does not stand for it) is left to the strict rule too, which decides it once the owner it sits in is dropped or not.
 */
function settleRepeats(engine: Engine, containment: string, derived: string, sources: readonly Source[], droppedAt: Set<number>, resolved: ResolvedId[], warnings: string[]): void {
  const holds = new Set(engine.schema.kinds.filter((k) => k.fields.some((f) => f.name === containment && !f.derived)).map((k) => k.name));
  const standing = new Map<Id, number[]>();
  const counts = new Map<Id, number>();
  sources.forEach((s, index) => {
    const ids: string[] = [];
    idsIn(s.doc, ids);
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    standing.set(s.id, [...(standing.get(s.id) ?? []), index]);
  });
  const lists = (container: Source, id: Id): boolean => Array.isArray(container.doc[containment]) && (container.doc[containment] as unknown[]).includes(id);
  const fits = (index: number): boolean => {
    const s = sources[index]!;
    const claim = s.doc[derived];
    if (typeof claim !== 'string') return false;
    const containers = (standing.get(claim) ?? []).map((i) => sources[i]!).filter((c) => holds.has(c.kind));
    const here = containers.filter((c) => c.file === s.file);
    return (here.length > 0 ? here : containers).some((c) => lists(c, s.id));
  };
  const repeated = [...standing].filter(([id, at]) => at.length >= 2 && counts.get(id) === at.length).map(([id]) => id).sort(compareIds);
  const isRepeated = new Set(repeated);
  /** For each id settled, the graph of the copy kept, and the top block it belongs to. */
  const keptGraph = new Map<Id, GraphName>();
  const topOf = new Map<Id, Id>();
  const tops: Array<{ id: Id; winner: number; gone: number[]; why: string; byTime: boolean }> = [];
  const drop = (id: Id, winner: number, gone: number[]): void => {
    for (const i of gone) droppedAt.add(i);
    resolved.push({ id, kept: sources[winner]!.file, dropped: gone.map((i) => sources[i]!.file) });
    keptGraph.set(id, sources[winner]!.graph);
  };
  const pending = new Set<Id>(repeated);
  for (let progress = true; progress && pending.size > 0;) {
    progress = false;
    for (const id of repeated) {
      if (!pending.has(id)) continue;
      const at = standing.get(id)!;
      const claims = new Set(at.map((i) => sources[i]!.doc[derived]));
      const above = claims.size === 1 ? [...claims][0] : undefined;
      if (typeof above === 'string' && isRepeated.has(above)) {
        const graph = keptGraph.get(above);
        if (graph === undefined) continue; // its parent is not settled (yet)
        pending.delete(id);
        progress = true;
        const mine = at.filter((i) => sources[i]!.graph === graph);
        if (mine.length !== 1) continue; // no one copy in that graph: the strict rule decides it
        drop(id, mine[0]!, at.filter((i) => i !== mine[0]));
        topOf.set(id, topOf.get(above) ?? above);
        continue;
      }
      const fitting = at.filter(fits);
      let winner: number | undefined;
      let why = '';
      let byTime = false;
      if (fitting.length === 1) { winner = fitting[0]; why = `its parent ${sources[winner!]!.doc[derived]} lists it and no other copy has a parent that does`; }
      else if (fitting.length > 1) {
        const newest = Math.max(...fitting.map((i) => sources[i]!.mtimeMs));
        const last = fitting.filter((i) => sources[i]!.mtimeMs === newest);
        if (last.length === 1) { winner = last[0]; byTime = true; why = `its parent ${sources[winner!]!.doc[derived]} lists it, as the parent of the other copies does, and its file was modified last`; }
      }
      if (winner === undefined) { pending.delete(id); continue; }
      pending.delete(id);
      progress = true;
      const gone = at.filter((i) => i !== winner);
      drop(id, winner, gone);
      topOf.set(id, id);
      tops.push({ id, winner, gone, why, byTime });
    }
  }
  for (const { id, winner, gone, why, byTime } of tops) {
    const below = [...topOf].filter(([d, t]) => t === id && d !== id).length;
    const files = gone.map((i) => sources[i]!.file).join(' and ');
    warnings.push(
      `the id ${id} is carried ${gone.length + 1} times: the copy in ${sources[winner]!.file} is kept (${why}); the copy in ${files} is dropped and copied to a side file` +
        (below > 0 ? `; the ${below} block(s) beneath it are kept from the same file` : '') +
        (byTime ? `. Both copies fit and the file time alone chose: if the kept copy is in the graph the block was moved out of, the move to the other graph is undone, and the dropped copy in the side file holds the moved block` : '')
    );
  }
}

/**
 * The containment of the documents: for each container, the `children` it will be built with. A node's container is the one its
 * `parent` names, when a document that can hold it stands there; with no `parent`, the first container that lists it. A container lists a
 * node only if it is that node's container: the entry in any other is dropped, and the node is appended to the container its `parent`
 * names if that one does not list it. Every change is a warning that names the node and both containers.
 */
function resolveContainment(engine: Engine, containment: string, derived: string, live: readonly Source[], children: Map<Id, Id[]>, warnings: string[], unplaced: Id[], staleIn: Set<GraphName>): void {
  const holds = new Set(engine.schema.kinds.filter((k) => k.fields.some((f) => f.name === containment && !f.derived)).map((k) => k.name));
  const byId = new Map(live.map((s) => [s.id, s]));
  const canHold = (id: Id): boolean => {
    const s = byId.get(id);
    return s !== undefined && holds.has(s.kind);
  };
  // What each container lists, in order, as it stands in the file.
  const listed = new Map<Id, Id[]>();
  const listers = new Map<Id, Id[]>();
  for (const s of live) {
    if (!holds.has(s.kind)) continue;
    const list = s.doc[containment];
    if (!Array.isArray(list)) continue;
    listed.set(s.id, list.filter((x): x is string => typeof x === 'string'));
    for (const item of new Set(listed.get(s.id))) listers.set(item, [...(listers.get(item) ?? []), s.id]);
  }
  // The container of each node.
  const owner = new Map<Id, Id | null>();
  for (const s of live) {
    const claim = s.doc[derived];
    if (claim === undefined) continue;
    if (typeof claim !== 'string') { warnings.push(`the ${derived} of ${s.id} is not an id: it is ignored`); continue; }
    if (canHold(claim)) owner.set(s.id, claim);
    else {
      owner.set(s.id, null);
      if (!byId.has(claim)) unplaced.push(claim);
      warnings.push(`${s.id} names ${claim} as its ${derived}, and no document that can hold it stands there: ${s.id} has no container`);
    }
  }
  for (const [node, containers] of listers) {
    if (owner.has(node)) continue;
    owner.set(node, containers[0]!);
    if (containers.length > 1) warnings.push(`${node} is listed in the ${containment} of ${containers.join(' and ')} and has no ${derived}: it stays in ${containers[0]}`);
  }
  // Each container's final list.
  for (const [container, list] of listed) {
    const kept: Id[] = [];
    for (const item of list) {
      if (owner.get(item) !== container) {
        const to = owner.get(item);
        // An entry for an id whose record is in another graph is the trace of a move across graphs that a crash cut: the graph of the container is written again at the next flush, which clears it.
        const record = byId.get(item);
        const holder = byId.get(container);
        if (record !== undefined && holder !== undefined && record.graph !== holder.graph) staleIn.add(holder.graph);
        warnings.push(`${item} is listed in the ${containment} of ${container} but its ${derived} is ${to === null ? 'not a container' : (to ?? 'unstated')}: the entry is dropped`);
      } else if (kept.includes(item)) warnings.push(`${item} is listed twice in the ${containment} of ${container}: once is kept`);
      else kept.push(item);
    }
    children.set(container, kept);
  }
  // A node whose `parent` names a container that does not list it goes at the end of that container's list, in file order.
  for (const s of live) {
    const to = owner.get(s.id);
    if (to === undefined || to === null) continue;
    const list = children.get(to) ?? (holds.has(byId.get(to)!.kind) ? [] : undefined);
    if (list === undefined || list.includes(s.id)) continue;
    list.push(s.id);
    children.set(to, list);
    warnings.push(`${s.id} names ${to} as its ${derived}, which does not list it: ${s.id} is appended at the end of its ${containment}`);
  }
}

/** The raw documents of one file of the mirror that a load did not build. */
export interface SkippedDocuments {
  /** The path of the file, resolved from the root. */
  readonly file: string;
  /** The documents as the file holds them, in file order. */
  readonly documents: readonly unknown[];
}

/**
 * The documents of the files of a mapping that a load did not build, as the files hold them: those that carry an id the load rejected (the id at the top or embedded), those that
 * carry an id of a document the engine refused (the subject of an error), and, for an error whose subject is the file, the entries that are no document (no `@id` and `@type` as
 * strings). A flush after such a load writes each file whole and removes them, so the service copies them to a side file first (design/packaging.md, the rule for a load that
 * rejects a document). Only the files that hold one are given; a file that is absent or unreadable holds none.
 */
export function skippedDocuments(root: string, mapping: MirrorMapping, load: Pick<LoadResult, 'rejected' | 'errors'> & Partial<Pick<LoadResult, 'resolved'>>): SkippedDocuments[] {
  const droppedIn = new Map<string, Set<string>>();
  for (const r of load.resolved ?? []) for (const file of r.dropped) droppedIn.set(file, (droppedIn.get(file) ?? new Set<string>()).add(r.id));
  const wanted = new Set<string>([...load.rejected.map((r) => r.id), ...load.errors.map((e) => e.subject)]);
  const found: SkippedDocuments[] = [];
  for (const { file } of mapping) {
    const path = resolve(root, file);
    if (!existsSync(path)) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch { continue; }
    if (!Array.isArray(parsed)) continue;
    const malformed = wanted.has(path);
    const documents = parsed.filter((doc) => {
      if (!isObject(doc) || typeof doc['@id'] !== 'string' || typeof doc['@type'] !== 'string') return malformed;
      const ids: string[] = [];
      idsIn(doc, ids);
      return ids.some((id) => wanted.has(id)) || (droppedIn.get(path)?.has(doc['@id'] as string) ?? false);
    });
    if (documents.length > 0) found.push({ file: path, documents });
  }
  return found;
}
