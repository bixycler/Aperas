// The derived path of an artifact or a folder, by a walk written apart from the shell's own (`derivedPath.ts`), for the model tests to scan with (planning/core.md, Batch 16 piece 3):
// the titles from the child of the folder marked `root` down to the node, `.` for the root, found through the `children` list that holds each node; `undefined` where the chain does not reach a marked root
// (a node with no holder, with no record, with no title, a holder that is not an artifact or a folder, a chain that loops, more than one holder).
import type { Engine, Id } from '@aperas/core/apeironNgn/interface';

const PATH_KINDS = ['ArtifactNode', 'FolderNode'];

export function derivedPathOf(x: Pick<Engine, 'record' | 'subjectsOf'>, graph: string, id: Id): string | undefined {
  const titles: string[] = [];
  const seen = new Set<Id>();
  for (let at = id; ; ) {
    if (seen.has(at)) return undefined;
    seen.add(at);
    const record = x.record(graph, at);
    if (record === undefined || !PATH_KINDS.includes(record.kind)) return undefined;
    const field = (name: string): unknown => record.fields.find((f) => f.name === name)?.values[0];
    if (record.kind === 'FolderNode' && field('root') === true) return titles.length === 0 ? '.' : titles.reverse().join('/');
    const title = field('title');
    if (typeof title !== 'string' || title === '') return undefined;
    titles.push(title);
    const holders = x.subjectsOf(graph, 'children', at);
    if (holders.length !== 1) return undefined;
    at = holders[0]!;
  }
}
