/**
 * ApeironNgn's class hierarchy and `a.b.c` prop-access interface (Aperas-apeironngn-design.md §3
 * "Schema = class", §4 rollout step 3: real accessors + a real inheritance tree, folding migrated
 * functions onto the classes they belong to).
 *
 * Real `extends`, one level per genuinely shared shape:
 *   ApeironInstance (db/id only)
 *     -> BaseNode (links/props/tombstonedAt/holder)
 *          -> TreeNode (title/text/key — every tree-positioned kind)
 *               -> BlockNode (type/parent/children) -> ArtifactNode (merged with its own root
 *                    content — same fields and methods, unmodified, not a separate wrapper)
 *               -> FolderNode (deliberately not a BlockNode — never merged with anything, own
 *                    independent `path`/`children`)
 *   ApeironInstance -> Link, ApeironInstance -> StringProp   (leaf subdocs, data only)
 *   ApeironInstance -> Profile, ApeironInstance -> TreeView  (Aperas-treeview-design.md — an i-view
 *     over the TreeNode/Link graph; `unfolded`'s old per-node flag moved into `TreeView.unfolds`)
 *
 * `wrap(db, id)` dispatches to the right concrete class (`CLASS_BY_KIND`, keyed off the id's own
 * kind via `nodeIds.ts`'s `nodeKindFromId`) and returns a real, `Object.seal`ed instance of it —
 * no `Proxy`. Each leaf class's fields are real `get`/`set` accessor properties, generated once
 * per class at module load from the closed Aperas schema (`aperasSchema.ts`), calling the shared
 * `readField`/`writeField` helpers below, which go through the engine's reads and the write layer
 * (`db.ts`, `writeLayer.ts`) and through nothing else. `Object.seal` is what preserves "an unknown
 * field read returns `undefined`, an unknown field write throws" without any trap logic: a sealed
 * instance rejects a brand-new own-property in strict mode (a real `TypeError`).
 *
 * A node must exist before it is written: `createNode` makes it in the graph the rule gives it
 * (`graphOfPath.ts`) and `wrap` only wraps an id. A write to an id with no record throws.
 */

import { readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { closeSchema, type FieldDef } from '@aperas/core/apeironNgn/schema';
import { compareByKey, compareIds } from '@aperas/core/apeironNgn/order';
import { generateNodeId } from '../snowflake';
import { nodeKindFromId } from './nodeIds';
import { APERAS_SCHEMA } from './aperasSchema';
import { aliasedPath, treeAddressOf } from './address';
import { allIdsOfKind, artifactsRootOf, backlinksOf, graphOfId, nodeExists, type Db } from './db';
import { deriveFormerPath, derivePathOfId, derivePathOfIdOrNull } from './derivedPath';
import type { NewNode } from './graphOfPath';
import { displayLabel, type TreeOptions } from './tree';
import { slugify } from '../nodeRef';
import { parseMarkdownTree, extractAbstract, truncateForPreview, truncateForPreviewWithHint, extractLangFromFrontmatter, parseFrontmatterFields, collectLinkCodesFromText, extractAnchorNames, HEADING_TREE_ANCHOR_PROP, type ParsedBlockNode, type DocLang } from '../astParser';
import { reconcileTree, type ReconciliationStats } from '../reconcile';
import { computeFileHash, countBlocks, extractLinkCodes, type PendingLinkCodes } from '../artifacts';
import { serializeBlock, renderChildren, withFrontmatter, type LinkDestinations } from '../project';
import { carryForwardProp, getProp, getProps, type PropEntry, type HasProps } from '../props';
import type { ParsedFolderNode } from '../folders';
import { convertParsedTree, convertParsedTreeAgain, convertTextLinks, resolveBlockLinks } from './artifacts';
import { linkDestinationsFrom } from './projectLinks';
import { resolveGivenIds, placeholderHeadings, takeOverPlaceholders, type DroppedGivenId, type IngestRun } from './givenIds';

export interface ApeironNode {
  /** Escape hatch: the raw node id (e.g. `"BlockNode:00C..."`), never proxied further. */
  readonly id: string;
  /** The ordered contents of a container (the engine's list), wrapped. Present on `BlockNode`/`ArtifactNode`/`FolderNode`; absent (reads
   *  `undefined`) on everything else. */
  readonly children?: ApeironNode[];
  [field: string]: unknown;
}

// ---------------------------------------------------------------------------------------------
// Low-level field read/write — what each generated accessor calls: the engine's reads, and the
// write layer's writes (each of which tells the maps of Batch 10).
// ---------------------------------------------------------------------------------------------

const SCHEMA = closeSchema(APERAS_SCHEMA);
const FIELDS_OF_KIND = new Map(SCHEMA.kinds.map((k) => [k.name, k.fields]));
/** The containment field of the schema (`children`): ordered, partitioning, with the derived `parent` as its reverse side. */
const CONTAINMENT = SCHEMA.roles.containment!;

/** Creates the node `id` in the graph the rule gives it (`graphOfPath.ts`: a profile or a view by its kind, an artifact or a folder in the `graph` it is given, the default graph when it is given none, anything else by the
 *  node it is built `under`), tells the maps, and wraps it. The kind is the id's own. */
export function createNode(db: Db, id: string, where: { graph?: string; under?: string } = {}): ApeironNode {
  const node: NewNode = { kind: nodeKindFromId(id), ...where };
  db.write.createNode(id, node);
  return wrap(db, id);
}

/** The node `id` if it exists, else a new one made as `createNode` makes it. */
export function wrapOrCreate(db: Db, id: string, where: { graph?: string; under?: string } = {}): ApeironNode {
  return nodeExists(db, id) ? wrap(db, id) : createNode(db, id, where);
}

/** The container of a node, in whichever graph: the first (by id) whose `children` list it. `.parent` of every tree kind reads it. */
function containerOf(db: Db, id: string): string | undefined {
  return backlinksOf(db, id, CONTAINMENT)[0];
}

/** Every container that lists `id` with its place in the list, in whichever graph: normally one. */
function placesOf(db: Db, id: string): Array<{ graph: string; host: string; index: number }> {
  const places: Array<{ graph: string; host: string; index: number }> = [];
  for (const graph of db.graphs) {
    for (const host of db.engine.subjectsOf(graph, CONTAINMENT, id)) {
      const index = db.engine.placeOf(graph, host, CONTAINMENT, id);
      if (index !== undefined) places.push({ graph, host, index });
    }
  }
  return places;
}

/**
 * Puts `child` at place `at` of the list of `host`, wherever it was: it leaves every container that lists it first (a node has one container), then the
 * engine inserts it and enforces its rules (the child is not the host or above it: `Refused` when it would close a cycle). When the insert is refused the child
 * goes back to the places it left, so a refused move changes nothing. `at` counts the list as it is once the child has left it.
 */
function placeUnder(db: Db, host: string, child: string, at?: number): void {
  const graph = graphOfId(db, host);
  if (graph === undefined) throw new Error(`ApeironNgn: '${host}' does not exist — can't place '${child}' under it.`);
  const left = placesOf(db, child);
  const from = graphOfId(db, child);
  for (const place of left) db.write.removeItem(place.graph, place.host, CONTAINMENT, child);
  // A host in another graph than the child's: the child and everything beneath it (and what they embed) move to the host's graph first, records and all, so that the
  // host's graph holds the record and the container of the moved top block is read in it. A refused insert moves it back before the places it left are restored.
  const moved = from !== undefined && from !== graph;
  if (moved) db.write.moveToGraph(child, graph);
  try {
    db.write.insertItem(graph, host, CONTAINMENT, child, at);
  } catch (error) {
    if (moved) db.write.moveToGraph(child, from);
    for (const place of [...left].sort((a, b) => a.index - b.index)) db.write.insertItem(place.graph, place.host, CONTAINMENT, child, place.index);
    // The engine refuses a node under itself or under its own descendant (a cycle in the lists); the refusal names the cause in the shell's words.
    if (error instanceof Error && error.name === 'Refused' && /closes a cycle|its own/.test(error.message)) {
      throw new Error(`'${child}' cannot be moved into its own subtree: '${host}' is the node itself or lies under it (${error.message}).`);
    }
    throw error;
  }
}

/** Writes the whole list of `host` as `ids`: the items not in it leave, the others keep their place or are moved or inserted, one engine splice each. */
function setOrderedChildren(db: Db, graph: string, host: string, ids: readonly string[]): void {
  const want = [...new Set(ids)];
  const wanted = new Set(want);
  const have = db.engine.items(graph, host, CONTAINMENT);
  for (const item of have) if (!wanted.has(item)) db.write.removeItem(graph, host, CONTAINMENT, item);
  const now = have.filter((item) => wanted.has(item));
  want.forEach((id, index) => {
    if (now[index] === id) return;
    const at = now.indexOf(id);
    if (at >= 0) {
      db.write.moveItem(graph, host, CONTAINMENT, id, index);
      now.splice(at, 1);
      now.splice(index, 0, id);
    } else {
      placeUnder(db, host, id, index);
      now.splice(index, 0, id);
    }
  });
}

/** A true incremental append — puts `childId` last in the list of `parentId`, wherever it was before (a move to the end when it is already in this list). */
function appendOrderedChild(db: Db, parentId: string, childId: string): void {
  const graph = graphOfId(db, parentId);
  if (graph === undefined) throw new Error(`ApeironNgn: '${parentId}' does not exist — can't append '${childId}' to it.`);
  const list = db.engine.items(graph, parentId, CONTAINMENT);
  if (list.includes(childId)) {
    if (list[list.length - 1] !== childId) db.write.moveItem(graph, parentId, CONTAINMENT, childId, list.length - 1);
    return;
  }
  placeUnder(db, parentId, childId);
}

/** The **(p)** channel's primitive (Aperas-crud-design.md §7) — positions `childId` immediately before/after `anchorId` among `parentId`'s children,
 *  instead of always at the tail. A same-parent reorder and a cross-parent move are the same: the child leaves where it was and the engine inserts it at
 *  the place, and refuses it when `parentId` is the child or lies under it (a cycle). Throws if `anchorId` isn't currently a child of `parentId` — no silent
 *  fallback to append, since that would silently discard the caller's actual positioning intent. */
function insertOrderedChild(db: Db, parentId: string, childId: string, anchorId: string, side: 'before' | 'after'): void {
  const graph = graphOfId(db, parentId);
  const currentIds = (graph === undefined ? [] : db.engine.items(graph, parentId, CONTAINMENT)).filter((id) => id !== childId);
  const anchorPos = currentIds.indexOf(anchorId);
  if (anchorPos === -1) {
    throw new Error(`insertOrderedChild: anchor '${anchorId}' is not a child of '${parentId}'.`);
  }
  placeUnder(db, parentId, childId, side === 'before' ? anchorPos : anchorPos + 1);
}

function wrapAll(db: Db, ids: readonly unknown[]): ApeironNode[] {
  return ids.map((id) => wrap(db, id as string));
}

function readField(db: Db, id: string, field: FieldDef): unknown {
  const many = field.cardinality === 'set' || field.cardinality === 'ordered';
  if (field.derived) {
    const container = containerOf(db, id);
    return container === undefined ? undefined : wrap(db, container);
  }
  const graph = graphOfId(db, id);
  if (graph === undefined) return many ? [] : undefined;
  if (field.cardinality === 'ordered') return wrapAll(db, db.engine.items(graph, id, field.name));
  const values = db.engine.values(graph, id, field.name);
  const decode = (v: unknown): unknown => (field.storage === 'literal' ? v : wrap(db, v as string));
  if (many) return values.map(decode);
  return values.length === 0 ? undefined : decode(values[0]);
}

/** Any of: a raw id string, an `ApeironNode` (reads `.id`), or a plain object already carrying
 *  `@id`/`id` (e.g. from a freshly-parsed JSON-LD literal) — the shapes a caller might reasonably
 *  hand to a `reference`-kind field. */
function idOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.id === 'string') return v.id;
    if (typeof v['@id'] === 'string') return v['@id'] as string;
  }
  throw new Error(`ApeironNgn: can't resolve a node reference from ${JSON.stringify(value)}`);
}

/** Mints a fresh embedded node (`StringProp` under `props`/`preferences`, `Link` under `links`) of `entry`'s `@type` (or the kind the field embeds), with the id
 *  `<owner>:<field>:<Kind>:<snowflake>`, in the graph of its owner, and writes the entry's own fields through the accessors of the new node. */
function mintEmbedded(db: Db, ownerId: string, field: FieldDef, entry: Record<string, unknown>): string {
  const type = (entry['@type'] as string | undefined) ?? field.embeds;
  if (type === undefined) throw new Error(`ApeironNgn: no kind to embed under '${field.name}'`);
  const newId = `${ownerId}:${field.name}:${type}:${generateNodeId()}`;
  const node = createNode(db, newId, { under: ownerId });
  for (const [k, v] of Object.entries(entry)) {
    if (k === '@type' || k === '@id' || k === 'id') continue;
    if (v === null || v === undefined) continue;
    (node as Record<string, unknown>)[k] = v;
  }
  return newId;
}

/** Removes `id` outright and the nodes it embeds with it (the engine takes them, and the `unfolds` entries of the views that name any of them). */
function hardDeleteNode(db: Db, id: string): void {
  const graph = graphOfId(db, id);
  if (graph !== undefined) db.write.removeNode(graph, id);
}

function writeField(db: Db, id: string, field: FieldDef, value: unknown): void {
  if (field.derived) throw new Error(`ApeironNgn: '${field.name}' is the reverse side of '${CONTAINMENT}' — it is read-only; write the container's list.`);
  const graph = graphOfId(db, id);
  if (graph === undefined) throw new Error(`ApeironNgn: can't write '${field.name}' of ${id}: the node does not exist (createNode first).`);

  if (field.cardinality === 'ordered') {
    if (!Array.isArray(value)) throw new Error(`ApeironNgn: '${field.name}' is ordered containment — expected an array.`);
    setOrderedChildren(db, graph, id, value.map(idOf));
    return;
  }

  const many = field.cardinality === 'set';
  const none = value === null || value === undefined;
  if (none && field.cardinality === 'one') throw new Error(`ApeironNgn: '${field.name}' is required — can't clear it.`);
  if (many && !none && !Array.isArray(value)) throw new Error(`ApeironNgn: '${field.name}' is a Set — expected an array, got ${JSON.stringify(value)}`);
  const entries: unknown[] = none ? [] : many ? (value as unknown[]) : [value];

  if (field.storage === 'embed') {
    // Embed-kind fields *own* whatever they reference — nothing else can address a `Link`/`StringProp` independently — so reassigning one removes whichever
    // currently-held embedded nodes won't survive into `value` (the engine takes the node with the pair), keeps the ones that do, and adds the new ones.
    const surviving = new Set<string>();
    for (const entry of entries) {
      const survivingId = typeof entry === 'string' ? entry : (entry as { '@id'?: unknown; id?: unknown } | null)?.['@id'] ?? (entry as { id?: unknown } | null)?.id;
      if (typeof survivingId === 'string') surviving.add(survivingId);
    }
    for (const held of db.engine.values(graph, id, field.name) as string[]) if (!surviving.has(held)) db.write.removePair(graph, id, field.name, held);
    for (const entry of entries) {
      // A bare string, or an object carrying `@id`/`id`, means "this subdocument already exists, reuse it"; only a plain literal object with neither mints a fresh one.
      const known = typeof entry === 'string' || (entry && typeof entry === 'object' && ((entry as { '@id'?: unknown }) ['@id'] || (entry as { id?: unknown }).id));
      const embeddedId = known ? idOf(entry) : mintEmbedded(db, id, field, entry as Record<string, unknown>);
      db.write.addPair(graph, id, field.name, embeddedId);
    }
    return;
  }

  if (field.storage === 'literal') {
    for (const entry of entries) {
      if (typeof entry !== 'string' && typeof entry !== 'number' && typeof entry !== 'boolean') {
        throw new Error(`ApeironNgn: '${field.name}' expects a literal value, got ${JSON.stringify(entry)}`);
      }
    }
    const held = db.engine.values(graph, id, field.name);
    if (held.length === entries.length && held.every((v, i) => v === entries[i])) return; // the same value: nothing to write
    db.write.clearField(graph, id, field.name);
    for (const entry of entries) db.write.addPair(graph, id, field.name, entry as string | number | boolean);
    return;
  }

  // reference (a one-to-one or a set): the ids named; a reference never deletes what it points at.
  const ids = [...new Set(entries.map(idOf))];
  db.write.clearField(graph, id, field.name);
  for (const target of ids) db.write.addPair(graph, id, field.name, target);
}

// ---------------------------------------------------------------------------------------------
// The class hierarchy
// ---------------------------------------------------------------------------------------------

export class ApeironInstance {
  readonly store: Db;
  readonly id: string;
  constructor(store: Db, id: string) {
    this.store = store;
    this.id = id;
  }
}

/** `links`/`props`/`tombstonedAt`/`holder` — used only by `TreeNode` and below now that `Link`/
 *  `StringProp` don't extend it (kept as its own level anyway: a real conceptual boundary,
 *  "participates in the links/props/lifecycle system", separate from `TreeNode`'s "has a title
 *  and a position in the tree"). No `unfolded` field here anymore — fold state moved to
 *  `TreeView.unfolds` (Aperas-treeview-design.md), per-view instead of a single flag every viewer
 *  shares. */
export class BaseNode extends ApeironInstance {
  declare links?: ApeironNode[];
  declare props?: ApeironNode[];
  declare tombstonedAt?: string;
  declare holder?: boolean;

  /** `resolveBlockLinks`'s (`artifacts.ts`) own way of minting a wikilink-derived `Link` — one per
   *  distinct target, never one per raw `[[code]]` occurrence (Aperas-apeironngn-design.md §4
   *  Step 8: `.links` is a real traversal axis alongside `children`, so two edges to the same
   *  target is a graph-correctness smell, not just a display nit). `positions` (block-relative
   *  offsets, one per occurrence of `target` in this block's text) become one `{key: 'position',
   *  value: '<offset>'}` prop per entry. Reintroduces the "mint id, wrap, set fields" half of the
   *  workaround `links` becoming `storageKind: 'embed'` retired — necessarily so:
   *  `mintEmbedded` only writes an entry's own top-level reference/literal fields, it doesn't
   *  recurse into a nested `Set`-typed one, so a single-call `{target, props}` literal can't mint
   *  its `props` correctly.
   *
   *  Deliberately does *not* attach the fresh `Link` to `this.links` itself (the "attach by id"
   *  half of that old workaround) — `resolveBlockLinks` calls this only for a target/position-set
   *  that has no reusable match among this block's existing wikilink `Link`s, then assembles the
   *  *whole* surviving id list (reused + freshly minted) and writes `.links` once. That single
   *  write is what makes `writeField`'s own embed-diff (`hardDeleteNode`) clean up whatever
   *  didn't survive — a stale wikilink whose target disappeared, or one superseded by a fresh mint
   *  for the same target with different positions — without this method needing to delete
   *  anything itself. */
  mintWikilink(target: string, positions: number[]): string {
    const linkId = `${this.id}:links:Link:${generateNodeId()}`;
    const link = createNode(this.store, linkId, { under: this.id }) as unknown as Link;
    link.target = target as unknown as TreeNode;
    link.props = positions.map((position) => ({ '@type': 'StringProp', key: 'position', value: String(position) })) as unknown as ApeironNode[];
    return linkId;
  }
}

/** `title`/`text`/`key`/`parent` — shared by every tree-positioned kind. `key` replaces the old
 *  per-class `blockId`/`artifactId`/`folderId` literal fields: each was always identical to its own
 *  id's local part by construction, so it's derived here, never its own stored triple. `parent` is
 *  the derived reverse side of the container's `children` list (the schema's `parent`, `aperasSchema.ts`): the engine reads it from the list that holds the node,
 *  in whichever graph, and it is never assigned — a write of it throws. */
export class TreeNode extends BaseNode {
  declare title?: string;
  declare text?: string;
  declare parent?: TreeNode;
  /** The id of the container a tombstone was removed from; absent on a live node. */
  declare formerParent?: string;

  get key(): string {
    return this.id.slice(this.id.indexOf(':') + 1);
  }

  /** Every concrete child, in tree order. No default here — every concrete class below overrides
   *  it (`BlockNode`/`FolderNode`: `children`; `ArtifactNode`: `root`, wrapped in an array). A
   *  bare `TreeNode` is never instantiated directly (`classForId` only ever dispatches to a leaf
   *  class), so a call reaching this base implementation is a real bug, not a normal miss. */
  get treeChildren(): TreeNode[] {
    throw new Error(`ApeironNgn: '${this.constructor.name}' doesn't override treeChildren.`);
  }

  /** Mirror of `treeChildren`'s read side — appends one new child id, however this concrete kind
   *  actually stores it. Same "every concrete class overrides it" contract as `treeChildren`. */
  appendChild(_childId: string): void {
    throw new Error(`ApeironNgn: '${this.constructor.name}' doesn't override appendChild.`);
  }

  /** `kg:insert`'s primitive (Aperas-crud-design.md §7) — positions `childId` next to `anchorId`
   *  among this node's children instead of always at the tail. Overridden by `BlockNode`/
   *  `FolderNode` (both can parent positioned Block children — a Folder's README content is
   *  ordered content same as any artifact's); `ArtifactNode` inherits `BlockNode`'s. Not overridden
   *  by anything else, since only those three kinds have `children` at all. */
  insertChild(_childId: string, _anchorId: string, _side: 'before' | 'after'): void {
    throw new Error(`ApeironNgn: '${this.constructor.name}' doesn't override insertChild.`);
  }

  /** `tree.ts`'s old `renderTree`, folded — kind-generic via `treeChildren` instead of
   *  `childIds(node, kind)`'s manual branch. `opts.view` (Aperas-treeview-design.md §5) switches to
   *  the view-based renderer; omitted, this keeps the plain title-only/always-recurse default. */
  renderTree(opts: TreeOptions = {}): string[] {
    if (opts.view) return renderTreeWithView(this.store, this.id, opts.view, opts);
    const lines: string[] = [];
    renderTreeLines(this, 0, opts, lines);
    return lines;
  }

  /** `path.ts`'s old `resolveIdToPath`, folded. Walks `.parent` up to the owning
   *  `ArtifactNode`/`FolderNode`, collecting each hop's slugified `title`, then prepends that
   *  node's own `path`. Returns `null` on anything unwalkable: a missing document, or a
   *  `BlockNode` with no `parent` set. An artifact and its document content are the same node now
   *  (`ArtifactNode extends BlockNode`, merged) — a heading directly under it is `<artifact>/
   *  <heading>`, one hop, with nothing synthetic in between to skip. */
  toPath(): string | null {
    const segments: string[] = [];
    let current: TreeNode = this;
    for (;;) {
      const kind = nodeKindFromId(current.id);
      if (kind === 'ArtifactNode' || kind === 'FolderNode') {
        // The path of the container is derived from its parent chain (`derivedPath.ts`), through `formerParent` for a tombstone; a chain that does not reach the root has no path.
        const graph = graphOfId(this.store, current.id);
        const path = graph === undefined ? null : deriveFormerPath(this.store, graph, current.id);
        if (path === null) return null;
        return segments.length > 0 ? `${path}/${segments.join('/')}` : path;
      }
      if (kind !== 'BlockNode') return null; // a subdoc (Link/StringProp) — no structural parent
      if (current.title === undefined) return null;
      segments.unshift(slugify(current.title));
      if (current.parent) { current = current.parent; continue; }
      // A tombstone is in no list: its path goes on through the container it was removed from, and breaks where that node was pruned.
      const former = current.tombstonedAt !== undefined ? current.formerParent : undefined;
      if (former === undefined || !nodeExists(this.store, former)) return null;
      current = wrap(this.store, former) as unknown as TreeNode;
    }
  }

  /** `toPath()` as a reference to the node reads it where no graph is named: the path of a node of the threads graph with the alias `.threads` in front, the path of any other node as it is. */
  toDisplayPath(): string | null {
    const path = this.toPath();
    return path === null ? null : aliasedPath(this.store, graphOfId(this.store, this.id), path);
  }

  /** `resolve.ts`'s old `descend`/`resolveCreate.ts`'s equivalent single hop, folded — exact-then-
   *  prefix slug match among this node's `treeChildren`, whatever kind they are (a `BlockNode`
   *  heading, or a `FolderNode`/`ArtifactNode` one level down the structural tree — both declare
   *  `title` on `TreeNode` itself, so one match rule covers every hop of the deep-path grammar,
   *  not just the heading tier). Read-only: returns the matched child, or `null` on a miss; throws
   *  on ambiguity, same distinction the free functions already drew. */
  findChild(text: string): TreeNode | null {
    const candidates = this.treeChildren.filter((c) => c.title !== undefined);
    const wantSlug = slugify(text);
    let matches = candidates.filter((c) => slugify(c.title!) === wantSlug);
    if (matches.length === 0) {
      matches = candidates.filter((c) => slugify(c.title!).replace(/^-+/, '').startsWith(wantSlug));
    }
    if (matches.length > 1) {
      throw new Error(`'${text}' is ambiguous among: ${matches.map((m) => `${m.id} ("${m.title}")`).join(', ')}`);
    }
    return matches[0] ?? null;
  }

  /** `collect.ts`'s old `collectBlockNodes`, folded onto `TreeNode` (not `BlockNode` alone — the
   *  starting point can be any tree-positioned kind; only `BlockNode` descendants are collected).
   *  Without `recursive`, only `this` itself is visited (and only collected if it's a
   *  `BlockNode`); with `recursive`, every kind along the way is walked but only `BlockNode`s are
   *  collected. */
  collectDescendants(recursive: boolean): Array<{ id: string; node: TreeNode }> {
    const out: Array<{ id: string; node: TreeNode }> = [];
    const visit = (node: TreeNode, isRoot: boolean): void => {
      if (nodeKindFromId(node.id) === 'BlockNode') out.push({ id: node.id, node });
      if (isRoot && !recursive) return;
      for (const child of node.treeChildren) visit(child, false);
    };
    visit(this, true);
    return out;
  }
}

export class BlockNode extends TreeNode {
  declare type?: string;
  declare children?: TreeNode[];

  get treeChildren(): TreeNode[] {
    return this.children ?? [];
  }
  appendChild(childId: string): void {
    appendOrderedChild(this.store, this.id, childId);
  }

  /** `kg:insert`'s own primitive (Aperas-crud-design.md §7) — positions `childId` next to
   *  `anchorId` among `this`'s children, and unconditionally clears `childId`'s own `.holder`:
   *  asserting a position is itself sufficient promotion signal (§4.2 (p)), independent of whether
   *  `childId` was ever a placeholder — a no-op clear for an already-real node being plainly moved. */
  insertChild(childId: string, anchorId: string, side: 'before' | 'after'): void {
    insertOrderedChild(this.store, this.id, childId, anchorId, side);
    (wrap(this.store, childId) as unknown as BaseNode).holder = undefined;
  }

  /** `project.ts`'s old block-rendering half of `projectArtifactToMarkdown`, folded — a real
   *  instance's property reads are indistinguishable from a plain object's to `serializeBlock`,
   *  so nothing there needed changing. Return type is `string | null` only so `ArtifactNode`'s
   *  override (nullable — "nothing ingested yet") stays override-compatible; an ordinary
   *  `BlockNode` always has a `type` and never actually returns `null` here. `lang` (linking.md's
   *  Task 1 — lead-in-term extraction/id-anchor splicing need to know which script's length-cap
   *  unit applies) defaults to `'en'` for a plain nested `BlockNode` called directly, which has no
   *  frontmatter of its own to read one from; `ArtifactNode`'s own override below is what actually
   *  computes it, from the owning document's frontmatter, and passes it down through this call. */
  toMarkdown(lang: DocLang = 'en', links?: LinkDestinations): string | null {
    return serializeBlock(this, lang, links);
  }

  /** `artifacts.ts`'s old `materializeBlockTree`, folded — the old (already-ingested) tree,
   *  rebuilt as a plain nested object in exactly the shape `reconcile.ts` expects (`type`/`title`/
   *  `text`/`children`/`blockId`, `links` as bare ref-id strings). Still produces a `blockId` key
   *  in its output — that's `reconcile.ts`'s external contract, unaffected by `key` replacing the
   *  old stored field internally. `props` is included as `{id, key, value}` triples (not the
   *  JSON-LD `@id`/`@type` shape) — `carryForwardFields`'s own consumer shape, matching by `key`
   *  against the fresh parse's props so an unchanged value keeps its stable id. No `unfolded` here
   *  — that per-node flag is gone (Aperas-treeview-design.md), so there's nothing left to carry
   *  forward for it. */
  toReconcileShape(): any {
    const links = (this.links as ApeironNode[] | undefined)?.map((l) => l.id) ?? [];
    const props = (this.props as any[] | undefined)?.map((p) => ({ id: p.id, key: p.key, value: p.value }));
    return {
      blockId: this.key,
      type: this.type,
      title: this.title,
      ...(this.text !== undefined ? { text: this.text } : {}),
      ...(this.holder ? { holder: true } : {}),
      ...(links.length ? { links } : {}),
      ...(props?.length ? { props } : {}),
      children: (this.children ?? []).map((c) => (c as unknown as BlockNode).toReconcileShape()),
    };
  }

  /** `artifacts.ts`'s old `writeBlockTree`, folded — writes a freshly-parsed-and-reconciled
   *  `ParsedBlockNode` tree into the `Store`, one node at a time. Every node already carries a
   *  real `blockId` by this point (freshly minted at parse time for a brand-new node, or carried
   *  forward from its old match by `reconcile.ts`'s `carryForwardFields`) — `this` is already
   *  `wrap()`ped at that id, nothing left to mint here.
   *
   *  Carries `links` forward unconditionally now.
   *  Earlier this dropped every carried-forward wikilink `Link` unconditionally here
   *  (the fix for a real duplication bug: `resolveBlockLinks`, run right after this, used to
   *  unconditionally append a fresh wikilink `Link` on top of whatever survived, so an unchanged
   *  `[[wikilink]]` grew one more duplicate every re-ingestion). That fix is now one layer further
   *  down instead: `resolveBlockLinks` has since gained its own reuse-or-remint logic (a snapshot
   *  of each block's *old* wikilink `Link`s — id, target, positions — taken by `ingestFromDisk`
   *  just before this method runs), so it needs the carried-forward ids still live here in order to
   *  reuse an exact-match one's identity, and writes `.links` itself exactly once with the final
   *  surviving set — `writeField`'s embed-diff cleans up whatever that write doesn't include.
   *
   *  No explicit `this.parent = ...` here: `this.children = [...]` below puts each child in the list of `this`,
   *  using final (already-reconciled) ids, and `parent` is read from that list — there is no earlier stamp to go stale.
   *
   *  Always clears `this`'s own `.holder` (Aperas-crud-design.md §6) — `this` reaching this method
   *  at all means real content is being written to it right now, whether for the first time or as a
   *  Stage-A-matched placeholder finally being promoted (channel (i)): `carryForwardFields`
   *  (reconcile.ts) never copies `.holder` onto the reconciled plain-object tree this method reads
   *  from, but that alone never touched the stored value — this write is what actually does.
   *  Safe unconditionally *only* because of the per-child skip just below — a still-unmatched
   *  holder child (spliced back in place by `reconcile.ts`'s own fix, §5, rather than promoted)
   *  never reaches its own `hydrateFromParsed` call at all, so it never hits this line either. */
  hydrateFromParsed(parsed: ParsedBlockNode): void {
    this.type = parsed.type;
    this.title = parsed.title;
    this.text = parsed.text ?? undefined;
    this.props = parsed.props?.length ? (parsed.props as unknown as ApeironNode[]) : undefined;
    const carriedLinkIds = ((parsed as any).links as string[] | undefined) ?? [];
    this.links = carriedLinkIds.length ? (carriedLinkIds as unknown as ApeironNode[]) : undefined;
    this.holder = undefined;
    for (const child of parsed.children ?? []) {
      // A holder-flagged entry here is one §5's reconciliation splice preserved in place, still
      // unmatched — the exact same store node it always was, just repositioned. Never re-hydrate
      // it: that would wrongly clear its own `.holder` above, "promoting" it despite no real
      // content having actually arrived. Its id still gets wired into `this.children` below, same
      // as any other child.
      if ((child as any).holder) continue;
      (wrapOrCreate(this.store, `BlockNode:${child.blockId}`, { under: this.id }) as unknown as BlockNode).hydrateFromParsed(child);
    }
    this.children = (parsed.children ?? []).map((c) => `BlockNode:${c.blockId}` as unknown as TreeNode);
  }
}

/** Merged with what used to be a separate synthetic root `BlockNode` per artifact — an
 *  `ArtifactNode` *is* its own document content now (`extends BlockNode`), not a thin wrapper
 *  pointing at one via a `root` reference. `treeChildren`/`findChild`/`appendChild` all come
 *  straight from `BlockNode` unmodified: a top-level heading is an ordinary child, appending one
 *  is an ordinary ordered-containment append, no "already has a root" singular-child case to
 *  guard. `text` is a derived abstract/preview (`extractAbstract`, copied from the first
 *  descendant with content — deliberately duplicated with whatever's already in `children`, not
 *  consumed away from it), never `this`'s own leading paragraph the way a heading's `text` is. */
export class ArtifactNode extends BlockNode {
  declare fileHash?: string;
  declare lastTrackedAt?: string;
  declare ingestedHash?: string;
  declare lastIngestedAt?: string;
  /** Hash of the markdown `kg:project` actually wrote to disk, last time it wrote anything
   *  (Aperas-crud-design.md §15) — distinct from `ingestedHash`, which tracks the opposite
   *  direction's own baseline (last content reconciled *from* disk, or refreshed by `kg:update` to
   *  mean "graph is ahead of disk"). Sole purpose: `kg:track --reverse` compares this against a
   *  fresh `toMarkdown()` hash to detect drift, without ever writing to disk itself. */
  declare projectedHash?: string;

  /** `artifacts.ts`'s old `trackArtifact`'s per-node half, folded — registers or refreshes this
   *  lightweight ArtifactNode against `artifactPath`'s current file content, skipping when the
   *  hash hasn't changed. Takes the path explicitly (not `this.path`) since a brand-new,
   *  not-yet-tracked instance has no `path` of its own yet. `content` is the file's text when the
   *  caller has already read it (`trackArtifact` reads it before it makes a new record, so a file
   *  that cannot be read leaves no record); otherwise it is read here. */
  trackFromDisk(artifactPath: string, content: string = readFileSync(join(artifactsRootOf(this.store, graphOfId(this.store, this.id)), artifactPath), 'utf-8')): { tracked: boolean } {
    const fileHash = computeFileHash(content);
    // Both must hold for a real no-op: a pure rename (matched by trackAllArtifacts/
    // trackArtifactsScoped's own Gestalt/exact-key matching) is the common case where content is
    // byte-identical across the move — `fileHash` alone would wrongly call that "unchanged" and
    // skip the `this.path` write below, silently leaving this node stuck at its old, now-missing
    // path while the caller believes the rename succeeded (confirmed live: this is why a
    // content-preserving rename previously reported success while actually leaving the old node
    // untouched and creating a fresh duplicate at the new path instead).
    if (this.fileHash === fileHash && derivePathOfIdOrNull(this.store, this.id) === artifactPath) {
      console.log(`[ApeironNgn Artifacts] Skipping '${artifactPath}' — content unchanged (hash: ${fileHash.slice(0, 12)}...)`);
      return { tracked: false };
    }
    this.title = basename(artifactPath);
    this.fileHash = fileHash;
    this.lastTrackedAt = new Date().toISOString();
    // Aperas-crud-design.md §6: a path match here is channel (i)'s whole promotion story for
    // Folder/Artifact — unconditional, same reasoning as BlockNode.hydrateFromParsed's own clear.
    this.holder = undefined;
    console.log(`[ApeironNgn Artifacts] Tracking '${artifactPath}' (hash: ${fileHash.slice(0, 12)}...)`);
    return { tracked: true };
  }

  /** `project.ts`'s old `projectArtifactToMarkdown`'s render half, folded. `null` when this
   *  artifact has no content yet. `super.toMarkdown()` is `BlockNode`'s own (`serializeBlock(this)`)
   *  — dispatching on `this.type` (still `'root'`, unchanged from the old synthetic wrapper's own
   *  type) hits `serializeBlock`'s container-fallback case, rendering `children` with nothing of
   *  `this`'s own emitted first, exactly as it did through the old `this.root.toMarkdown()`
   *  indirection.
   *
   *  Checks `children.length`, not `ingestedHash` (an earlier version of this guard did, back when
   *  a real disk-based ingest was the only way content ever arrived) — `kg:insert` (Aperas-crud-
   *  design.md §7) can now populate a holder `ArtifactNode`'s children directly, with `ingestedHash`
   *  staying `undefined` forever since `ingestFromDisk` never runs on it. `children` itself is
   *  never `undefined` for `orderedContainment` (always a real, possibly-empty array by
   *  construction), so an empty one is the actually-correct "nothing to render yet" signal. */
  toMarkdown(): string | null {
    if ((this.children ?? []).length === 0) return null;
    const lang = extractLangFromFrontmatter(getProp(this as unknown as HasProps, 'frontmatter'));
    return withFrontmatter(super.toMarkdown(lang, linkDestinationsFrom(this.store, this.id))!, this);
  }

  /** `artifacts.ts`'s old `ingestArtifact`'s per-node half, folded — AST-parses and commits this
   *  artifact into a fractal tree of `BlockNode`s, only if its file hash has changed since the
   *  last ingestion. Reads `artifactPath` from the parent chain (`derivedPath.ts`; the node is placed by the time ingestion
   *  runs — tracking is a prerequisite). Returns `pendingLinks` for the caller to resolve
   *  afterward (`artifacts.ts`'s `resolveBlockLinks` — a multi-block sweep, stays free) rather
   *  than resolving them here: the implicit `[[wikilink]]` base needs an already-persisted
   *  `.parent` chain, so link resolution has to run *after* the tree write completes, not as
   *  part of it. Also returns `oldLinkTargets` (this artifact's *previous* per-block resolved
   *  target sets, before anything in this ingestion runs) for that same later caller to diff
   *  against — reconciliation itself can't see whether a block's *link resolution outcome*
   *  changed, only whether its own text/structure did: `resolveBlockLinks` runs after this
   *  method returns, so no block's *new* links exist yet at this point, matched or not. Same
   *  reasoning for `oldWikilinksByBlock` (id/target/positions, not just target ids) — the only
   *  chance to see a matched block's *existing* wikilink `Link`s before `hydrateFromParsed`'s own
   *  carry-forward and `resolveBlockLinks`'s reuse-or-remint decision both run on them.
   *
   *  `force` (Aperas-crud-design.md §14): reconciliation against real disk content can only ever
   *  discover a removal the same way it always has — anything not in the fresh parse is gone. That
   *  includes content that only ever existed in-graph (via `kg:insert`/`kg:update`) and was simply
   *  never projected back to disk yet — reconciliation has no way to tell the two apart. Rather than
   *  applying such a removal silently, a non-empty `tombstones` list is held back unapplied when
   *  `force` is false: nothing is written (no `hydrateFromParsed`, no `applyTombstone`, hashes left
   *  exactly as they were), and the tombstone previews are returned as `pendingConfirmation` instead
   *  for the caller to surface and re-run with `force: true` once confirmed.
   *
   *  `bypassUnchangedCheck` (AperasKG/artifacts/history/linking.md's Milestones — the cross-artifact
   *  dangling-reference retry sweep, `artifacts.ts`'s `retryDanglingRefs`): this artifact's own text
   *  genuinely hasn't changed, but something *it* links to just came into existence elsewhere, so its
   *  link resolution needs a fresh pass regardless. Deliberately a separate parameter, not a matter
   *  of just clearing `ingestedHash` externally first — `hadContent` below reads that same field to
   *  mean "was this artifact ever ingested before" (reconcile vs. fresh-mint every block), and
   *  clearing it to force past the skip would also make a real, previously-ingested artifact look
   *  brand new, discarding every existing block's identity instead of reconciling against it. */
  ingestFromDisk(force: boolean = false, bypassUnchangedCheck: boolean = false, run?: IngestRun): (IngestResult & {
    pendingLinks: PendingLinkCodes[];
    oldLinkTargets: Map<string, Set<string>>;
    oldWikilinksByBlock: Map<string, Array<{ id: string; target: string; positions: number[] }>>;
    /** Converts again what stayed as written for want of a target the file itself creates; returns the link occurrences to resolve, read again. Absent when the body was held back. */
    secondPass?: () => PendingLinkCodes[];
    pendingConfirmation?: Array<{ blockId: string; type?: string; title?: string }>;
  }) | null {
    if (!bypassUnchangedCheck && this.ingestedHash === this.fileHash) {
      console.log(`[ApeironNgn Artifacts] '${derivePathOfIdOrNull(this.store, this.id) ?? this.id}' unchanged since last ingestion — skipping.`);
      return null;
    }

    const artifactPath = derivePathOfId(this.store, this.id); // a node whose chain does not reach the root is refused here
    const content = readFileSync(join(artifactsRootOf(this.store, graphOfId(this.store, this.id)), artifactPath), 'utf-8');
    // The parse that the plan of the run made of this very text is taken instead of a second one.
    const planned = run?.parsed.get(this.id);
    run?.parsed.delete(this.id);
    const { root: newRoot, frontmatter } = planned !== undefined && planned.content === content ? planned.result : parseMarkdownTree(content);
    // The ids that the anchors of the file give (design/core.md, Ids that ingest keeps): a block keeps the id of its anchor unless a rule says it may not; the rest get new ones, and are reported.
    const droppedGivenIds = resolveGivenIds(this.store, newRoot, this.id, run);
    // A file that takes a placeholder document over (design/core.md, A placeholder document): each heading whose title, without its marks, is the one of a placeholder at its place gets the placeholder's id.
    const placeholders = placeholderHeadings(this as unknown as { treeChildren: Array<{ id: string }> }, this.store);
    if (placeholders.size > 0) takeOverPlaceholders(newRoot, placeholders);
    const now = new Date().toISOString();
    // The text of every block is converted to the stored form (`[title](aperas://id/<ID>)`) before the reconcile compares, so that the comparison reads the stored form against the stored form.
    // A reference whose target the file itself creates cannot be resolved yet: it stays as written and is converted again below, once the document is written.
    const docLang = extractLangFromFrontmatter(frontmatter);
    const ownPath = aliasedPath(this.store, graphOfId(this.store, this.id), artifactPath);
    const pendingConversion = convertParsedTree(this.store, newRoot, ownPath, docLang);
    // Purely a rename-detection content fingerprint now (`matchLeftoverByAbstract`, `reconcile.ts`)
    // — never the reader-facing abstract (discussion/core.md's 2026-09-20 redesign). No longer used
    // to seed `description` either: tried once (a migration pass auto-populating `description` from
    // this exact value for every artifact with no explicit frontmatter), reverted the same day —
    // `text` is just whatever the first descendant with content happens to be, routinely not a real
    // description at all (a `**Discussion**: [link]` pointer, say), so most of the corpus ended up
    // with a `description` that was actively wrong, not merely a placeholder. `description` is
    // author-opt-in only now: unset until someone actually writes one in frontmatter.
    const text = extractAbstract(newRoot);
    // One `StringProp` per frontmatter key, not one opaque blob — every key found is preserved,
    // known or not, so a hand-authored field this engine doesn't yet recognize still round-trips
    // through projection. Carries each existing prop's id forward when its own value hasn't
    // changed, same "prop-id churn" fix §4's rollout narrative already applied elsewhere, just
    // per-key here instead of per-block.
    const frontmatterFields = parseFrontmatterFields(frontmatter);
    let descriptionUnresolved = false;
    if (frontmatterFields.description) {
      const converted = convertTextLinks(this.store, frontmatterFields.description, ownPath);
      frontmatterFields.description = converted.text;
      descriptionUnresolved = converted.unresolved;
    }
    const oldProps = this.props as unknown as PropEntry[] | undefined;
    let props = Object.keys(frontmatterFields).length > 0
      ? Object.entries(frontmatterFields).map(([key, value]) => carryForwardProp(oldProps, key, value))
      : undefined;
    // `description`'s own markdown links, extracted the same way any block's text is
    // (`collectLinkCodesFromText`) and keyed by this artifact's own bare snowflake — `resolveBlockLinks`
    // (`shell/artifacts.ts`) unions this key set with `oldWikilinksByBlock`'s, which already
    // captures this same key's *prior* wikilinks (collected below) — so a `description` edit that
    // doesn't change a link's target reuses that `Link`'s id rather than reminting it. Scoped
    // assumption: in the ordinary case (a heading/non-paragraph leading child), this artifact's own
    // bare snowflake never separately appears as a `pendingLinks` key from body content, so this is
    // the only entry for it — see `fullIdForKey`'s own doc comment (`shell/artifacts.ts`) for
    // the matching resolver-side fix this depends on.
    let descriptionLinkCodes = collectLinkCodesFromText(frontmatterFields.description ?? '');

    let finalRoot: ParsedBlockNode = newRoot;
    let reconciliation: ReconciliationStats | null = null;

    // Whether this artifact already has ingested content from a previous run. `children` can't
    // answer this — `orderedContainment` always reads back as a real (possibly empty) array, never
    // `undefined` — so this reads the same "ever ingested" signal `ingestedHash` already exists
    // for. `this` plays the role the separate root `BlockNode` used to play, so reconciling
    // against "the old tree" now means reconciling against `this`'s own current state, via the
    // very same `toReconcileShape` every ordinary `BlockNode` already has (inherited, not
    // overridden).
    const hadContent = this.ingestedHash !== undefined || placeholders.size > 0; // a document that holds placeholders is reconciled against them, though it was never ingested
    const oldLinkTargets = new Map<string, Set<string>>();
    const oldWikilinksByBlock = new Map<string, Array<{ id: string; target: string; positions: number[] }>>();
    // Captured up front, ahead of the tombstone-confirmation gate below — frontmatter/`description`
    // is applied unconditionally next, regardless of whether that gate ends up holding the *body*
    // update back, so its own old-wikilink snapshot has to exist either way.
    if (hadContent) {
      collectLinkTargetsByBlock(this, oldLinkTargets);
      collectOldWikilinksByBlock(this, oldWikilinksByBlock);
    }

    // Orthogonal to body-content reconciliation (never removes anything, so nothing here needs the
    // tombstone-confirmation gate below) — applied unconditionally, before that gate might hold the
    // body update back. Confirmed live this matters: an already-tombstoned child not filtered out of
    // `toReconcileShape()`'s "old tree" side gets wrongly re-flagged as "would remove" by
    // `reconcileTree` on every forced re-ingest (a pre-existing, unrelated corpus quirk — the
    // "dead-container"/tombstone-blind-spot family issues/core.md already tracks) — without this,
    // that quirk alone would have silently blocked frontmatter/`description` from ever landing on
    // any artifact it happens to affect, for a completely unrelated reason.
    this.props = props as unknown as ApeironNode[];
    let descriptionPendingLinks: PendingLinkCodes[] = descriptionLinkCodes.length > 0
      ? [{ blockId: this.key, codes: descriptionLinkCodes }]
      : [];

    if (hadContent) {
      const oldTree = this.toReconcileShape();
      console.log(`[ApeironNgn Artifacts] Reconciling '${artifactPath}' against its previously ingested tree...`);
      const { finalTree, tombstones, stats } = reconcileTree(oldTree, newRoot, now);
      if (tombstones.length > 0 && !force) {
        console.log(`[ApeironNgn Artifacts] '${artifactPath}' would remove ${tombstones.length} node(s) — held back pending confirmation (re-run with --force to apply).`);
        // Scoped to this artifact's own key alone, matching `collectOldWikilinksByBlock`'s own
        // contract: `pendingLinks` here is `descriptionPendingLinks` only (the body never got
        // re-scanned by `extractLinkCodes` below, since that runs after this early return), so
        // `oldLinkTargets`/`oldWikilinksByBlock` must cover that same population, not the whole
        // artifact — handing back the full recursive maps collected above lets `resolveBlockLinks`'s
        // key-union treat every untouched body block as "now has zero codes" and wipe its real
        // `.links`. Found live, `design/treeview.md`, 2026-09-22 — the same scope-mismatch class
        // already fixed for `kg:update --text-only` and `repairLinkIntegrity` (issues/linking.md's
        // Open Issues (3)), missed here because this call site was never exercised until now.
        const ownOldLinkTargets = new Map(oldLinkTargets.has(this.key) ? [[this.key, oldLinkTargets.get(this.key)!]] : []);
        const ownOldWikilinksByBlock = new Map(oldWikilinksByBlock.has(this.key) ? [[this.key, oldWikilinksByBlock.get(this.key)!]] : []);
        return {
          blockCount: 0,
          reconciliation: stats,
          pendingLinks: descriptionPendingLinks,
          oldLinkTargets: ownOldLinkTargets,
          oldWikilinksByBlock: ownOldWikilinksByBlock,
          pendingConfirmation: tombstones.map((t) => ({ blockId: t.blockId, type: t.type, title: t.title })),
        };
      }
      finalRoot = finalTree;
      reconciliation = stats;
      for (const tombstone of tombstones) applyTombstone(this.store, tombstone);
      console.log(`[ApeironNgn Artifacts] Reconciliation: ${stats.matched} matched, ${stats.moved} moved, ${stats.changed} changed, ${stats.added} added, ${stats.removed} removed.`);
    }

    // `finalRoot` itself is never materialized as its own document any more — only its `children`
    // are real `BlockNode`s. Its own `blockId`/`parent` (whether freshly minted by this parse, or
    // carried forward from `oldTree` by `reconcileTree`'s `carryForwardFields`) are simply
    // discarded — nothing needs to stamp `.parent` onto the parsed tree: `this.children = ...` inside
    // `hydrateFromParsed`, below, puts each direct child in the list of `this.id`, which is what `parent` reads.

    const blockCount = (finalRoot.children ?? []).reduce((sum, c) => sum + countBlocks(c), 0);
    console.log(`[ApeironNgn Artifacts] Ingesting '${artifactPath}' as fractal tree (${blockCount} blocks)...`);

    // Full-slug-path collision rejection (design/linking.md's Full-Path Collisions; planning/
    // linking.md's Slice 2 Task 2) — must run against this still-unmodified store, before anything
    // below writes a single block, so a rejected document leaves no partial write behind.
    rejectSlugPathCollisions(this.store, artifactPath, finalRoot.children ?? [], graphOfId(this.store, this.id));

    const pendingLinks = extractLinkCodes(finalRoot);

    const title = basename(artifactPath);

    // `hydrateFromParsed` writes `props` from its argument and so empties what the front matter wrote above (the root has none of its own): the entries, which carry the ids of the
    // props that are kept, go in with it. Written after it, they would name props the call had just removed, and read back with no key and no value.
    if (props) finalRoot = { ...finalRoot, props: props as unknown as ParsedBlockNode['props'] };
    this.hydrateFromParsed(finalRoot);

    // Second pass (`secondPass`, run by `ingestArtifact` once this call has returned): what stayed as written because its target was not there yet is converted when the document is written.
    const secondPass = (): PendingLinkCodes[] => {
      const changedBlocks = pendingConversion.size > 0 ? convertParsedTreeAgain(this.store, finalRoot, pendingConversion, ownPath, docLang) : new Map();
      if (descriptionUnresolved && frontmatterFields.description) {
        const converted = convertTextLinks(this.store, frontmatterFields.description, ownPath, ownPath, true);
        if (converted.text !== frontmatterFields.description) {
          frontmatterFields.description = converted.text;
          props = Object.entries(frontmatterFields).map(([key, value]) => carryForwardProp(props, key, value));
          this.props = props as unknown as ApeironNode[];
          descriptionLinkCodes = collectLinkCodesFromText(converted.text);
          descriptionPendingLinks = descriptionLinkCodes.length > 0 ? [{ blockId: this.key, codes: descriptionLinkCodes }] : [];
        }
      }
      if (changedBlocks.size > 0) this.text = extractAbstract(finalRoot) || undefined;
      const refreshed = pendingLinks.filter((p) => !changedBlocks.has(p.blockId) && p.blockId !== this.key);
      for (const [blockId, codes] of changedBlocks) if (codes.length > 0) refreshed.push({ blockId, codes });
      return [...refreshed, ...descriptionPendingLinks];
    };

    this.title = title;
    this.text = text || undefined;
    this.ingestedHash = this.fileHash;
    this.lastIngestedAt = now;

    return { blockCount, reconciliation, ...(droppedGivenIds.length > 0 ? { droppedGivenIds } : {}), pendingLinks: [...pendingLinks, ...descriptionPendingLinks], oldLinkTargets, oldWikilinksByBlock, secondPass };
  }
}

export interface IngestResult {
  blockCount: number;
  reconciliation: ReconciliationStats | null;
  /** The id anchors of the file that gave their block a new id, each with its reason (`shell/givenIds.ts`). */
  droppedGivenIds?: DroppedGivenId[];
}

/** Tombstones one node through the write layer: the engine takes it out of the list of its container, releases its children, links and props (the nodes it
 *  embeds go with them), and sets the marker; its literals stay, and so do the references that name it. Nothing happens to a node with no record. */
export function tombstoneNode(db: Db, id: string, at: string): void {
  const graph = graphOfId(db, id);
  if (graph !== undefined) db.write.tombstone(graph, id, at);
}

/** Makes a tombstoned block live again with its own id (`aperas revive`): its marker and its former container are cleared, and it is listed again, after `anchorId` when
 *  one is given (in the container of the anchor, which must be a live block), else at the end of the container it was removed from (`formerParent`). It is refused
 *  when the node is no block, is live already, or the container it would be listed in is gone or a tombstone. Only the node itself returns, with its `links` made again from its text (its `props` stay lost): a tombstone released
 *  its children, which stay tombstones, each with the node as its former container, and each is revived on its own once its container is live. Every check is made
 *  before the first write, so a refusal changes nothing; a container in another graph than the node is refused (the engine refuses it too). The engine's `revive` does the writing. Gives the id of the container the node is listed in (`parent`) and the links of its text that were skipped, each with the reason (`skipped`). */
export function reviveNode(store: Db, id: string, anchorId?: string): { parent: string; skipped: Array<{ link: string; reason: string }> } {
  if (nodeKindFromId(id) !== 'BlockNode' || !nodeExists(store, id)) throw new Error(`'${id}' is not a block that exists, and only a block is revived.`);
  const node = wrap(store, id) as unknown as BlockNode;
  if (node.tombstonedAt === undefined) throw new Error(`'${id}' is live: there is nothing to revive.`);
  let hostId: string | undefined;
  if (anchorId !== undefined) {
    if (anchorId === id) throw new Error('The anchor cannot be the same node as the one revived.');
    if (nodeKindFromId(anchorId) !== 'BlockNode' || !nodeExists(store, anchorId)) throw new Error(`Anchor '${anchorId}' is not a block that exists.`);
    const anchor = wrap(store, anchorId) as unknown as BlockNode;
    if (anchor.tombstonedAt !== undefined) throw new Error(`Anchor '${anchorId}' is a tombstone: a node is revived after a live block.`);
    hostId = anchor.parent?.id;
    if (hostId === undefined) throw new Error(`Anchor '${anchorId}' has no container to list the node in.`);
    if (nodeKindFromId(hostId) !== 'BlockNode') throw new Error(`Anchor '${anchorId}' is the root block of its artifact: a node is revived after a block that has a block above it.`);
  } else {
    hostId = node.formerParent;
    if (hostId === undefined) throw new Error(`'${id}' keeps no former container: name a live block to revive it after.`);
    if (!nodeExists(store, hostId)) throw new Error(`The container '${hostId}' that listed '${id}' is gone: name a live block to revive it after.`);
    if (nodeKindFromId(hostId) !== 'BlockNode') throw new Error(`'${id}' was listed by '${hostId}', which is no block (an artifact lists its first block as its root): name a live block to revive it after.`);
    if ((wrap(store, hostId) as unknown as TreeNode).tombstonedAt !== undefined) throw new Error(`The container '${hostId}' that listed '${id}' is a tombstone itself: revive it first, or name a live block to revive '${id}' after.`);
  }
  const graph = graphOfId(store, id);
  if (graph === undefined) throw new Error(`'${id}' is in no graph.`);
  if (graphOfId(store, hostId) !== graph) throw new Error(`The container '${hostId}' is in another graph than '${id}': a node is revived in the graph it is in.`);
  const host = wrap(store, hostId) as unknown as BlockNode;
  const parentPath = host.toPath();
  if (parentPath) rejectSlugPathCollisions(store, parentPath, [liveShapeOf(store, id)], graphOfId(store, hostId));
  // The tombstone released the block's `links`; they are made again from its text, with the extraction an update and an ingest use. A link the text holds that cannot point anywhere (a node that is gone) is skipped, not refused, so that a block can always be recovered: it is warned of and left unlinked, and `check-links` names it afterwards.
  const codes = node.text ? collectLinkCodesFromText(node.text) : [];
  const pendingLinks: PendingLinkCodes[] = codes.length > 0 ? [{ blockId: node.key, codes }] : [];
  const at = anchorId === undefined ? undefined : (store.engine.values(graph, hostId, CONTAINMENT) as string[]).indexOf(anchorId) + 1;
  store.write.revive(graph, id, hostId, at);
  const skipped = pendingLinks.length > 0 ? resolveBlockLinks(store, pendingLinks, new Map(), new Map(), findEnclosingArtifactId(node) ?? undefined, 'skip').skipped : [];
  return { parent: hostId, skipped };
}

/** Applies one `reconcile.ts` tombstone record — an unmatched old subtree node, already fully
 *  detached from `finalTree`'s own structure: its `type`, `title` and `text` are the record's (the shell
 *  copies them), and the engine's tombstone does the rest (it leaves its container and releases
 *  `children`, `links` and `props`). */
export function applyTombstone(store: Db, tombstone: any): void {
  const id = `BlockNode:${tombstone.blockId}`;
  if (!nodeExists(store, id)) return;
  const node = wrap(store, id) as unknown as BlockNode;
  node.type = tombstone.type;
  node.title = tombstone.title;
  node.text = tombstone.text ?? undefined;
  tombstoneNode(store, id, tombstone.tombstonedAt);
}

/** Tombstones `node` and its entire subtree over containment, in the graph of `node` — the artifact-removal
 *  counterpart to `applyTombstone` above, used when a whole tracked file disappears from disk
 *  (`artifacts.ts`'s artifact-tombstone path) or a node is removed (`kgRemove.ts`). One engine call: every member leaves its
 *  container and releases its children, links and props, and a member that is a tombstone already keeps its stamp. */
export function tombstoneLiveSubtree(node: TreeNode, now: string): void {
  const graph = graphOfId(node.store, node.id);
  if (graph !== undefined) node.store.write.tombstoneSubtree(graph, node.id, now);
}

/** Aperas-crud-design.md §6 — `kg:project`'s own purity gate for the **(o)** promotion channel:
 *  nothing today stops projecting a subtree that still has holder descendants mid-tree, silently
 *  baking placeholder content into a "real" file. Recurses through `treeChildren` regardless of
 *  kind — a holder can be a `BlockNode` heading or a nested holder `FolderNode`/`ArtifactNode`
 *  alike, all equally unwritable. */
export function hasHolderDescendant(node: TreeNode): boolean {
  for (const child of node.treeChildren) {
    if ((child as unknown as BaseNode).holder) return true;
    if (hasHolderDescendant(child)) return true;
  }
  return false;
}

/** Aperas-crud-design.md §6 — **(o)** projection's own equivalent of `astParser.ts`'s
 *  `extractAbstract`, reading the live graph instead of a freshly parsed file: walks `treeChildren`
 *  depth-first (`node` itself excluded, same as `extractAbstract`'s own `isRoot` skip), returning
 *  the first non-empty `.text` found, truncated the same way. Needed when a holder Folder/Artifact
 *  is promoted by projecting it to a real file for the first time — without this, a
 *  projected-and-thus-real node would read `.text === undefined` forever, and would fail
 *  rename-detection (`matchLeftoverByAbstract`) if it's ever later moved. */
export function deriveAbstractFromLiveChildren(node: TreeNode): string {
  function findFirst(n: TreeNode, isRoot: boolean): string | null {
    if (!isRoot && n.text) return n.text as string;
    for (const child of n.treeChildren) {
      const found = findFirst(child, false);
      if (found) return found;
    }
    return null;
  }
  const raw = findFirst(node, true) ?? '';
  return raw ? truncateForPreview(raw) : raw;
}

/** Every name a block answers to, for a block that is only a parse, or the shape of one: its own path (`path`, which the caller's walk threads in) and any anchor `name` embedded in its `treeAnchor` prop (heading) or raw `text`
 *  (list item/paragraph only — design/linking.md's Anchors section places an embedded anchor nowhere else). Anchor-scanning is deliberately *not* applied to every other non-heading type's `text` (`code`, `blockquote`,
 *  `thematicBreak`, `html`, `table`): their raw content can legitimately contain anchor-tag-shaped substrings as illustrative prose about the convention itself (confirmed live — design/linking.md's own "Anchors" section fenced
 *  examples), which would otherwise read as a real embedded anchor and produce a false collision. [Anchor-Matching Requirement for Resolution](design/linking.md) already treats a genuine embedded anchor as a live resolvable
 *  target, so a collision against one is real, not just against the block's current title (planning/linking.md's Slice 2 Task 2). The store's own index of anchor names (`anchorIndex.ts`) reads the same two places. */
function parsedBlockNames(node: ParsedBlockNode, path: string): string[] {
  const names = [path];
  if (node.type === 'heading') {
    const treeAnchor = getProp(node as unknown as HasProps, HEADING_TREE_ANCHOR_PROP);
    if (treeAnchor) names.push(...extractAnchorNames(treeAnchor));
  } else if (node.type === 'paragraph' || node.type === 'listItem') {
    if (node.text) names.push(...extractAnchorNames(node.text));
  }
  return names;
}

/** The live `BlockNode` children of a container, each under its slug: what a collision of paths is looked up in. */
function slugsUnder(store: Db, graph: string, parentId: string, cache: Map<string, Map<string, string[]>>): Map<string, string[]> {
  const known = cache.get(parentId);
  if (known) return known;
  const bySlug = new Map<string, string[]>();
  const { engine } = store;
  const containment = engine.schema.roles.containment;
  const marker = engine.schema.roles.tombstone;
  if (containment !== undefined) {
    for (const child of engine.items(graph, parentId, containment)) {
      if (!child.startsWith('BlockNode:')) continue;
      if (marker !== undefined && engine.first(graph, child, marker) !== undefined) continue;
      const title = engine.first(graph, child, 'title');
      if (typeof title !== 'string') continue; // no title, no path
      const slug = slugify(title);
      const list = bySlug.get(slug);
      if (list) list.push(child); else bySlug.set(slug, [child]);
    }
  }
  cache.set(parentId, bySlug);
  return bySlug;
}

/** The live blocks whose path is `name`, found from the path down: a path is its container's path and one slug for each block above it, so each split of `name` that names a live artifact or folder is followed, one slug at a time,
 *  through the children of the blocks that match. The cost is the depth of the name, and no block outside the path is read. */
function liveBlocksAtPath(store: Db, graph: string, name: string, cache: Map<string, Map<string, string[]>>): string[] {
  const segments = name.split('/');
  const found: string[] = [];
  for (let split = 1; split < segments.length; split++) {
    const container = store.maps.liveAtPath(segments.slice(0, split).join('/'), { graph });
    if (container === undefined) continue;
    let level = [container];
    for (let at = split; at < segments.length && level.length > 0; at++) {
      const next: string[] = [];
      for (const parent of level) next.push(...(slugsUnder(store, graph, parent, cache).get(segments[at]!) ?? []));
      level = next;
    }
    found.push(...level);
  }
  return found;
}

/**
 * Full-slug-path collision rejection (design/linking.md's Full-Path Collisions; planning/
 * linking.md's Slice 2 Task 2) — a writer-facing authoring constraint, not a system-managed
 * lifecycle concept: this only ever detects a violation and refuses the whole write before
 * anything is committed, never fixes or tracks anything on the writer's behalf. `children` are the
 * new (or renamed, or moved) top-level `ParsedBlockNode`(s) being introduced, and `ancestorPath` is whatever
 * sits directly above them today — an artifact's own path (`ingestFromDisk`, a whole fresh parse),
 * an arbitrary live parent's `toPath()`/`path` (`kg:insert`'s create mode, a new subtree, and its move mode), or a
 * renamed heading's own *parent's* path (`kg:update`'s heading-replace path, a single node whose
 * title is what's actually changing — passed as its own one-element `children` array, with the live blocks below it).
 * Throws if any name a block would answer to — its own computed path, or an embedded anchor name — is already
 * claimed by a *different* block: either a sibling within this same call's own `children`, or any
 * other still-live `BlockNode` already in the store. Must run before the caller's own
 * `hydrateFromParsed`/write — after it, these blocks would already be indistinguishable from
 * "other live blocks," including (for a rename) from their own prior self, which is exactly why
 * comparisons below match by id, not by name.
 *
 * The live blocks that hold a name are looked up, and never listed (planning/core.md, Batch 21): the holders of an anchor
 * name come from the store's index of anchor names (`anchorIndex.ts`), and the holders of a path are found from the path down
 * (`liveBlocksAtPath`), so a write pays for the names of the blocks it changes and not for every block of the graph. The
 * owner named by a refusal is the first holder in `compareIds` order, as the scan that this replaced named it.
 */
export function rejectSlugPathCollisions(store: Db, ancestorPath: string, children: ParsedBlockNode[], graph?: string): void {
  const inGraph = graph ?? store.defaultGraph; // the slug paths of a graph are a namespace of their own
  const seenThisCall = new Map<string, string>(); // name -> blockId, within this one call only
  const slugCache = new Map<string, Map<string, string[]>>();

  /** The first live holder of the name, in `compareIds` order, or `undefined`. */
  const liveOwnerOf = (name: string): string | undefined => {
    let owner: string | undefined;
    for (const id of [...store.anchors.holders(inGraph, name), ...liveBlocksAtPath(store, inGraph, name, slugCache)]) {
      if (owner === undefined || compareIds(id, owner) < 0) owner = id;
    }
    return owner;
  };

  const walk = (node: ParsedBlockNode, parentPath: string): void => {
    const path = `${parentPath}/${slugify(node.title)}`;
    // `node.blockId` is a bare snowflake (`generateNodeId()`'s own return, or `TreeNode.key` for a
    // renamed live node) — every id the store and `seenThisCall` give is the full `BlockNode:<snowflake>`
    // form, so comparisons need the same prefix or a reconciled/renamed node would spuriously
    // "collide" with its own prior self.
    const fullId = `BlockNode:${node.blockId}`;
    for (const name of parsedBlockNames(node, path)) {
      const liveOwner = liveOwnerOf(name);
      if (liveOwner && liveOwner !== fullId) {
        throw new Error(`Full-slug-path collision: '${name}' is already used by another live block (${liveOwner}) — rejected before writing anything. Rename one of the colliding blocks and try again.`);
      }
      const docOwner = seenThisCall.get(name);
      if (docOwner && docOwner !== fullId) {
        throw new Error(`Full-slug-path collision: '${name}' is used by two different blocks in the same write (${docOwner} and ${fullId}) — rejected before writing anything. Rename one of them and try again.`);
      }
      seenThisCall.set(name, fullId);
    }
    for (const child of node.children ?? []) walk(child, path);
  };

  for (const child of children) walk(child, ancestorPath);
}

/** `node` and the blocks below it as shapes of their paths alone: type, title and id, with no text and no props, so that a check of them asks about paths and no anchor. */
export function pathShapeOf(node: ParsedBlockNode): ParsedBlockNode {
  return { '@type': 'BlockNode', blockId: node.blockId, type: node.type, title: node.title, children: (node.children ?? []).map(pathShapeOf) };
}

/** The shape of a live block and the live blocks below it, for `rejectSlugPathCollisions`: each block carries its type and title and no text and no props, so that the check is of its path alone. `own` gives the block itself
 *  more, the text and the props it is about to have (a retype): that is the one place a block's anchors are asked about, since a write that moves or renames a block leaves them as they are. `below` (default true) takes the live blocks
 *  below it too, whose paths change with its own. */
export function liveShapeOf(store: Db, id: string, own: { type?: string; title?: string; text?: string; props?: PropEntry[] } = {}, below = true): ParsedBlockNode {
  const block = wrap(store, id) as unknown as BlockNode;
  const shape: ParsedBlockNode = {
    '@type': 'BlockNode',
    blockId: block.key,
    type: own.type ?? (block.type as string),
    title: own.title ?? (block.title as string),
    children: [],
    ...(own.text !== undefined ? { text: own.text } : {}),
    ...(own.props !== undefined ? { props: own.props } : {}),
  };
  if (!below) return shape;
  for (const child of block.treeChildren) {
    if (nodeKindFromId(child.id) === 'BlockNode' && !(child as unknown as BlockNode).tombstonedAt) shape.children.push(liveShapeOf(store, child.id));
  }
  return shape;
}

/** Walks a real (already-persisted) `BlockNode` tree collecting each block's resolved link target
 *  ids, keyed by `key` (the bare snowflake `resolveBlockLinks`'s own `pending`/`PendingLinkCodes`
 *  already key by) — `ingestFromDisk`'s own doc comment has the full reasoning for why this has to
 *  be captured *before* this ingestion runs, from the real tree rather than `toReconcileShape()`'s
 *  plain-object copy (whose own `links` is just an array of `Link` subdocument ids, not target
 *  ids — real `TreeNode.links` accessors resolve `target` for free instead).
 *
 *  Exported (not just `ingestFromDisk`-private) because `kgUpdate.ts`/`kgInsert.ts` need the same
 *  pre-mutation snapshot for whatever subtree they're about to reconcile/hydrate — see their own
 *  doc comments for why `kg:update`/`kg:insert` skipping link resolution entirely was a real,
 *  previously-hidden gap (only `ingestArtifact` ever called `resolveBlockLinks`). */
export function collectLinkTargetsByBlock(node: TreeNode, out: Map<string, Set<string>>): void {
  const links = (node.links as unknown as Link[] | undefined) ?? [];
  if (links.length > 0) {
    const targets = new Set<string>();
    for (const link of links) {
      if (link.target) targets.add(link.target.id);
    }
    if (targets.size > 0) out.set(node.key, targets);
  }
  for (const child of node.treeChildren) {
    if (nodeKindFromId(child.id) === 'BlockNode') collectLinkTargetsByBlock(child, out);
  }
}

/** `collectLinkTargetsByBlock`'s sibling, capturing each existing wikilink `Link`'s own id and
 *  `position` list (not just its target) — what `resolveBlockLinks` needs to decide whether a
 *  freshly-resolved target/position grouping can reuse an existing `Link`'s identity instead of
 *  minting a new one (Aperas-apeironngn-design.md §5's "tractable half": wikilink `Link`s used to
 *  churn identity on every re-ingestion even when nothing changed, since `hydrateFromParsed` used
 *  to drop them all unconditionally before this could ever be checked). Must run at the same point
 *  `collectLinkTargetsByBlock` does — before `hydrateFromParsed` touches anything — since this is
 *  the only moment a matched block's *old* wikilink `Link`s are both still live and known to be
 *  old. Exported for the same reason as `collectLinkTargetsByBlock` above.
 *
 * `recursive` (default `true`) must stay `true` for every caller whose own `pendingLinks` is
 * *also* built by walking `node`'s whole subtree (`ingestArtifact`'s `extractLinkCodes(finalRoot)`,
 * `kg:update`'s reconcile branch on `finalTree`) — `resolveBlockLinks`'s block loop unions this
 * map's keys with `pendingLinks`' own, so the two must cover the same population or a block present
 * in one but not the other gets reprocessed with zero codes and its real `.links` wiped to empty.
 * Pass `false` for a caller whose `pendingLinks` covers only `node` itself, never its children —
 * `kg:update --text-only` (whose `overflow` prepends new content but leaves existing children
 * completely untouched) and `repairLinkIntegrity` (whose `pendingLinks` covers only the blocks a
 * discrepancy report actually names, not their descendants) both need this: recursing into
 * `node`'s real children in either case populated old-wikilink entries for blocks `pendingLinks`
 * never touches, and the exact same union-driven wipe followed (`issues/linking.md`'s Open Issues
 * (3), and `check-links --repair` turning 2 discrepancies into 16 by the same mechanism). */
export function collectOldWikilinksByBlock(
  node: TreeNode,
  out: Map<string, Array<{ id: string; target: string; positions: number[] }>>,
  recursive = true
): void {
  const links = (node.links as unknown as Link[] | undefined) ?? [];
  const wikilinks = links.filter((l) => l.target);
  if (wikilinks.length > 0) {
    out.set(
      node.key,
      wikilinks.map((l) => ({
        id: l.id,
        target: l.target!.id,
        positions: getProps(l as unknown as HasProps, 'position').map(Number),
      }))
    );
  }
  if (!recursive) return;
  for (const child of node.treeChildren) {
    if (nodeKindFromId(child.id) === 'BlockNode') collectOldWikilinksByBlock(child, out);
  }
}

/** Walks `.parent` up from `node` (inclusive — `node` itself counts if it's already the
 *  `ArtifactNode`) to find the enclosing artifact's id, for `resolveBlockLinks`'s `artifactId`
 *  parameter (the `danglingRef`-prop bookkeeping it does on that node). `artifacts.ts`'s own
 *  `artifactPathOfBlock` does the identical walk but returns the artifact's `path` — this returns
 *  the id instead, since `kgUpdate.ts`/`kgInsert.ts` (unlike `ingestArtifact`, which already has
 *  its artifact's id in hand from the path map's `liveAtPath`) only start with an arbitrary
 *  Block/ArtifactNode target and need to find their way up to it. */
export function findEnclosingArtifactId(node: TreeNode): string | null {
  let current: TreeNode | undefined = node;
  while (current) {
    if (nodeKindFromId(current.id) === 'ArtifactNode') return current.id;
    if (nodeKindFromId(current.id) !== 'BlockNode') return null;
    current = current.parent;
  }
  return null;
}

/** Deliberately `extends TreeNode` directly, not `BlockNode` — unlike `ArtifactNode`, a folder was
 *  never merged with anything (a README's content already lived straight in `FolderNode.children`,
 *  no synthetic wrapper to begin with), and everything `BlockNode` would hand it — `type`/`parent`,
 *  a `serializeBlock`-based `toMarkdown`, `hydrateFromParsed`'s `ParsedBlockNode` parameter shape —
 *  is either unused or actively wrong (`hydrateFromParsed` below takes a `ParsedFolderNode`, a
 *  genuinely different shape — sharing `BlockNode`'s name would be a real override violation, not
 *  just close-enough polymorphism). `children` is declared independently here, the same
 *  `orderedContainment` shape `BlockNode` happens to also have, for its own reason: a folder's
 *  children are a genuine 3-way `BlockNode`/`FolderNode`/`ArtifactNode` mix, so `treeChildren`/
 *  `appendChild` are this class's own, never `BlockNode`'s homogeneous default. */
export class FolderNode extends TreeNode {
  /** The marker of the root folder of a graph: `true` on that folder alone (`shell/derivedPath.ts`). */
  declare root?: boolean;
  declare children?: TreeNode[];
  /** Same role as `ArtifactNode.projectedHash` (Aperas-crud-design.md §15) — hash of the README
   *  markdown `kg:project` last actually wrote for this folder. */
  declare projectedHash?: string;

  get treeChildren(): TreeNode[] {
    return this.children ?? [];
  }
  appendChild(childId: string): void {
    appendOrderedChild(this.store, this.id, childId);
  }

  /** Same as `BlockNode.insertChild` — a Folder's README content is ordered content too. */
  insertChild(childId: string, anchorId: string, side: 'before' | 'after'): void {
    insertOrderedChild(this.store, this.id, childId, anchorId, side);
    (wrap(this.store, childId) as unknown as BaseNode).holder = undefined;
  }

  /** `project.ts`'s old `projectFolderToReadme`'s render half, folded. Nested `FolderNode`/
   *  `ArtifactNode` children are structural, not textual content — filtered out here, keyed off
   *  `nodeKindFromId` rather than GraphQL's old `_type` tag. `text` (a derived abstract, copied
   *  from — not consumed out of — the README's own content, `folders.ts`'s `buildFolderTree`) is
   *  never re-emitted here: it already duplicates something present among `children`, so pushing
   *  it into the body too would print it twice. */
  toReadme(): string {
    const blockChildren = this.treeChildren.filter((c) => nodeKindFromId(c.id) === 'BlockNode');
    const lang = extractLangFromFrontmatter(getProp(this as unknown as HasProps, 'frontmatter'));
    const body = renderChildren({ children: blockChildren }, lang, linkDestinationsFrom(this.store, this.id));
    return withFrontmatter(body, this);
  }

  /** `folders.ts`'s old `writeFolderTree`, folded — kept as its own method (not an override of
   *  `BlockNode.hydrateFromParsed`; `FolderNode` doesn't extend `BlockNode`) since a folder's
   *  children mix `BlockNode`/`FolderNode`/`ArtifactNode` 3-ways where a block's are homogeneous,
   *  and its own parameter shape (`ParsedFolderNode`) is genuinely different from a block's
   *  (`ParsedBlockNode`) regardless. `ArtifactNode` entries are bare reference ids already
   *  (`folders.ts`'s own `buildFolderTree` never inlines them), nothing to write for those here.
   *
   *  Always clears `this.holder` (Aperas-crud-design.md §6) — reaching this method at all means a
   *  real directory was found on disk at `this`'s own path (`ingestFolderTree`/`buildFolderTree`
   *  only ever call it for a folder the disk walk actually produced), so whatever `holder:true`
   *  this `FolderNode` carried from being an imagined intermediate segment
   *  (`resolveCreate.ts`'s scaffolding) is now stale — same reasoning and same fix as
   *  `BlockNode.hydrateFromParsed`'s own clear. Unrelated to the *children*-preservation loop
   *  below, which is about a still-unmatched holder *child* surviving this call, not about `this`
   *  node's own flag. */
  hydrateFromParsed(parsed: ParsedFolderNode): void {
    this.title = parsed.title;
    if (parsed.path === '.') this.root = true;
    this.text = parsed.text ?? undefined;
    this.props = parsed.props?.length ? (parsed.props as unknown as ApeironNode[]) : undefined;
    this.holder = undefined;

    const ids: string[] = [];
    for (const child of parsed.children) {
      if (typeof child === 'string') {
        ids.push(child); // ArtifactNode reference
      } else if ((child as any)['@type'] === 'FolderNode') {
        const c = child as ParsedFolderNode;
        (wrapOrCreate(this.store, `FolderNode:${c.folderId}`, { graph: graphOfId(this.store, this.id) }) as unknown as FolderNode).hydrateFromParsed(c);
        ids.push(`FolderNode:${c.folderId}`);
      } else {
        const c = child as ParsedBlockNode;
        (wrapOrCreate(this.store, `BlockNode:${c.blockId}`, { under: this.id }) as unknown as BlockNode).hydrateFromParsed(c);
        ids.push(`BlockNode:${c.blockId}`);
      }
    }

    // Preserve any currently-attached holder before overwriting — a forward-reference placeholder
    // minted by `resolveDeepPathDetail`'s `createHolder` path (`resolveCreate.ts`), a pure graph
    // construct with no file on disk to correspond to. `buildFolderTree` only ever walks the real
    // filesystem, so `parsed.children` above structurally can never include one — without this,
    // every full-tree ingest (which runs this unconditionally, on every `kg:ingest`, even a
    // single unrelated file) would silently drop every holder's containment here on the very next
    // call after it's created, even though nothing about the holder itself changed. Kind-agnostic:
    // `createImaginedPrefix`'s own holder chain (an imagined ArtifactNode + wrapping FolderNodes,
    // for a reference that resolved nothing at all) is exactly as invisible to a disk walk as a
    // single holder BlockNode is.
    const newIds = new Set(ids);
    for (const existing of this.treeChildren) {
      if (newIds.has(existing.id)) continue;
      if ((existing as unknown as { holder?: boolean }).holder) ids.push(existing.id);
    }

    this.children = ids as unknown as TreeNode[];
  }
}

/** Leaf subdoc — data only (`target`/`props`), never a `this` for any migrated
 *  function. `props` (Aperas-apeironngn-design.md §4 Step 8) is a field of the `Link` kind, not
 *  inherited — `Link` deliberately doesn't extend `BaseNode`. */
export class Link extends ApeironInstance {
  declare target?: TreeNode;
  declare props?: ApeironNode[];
}

/** The links of a block in the order a reader shows them (design/core.md, "Where an order shows" and "The order of links without a position"): by `position`,
 *  then by id, a link with no `position` after those with one, several without one by id. A link made of several occurrences of its target carries several
 *  `position` props, and its place is the first of them, taken as a number (`'9'` before `'10'`); a `position` that is not a number counts as none. The
 *  engine lists the links of a block in no promised order, so every reader that shows them goes through here. */
export function linksInOrder(node: { links?: ApeironNode[] }): Link[] {
  const links = (node.links as unknown as Link[] | undefined) ?? [];
  if (links.length < 2) return links;
  const first = new Map<string, number | undefined>();
  for (const link of links) {
    const positions = getProps(link as unknown as HasProps, 'position').map(Number).filter((n) => Number.isFinite(n));
    first.set(link.id, positions.length > 0 ? Math.min(...positions) : undefined);
  }
  const compare = compareByKey((id) => first.get(id));
  return [...links].sort((a, b) => compare(a.id, b.id));
}

/** Leaf subdoc — data only (`key`/`value`), never a `this` for any migrated function. */
export class StringProp extends ApeironInstance {
  declare key?: string;
  declare value?: string;
}

/** Aperas-treeview-design.md §3/§6/§7/§11 — lightweight identity, still no auth: `handle` is the
 *  stable, human-chosen addressable slug (`kg:profile`'s own addressing, distinct from this
 *  instance's own opaque `ApeironInstance.id`), `name` a display label, `kind` an open/unenforced
 *  category ("human"/"agent" suggested, not enforced — `Optional`, so "not yet known" is just
 *  left unset rather than needing its own sentinel value), `preferences` an arbitrary
 *  key/value bag (same `Set<StringProp>` shape as `BlockNode.props`, not the same field). No
 *  `views` field — a `Profile`'s owned `TreeView`s are `backlinks(store, id, 'profile')`. */
export class Profile extends ApeironInstance {
  declare handle?: string;
  declare name?: string;
  declare kind?: string;
  declare preferences?: ApeironNode[]; // StringProp
}

/** Aperas-treeview-design.md §3-§6 — an i-view: a lens over the one real `TreeNode`/`Link` graph.
 *  `unfolds` replaces the old per-node `BaseNode.unfolded` flag — fold state lives here, per view,
 *  not as a single flag every viewer shares. */
export class TreeView extends ApeironInstance {
  declare profile?: Profile;
  declare name?: string;
  declare unfolds?: ApeironNode[]; // mixed TreeNode | Link
  declare root?: ApeironNode; // TreeNode apex; only the current zoom is recorded, never a history

  /** Adds exactly `ref` (a `TreeNode` or `Link` id) to this view's `unfolds` set — idempotent, and
   *  *only* `ref` (Aperas-treeview-design.md §5 — an earlier draft of that design wrongly proposed
   *  also adding every child/link; the real behavior matches the old single-flag `setUnfolded`).
   *
   *  Write-time existence check (issues/treeview.md's "stale `TreeView.unfolds` references have no
   *  general cleanup") — a no-op, not a throw, matching `unfold`'s own idempotent-no-op-on-repeat
   *  posture: a ref already dead *at unfold time* is refused up front, the cheap complementary half
   *  of the fix. A ref that goes stale *afterward* is dropped by the engine with its target (the role
   *  `dropWithTarget`), whichever graph the node is removed from. */
  unfold(ref: string): void {
    if (!nodeExists(this.store, ref)) return;
    const current = (this.unfolds as unknown as ApeironNode[] | undefined) ?? [];
    if (current.some((n) => n.id === ref)) return;
    this.unfolds = [...current, ref as unknown as ApeironNode];
  }

  /** Removes `ref`'s own `unfolds` entry, cascading to remove anything reached *from* `ref`
   *  (structural children, then `ref`'s own links) that also has its own explicit entry — folding
   *  one path to a node doesn't fold every path to it: a `Link` elsewhere, unrelated to `ref`'s own
   *  subtree, that happens to also reach into it is left untouched (Aperas-treeview-design.md §5).
   *  Walks the full structural+link subtree under `ref` regardless of whether each node along the
   *  way is itself unfolded (an intermediate breadcrumb-only node still needs walking through to
   *  reach a deeper unfolded descendant) — a `visited` guard keeps this safe against a link cycle. */
  fold(ref: string): void {
    const current = ((this.unfolds as unknown as ApeironNode[] | undefined) ?? []).map((n) => n.id);
    const currentSet = new Set(current);
    const toRemove = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visited.has(id)) return;
      visited.add(id);
      if (currentSet.has(id)) toRemove.add(id);
      if (nodeKindFromId(id) === 'Link') return; // no further structure of its own to cascade into
      const node = wrap(this.store, id) as unknown as TreeNode;
      for (const child of node.treeChildren) visit(child.id);
      for (const link of (node.links as ApeironNode[] | undefined) ?? []) visit(link.id);
    };
    visit(ref);
    this.unfolds = current.filter((id) => !toRemove.has(id)).map((id) => id as unknown as ApeironNode);
  }
}

export const CLASS_BY_KIND: Record<string, typeof ApeironInstance> = {
  BlockNode,
  ArtifactNode,
  FolderNode,
  Link,
  StringProp,
  Profile,
  TreeView,
};

export function classForId(id: string): typeof ApeironInstance {
  const kind = nodeKindFromId(id);
  const Cls = CLASS_BY_KIND[kind];
  if (!Cls) throw new Error(`ApeironNgn: no class registered for node kind '${kind}' (id '${id}').`);
  return Cls;
}

// ---------------------------------------------------------------------------------------------
// Accessor generation — one real get/set property per field of the kind in the Aperas schema, per leaf class.
// ---------------------------------------------------------------------------------------------

function defineAccessors(Cls: { prototype: object }, kind: string): void {
  for (const field of FIELDS_OF_KIND.get(kind)!) {
    Object.defineProperty(Cls.prototype, field.name, {
      configurable: true,
      enumerable: true,
      get(this: ApeironInstance) {
        return readField(this.store, this.id, field);
      },
      set(this: ApeironInstance, value: unknown) {
        writeField(this.store, this.id, field, value);
      },
    });
  }
}

defineAccessors(BlockNode, 'BlockNode');
defineAccessors(ArtifactNode, 'ArtifactNode');
defineAccessors(FolderNode, 'FolderNode');
defineAccessors(Link, 'Link');
defineAccessors(StringProp, 'StringProp');
defineAccessors(Profile, 'Profile');
defineAccessors(TreeView, 'TreeView');
// An artifact has no `type` (it is the document's root; the schema gives it none): it reads `undefined` and a write of it is ignored, as the block writer
// (`hydrateFromParsed`) writes one for every node it is called on.
Object.defineProperty(ArtifactNode.prototype, 'type', { configurable: true, enumerable: true, get: () => undefined, set: () => {} });

/** `(tombstoned)` marker for a node's rendered title line — every render site below shares it.
 *  A tombstone leaves the list of its container and releases its own `children`, `links` and `props` (the engine's tombstone, design/core.md, "Tombstones"),
 *  but the references that name it stay: a `Link.target` elsewhere still reaches it, and it keeps its last-known `title`, so a tombstoned node reached through
 *  such a link would render identically to a live one without this tag. */
function tombstoneTag(node: { tombstonedAt?: string }): string {
  return node.tombstonedAt ? '  (tombstoned)' : '';
}

/** Whether `node` should print at all, in either renderer below — default is to hide a tombstoned
 *  node (and, since callers skip recursing into a hidden node, its whole subtree) from `kg:tree`/
 *  `kg:unfold` output entirely, revealed only via `--tombstoned` (issues/treeview.md: an unmarked
 *  tombstoned node used to render identically to a live sibling, and even once tagged, showing dead
 *  retained-for-id-stability data unmarked-by-default in an exploratory listing invites exactly
 *  that misreading). `showTombstoned` reverts to the old always-shown-and-tagged behavior. */
function shouldHideTombstoned(node: { tombstonedAt?: string }, opts: TreeOptions): boolean {
  return node.tombstonedAt !== undefined && opts.showTombstoned !== true;
}

/** Renders one line per node plus its subtree, title-only, always recursing (`maxDepth`/
 *  `noHolders` aside) — `TreeNode.renderTree`'s plain default when no `TreeOptions.view` is
 *  supplied. Kept as a module-scope function rather than a method so the recursion doesn't need to
 *  thread `lines`/`depth` through the public single-argument method signature. */
function renderTreeLines(node: TreeNode, depth: number, opts: TreeOptions, lines: string[]): void {
  const id = node.id;
  if (node.title === undefined) {
    lines.push(`${'│ '.repeat(depth)}${id}  [?]  <not found>`);
    return;
  }
  if (shouldHideTombstoned(node as unknown as { tombstonedAt?: string }, opts)) return;
  const isLiteralHolder = node.holder === true;
  const hidden = opts.noHolders === true && isLiteralHolder;
  if (!hidden) {
    const indent = '│ '.repeat(depth);
    const holderTag = isLiteralHolder ? '  (holder)' : '';
    lines.push(`${indent}${id}  [${displayLabel(id, node)}]  ${node.title}${holderTag}${tombstoneTag(node)}`);
  }

  const refs = node.treeChildren;
  const childDepth = hidden ? depth : depth + 1;
  if (!hidden && opts.maxDepth !== undefined && depth >= opts.maxDepth) {
    if (refs.length > 0) lines.push(`${'│ '.repeat(depth + 1)}…`);
    return;
  }
  for (const child of refs) {
    renderTreeLines(child, childDepth, opts, lines);
  }
}

// ---------------------------------------------------------------------------------------------
// View-based rendering (Aperas-treeview-design.md §4-§6) — walks the real TreeNode/Link graph,
// consulting a TreeView's `unfolds` membership at each hop. No separate view-time node type: a
// TreeView is a lens, not a parallel structure.
// ---------------------------------------------------------------------------------------------

/** Generic structural up-pointer, one hop — now a uniform `.parent` read for any kind
 *  (every `TreeNode` gets it, read from
 *  whichever container's `children` list holds this id). `null`
 *  means top-level (whatever `kg:tree` was pointed at — this doc's "Root"). */
function structuralParentOf(store: Db, id: string): string | null {
  const p = (wrap(store, id) as unknown as TreeNode).parent;
  return p ? p.id : null;
}

/** The one `TreeNode` a `Link` belongs to — reverse-queries the `links` predicate pointing at the
 *  link's own id, rather than parsing it out of the id string (`${ownerId}/links/Link/<snowflake>`)
 *  directly, matching how every other relational lookup in this file works. Exported for
 *  `kgBacklinks.ts`'s own reverse-lookup use (Aperas-apeironngn-design.md §4 Step 13), alongside
 *  this file's own view-rendering use above. */
export function ownerOfLink(store: Db, linkId: string): string | null {
  return backlinksOf(store, linkId, 'links')[0] ?? null;
}

/** `'upward'` (§13.3): the target is an ancestor of some cone already active in the current
 *  discovery chain — escaping to it would re-subsume territory that cone already covers, rather
 *  than reach genuinely new territory, so it's never given a nested cone at all; rendered as a
 *  flat, non-recursing reference instead of either a `home` or a normal `link` full expansion. */
type CanonicalPosition = { kind: 'home' } | { kind: 'link'; linkId: string } | { kind: 'upward' };

/** Whether `id` sits inside apex `apexId`'s viewcone — its entire structural subtree, `apexId`
 *  itself included (Aperas-treeview-design.md §13). Walks `.parent` up from `id`; `apexId` is
 *  reached (true) or the real top is reached without ever finding it (false). */
function isInCone(store: Db, id: string, apexId: string): boolean {
  let current: string | null = id;
  while (current !== null) {
    if (current === apexId) return true;
    current = structuralParentOf(store, current);
  }
  return false;
}

/** One node/`Link` from a `TreeView.unfolds`, resolved once up front and reused across every cone a
 *  render visits (§13 recurses into as many nested cones as there are escaping unfolded links —
 *  cheaper to resolve `Link.target`/`ownerOfLink` a single time than per cone). */
interface UnfoldedLinkEntry { linkId: string; ownerId: string; targetId: string }

/** One viewcone's own local render plan (§13): which of the view's `unfolds` entries actually sit
 *  inside this cone, and — for each such `Link` whose target escapes the cone — the nested cone it
 *  spawned, if this is the link that won the target (§13.2); an escaping link with no entry here
 *  lost that target to an earlier-discovered cone and renders as a plain pointer instead. */
interface ConeInfo {
  apexId: string;
  /** Ids inside this cone with their own `unfolds` entry, plus `apexId` itself, always — "the
   *  apex is always unfolded in its own cone" generalizes §4's "Root is always unfolded." */
  unfoldedTreeIds: Set<string>;
  /** Every `Link` in `unfolds` whose *owner* sits inside this cone — target may be inside (resolved
   *  right here) or outside (escapes; see `nestedCones`) this same cone. */
  linkEntries: Map<string, UnfoldedLinkEntry>;
  /** ancestorId -> immediate child ids that must render as breadcrumb passthrough — scoped to this
   *  cone alone; the walk stops at `apexId`, never crossing into whatever (if anything) sits above
   *  it, which is a different cone's concern, if it's part of this render at all (§4/§5/§13). */
  neededChildren: Map<string, Set<string>>;
  /** escaping linkId -> the nested `ConeInfo` zoomed to its target, present only when this link is
   *  the one that claimed that target (§13.2); absent means a container (or an equally unrelated,
   *  earlier-discovered cone) already claimed it first — rendered as a pointer, no recursion. */
  nestedCones: Map<string, ConeInfo>;
}

/** Shared across every cone a single render visits — this is what makes canonical-home resolution
 *  span cones at all (§13.2): "home always wins within its own cone" falls out of `discoverCone`
 *  registering every one of *its* structural homes before considering any of *its* links; "a
 *  container's claim beats its own nested cone's" falls out of a container's `discoverCone` call
 *  always completing (and thus registering its claims) before it ever recurses into a cone nested
 *  inside it; and "otherwise, whichever's discovered first" (§10) falls out of there being exactly
 *  one shared map for the whole recursive discovery, not one map per cone — and, the unfolded ids
 *  being visited in code-point order of their ids (`buildRenderTree`), no longer by luck: the first
 *  in that order claims the target, whatever order the store lists them in. */
interface ZoomState {
  canonical: Map<string, CanonicalPosition>;
  attemptCount: Map<string, number>;
}

/** Pass 1 of the (now recursive) 2-pass algorithm (§6/§13): discovers one cone's own render plan
 *  and, for each of its escaping links that wins its target, recurses to discover the nested cone
 *  zoomed to it — before any line is emitted anywhere. Kept fully separate from emission (pass 2,
 *  `emitNode`/`emitLinkLine` below) specifically so a target's `[*]` "reachable more than once" tag
 *  is never decided before every cone that might reach it — including one nested many levels deeper
 *  — has actually been discovered; deciding it eagerly, cone by cone, would risk a line already
 *  emitted turning out to deserve a tag it didn't get. */
function discoverCone(
  store: Db, allUnfoldedIds: string[], allLinkEntries: UnfoldedLinkEntry[], apexId: string, zs: ZoomState,
  isTopLevelApex = false, activeChain: readonly string[] = [],
): ConeInfo {
  // Every apex from the render's own initial cone down to this one, inclusive — the chain of
  // territory already being (or about to be) discovered. An escaping link whose target is an
  // ancestor of *any* of these (§13.3) points backward into that territory, not outward into
  // something new.
  const chainWithSelf = [...activeChain, apexId];

  const unfoldedTreeIds = new Set<string>();
  for (const id of allUnfoldedIds) if (isInCone(store, id, apexId)) unfoldedTreeIds.add(id);

  const linkEntries = new Map<string, UnfoldedLinkEntry>();
  for (const entry of allLinkEntries) if (isInCone(store, entry.ownerId, apexId)) linkEntries.set(entry.linkId, entry);

  // Computed before the link-resolution loop below (moved up from its old position after it) so
  // that loop can already ask "does this target get printed at its own structural position at all,
  // genuinely unfolded or not" — `hasStructuralPresence` just below.
  const neededChildren = new Map<string, Set<string>>();
  const markPath = (leafId: string): void => {
    let child = leafId;
    let parent = structuralParentOf(store, child);
    while (child !== apexId && parent !== null) {
      let set = neededChildren.get(parent);
      if (!set) { set = new Set(); neededChildren.set(parent, set); }
      if (set.has(child)) break; // already marked from here up — rest of the chain is too
      set.add(child);
      child = parent;
      parent = structuralParentOf(store, child);
    }
  };
  for (const id of unfoldedTreeIds) markPath(id);
  for (const { ownerId } of linkEntries.values()) markPath(ownerId);

  // §6: a node's structural position is its one true home whenever it's actually going to be
  // printed there for *any* reason — genuinely unfolded, a preview child of a genuinely-unfolded
  // parent, or merely a breadcrumb passthrough carrying the path to something else genuinely
  // unfolded beneath it. `neededChildren` (just built) already answers "will this print here."
  function hasStructuralPresence(id: string): boolean {
    if (id === apexId) return true;
    const parent = structuralParentOf(store, id);
    return parent !== null && (neededChildren.get(parent)?.has(id) ?? false);
  }

  // Every structural home in this cone, registered unconditionally before any link is considered —
  // this is the whole mechanism behind "within one viewcone, canon is the structural [position]":
  // a link inside the same cone can never win a target whose home is also inside it, regardless of
  // which one this loop or the next happens to visit first. The top-level apex (kg:tree's own
  // `<path>` argument, or the global Root default) always has a real structural home of its own —
  // even when it isn't itself genuinely unfolded (§13's `1{title,abstract}` is shown regardless of
  // `unfolds` membership) — and nothing else ever registers it, so it's added here explicitly, kept
  // deliberately out of `unfoldedTreeIds` itself (that set drives `emitNode`'s display tiering, and
  // the apex being previewed on its own line must never cascade "genuinely unfolded" status down
  // onto its children — only the apex's own line gets the unconditional preview, per §13's worked
  // example). A *nested* cone's apex is different: it's always a rule-b link's target, and the
  // link-entries loop below that discovers the escape already registers its home/attempt *before*
  // recursing here (lines just below) — adding it again on this side would double-count that one
  // real path and could wrongly trigger the `[*]` tie-break star.
  const homes = isTopLevelApex ? new Set([...unfoldedTreeIds, apexId]) : unfoldedTreeIds;
  for (const id of homes) {
    zs.attemptCount.set(id, (zs.attemptCount.get(id) ?? 0) + 1);
    if (!zs.canonical.has(id)) zs.canonical.set(id, { kind: 'home' });
  }

  const nestedCones = new Map<string, ConeInfo>();
  for (const [linkId, { targetId }] of linkEntries) {
    zs.attemptCount.set(targetId, (zs.attemptCount.get(targetId) ?? 0) + 1);
    if (isInCone(store, targetId, apexId)) {
      // In-cone: §6's rule, scoped to this cone alone. If the target already gets printed at its
      // own structural position for any reason (`hasStructuralPresence`), that position is home and
      // always wins, even at bare title-only tier — a `Link` recursing on top of it would just
      // duplicate content the structural position's own passthrough chain already shows. Only when
      // the target has no reason to appear here at all does the `Link` win uncontested.
      if (!zs.canonical.has(targetId)) {
        if (hasStructuralPresence(targetId)) {
          zs.canonical.set(targetId, { kind: 'home' });
          // Credits the structural home itself as a distinct claimant, on top of the link's own
          // attempt already counted above — without this, attemptCount never crosses 1 and the
          // `[*]`/`[*see ...]` pair never fires for this newly-recognized (not genuinely-unfolded)
          // home case.
          zs.attemptCount.set(targetId, (zs.attemptCount.get(targetId) ?? 0) + 1);
        } else {
          zs.canonical.set(targetId, { kind: 'link', linkId });
        }
      }
      continue;
    }
    // Escapes this cone (§13). Already claimed — by a container cone (discovered and thus
    // resolved before this one ever started), or by an unrelated cone discovered earlier in this
    // same traversal (§10's "luck," now spanning cones) — means this link renders as a pointer in
    // pass 2; nothing further to do. Not yet claimed: before zooming to it, check whether it's an
    // upward jump (§13.3) rather than genuinely new territory — an escape *into* a cone already
    // active in this same chain (an ancestor of it, or the cone itself) would just re-derive
    // territory that cone already owns, and — if that target ever becomes canonical elsewhere —
    // recurse straight back down through it, duplicating content §6 already fixed once.
    if (!zs.canonical.has(targetId)) {
      const isUpwardJump = chainWithSelf.some((activeId) => isInCone(store, activeId, targetId));
      if (isUpwardJump) {
        zs.canonical.set(targetId, { kind: 'upward' });
      } else {
        zs.canonical.set(targetId, { kind: 'link', linkId });
        nestedCones.set(linkId, discoverCone(store, allUnfoldedIds, allLinkEntries, targetId, zs, false, chainWithSelf));
      }
    }
  }

  return { apexId, unfoldedTreeIds, linkEntries, neededChildren, nestedCones };
}

/** `buildRenderTree`'s own item shape (design/webapp.md's render contract) — a `TreeNode` or a
 *  `Link`, whichever `buildNodeItem`/`buildLinkItem` below turn structure into instead of a string.
 *  `toText` (the CLI's own consumer) is what still needs the string shape; the webapp's structured
 *  render reads a `RenderItem` tree directly instead. Each item carries its own `depth` so `toText`
 *  needs no depth bookkeeping of its own, and so a future non-text consumer never has to re-derive
 *  indentation from tree position. */
export type RenderItem = RenderNodeItem | RenderLinkItem;

/** One `TreeNode`'s line plus whatever it reveals beneath it (`emitNode`'s old shape, §13, kept
 *  here verbatim as documentation of the fields below). `found: false` is the "not found" case
 *  (`node.title === undefined`) — every other field would be meaningless then, so it's its own
 *  narrow variant rather than a sea of optionals on one type. */
export interface RenderNodeItemNotFound {
  kind: 'node';
  id: string;
  depth: number;
  found: false;
}
export interface RenderNodeItemFound {
  kind: 'node';
  id: string;
  depth: number;
  found: true;
  /** `opts.noHolders`'s own suppression — this node renders no line of its own, but still passes
   *  its own `depth` on to its children rather than indenting them a level deeper (`toText`'s own
   *  `childDepth` computation, mirrored from the old `emitNode`). Not to be confused with `found`. */
  hidden: boolean;
  displayLabel: string;
  title: string;
  /** Present only when this node's own tier shows one (`tier !== 'title-only'`) *and* one was
   *  actually computed — a genuinely-unfolded/listed node with no `text` of its own still omits it,
   *  exactly like the old inline `abstract !== undefined` check did. */
  abstract?: string;
  /** Complete stored text with original line breaks and indentation intact for structured consumers. */
  text?: string;
  isTextlessList: boolean;
  /** `unfolded` (tier 1, genuinely unfolded, regardless of parent), `listed` (tier 2, parent
   *  qualifies) both carry `abstract`; `title-only` (tier 3, bare breadcrumb) never does. */
  tier: 'unfolded' | 'listed' | 'title-only';
  holder: boolean;
  starred: boolean;
  tombstonedAt?: string;
  /** How much of this node's own real children/links isn't among `children` below — `0` when
   *  nothing is hidden (a leaf has nothing to fold; a genuinely-unfolded node with everything
   *  visible needs no count either). */
  hiddenCount: number;
  /** `opts.maxDepth` cut this node off before its own children/links — `toText` renders a single
   *  `…` marker beneath it instead of walking `children` (which stays empty in that case, exactly
   *  like the old early `return` before ever recursing). */
  truncated: boolean;
  /** How many live `Link`s target this node (`backlinks(store, id, 'target').length` — an indexed
   *  store match, not a corpus scan). `0` when `hidden`, matching every other found-node field that
   *  only means something once this node actually renders a line of its own. */
  backlinkCount: number;
  /** Structural children first, in tree order, then this node's own links — the same order
   *  `emitNode`'s two loops used to push lines in. */
  children: RenderItem[];
}
export type RenderNodeItem = RenderNodeItemNotFound | RenderNodeItemFound;

/** One `Link`'s line plus, in `expanded` mode only, whatever it reveals beneath it (`emitLinkLine`'s
 *  old shape). `mode` is exactly the branches that function used to pick a string shape from:
 *  `no-target` (a dangling `Link.target`), `preview` (rule a, no recursion), `expanded` (rule b,
 *  this link is the canonical position, recurses into `children`), `pointer` (canonical
 *  elsewhere — `[*see <path>]`), `outside-view` (an upward jump, §13.3). */
export interface RenderLinkItem {
  kind: 'link';
  id: string;
  depth: number;
  targetId?: string;
  targetTitle?: string;
  /** Every mode except `no-target` — there's no target to label there. Lets a UI show what *kind* of
   *  node a link resolves to (e.g. a small icon) without a second lookup, the same reasoning as
   *  `RenderNodeItemFound.displayLabel`. */
  targetDisplayLabel?: string;
  /** `preview`/`expanded` only — the pointer branch stays title-only by design (a cross-reference
   *  note, not a content preview). */
  abstract?: string;
  text?: string;
  mode: 'no-target' | 'preview' | 'expanded' | 'pointer' | 'outside-view';
  /** `preview`/`outside-view` only. */
  hiddenCount?: number;
  /** `expanded` only. */
  starred?: boolean;
  /** `expanded` only, and only when this link is a zoom root (`cone.nestedCones.has(linkId)`) with
   *  a walkable `toPath()` — absent otherwise, exactly like the old `zoomPath !== null` guard. */
  zoomPath?: string;
  /** `expanded` only, with `zoomPath`: its address, `aperas://<graph id>/<path>`. */
  zoomAddress?: string;
  /** `pointer` only — a path (canonical position is a structural home) or `"<linkId> (link)"`
   *  (canonical position is itself a `Link`, per §6/§13.2). */
  pointerTarget?: string;
  tombstonedAt?: string;
  /** `expanded` mode only; empty everywhere else. */
  children: RenderItem[];
}

/** The full stored text a node shows: an `ArtifactNode`/`FolderNode` reads its frontmatter `description` and falls back to `.text` while it has none (every already-tracked artifact/folder gets one on its next ingest — `ingestFromDisk`/`buildFolderTree`
 *  both seed it from the old `extractAbstract` value when no explicit `description:` exists — so this keeps a not-yet-reingested or migration-failed node showing something); any other node reads its `.text`. */
function fullTextOf(node: TreeNode, id: string): string | undefined {
  const kind = nodeKindFromId(id);
  return kind === 'ArtifactNode' || kind === 'FolderNode'
    ? (getProp(node as unknown as HasProps, 'description') ?? (node.text as unknown as string | undefined))
    : (node.text as unknown as string | undefined);
}

/** One `TreeNode`'s line plus whatever it reveals beneath it — the three own-line tiers plus
 *  breadcrumb-passthrough child pruning (§5). `parentQualifiesForPreview` is true for the starting
 *  node and for any node reached as the plain listed child of a genuinely-unfolded parent; false
 *  for a node reached only as a breadcrumb link in someone else's chain (§5's tier-3, bare title).
 *  Structural children always stay within `cone` (a cone's own subtree can't cross a cone
 *  boundary — that's exactly what makes it a cone, §13); only `buildLinkItem` ever switches to a
 *  different (nested) `ConeInfo`. Returns `null` only for the tombstone-hide case
 *  (`shouldHideTombstoned`) — the old `emitNode`'s bare `return;` with nothing pushed, so a caller
 *  building `children` filters `null` out same as it used to filter out "nothing pushed". */
function buildNodeItem(
  store: Db, id: string, cone: ConeInfo, depth: number, opts: TreeOptions,
  zs: ZoomState, starred: Set<string>, parentQualifiesForPreview: boolean,
): RenderNodeItem | null {
  const node = wrap(store, id) as unknown as TreeNode;
  if (node.title === undefined) {
    return { kind: 'node', id, depth, found: false };
  }
  if (shouldHideTombstoned(node as unknown as { tombstonedAt?: string }, opts)) return null;
  const isLiteralHolder = node.holder === true;
  const hidden = opts.noHolders === true && isLiteralHolder;
  const isGenuinelyUnfolded = cone.unfoldedTreeIds.has(id);
  // tier 1 (genuinely unfolded, regardless of parent) or tier 2 (parent qualifies) -> title+abstract;
  // tier 3 (bare breadcrumb) -> title alone. Previously just `parentQualifiesForPreview`, which
  // wrongly demoted a genuinely-unfolded node reached through a non-qualifying parent to tier 3.
  const showAbstract = parentQualifiesForPreview || isGenuinelyUnfolded || opts.detail === 'long';

  const childDepth = hidden ? depth : depth + 1;
  // Tombstoned entries aren't filtered out of these two arrays — each still routes through
  // `buildNodeItem`/`buildLinkItem`, whose own top-of-function `shouldHideTombstoned` check
  // (mirrored for a link's *target* in `buildLinkItem`) is what actually suppresses the item and
  // the recursion below it. Filtering here too would just make `hiddenCount` subtly wrong twice over.
  const childrenToShow = isGenuinelyUnfolded
    ? node.treeChildren
    : node.treeChildren.filter((c) => cone.neededChildren.get(id)?.has(c.id));
  const linksToShow = isGenuinelyUnfolded ? linksInOrder(node as unknown as { links?: ApeironNode[] }) : [];

  let displayLabelStr = '';
  let title = '';
  let isTextlessList = false;
  let abstract: string | undefined;
  let fullText: string | undefined;
  let holder = false;
  let star = false;
  let tombstonedAt: string | undefined;
  let hiddenCount = 0;
  let truncated = false;
  let backlinkCount = 0;

  if (!hidden) {
    holder = isLiteralHolder;
    star = starred.has(id);
    backlinkCount = backlinks(store, id, 'target').length;
    isTextlessList = nodeKindFromId(id) === 'BlockNode' && (node as unknown as BlockNode).type === 'list';
    displayLabelStr = displayLabel(id, node);
    title = node.title as string;
    // `text`/`abstract` on the same line -- not one or the other. `node.text` is truncated here
    // (not just at ingest time) as a safety net for an ordinary BlockNode's own long paragraph,
    // which `extractAbstract`'s ingest-time truncation never touches (that's real authored content
    // `kg:project` must reproduce exactly, not a derived preview). An `ArtifactNode`/`FolderNode`
    // instead reads its own frontmatter `description` (discussion/core.md's 2026-09-20 redesign) —
    // `.text` there is retired to a private rename-detection fingerprint, never shown to a reader.
    if (showAbstract) {
      // Falls back to `.text` when `description` isn't set yet — see `fullTextOf`.
      const abstractSource = fullTextOf(node, id);
      if (abstractSource !== undefined) {
        fullText = abstractSource;
      }
      abstract = isTextlessList
        ? `(no text of its own — see kg:unfold ${id})`
        : fullText !== undefined
          ? truncateForPreviewWithHint(fullText, id)
          : undefined;
    }
    tombstonedAt = (node as unknown as { tombstonedAt?: string }).tombstonedAt;
    hiddenCount = (node.treeChildren.length - childrenToShow.length)
      + (((node.links as ApeironNode[] | undefined)?.length ?? 0) - linksToShow.length);
  }

  const children: RenderItem[] = [];
  if (!hidden && opts.maxDepth !== undefined && depth >= opts.maxDepth) {
    truncated = childrenToShow.length > 0 || linksToShow.length > 0;
  } else {
    for (const child of childrenToShow) {
      const item = buildNodeItem(store, child.id, cone, childDepth, opts, zs, starred, isGenuinelyUnfolded);
      if (item) children.push(item);
    }
    for (const link of linksToShow) {
      const item = buildLinkItem(store, link.id, cone, childDepth, opts, zs, starred);
      if (item) children.push(item);
    }
  }

  return {
    kind: 'node', id, depth, found: true, hidden,
    displayLabel: displayLabelStr, title, abstract, text: fullText, isTextlessList,
    tier: isGenuinelyUnfolded ? 'unfolded' : showAbstract ? 'listed' : 'title-only',
    holder, starred: star, tombstonedAt, hiddenCount, truncated, backlinkCount, children,
  };
}

/** One `Link`'s item: a plain preview (target's title/abstract, no recursion) when the link itself
 *  isn't in `unfolds`; the target shown fully — like an unfolded `TreeNode`, §5 rule b — when it's
 *  in `unfolds` *and* it's the canonical position for that target, recursing in whichever `ConeInfo`
 *  actually owns the target (this same cone if the target's inside it, a nested one if it escaped
 *  and this link is what won it, §13); a short pointer back to wherever the canonical position
 *  actually is, otherwise (§6/§13.2). Returns `null` only for the tombstone-hide case, same
 *  contract as `buildNodeItem`. */
function buildLinkItem(
  store: Db, linkId: string, cone: ConeInfo, depth: number, opts: TreeOptions,
  zs: ZoomState, starred: Set<string>,
): RenderLinkItem | null {
  const link = wrap(store, linkId) as unknown as Link;
  const targetId = (link.target as unknown as TreeNode | undefined)?.id;
  if (!targetId) {
    return { kind: 'link', id: linkId, depth, mode: 'no-target', children: [] };
  }
  const targetNode = wrap(store, targetId) as unknown as TreeNode;
  if (shouldHideTombstoned(targetNode as unknown as { tombstonedAt?: string }, opts)) return null;
  const targetTitle = targetNode.title ?? '<not found>';
  const targetDisplayLabel = displayLabel(targetId, targetNode);
  // Same `description`-over-`.text` fallback as `buildNodeItem`'s own abstract, for the same
  // reason — see its doc comment.
  const targetKind = nodeKindFromId(targetId);
  const targetAbstractSource = targetKind === 'ArtifactNode' || targetKind === 'FolderNode'
    ? (getProp(targetNode as unknown as HasProps, 'description') ?? (targetNode.text as unknown as string | undefined))
    : (targetNode.text as unknown as string | undefined);
  const targetFullText = targetAbstractSource;
  const targetAbstract = targetFullText !== undefined
    ? truncateForPreviewWithHint(targetFullText, targetId)
    : undefined;
  const tombstonedAt = (targetNode as unknown as { tombstonedAt?: string }).tombstonedAt;

  if (!cone.linkEntries.has(linkId)) {
    // rule a only — a flat, one-hop preview, never subject to dedup (§4): none of the target's own
    // children/links are shown here, so (unlike the "canonical, full render" branch below, where
    // they're always all emitted) this position's `hiddenCount` is never omitted when the target
    // has any real content of its own.
    const hiddenCount = targetNode.treeChildren.length + ((targetNode.links as ApeironNode[] | undefined)?.length ?? 0);
    return { kind: 'link', id: linkId, depth, targetId, targetTitle, targetDisplayLabel, abstract: targetAbstract, text: targetFullText, mode: 'preview', hiddenCount, tombstonedAt, children: [] };
  }
  const canon = zs.canonical.get(targetId);
  const isCanonicalHere = canon?.kind === 'link' && canon.linkId === linkId;
  if (isCanonicalHere) {
    // In-cone win: `targetId` is inside `cone` itself, so its children/links render in `cone` too —
    // still relative to the same root the top-level breadcrumb already named, nothing new to say.
    // Escaping win: `targetId` got its own nested cone (§13), spawned exactly for this link — a
    // genuinely new relative root partway through the tree, everything under it addressed from
    // *here* on, not from the render's original apex. Gets its own breadcrumb (`zoomPath`) for the
    // same reason the apex gets one in `kgTree.ts`: without it, nothing below this point says where
    // "here" is.
    const isZoomRoot = cone.nestedCones.has(linkId);
    const targetCone = cone.nestedCones.get(linkId) ?? cone;
    const zoomPath = isZoomRoot ? (targetNode.toPath() ?? undefined) : undefined;
    const zoomAddress = zoomPath === undefined ? undefined : treeAddressOf(store, zoomPath, targetId);
    const children: RenderItem[] = [];
    for (const child of targetNode.treeChildren) {
      const item = buildNodeItem(store, child.id, targetCone, depth + 1, opts, zs, starred, true);
      if (item) children.push(item);
    }
    for (const l of linksInOrder(targetNode as unknown as { links?: ApeironNode[] })) {
      const item = buildLinkItem(store, l.id, targetCone, depth + 1, opts, zs, starred);
      if (item) children.push(item);
    }
    return {
      kind: 'link', id: linkId, depth, targetId, targetTitle, targetDisplayLabel, abstract: targetAbstract, text: targetFullText,
      mode: 'expanded', starred: starred.has(linkId), zoomPath, zoomAddress, tombstonedAt, children,
    };
  }
  if (canon?.kind === 'upward') {
    // §13.3: an upward jump into a cone already active in the current discovery chain — no
    // recursion (it would just re-derive/re-emit territory that cone already covers), and no
    // pointer either (there's nothing already rendered at *this* target's own position to point
    // at — unlike `home`/`link`, `upward` never claims a position anywhere). Flat, non-recursing
    // reference instead, same shape as a rule-a preview, tagged to explain why it stops here.
    const hiddenCount = targetNode.treeChildren.length + ((targetNode.links as ApeironNode[] | undefined)?.length ?? 0);
    return { kind: 'link', id: linkId, depth, targetId, targetTitle, targetDisplayLabel, abstract: targetAbstract, text: targetFullText, mode: 'outside-view', hiddenCount, tombstonedAt, children: [] };
  }
  const pointerTo = canon?.kind === 'home' ? (targetNode.toDisplayPath() ?? targetId) : `${canon?.linkId ?? targetId} (link)`;
  return { kind: 'link', id: linkId, depth, targetId, targetTitle, targetDisplayLabel, mode: 'pointer', pointerTarget: pointerTo, tombstonedAt, children: [] };
}

/** `RenderItem`'s text serializer — the sole remaining consumer of the string format `buildNodeItem`/
 *  `buildLinkItem` used to write directly. Every field read here is exactly the value those
 *  functions compute, just carried on the item instead of formatted immediately — except the text
 *  shown: this prints the uncapped `item.text` when present, falling back to the capped
 *  `item.abstract` only for the textless-list case where `text` is never set (`buildNodeItem`'s own
 *  `abstract` computation is unchanged and still feeds `Inline.tsx`'s hover popover, which wants the
 *  capped form). */
export function toText(items: RenderItem[], lines: string[]): void {
  for (const item of items) {
    const indent = '│ '.repeat(item.depth);
    if (item.kind === 'node') {
      if (!item.found) {
        lines.push(`${indent}${item.id}  [?]  <not found>`);
        continue;
      }
      if (!item.hidden) {
        const holderTag = item.holder ? '  (holder)' : '';
        const star = item.starred ? '  [*]' : '';
        const tomb = item.tombstonedAt ? '  (tombstoned)' : '';
        const foldTag = item.hiddenCount > 0 ? `  [+${item.hiddenCount}]` : '';
        const content = item.abstract !== undefined ? `${item.title}  ║  ${item.text ?? item.abstract}` : item.title;
        lines.push(`${indent}${item.id}  [${item.displayLabel}]  ${content}${holderTag}${star}${tomb}${foldTag}`);
        if (item.truncated) {
          lines.push(`${'│ '.repeat(item.depth + 1)}…`);
          continue;
        }
      }
      toText(item.children, lines);
      continue;
    }
    // item.kind === 'link'
    const tomb = item.tombstonedAt ? '  (tombstoned)' : '';
    const head = `${indent}${item.id}  [Link]  → ${item.targetId}  `;
    const preview = item.abstract !== undefined ? `${item.targetTitle}  ║  ${item.text ?? item.abstract}` : (item.targetTitle ?? '');
    switch (item.mode) {
      case 'no-target':
        lines.push(`${indent}${item.id}  [Link]  <no target>`);
        break;
      case 'preview': {
        const foldTag = (item.hiddenCount ?? 0) > 0 ? `  [+${item.hiddenCount}]` : '';
        lines.push(`${head}${preview}${tomb}${foldTag}`);
        break;
      }
      case 'expanded': {
        const star = item.starred ? '  [*]' : '';
        lines.push(`${head}${preview}${star}${tomb}`);
        if (item.zoomPath !== undefined) lines.push(`${'│ '.repeat(item.depth + 1)}${item.zoomAddress ?? `aperas://tree/${item.zoomPath}`}`);
        toText(item.children, lines);
        break;
      }
      case 'outside-view': {
        const foldTag = (item.hiddenCount ?? 0) > 0 ? `  [+${item.hiddenCount}]` : '';
        lines.push(`${head}${preview}${tomb}${foldTag}  (outside view)`);
        break;
      }
      case 'pointer':
        lines.push(`${head}${item.targetTitle}${tomb}  [*see ${item.pointerTarget}]`);
        break;
    }
  }
}

/** Pass 1 + the render-plan-to-tree half of pass 2 (§13), exposed as its own entry point for a
 *  structured (non-text) consumer — design/webapp.md's render contract reads this directly rather
 *  than parsing `renderTreeWithView`'s strings back apart. `renderTreeWithView` below is now just
 *  `toText`'s caller: `TreeNode.renderTree`'s `opts.view` branch (Aperas-treeview-design.md §4-§6,
 *  generalized to an arbitrary apex and recursive nested cones by §13's Viewcone Zoom — `rootId`
 *  need not be the global root; zooming to it degenerates to exactly today's flat render only when
 *  it *is*, since nothing can ever escape that cone, §13). Returns `null` only when `rootId` itself
 *  is tombstone-hidden (`buildNodeItem`'s own `null` case) — the old `renderTreeWithView` handled
 *  this the same way, `emitNode` simply pushing nothing. */
export function buildRenderTree(store: Db, rootId: string, view: TreeView, opts: TreeOptions = {}): RenderNodeItem | null {
  // The unfolded ids of a view are a set, read in id order (design/core.md, "Where an order shows"): the discovery below claims a node reached through several
  // unfolded links for the first of them in that order ("The canonical place in the render"), so the rendered tree depends on no order of the engine's.
  const unfoldsWrapped = [...((view.unfolds as unknown as ApeironNode[] | undefined) ?? [])].sort((a, b) => compareIds(a.id, b.id));
  const allUnfoldedIds: string[] = [];
  const allLinkEntries: UnfoldedLinkEntry[] = [];
  for (const n of unfoldsWrapped) {
    if (nodeKindFromId(n.id) === 'Link') {
      const targetId = ((n as unknown as Link).target as unknown as TreeNode | undefined)?.id;
      const ownerId = ownerOfLink(store, n.id);
      if (targetId && ownerId) allLinkEntries.push({ linkId: n.id, ownerId, targetId });
    } else {
      allUnfoldedIds.push(n.id);
    }
  }

  const zs: ZoomState = { canonical: new Map(), attemptCount: new Map() };
  const rootCone = discoverCone(store, allUnfoldedIds, allLinkEntries, rootId, zs, true);
  const starred = new Set<string>();
  for (const [id, count] of zs.attemptCount) {
    if (count <= 1) continue;
    const c = zs.canonical.get(id)!;
    if (c.kind === 'upward') continue; // declining to recurse isn't a tie to flag (§13.3)
    starred.add(c.kind === 'home' ? id : c.linkId);
  }

  return buildNodeItem(store, rootId, rootCone, 0, opts, zs, starred, true);
}

/** The plain render of a node (`TreeNode.renderTree` with no view: title only, always recursing, no links) as the same items `buildRenderTree` makes, so that one `toText` writes the lines of both and a caller that has the items
 *  needs no other form. `opts.noHolders` and `opts.maxDepth` act as they do in `renderTreeLines`; `truncated` is set where that function writes its `…` line, a node with children cut off by `maxDepth`. Returns `null` when `rootId` itself is
 *  tombstone-hidden, as `buildRenderTree` does. */
export function buildPlainRenderTree(store: Db, rootId: string, opts: TreeOptions = {}): RenderNodeItem | null {
  return plainRenderItem(store, wrap(store, rootId) as unknown as TreeNode, 0, opts);
}

function plainRenderItem(store: Db, node: TreeNode, depth: number, opts: TreeOptions): RenderNodeItem | null {
  const id = node.id;
  if (node.title === undefined) return { kind: 'node', id, depth, found: false };
  if (shouldHideTombstoned(node as unknown as { tombstonedAt?: string }, opts)) return null;
  const holder = node.holder === true;
  const hidden = opts.noHolders === true && holder;
  const refs = node.treeChildren;
  const childDepth = hidden ? depth : depth + 1;
  const children: RenderItem[] = [];
  let truncated = false;
  if (!hidden && opts.maxDepth !== undefined && depth >= opts.maxDepth) {
    truncated = refs.length > 0;
  } else {
    for (const child of refs) {
      const item = plainRenderItem(store, child, childDepth, opts);
      if (item) children.push(item);
    }
  }
  const isTextlessList = !hidden && nodeKindFromId(id) === 'BlockNode' && (node as unknown as BlockNode).type === 'list';
  // `--detail long`: the same text and preview a view-listed node gets (`buildNodeItem`), so one `toText` prints `title  ║  text`; the plain render's default is the title alone.
  let text: string | undefined;
  let abstract: string | undefined;
  if (!hidden && opts.detail === 'long') {
    text = fullTextOf(node, id);
    abstract = isTextlessList ? `(no text of its own — see kg:unfold ${id})` : text !== undefined ? truncateForPreviewWithHint(text, id) : undefined;
  }
  return {
    kind: 'node', id, depth, found: true, hidden,
    displayLabel: hidden ? '' : displayLabel(id, node), title: hidden ? '' : node.title as string,
    abstract, text, isTextlessList,
    tier: 'title-only', holder: hidden ? false : holder, starred: false,
    tombstonedAt: hidden ? undefined : (node as unknown as { tombstonedAt?: string }).tombstonedAt,
    hiddenCount: 0, truncated, backlinkCount: hidden ? 0 : backlinks(store, id, 'target').length, children,
  };
}

function renderTreeWithView(store: Db, rootId: string, view: TreeView, opts: TreeOptions): string[] {
  const tree = buildRenderTree(store, rootId, view, opts);
  const lines: string[] = [];
  if (tree) toText([tree], lines);
  return lines;
}

/** Finds a `Profile` by its `handle` (Aperas-treeview-design.md §11) — exact-literal lookup, same
 *  pattern as `ensureDefaultView`'s/`resolveTreeView`'s own `name` lookups. `kg:profile`'s own
 *  addressing: every subcommand takes a `handle`, never a raw node id. */
export function findProfileByHandle(store: Db, handle: string): Profile | null {
  const found = store.maps.profileByHandle(handle);
  return found ? (wrap(store, found) as unknown as Profile) : null;
}

/** Finds a `TreeView` by its `name` (Aperas-treeview-design.md §11 — tightened from `Optional` to
 *  `One`, and now globally unique, the same "stable addressable handle" role `Profile.handle`
 *  plays). Exact-literal lookup, same pattern as `findProfileByHandle`. */
export function findTreeViewByName(store: Db, name: string): TreeView | null {
  const found = store.maps.viewByName(name);
  return found ? (wrap(store, found) as unknown as TreeView) : null;
}

/** `kg:profile create-view` (Aperas-treeview-design.md §11) — mints a new, empty `TreeView` owned
 *  by an already-existing `Profile`. Unlike `ensureDefaultView`, never auto-creates the owning
 *  `Profile` — a view's owner must be set up first, same "no implicit creation" posture
 *  `kg:profile create` itself already takes. Rejects a duplicate `name`, the same uniqueness check
 *  `runProfileCreate` already applies to `handle`. */
export function createTreeView(store: Db, name: string, profileHandle: string): { id: string } {
  if (findTreeViewByName(store, name)) throw new Error(`TreeView '${name}' already exists.`);
  const profile = findProfileByHandle(store, profileHandle);
  if (!profile) throw new Error(`Profile '${profileHandle}' not found.`);
  const id = `TreeView:${generateNodeId()}`;
  const view = createNode(store, id) as unknown as TreeView;
  view.name = name;
  view.profile = profile.id as unknown as Profile;
  return { id };
}

/** `kg:profile remove-view` (Aperas-treeview-design.md §11) — deletes exactly one `TreeView` by
 *  `name`, without touching its owning `Profile` — the single-view counterpart to `removeProfile`'s
 *  all-at-once cascade. */
export function removeTreeViewByName(store: Db, name: string): { removed: boolean } {
  const view = findTreeViewByName(store, name);
  if (!view) return { removed: false };
  hardDeleteNode(store, view.id);
  return { removed: true };
}

/** Finds the `TreeView` named `"default"` (Aperas-treeview-design.md §10), creating it — and a
 *  `Profile` with `handle: "default"` to own it — on first use. The one deliberate exception to
 *  `createTreeView`'s "owner must already exist" rule. */
export function ensureDefaultView(store: Db): TreeView {
  const existing = findTreeViewByName(store, 'default');
  if (existing) return existing;

  const existingProfile = findProfileByHandle(store, 'default');
  const profileId = existingProfile?.id ?? `Profile:${generateNodeId()}`;
  if (!existingProfile) {
    const profile = createNode(store, profileId) as unknown as Profile;
    profile.handle = 'default';
    // `kind` stays unset — `Optional`, so "not yet known" doesn't need a sentinel value.
  }

  const viewId = `TreeView:${generateNodeId()}`;
  const view = createNode(store, viewId) as unknown as TreeView;
  view.name = 'default';
  view.profile = profileId as unknown as Profile;
  return view;
}

/** Resolves a `--view <viewRef>`-style CLI/service argument to a `TreeView` — every call site that
 *  used to do `viewRef !== undefined ? wrap(store, viewRef) : ensureDefaultView(store)` treated a
 *  supplied `viewRef` as a raw node id only, so the one name every doc comment advertises as always
 *  resolvable (`"default"`, the same name `ensureDefaultView` itself mints) failed to resolve when
 *  a caller actually typed it (`nodeExists(store, 'default')` is false — `'default'` isn't an id).
 *  Accepts, in order: `undefined` or the literal name `"default"` (both go through
 *  `ensureDefaultView`, so `--view default` behaves exactly like omitting `--view`, including
 *  first-use creation); a real `TreeView` id; or any other view's `name` (exact-literal lookup, the
 *  same pattern `ensureDefaultView` uses for its own name). Throws with the ref quoted verbatim if
 *  none of those match, rather than falling through to `wrap`'s own unrelated error. */
export function resolveTreeView(store: Db, ref?: string): TreeView {
  if (ref === undefined || ref === 'default') return ensureDefaultView(store);
  if (nodeExists(store, ref) && nodeKindFromId(ref) === 'TreeView') return wrap(store, ref) as unknown as TreeView;
  const byName = findTreeViewByName(store, ref);
  if (byName) return byName;
  throw new Error(`TreeView '${ref}' not found.`);
}

/** Wraps one node id as a shape-enforced instance of its concrete class — no `Proxy`. `Object.seal`
 *  is what preserves "an unknown field read returns `undefined`, an unknown field write throws"
 *  (see this file's own doc comment). */
export function wrap(store: Db, id: string): ApeironNode {
  const Cls = classForId(id);
  const instance = new Cls(store, id);
  Object.seal(instance);
  return instance as unknown as ApeironNode;
}

/** The general backlink pattern (Aperas-kg-foundational-design.md §3.2): every subject with
 *  `field` pointing at this node, regardless of whether `field` is reified containment or a plain
 *  reference — the one query shape `parentId`/`resolveIdToPath`'s reverse-lookup gap under
 *  TerminusDB had no equivalent for. */
export function backlinks(store: Db, id: string, field: string): ApeironNode[] {
  return backlinksOf(store, id, field).map((subjectId) => wrap(store, subjectId));
}

/** The sweep of the service (design/core.md, "The sweep"; planning/core.md, Batch 11 step 7): the engine's `sweep` of each graph of the db, in the order of the
 *  mapping, each through the write layer so that the maps are told. A tombstone is deleted outright once no node reachable from a live `ArtifactNode` or
 *  `FolderNode` of its own graph reaches it; the mark and the sweep read one graph at a time. Removing a node drops it from the `unfolds` of the views of every
 *  graph (the engine's role `dropWithTarget`), so no separate sweep of the views is made. Gives the number of ids removed and the count for each graph.
 *
 *  With `olderThan` (the grace window: the service gives the stamp of now less the window), a tombstone stamped at or after it is kept, whatever its reach; without it every unreached tombstone goes.
 *
 *  Meant to run as an explicit sweep (the service's boot, reload, `flush --clobber` and stop), not after every mutation: it walks every graph. */
export function sweepTombstones(store: Db, olderThan?: string): { pruned: number; byGraph: Record<string, number> } {
  const byGraph: Record<string, number> = {};
  let pruned = 0;
  for (const graph of store.graphs) {
    const removed = store.write.sweep(graph, olderThan).length;
    byGraph[graph] = removed;
    pruned += removed;
  }
  return { pruned, byGraph };
}

/** Whether a block is a container that holds nothing live: a `list`, or a `listItem` with no text of its own, with no child. A tombstone leaves the list of its
 *  container (design/core.md, "Tombstones"), so a container whose children were all removed has none left. A `list` is unconditionally structural
 *  (`nodeAbstract`'s "no text of its own"), so childless always means vacuous; a `listItem` only counts once it *also* carries no `.text` of its own — an
 *  ordinary childless leaf item (a checkbox line with just its own text) is not vacuous merely for having no structural children. */
function isVacuousContainer(node: BlockNode): boolean {
  if (node.tombstonedAt) return false;
  if (node.type === 'list') return node.treeChildren.length === 0;
  if (node.type === 'listItem' && !node.text) return node.treeChildren.length === 0;
  return false;
}

/** The rule at the time of a removal: after `removed` left `containerId`, the container is tombstoned when it is vacuous, and so on upward while the one above
 *  is. Gives the ids tombstoned, the nearest container first. */
export function tombstoneEmptiedContainers(store: Db, containerId: string | undefined, now: string = new Date().toISOString()): string[] {
  const done: string[] = [];
  let current = containerId;
  while (current !== undefined && nodeExists(store, current) && nodeKindFromId(current) === 'BlockNode') {
    const node = wrap(store, current) as unknown as BlockNode;
    if (!isVacuousContainer(node)) break;
    const above = containerOf(store, current);
    tombstoneNode(store, current, now);
    done.push(current);
    current = above;
  }
  return done;
}

/** Companion rule of `sweepTombstones`, run just before it at each of the same
 *  explicit-sweep call sites: a `list`/childless-wrapper `listItem` that holds nothing live is
 *  tombstoned — the boot-time rule over a container with no live child (a removal tombstones the
 *  container it empties in the same write, `tombstoneEmptiedContainers`; this catches what an edit
 *  from outside left, such as a mirror written by hand).
 *
 *  Runs to a fixed point in one pass over all `BlockNode`s repeated until nothing new tombstones,
 *  since tombstoning an inner wrapper can vacate its own parent in turn (the "chain" in "nested-list-wrapper
 *  chain"). */
export function tombstoneVacuousContainers(store: Db, now: string = new Date().toISOString()): { tombstoned: number } {
  let tombstoned = 0;
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of allIdsOfKind(store, 'BlockNode')) {
      const node = wrap(store, id) as unknown as BlockNode;
      if (!isVacuousContainer(node)) continue;
      tombstoneNode(store, id, now);
      tombstoned++;
      changed = true;
    }
  }
  return { tombstoned };
}

/** `kg:profile remove` (Aperas-treeview-design.md §11) — cascade-deletes every `TreeView` a
 *  `Profile` owns before removing the `Profile` itself, via the shell's `hardDeleteNode`. A `Profile` gone with its
 *  `TreeView`s left dangling (a `profile` reference pointing at nothing) would be a worse state
 *  than either "keep both" or "remove both" — there's no third option worth preserving. */
export function removeProfile(store: Db, handle: string): { removed: boolean; viewsRemoved: number } {
  const profile = findProfileByHandle(store, handle);
  if (!profile) return { removed: false, viewsRemoved: 0 };
  const views = backlinks(store, profile.id, 'profile');
  for (const view of views) hardDeleteNode(store, view.id);
  hardDeleteNode(store, profile.id);
  return { removed: true, viewsRemoved: views.length };
}
