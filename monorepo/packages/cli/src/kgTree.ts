/**
 * `kg:tree` — renders the fractal tree from a resolved node, via the shared ApeironNgn service
 * (Aperas-apeironngn-design.md §4 rollout step 5). `--view <ref>` (Aperas-treeview-design.md §5)
 * replaces the old bare `--unfolded` flag: supplying a view drives unfolded-mode rendering keyed
 * off that view's `unfolds` set; omitting it keeps the plain title-only default.
 */

import type { Db } from '@aperas/core/shell/db';
import { treeAddressOf } from '@aperas/core/shell/address';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { wrap, resolveTreeView, buildRenderTree, buildPlainRenderTree, toText, type TreeNode, type TreeView, type RenderNodeItem } from '@aperas/core/shell/node';
import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';

/** The service's `tree`: the render of a node as data. `tree` is the render tree of `buildRenderTree` (a view is given, or the default one is named) or of `buildPlainRenderTree` (none is), `null` when the node itself is hidden as a tombstone;
 *  `path` is the display path of the node (null for a node with no walkable path) and `address` the address `aperas://<graph id>/<path>` that names it, which the text of the CLI prints as its first line. */
export interface TreeResult { path: string | null; address: string | null; tree: RenderNodeItem | null }

type TreeReq = { pathArg?: string; maxDepth?: number; noHolders: boolean; showTombstoned: boolean; viewRef?: string; reload?: boolean };

/** A `--view` that names the default view mints it on first use; a refusal after that takes what it minted with it. */
export function runTree(store: Db, req: TreeReq): TreeResult {
  return store.write.guard(() => renderTree(store, req));
}

function renderTree(store: Db, req: TreeReq): TreeResult {
  // Unlike `unfold`/`fold` (which always need *some* view to mutate, so an omitted `--view`
  // resolves to the default one), an omitted `--view` here means plain title-only rendering —
  // `view` stays `undefined` rather than falling back to `resolveTreeView`'s own default-view
  // behavior. `viewRef: 'default'` (typed explicitly) still resolves through `resolveTreeView`,
  // same as every other `--view` value.
  const view: TreeView | undefined = req.viewRef !== undefined ? resolveTreeView(store, req.viewRef) : undefined;
  let id: string | null;
  if (req.pathArg !== undefined) {
    id = resolveDeepPath(store, req.pathArg);
    if (!id) throw new Error(`'${req.pathArg}' isn't a tracked artifact/folder path, deep path, bare node code, or full node id.`);
  } else {
    // No explicit path given: a view's own `root` (design/treeview.md's "root records the current
    // zoom", set by `aperas zoom`) is the apex to render from whenever one has been set — otherwise
    // fall back to the corpus root, the same plain default as before `root` existed.
    const rootRef = (view?.root as unknown as { id: string } | undefined)?.id;
    id = rootRef ?? resolveDeepPath(store, '.');
    if (!id) throw new Error(`'.' isn't resolvable — the corpus root itself is missing.`);
  }
  const node = wrap(store, id) as unknown as TreeNode;
  const path = node.toPath();
  const opts = { maxDepth: req.maxDepth, noHolders: req.noHolders, showTombstoned: req.showTombstoned };
  const tree = view ? buildRenderTree(store, id, view, opts) : buildPlainRenderTree(store, id, opts);
  // The address names the node this render actually started from — every line below it is already relative to this point (that's what a tree render *is*), so repeating the full path on each of them would say the same prefix over and over
  // for no reason. It is `aperas path`'s own format (`aperas://<graph id>/<path>`), so it is directly reusable as a `<ref>` elsewhere without a second command. Null (not printed as broken) for whatever `toPath()` itself can't walk: a
  // `BlockNode` missing `parent`/`title` along the way.
  return { path: node.toDisplayPath(), address: path !== null ? treeAddressOf(store, path, id) : null, tree };
}

/** The lines of `aperas tree` for a result of `runTree`: the address of the node, when it has one, then the lines of the render. */
export function treeLines(result: TreeResult): string[] {
  const lines: string[] = [];
  if (result.tree) toText([result.tree], lines);
  return result.address !== null ? [result.address, ...lines] : lines;
}

export async function main(): Promise<void> {
  const paths = process.argv.slice(2);
  if (wantsHelp(paths)) {
    printHelp({
      description: 'Render the fractal tree from a resolved node.',
      usage: 'aperas tree [<path>] [--depth <n>] [--view <viewRef>] [--no-holders] [--tombstoned] [--reload]',
      args: [
        { name: '<path>', description: "Tracked artifact/folder path, deep path, bare node code, or full node id to render from. Defaults to '.', the artifacts root." },
      ],
      flags: [
        { name: '--depth <n>', description: 'Limit rendering to this many levels deep.' },
        { name: '--view <viewRef>', description: 'Render in unfolded mode, driven by this TreeView\'s unfolds set. Omitting it keeps the plain title-only default rendering.' },
        { name: '--no-holders', description: 'Omit placeholder holder nodes from the output.' },
        { name: '--tombstoned', description: 'Reveal tombstoned nodes (tagged (tombstoned)) — hidden entirely by default.' },
        { name: '--format <text|render-tree>', description: "'render-tree' prints buildRenderTree's own structured JSON instead of joined text lines — requires --view. Omitted (or 'text') keeps the default." },
        { name: '--reload', description: 'Reload the store from disk first, in case something else (e.g. a git pull) changed it since the service started.' },
      ],
    });
    return;
  }

  const noHolders = paths.includes('--no-holders');
  const showTombstoned = paths.includes('--tombstoned');
  const reload = paths.includes('--reload');
  const withoutFlag0 = paths.filter((p) => p !== '--no-holders' && p !== '--tombstoned' && p !== '--reload');
  const viewFlagIdx = withoutFlag0.indexOf('--view');
  const viewRef = viewFlagIdx !== -1 ? withoutFlag0[viewFlagIdx + 1] : undefined;
  const withoutView = viewFlagIdx !== -1
    ? withoutFlag0.filter((_, i) => i !== viewFlagIdx && i !== viewFlagIdx + 1)
    : withoutFlag0;
  const formatFlagIdx = withoutView.indexOf('--format');
  const format = formatFlagIdx !== -1 ? withoutView[formatFlagIdx + 1] : undefined;
  if (format !== undefined && format !== 'text' && format !== 'render-tree') {
    throw new Error(`'--format' must be 'text' or 'render-tree', got '${format}'.`);
  }
  const withoutFlag = formatFlagIdx !== -1
    ? withoutView.filter((_, i) => i !== formatFlagIdx && i !== formatFlagIdx + 1)
    : withoutView;
  const depthFlagIdx = withoutFlag.indexOf('--depth');
  let maxDepth: number | undefined;
  let pathArg: string | undefined;
  if (depthFlagIdx !== -1) {
    maxDepth = Number(withoutFlag[depthFlagIdx + 1]);
    const rest = withoutFlag.filter((_, i) => i !== depthFlagIdx && i !== depthFlagIdx + 1);
    if (rest[0]) pathArg = rest[0];
  } else if (withoutFlag[0]) {
    pathArg = withoutFlag[0];
  }
  // No explicit path *and* no `--view` flag at all: '.' (the corpus root), same default as always.
  // `--view` given (even with no name, which still bootstraps 'default' per `resolveTreeView`) and
  // no explicit path leaves `pathArg` unset so `runTree` falls back to that view's own `root`
  // instead (design/treeview.md) — set by a prior `aperas zoom`, or the corpus root if none.
  if (pathArg === undefined && viewFlagIdx === -1) pathArg = '.';

  // `--format` is the CLI's own choice of what to print, not a field of the request: the service answers the same structure either way, and a structured render needs a view.
  if (format === 'render-tree' && viewRef === undefined) {
    throw new Error("'--format render-tree' requires '--view <viewRef>' — the structured render only exists for the view-based renderer.");
  }
  await ensureServiceRunning();
  const result = await request<TreeResult>({ op: 'tree', pathArg, maxDepth, noHolders, showTombstoned, viewRef, reload });
  // `--format render-tree` prints the structured render, `{path, tree}`, as it always has; the default prints the lines.
  console.log(format === 'render-tree' ? JSON.stringify({ path: result.path, tree: result.tree }, null, 2) : treeLines(result).join('\n'));
}

if (process.argv[1]?.endsWith('kgTree.ts')) {
  main().catch((err) => {
    console.error('[aperas tree] Failed:', err.message || err);
    process.exit(1);
  });
}
