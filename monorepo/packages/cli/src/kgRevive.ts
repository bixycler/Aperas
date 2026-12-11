/**
 * `aperas revive` — makes a tombstoned block live again with its own id, through the shared ApeironNgn service: the marker and the former container are cleared, and the block is
 * listed again, at the end of the container it was removed from or, with `--after`, after a live sibling (`reviveNode`, node.ts). Only the block returns: a tombstone released its
 * children, which stay tombstones (each keeps the block as its former container, and is revived on its own once the block is live). Refused when the node is live or no block,
 * when its former container is gone or a tombstone (without `--after`), and when listing it would give a block below it a path that a live block holds already.
 */

import { nodeExists, type Db } from '@aperas/core/shell/db';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { reviveNode } from '@aperas/core/shell/node';
import { nodeKindFromId } from '@aperas/core/shell/nodeIds';
import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';

export interface ReviveReq {
  path: string;
  base?: string;
  after?: string;
}

function resolveOne(store: Db, ref: string, base: string | undefined, label: string): string {
  let id: string | null;
  try {
    // A bare node code of a tombstone does not resolve (the lookup takes live nodes), so the target tries it as a block first.
    if (label === 'Target' && /^[0-9A-HJKMNP-TV-Z]{13}$/.test(ref) && nodeExists(store, `BlockNode:${ref}`)) return `BlockNode:${ref}`;
    id = resolveDeepPath(store, ref, { base });
  } catch (err: any) {
    throw new Error(`${label} '${ref}': ${err.message || err}`);
  }
  if (!id) throw new Error(`${label} '${ref}' isn't a tracked artifact/folder path, deep path, bare node code, or full node id.`);
  return id;
}

export function runRevive(store: Db, req: ReviveReq): { id: string; parent: string; skipped: Array<{ link: string; reason: string }> } {
  const targetId = resolveOne(store, req.path, req.base, 'Target');
  if (nodeKindFromId(targetId) !== 'BlockNode') throw new Error(`'${req.path}' doesn't resolve to a block: only a block is revived.`);
  const anchorId = req.after === undefined ? undefined : resolveOne(store, req.after, req.base, 'Anchor');
  const { parent, skipped } = reviveNode(store, targetId, anchorId);
  return { id: targetId, parent, skipped };
}

export async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (wantsHelp(rawArgs)) {
    printHelp({
      description: 'Make a tombstoned block live again with its own id. Only the block returns: its children stay tombstones, each revived on its own afterwards.',
      usage: 'aperas revive [--base <path>] [--after <sibling>] <id>',
      args: [
        { name: '<id>', description: 'The tombstoned block: its full id (`BlockNode:<code>` or `aperas://id/BlockNode:<code>`) or bare node code.' },
      ],
      flags: [
        { name: '--after <sibling>', description: 'List the block after this live block, in the container of that block. Without it, the block goes to the end of the container it was removed from, which must be live.' },
        { name: '--base <path>', description: 'Base path deep-path resolution is relative to.' },
        { name: '--flush', description: 'Force an immediate sync to disk after this call, instead of waiting for the normal flush timer.' },
        { name: '--reload', description: 'Reload the store from disk first, in case something else (e.g. a git pull) changed it since the service started.' },
      ],
    });
    return;
  }
  const flush = rawArgs.includes('--flush');
  const reload = rawArgs.includes('--reload');
  const args = rawArgs.filter((a) => a !== '--flush' && a !== '--reload');
  const consumed = new Set<number>();
  const flagValue = (name: string): string | undefined => {
    const i = args.indexOf(name);
    if (i === -1) return undefined;
    consumed.add(i); consumed.add(i + 1);
    return args[i + 1];
  };
  const base = flagValue('--base');
  const after = flagValue('--after');
  const [path] = args.filter((_, i) => !consumed.has(i));
  if (!path || (args.includes('--after') && after === undefined)) {
    console.error('Usage: aperas revive [--base <path>] [--after <sibling>] <id>');
    process.exit(1);
  }

  await ensureServiceRunning();
  const { id, parent, skipped } = await request<ReturnType<typeof runRevive>>({ op: 'revive', path, base, after, flush, reload });
  console.log(`[aperas revive] Revived '${path}' (${id}) under ${parent}. Its links are made again from its text; its props are not restored (the tombstone released them, so whether it had any cannot be told).`);
  for (const s of skipped ?? []) console.log(`[aperas revive] Link skipped — "${s.link}" ${s.reason}.`);
}

if (process.argv[1]?.endsWith('kgRevive.ts')) {
  main().catch((err) => {
    console.error('[aperas revive] Failed:', err.message || err);
    process.exit(1);
  });
}
