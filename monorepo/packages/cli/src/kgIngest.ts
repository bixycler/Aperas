/**
 * `kg:ingest` — AST-parses and commits changed tracked artifacts' fractal BlockNode trees, then
 * rebuilds the FolderNode structural tree, via the shared ApeironNgn service
 * (Aperas-apeironngn-design.md §4 rollout step 5).
 *
 * With no path args, sweeps every file under `AperasKG/artifacts/`, ingesting the ones already
 * tracked and warning (not failing) on any that aren't. Given explicit paths, targets exactly
 * those, tracking each one first if it isn't tracked yet.
 *
 * `--track` folds `kg:track`'s own refresh in first, against the same paths (or a full
 * `trackAllArtifacts` sweep, given none) — `kg:ingest`'s own check is `ingestedHash === fileHash`
 * (has the *tracked* hash moved since last ingestion), separate from the file on disk having
 * changed; without a fresh `kg:track`, an on-disk edit to an already-tracked artifact is invisible
 * to it. `kg:ingest <path> --track` is `kg:track <path> && kg:ingest <path>` in one call.
 *
 * Reconciling real disk content against the graph is only ever supposed to be a secondary,
 * occasional direction now — `kg:project` (graph → disk) is the normal one (Aperas-crud-design.md
 * §14). So whenever this would actually remove something (an artifact's reconciliation tombstoning
 * a node, or the folder sweep tombstoning a whole removed Folder/Artifact), it's held back and
 * reported instead of applied silently: this CLI prints what would be removed and asks for
 * confirmation (default NO). `--force` skips the prompt and applies it unconditionally — for
 * scripted/hook use, where nothing can answer a prompt. `--no-prompt` is the opposite for the same
 * callers: it answers no to every prompt without reading stdin, so nothing is removed and nothing blocks.
 */

import { artifactsRootOf, type Db } from '@aperas/core/shell/db';
import { expandArtifactPaths, isReadmeFilename } from '@aperas/core/artifacts';
import { aliasedPath, graphPathArgument, pathScopeGraph, shownPath, sweepGraphs, withFilesGraph } from '@aperas/core/shell/address';
import { runTrack, type TrackResult } from './kgTrack';
import { ingestAllArtifacts, ingestArtifacts, trackArtifact, retryDanglingRefs, refuseUnderivablePath } from '@aperas/core/shell/artifacts';
import { ingestFolderTree } from '@aperas/core/shell/folders';
import { confirmRemoval } from './removalPrompt';
import { ensureServiceRunning, request } from './service/serviceClient';
import { wantsHelp, printHelp } from './kgHelp';
import { takeGraphFlag } from './graphFlag';
import { ingestOutput, printLines } from './service/cliLines';

/** `force` (Aperas-crud-design.md §14): threaded into both destructive-removal sites this
 *  orchestrates — the per-artifact content reconciliation (`ingestArtifact`/`ingestFromDisk`) and
 *  the FolderNode structural sweep (`ingestFolderTree`). Without it, either one can hold back a
 *  removal it would otherwise have applied, reporting it instead so the CLI client can confirm
 *  interactively (or the caller can just retry with `force: true`). */
export function runIngest(store: Db, pathArgs: string[] = [], track: boolean = false, force: boolean = false) {
  // An argument that reaches another content mirror is refused before anything is read or written. Each path means a graph (the alias `.threads` selects the threads graph) and is read from the artifacts root of its own.
  const places = pathArgs.map((p) => graphPathArgument(store, p, `ingesting ${p}`));
  const graphsOfPaths = [...new Set(places.map((p) => p.graph))];
  // A README is the organic part of its folder (the folder step below takes its blocks), never an artifact of its own, as in `runTrack`: an explicit README path is reported and set aside.
  const isReadme = (path: string): boolean => isReadmeFilename(path.split('/').pop() ?? path);
  const skippedReadmes = places.filter((p) => isReadme(p.path)).map((p) => aliasedPath(store, p.graph, p.path));
  const pathsOf = (graph: string): string[] => places.filter((p) => p.graph === graph && !isReadme(p.path)).map((p) => p.path);
  const trackResult: TrackResult | null = track ? runTrack(store, pathArgs, force) : null;

  // Every explicit path must be tracked *before* the folder tree gets rebuilt below — otherwise a
  // brand-new file's own containing folder wouldn't be attached into the tree in time for its own
  // wikilinks (resolved during the content-ingestion step further down) to see a consistent tree.
  for (const graph of graphsOfPaths) {
    withFilesGraph(store, graph, () => {
      for (const path of expandArtifactPaths(pathsOf(graph), artifactsRootOf(store, graph))) {
        if (store.maps.liveAtPath(path, { graph, kind: 'ArtifactNode' }) === undefined) {
          refuseUnderivablePath(store, graph, path); // a node of that name whose chain does not reach the root is refused, not tracked again as a duplicate
          trackArtifact(store, path, graph);
        }
      }
    });
  }

  // The folder step is one pass for each graph that has a files folder: the graphs of the paths (the threads graph has no folder step of its own: a path of it, as before, leaves the folders of the graph the call is scoped to), and with no path the graphs the sweep covers.
  // No graph is rebuilt that the call does not name: on a route that is the route's graph alone.
  const contentOfPaths = graphsOfPaths.filter((g) => g !== store.threadsGraph);
  const folderGraphs = places.length === 0 ? sweepGraphs(store) : contentOfPaths.length > 0 ? contentOfPaths : [pathScopeGraph(store)];
  let folderCount = 0;
  const sweep = { renamed: 0, removed: 0 };
  const pendingRemovals: string[] = [];
  const droppedInFolders: ReturnType<typeof ingestFolderTree>['droppedGivenIds'] = [];
  for (const graph of folderGraphs) {
    const folders = withFilesGraph(store, graph, () => ingestFolderTree(store, force, graph));
    folderCount += folders.folderCount;
    sweep.renamed += folders.sweep.renamed;
    sweep.removed += folders.sweep.removed;
    pendingRemovals.push(...folders.pendingRemovals.map((p) => shownPath(store, graph, p)));
    droppedInFolders.push(...folders.droppedGivenIds.map((d) => ({ ...d, path: shownPath(store, graph, d.path) })));
  }

  const ingestedAll: Array<Awaited<ReturnType<typeof ingestArtifacts>>['ingested'][number]> = [];
  const failedAll: Array<Awaited<ReturnType<typeof ingestArtifacts>>['failed'][number]> = [];
  const untracked: string[] = [];
  if (places.length > 0) {
    for (const graph of graphsOfPaths) {
      const { ingested, failed } = withFilesGraph(store, graph, () => ingestArtifacts(store, pathsOf(graph), force, graph));
      ingestedAll.push(...ingested);
      failedAll.push(...failed);
    }
  } else {
    for (const graph of folderGraphs) {
      const all = withFilesGraph(store, graph, () => ingestAllArtifacts(store, force, graph));
      ingestedAll.push(...all.ingested);
      failedAll.push(...all.failed);
      untracked.push(...all.untracked.map((p) => shownPath(store, graph, p)));
    }
  }

  // Cross-artifact dangling-reference retry (AperasKG/artifacts/history/linking.md's Milestones):
  // an artifact whose own text never changes never gets re-ingested on its own, so a link it
  // couldn't resolve last time stays stale even after whatever it was looking for comes into
  // existence elsewhere in this same run. Runs last, once the folder tree and every explicitly-
  // requested artifact are both already settled, so it sees the fullest possible picture.
  // It covers the graphs this run touched, and the threads graph with the default graph, as it always did.
  const touched = [...new Set([...folderGraphs, ...graphsOfPaths])];
  const retryGraphs = touched.includes(store.defaultGraph) && !touched.includes(store.threadsGraph) ? [...touched, store.threadsGraph] : touched;
  const { reingested: retriedDanglingRefs, failed: retryFailed } = retryDanglingRefs(store, force, retryGraphs);

  return { trackResult, droppedGivenIds: droppedInFolders, ingested: ingestedAll, untracked, failed: [...failedAll, ...retryFailed], folderCount, skippedReadmes, renamed: sweep.renamed, removed: sweep.removed, pendingFolderRemovals: pendingRemovals, retriedDanglingRefs };
}

export type IngestResponse = Awaited<ReturnType<typeof runIngest>>;

export async function main(): Promise<void> {
  const { graph, rest: rawArgs } = takeGraphFlag(process.argv.slice(2));
  if (wantsHelp(rawArgs)) {
    printHelp({
      graph: true,
      description: "AST-parse and commit changed tracked artifacts' fractal trees, then rebuild the FolderNode structural tree.",
      usage: 'aperas ingest [<path>...] [--track] [--force] [--no-prompt] [--flush] [--reload] [--graph <id>]',
      args: [
        { name: '<path>...', description: "Files or directories to ingest, tracking each one first if it isn't tracked yet. A path is relative to the files folder of the graph it means (a plain path is the default graph's, aperas://<graph id>/<path> names another graph). Omit to sweep every already-tracked artifact of every content mirror that has a files folder." },
      ],
      flags: [
        { name: '--track', description: "Run an aperas track refresh against the same paths first (or a full sweep, given none) — without it, an on-disk edit to an already-tracked file is invisible to ingestion until something else re-reads it." },
        { name: '--force', description: "Apply every removal this run would otherwise hold back for confirmation, without prompting. Use for non-interactive/scripted runs (e.g. a git hook)." },
        { name: '--no-prompt', description: "Answer no to every removal prompt without reading stdin: the removals are listed and held back, nothing is removed, and the command never waits for input. Use when nothing can answer (an agent harness). Without it, a closed stdin also counts as no, and piped answers (echo yes | aperas ingest) still work. Ignored with --force." },
        { name: '--flush', description: 'Force an immediate sync to disk after this call, instead of waiting for the normal flush timer.' },
        { name: '--reload', description: 'Reload the store from disk first, in case something else (e.g. a git pull) changed it since the service started.' },
      ],
    });
    return;
  }
  const flush = rawArgs.includes('--flush');
  const reload = rawArgs.includes('--reload');
  const track = rawArgs.includes('--track');
  const force = rawArgs.includes('--force');
  const noPrompt = rawArgs.includes('--no-prompt');
  const paths = rawArgs.filter((p) => p !== '--flush' && p !== '--reload' && p !== '--track' && p !== '--force' && p !== '--no-prompt');
  await ensureServiceRunning();
  let out = ingestOutput(await request<IngestResponse>({ op: 'ingest', graph, paths, flush, reload, track, force }), force);
  printLines(out);

  // The removals a run holds back are a question: on yes the call is made again with `force`, and what that call committed is printed; on no, what the first call committed.
  if (out.afterNo !== undefined) {
    if (await confirmRemoval({ noPrompt })) {
      printLines(ingestOutput(await request<IngestResponse>({ op: 'ingest', graph, paths, flush, reload: false, track: false, force: true }), true, true));
    } else {
      printLines({ lines: out.afterNo });
    }
  }
}

if (process.argv[1]?.endsWith('kgIngest.ts')) {
  main().catch((err) => {
    console.error('[aperas ingest] Failed:', err.message || err);
    process.exit(1);
  });
}
