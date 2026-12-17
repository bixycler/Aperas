/**
 * The refusal of a path of the projection (`design/skills`: the files under the artifacts folder of a graph are a shadow of the graph, and a command takes an address or a graph path, never a path of the disk). When an operation fails on
 * a path argument and the absolute form of that argument, taken from the caller's directory, lies under the artifacts root of a graph of the project, the failure says which graph the file belongs to and the address that names it.
 * It does not resolve the path and it changes nothing that resolves: it is asked only after an operation has failed on an argument.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path';

/** A graph with a projection: its id, its artifacts root (absolute), and whether it is the threads graph (which the alias `.threads/` also names). */
export interface ProjectionRoot {
  readonly graph: string;
  readonly root: string;
  readonly threads: boolean;
}

/** The part of `path` under `root` ('' for the root itself), or null when it is not under it. */
function under(root: string, path: string): string | null {
  const rel = relative(root, path);
  if (rel === '') return '';
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join('/');
}

/**
 * The refusal for `arg`, or null when `arg` is no file of a projection. `arg` is read from `callerDirectory` (an absolute argument is read as it is); the longest root that holds it wins. A relative argument given from inside the
 * folder of a projection is not refused: there it is a path of that graph as written, and the failure that follows is the graph's own.
 */
export function projectionRefusal(arg: string, callerDirectory: string, roots: readonly ProjectionRoot[]): string | null {
  if (arg === '' || arg.includes('://')) return null;
  const absolute = resolve(callerDirectory, arg);
  let best: { root: ProjectionRoot; rest: string } | null = null;
  for (const root of roots) {
    const rest = under(root.root, absolute);
    if (rest === null || rest === '') continue;
    if (!isAbsolute(arg) && under(root.root, resolve(callerDirectory)) !== null) continue;
    if (best === null || root.root.length > best.root.root.length) best = { root, rest };
  }
  if (best === null) return null;
  const { root, rest } = best;
  return `'${arg}' is a file of the projection of graph ${root.graph}; name it by its address: aperas://${root.graph}/${rest}${root.threads ? ` (or .threads/${rest})` : ''}`;
}
