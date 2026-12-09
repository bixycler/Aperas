// The steps of `aperas migrate` (planning/core.md, piece 9 of Batch 18), in the order the command runs them, each over the engine of a mirror that was loaded with `rawTransform` (the stored `path` taken out of every document and kept in a map):
//   1. `markRoots`: the folder whose stored path is `.` gets the marker `root`, where a graph has none marked (the layout script `mark-graph-roots.py` did it for the real graphs; a mirror that skipped it is marked here);
//   2. `convertAllLinks`: the stored text of every live block, and the `text` and `description` of every live artifact and folder, goes to the stored form `[title](aperas://id/<ID>)` with no placeholder made, the title of a list item or paragraph follows its
//      text, and the `Link` records are made again from the converted text with the old ones given to `resolveBlockLinks`, so that every `Link` keeps its id and the offsets are read from the text and never trusted;
//   3. `setFormerParents`: a tombstoned artifact or folder gets `formerParent` where its stored path says where it stood;
//   4. `reportParentless` and `reportPathDifferences`: what no path can be derived for, and what a derived path says other than the stored one (reported, never changed).
// The drop of the stored `path` is the transform itself: nothing written back holds it. The stamp of the stored shape is the last step and is the runner's (`run.ts`).
// The files of this directory are the steps: a change to one needs `STORED_SHAPE` raised (`tests/migrate/stepsHash.test.ts`).
import { dirname } from 'node:path/posix';
import type { Id } from '@aperas/core/apeironNgn/interface';
import { collectLinkCodesFromText, extractLangFromFrontmatter, findLeadInSpliceOffset, type DocLang, type LinkOccurrence } from '../../astParser';
import { convertLinks } from '../../linkConvert';
import { getProp, type HasProps } from '../../props';
import { aliasedPath } from '../address';
import { artifactPathOfBlock, derivedPathOrNull, graphLinkEnvironment, resolveBlockLinks } from '../artifacts';
import { graphOfId, type Db } from '../db';
import { tryDerivePath } from '../derivedPath';
import { collectOldWikilinksByBlock, wrap } from '../node';
import type { ArtifactNode, BlockNode, FolderNode, Link } from '../node';
import type { DocumentOrigin } from '../mirrorLoad';

/** The stored `path` of each artifact and folder the transform took out, by id. */
export type StoredPaths = Map<Id, string>;

/** The transform of the one raw read of `aperas migrate` (`LoadOptions.transform`): an artifact or a folder gives its `path` to `into` and is built without it; every other document is as it is. */
export function rawTransform(into: StoredPaths): (doc: Record<string, unknown>, origin: DocumentOrigin) => Record<string, unknown> {
  return (doc) => {
    if ((doc['@type'] !== 'ArtifactNode' && doc['@type'] !== 'FolderNode') || typeof doc.path !== 'string') return doc;
    into.set(doc['@id'] as string, doc.path);
    const { path: _dropped, ...rest } = doc;
    return rest;
  };
}

const isLive = (db: Db, graph: string, id: Id): boolean => {
  const marker = db.engine.schema.roles.tombstone;
  return marker === undefined || db.engine.first(graph, id, marker) === undefined;
};

/** The graphs whose documents have paths and text: every graph of the mapping but the views graph. */
const contentGraphs = (db: Db): string[] => db.graphs.filter((g) => g !== db.viewsGraph);

export interface RootsReport { marked: Array<{ graph: string; id: Id }>; graphsWithoutRoot: string[] }

export function markRoots(db: Db, stored: StoredPaths): RootsReport {
  const marked: RootsReport['marked'] = [];
  const without: string[] = [];
  for (const graph of contentGraphs(db)) {
    const folders = db.engine.idsOfKind(graph, 'FolderNode').filter((id) => isLive(db, graph, id));
    if (folders.some((id) => db.engine.first(graph, id, 'root') === true)) continue;
    const candidates = folders.filter((id) => stored.get(id) === '.');
    if (candidates.length === 1) {
      (wrap(db, candidates[0]!) as unknown as FolderNode).root = true;
      marked.push({ graph, id: candidates[0]! });
    } else if (folders.length > 0 || db.engine.idsOfKind(graph, 'ArtifactNode').length > 0) without.push(graph);
  }
  if (marked.length > 0) db.maps.rebuild();
  return { marked, graphsWithoutRoot: without };
}

export interface LinksReport {
  /** The live blocks, artifacts and folders whose text or description changed. */
  textsChanged: number;
  descriptionsChanged: number;
  titlesRederived: number;
  /** The internal references the conversion left as written, with where they stand. */
  unresolved: Array<{ owner: Id; code: string }>;
  /** Owners with a `Link` and no stored-form reference in their text: their `Link` records are left as they were. */
  linksWithoutReference: Id[];
  /** The `Link` records (owner, link id, target) before and after: every id and target of the first is expected in the second. */
  lost: string[];
  gained: string[];
  /** The links whose target stands in another graph than the owner. */
  crossGraph: Array<{ owner: Id; target: Id; from: string; to: string }>;
}

/** Every `Link` of every owner as `owner|linkId|target`. */
export function linkSnapshot(db: Db): string[] {
  const out: string[] = [];
  for (const graph of contentGraphs(db)) {
    for (const kind of ['BlockNode', 'ArtifactNode', 'FolderNode']) {
      for (const id of db.engine.idsOfKind(graph, kind)) {
        const links = ((wrap(db, id) as unknown as { links?: Link[] }).links ?? []).filter((l) => l.target);
        for (const l of links) out.push(`${id}|${l.id}|${l.target!.id}`);
      }
    }
  }
  return out.sort();
}

function convertOne(db: Db, text: string, artifactPath: string | null, basePath: string | null, owner: Id, report: LinksReport): { text: string; codes: LinkOccurrence[] } {
  const { resolve, titleOf } = graphLinkEnvironment(db, false);
  const result = convertLinks(text, { basePath, artifactPath }, resolve, titleOf);
  for (const u of result.unresolved) report.unresolved.push({ owner, code: u.code });
  const unresolvedCodes = new Set(result.unresolved.map((u) => u.code));
  // Only the stored form is given to `resolveBlockLinks`: a reference left as written makes no `Link` and no placeholder.
  const codes = collectLinkCodesFromText(result.text).filter((c) => c.code.startsWith('aperas://id/') && !unresolvedCodes.has(c.code));
  return { text: result.text, codes };
}

function relink(db: Db, owner: Id, codes: LinkOccurrence[], report: LinksReport): void {
  const node = wrap(db, owner) as unknown as { key: string; links?: Link[] };
  const old = new Map<string, Array<{ id: string; target: string; positions: number[] }>>();
  collectOldWikilinksByBlock(node as never, old, false);
  if (codes.length === 0) {
    if (old.size > 0) report.linksWithoutReference.push(owner);
    return;
  }
  resolveBlockLinks(db, [{ blockId: node.key, codes }], new Map(), old, undefined, 'skip');
}

export function convertAllLinks(db: Db): LinksReport {
  const report: LinksReport = { textsChanged: 0, descriptionsChanged: 0, titlesRederived: 0, unresolved: [], linksWithoutReference: [], lost: [], gained: [], crossGraph: [] };
  const before = linkSnapshot(db);
  for (const graph of contentGraphs(db)) {
    // artifacts and folders: `text` and the `description` prop
    for (const kind of ['ArtifactNode', 'FolderNode'] as const) {
      for (const id of db.engine.idsOfKind(graph, kind)) {
        if (!isLive(db, graph, id) || db.engine.record(graph, id) === undefined) continue;
        const node = wrap(db, id) as unknown as ArtifactNode & FolderNode & { text?: string };
        const own = derivedPathOrNull(db, id);
        const place = own === null ? null : aliasedPath(db, graph, own);
        let codes: LinkOccurrence[] = [];
        const description = getProp(node as unknown as HasProps, 'description');
        if (typeof node.text === 'string' && node.text !== '') {
          const done = convertOne(db, node.text, place, place, id, report);
          if (done.text !== node.text) { node.text = done.text; report.textsChanged++; }
        }
        if (description !== undefined && description !== '') {
          const done = convertOne(db, description, place, place, id, report);
          if (done.text !== description) {
            // an entry of `props` that carries an id is the node itself, and an assignment of `props` keeps it as it is: the value is written on the prop node
            const prop = (node.props as unknown as Array<{ key: string; value: string }>).find((p) => p.key === 'description')!;
            prop.value = done.text;
            report.descriptionsChanged++;
          }
          codes = done.codes;
        } // the `Link` records of an artifact or a folder are those of its `description` (ingest makes no others): the references of its `text` are converted and make none
        relink(db, id, codes, report);
      }
    }
    // blocks
    for (const id of db.engine.idsOfKind(graph, 'BlockNode')) {
      if (!isLive(db, graph, id) || db.engine.record(graph, id) === undefined) continue;
      const block = wrap(db, id) as unknown as BlockNode;
      const text = block.text;
      if (typeof text !== 'string' || text === '') continue;
      const artifactPath = artifactPathOfBlock(block);
      const done = convertOne(db, text, artifactPath, block.toDisplayPath(), id, report);
      if (done.text !== text) {
        block.text = done.text;
        report.textsChanged++;
        if (block.type === 'paragraph' || block.type === 'listItem') {
          const lang = langOfBlock(db, block);
          const offset = findLeadInSpliceOffset(done.text.trim(), lang);
          if (offset !== null) {
            const title = done.text.trim().slice(0, offset).trim();
            if (title.length > 0 && title !== block.title) { block.title = title; report.titlesRederived++; }
          }
        }
      }
      relink(db, id, done.codes, report);
    }
  }
  const after = linkSnapshot(db);
  const was = new Set(before);
  const is = new Set(after);
  report.lost = before.filter((l) => !is.has(l));
  report.gained = after.filter((l) => !was.has(l));
  for (const entry of after) {
    const [owner, , target] = entry.split('|') as [string, string, string];
    const from = graphOfId(db, owner);
    const to = graphOfId(db, target);
    if (from !== undefined && to !== undefined && from !== to) report.crossGraph.push({ owner, target, from, to });
  }
  return report;
}

function langOfBlock(db: Db, block: BlockNode): DocLang {
  let at: { parent?: unknown; id: string } | undefined = block as unknown as { parent?: unknown; id: string };
  while (at !== undefined && !at.id.startsWith('ArtifactNode:')) at = at.parent as typeof at;
  if (at === undefined) return 'en';
  return extractLangFromFrontmatter(getProp(wrap(db, at.id) as unknown as HasProps, 'frontmatter'));
}

export interface FormerParentReport { set: Id[]; underivable: Id[] }

/** A tombstoned artifact or folder with no `formerParent` gets the live folder whose derived path is the directory of its stored path. A tombstone of a block has lost its parent already and is not touched. */
export function setFormerParents(db: Db, stored: StoredPaths): FormerParentReport {
  const set: Id[] = [];
  const underivable: Id[] = [];
  const marker = db.engine.schema.roles.tombstone;
  if (marker === undefined) return { set, underivable };
  for (const graph of contentGraphs(db)) {
    for (const kind of ['ArtifactNode', 'FolderNode'] as const) {
      for (const id of db.engine.idsOfKind(graph, kind)) {
        if (db.engine.record(graph, id) === undefined || isLive(db, graph, id)) continue;
        if (db.engine.first(graph, id, 'formerParent') !== undefined || db.engine.first(graph, id, 'parent') !== undefined) continue;
        const path = stored.get(id);
        const folder = path === undefined || path === '.' ? undefined : db.maps.liveAtPath(dirname(path), { graph, kind: 'FolderNode' });
        if (folder === undefined) { underivable.push(id); continue; }
        (wrap(db, id) as unknown as { formerParent?: string }).formerParent = folder;
        set.push(id);
      }
    }
  }
  return { set, underivable };
}

export function reportParentless(db: Db, stored: StoredPaths): Array<{ id: Id; graph: string; title: string; storedPath: string | null; why: string }> {
  const out: Array<{ id: Id; graph: string; title: string; storedPath: string | null; why: string }> = [];
  for (const graph of contentGraphs(db)) {
    for (const kind of ['ArtifactNode', 'FolderNode']) {
      for (const id of db.engine.idsOfKind(graph, kind)) {
        if (db.engine.record(graph, id) === undefined || !isLive(db, graph, id)) continue;
        const found = tryDerivePath(db, graph, id);
        if ('why' in found) out.push({ id, graph, title: String(db.engine.first(graph, id, 'title') ?? ''), storedPath: stored.get(id) ?? null, why: found.why });
      }
    }
  }
  return out;
}

export function reportPathDifferences(db: Db, stored: StoredPaths): Array<{ id: Id; stored: string; derived: string }> {
  const out: Array<{ id: Id; stored: string; derived: string }> = [];
  for (const [id, path] of stored) {
    const graph = graphOfId(db, id);
    if (graph === undefined || !isLive(db, graph, id)) continue;
    const found = tryDerivePath(db, graph, id);
    if ('path' in found && found.path !== path) out.push({ id, stored: path, derived: found.path });
  }
  return out;
}

