/**
 * The lines of the verbs (design/packaging.md, "Ready-made lines"): what `aperas <verb>` prints, built from the request and the result of the operation, as pure functions, in one place. The service builds them for the
 * HTTP routes that ask for them (the request field `render`: the answer is `{ lines, errLines, exit }` in place of `result`), and the Node CLI prints what the same functions return, so that there is one builder and no two to keep equal.
 *
 * `lines` are the lines of standard output and `errLines` those of standard error, each an element the caller prints followed by a newline; the order between the two streams is not kept. `errLines` hold, in the order the CLI prints them, the standing
 * conditions of the service (an unresolved flush conflict, a link-integrity finding), then the notes of a write (the links it resolved that are still missing, the size of a thread over its cap). A refusal is no part of this: it stays an error
 * answer, and the verbs below throw the message the CLI ends in. The file only imports types from the modules of the verbs, so that the verbs can import it.
 */
import { toText } from '@aperas/core/shell/node';
import { CONFLICT_RESOLUTION_HINT, type ServiceRequest } from './serviceProtocol';
import type { TreeResult } from '../kgTree';
import type { UnfoldEntry, UnfoldResult } from '../kgUnfold';
import type { ResolveResult } from '../kgResolve';
import type { InsertResult, InsertedNode } from '../kgInsert';
import type { PathResult } from '../kgPath';
import type { runFold } from '../kgFold';
import type { runZoom } from '../kgZoom';
import type { runRemove } from '../kgRemove';
import type { runRevive } from '../kgRevive';
import type { UpdateResult } from '../kgUpdate';
import type { RetypeResult } from '../kgRetype';
import type { BacklinkEntry } from '../kgBacklinks';
import type { runShow } from '../kgShow';
import type { ReverseTrackResult, TrackResult } from '../kgTrack';
import type { IngestResponse } from '../kgIngest';
import type { runProject } from '../kgProject';
import type { runProfileCreate, runProfileCreateView, runProfileList, runProfileListView, runProfileRemove, runProfileRemoveView } from '../kgProfile';
import type { LinkIntegrityReport, RepairLinkIntegrityResult } from '@aperas/core/shell/linkIntegrity';

/** What a verb prints: the lines of standard output, the lines of standard error of the verb itself (`errLines`, after the standing conditions and the notes of a write), and the exit status (0, or 1 for a verb that prints its answer and still fails).
 *  Two verbs have a part that only the caller can do, and the output says so:
 *  - `afterNo`: the output ends in a question (the removals a `track` or `ingest` holds back, a file `project` would overwrite). The caller asks it, and on no prints the lines of `afterNo` and ends; on yes it calls again with `force` (and `confirmed`) and prints the lines of that answer. The caller that
 *    does not ask (`--no-prompt`) prints `afterNo` as on no.
 *  - `write`: `project` has a file to write. The caller writes `markdown` to `file` (making its directories), and only after the write succeeded prints the lines of `afterWrite`. */
export interface VerbOutput { lines: string[]; errLines?: string[]; exit: 0 | 1; afterNo?: string[]; write?: FileWrite }

/** The file `project` leaves to the caller, and the line it prints once the file is written. */
export interface FileWrite { file: string; markdown: string; afterWrite: string[] }

/** The answer of a route that asked for ready-made lines (`render`): the stdout lines of the verb, the stderr lines (the standing conditions and the notes of a write, then those of the verb), the exit status, and the parts only the caller can do (`afterNo`, `write` of `VerbOutput`),
 *  present only for the verbs and the cases that have them. */
export interface RenderedAnswer { lines: string[]; errLines: string[]; exit: 0 | 1; afterNo?: string[]; write?: FileWrite }

/** The choices of the CLI that are no part of the operation's request: `format` of `tree`, `text` of `show`, `json` and `verbose` of `check-links`, `confirmed` of `track` and `ingest`. */
export interface RenderOptions {
  format?: 'text' | 'render-tree';
  text?: boolean;
  /** `check-links`: the answer as JSON text, and with the details of every discrepancy. */
  json?: boolean;
  verbose?: boolean;
  /** `track` and `ingest`: the call that follows a yes to the question of the call before it (sent with `force`); what that call printed once (the warnings about READMEs, untracked files and failures) is not printed again. */
  confirmed?: boolean;
}

// -- The standing conditions and the notes of a write ---------------------------------------------------------------------------------------------------

/** The service's two standing conditions, an unresolved flush conflict and a corpus link-integrity finding, which ride on every answer until they clear, regardless of the operation: printed on the caller's own standard error, since the
 *  service is spawned with its output ignored and can make itself heard no other way. This is what makes either one reach the very next call of any kind. */
export function standingLines(res: { conflict?: { content?: string; state?: string }; linkWarning?: string }): string[] {
  const lines: string[] = [];
  if (res.conflict) {
    if (res.conflict.content) lines.push(`[ApeironNgn service] UNRESOLVED CONFLICT (content mirror): ${res.conflict.content}`);
    if (res.conflict.state) lines.push(`[ApeironNgn service] UNRESOLVED CONFLICT (project graphs): ${res.conflict.state}`);
    lines.push(`[ApeironNgn service] ${CONFLICT_RESOLUTION_HINT}`);
  }
  // Same channel, same reason: a link that lost its resolution is invisible in every ordinary rendering, so it has to arrive unasked-for.
  if (res.linkWarning) lines.push(`[ApeironNgn service] LINK INTEGRITY: ${res.linkWarning}`);
  return lines;
}

/** One entry per link a write reported resolving that still isn't in the block's own `.links` afterward (`service.ts#withLinkCheck` attaches these to the result of a mutating operation). */
interface LinkBreakage { blockId: string; blockTitle: string; code: string }

/** A `.threads/`-scoped artifact whose post-write live-block count is over its cap (`service.ts#withLinkCheck`'s other splice-on field). */
interface ThreadSizeWarning { count: number; cap: number; artifactPath: string | null }

/** The notes of a write: the links it resolved that are still missing from `.links` afterward, then the thread over its cap. Built here and not by each verb, so that every operation that carries them, those added later included, reports them. */
export function noteLines(result: unknown): string[] {
  const lines: string[] = [];
  const breakage = (result as { linkBreakage?: LinkBreakage[] } | null)?.linkBreakage;
  if (breakage && breakage.length > 0) {
    lines.push(`[ApeironNgn service] LINK INTEGRITY: this write resolved ${breakage.length} link(s) that are still missing from '.links' afterward:`);
    for (const b of breakage) lines.push(`  • ${b.blockId} — '${b.code}' (${b.blockTitle})`);
    lines.push(`  Re-running the identical write has fixed this before; 'aperas check-links --repair' also re-resolves. See issues/linking.md.`);
  }
  const warning = (result as { threadSize?: ThreadSizeWarning } | null)?.threadSize;
  if (warning) {
    lines.push(`[ApeironNgn service] THREAD SIZE: '${warning.artifactPath ?? '?'}' has ${warning.count} live block(s), over its cap of ${warning.cap} — prune finished tasks whose content has been promoted.`);
  }
  return lines;
}

// -- The lines of each verb -----------------------------------------------------------------------------------------------------------------------------

/** The lines of `aperas tree` for a result of `runTree`: the address of the node, when it has one, then the lines of the render. */
export function treeLines(result: TreeResult): string[] {
  const lines: string[] = [];
  if (result.tree) toText([result.tree], lines);
  return result.address !== null ? [result.address, ...lines] : lines;
}

/** `--format render-tree` is the structured render and needs a view: the render only exists for the view-based renderer. The CLI asks before it calls the service, and `treeOutput` asks again for a call that came as a request. */
export function checkTreeFormat(format: string | undefined, viewRef: string | undefined, hasView: boolean = viewRef !== undefined): void {
  if (format !== undefined && format !== 'text' && format !== 'render-tree') throw new Error(`'--format' must be 'text' or 'render-tree', got '${format}'.`);
  if (format === 'render-tree' && !hasView) throw new Error("'--format render-tree' requires '--view <viewRef>' — the structured render only exists for the view-based renderer.");
}

/** `--detail` is `long` or `short`; a value after the flag that is anything else, or missing, is refused. `given` tells a flag with no value from no flag at all. */
export function checkTreeDetail(detail: string | undefined, given: boolean = detail !== undefined): void {
  if (!given) return;
  if (detail !== 'long' && detail !== 'short') throw new Error(`'--detail' must be 'long' or 'short', got '${detail ?? ''}'.`);
}

/** What `aperas tree` prints: the lines of the render, or with `--format render-tree` the structured render, `{ path, tree }`, as JSON text. A result with no address and no render prints one empty line, as `console.log` of the joined lines always did. */
export function treeOutput(result: TreeResult, format: string | undefined): string[] {
  if (format === 'render-tree') return JSON.stringify({ path: result.path, tree: result.tree }, null, 2).split('\n');
  const lines = treeLines(result);
  return lines.length > 0 ? lines : [''];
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

/** The lines of `aperas insert` for a result of `runInsert`: one for each node it created, or the one for the node it promoted or moved. */
export function insertLines(result: InsertResult): string[] {
  const line = (n: InsertedNode, what: string): string => `aperas://id/${n.id}  [${n.label}]  ${n.title}  (${what})`;
  switch (result.mode) {
    case 'created': return result.created.map((n) => line(n, 'created'));
    case 'promoted': return [line(result.node, 'promoted in place')];
    case 'moved': return [line(result.node, `moved ${result.side} ${result.anchor}`)];
  }
}

/** The line that counts the links of what an insert created, or null when it made none. */
export function insertLinksLine(result: InsertResult): string | null {
  const links = result.mode === 'created' ? result.linkResolution : undefined;
  return links && links.resolved + links.dangling > 0 ? `[aperas insert]   Links: ${links.resolved} resolved, ${links.dangling} dangling, ${links.changed} changed.` : null;
}

/** Everything `aperas insert` prints: the lines of the nodes, then the line that counts the links when there is one. */
export function insertOutput(result: InsertResult): string[] {
  const linksLine = insertLinksLine(result);
  return linksLine !== null ? [...insertLines(result), linksLine] : insertLines(result);
}

/** The line of `aperas path`: the address of the node. */
export function pathLines(result: PathResult): string[] {
  return [result.address];
}

/** The line of `aperas fold`. */
export function foldLines(result: ReturnType<typeof runFold>): string[] {
  return [`[aperas fold] Folded ${result.id}.`];
}

/** The lines of `aperas zoom`: the address of the node when it has one, then its line with the view it is the root of. */
export function zoomLines(result: ReturnType<typeof runZoom>): string[] {
  const line = `${result.id}  [${result.label}]  ${result.title}  (view '${result.view}' rooted here)`;
  return result.address !== null ? [result.address, line] : [line];
}

/** The line of `aperas remove`, with the path as it was typed. */
export function removeLines(path: string, result: ReturnType<typeof runRemove>): string[] {
  return [`[aperas remove] Tombstoned '${path}' (${result.id}).`];
}

/** The lines of `aperas revive`, with the path as it was typed: the line of the block, then one for each link that was skipped. */
export function reviveLines(path: string, result: ReturnType<typeof runRevive>): string[] {
  return [
    `[aperas revive] Revived '${path}' (${result.id}) under ${result.parent}. Its links are made again from its text; its props are not restored (the tombstone released them, so whether it had any cannot be told).`,
    ...(result.skipped ?? []).map((s) => `[aperas revive] Link skipped — "${s.link}" ${s.reason}.`),
  ];
}

/** The lines of `aperas update`, with the path as it was typed: what the reconcile did (or the text-only note), then the count of links when it made any. */
export function updateLines(path: string, result: UpdateResult): string[] {
  const lines = [result.reconciled
    ? `[aperas update] Reconciled '${path}': ${result.matched} matched, ${result.moved} moved, ${result.changed} changed, ${result.added} added, ${result.removed} removed.`
    : `[aperas update] Updated '${path}' (--text-only: overflow prepended, no reconciliation).`];
  const links = result.linkResolution;
  if (links.resolved + links.dangling > 0) lines.push(`[aperas update]   Links: ${links.resolved} resolved, ${links.dangling} dangling, ${links.changed} changed.`);
  return lines;
}

/** The lines of `aperas retype`: the conversion, the old and new titles, the new text and the props dropped when there are any, and the warning with the follow-up when no title could be derived. */
export function retypeLines(r: RetypeResult): string[] {
  const lines = [`[aperas retype] ${r.id}: ${r.fromType} -> ${r.toType}`, `  was: ${r.fromTitle}`, `  now: ${r.toTitle}`];
  if (r.toText !== undefined) lines.push(`  text now: ${r.toText}`);
  if (r.droppedProps.length > 0) lines.push(`  dropped ${r.fromType}-only prop(s): ${r.droppedProps.join(', ')}`);
  if (r.untitled) {
    lines.push(`  WARNING: no title could be derived, so it now reads as its own id — nothing to fold/cut was found.`);
    lines.push(`  Supply the words with a follow-up:`);
    lines.push(`    printf '**<term>**: <text>' | aperas update ${r.id} --text-only`);
  }
  return lines;
}

/** The lines of `aperas backlinks`: one for each link that targets the node, or the note that there is none. */
export function backlinksLines(entries: BacklinkEntry[]): string[] {
  if (entries.length === 0) return ['[aperas backlinks] No backlinks found.'];
  return entries.map(({ linkId, label, title, text }) => `${linkId}  [${label}]  ${title}${text !== undefined ? `  ║  ${text}` : ''}`);
}

/** The text a line list stands for when it is cut at its newlines: each element is printed followed by a newline, so text that ends in none gets one, and the empty text prints nothing. */
function linesOfText(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines;
}

/** The lines of `aperas show`: the stored document as JSON text, or with `--text` the node's exact stored `text`, undecorated (cut at its newlines, with the newline the print adds at its end). */
export function showLines(doc: ReturnType<typeof runShow>, text: boolean): string[] {
  if (text) return linesOfText(typeof doc.text === 'string' ? doc.text : '');
  return JSON.stringify(doc, null, 2).split('\n');
}

/** What the result of a `flush` says: whether it clobbered, and what the sweep that rides on it pruned and tombstoned. */
export interface FlushResult { clobbered: boolean; prunedTombstones?: number; tombstonedContainers?: number }

/** The line of `aperas flush`. */
export function flushLines(result: FlushResult): string[] {
  const gcParts: string[] = [];
  if (result.prunedTombstones) gcParts.push(`${result.prunedTombstones} unreachable tombstone(s) pruned`);
  if (result.tombstonedContainers) gcParts.push(`${result.tombstonedContainers} vacuous container(s) tombstoned`);
  let note = '';
  if (result.clobbered) note = gcParts.length > 0 ? ` (clobbered — ${gcParts.join(', ')})` : ' (clobbered — any on-disk divergence was overwritten)';
  else if (gcParts.length > 0) note = ` (${gcParts.join(', ')})`;
  return [`[aperas flush] Flushed${note}.`];
}

/** What the result of a `reload` says: what it read, and what the sweep that rides on it pruned and tombstoned. */
export interface ReloadResult { recordCount: number; documentCount: number; prunedTombstones: number; tombstonedContainers: number }

/** The line of `aperas reload`. */
export function reloadLines(result: ReloadResult): string[] {
  const gcParts: string[] = [];
  if (result.prunedTombstones) gcParts.push(`${result.prunedTombstones} unreachable tombstone(s) pruned`);
  if (result.tombstonedContainers) gcParts.push(`${result.tombstonedContainers} vacuous container(s) tombstoned`);
  return [`[aperas reload] Reloaded ${result.recordCount} record(s), ${result.documentCount} document(s).${gcParts.length > 0 ? ` GC: ${gcParts.join(', ')}.` : ''}`];
}

/** Prints the lines of a verb as the CLI does: the lines of standard output with `console.log`, those of standard error with `console.warn`, each followed by a newline. */
export function printLines(out: Pick<VerbOutput, 'lines' | 'errLines'>): void {
  for (const line of out.errLines ?? []) console.warn(line);
  for (const line of out.lines) console.log(line);
}

// -- check-links and profile ----------------------------------------------------------------------------------------------------------------------------

/** What `aperas check-links` prints: with `--json` the report or the result of the repair as JSON text; of a repair, the summary; else the `Scanned` line on standard output and, unless the pass is clean, the warning groups and the discrepancies on standard error, each group in
 *  the order of its list, with the details of a discrepancy added by `--verbose`. */
export function checkLinksOutput(repair: boolean, result: LinkIntegrityReport | RepairLinkIntegrityResult, options: RenderOptions = {}): VerbOutput {
  const asJson = options.json === true;
  if (asJson) return { lines: JSON.stringify(result, null, 2).split('\n'), exit: 0 };
  if (repair) {
    const r = result as RepairLinkIntegrityResult;
    return {
      lines: [
        `[ApeironNgn check-links] Repair sweep completed.`,
        `  Discrepancies before: ${r.reportBefore.discrepancies.length}`,
        `  Repaired artifacts: ${r.repairedArtifacts.length}`,
        `  Discrepancies after: ${r.reportAfter.discrepancies.length}`,
        // Repair never touches these (it re-resolves only the blocks named in the discrepancies).
        `  Links whose target names no node (left as they are): ${r.reportAfter.unresolvedTargets.length}`,
        `  References to a missing or tombstoned id (left as they are): ${r.reportAfter.deadIdTargets.length}`,
        `  References not in the id form (left as they are): ${r.reportAfter.nonIdForms.length}`,
        `  Placeholders that nothing has replaced: ${r.reportAfter.placeholders.length}`,
      ],
      exit: 0,
    };
  }
  const report = result as LinkIntegrityReport;
  const lines = [`[ApeironNgn check-links] Scanned ${report.totalLiveBlocks} live blocks (${report.blocksWithLinkText} with internal link text).`];
  const unresolved = report.unresolvedTargets;
  const { deadIdTargets, nonIdForms, placeholders } = report;
  if (report.discrepancies.length === 0 && unresolved.length === 0 && deadIdTargets.length === 0 && nonIdForms.length === 0 && placeholders.length === 0) {
    lines.push(`[ApeironNgn check-links] Clean pass: 0 link integrity discrepancies found.`);
    return { lines, exit: 0 };
  }
  const warn: string[] = [];
  if (unresolved.length > 0) {
    warn.push(`[ApeironNgn check-links] WARNING: Found ${unresolved.length} stored link(s) whose target names no node (--repair leaves these alone):`);
    for (const u of unresolved) {
      warn.push(`  • Node ${u.blockId} (${u.artifactPath ?? 'unknown'}): ${u.kind}`);
      warn.push(`    Link: ${u.linkId}${u.linkText !== undefined ? ` "${u.linkText}"` : ''}`);
      warn.push(`    Target: ${u.targetId ?? '(none)'}`);
    }
  }
  if (deadIdTargets.length > 0) {
    warn.push(`[ApeironNgn check-links] WARNING: Found ${deadIdTargets.length} reference(s) to an id that names no live node (--repair leaves these alone):`);
    for (const d of deadIdTargets) {
      warn.push(`  • Node ${d.blockId} (${d.artifactPath ?? 'unknown'})${d.field === 'description' ? ' description' : ''}: ${d.kind}${d.linkText !== undefined ? ` "${d.linkText}"` : ''}`);
      warn.push(`    Target: aperas://id/${d.targetId}`);
    }
  }
  if (nonIdForms.length > 0) {
    warn.push(`[ApeironNgn check-links] WARNING: Found ${nonIdForms.length} reference(s) stored in a form other than aperas://id/<ID> (--repair leaves these alone):`);
    for (const n of nonIdForms) {
      warn.push(`  • Node ${n.blockId} (${n.artifactPath ?? 'unknown'})${n.field === 'description' ? ' description' : ''}${n.linkText !== undefined ? ` "${n.linkText}"` : ''}`);
      warn.push(`    Written as: ${n.code}`);
    }
  }
  if (placeholders.length > 0) {
    warn.push(`[ApeironNgn check-links] WARNING: Found ${placeholders.length} placeholder(s) that nothing has replaced (--repair leaves these alone):`);
    for (const p of placeholders) warn.push(`  • ${p.id} [${p.kind}] ${p.title}${p.artifactPath ? ` (${p.artifactPath})` : ''}`);
  }
  if (report.discrepancies.length > 0) {
    warn.push(`[ApeironNgn check-links] WARNING: Found ${report.discrepancies.length} link integrity discrepancies:`);
    for (const disc of report.discrepancies) {
      warn.push(`  • Node ${disc.blockId} (${disc.artifactPath ?? 'unknown'}): ${disc.missingCodes.length} missing link(s)`);
      warn.push(`    Title: ${disc.blockTitle}`);
      warn.push(`    Missing codes: ${disc.missingCodes.join(', ')}`);
      if (options.verbose === true) {
        warn.push(`    Text snippet: ${disc.blockText}`);
        warn.push(`    Actual links: ${JSON.stringify(disc.resolvedLinks)}`);
      }
    }
  }
  return { lines, errLines: warn, exit: 0 };
}

/** What `aperas profile` prints for each of its six operations. A name that has no profile or view to remove prints its line and still fails (`exit` 1). */
export function profileOutput(req: ServiceRequest & { op: ProfileOp }, result: unknown): VerbOutput {
  switch (req.op) {
    case 'profileCreate': return { lines: [`[aperas profile] Created '${req.handle}' (${(result as ReturnType<typeof runProfileCreate>).id}).`], exit: 0 };
    case 'profileList': {
      const r = result as ReturnType<typeof runProfileList>;
      if ('profiles' in r) {
        if (r.profiles.length === 0) return { lines: ['[aperas profile] No profiles yet.'], exit: 0 };
        return { lines: r.profiles.map((p) => `${p.handle}  [${p.kind ?? '-'}]  ${p.name ?? ''}  (${p.viewCount} view(s))  ${p.id}`), exit: 0 };
      }
      return {
        lines: [
          `${r.handle}  [${r.kind ?? '-'}]  ${r.name ?? ''}  ${r.id}`,
          ...r.preferences.map((pref) => `  ${pref.key} = ${pref.value}`),
          ...r.views.map((v) => `  view: ${v.id}  ${v.name ?? ''}`),
        ],
        exit: 0,
      };
    }
    case 'profileRemove': {
      const r = result as ReturnType<typeof runProfileRemove>;
      return r.removed ? { lines: [`[aperas profile] Removed '${req.handle}' (and ${r.viewsRemoved} view(s) it owned).`], exit: 0 } : { lines: [`[aperas profile] No profile '${req.handle}' found.`], exit: 1 };
    }
    case 'profileCreateView': return { lines: [`[aperas profile] Created view '${req.name}' (${(result as ReturnType<typeof runProfileCreateView>).id}) under profile '${req.profileHandle}'.`], exit: 0 };
    case 'profileListView': {
      const r = result as ReturnType<typeof runProfileListView>;
      if ('views' in r) {
        if (r.views.length === 0) return { lines: ['[aperas profile] No views yet.'], exit: 0 };
        return { lines: r.views.map((v) => `${v.name}  profile: ${v.profileHandle ?? '?'}  (${v.unfoldCount} unfold(s))  ${v.id}`), exit: 0 };
      }
      return { lines: [`${r.name}  profile: ${r.profileHandle ?? '?'}  ${r.id}`, ...r.unfolds.map((u) => `  unfolds: ${u}`)], exit: 0 };
    }
    case 'profileRemoveView': {
      const r = result as ReturnType<typeof runProfileRemoveView>;
      return r.removed ? { lines: [`[aperas profile] Removed view '${req.name}'.`], exit: 0 } : { lines: [`[aperas profile] No view '${req.name}' found.`], exit: 1 };
    }
  }
}

// -- track, ingest and project ---------------------------------------------------------------------------------------------------------------------------

const trackedLine = (verb: 'track' | 'ingest', r: Pick<TrackResult, 'trackedCount' | 'skippedCount' | 'renamed' | 'removed'>): string =>
  `[aperas ${verb}] Tracked ${r.trackedCount} artifact(s), skipped ${r.skippedCount} unchanged${r.renamed !== undefined ? `, ${r.renamed} renamed, ${r.removed} removed` : ''}.`;

const readmeLines = (verb: 'track' | 'ingest', paths: string[]): string[] =>
  paths.map((p) => `[aperas ${verb}] '${p}' is a README — it's absorbed into its FolderNode, not tracked as an ordinary artifact. Skipping.`);

/** What `aperas track` prints for a result of `runTrack`: the warnings about READMEs on standard error (unless `confirmed`), then, when a sweep holds removals back (and no `force`), the list of them and the question (`afterNo`: the line that nothing was removed, and the count), else the count. */
export function trackOutput(result: TrackResult, force: boolean, confirmed: boolean = false): VerbOutput {
  const errLines = confirmed ? [] : readmeLines('track', result.skippedReadmes);
  const pending = result.pendingRemovals ?? [];
  if (!force && pending.length > 0) {
    return {
      lines: ['', '[aperas track] The following would be permanently removed (no matching file found on disk):', ...pending.map((p) => `  '${p}'`)],
      errLines,
      exit: 0,
      afterNo: ['[aperas track] Skipped — nothing was removed. Re-run with --force, or answer yes, to apply.', trackedLine('track', result)],
    };
  }
  return { lines: [trackedLine('track', result)], errLines, exit: 0 };
}

/** What `aperas track --reverse` prints: the three lists of what `project` has not caught up to, or that everything is up to date. */
export function reverseTrackLines(result: ReverseTrackResult): string[] {
  if (result.neverProjected.length === 0 && result.changed.length === 0 && result.staleOnDisk.length === 0) return ['[aperas track --reverse] Everything is projected and up to date.'];
  const lines: string[] = [];
  if (result.neverProjected.length > 0) {
    lines.push('[aperas track --reverse] Never projected (aperas project has never written these):');
    for (const e of result.neverProjected) lines.push(`  [${e.kind}] '${e.path}'`);
  }
  if (result.changed.length > 0) {
    lines.push('[aperas track --reverse] Changed since last projection:');
    for (const e of result.changed) lines.push(`  [${e.kind}] '${e.path}'`);
  }
  if (result.staleOnDisk.length > 0) {
    lines.push('[aperas track --reverse] Removed in-graph but still on disk (aperas project never deletes — remove manually if intended):');
    for (const p of result.staleOnDisk) lines.push(`  '${p}'`);
  }
  return lines;
}

/** The lines of what an ingest committed: the artifacts it ingested (or that none needed it), the anchors it dropped, the rebuilt folders and the artifacts whose links it re-resolved. */
export function ingestCommittedLines(ingested: IngestResponse['ingested'], result: IngestResponse): string[] {
  const lines: string[] = [];
  if (ingested.length === 0) {
    lines.push('[aperas ingest] No artifacts required ingestion.');
  } else {
    for (const r of ingested) {
      const recon = r.reconciliation;
      const reconSummary = recon ? ` (reconciled: ${recon.matched} matched, ${recon.moved} moved, ${recon.changed} changed, ${recon.added} added, ${recon.removed} removed)` : '';
      lines.push(`[aperas ingest] Ingested '${r.path}' fractal tree (${r.blockCount} blocks)${reconSummary}.`);
      for (const d of r.droppedGivenIds ?? []) lines.push(`[aperas ingest]   The anchor of '${d.title}' [${d.type}] names ${d.id}, which it does not keep: ${d.reason}. The block gets a new id.`);
      const links = r.linkResolution;
      if (links.resolved + links.dangling > 0) lines.push(`[aperas ingest]   Links: ${links.resolved} resolved, ${links.dangling} dangling, ${links.changed} changed.`);
    }
  }
  for (const d of result.droppedGivenIds) lines.push(`[aperas ingest]   The anchor of '${d.title}' [${d.type}] in '${d.path}' names ${d.id}, which it does not keep: ${d.reason}. The block gets a new id.`);
  lines.push(`[aperas ingest] Rebuilt FolderNode structural tree (${result.folderCount} folder(s), ${result.renamed} renamed, ${result.removed} removed).`);
  if (result.retriedDanglingRefs.length > 0) {
    lines.push(`[aperas ingest] Re-resolved links in ${result.retriedDanglingRefs.length} artifact(s) whose own text didn't change but a target they reference just did: ${result.retriedDanglingRefs.join(', ')}.`);
  }
  return lines;
}

/** What `aperas ingest` prints for a result of `runIngest`: the count of the track it folded in, the warnings (READMEs, untracked files, failures) on standard error unless `confirmed`, then either what it committed, or, when removals are held back (and no `force`), the list of them and the
 *  question (`afterNo`: the line that nothing was removed, then what it committed). */
export function ingestOutput(result: IngestResponse, force: boolean, confirmed: boolean = false): VerbOutput {
  const errLines: string[] = [];
  if (!confirmed) {
    errLines.push(...readmeLines('ingest', result.skippedReadmes));
    for (const p of result.untracked) errLines.push(`[aperas ingest] '${p}' is not tracked yet — skipping (run aperas track, or pass --track, or pass it directly to aperas ingest).`);
    // One file failing mid-batch no longer aborts the rest: this is the full account of what didn't ingest (issues/core.md's "multi-artifact kg:ingest isn't transactional").
    for (const f of result.failed) errLines.push(`[aperas ingest] '${f.path}' failed to ingest — ${f.error}`);
  }
  const lines: string[] = [];
  if (result.trackResult) lines.push(trackedLine('ingest', result.trackResult));
  const pendingArtifacts = result.ingested.filter((r) => r.pendingConfirmation);
  const committed = ingestCommittedLines(result.ingested.filter((r) => !r.pendingConfirmation), result);
  const pendingTrackedRemovals = result.trackResult?.pendingRemovals ?? [];
  if (!force && (pendingArtifacts.length > 0 || result.pendingFolderRemovals.length > 0 || pendingTrackedRemovals.length > 0)) {
    lines.push('', '[aperas ingest] The following would be permanently removed:');
    for (const r of pendingArtifacts) {
      lines.push(`  '${r.path}':`);
      const preview = r.pendingConfirmation!.slice(0, 10);
      for (const t of preview) lines.push(`    - [${t.type ?? '?'}] ${t.title ?? t.blockId}`);
      if (r.pendingConfirmation!.length > preview.length) lines.push(`    ...and ${r.pendingConfirmation!.length - preview.length} more`);
    }
    for (const p of result.pendingFolderRemovals) lines.push(`  '${p}' (folder)`);
    for (const p of pendingTrackedRemovals) lines.push(`  '${p}' (untracked from disk)`);
    return { lines, errLines, exit: 0, afterNo: ['[aperas ingest] Skipped — nothing was removed. Re-run with --force, or answer yes, to apply.', ...committed] };
  }
  return { lines: [...lines, ...committed], errLines, exit: 0 };
}

/** What `aperas project` prints for a result of `runProject`, with the path as it was typed. A file that changed on disk is a question (`afterNo`: the line that nothing was written); a dry run prints the markdown; a real write is left to the caller (`write`): the file, the markdown, and the line
 *  that says it is done, which the caller prints once the write succeeded. */
export function projectOutput(path: string, result: ReturnType<typeof runProject>, dryRun: boolean): VerbOutput {
  if ('conflict' in result) {
    return {
      lines: ['', `[aperas project] '${path}' has changed on disk since this artifact/folder's last known content (a hand-edit, an external tool, or it was never read from disk at all) — projecting now would overwrite it.`],
      exit: 0,
      afterNo: ['[aperas project] Skipped — nothing was written. Re-run with --force, or answer yes, to overwrite.'],
    };
  }
  // A dry run prints the bytes the write would: each element is followed by a newline, so the markdown that ends in a newline gives its lines without the empty one that the split leaves after it.
  if (dryRun) {
    const lines = result.markdown.split('\n');
    if (result.markdown.endsWith('\n')) lines.pop();
    return { lines, exit: 0 };
  }
  return { lines: [], exit: 0, write: { file: result.targetFile, markdown: result.markdown, afterWrite: [`[aperas project] Projected '${path}' to '${result.targetFile}'.`] } };
}

// -- The operations that have ready-made lines ----------------------------------------------------------------------------------------------------------

/** The operations of `aperas profile`. */
export const PROFILE_OPS = ['profileCreate', 'profileList', 'profileRemove', 'profileCreateView', 'profileListView', 'profileRemoveView'] as const satisfies readonly ServiceRequest['op'][];
export type ProfileOp = (typeof PROFILE_OPS)[number];

/** The operations whose lines this file builds: every verb that prints. `search` and `service status` the CLI does not print through this file. */
export const RENDER_OPS = [
  'tree', 'unfold', 'resolve', 'insert', 'path', 'fold', 'zoom', 'remove', 'revive', 'update', 'backlinks', 'retype', 'flush', 'reload', 'show',
  'checkLinks', 'track', 'trackReverse', 'ingest', 'project', ...PROFILE_OPS,
] as const satisfies readonly ServiceRequest['op'][];
export type RenderOp = (typeof RENDER_OPS)[number];
export const isRenderOp = (op: string): op is RenderOp => (RENDER_OPS as readonly string[]).includes(op);

/** The request fields that choose what a verb prints and are no part of the operation: `format` of `tree`, `text` of `show`, `json` and `verbose` of `check-links`, `confirmed` of `track` and `ingest`. They travel with `render`, in the body of a route, and are taken out before the request is built. */
export const RENDER_OPTION_FIELDS: Readonly<Partial<Record<RenderOp, readonly string[]>>> = { tree: ['format'], show: ['text'], checkLinks: ['json', 'verbose'], track: ['confirmed'], ingest: ['confirmed'] };

/** The stdout lines of the verb of a request, from its result. `options` carries the choices of the CLI that are no field of the request. A result that is a refusal in its own right (`resolve` of a path that names no node) throws the message the CLI ends in. */
export function verbOutput(req: ServiceRequest & { op: RenderOp }, result: unknown, options: RenderOptions = {}): VerbOutput {
  switch (req.op) {
    case 'checkLinks': return checkLinksOutput(req.repair, result as LinkIntegrityReport | RepairLinkIntegrityResult, options);
    case 'track': return trackOutput(result as TrackResult, req.force, options.confirmed === true);
    case 'ingest': return ingestOutput(result as IngestResponse, req.force, options.confirmed === true);
    case 'project': return projectOutput(req.path, result as ReturnType<typeof runProject>, req.dryRun);
    case 'profileCreate': case 'profileList': case 'profileRemove': case 'profileCreateView': case 'profileListView': case 'profileRemoveView': return profileOutput(req, result);
    default: return { lines: verbLines(req, result, options), exit: 0 };
  }
}

function verbLines(req: ServiceRequest & { op: Exclude<RenderOp, 'checkLinks' | 'track' | 'ingest' | 'project' | ProfileOp> }, result: unknown, options: RenderOptions): string[] {
  switch (req.op) {
    case 'tree': checkTreeFormat(options.format, req.viewRef); return treeOutput(result as TreeResult, options.format);
    case 'unfold': return unfoldLines(result as UnfoldResult);
    case 'resolve': return resolveLines(result as ResolveResult);
    case 'insert': return insertOutput(result as InsertResult);
    case 'path': return pathLines(result as PathResult);
    case 'fold': return foldLines(result as ReturnType<typeof runFold>);
    case 'zoom': return zoomLines(result as ReturnType<typeof runZoom>);
    case 'remove': return removeLines(req.path, result as ReturnType<typeof runRemove>);
    case 'revive': return reviveLines(req.path, result as ReturnType<typeof runRevive>);
    case 'update': return updateLines(req.path, result as UpdateResult);
    case 'backlinks': return backlinksLines(result as BacklinkEntry[]);
    case 'retype': return retypeLines(result as RetypeResult);
    case 'flush': return flushLines(result as FlushResult);
    case 'reload': return reloadLines(result as ReloadResult);
    case 'show': return showLines(result as ReturnType<typeof runShow>, options.text === true);
    case 'trackReverse': return reverseTrackLines(result as ReverseTrackResult);
  }
}

/** The answer of a route that asked for ready-made lines: the lines of the verb, and the lines of standard error the CLI prints before them, the standing conditions first and the notes of a write after them. */
export function renderAnswer(req: ServiceRequest & { op: RenderOp }, done: { result: unknown; conflict?: { content?: string; state?: string }; linkWarning?: string }, options: RenderOptions = {}): RenderedAnswer {
  const out = verbOutput(req, done.result, options);
  return {
    lines: out.lines,
    errLines: [...standingLines(done), ...noteLines(done.result), ...(out.errLines ?? [])],
    exit: out.exit,
    ...(out.afterNo !== undefined ? { afterNo: out.afterNo } : {}),
    ...(out.write !== undefined ? { write: out.write } : {}),
  };
}
