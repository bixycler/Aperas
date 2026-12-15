// The text of the commands that print what a result of the service says, for the tests that read it: `runTree`, `runResolve` and `runInsert` answer data (the service's results), and the Node CLI builds its lines from it with
// the functions of its own modules (`treeLines`, `resolveLines`, `insertLines`). These wrappers run the operation and build the lines the way the CLI does, so that a test of what the command prints reads the same lines the command prints.
import type { Db } from '@aperas/core/shell/db';
import { runInsert, insertLines, insertLinksLine } from '../../kgInsert';
import { runResolve, resolveLines } from '../../kgResolve';
import { runTree, treeLines } from '../../kgTree';
import { runUnfold, unfoldLines } from '../../kgUnfold';
import type { TreeView } from '@aperas/core/shell/node';

type InsertReq = Parameters<typeof runInsert>[1];
type ResolveReq = Parameters<typeof runResolve>[1];
type TreeReq = Parameters<typeof runTree>[1];

/** `runInsert`, with the lines of `aperas insert` and the counts of its links (`linkResolution`) of what it created. */
export function runInsertText(store: Db, req: InsertReq): { lines: string[]; linkResolution?: Extract<ReturnType<typeof runInsert>, { mode: 'created' }>['linkResolution']; linksLine: string | null } {
  const result = runInsert(store, req);
  return { lines: insertLines(result), linkResolution: result.mode === 'created' ? result.linkResolution : undefined, linksLine: insertLinksLine(result) };
}

/** `runResolve`, with the lines of `aperas resolve`: a path that names no node is the error the command ends in. */
export function runResolveText(store: Db, req: ResolveReq): { lines: string[] } {
  return { lines: resolveLines(runResolve(store, req)) };
}

/** `runTree`, with the lines of `aperas tree`. */
export function runTreeText(store: Db, req: TreeReq): string[] {
  return treeLines(runTree(store, req));
}

/** `runUnfold`, with the lines of `aperas unfold`. */
export function runUnfoldText(store: Db, pathArg: string, view: TreeView | null, showTombstoned = false): string[] {
  return unfoldLines(runUnfold(store, pathArg, view, showTombstoned));
}
