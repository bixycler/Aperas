// The link status (design/scale.md, "The link status"; planning/packaging.md, "Link status"): the broken links of the project, kept node by node instead of found by a sweep of every block at each start.
//   - What it holds: for each live block, document and folder of every graph, the content hash of the node and the findings the sweep makes of it (`findingsOfNode`, the routine the sweep itself uses, so that a status kept by
//     writes cannot differ from the sweep of the whole). Only the broken links are findings; a resolved link is the block's own `Link` record. The count of findings bubbles up the containment to the root: each node that has findings
//     names its chain of containers (`up`), and `count(id)` is the findings at and under `id`, so that a reader skips every subtree whose count is zero.
//   - A write keeps it current: the write layer names every node a write touches (`Db.watchers`), `note` keeps the ids and `settle` makes the findings of those nodes again at the end of the operation, and of the citers of a node
//     that came or went (a removed target breaks a citer that did not change, a created one repairs it). The count moves by the difference.
//   - A sweep catches an external change: `reconcile` is the sweep of a start and a reload, with two gates. The coarse gate: the stamp of a graph (the hashes of its mirror files and the code version) is the one the status was made
//     for, so nothing of that graph is read. The fine gate: for a graph whose stamp differs, the hash of each node is made again and the findings of the nodes whose hash differs are made again, and of the citers of each node
//     that is gone or new. A status with no record of a graph is made by a full sweep of the project.
//   - The code version (`LINK_STATUS_CODE_VERSION`) is a hand-kept number: the files that decide what a link is and how it resolves are pinned by hash in `tests/linking/linkStatusVersion.test.ts`, which fails until the number is raised.
//   - What it cannot see, as the check of a write cannot: a citer that did not change, holds no `Link` to the node that came or went, and names it by a path or a heading. A full sweep (a deleted cache file) is the net for those.
// This module does no I/O of files; the service reads and writes the cache file (`service/linkStatusFile.ts`) and gives the stamps.
import { createHash } from 'node:crypto';
import type { GraphName } from '@aperas/core/apeironNgn/interface';
import { compareIds } from '@aperas/core/apeironNgn/order';
import { backlinksOf, liveIdsOfKind, nodeExists, type Db } from './db';
import { findingCount, findingsOfNode, type LinkIntegrityReport, type NodeFindings } from './linkIntegrity';
import { linksInOrder, ownerOfLink, wrap, type ApeironNode } from './node';
import { nodeKindFromId } from './nodeIds';
import { getProp, type HasProps } from '../props';
import { collectLinkCodesFiltered, type LinkOccurrence } from '../astParser';

/** The version of the code that decides what a link is and how a code resolves, kept by hand: raise it when a change to one of the pinned files changes what the sweep finds. */
export const LINK_STATUS_CODE_VERSION = 2;
/** The version of the layout of the cache file. */
export const LINK_STATUS_FORMAT = 1;

/** The kinds of node the status keeps, in the order a report lists them (blocks, then documents, then folders). */
const KINDS = ['BlockNode', 'ArtifactNode', 'FolderNode'] as const;

interface Entry {
  graph: GraphName;
  hash: string;
  /** A block whose text holds an internal reference (the report counts them). */
  text: boolean;
  /** The node holds a reference in a form other than the id form: what it finds depends on the rest of the graph (`findingsOfNode`). */
  volatile?: true;
  findings?: NodeFindings;
  /** The node and its containers, nearest first, kept only for a node with findings: where the count of its findings is added. */
  up?: string[];
}

/** What a gate or a settle did, for the log. */
export interface Reconciled {
  mode: 'coarse' | 'fine' | 'full';
  /** The graphs whose stamp differed (all of them for a full sweep). */
  graphs: string[];
  /** The nodes whose hash was made. */
  hashed: number;
  /** The nodes whose findings were made again, the citers included. */
  rechecked: number;
  added: number;
  removed: number;
  /** The nodes of the status, and the findings it holds. */
  nodes: number;
  broken: number;
}

export type StampTable = ReadonlyMap<GraphName, string | null>;

const hashOfParts = (parts: readonly string[]): string => createHash('sha1').update(parts.join('\u0000')).digest('base64url').slice(0, 16);

export class LinkStatus {
  private readonly nodes = new Map<string, Entry>();
  private readonly broken = new Set<string>();
  /** The nodes that hold a reference in a form other than the id form: made again whenever anything is written, since a write elsewhere can make such a reference resolve or stop. */
  private readonly volatile = new Set<string>();
  private readonly counts = new Map<string, number>();
  private total = 0;
  private blocks = 0;
  private withText = 0;
  private pending = new Set<string>();
  /** A write was settled while some node held a reference of a form other than the id form: those nodes are made again when the status is next read (`refresh`), and not at every write. `lastStore` is the store they are read from. */
  private volatileDirty = false;
  private lastStore: Db | undefined;
  /** The stamp each graph had when the status was last known to be that of its files; `null` is a graph whose files the status does not vouch for. A graph that is a key here has a record. */
  private stamps = new Map<GraphName, string | null>();

  private readonly occurrencesOf: (text: string) => LinkOccurrence[];

  constructor(occurrencesOf: (text: string) => LinkOccurrence[] = collectLinkCodesFiltered) { this.occurrencesOf = occurrencesOf; }

  // ---- the hash of a node ----

  /** The content hash of a node: what the findings of the node depend on that its own record holds (text, container, stored `Link`s and the placeholder flag of a block; title, description, container and flag of a document or folder). */
  static hashOf(store: Db, id: string): string {
    const node = wrap(store, id) as unknown as HasProps & { text?: string; title?: string; holder?: boolean; parent?: { id: string } | null; links?: ApeironNode[] };
    const parent = node.parent?.id ?? '';
    if (nodeKindFromId(id) === 'BlockNode') {
      const links = linksInOrder(node as unknown as { links?: ApeironNode[] }).map((l) => `${l.id}>${(l as unknown as { target?: { id: string } }).target?.id ?? ''}`).join(',');
      return hashOfParts([node.text ?? '', parent, node.holder === true ? 'h' : '', links]);
    }
    return hashOfParts([node.title ?? '', getProp(node, 'description') ?? '', parent, node.holder === true ? 'h' : '']);
  }

  // ---- building and reading ----

  /** The status of every graph of `store`, made by a sweep of all of it. */
  static build(store: Db, occurrencesOf?: (text: string) => LinkOccurrence[]): LinkStatus {
    const status = new LinkStatus(occurrencesOf);
    status.sweepAll(store);
    return status;
  }

  private liveIds(store: Db, graphs: readonly GraphName[]): string[] {
    return KINDS.flatMap((kind) => liveIdsOfKind(store, kind, graphs));
  }

  private sweepAll(store: Db): number {
    this.clear();
    let n = 0;
    for (const id of this.liveIds(store, store.graphs)) { this.set(store, id, LinkStatus.hashOf(store, id)); n++; }
    for (const graph of store.graphs) this.stamps.set(graph, null);
    return n;
  }

  private clear(): void {
    this.nodes.clear(); this.broken.clear(); this.volatile.clear(); this.counts.clear(); this.pending.clear(); this.stamps.clear();
    this.total = 0; this.blocks = 0; this.withText = 0;
  }

  /** The chain of an id and its containers, nearest first. */
  private chainOf(store: Db, id: string): string[] {
    const chain = [id];
    try {
      for (let cur = wrap(store, id) as unknown as { parent?: { id: string } | null }; cur.parent && chain.length < 500; cur = cur.parent as unknown as typeof cur) chain.push(cur.parent.id);
    } catch { /* the chain ends where a container cannot be read */ }
    return chain;
  }

  private bump(up: readonly string[], by: number): void {
    this.total += by;
    for (const id of up) {
      const n = (this.counts.get(id) ?? 0) + by;
      if (n === 0) this.counts.delete(id); else this.counts.set(id, n);
    }
  }

  private drop(id: string): boolean {
    const old = this.nodes.get(id);
    if (old === undefined) return false;
    if (old.findings !== undefined) { this.bump(old.up ?? [id], -findingCount(old.findings)); this.broken.delete(id); }
    if (nodeKindFromId(id) === 'BlockNode') { this.blocks--; if (old.text) this.withText--; }
    this.volatile.delete(id);
    this.nodes.delete(id);
    return true;
  }

  /** Makes the findings of a live node again and files them; the node leaves when it is not live (gives whether it is). */
  private set(store: Db, id: string, hash: string): boolean {
    const found = findingsOfNode(store, id, this.occurrencesOf);
    this.drop(id);
    if (found === null) return false;
    const graph = store.engine.graphOf(id);
    if (graph === undefined) return false;
    const entry: Entry = { graph, hash, text: found.hasLinkText };
    if (found.volatile) { entry.volatile = true; this.volatile.add(id); }
    const n = findingCount(found.findings);
    if (n > 0) {
      entry.findings = found.findings;
      entry.up = this.chainOf(store, id);
      this.broken.add(id);
      this.bump(entry.up, n);
    }
    this.nodes.set(id, entry);
    if (nodeKindFromId(id) === 'BlockNode') { this.blocks++; if (entry.text) this.withText++; }
    return true;
  }

  /** The findings at and under a node, or all of them without an id. A subtree whose count is zero holds none. */
  count(id?: string): number {
    this.refresh();
    return id === undefined ? this.total : this.counts.get(id) ?? 0;
  }

  get size(): number { return this.nodes.size; }

  /** Makes the findings again of the nodes that hold a reference in a form other than the id form, when a write has been settled since they were last made. A reader (`report`, `serialize`, `count`) does it first. */
  refresh(): void {
    if (!this.volatileDirty || this.lastStore === undefined) return;
    this.volatileDirty = false;
    this.recheckVolatile(this.lastStore, new Set());
  }

  /** The report of the sweep of the whole project, as the sweep gives it. */
  report(): LinkIntegrityReport {
    this.refresh();
    const report: LinkIntegrityReport = { totalLiveBlocks: this.blocks, blocksWithLinkText: this.withText, discrepancies: [], unresolvedTargets: [], deadIdTargets: [], nonIdForms: [], placeholders: [] };
    const order = (id: string): number => KINDS.indexOf(nodeKindFromId(id) as typeof KINDS[number]);
    for (const id of [...this.broken].sort((a, b) => order(a) - order(b) || compareIds(a, b))) {
      const f = this.nodes.get(id)!.findings!;
      if (f.discrepancies) report.discrepancies.push(...f.discrepancies);
      if (f.unresolvedTargets) report.unresolvedTargets.push(...f.unresolvedTargets);
      if (f.deadIdTargets) report.deadIdTargets.push(...f.deadIdTargets);
      if (f.nonIdForms) report.nonIdForms.push(...f.nonIdForms);
      if (f.placeholders) report.placeholders.push(...f.placeholders);
    }
    return report;
  }

  // ---- the cache file ----

  /** The text of the cache file: the version of the code and of the layout, and for each graph its stamp and its nodes. */
  serialize(stamps?: StampTable): string {
    this.refresh();
    const graphs: Record<string, { stamp: string | null; nodes: Record<string, unknown> }> = {};
    for (const graph of this.stamps.keys()) graphs[graph] = { stamp: (stamps ?? this.stamps).get(graph) ?? null, nodes: {} };
    for (const [id, e] of this.nodes) {
      const record = graphs[e.graph];
      if (record === undefined) continue;
      const flags = (e.text ? 1 : 0) | (e.volatile ? 2 : 0);
      record.nodes[id] = e.findings === undefined ? [e.hash, flags] : [e.hash, flags, e.findings, e.up];
    }
    return JSON.stringify({ format: LINK_STATUS_FORMAT, code: LINK_STATUS_CODE_VERSION, graphs });
  }

  /** The status a cache file holds, or why it cannot be used (another layout, another code version, text that is not a status): never an error. */
  static parse(text: string, occurrencesOf?: (text: string) => LinkOccurrence[]): LinkStatus | { why: string } {
    let doc: { format?: unknown; code?: unknown; graphs?: Record<string, { stamp: string | null; nodes: Record<string, unknown[]> }> };
    try { doc = JSON.parse(text); } catch (e) { return { why: `not JSON (${e instanceof Error ? e.message : String(e)})` }; }
    if (doc === null || typeof doc !== 'object' || doc.graphs === undefined || typeof doc.graphs !== 'object') return { why: 'not a link status' };
    if (doc.format !== LINK_STATUS_FORMAT) return { why: `layout ${String(doc.format)}, this code reads ${LINK_STATUS_FORMAT}` };
    if (doc.code !== LINK_STATUS_CODE_VERSION) return { why: `made by version ${String(doc.code)} of the check, this is ${LINK_STATUS_CODE_VERSION}` };
    const status = new LinkStatus(occurrencesOf);
    try {
      for (const [graph, record] of Object.entries(doc.graphs)) {
        status.stamps.set(graph, typeof record.stamp === 'string' ? record.stamp : null);
        for (const [id, raw] of Object.entries(record.nodes)) {
          const [hash, text, findings, up] = raw as [string, number, NodeFindings | undefined, string[] | undefined];
          if (typeof hash !== 'string') throw new Error(`the node ${id} has no hash`);
          const entry: Entry = { graph, hash, text: (text & 1) === 1 };
          if ((text & 2) === 2) { entry.volatile = true; status.volatile.add(id); }
          status.nodes.set(id, entry);
          if (nodeKindFromId(id) === 'BlockNode') { status.blocks++; if (entry.text) status.withText++; }
          if (findings !== undefined) {
            if (!Array.isArray(up)) throw new Error(`the node ${id} has findings and no containers`);
            entry.findings = findings; entry.up = up;
            status.broken.add(id);
            status.bump(up, findingCount(findings));
          }
        }
      }
    } catch (e) { return { why: `damaged (${e instanceof Error ? e.message : String(e)})` }; }
    return status;
  }

  /** Says which stamps the status vouches for: those of the graphs whose files hold what the status describes, and `null` for a graph that does not (one written and not flushed). */
  vouch(stamps: StampTable): void {
    for (const graph of this.stamps.keys()) this.stamps.set(graph, stamps.get(graph) ?? null);
  }

  // ---- the gates of a start and a reload ----

  /**
   * Brings the status in step with `store`, which was just read from the files whose stamps are `now`. Pending notes are dropped (they were made against a store that is gone).
   * Coarse gate: every graph's stamp is the one the status vouches for, and nothing is read. Fine gate: for a graph whose stamp differs, the hash of each of its live nodes is made again; a node whose hash differs, or that is new, has
   * its findings made again, a node that is gone leaves, and the citers of each node that is new or gone are checked. A graph with no record in the status, or a status with none, is a full sweep of the project.
   */
  reconcile(store: Db, now: StampTable): Reconciled {
    this.pending.clear();
    this.lastStore = store;
    const dirty = this.volatileDirty;
    this.volatileDirty = false;
    const done = (mode: Reconciled['mode'], graphs: string[], hashed: number, rechecked: number, added: number, removed: number): Reconciled => {
      this.stamps = new Map(store.graphs.map((g) => [g, now.get(g) ?? null]));
      return { mode, graphs, hashed, rechecked, added, removed, nodes: this.nodes.size, broken: this.total };
    };
    if (store.graphs.some((g) => !this.stamps.has(g))) {
      const n = this.sweepAll(store);
      return done('full', [...store.graphs], n, n, n, 0);
    }
    for (const [id, e] of [...this.nodes]) if (!store.graphs.includes(e.graph)) this.drop(id); // a graph the project no longer has
    const stale = store.graphs.filter((g) => { const was = this.stamps.get(g); const is = now.get(g); return was == null || is == null || was !== is; });
    if (stale.length === 0) return done('coarse', [], 0, dirty ? this.recheckVolatile(store, new Set()) : 0, 0, 0);
    let hashed = 0;
    const changed: string[] = [];
    const added: string[] = [];
    const removed: string[] = [];
    for (const graph of stale) {
      const live = new Set<string>();
      for (const id of this.liveIds(store, [graph])) {
        live.add(id);
        hashed++;
        const hash = LinkStatus.hashOf(store, id);
        const entry = this.nodes.get(id);
        if (entry === undefined) { this.set(store, id, hash); added.push(id); } else if (entry.hash !== hash) { this.set(store, id, hash); changed.push(id); }
      }
      for (const [id, e] of [...this.nodes]) if (e.graph === graph && !live.has(id)) { this.drop(id); removed.push(id); }
    }
    const done0 = new Set([...changed, ...added]);
    let rechecked = changed.length + added.length + this.recheckCiters(store, [...added, ...removed], done0);
    if (dirty || changed.length + added.length + removed.length > 0) rechecked += this.recheckVolatile(store, done0);
    return done('fine', stale, hashed, rechecked, added.length, removed.length);
  }

  /** The nodes that cite `id`: the owners of the stored `Link`s that name it (a link to a node that is gone still names it) and the nodes that hold a finding about it. */
  private citersOf(store: Db, id: string): Set<string> {
    const citers = new Set<string>();
    for (const link of backlinksOf(store, id, 'target')) {
      const owner = ownerOfLink(store, link);
      if (owner !== null && this.nodes.has(owner)) citers.add(owner);
    }
    for (const b of this.broken) if (this.nodes.get(b)!.findings?.deadIdTargets?.some((d) => d.targetId === id)) citers.add(b);
    return citers;
  }

  /** Makes the findings again of the citers of each node that came or went, except those just made; gives how many. */
  private recheckCiters(store: Db, ids: readonly string[], skip: ReadonlySet<string>): number {
    const todo = new Set<string>();
    for (const id of ids) for (const c of this.citersOf(store, id)) if (!skip.has(c)) todo.add(c);
    for (const c of todo) this.set(store, c, LinkStatus.hashOf(store, c));
    return todo.size;
  }

  /** Makes the findings again of the nodes that hold a reference in a form other than the id form, except those just made; gives how many. A handful on a mirror whose writes store the id form. */
  private recheckVolatile(store: Db, skip: ReadonlySet<string>): number {
    let n = 0;
    for (const id of [...this.volatile]) if (!skip.has(id)) { this.set(store, id, LinkStatus.hashOf(store, id)); n++; }
    return n;
  }

  // ---- the write ----

  /** Notes that a write named `id` (the callback of `Db.watchers`): only the id is kept. */
  note = (id: string): void => { this.pending.add(id); };

  /** Whether notes are waiting for `settle`. */
  get unsettled(): boolean { return this.pending.size > 0; }

  /**
   * Makes the findings again of the nodes the writes since the last settle named (a `Link` is its owner block), and of the citers of each that came or went; a node that is gone leaves. A document or folder whose own hash changed
   * (it was renamed or moved) also has the findings made again of the nodes with findings under it, whose path is part of them. Gives how many nodes were made again.
   */
  settle(store: Db): number {
    if (this.pending.size === 0) return 0;
    const named = [...this.pending];
    this.pending = new Set();
    const direct = new Set<string>();
    const flipped: string[] = [];
    const consider = (id: string): void => {
      const live = isLive(store, id);
      const had = this.nodes.has(id);
      if (live) { direct.add(id); if (!had) flipped.push(id); } else if (had) { this.drop(id); flipped.push(id); }
    };
    for (const id of named) {
      const kind = nodeKindFromId(id);
      if (kind === 'Link') {
        const owner = nodeExists(store, id) ? ownerOfLink(store, id) : null;
        if (owner !== null && nodeKindFromId(owner) === 'BlockNode') consider(owner);
      } else if (kind === 'BlockNode' || kind === 'ArtifactNode' || kind === 'FolderNode') consider(id);
    }
    if (direct.size === 0 && flipped.length === 0) return 0; // the writes named nothing the status keeps
    const under = new Set<string>();
    for (const id of direct) {
      const hash = LinkStatus.hashOf(store, id);
      const before = this.nodes.get(id)?.hash;
      this.set(store, id, hash);
      if (before !== undefined && before !== hash && nodeKindFromId(id) !== 'BlockNode' && this.count(id) > 0) for (const b of this.broken) if (this.nodes.get(b)!.up?.includes(id)) under.add(b);
    }
    for (const b of under) if (!direct.has(b)) { this.set(store, b, LinkStatus.hashOf(store, b)); }
    const done = new Set([...direct, ...under]);
    const citers = this.recheckCiters(store, flipped, done);
    if (this.volatile.size > 0) { this.volatileDirty = true; this.lastStore = store; } // read again by the next reader, once however many writes came before it
    return direct.size + under.size + citers;
  }
}

/** Whether a node of a kind the status keeps is live now. */
function isLive(store: Db, id: string): boolean {
  try {
    return nodeExists(store, id) && !(wrap(store, id) as unknown as { tombstonedAt?: unknown }).tombstonedAt;
  } catch {
    return false;
  }
}
