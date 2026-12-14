/**
 * Link Integrity Check & Repair Sweep — `issues/linking.md` Shared Fix Direction:
 * Compares live `BlockNode` text against stored `.links` in the store.
 * Detects live nodes whose text contains an internal-style link occurrence (`[[code]]`,
 * `aperas://...`, `path#fragment`) that *resolves* (via `artifacts.ts#resolveOneCode`, the same
 * dispatch `resolveBlockLinks` itself uses, read-only here) to a live target with no matching
 * entry in that block's own `.links` — narrower than "any unresolved code," which is routine (a
 * `#fragment` anchor) or already tracked separately (`danglingRef`/`retryDanglingRefs`).
 */

import type { GraphName } from '@aperas/core/apeironNgn/interface';
import { nodeExists, allIdsOfKind, pathGraphs, backlinksOf, graphOfId, type Db } from './db';
import type { ChangeKind } from './writeLayer';
import { graphPathOf } from './address';
import { wrap, collectOldWikilinksByBlock, linksInOrder, ownerOfLink, type ApeironNode, type BlockNode, type Link, type TreeNode } from './node';
import { collectLinkCodesFromText, collectLinkCodesFiltered, collectLinkCodesRemembered, type LinkOccurrence } from '../astParser';
import { resolveBlockLinks, retryDanglingRefs, resolveOneCode, artifactPathOfBlock } from './artifacts';
import { nodeKindFromId } from './nodeIds';
import { getProp, getProps, type HasProps } from '../props';
import type { PendingLinkCodes } from '../artifacts';

export interface LinkDiscrepancy {
  /** The live BlockNode ID holding the un-persisted or missing link */
  blockId: string;
  /** Owning artifact path */
  artifactPath: string | null;
  /** Title or abstract preview of the block */
  blockTitle: string;
  /** Text preview of the block */
  blockText: string;
  /** Expected link codes found in block text */
  textLinkCodes: string[];
  /** Codes that resolve to a live target with no matching entry in this block's own `.links` */
  missingCodes: string[];
  /** This block's actual resolved Link objects, for comparison */
  resolvedLinks: { id: string; targetId: string | null }[];
}

/** Why a stored `Link`'s target names no node: `repeated-anchor` (the target is an id followed by
 *  another `#id/<id>`, the shape the doubled-anchor defect stored), `id-names-no-node` (a plain id
 *  with no node behind it), `other` (the `Link` carries no target at all). */
export type UnresolvedTargetKind = 'repeated-anchor' | 'id-names-no-node' | 'other';

/** A live block's stored `Link` whose target names no node — found by looking at the `Link` itself,
 *  not at a code in the block's text, so it is reported whether or not the text still says so. */
export interface UnresolvedLinkTarget {
  /** The live BlockNode that owns the `Link` */
  blockId: string;
  artifactPath: string | null;
  linkId: string;
  /** The stored target, verbatim (may be `null` for `other`) */
  targetId: string | null;
  kind: UnresolvedTargetKind;
  /** The link's visible text, when the block's text still carries it at the `Link`'s recorded position */
  linkText?: string;
}

/** An `aperas://id/<ID>` of a stored text whose target is not there: `missing` (no node has the id) or `tombstoned` (the node is dead). Read from the text, in any graph. */
export interface DeadIdTarget {
  blockId: string;
  artifactPath: string | null;
  /** The id as written after `aperas://id/` */
  targetId: string;
  kind: 'missing' | 'tombstoned';
  linkText?: string;
  /** Set when the id stands in the `description` of the artifact or folder `blockId` names, and not in a block's text */
  field?: 'description';
}

/** An internal reference left in stored text in a form other than `aperas://id/<ID>` (a deep path, a compatible link, `[[code]]`): the stored form is the id form and no other. */
export interface NonIdForm {
  blockId: string;
  artifactPath: string | null;
  /** The code as written */
  code: string;
  linkText?: string;
  /** Set when the reference stands in the `description` of the artifact or folder `blockId` names, and not in a block's text */
  field?: 'description';
}

/** A live node with the `holder` flag: a placeholder that no real content has taken over. */
export interface UnreplacedPlaceholder {
  id: string;
  kind: string;
  title: string;
  artifactPath: string | null;
}

export interface LinkIntegrityReport {
  /** Total live BlockNodes inspected */
  totalLiveBlocks: number;
  /** Total live BlockNodes with internal link codes in text */
  blocksWithLinkText: number;
  /** Discrepancies found */
  discrepancies: LinkDiscrepancy[];
  /** Stored `Link`s whose target names no node — detection only, `--repair` never touches them */
  unresolvedTargets: UnresolvedLinkTarget[];
  /** Every `aperas://id/<ID>` of a live block's text whose target is missing or tombstoned — detection only */
  deadIdTargets: DeadIdTarget[];
  /** Every internal reference of a live block's text in a form other than the id form — detection only */
  nonIdForms: NonIdForm[];
  /** Live placeholders (nodes with the `holder` flag) that nothing has replaced — detection only */
  placeholders: UnreplacedPlaceholder[];
}

const ID_FORM_RE = /^aperas:\/\/id\/(.+)$/;

/** How a sweep reads the link occurrences of a text. The default parses only a text that `textMayHoldLink` lets through (Batch 20, piece 2); a test hands in the full parse, or a filter made too tight, to compare the reports. */
export interface SweepOptions {
  occurrencesOf?: (text: string) => LinkOccurrence[];
  /** The graphs a sweep of the whole store covers: the default graph and the threads graph when absent (`pathGraphs`); the link status passes every graph of the project. */
  graphs?: readonly GraphName[];
}


/** Recursively collects all live BlockNode children of a node */
function collectAllBlockNodes(node: TreeNode, out: BlockNode[] = []): BlockNode[] {
  for (const child of node.treeChildren) {
    if (nodeKindFromId(child.id) === 'BlockNode') {
      const block = child as unknown as BlockNode;
      if (!block.tombstonedAt) out.push(block);
      collectAllBlockNodes(child, out);
    }
  }
  return out;
}

/**
 * Sweeps the entire store for live BlockNodes and compares their text against stored
 * `.links`, resolving each occurrence for real (`resolveOneCode`, `createHolder: false` so a scan
 * never mutates the graph) instead of guessing from the raw code string. A substring/containment
 * check against `Link.target.id` only ever happens to work for `path#id/<ID>`/`aperas://id/<ID>`
 * forms, where the id is textually embedded in the code — it can't work at all for `[[<deep-path>]]`
 * addressing (`resolve.ts`'s deep-path grammar, "used extensively" per `history/linking.md`'s own
 * account), where the code is a heading-path string with no relationship to the opaque id it
 * resolves to. Resolving properly also lets this scan be precise about *what* it reports: a code
 * that doesn't resolve to anything at all is a dangling reference — already `resolveBlockLinks`'s
 * own concern via its `danglingRef` prop + `retryDanglingRefs` (and routine, not a defect, for a
 * bare `#fragment` — most of those are ordinary same-page anchors, never meant as an internal
 * reference). This scan exists for the narrower, previously-invisible failure this tool was built
 * for: a code that *does* resolve, correctly, to a live target — yet that target is missing from
 * this block's own `.links` regardless (`issues/linking.md`'s two confirmed incidents both showed
 * "N resolved" at write time with an empty `.links` afterward).
 */
export function checkLinkIntegrity(store: Db, options: SweepOptions = {}): LinkIntegrityReport {
  const occurrencesOf = options.occurrencesOf ?? collectLinkCodesFiltered;
  const graphs = options.graphs ?? pathGraphs(store);
  const t0 = Date.now();
  const ids = allIdsOfKind(store, 'BlockNode', graphs);
  const t1 = Date.now();
  const blocks = ids.map((id) => wrap(store, id) as unknown as BlockNode);
  const t2 = Date.now();
  const result = sweepBlocks(store, blocks, occurrencesOf);
  // The description of a live document or folder, and a placeholder (an imagined prefix) among them, are not a block's: swept by kind, in the order of the ids.
  for (const kind of OWNER_KINDS) {
    for (const id of allIdsOfKind(store, kind, graphs)) sweepOwner(store, id, kind, result, occurrencesOf);
  }
  if (process.env.APERAS_DEBUG_TIMING) {
    const mem = process.memoryUsage();
    console.error(`[checkLinkIntegrity] allIdsOfKind=${t1 - t0}ms wrap(${ids.length})=${t2 - t1}ms sweepBlocks=${Date.now() - t2}ms heapUsed=${(mem.heapUsed / 1e6).toFixed(0)}MB heapTotal=${(mem.heapTotal / 1e6).toFixed(0)}MB external=${(mem.external / 1e6).toFixed(0)}MB rss=${(mem.rss / 1e6).toFixed(0)}MB`);
  }
  return result;
}

/** The kinds of node that hold a `description` and may be a placeholder: the order the sweep takes them in. */
const OWNER_KINDS = ['ArtifactNode', 'FolderNode'] as const;

/** What the sweep finds in one node: the lists of the report, each present only when it holds something. The link status (`linkStatus.ts`) keeps this for every node that has any. */
export type NodeFindings = Partial<Pick<LinkIntegrityReport, 'discrepancies' | 'unresolvedTargets' | 'deadIdTargets' | 'nonIdForms' | 'placeholders'>>;

/** The number of findings of a node. */
export function findingCount(f: NodeFindings): number {
  return (f.discrepancies?.length ?? 0) + (f.unresolvedTargets?.length ?? 0) + (f.deadIdTargets?.length ?? 0) + (f.nonIdForms?.length ?? 0) + (f.placeholders?.length ?? 0);
}

/**
 * The findings of one node by the routine of the sweep, so that a status kept node by node cannot differ from the sweep of the whole: a live block (`sweepBlock`), or a live document or folder (its description and its placeholder flag).
 * `null` for a node that is not live (no record, a tombstone, a kind the sweep does not read); `hasLinkText` is whether a block's text holds an internal reference, which the report counts; `volatile` is whether the node holds a reference in a form other than the id form,
 * whose finding depends on what else is in the graph (a `#fragment` or a path that a later write makes resolve), so that a status rechecks such nodes when anything is written.
 */
export function findingsOfNode(store: Db, id: string, occurrencesOf: (text: string) => LinkOccurrence[] = collectLinkCodesFiltered): { findings: NodeFindings; hasLinkText: boolean; volatile: boolean } | null {
  const kind = nodeKindFromId(id);
  if (kind !== 'BlockNode' && kind !== 'ArtifactNode' && kind !== 'FolderNode') return null;
  if (!nodeExists(store, id)) return null;
  const node = wrap(store, id) as unknown as { tombstonedAt?: unknown };
  if (node.tombstonedAt) return null;
  const acc = newAccumulator();
  if (kind === 'BlockNode') sweepBlock(store, node as unknown as BlockNode, acc, occurrencesOf);
  else sweepOwner(store, id, kind, acc, occurrencesOf);
  const findings: NodeFindings = {};
  if (acc.discrepancies.length > 0) findings.discrepancies = acc.discrepancies;
  if (acc.unresolvedTargets.length > 0) findings.unresolvedTargets = acc.unresolvedTargets;
  if (acc.deadIdTargets.length > 0) findings.deadIdTargets = acc.deadIdTargets;
  if (acc.nonIdForms.length > 0) findings.nonIdForms = acc.nonIdForms;
  if (acc.placeholders.length > 0) findings.placeholders = acc.placeholders;
  return { findings, hasLinkText: acc.blocksWithLinkText > 0, volatile: acc.volatile > 0 };
}

/** The same check as `checkLinkIntegrity`, restricted to one artifact's own live `BlockNode`
 *  descendants — cheap enough (tens of ms against a typical concern doc, vs. ~0.6s for the whole
 *  corpus) to run on every write, which is what lets `service.ts` verify a mutation's own link
 *  resolution immediately instead of leaving it to a sweep somebody has to remember. Matches the
 *  corpus scan's coverage exactly: `allIdsOfKind(store, 'BlockNode')` excludes `ArtifactNode`s by
 *  kind, and `collectAllBlockNodes` likewise only collects `BlockNode`-kind descendants, so neither
 *  form inspects an artifact root's own text. */
export function checkArtifactLinkIntegrity(store: Db, artifactId: string): LinkIntegrityReport {
  const artifactNode = wrap(store, artifactId) as unknown as TreeNode;
  return sweepBlocks(store, collectAllBlockNodes(artifactNode));
}

/**
 * The check of a write (planning/core.md, Batch 20, piece 1): the findings the write itself caused, read from the nodes it changed and from the citers of what it removed, and not from every block of the owning artifact.
 * The write layer names the changed nodes (`WriteLayer.record`); `before` keeps what each of them was; `finish` reads them again. Both sit around the one write.
 *   - A changed live block is swept as a whole, by the routine that sweeps every block (`sweepBlock`), so a finding of the full check on that block is a finding here. Its findings before the write are read from the text and the `Link` targets it had,
 *     and what was already there is not reported again (the diff `withLinkCheck` has always made).
 *   - A node that was live and is dead now (a tombstone, a removal) is looked up by `backlinksOf(id, 'target')`: each block that holds a `Link` to it is checked for the reference it still makes to it, in any artifact and any graph.
 *   - A move is the change of the moved block and of the hosts it left and entered, so a block that now stands in another artifact is checked where it stands.
 * It reads only: nothing is repaired and no `Link` is touched. What it cannot see is the citer with no stored `Link` and a code that resolves by name or path: the full check (startup, `check-links`) is the net for those.
 */
export interface WriteWatch {
  /** The `before` of `WriteLayer.record`. */
  before(id: string, how: ChangeKind): void;
  /** The findings of the write, once it is done, for the nodes `touched` names. */
  finish(touched: ReadonlySet<string>): WriteCheck;
}

/** What the check of a write found. `report` is the findings of the full sweep, restricted to the blocks it looked at; `introduced` is what this write added to them. */
export interface WriteCheck {
  report: LinkIntegrityReport;
  /** A code a block holds that resolves and is not in its `.links`, and a reference to a node that is dead, that the write introduced. */
  introduced: Array<{ blockId: string; blockTitle: string; code: string }>;
  /** The artifacts or folders that hold a changed live block or held a block the write removed, each once. */
  owners: string[];
}

interface Snapshot { live: boolean; text?: string; targetIds?: Set<string> }

export function startWriteWatch(store: Db, options: SweepOptions = {}): WriteWatch {
  const occurrencesOf = options.occurrencesOf ?? collectLinkCodesRemembered; // the occurrences the write itself read are not parsed again
  const snapshots = new Map<string, Snapshot>();
  const liveNow = (id: string): boolean => {
    try {
      return nodeExists(store, id) && !(wrap(store, id) as unknown as { tombstonedAt?: unknown }).tombstonedAt;
    } catch {
      return false;
    }
  };
  return {
    before(id, how) {
      const kind = nodeKindFromId(id);
      const live = liveNow(id);
      if (!live || kind !== 'BlockNode' || how === 'remove') { snapshots.set(id, { live }); return; } // a removed node needs no findings of its own, only the fact that it was live
      const block = wrap(store, id) as unknown as BlockNode;
      const targetIds = new Set(linksInOrder(block as unknown as { links?: ApeironNode[] }).map((l) => l.target?.id).filter((t): t is string => !!t));
      snapshots.set(id, { live, text: block.text, targetIds });
    },
    finish(touched) {
      // The blocks to sweep: the changed ones that are live, and an owner for each link of a changed `Link`.
      const changed = new Set<string>();
      const removed = new Set<string>();
      for (const id of touched) {
        const kind = nodeKindFromId(id);
        const was = snapshots.get(id);
        const live = liveNow(id);
        if (was?.live && !live) removed.add(id);
        if (!live) continue;
        if (kind === 'BlockNode') changed.add(id);
        else if (kind === 'Link') {
          const owner = ownerOfLink(store, id);
          if (owner && nodeKindFromId(owner) === 'BlockNode') changed.add(owner);
        }
      }
      const acc = newAccumulator();
      const owners = new Set<string>();
      for (const id of changed) {
        const block = wrap(store, id) as unknown as BlockNode;
        sweepBlock(store, block, acc, occurrencesOf);
        const owner = owningArtifactId(store, id);
        if (owner) owners.add(owner);
      }
      // A removal leaves its artifact too: the owner of a removed node is the owner of the first live container it had.
      const ownerOfDead = new Map<string, string | null>();
      const ownerOfRemoved = (id: string): string | null => {
        const known = ownerOfDead.get(id);
        if (known !== undefined) return known;
        let owner: string | null = null;
        try {
          const former = (wrap(store, id) as unknown as { formerParent?: string }).formerParent;
          if (former) owner = liveNow(former) ? owningArtifactId(store, former) : ownerOfRemoved(former);
        } catch { owner = null; }
        ownerOfDead.set(id, owner);
        return owner;
      };
      for (const id of removed) {
        const owner = ownerOfRemoved(id);
        if (owner) owners.add(owner);
      }
      // The citers of what the write removed that it did not change itself: only their reference to a removed node is the write's.
      const citers = new Set<string>();
      for (const id of removed) {
        for (const link of backlinksOf(store, id, 'target')) {
          const owner = ownerOfLink(store, link);
          if (owner && !changed.has(owner) && !removed.has(owner) && nodeKindFromId(owner) === 'BlockNode' && liveNow(owner)) citers.add(owner);
        }
      }
      const citerAcc = newAccumulator();
      for (const id of citers) sweepBlock(store, wrap(store, id) as unknown as BlockNode, citerAcc, occurrencesOf);
      const citerDead = citerAcc.deadIdTargets.filter((d) => removed.has(d.targetId));
      acc.deadIdTargets.push(...citerDead);
      acc.totalLiveBlocks += citerAcc.totalLiveBlocks;

      // What was there before: the changed blocks as they were. Only a block with a finding now has anything to be known by, since `introduced` is the findings the write made that were not there before: the old text of a block
      // with none is not read (and so not parsed), which is every block of a write that breaks nothing.
      const pastAcc = newAccumulator();
      const withFinding = new Set<string>();
      for (const d of acc.discrepancies) withFinding.add(d.blockId);
      for (const d of acc.deadIdTargets) withFinding.add(d.blockId);
      for (const id of changed) {
        if (!withFinding.has(id)) continue;
        const was = snapshots.get(id);
        if (!was?.live || was.targetIds === undefined) continue;
        sweepBlock(store, wrap(store, id) as unknown as BlockNode, pastAcc, occurrencesOf, { text: was.text, targetIds: was.targetIds, removed });
      }
      const known = new Set<string>();
      for (const d of pastAcc.discrepancies) for (const code of d.missingCodes) known.add(`${d.blockId}\u0000${code}`);
      for (const d of pastAcc.deadIdTargets) known.add(`${d.blockId}\u0000aperas://id/${d.targetId}`);
      const introduced: WriteCheck['introduced'] = [];
      const said = new Set(known); // a dead id that resolves and has no `Link` is both a discrepancy and a dead id: said once
      for (const d of acc.discrepancies) {
        for (const code of d.missingCodes) {
          const key = `${d.blockId}\u0000${code}`;
          if (!said.has(key)) { said.add(key); introduced.push({ blockId: d.blockId, blockTitle: d.blockTitle, code }); }
        }
      }
      for (const d of acc.deadIdTargets) {
        const code = `aperas://id/${d.targetId}`;
        const key = `${d.blockId}\u0000${code}`;
        if (!said.has(key)) { said.add(key); introduced.push({ blockId: d.blockId, blockTitle: titleOfBlock(store, d.blockId), code }); }
      }
      return { report: reportOf(acc), introduced, owners: [...owners] };
    },
  };
}

function titleOfBlock(store: Db, blockId: string): string {
  try {
    return (wrap(store, blockId) as unknown as { title?: string }).title || blockId;
  } catch {
    return blockId;
  }
}

/** The number of live `BlockNode`s under an artifact or a folder, counted by the lists of containment and without reading a block: a tombstone is out of its container's list, so the lists hold the live ones. */
export function countLiveBlocks(store: Db, rootId: string): number {
  const graph = graphOfId(store, rootId);
  if (graph === undefined) return 0;
  const containment = store.engine.schema.roles.containment!;
  let count = 0;
  for (const stack = [rootId]; stack.length > 0; ) {
    const next = stack.pop()!;
    for (const child of store.engine.items(graph, next, containment)) {
      if (store.engine.graphOf(child) !== graph) continue;
      count++;
      stack.push(child);
    }
  }
  return count;
}

/** Walks `.parent` up from any node to the id of the `ArtifactNode`/`FolderNode` that owns it —
 *  `artifactPathOfBlock`'s id-returning counterpart, for callers that need to scope a sweep rather
 *  than name a file. Returns `nodeId` itself when it already is an artifact/folder root. */
export function owningArtifactId(store: Db, nodeId: string): string | null {
  let current: TreeNode = wrap(store, nodeId) as unknown as TreeNode;
  for (;;) {
    const kind = nodeKindFromId(current.id);
    if (kind === 'ArtifactNode' || kind === 'FolderNode') return current.id;
    if (kind !== 'BlockNode') return null;
    const parent = (current as unknown as BlockNode).parent;
    if (!parent) return null;
    current = parent;
  }
}

/**
 * The `description` of a live artifact or folder is stored text like a block's, and its links are held the same way: the id form and no other, to a live node. A description is scanned for the two
 * findings that read the text alone (`deadIdTargets`, `nonIdForms`); the owner's id stands in `blockId` and `field` says `description`. A node with the `holder` flag is a placeholder that nothing has replaced.
 * A tombstone is not swept.
 */
function sweepOwner(store: Db, id: string, kind: string, report: Pick<LinkIntegrityReport, 'deadIdTargets' | 'nonIdForms' | 'placeholders'> & { volatile?: number }, occurrencesOf: (text: string) => LinkOccurrence[]): void {
  const node = wrap(store, id) as unknown as TreeNode & HasProps & { tombstonedAt?: unknown; holder?: boolean; title?: string };
  if (node.tombstonedAt) return;
  if (node.holder === true) report.placeholders.push({ id, kind, title: node.title ?? id, artifactPath: kind === 'ArtifactNode' ? node.toDisplayPath() : null });
  const description = getProp(node, 'description');
  if (!description) return;
  const occurrences = occurrencesOf(description);
  if (occurrences.length === 0) return;
  let basePath: string | null = null;
  try { basePath = node.toDisplayPath(); } catch { basePath = null; }
  const artifactPath = kind === 'ArtifactNode' ? basePath : null;
  for (const occ of occurrences) {
    const idForm = ID_FORM_RE.exec(occ.code);
    if (idForm) {
      const dead = deadKindOf(store, idForm[1]);
      if (dead) report.deadIdTargets.push({ blockId: id, artifactPath, targetId: idForm[1], kind: dead, linkText: occ.text, field: 'description' });
      continue;
    }
    report.volatile = (report.volatile ?? 0) + 1;
    let resolved: string | null = null;
    try { resolved = resolveOneCode(store, occ.code, basePath, artifactPath, false); } catch { resolved = null; }
    if (!occ.requiresAnchorMatch || resolved !== null) report.nonIdForms.push({ blockId: id, artifactPath, code: occ.code, linkText: occ.text, field: 'description' });
  }
}

/** The visible text of the link written at `position` in `text` (`[text](href)`), or `undefined`. */
function linkTextAt(text: string | undefined, position: number): string | undefined {
  if (!text || !Number.isFinite(position)) return undefined;
  return /^\[([^\]]*)\]\(/.exec(text.slice(position))?.[1];
}

/** `block`'s stored `Link`s whose target names no node (`UnresolvedLinkTarget`). A target is looked
 *  up by its id as stored, so an id that has `#id/…` glued onto it (never a node's id) is found here
 *  even though the code in the text resolves "consistently" to that same non-existent id. */
function unresolvedTargetsOf(store: Db, block: BlockNode, links: Link[], artifactPath: string | null): UnresolvedLinkTarget[] {
  const out: UnresolvedLinkTarget[] = [];
  for (const link of links) {
    const targetId = (link.target as unknown as { id?: string } | undefined)?.id ?? null;
    let exists = false;
    if (targetId) {
      try {
        exists = nodeExists(store, targetId);
      } catch {
        exists = false;
      }
    }
    if (exists) continue;
    const kind: UnresolvedTargetKind = targetId === null ? 'other' : targetId.includes('#id/') ? 'repeated-anchor' : 'id-names-no-node';
    const positions = getProps(link as unknown as HasProps, 'position').map(Number);
    out.push({
      blockId: block.id,
      artifactPath,
      linkId: link.id,
      targetId,
      kind,
      linkText: positions.length > 0 ? linkTextAt(block.text, Math.min(...positions)) : undefined,
    });
  }
  return out;
}

/** Why the node named by `id` is not a live target, or `null` when it is one. The lookup is across every graph. */
function deadKindOf(store: Db, id: string): 'missing' | 'tombstoned' | null {
  try {
    if (!nodeExists(store, id)) return 'missing';
    return (wrap(store, id) as unknown as { tombstonedAt?: unknown }).tombstonedAt ? 'tombstoned' : null;
  } catch {
    return 'missing';
  }
}

/** The findings of a sweep, as a sweep gathers them. */
interface Accumulator {
  totalLiveBlocks: number;
  blocksWithLinkText: number;
  discrepancies: LinkDiscrepancy[];
  unresolvedTargets: UnresolvedLinkTarget[];
  deadIdTargets: DeadIdTarget[];
  nonIdForms: NonIdForm[];
  placeholders: UnreplacedPlaceholder[];
  /** The references of the node in a form other than the id form: what such a reference resolves to depends on the rest of the graph, so the finding it makes can change with a write elsewhere. */
  volatile: number;
  parseMs: number;
  resolveMs: number;
  pathMs: number;
}

function newAccumulator(): Accumulator {
  return { totalLiveBlocks: 0, blocksWithLinkText: 0, discrepancies: [], unresolvedTargets: [], deadIdTargets: [], nonIdForms: [], placeholders: [], volatile: 0, parseMs: 0, resolveMs: 0, pathMs: 0 };
}

/** What a block held at a moment before a write: the text, and the targets of its own `Link`s. */
interface PastBlock {
  text: string | undefined;
  targetIds: ReadonlySet<string>;
  /** The ids this write removed, which were live then: a reference to one of them was not dead yet. */
  removed: ReadonlySet<string>;
}

/**
 * The findings of one live block, put into `acc`: a placeholder, a stored `Link` whose target names no node, and every reference of the text (dead id, form other than the id form, a resolvable code with no `Link`).
 * `past` reads the block as it was before a write (its old text and the targets of its old `Link`s, the ids the write removed counted as live): only the two findings the check of a write reports (`discrepancies`, `deadIdTargets`) are kept.
 * One routine serves the sweep of the whole graph, the sweep of an artifact and the check of a write, so that they cannot differ.
 */
function sweepBlock(store: Db, block: BlockNode, acc: Accumulator, occurrencesOf: (text: string) => LinkOccurrence[], past?: PastBlock): void {
  const debug = !!process.env.APERAS_DEBUG_TIMING;
  let storedLinks: Link[] = [];
  const unresolvedFrom = acc.unresolvedTargets.length;
  if (past === undefined) {
    acc.totalLiveBlocks++;
    if ((block as unknown as { holder?: boolean }).holder === true) {
      acc.placeholders.push({ id: block.id, kind: 'BlockNode', title: block.title || block.id, artifactPath: artifactPathOfBlock(block) });
    }
    storedLinks = linksInOrder(block as unknown as { links?: ApeironNode[] });
    if (storedLinks.length > 0) acc.unresolvedTargets.push(...unresolvedTargetsOf(store, block, storedLinks, artifactPathOfBlock(block)));
  }

  const text = past === undefined ? block.text : past.text;
  if (!text) return;

  const tp0 = debug ? Date.now() : 0;
  const occurrences: LinkOccurrence[] = occurrencesOf(text);
  if (debug) acc.parseMs += Date.now() - tp0;
  if (occurrences.length === 0) return;

  if (past === undefined) acc.blocksWithLinkText++;

  const actualTargetIds = past === undefined ? new Set(storedLinks.map((l) => l.target?.id).filter((tid): tid is string => !!tid)) : past.targetIds;
  const tb0 = debug ? Date.now() : 0;
  const basePath = block.toDisplayPath();
  const artifactPath = artifactPathOfBlock(block);
  if (debug) acc.pathMs += Date.now() - tb0;
  const missingCodes: string[] = [];

  for (const occ of occurrences) {
    const code = occ.code;
    let resolved: string | null = null;
    const tr0 = debug ? Date.now() : 0;
    try {
      resolved = resolveOneCode(store, code, basePath, artifactPath, false);
    } catch {
      resolved = null; // an ambiguity/lookup failure here is "no confident candidate," not a crash
    }
    if (debug) acc.resolveMs += Date.now() - tr0;
    const idForm = ID_FORM_RE.exec(code);
    if (idForm === null && past === undefined) acc.volatile++;
    if (idForm) {
      const dead = past !== undefined && past.removed.has(idForm[1]) ? null : deadKindOf(store, idForm[1]);
      if (dead) acc.deadIdTargets.push({ blockId: block.id, artifactPath, targetId: idForm[1], kind: dead, linkText: occ.text });
    } else if (past === undefined && (!occ.requiresAnchorMatch || resolved !== null)) {
      // An ordinary `#anchor` that names no node is routine; any other reference is stored in the id form and no other.
      acc.nonIdForms.push({ blockId: block.id, artifactPath, code, linkText: occ.text });
    }
    // Only a code that genuinely resolves and is still missing from `.links` counts — see
    // `checkLinkIntegrity`'s own doc comment for why an unresolved code isn't reported here.
    if (resolved && !actualTargetIds.has(resolved)) {
      missingCodes.push(code);
    }
  }

  // A stored `Link` to an id that names no node, whose code the text still holds, is a dead id the text reports (the group of "What `check-links` verifies"): it is said once, there.
  // `unresolvedTargets` keeps the `Link` the text no longer says anything about, and the shapes that are no id form at all.
  if (past === undefined && acc.unresolvedTargets.length > unresolvedFrom) {
    const deadHere = new Set(acc.deadIdTargets.filter((d) => d.blockId === block.id).map((d) => d.targetId));
    if (deadHere.size > 0) {
      const mine = acc.unresolvedTargets.splice(unresolvedFrom);
      acc.unresolvedTargets.push(...mine.filter((u) => u.targetId === null || !deadHere.has(u.targetId)));
    }
  }

  if (missingCodes.length > 0) {
    acc.discrepancies.push({
      blockId: block.id,
      artifactPath,
      blockTitle: block.title || block.id,
      blockText: text.length > 120 ? text.slice(0, 117) + '...' : text,
      textLinkCodes: occurrences.map((o) => o.code),
      missingCodes,
      resolvedLinks: past === undefined ? storedLinks.map((l) => ({ id: l.id, targetId: l.target?.id ?? null })) : [...past.targetIds].map((targetId) => ({ id: '', targetId })),
    });
  }
}

function reportOf(acc: Accumulator): LinkIntegrityReport {
  return {
    totalLiveBlocks: acc.totalLiveBlocks,
    blocksWithLinkText: acc.blocksWithLinkText,
    discrepancies: acc.discrepancies,
    unresolvedTargets: acc.unresolvedTargets,
    deadIdTargets: acc.deadIdTargets,
    nonIdForms: acc.nonIdForms,
    placeholders: acc.placeholders,
  };
}

function sweepBlocks(store: Db, blocks: BlockNode[], occurrencesOf: (text: string) => LinkOccurrence[] = collectLinkCodesFiltered): LinkIntegrityReport {
  const acc = newAccumulator();
  for (const block of blocks) {
    if (block.tombstonedAt) continue;
    sweepBlock(store, block, acc, occurrencesOf);
  }
  if (process.env.APERAS_DEBUG_TIMING) {
    console.error(`[sweepBlocks] blocks=${blocks.length} withLinkText=${acc.blocksWithLinkText} parse=${acc.parseMs}ms path=${acc.pathMs}ms resolve=${acc.resolveMs}ms`);
  }
  return reportOf(acc);
}

export interface RepairLinkIntegrityResult {
  reportBefore: LinkIntegrityReport;
  repairedArtifacts: string[];
  reportAfter: LinkIntegrityReport;
}

/**
 * Re-runs link resolution and dangling ref retries for artifacts containing link integrity
 * discrepancies. `knownReportBefore` lets a caller that already has an up-to-date corpus-wide
 * report (nothing mutated the store since) hand it in instead of paying for an identical sweep a
 * second time — a real, measured cost: `verify.ts`'s own step 19 used to call `checkLinkIntegrity`
 * immediately before this function, which computed the exact same report again as its own
 * `reportBefore`, each full sweep costing whatever a corpus-wide scan costs at that point in the
 * process (which can be substantial — see `checkLinkIntegrity`'s own `APERAS_DEBUG_TIMING` notes).
 *
 * Re-resolves only the blocks the report actually names as discrepant, not every link-bearing
 * block in the affected artifact, and passes those *same named blocks'* own pre-existing wikilink
 * `Link`s (`collectOldWikilinksByBlock` called per block with `recursive: false`, never descending
 * into a named block's children) so a match on target reuses the old `Link`'s id instead of minting
 * a fresh one. Both matter, and both must cover the *identical* set of blocks: without the first, a
 * repair touches every block in the artifact whether or not anything in it was ever wrong; without
 * the second, even a touched block's *other*, already-correct wikilinks would still be reminted,
 * since `resolveBlockLinks` has no old-Link map to reuse from otherwise (`issues/linking.md` —
 * `check-links --repair` re-minted every `Link` id in the affected artifact for exactly this
 * reason). A now-fixed second-order bug lived in that pairing itself: this used to build
 * `oldWikilinksByBlock` by walking the *whole artifact* (`collectOldWikilinksByBlock(artifactNode,
 * ...)`, recursive) while `pendingLinks` stayed scoped to just the named blocks — `resolveBlockLinks`
 * unions the two maps' keys, so every *other* link-bearing block in the artifact got reprocessed
 * with zero pending codes and its real `.links` wiped to empty. Confirmed live: 2 discrepancies
 * became 16 on a single repair of `issues/linking.md`. `collectOldWikilinksByBlock`'s own doc
 * comment carries the general version of this invariant — its `recursive` parameter exists because
 * of this exact incident.
 *
 * `reportAfterOf` gives the report after the repair when the caller keeps one that the repair's own writes have already moved (the link status of the service), instead of a sweep.
 *
 * A stored `Link` whose target names no node (`LinkIntegrityReport.unresolvedTargets`) is reported,
 * never repaired, and repair does nothing destructive to it: only the blocks named in `discrepancies`
 * are re-resolved, a block named only in `unresolvedTargets` is not touched at all, and in a block
 * that is re-resolved, a bad `Link` its text still produces is kept as it is (`findRefusedLinks`
 * leaves a block's already-stored link alone; a *new* bad code is set aside with a warning, `'skip'`,
 * rather than aborting the whole repair). It disappears only when the block's text no longer has it.
 */
export function repairLinkIntegrity(store: Db, knownReportBefore?: LinkIntegrityReport, reportAfterOf?: () => LinkIntegrityReport): RepairLinkIntegrityResult {
  const reportBefore = knownReportBefore ?? checkLinkIntegrity(store);

  const discrepanciesByArtifact = new Map<string, LinkDiscrepancy[]>();
  for (const d of reportBefore.discrepancies) {
    if (!d.artifactPath) continue;
    const list = discrepanciesByArtifact.get(d.artifactPath);
    if (list) list.push(d);
    else discrepanciesByArtifact.set(d.artifactPath, [d]);
  }

  const repairedArtifacts = Array.from(discrepanciesByArtifact.keys());

  for (const artifactPath of repairedArtifacts) {
    const place = graphPathOf(store, artifactPath); // the path as a reference reads it: a thread document has the alias `.threads`
    const artifactId = store.maps.liveAtPath(place.path, { graph: place.graph });
    if (!artifactId) continue;

    // Built from exactly the named discrepant blocks below, non-recursively — never from the whole
    // artifact — so its key population can never exceed `pendingLinks`' own (see this function's
    // own doc comment above).
    const oldWikilinksByBlock = new Map<string, Array<{ id: string; target: string; positions: number[] }>>();
    const pendingLinks: PendingLinkCodes[] = [];
    for (const d of discrepanciesByArtifact.get(artifactPath)!) {
      const block = wrap(store, d.blockId) as unknown as BlockNode;
      collectOldWikilinksByBlock(block, oldWikilinksByBlock, false);
      if (!block.text) continue;
      const codes = collectLinkCodesFromText(block.text);
      if (codes.length > 0) {
        const bareId = block.id.startsWith('BlockNode:') ? block.id.slice('BlockNode:'.length) : block.id;
        pendingLinks.push({ blockId: bareId, codes });
      }
    }

    if (pendingLinks.length > 0) {
      resolveBlockLinks(store, pendingLinks, undefined, oldWikilinksByBlock, artifactId, 'skip');
    }
  }

  // Also trigger retryDanglingRefs across store
  retryDanglingRefs(store);

  const reportAfter = reportAfterOf !== undefined ? reportAfterOf() : checkLinkIntegrity(store);

  return {
    reportBefore,
    repairedArtifacts,
    reportAfter,
  };
}
