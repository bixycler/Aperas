// The derived path (planning/core.md, Batch 16 piece 1; design/core.md, "Deriving the path", "The path is derived from the parent chain", "A path that cannot be derived"):
// the shell gives the path of a live artifact or folder from its parent chain and its titles, over the engine's reads of `parent` and `title`, and stores it nowhere.
//   - The root folder of a graph is the folder that carries the marker `root` (`true`); it is not found by lacking a parent. Its path is `.`, whatever its title.
//   - The path of any other node is the chain of the titles from the child of the root down to the node, joined by `/`.
//   - A node whose parent chain does not reach a marked root is refused with "path undeterminable: no parent": a node with no parent (`concepts.md`), a parent that has no record
//     (a ghost named only by `children`), a parentless folder that is not marked (a holder, a ghost), a node with no title, and a chain that loops.
// A node stores no `path` (piece 7 of Batch 16 removed the field): a mirror that still carries one is refused at the load, which names `aperas migrate`, and the readers of resolution, projection and link integrity use the derivation.
import type { GraphName, Id } from '@aperas/core/apeironNgn/interface';
import type { Db } from './db';

export const ROOT_FIELD = 'root';
export const NO_PARENT = 'path undeterminable: no parent';

/** Whether the folder is the marked root of its graph. */
export function isRootFolder(db: Pick<Db, 'engine'>, graph: GraphName, id: Id): boolean {
  return db.engine.first(graph, id, ROOT_FIELD) === true;
}

/** The walk of the derivation: the path, or why there is none. With `former`, a tombstone goes on through `formerParent` (design/core.md, "A removed node leaves its container"), as `toPath()` does for a block. */
export function tryDerivePath(db: Pick<Db, 'engine'>, graph: GraphName, id: Id, former = false): { path: string } | { why: string } {
  const { engine } = db;
  const marker = engine.schema.roles.tombstone;
  const formerField = engine.schema.roles.formerContainer;
  const titles: string[] = [];
  const seen = new Set<Id>();
  let at: Id = id;
  for (;;) {
    if (seen.has(at)) return { why: 'the parent chain loops' };
    seen.add(at);
    const record = engine.record(graph, at);
    if (record === undefined) return { why: `${at} has no record` };
    if (record.kind !== 'ArtifactNode' && record.kind !== 'FolderNode') return { why: `${at} is not an artifact or a folder` };
    if (record.kind === 'FolderNode' && isRootFolder(db, graph, at)) return { path: titles.length === 0 ? '.' : titles.reverse().join('/') };
    const title = engine.first(graph, at, 'title');
    if (typeof title !== 'string' || title === '') return { why: `${at} has no title` };
    titles.push(title);
    let parent = engine.first(graph, at, 'parent');
    if (typeof parent !== 'string' && former && marker !== undefined && formerField !== undefined && record.fields.some((f) => f.name === marker && f.values.length > 0)) parent = engine.first(graph, at, formerField);
    if (typeof parent !== 'string') return { why: `${at} has no parent` };
    at = parent;
  }
}

/** The path of a live artifact or folder, from its parent chain; throws "path undeterminable: no parent" when the chain does not reach the root. */
export function derivePath(db: Pick<Db, 'engine'>, graph: GraphName, id: Id): string {
  const found = tryDerivePath(db, graph, id);
  if ('why' in found) throw new Error(`${NO_PARENT} (${id}: ${found.why})`);
  return found.path;
}

/** `derivePath` for a node named by its id alone: its graph is the one that holds it; throws "path undeterminable: no parent" for a node of no graph too. */
export function derivePathOfId(db: Pick<Db, 'engine'>, id: Id): string {
  const graph = db.engine.graphOf(id);
  if (graph === undefined) throw new Error(`${NO_PARENT} (${id}: no graph holds it)`);
  return derivePath(db, graph, id);
}

/** `derivePathOfId` for a reader that has a fallback: `null` where the path cannot be derived. */
export function derivePathOfIdOrNull(db: Pick<Db, 'engine'>, id: Id): string | null {
  const graph = db.engine.graphOf(id);
  if (graph === undefined) return null;
  const found = tryDerivePath(db, graph, id);
  return 'path' in found ? found.path : null;
}

/** The path of an artifact or folder that may be a tombstone: through `formerParent` and the kept titles, and `null` where the chain breaks (a pruned ancestor, a node removed before the field was written). */
export function deriveFormerPath(db: Pick<Db, 'engine'>, graph: GraphName, id: Id): string | null {
  const found = tryDerivePath(db, graph, id, true);
  return 'path' in found ? found.path : null;
}
