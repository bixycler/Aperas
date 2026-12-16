// The destinations of the links of a projection (design/linking.md: The projection): where each stored reference `aperas://id/<ID>` of a projected file points, from the current place of its target.
// The path is relative to the projected file, built from the parent chain of the target as it is now: `<relative path>#id/<ID>` for a block, `<relative path>` for a document or a folder, `#id/<ID>` for a block of the same file.
// A node of the default graph and of the threads graph are in one namespace of display paths (the threads graph with the alias `.threads`, the one the ingest reads a relative path in), except that a link of the default graph to the threads graph is `../<graph id>/…` (`threads.<projectId>`); a node of another content mirror is `../<graph id>/…`,
// the other graph's id as a directory beside this one. A target that has no place (no node, no document or folder above it) has no destination and stays in the stored form.
import { canonicalArtifactPathToRelative } from '../leadingPart';
import { nodeKindFromId } from './nodeIds';
import { aliasedPath } from './address';
import { graphOfId, inSharedNamespace, nodeExists, type Db } from './db';
import { wrap, type TreeNode } from './node';
import { tryDerivePath } from './derivedPath';

/** The destination of the link to `id`, or `null` when the reference stays as stored. */
export type LinkDestinations = (id: string) => string | null;

/** The file a document or a folder is projected to, as the path of its graph (a folder's README), and the graph. */
function fileOf(store: Db, id: string): { graph: string; path: string; isFolder: boolean } | null {
  const kind = nodeKindFromId(id);
  const graph = graphOfId(store, id);
  if (graph === undefined || (kind !== 'ArtifactNode' && kind !== 'FolderNode')) return null;
  const found = tryDerivePath(store, graph, id);
  if (!('path' in found)) return null;
  return { graph, path: found.path, isFolder: kind === 'FolderNode' };
}

/** The document or folder that holds the block `id` (or is it), by the parent chain. */
function ownerOf(store: Db, id: string): string | null {
  let current: TreeNode | undefined = wrap(store, id) as unknown as TreeNode;
  while (current) {
    const kind = nodeKindFromId(current.id);
    if (kind === 'ArtifactNode' || kind === 'FolderNode') return current.id;
    if (kind !== 'BlockNode') return null;
    current = (current as unknown as { parent?: TreeNode }).parent;
  }
  return null;
}

/** A path of a graph as the shared namespace and a graph key (the default graph's id for the shared namespace) read it. */
function place(store: Db, graph: string, path: string, from: string): { key: string; display: string } {
  if (!inSharedNamespace(store, graph)) return { key: graph, display: path };
  // A link of the default graph to the threads graph is `../<graph id>/…`, the graph's id as a directory (its root folder `<graph id>`); everywhere else the threads graph is in the namespace with the alias `.threads`.
  if (graph === store.threadsGraph && from !== store.threadsGraph) return { key: store.defaultGraph, display: path === '.' ? graph : `${graph}/${path}` };
  return { key: store.defaultGraph, display: aliasedPath(store, graph, path) };
}

/** The path of a folder's README, or of the folder itself when `readme` is false; `.` is the root folder. */
function fileDisplay(display: string, isFolder: boolean, readme: boolean): string {
  if (!isFolder || !readme) return display;
  return display === '.' ? 'README.md' : `${display}/README.md`;
}

/**
 * The destinations for the file that `current` (a document, or a folder with its README) is projected to.
 * For a link to a block of the same file the path is empty (`#id/<ID>`); for a block of another file, the file's relative path and `#id/<ID>`; for a document, that path; for a folder, the path of its directory.
 */
export function linkDestinationsFrom(store: Db, currentId: string): LinkDestinations {
  const current = fileOf(store, currentId);
  if (current === null) return () => null;
  const here = place(store, current.graph, current.path, current.graph);
  const hereFile = fileDisplay(here.display, current.isFolder, true);
  return (id: string): string | null => {
    if (!nodeExists(store, id)) return null;
    const kind = nodeKindFromId(id);
    const ownerId = ownerOf(store, id);
    if (ownerId === null) return null;
    if (kind === 'BlockNode' && ownerId === currentId) return `#id/${id}`;
    const owner = fileOf(store, ownerId);
    if (owner === null) return null;
    const there = place(store, owner.graph, owner.path, current.graph);
    // A block is in the file of its owner (a folder's README); a folder as a link target is its directory.
    const targetPath = fileDisplay(there.display, owner.isFolder, kind === 'BlockNode');
    let relative: string;
    if (there.key === here.key) {
      if (targetPath === '.') relative = hereFile.includes('/') ? hereFile.split('/').slice(0, -1).map(() => '..').join('/') : '.';
      else relative = canonicalArtifactPathToRelative(hereFile, targetPath);
    } else {
      relative = canonicalArtifactPathToRelative(`${here.key}/${hereFile}`, `${there.key}/${targetPath === '.' ? '' : targetPath}`.replace(/\/$/, ''));
    }
    // From a file at the root of the namespace the directory of the threads graph is below it, and a link that does not start with a dot is not read as one (`./threads.<projectId>/…`).
    if (owner.graph === store.threadsGraph && current.graph !== store.threadsGraph && !relative.startsWith('.')) relative = `./${relative}`;
    return kind === 'BlockNode' ? `${relative}#id/${id}` : relative;
  };
}
