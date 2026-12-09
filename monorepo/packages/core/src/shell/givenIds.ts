// Ids that ingest keeps (design/core.md, Ids that ingest keeps; planning/core.md, Batch 18, piece 11): the parse reads the id anchor of a block into `givenId` (`astParser.ts`); this is the rule that says which of them the block keeps.
// The shell decides it, since it has the graph: a given id is kept only if no node has that id, or the node is live, of the same type as the block, and in the document that is being ingested (the same artifact, or the same folder for a README). In every other case the block
// gets its new id, the anchor is dropped from the parsed block, and the next projection writes the new one. A kept id is the block's `blockId` from then on, so that the reconcile pairs it with the old block of that id (`reconcile.ts`) and the
// write creates the node under that id when there is none (a mirror rebuilt from its files, a new file that carries anchors).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownTree, type ParsedBlockNode } from '../astParser';
import type { GraphName } from '@aperas/core/apeironNgn/interface';
import { artifactsRootOf, nodeExists, type Db } from './db';
import { nodeKindFromId } from './nodeIds';
import { wrap, type ArtifactNode, type BlockNode } from './node';

/**
 * What a run of ingest knows before it writes anything (the id check of design/core.md, Ids that ingest keeps): the ids that the anchors of the files it will ingest give, each with the first file in path order that gives it, and the parse of
 * each of those files, which the ingest of the file then takes instead of parsing it again. So that two files that give one id are settled by their path and not by the order of the writes, and a link to an id that a later file of the run gives
 * can be told from a link to an id that nothing gives.
 */
export interface IngestRun {
  /** Given id -> the id of the ArtifactNode of the first file in path order whose anchors name it. */
  claims: Map<string, string>;
  /** ArtifactNode id -> the text of its file and the parse of it. */
  parsed: Map<string, { content: string; result: ReturnType<typeof parseMarkdownTree> }>;
}

/** Plans a run over `files` (paths of the artifacts root of `graph`): reads and parses each tracked file that the run will ingest (its hash has moved since its last ingest), in path order, and collects the ids that their anchors name. */
export function planIngestRun(store: Db, graph: GraphName, files: readonly string[]): IngestRun {
  const run: IngestRun = { claims: new Map(), parsed: new Map() };
  for (const path of [...files].sort()) {
    const id = store.maps.liveAtPath(path, { graph, kind: 'ArtifactNode' });
    if (id === undefined) continue;
    const artifact = wrap(store, id) as unknown as ArtifactNode;
    if (artifact.ingestedHash !== undefined && artifact.ingestedHash === artifact.fileHash) continue;
    let content: string;
    try {
      content = readFileSync(join(artifactsRootOf(store, graph), path), 'utf-8');
    } catch {
      continue; // the ingest of the file reports it
    }
    const result = parseMarkdownTree(content);
    run.parsed.set(id, { content, result });
    const walk = (node: ParsedBlockNode): void => {
      for (const block of node.children ?? []) {
        if (block.givenId !== undefined && !run.claims.has(block.givenId)) run.claims.set(block.givenId, id);
        walk(block);
      }
    };
    walk(result.root);
  }
  return run;
}

/** An id anchor that no rule kept: the block got a new id. `reason` says which rule. */
export interface DroppedGivenId {
  id: string;
  reason: string;
  /** The block that carried the anchor. */
  type: string;
  title: string;
}

/** Whether the live node `id` is `ownerId` or lies under it, by the chain of its parents. */
function liesUnder(store: Db, id: string, ownerId: string): boolean {
  const seen = new Set<string>();
  let current: string | undefined = id;
  while (current !== undefined && !seen.has(current)) {
    if (current === ownerId) return true;
    seen.add(current);
    const kind = nodeKindFromId(current);
    if (kind !== 'BlockNode' && kind !== 'ArtifactNode' && kind !== 'FolderNode') return false;
    current = (wrap(store, current) as unknown as BlockNode).parent?.id;
  }
  return false;
}

/**
 * Decides, for every block of `root` that carries a given id (in document order, so the first of two blocks that carry one anchor keeps it), whether it keeps it, and applies the answer in place: a kept id becomes the block's `blockId` (and its
 * title, when that was only the mirror of the scratch id); a dropped one is removed from the block and reported. `ownerId` is the document that is ingested (`ArtifactNode:…` or `FolderNode:…`). Nothing is written to the store.
 */
export function resolveGivenIds(store: Db, root: ParsedBlockNode, ownerId: string, run?: IngestRun): DroppedGivenId[] {
  const dropped: DroppedGivenId[] = [];
  const taken = new Set<string>();
  const walk = (node: ParsedBlockNode): void => {
    for (const block of node.children ?? []) {
      const id = block.givenId;
      if (id !== undefined) {
        const reason = refusalOf(store, id, ownerId, taken, run, block.type);
        if (reason === null) {
          taken.add(id);
          const key = id.slice(id.indexOf(':') + 1);
          if (block.title === block.blockId) block.title = key;
          block.blockId = key;
        } else {
          delete block.givenId;
          dropped.push({ id, reason, type: block.type, title: block.title });
        }
      }
      walk(block);
    }
  };
  walk(root);
  return dropped;
}

const bareSlug = (title: string | undefined): string => (title ?? '').replace(/^#+\s*/, '').toLowerCase().replace(/[^a-z0-9]/g, '-');

/** The live placeholders of a document that are headings, by the path of their slugs (the chain of the headings above them, each without its marks), as a link path of the form `doc.md/Title/Section` made them: slug path -> the key of the first. */
export function placeholderHeadings(document: { treeChildren: Array<{ id: string }> }, store: Db): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (node: { treeChildren: Array<{ id: string }> }, path: string): void => {
    for (const child of node.treeChildren) {
      if (nodeKindFromId(child.id) !== 'BlockNode') continue;
      const block = wrap(store, child.id) as unknown as BlockNode;
      const here = block.type === 'heading' ? `${path}/${bareSlug(block.title as string | undefined)}` : path;
      if (block.holder && block.type === 'heading' && !found.has(here)) found.set(here, child.id.slice(child.id.indexOf(':') + 1));
      walk(block as unknown as { treeChildren: Array<{ id: string }> }, here);
    }
  };
  walk(document, '');
  return found;
}

/**
 * The takeover of a placeholder (design/core.md, A placeholder document): a heading of the fresh parse whose slug path is the one of a live placeholder heading of the document is given the placeholder's id, so that a stored
 * `aperas://id/<ID>` to it stays valid and no orphan placeholder is left behind. The id goes the way a kept anchor's goes (`blockId` and `givenId`), so the reconcile pairs the two. A heading that already keeps an id of its own does not take one,
 * and a placeholder is taken once. Returns how many it took. A placeholder that no heading matched is kept as it is.
 */
export function takeOverPlaceholders(root: ParsedBlockNode, placeholders: ReadonlyMap<string, string>): number {
  const used = new Set<string>();
  const keep = (node: ParsedBlockNode): void => {
    for (const b of node.children ?? []) {
      if (b.givenId !== undefined) used.add(b.blockId);
      keep(b);
    }
  };
  keep(root);
  let taken = 0;
  const walk = (node: ParsedBlockNode, path: string): void => {
    for (const b of node.children ?? []) {
      let here = path;
      if (b.type === 'heading') {
        here = `${path}/${bareSlug(b.title)}`;
        const key = placeholders.get(here);
        if (b.givenId === undefined && key !== undefined && !used.has(key)) {
          used.add(key);
          b.blockId = key;
          b.givenId = `BlockNode:${key}`;
          taken++;
        }
      }
      walk(b, here);
    }
  };
  walk(root, '');
  return taken;
}

/** Why the block may not keep `id`, or `null` when it may. */
function refusalOf(store: Db, id: string, ownerId: string, taken: ReadonlySet<string>, run: IngestRun | undefined, type: string): string | null {
  if (nodeKindFromId(id) !== 'BlockNode') return `it names a ${nodeKindFromId(id)}, and only a block takes an id from an anchor`;
  if (taken.has(id)) return 'an earlier block of the same document carries the same anchor';
  const claimant = run?.claims.get(id);
  if (claimant !== undefined && claimant !== ownerId) return 'an earlier file of the same run carries the same anchor';
  if (!nodeExists(store, id)) return null;
  if ((wrap(store, id) as unknown as BlockNode).tombstonedAt !== undefined) return 'it names a node that is removed, and the id of a removed node is never reused';
  if (!liesUnder(store, id, ownerId)) return 'it names a node of another document';
  const liveType = (wrap(store, id) as unknown as BlockNode).type as string | undefined;
  if (liveType !== undefined && liveType !== type) return `it names a live ${liveType}, and a block of another type (${type}) does not take its id: a block is not retyped by an anchor`;
  return null;
}
