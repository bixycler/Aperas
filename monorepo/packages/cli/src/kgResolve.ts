/**
 * `kg:resolve` — the full deep-path grammar, `--create-holder` included, via the shared ApeironNgn
 * service (Aperas-apeironngn-design.md §4 rollout step 5). Plain mode reuses `resolve.ts`'s
 * read-only resolver; `--create-holder` uses `resolveCreate.ts`'s write-extended one.
 */

import type { Db } from '@aperas/core/shell/db';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { resolveDeepPathDetail } from '@aperas/core/shell/resolveCreate';
import { wrap, type TreeNode } from '@aperas/core/shell/node';
import { displayLabel } from '@aperas/core/shell/tree';
import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';

/** One path of a plain `resolve`, answered: the node it names, or the refusal that says why it names none. */
export type ResolvedPath =
  | { id: string; label: string; title: string; path?: string; created?: boolean }
  | { input: string; refusal: string };

/** The service's `resolve`: `nodes`, one entry for each path asked (plain mode, where a path that names no node is an entry with its `refusal` and the paths after it are still resolved) or for each hop of the chain (`--create-holder`, where each
 *  entry says whether the call `created` the holder or found it, and a path that fails is an error of the call, as a write's refusal is). */
export interface ResolveResult { nodes: ResolvedPath[] }

function resolvePlain(store: Db, paths: string[], base?: string): ResolveResult {
  const nodes: ResolvedPath[] = [];
  for (const pathArg of paths) {
    let id: string | null;
    try {
      id = resolveDeepPath(store, pathArg, { base });
    } catch (err: any) {
      nodes.push({ input: pathArg, refusal: `'${pathArg}': ${err.message || err}` });
      continue;
    }
    if (!id) {
      nodes.push({ input: pathArg, refusal: `'${pathArg}' isn't a tracked artifact/folder path, deep path, bare node code, or full node id.` });
      continue;
    }
    const node = wrap(store, id) as unknown as TreeNode;
    const path = typeof node.toDisplayPath === 'function' ? node.toDisplayPath() : null;
    nodes.push({ id, label: displayLabel(id, node), title: (node.title as string) ?? '', ...(path !== null ? { path } : {}) });
  }
  return { nodes };
}

function resolveCreateHolder(store: Db, pathArg: string, base: string | undefined, titles: string[]): ResolveResult {
  let detail;
  try {
    detail = resolveDeepPathDetail(store, pathArg, { base, createHolder: true, titles });
  } catch (err: any) {
    throw new Error(`'${pathArg}': ${err.message || err}`);
  }
  if (!detail) throw new Error(`'${pathArg}' isn't a tracked artifact/folder path, deep path, bare node code, or full node id.`);
  return { nodes: detail.trace.map((entry) => ({ id: entry.id, label: entry.kind, title: entry.title, created: entry.created })) };
}

export function runResolve(store: Db, req: { paths: string[]; base?: string; createHolder: boolean; titles?: string[] }): ResolveResult {
  if (req.createHolder) return store.write.guard(() => resolveCreateHolder(store, req.paths[0], req.base, req.titles ?? []));
  return resolvePlain(store, req.paths, req.base);
}

/** The lines of `aperas resolve` for a result of `runResolve`. A path that named no node ends the command with its refusal, the first one, and prints nothing, as a plain resolve always did. */
export function resolveLines(result: ResolveResult): string[] {
  const lines: string[] = [];
  for (const entry of result.nodes) {
    if ('refusal' in entry) throw new Error(entry.refusal);
    lines.push(entry.created !== undefined
      ? `aperas://id/${entry.id}  [${entry.label}]  ${entry.title}  ${entry.created ? '(created holder)' : '(existing)'}`
      : `aperas://id/${entry.id}  [${entry.label}]  ${entry.title}`);
  }
  return lines;
}

export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: 'Resolve one or more deep paths to node ids.',
      usage: [
        'aperas resolve [--base <path>] <path> [<path>...]',
        'aperas resolve [--base <path>] --create-holder <path> --titles <title> [<title>...]',
      ],
      args: [
        { name: '<path>', description: 'Deep path(s) to resolve. With --create-holder, exactly one.' },
      ],
      flags: [
        { name: '--base <path>', description: 'Base path deep-path resolution is relative to. Defaults to the artifacts root.' },
        { name: '--create-holder', description: "Create a holder node chain along <path> instead of failing when a segment doesn't exist yet." },
        { name: '--titles <title>...', description: "Titles for each newly created Block-tier (heading) segment, in order — one per segment past the filename, only with --create-holder. Each must be the full markdown heading line, '#' prefix included (e.g. '### 1.2.3'), not just the heading text; a bare title without '#' will not render as a heading later." },
        { name: '--flush', description: 'Force an immediate sync to disk after this call, instead of waiting for the normal flush timer.' },
        { name: '--reload', description: 'Reload the store from disk first, in case something else (e.g. a git pull) changed it since the service started.' },
      ],
    });
    return;
  }
  const flush = rawArgs.includes('--flush');
  const reload = rawArgs.includes('--reload');
  const paths = rawArgs.filter((p) => p !== '--flush' && p !== '--reload');

  const baseIdx = paths.indexOf('--base');
  const base = baseIdx !== -1 ? paths[baseIdx + 1] : undefined;
  const createHolder = paths.includes('--create-holder');
  const titlesIdx = paths.indexOf('--titles');
  const titles = titlesIdx !== -1 ? paths.slice(titlesIdx + 1) : undefined;

  const consumed = new Set<number>();
  if (baseIdx !== -1) { consumed.add(baseIdx); consumed.add(baseIdx + 1); }
  if (titlesIdx !== -1) { for (let i = titlesIdx; i < paths.length; i++) consumed.add(i); }
  const createHolderIdx = paths.indexOf('--create-holder');
  if (createHolderIdx !== -1) consumed.add(createHolderIdx);
  const rest = paths.filter((_, i) => !consumed.has(i));

  if (rest.length === 0) {
    console.error('Usage: aperas resolve [--base <path>] <path> [<path>...]');
    console.error('       aperas resolve [--base <path>] --create-holder <path> --titles <title> [<title>...]');
    process.exit(1);
  }

  if (createHolder && rest.length !== 1) {
    console.error('[aperas resolve] --create-holder takes exactly one <path> (Aperas-deep-path-resolution-design.md §1).');
    process.exit(1);
  }

  await ensureServiceRunning();
  const result = await request<ResolveResult>({ op: 'resolve', paths: rest, base, createHolder, titles, flush, reload });
  for (const line of resolveLines(result)) console.log(line);
}

if (process.argv[1]?.endsWith('kgResolve.ts')) {
  main().catch((err) => {
    console.error('[aperas resolve] Failed:', err.message || err);
    process.exit(1);
  });
}
