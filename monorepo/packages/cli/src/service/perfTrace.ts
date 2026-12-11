/**
 * The nodes an operation acted on, for its line of `perf.jsonl` (`perfAccount.ts`): made only while the detail log is on, so an operation costs nothing more with it off.
 *
 * A trace is begun before the operation runs, which resolves the references of the request (a node removed by the operation still resolves), and finished after it, which adds
 * what only the end knows: the nodes an `insert` created, the artifacts a `track` or an `ingest` holds once it ran. A reference that does not resolve is kept as it was given, so a
 * failed operation still says what it was asked to act on. Each role holds one id, or for a list, its count and its first few ids (`TRACE_FIRST`), so that a line stays small:
 *   {"k":"op","n":"insert","ms":118.2,"ok":true,"ids":{"parent":"BlockNode:00E8…","anchor":"BlockNode:00E8…","created":{"n":12,"first":["BlockNode:…", …]}}}
 */
import { nodeExists, type Db } from '@aperas/core/shell/db';
import { resolveDeepPath } from '@aperas/core/shell/resolve';
import { nodeKindFromId } from '@aperas/core/shell/nodeIds';
import type { ServiceRequest } from './serviceProtocol';

/** How many ids of a list a line names; the count says how many there were. */
export const TRACE_FIRST = 5;
/** The longest reference a line keeps as given, when it does not resolve (a path, a name). */
export const TRACE_REF_MAX = 160;

/** One list of a line: how many ids, and the first of them. */
export interface TraceList { n: number; first: string[] }
/** The roles of a line (`target`, `parent`, `anchor`, `view`, `created`, `artifact`, `artifacts`), each one id or reference, or a list. */
export type TraceIds = Record<string, string | TraceList>;

/** The kinds of node a trace names among what an operation created: the ones a reader addresses, not the records held inside them. */
const NAMED_KINDS = new Set(['BlockNode', 'ArtifactNode', 'FolderNode', 'TreeView', 'Profile']);

const cut = (ref: string): string => (ref.length > TRACE_REF_MAX ? `${ref.slice(0, TRACE_REF_MAX)}…` : ref);

export function traceList(ids: readonly string[]): TraceList {
  return { n: ids.length, first: ids.slice(0, TRACE_FIRST) };
}

/** The id `ref` names, or `ref` itself (cut) when it names none or the resolution refuses (an ambiguous segment). */
function idOf(store: Db, ref: string, base?: string): string {
  try {
    return resolveDeepPath(store, ref, base === undefined ? {} : { base }) ?? cut(ref);
  } catch {
    return cut(ref);
  }
}

/** The id of the view `viewRef` names, read only: the default view when none is named (a request that mints it is traced by its name). */
function viewOf(store: Db, viewRef: string | undefined): string {
  const ref = viewRef ?? 'default';
  try {
    if (nodeExists(store, ref) && nodeKindFromId(ref) === 'TreeView') return ref;
    return store.maps.viewByName(ref) ?? cut(ref);
  } catch {
    return cut(ref);
  }
}

export class OpTrace {
  private readonly ids: TraceIds = {};
  private readonly req: ServiceRequest;
  private createdIds: string[] = [];

  /** Resolves the references of `req` against `store` as it is before the operation. */
  constructor(store: Db, req: ServiceRequest) {
    this.req = req;
    const ids = this.ids;
    switch (req.op) {
      case 'update':
      case 'remove':
      case 'revive':
      case 'retype':
        ids.target = idOf(store, req.path, req.base);
        break;
      case 'insert': {
        // With a body the path names the parent; without one it names the node moved or promoted.
        ids[req.markdown === undefined ? 'target' : 'parent'] = idOf(store, req.path, req.base);
        const anchor = req.after ?? req.before;
        if (anchor !== undefined) ids.anchor = idOf(store, anchor, req.base);
        break;
      }
      case 'show':
      case 'backlinks':
        ids.target = idOf(store, req.pathArg);
        break;
      case 'path':
        ids.target = idOf(store, req.idArg);
        break;
      case 'tree':
        if (req.pathArg !== undefined) ids.target = idOf(store, req.pathArg);
        if (req.viewRef !== undefined || req.pathArg === undefined) ids.view = viewOf(store, req.viewRef);
        break;
      case 'zoom':
      case 'unfold':
      case 'fold':
        ids.target = idOf(store, req.ref);
        if (!(req.op === 'unfold' && req.peek)) ids.view = viewOf(store, req.viewRef);
        break;
      case 'project':
        ids.artifact = idOf(store, req.path);
        break;
      case 'resolve':
        ids.targets = traceList(req.paths.slice(0, TRACE_FIRST).map((p) => idOf(store, p, req.base)));
        (ids.targets as TraceList).n = req.paths.length;
        break;
      default:
        break; // `track` and `ingest` are traced at the end; the rest act on no node a request names
    }
  }

  /** The nodes a write created, from the nodes it named (`touched`) less the ones that were there before it (`existed`). */
  created(touched: Iterable<string>, existed: ReadonlySet<string>): void {
    for (const id of touched) if (!existed.has(id) && NAMED_KINDS.has(nodeKindFromId(id))) this.createdIds.push(id);
  }

  /** The roles of the line, with what the end of the operation knows; nothing when the operation names no node. */
  finish(store: Db): TraceIds | undefined {
    const req = this.req;
    if (req.op === 'track' || req.op === 'ingest') {
      // The artifacts a track or an ingest holds exist only once it ran.
      const first = req.paths.slice(0, TRACE_FIRST).map((p) => idOf(store, p));
      this.ids.artifacts = { n: req.paths.length, first };
    }
    if (this.createdIds.length > 0) this.ids.created = traceList(this.createdIds);
    return Object.keys(this.ids).length > 0 ? this.ids : undefined;
  }
}
