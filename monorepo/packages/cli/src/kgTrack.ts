/**
 * `kg:track` — registers/refreshes lightweight ArtifactNodes for tracked files, via the shared
 * ApeironNgn service (Aperas-apeironngn-design.md §4 rollout step 5). `runTrack` also doubles as
 * the operation `service.ts` dispatches to directly, which is why it takes a live `Store` rather
 * than doing its own rehydrate/dehydrate. A given path may be a directory (`expandArtifactPaths`),
 * tracking every artifact file under it recursively — `kg:track archive` tracks the whole folder.
 *
 * `--reverse` (Aperas-crud-design.md §15) runs `runReverseTrack` instead: the same kind of cheap,
 * read-only drift *report* as plain `kg:track`, just pointed the other way — which real ArtifactNode/
 * FolderNode subtrees have graph-side content `kg:project` hasn't caught up to yet. Never writes to
 * disk or mutates the store; `kg:project` stays the deliberate, separate write, mirroring how
 * `kg:ingest` stays separate from plain `kg:track` today.
 */

import { existsSync } from 'node:fs';
import type { Db } from '@aperas/core/shell/db';
import { trackAllArtifacts, trackArtifactsScoped, derivedPathOrNull } from '@aperas/core/shell/artifacts';
import { isReadmeFilename, expandArtifactPaths, listArtifactFiles, computeFileHash } from '@aperas/core/artifacts';
import { wrap, type ArtifactNode, type FolderNode } from '@aperas/core/shell/node';
import { allIdsOfKind, artifactsRootOf, hasFilesFolder, pathGraphs } from '@aperas/core/shell/db';
import { aliasedPath, graphPathArgument, shownPath, sweepGraphs, withFilesGraph } from '@aperas/core/shell/address';
import { deriveFormerPath } from '@aperas/core/shell/derivedPath';
import { confirmRemoval } from './removalPrompt';
import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';
import { takeGraphFlag } from './graphFlag';
import { printLines, reverseTrackLines, trackOutput } from './service/cliLines';

export interface TrackResult {
  trackedCount: number;
  skippedCount: number;
  skippedReadmes: string[];
  renamed?: number;
  removed?: number;
  pendingRemovals?: string[];
}

/** `force` (Aperas-crud-design.md §14): only meaningful for the no-`paths` sweep — an explicit
 *  `<path>...` list never runs the whole-corpus *removal* sweep `trackAllArtifacts` owns (nothing
 *  for `force` to gate), though it does now run its own scoped *rename* detection
 *  (`trackArtifactsScoped`) — deliberately the one piece of `trackAllArtifacts`'s job that's safe
 *  to do without a directory-wide sweep, since it never needs to discover a path it wasn't already
 *  either given or already tracking. */
export function runTrack(store: Db, pathArgs: string[] = [], force: boolean = false): TrackResult {
  // An argument that reaches another content mirror is refused before anything is read or written. Each path means a graph (the alias `.threads` selects the threads graph), and is tracked in the artifacts root of its own.
  const places = pathArgs.map((p) => graphPathArgument(store, p, `tracking ${p}`));
  if (places.length > 0) {
    let trackedCount = 0;
    let skippedCount = 0;
    let renamed = 0;
    let removed = 0;
    const skippedReadmes: string[] = [];
    for (const graph of [...new Set(places.map((p) => p.graph))]) {
      const expandedPaths = expandArtifactPaths(places.filter((p) => p.graph === graph).map((p) => p.path), artifactsRootOf(store, graph));
      const readmeArgs = expandedPaths.filter((p) => isReadmeFilename(p.split('/').pop() ?? p));
      const trackablePaths = expandedPaths.filter((p) => !readmeArgs.includes(p));
      const { results, sweep } = withFilesGraph(store, graph, () => trackArtifactsScoped(store, trackablePaths, graph));
      const tracked = results.filter((r) => r.tracked).length;
      trackedCount += tracked;
      skippedCount += results.length - tracked;
      skippedReadmes.push(...readmeArgs.map((p) => aliasedPath(store, graph, p)));
      renamed += sweep.renamed;
      removed += sweep.removed;
    }
    return { trackedCount, skippedCount, skippedReadmes, renamed, removed };
  }
  // No path: the sweep of the graph a route named, and from the command line of every graph that has a files folder, each against the files folder of its own. The threads graph is not swept: its documents are tracked by their paths.
  let trackedCount = 0;
  let skippedCount = 0;
  let renamed = 0;
  let removed = 0;
  const pendingRemovals: string[] = [];
  for (const graph of sweepGraphs(store)) {
    const swept = withFilesGraph(store, graph, () => trackAllArtifacts(store, force, graph));
    const tracked = swept.results.filter((r) => r.tracked).length;
    trackedCount += tracked;
    skippedCount += swept.results.length - tracked;
    renamed += swept.sweep.renamed;
    removed += swept.sweep.removed;
    pendingRemovals.push(...swept.pendingRemovals.map((p) => shownPath(store, graph, p)));
  }
  return { trackedCount, skippedCount, skippedReadmes: [], renamed, removed, pendingRemovals };
}

export interface ReverseTrackEntry {
  path: string;
  kind: 'ArtifactNode' | 'FolderNode';
}

export interface ReverseTrackResult {
  /** Real content that's never been written to disk at all (`projectedHash` never set) — a holder
   *  populated via `kg:insert`/`kg:update` but never yet projected is the typical case. */
  neverProjected: ReverseTrackEntry[];
  /** Real content whose current render no longer matches what `kg:project` last actually wrote —
   *  drifted since the last projection, via further `kg:insert`/`kg:update`/`kg:remove` edits. */
  changed: ReverseTrackEntry[];
  /** Artifact paths that are tombstoned in-graph but still present on disk — `kg:project` only
   *  ever writes, never deletes, so a graph-side removal never reaches the file on its own. */
  staleOnDisk: string[];
}

/** `kg:track`, reversed (Aperas-crud-design.md §15): a cheap, read-only pass — no store mutation,
 *  no disk write — that reports which real (non-tombstoned) ArtifactNode/FolderNode subtrees have
 *  drifted from their last-projected disk state, by recomputing each one's current render
 *  (`toMarkdown`/`toReadme`, pure in-memory) and comparing its hash against `projectedHash`
 *  (`kg:project`'s own write-time baseline — see its doc comment). Mirrors forward `kg:track`'s own
 *  character exactly: cheap bookkeeping/detection, safe to run often, with the actual heavy write
 *  (`kg:project`, the mirror image of `kg:ingest`) staying a deliberate, separate, explicit step. */
export function runReverseTrack(store: Db): ReverseTrackResult {
  const neverProjected: ReverseTrackEntry[] = [];
  const changed: ReverseTrackEntry[] = [];
  const staleOnDisk: string[] = [];

  // The graph a route named, and from the command line the graphs a path can mean (every content mirror that has a files folder, and the threads graph), each against the artifacts root of its own. A route to the default graph reports the threads graph with it, as it always did.
  // A path of the threads graph is reported as a reference to it reads it, with the alias `.threads`, and a path of another content mirror with its address.
  const routed = store.scope.routeGraph;
  const graphs = routed === undefined ? pathGraphs(store) : routed === store.defaultGraph ? [store.defaultGraph, store.threadsGraph] : [routed];
  for (const graph of graphs) {
    if (!hasFilesFolder(store, graph)) continue; // nothing is projected where there is no files folder
    const shownOrId = (path: string | null, id: string): string => (path === null ? `${id} (no derivable path)` : shownPath(store, graph, path));
    const shown = (path: string): string => shownPath(store, graph, path);
    for (const id of allIdsOfKind(store, 'ArtifactNode', [graph])) {
      const node = wrap(store, id) as unknown as ArtifactNode;
      if (node.tombstonedAt) continue;
      const markdown = node.toMarkdown();
      if (markdown === null) continue; // nothing to project yet
      const hash = computeFileHash(markdown);
      const at = derivedPathOrNull(store, id); // a node whose chain does not reach the root has no file to project to, and `project` refuses it: it is listed by its id, so that it does not vanish from the lists
      if (node.projectedHash === undefined) neverProjected.push({ path: shownOrId(at, id), kind: 'ArtifactNode' });
      else if (node.projectedHash !== hash) changed.push({ path: shownOrId(at, id), kind: 'ArtifactNode' });
    }

    for (const id of allIdsOfKind(store, 'FolderNode', [graph])) {
      const node = wrap(store, id) as unknown as FolderNode;
      if (node.tombstonedAt) continue;
      const markdown = node.toReadme();
      if (!markdown) continue; // empty README — nothing meaningful to project
      const hash = computeFileHash(markdown);
      const at = derivedPathOrNull(store, id);
      if (node.projectedHash === undefined) neverProjected.push({ path: shownOrId(at, id), kind: 'FolderNode' });
      else if (node.projectedHash !== hash) changed.push({ path: shownOrId(at, id), kind: 'FolderNode' });
    }

    const root = artifactsRootOf(store, graph);
    const diskFiles = new Set(existsSync(root) ? listArtifactFiles(root) : []); // the artifacts root of the threads graph is made when the first thread document is projected
    for (const id of allIdsOfKind(store, 'ArtifactNode', [graph])) {
      const node = wrap(store, id) as unknown as ArtifactNode;
      if (!node.tombstonedAt) continue;
      const path = deriveFormerPath(store, graph, id); // through `formerParent` and the kept titles; null where the chain is broken
      if (path !== null && diskFiles.has(path)) staleOnDisk.push(shown(path));
    }
  }

  return { neverProjected, changed, staleOnDisk };
}

export async function main(): Promise<void> {
  const { graph, rest: rawArgs } = takeGraphFlag(process.argv.slice(2));
  if (wantsHelp(rawArgs)) {
    printHelp({
      graph: true,
      description: 'Register/refresh ArtifactNodes for tracked files.',
      usage: [
        'aperas track [<path>...] [--force] [--no-prompt] [--flush] [--reload]',
        'aperas track --reverse [--reload]',
      ],
      args: [
        { name: '<path>...', description: 'Files or directories under AperasKG/artifacts/ to track (a directory tracks everything under it recursively). A path is relative to the files folder of the graph it means: a plain path is the default graph\'s, aperas://<graph id>/<path> names another graph. Omit to sweep every file under the files folder of every content mirror that has one.' },
      ],
      flags: [
        { name: '--reverse', description: "Report which real ArtifactNode/FolderNode subtrees have graph-side content not yet reflected on disk, instead of tracking disk files. Read-only — writes nothing, run aperas project to actually catch disk up." },
        { name: '--force', description: "Apply every removal a full sweep (no <path>...) would otherwise hold back for confirmation, without prompting. Use for non-interactive/scripted runs (e.g. a git hook)." },
        { name: '--no-prompt', description: "Answer no to the removal prompt without reading stdin: the removals are listed and held back, nothing is removed, and the command never waits for input. Use when nothing can answer (an agent harness). Without it, a closed stdin also counts as no, and piped answers (echo yes | aperas track) still work. Ignored with --force." },
        { name: '--flush', description: 'Force an immediate sync to disk after this call, instead of waiting for the normal flush timer.' },
        { name: '--reload', description: 'Reload the store from disk first, in case something else (e.g. a git pull) changed it since the service started.' },
      ],
    });
    return;
  }
  const reload = rawArgs.includes('--reload');

  if (rawArgs.includes('--reverse')) {
    await ensureServiceRunning();
    printLines({ lines: reverseTrackLines(await request<ReverseTrackResult>({ op: 'trackReverse', graph, reload })) });
    return;
  }

  const flush = rawArgs.includes('--flush');
  const force = rawArgs.includes('--force');
  const noPrompt = rawArgs.includes('--no-prompt');
  const paths = rawArgs.filter((p) => p !== '--flush' && p !== '--reload' && p !== '--force' && p !== '--no-prompt');

  await ensureServiceRunning();
  let out = trackOutput(await request<TrackResult>({ op: 'track', graph, paths, flush, reload, force }), force);
  printLines(out);

  // The removals a sweep holds back are a question: on yes the call is made again with `force`, and what that call prints replaces the line that counts.
  if (out.afterNo !== undefined) {
    if (await confirmRemoval({ noPrompt })) {
      out = trackOutput(await request<TrackResult>({ op: 'track', graph, paths, flush, reload: false, force: true }), true, true);
      printLines(out);
    } else {
      printLines({ lines: out.afterNo });
    }
  }
}

if (process.argv[1]?.endsWith('kgTrack.ts')) {
  main().catch((err) => {
    console.error('[aperas track] Failed:', err.message || err);
    process.exit(1);
  });
}
