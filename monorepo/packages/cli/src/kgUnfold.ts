/**
 * `kg:unfold` — adds one `TreeNode` or `Link` ref to a `TreeView`'s `unfolds` set (only that one
 * ref — the view's own rendering, not this command, decides what becomes visible as a result;
 * Aperas-treeview-design.md §5), via the shared ApeironNgn service
 * (Aperas-apeironngn-design.md §4 rollout step 5). Prints the target's title plus its full,
 * uncapped text, then each immediate child's/link's own title+full-text preview of what just got
 * revealed — none of these lines truncate any more (`kg:backlinks`'s own preview line is the one
 * place that still does).
 */

import type { Db } from '@aperas/core/shell/db';
import { treeAddressOf } from '@aperas/core/shell/address';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { wrap, linksInOrder, resolveTreeView, type TreeNode, type BlockNode, type Link, type TreeView, type ApeironNode } from '@aperas/core/shell/node';
import { nodeKindFromId } from '@aperas/core/shell/nodeIds';
import { nodeExists } from '@aperas/core/shell/db';
import { displayLabel } from '@aperas/core/shell/tree';
import { truncateForPreviewWithHint } from '@aperas/core/astParser';
import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';

/** `ref` for a `TreeNode` resolves the normal deep-path way; for a `Link`, only a bare id
 *  (snowflake code) is accepted — a `Link` has no `path` field and no natural slug of its own to
 *  build one from, so `resolveDeepPath`'s path-segment machinery doesn't apply to it. Since a
 *  `Link`'s own id already carries a recognizable kind prefix, `resolveDeepPath`'s "already a full
 *  node id" branch is what actually accepts it — no special-casing needed here. */
function resolveUnfoldRef(store: Db, ref: string): string | null {
  return resolveDeepPath(store, ref);
}

/** The abstract half of `previewText` below, on its own — `kgBacklinks.ts`'s `--text` flag wants
 *  just this (it prints its own `[label]`/title layout around it), not the combined `title ║
 *  abstract` string. */
export function nodeAbstract(node: TreeNode, opts: { full?: boolean } = {}): string | undefined {
  const isTextlessList = nodeKindFromId(node.id) === 'BlockNode' && (node as unknown as BlockNode).type === 'list';
  if (isTextlessList) return `(no text of its own — see kg:unfold ${node.id})`;
  if (node.text === undefined) return undefined;
  const raw = node.text as unknown as string;
  if (opts.full) {
    // Verbatim, not collapsed to one line either, unlike the preview case: this is "what's really
    // stored," not a scannable summary. `kg:backlinks` is the one caller left that still wants the
    // capped, collapsed form (its own preview line), which is why `opts.full` stays optional here
    // rather than becoming this function's only behavior.
    return raw;
  }
  return truncateForPreviewWithHint(raw, node.id);
}

/** How much of a node's own real content is not shown in a flat, one-level preview like this one: its children plus its links. Always non-zero for any non-leaf, since nothing previewed here ever gets its own children/links expanded in
 *  the same call, unlike a tiered render of a tree. Not given for the unfolded target's own top line: those genuinely *are* all listed immediately below, in the same answer, so there is nothing hidden left to count there. */
function foldCount(node: TreeNode): number {
  return node.treeChildren.length + ((node.links as unknown as ApeironNode[] | undefined)?.length ?? 0);
}

function isTombstoned(node: { tombstonedAt?: string } | undefined): boolean {
  return node?.tombstonedAt !== undefined;
}

/** One line of an unfold, as data: what the node is (`id`, `label`), its `title` and the stored `text` shown under it (the abstract, in full, or the note of a list that has none; absent when the node has no text), and the three marks the
 *  line used to carry inside its text as fields: `tombstoned`, `hiddenCount` (the count of the children and links of the node that this one-level preview does not list, absent when it is 0) and, for a `Link`, `targetId`, the node
 *  it points to (its `title` and `text` are the target's). A node that does not exist is an entry with label `?` and the title `<not found>`, and a `Link` with no target one with the title `<no target>`. `children` lists, one
 *  level deeper, what the entry reveals: only a `Link`'s target does. */
export interface UnfoldEntry {
  id: string;
  label: string;
  targetId?: string;
  title: string;
  text?: string;
  tombstoned?: boolean;
  hiddenCount?: number;
  children?: UnfoldEntry[];
}

/** What the service's `unfold` answers: the node unfolded (or, for a `Link`, a line `→ <target id>` and the target one level below it), its `path` and `address` (null for a node with no walkable path), and its children and links as entries. */
export interface UnfoldResult {
  id: string;
  label: string;
  path: string | null;
  address: string | null;
  title: string;
  text?: string;
  tombstoned?: boolean;
  children: UnfoldEntry[];
}

/** The line text of one entry of an unfold (everything after `<id>  [<label>]  `), built from its fields: the `→ <target id>` of a link, the title, `  ║  ` and the text, then `  (tombstoned)` and `  [+<hiddenCount>]`. The separator is
 *  free-form prose on both sides, so a script cannot otherwise tell where one ends and the other begins, the way it safely can for the `id` and `[kind]` fields. */
export function unfoldEntryText(e: Pick<UnfoldEntry, 'targetId' | 'title' | 'text' | 'tombstoned' | 'hiddenCount'>): string {
  const head = e.targetId !== undefined ? `→ ${e.targetId}  ` : '';
  const body = e.text !== undefined ? `${e.title}  ║  ${e.text}` : e.title;
  return `${head}${body}${e.tombstoned ? '  (tombstoned)' : ''}${e.hiddenCount ? `  [+${e.hiddenCount}]` : ''}`;
}

/** The lines of `aperas unfold` for a result of `runUnfold`: the address of the node when it has one, its line, then the entries, one level of `│ ` deeper for each level of `children`. */
export function unfoldLines(result: UnfoldResult): string[] {
  const lines: string[] = [];
  if (result.address !== null) lines.push(result.address);
  lines.push(`${result.id}  [${result.label}]  ${unfoldEntryText(result)}`);
  const walk = (entries: UnfoldEntry[], depth: number): void => {
    for (const entry of entries) {
      lines.push(`${'│ '.repeat(depth)}${entry.id}  [${entry.label}]  ${unfoldEntryText(entry)}`);
      if (entry.children) walk(entry.children, depth + 1);
    }
  };
  walk(result.children, 1);
  return lines;
}

/** One node's own children/links as a flat list of entries, the same shape for the plain-`TreeNode` case of `runUnfold` and for the `Link` branch, which reuses it to actually list its target's children (not just a count of them).
 *
 *  Tombstoned entries are hidden by default (`showTombstoned` false), matching `kg:tree`'s own
 *  default (issues/treeview.md's "both `unfold` and `tree` should hide them by default") — a
 *  tombstoned child used to render identically to a live sibling here, with no marker at all,
 *  indistinguishable and easy to misread as anomalous. `showTombstoned: true` reveals them, marked `tombstoned`. */
function previewChildren(store: Db, node: TreeNode, showTombstoned: boolean): UnfoldEntry[] {
  const children = node.treeChildren
    .filter((child) => showTombstoned || !isTombstoned(child as unknown as { tombstonedAt?: string }))
    .map((child): UnfoldEntry => {
      const childId = child.id;
      if (!nodeExists(store, childId)) return { id: childId, label: '?', title: '<not found>' };
      return nodeEntry(childId, child, displayLabel(childId, child), foldCount(child));
    });
  const links = linksInOrder(node as unknown as { links?: ApeironNode[] })
    .filter((link) => showTombstoned || !isTombstoned((link.target as unknown as { tombstonedAt?: string } | undefined)))
    .map((link): UnfoldEntry => {
      const target = link.target as unknown as TreeNode | undefined;
      return target ? { ...nodeEntry(link.id, target, 'Link', foldCount(target)), targetId: target.id } : { id: link.id, label: 'Link', title: '<no target>' };
    });
  return [...children, ...links];
}

/** The entry of a node that is listed (not found-or-not: the caller has checked): its title and full text and whichever of the marks it carries. */
function nodeEntry(id: string, node: TreeNode, label: string, hiddenCount: number): UnfoldEntry {
  const text = nodeAbstract(node, { full: true });
  return {
    id, label, title: (node.title as string) ?? '',
    ...(text !== undefined ? { text } : {}),
    ...(isTombstoned(node as unknown as { tombstonedAt?: string }) ? { tombstoned: true } : {}),
    ...(hiddenCount > 0 ? { hiddenCount } : {}),
  };
}

/** `view: null` — the `peek` (no `--view` at all) case: resolves and previews `pathArg` without
 *  touching any `TreeView` state. Every other branch below only ever reads `id`/`store`, never
 *  `view`, so this is the only line that needs to change.
 *
 *  `showTombstoned` — same default-hidden posture as `kg:tree` (issues/treeview.md): unfolding a
 *  tombstoned node directly is refused (not just silently empty, since this command's whole job is
 *  revealing the *one* thing it was pointed at) unless the flag is passed; its children/link
 *  targets are filtered by `previewChildren` regardless. */
/** The service's `unfold`: a peek reads, anything else resolves the view (minting the default one on first use) and unfolds in it; a refusal takes the view and the profile it minted with it. */
export function runUnfoldOp(store: Db, req: { ref: string; viewRef?: string; peek?: boolean; showTombstoned: boolean }) {
  if (req.peek) return runUnfold(store, req.ref, null, req.showTombstoned);
  return store.write.guard(() => runUnfold(store, req.ref, resolveTreeView(store, req.viewRef), req.showTombstoned));
}

export function runUnfold(store: Db, pathArg: string, view: TreeView | null, showTombstoned: boolean = false): UnfoldResult {
  // No try/catch around ref resolution here, deliberately — matches `kgCli.ts`'s plain
  // `resolveNodeRef`, which also lets an ambiguous-segment throw propagate uncaught.
  const id = resolveUnfoldRef(store, pathArg);
  if (!id) throw new Error(`'${pathArg}' isn't a tracked artifact/folder path, deep path, bare node code, or full node id.`);
  if (!nodeExists(store, id)) throw new Error(`Node '${id}' not found.`);
  if (!showTombstoned && isTombstoned(wrap(store, id) as unknown as { tombstonedAt?: string })) {
    throw new Error(`'${pathArg}' (${id}) is tombstoned — pass --tombstoned to reveal it.`);
  }

  view?.unfold(id);

  if (nodeKindFromId(id) === 'Link') {
    const link = wrap(store, id) as unknown as Link;
    const target = link.target as unknown as TreeNode | undefined;
    return {
      id,
      label: 'Link',
      title: `→ ${target?.id ?? '<no target>'}`,
      // The breadcrumb is the *target*'s path, not the Link's own (a Link has none — same reason
      // `resolveUnfoldRef` above can't route one through `resolveDeepPath`'s path-segment
      // machinery): the target is what's actually being revealed here, same as its own line below
      // getting the full/uncapped treatment while the Link's is just the `→ target` summary.
      path: target ? target.toDisplayPath() : null,
      address: target && target.toPath() !== null ? treeAddressOf(store, target.toPath()!, target.id) : null,
      // Unfolding a Link reveals its target — that's the thing actually being unfolded here, same
      // as the plain-`TreeNode` branch below: its own line gets the full/uncapped treatment, and
      // its real children/links get listed one level deeper (not folded away into a bare count).
      children: target
        ? [{ ...nodeEntry(target.id, target, displayLabel(target.id, target), 0), children: previewChildren(store, target, showTombstoned) }]
        : [],
    };
  }

  const node = wrap(store, id) as unknown as TreeNode;
  return { ...nodeEntry(id, node, displayLabel(id, node), 0), path: node.toDisplayPath(), address: node.toPath() === null ? null : treeAddressOf(store, node.toPath()!, id), children: previewChildren(store, node, showTombstoned) };
}

export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: "Add one TreeNode/Link ref to a TreeView's unfolds set — only that one ref; the view's own rendering decides what becomes visible as a result. Prints the target's title plus each immediate child's/link's abstract as a preview of what just got revealed.",
      usage: 'aperas unfold <ref> [--view <viewRef>] [--tombstoned] [--flush] [--reload]',
      args: [
        { name: '<ref>', description: 'TreeNode (deep path, bare node code, or full id) or Link (bare id only — a Link has no path of its own) to reveal.' },
      ],
      flags: [
        { name: '--view <viewRef>', description: 'TreeView to modify (mints the "default" view on first use if omitted after the flag). Omitting the flag entirely is a read-only peek — nothing is unfolded or mutated.' },
        { name: '--tombstoned', description: 'Reveal a tombstoned target/child/link (tagged (tombstoned)) — refused/hidden entirely by default.' },
        { name: '--flush', description: 'Force an immediate sync to disk after this call, instead of waiting for the normal flush timer.' },
        { name: '--reload', description: 'Reload the store from disk first, in case something else (e.g. a git pull) changed it since the service started.' },
      ],
    });
    return;
  }
  const flush = rawArgs.includes('--flush');
  const reload = rawArgs.includes('--reload');
  const showTombstoned = rawArgs.includes('--tombstoned');
  const withoutFlush = rawArgs.filter((p) => p !== '--flush' && p !== '--reload' && p !== '--tombstoned');
  const viewFlagIdx = withoutFlush.indexOf('--view');
  // Distinct from `viewRef` being `undefined`: that also happens when `--view` is typed with no
  // name following it, which keeps the bootstrap-and-mutate default-view behavior (`resolveTreeView`
  // treats a missing name the same as `"default"`). Only the flag's outright *absence* means peek.
  const peek = viewFlagIdx === -1;
  const viewRef = viewFlagIdx !== -1 ? withoutFlush[viewFlagIdx + 1] : undefined;
  const withoutFlags = viewFlagIdx !== -1
    ? withoutFlush.filter((_, i) => i !== viewFlagIdx && i !== viewFlagIdx + 1)
    : withoutFlush;
  const [pathArg] = withoutFlags;
  if (!pathArg) {
    console.error('Usage: aperas unfold <ref> [--view <viewRef>] [--tombstoned] [--flush] [--reload]');
    process.exit(1);
  }

  await ensureServiceRunning();
  const result = await request<UnfoldResult>({ op: 'unfold', ref: pathArg, viewRef, peek, showTombstoned, flush, reload });

  // Same breadcrumb, same `aperas://tree/<path>` format, and the same omit-rather-than-print-broken
  // posture as `kg:tree` (`kgTree.ts`) for whatever `toPath()` can't walk — one line for the node
  // this unfold actually revealed, since everything printed below it is already relative to it.
  for (const line of unfoldLines(result)) console.log(line);
}

if (process.argv[1]?.endsWith('kgUnfold.ts')) {
  main().catch((err) => {
    console.error('[aperas unfold] Failed:', err.message || err);
    process.exit(1);
  });
}
