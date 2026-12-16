/**
 * ApeironNgn shared service wire protocol (Aperas-apeironngn-design.md §4 rollout step 5) —
 * newline-delimited JSON, one request per connection. `JSON.stringify` always escapes an embedded
 * `\n`, so splitting received bytes on `\n` is safe framing with no parser beyond a string split.
 */

/** How to resolve a flush conflict (`ServiceResponse`'s `conflict` field, `flushGraph`'s own doc
 *  comment in `service.ts`) — one shared string, not duplicated as literal text in the two places
 *  that need it: `service.ts` appends it to the error thrown by whichever request directly hits the
 *  conflict for the first time (that response never carries `conflict` — it's `ok: false`, so
 *  nothing else would ever tell that particular caller how to resolve it), and
 *  `serviceClient.ts#reportConflict` prints it once alongside every *later* response that's still
 *  carrying the same unresolved conflict (those carry only the "what diverged" description in
 *  `conflict.content`/`conflict.state`, deliberately without this repeated inline each time). */
export const CONFLICT_RESOLUTION_HINT =
  "Resolve with: npm run aperas -- flush --clobber (keep this service's pending local changes, overwrite disk) or " +
  "npm run aperas -- reload --discard (keep disk's current content, drop the pending local changes) — note the " +
  "'--' before the verb, required by npm itself.";

import { STORED_SHAPE } from '@aperas/core/storedShape';

/** The environment variable that tells a service being started to accept a load that did not read the mirror in full (`aperas service start --start-anyway`). */
export const START_ANYWAY_ENV = 'APERAS_START_ANYWAY';

/** The number of this wire protocol (design/packaging.md, "The identity of the service"): raised by hand when the shape of a request or a response changes so that an older
 *  client and a newer service, or the reverse, refuse each other instead of misreading one another. Protocol 1 identified a service by its two roots; protocol 2 by its project id and the list of its (apeiron, artifacts) pairs; from protocol 4 on, `tree`, `resolve`, `insert`, `path` and `unfold` answer with data, and the CLI builds the text for the terminal; protocol 5 adds the field `graph` to the operations on a graph's content, the fields `flush` and `reload` to the requests of the HTTP routes, and the routes `GET …/ping` and `POST …/handshake`. */
export const PROTOCOL = 5;

/** The number of the stored shape this code reads and writes (`@aperas/core/storedShape`), beside `PROTOCOL`: a client and a service of another shape refuse each other, and a service refuses to start on a mirror of another shape. */
export { STORED_SHAPE };

/**
 * The operations a service answers, in the order of `ServiceRequest` below. The handshake carries them (a client and a service whose lists differ refuse each other, naming the operations), so a changed set of operations needs no number to be raised by hand;
 * the check of types after the list fails to compile while the list and `ServiceRequest` differ. A change of the shape of a request or of a result that keeps its operation's name still raises `PROTOCOL`.
 */
export const SERVICE_OPS = [
  'ping', 'reload', 'flush', 'track', 'trackReverse', 'ingest', 'unfold', 'fold', 'zoom', 'resolve', 'insert', 'update', 'remove', 'revive', 'retype', 'project', 'tree', 'path', 'backlinks', 'show',
  'profileCreate', 'profileList', 'profileRemove', 'profileCreateView', 'profileListView', 'profileRemoveView', 'checkLinks', 'perf', 'search',
] as const;

/** One mirror of a project as the handshake compares it: the real paths (`realpath`) of its `apeiron` and `artifacts` directories; `artifacts` is "" for a mirror with no projection. */
export interface GraphPair {
  apeiron: string;
  artifacts: string;
}

/** The identity of a project as the handshake compares it: its `projectId` and the list of its real pairs (compared as a set, whatever the order). */
export interface ProjectIdentity {
  projectId: string;
  pairs: GraphPair[];
}

/** What a client says of itself on every request: the identity of the project it resolved, and the protocol it speaks. The service refuses a request without
 *  it, with another protocol, or whose project is not the one it serves. */
export interface ClientIdentity extends ProjectIdentity {
  protocol: number;
  /** The stored shape this code reads and writes. */
  storedShape: number;
  /** The operations this code sends, `SERVICE_OPS`. */
  ops: string[];
}

/** What a service says of itself in its lock and in its answer to `ping`: the identity of the project it serves, its version, its protocol and the fingerprint of the code it
 *  runs. A client refuses, before any command, a service whose answer lacks these (older code) or whose project is not the one it resolved. */
export interface ServiceIdentity extends ProjectIdentity {
  version: string;
  protocol: number;
  /** The stored shape and the operations of the code the service runs (the handshake of piece 3 of Batch 19). */
  storedShape: number;
  ops: string[];
  codeFingerprint: string;
}

/** The answer to `ping`: the service's identity, with `pong`. */
export type PingResult = ServiceIdentity & { pong: true };

/** A request as it travels: the op with the client's identity beside it. Only the socket needs the envelope; the in-service HTTP listener calls the ops directly. */
export type ServiceEnvelope = ServiceRequest & { client: ClientIdentity };

const pairKey = (pair: GraphPair): string => `${pair.apeiron}\u0000${pair.artifacts}`;
const showPair = (pair: GraphPair): string => `${pair.apeiron} (artifacts ${pair.artifacts === '' ? 'none' : pair.artifacts})`;

/** How two sets of operations differ, or null when they are one: the operations that only one side has, named. */
export function opsDifference(served: readonly string[], other: readonly string[], labels: { served: string; other: string }): string | null {
  const onlyServed = served.filter((op) => !other.includes(op));
  const onlyOther = other.filter((op) => !served.includes(op));
  if (onlyServed.length === 0 && onlyOther.length === 0) return null;
  const parts: string[] = [];
  if (onlyServed.length > 0) parts.push(`only ${labels.served} has ${onlyServed.join(', ')}`);
  if (onlyOther.length > 0) parts.push(`only ${labels.other} has ${onlyOther.join(', ')}`);
  return `the operations differ: ${parts.join('; and ')}`;
}

/** Whether `value` carries the fields of an identity: a string `projectId` and a list of pairs of strings. */
export function hasProjectIdentity(value: unknown): value is ProjectIdentity {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<ProjectIdentity>;
  return typeof v.projectId === 'string' && Array.isArray(v.pairs) && v.pairs.every((p) => typeof p === 'object' && p !== null && typeof p.apeiron === 'string' && typeof p.artifacts === 'string');
}

/** The pairs of an identity, sorted, for a stable text. */
export function sortedPairs(pairs: readonly GraphPair[]): GraphPair[] {
  return [...pairs].sort((a, b) => (pairKey(a) < pairKey(b) ? -1 : pairKey(a) > pairKey(b) ? 1 : 0));
}

/** How two identities differ, or null when they name one project: the project ids when they differ, else the pairs that one side has and the other has not. The pairs are compared as a set, so the order of the list does not matter. */
export function identityDifference(served: ProjectIdentity, other: ProjectIdentity, labels: { served: string; other: string } = { served: 'the service', other: 'the caller' }): string | null {
  if (served.projectId !== other.projectId) return `the project ids differ: ${labels.served} is project ${served.projectId}, ${labels.other} is project ${other.projectId}`;
  const servedKeys = new Set(served.pairs.map(pairKey));
  const otherKeys = new Set(other.pairs.map(pairKey));
  const onlyServed = sortedPairs(served.pairs).filter((p) => !otherKeys.has(pairKey(p)));
  const onlyOther = sortedPairs(other.pairs).filter((p) => !servedKeys.has(pairKey(p)));
  if (onlyServed.length === 0 && onlyOther.length === 0) return null;
  const parts: string[] = [];
  if (onlyServed.length > 0) parts.push(`only ${labels.served} has ${onlyServed.map(showPair).join('; ')}`);
  if (onlyOther.length > 0) parts.push(`only ${labels.other} has ${onlyOther.map(showPair).join('; ')}`);
  return `project ${served.projectId} has other graphs: ${parts.join(', and ')}`;
}

/** Whether two identities name one project: the same project id and the same set of pairs. */
export function sameProject(a: ProjectIdentity, b: ProjectIdentity): boolean {
  return identityDifference(a, b) === null;
}

/** Why a client is refused, and of which kind: `other` for a different project or graph set (the client resolved another project than the one the service serves), `stale` for a different protocol, stored shape or list of operations, or no identity at all (the client or the service
 *  runs older code, and a restart from the code of the client cures it). */
export type RefusalKind = 'other' | 'stale';
export interface Refusal {
  kind: RefusalKind;
  reason: string;
}

/** Whether an envelope's `client` is one this service can serve: null, or the kind of the refusal and its reason, which the service puts in the response. `served` is the service's own identity. */
export function clientRefusalOf(client: unknown, served: ProjectIdentity): Refusal | null {
  if (typeof client !== 'object' || client === null) {
    return { kind: 'stale', reason: `the request carries no client identity: the caller runs code older than this service (protocol ${PROTOCOL}); run the command from the code that started the service, or restart the service from the caller's code: aperas service restart` };
  }
  const c = client as Partial<ClientIdentity>;
  if (c.protocol !== PROTOCOL) return { kind: 'stale', reason: `the caller speaks protocol ${String(c.protocol)} and this service protocol ${PROTOCOL}; restart the service from the caller's code: aperas service restart` };
  if (c.storedShape !== STORED_SHAPE) return { kind: 'stale', reason: `the caller stores shape ${String(c.storedShape)} and this service stored shape ${STORED_SHAPE}; restart the service from the caller's code: aperas service restart` };
  if (!Array.isArray(c.ops)) return { kind: 'stale', reason: `the caller sends no list of operations; restart the service from the caller's code: aperas service restart` };
  const opsDiffer = opsDifference(SERVICE_OPS, c.ops, { served: 'this service', other: 'the caller' });
  if (opsDiffer !== null) return { kind: 'stale', reason: `${opsDiffer}; restart the service from the caller's code: aperas service restart` };
  if (!hasProjectIdentity(client)) return { kind: 'other', reason: 'the request names no project id and no list of graph pairs' };
  const difference = identityDifference(served, client);
  if (difference !== null) {
    return { kind: 'other', reason: `this service serves project ${served.projectId} (${sortedPairs(served.pairs).map(showPair).join('; ')}); the caller resolved project ${client.projectId} (${sortedPairs(client.pairs).map(showPair).join('; ')}): ${difference}` };
  }
  return null;
}

/** Whether an envelope's `client` is one this service can serve: null, or the reason it is refused (`clientRefusalOf` without the kind). */
export function clientRefusal(client: unknown, served: ProjectIdentity): string | null {
  return clientRefusalOf(client, served)?.reason ?? null;
}

/** The answer of `POST …/handshake` (design/packaging.md, "The handshake in two paths"): `ready`, or `refused` with its kind and the reason the client prints. */
export type HandshakeResult = { status: 'ready' } | ({ status: 'refused' } & Refusal);

export type ServiceRequest =
  | { op: 'ping' }
  // The revived TDB-era `kg:import`'s equivalent: discards the in-memory `Store` and rehydrates a
  // fresh one from `AperasKG/Apeiron/` (content mirror + `.state/`) — the only way to pick up a
  // change landing on disk after the service started (e.g. a `git pull` merging someone else's
  // commit), since nothing else ever re-reads the mirror once the service is running. Flushes
  // every graph that was written first, so no unflushed in-memory work is silently discarded — unless
  // that flush is itself refused by a divergence (see `flush`/`clobber` below): `discard: true`
  // resolves that conflict by dropping the pending local mutation instead of trying to preserve
  // it, taking whatever's on disk as-is. The deliberate, explicit way to pick "keep the external
  // change" (`kg:reload --discard`) — never implied by an op's own bare `reload: true`, which
  // always takes the safe, preserving path.
  // `startAnyway: true` accepts a load that did not read the mirror in full (the service copies the documents it skipped to a side file first); without it such a load refuses the reload.
  // A `reload` has no `graph`: it reads every graph together, because the graphs hold ids of each other and the engine cannot replace one in place.
  | { op: 'reload'; discard: boolean; startAnyway?: boolean }
  // The other side of `discard`: resolves the same conflict in favor of the *local* mutation,
  // writing current memory over disk unconditionally when `clobber: true` — no check of whether a graph was written, no
  // divergence check. Its own op rather than a flag on some unrelated mutating op's `flush`, since
  // this isn't tied to any particular mutation: it's "push out whatever's pending right now, no
  // matter what's on disk." Without `clobber`, behaves like the guarded flush every other op's
  // `flush: true` already triggers — a way to flush on demand outside of any specific mutation,
  // and to *learn about* a conflict (it throws) without side effects from some unrelated op.
  // Named `clobber`, not `force` — the name itself doesn't route around `npm run kg:flush --force`'s
  // original footgun, though: any `--flag` typed after `npm run <script>` without npm's own `--`
  // separator is swallowed by npm's own arg parser before it ever reaches the script, recognized
  // npm option or not (`kgFlush.ts`'s own doc comment has the full explanation and the correct
  // invocation).
  // `graph`: a `flush` is limited to that graph and writes it alone.
  | { op: 'flush'; clobber: boolean; graph?: string }
  // `graph` on the operations that act on a graph's content (every one of them but `ping`, `reload`, `flush`, `checkLinks`, the profile operations and `perf`; `flush` has a `graph` of its own meaning, above): the graph a path without a graph means, and for `track`, `ingest` and
  // `trackReverse` the one graph a sweep covers. It only scopes a path that has no graph of its own: an address `aperas://<graph id>/<path>`, the alias `.threads/` and a node id name their graph by themselves and are not affected. Without it a path means the default graph, and a
  // sweep of `track` or `ingest` with no path covers every graph that has a files folder (`sweepGraphs`, core/shell/address.ts).
  // `reload` — the reciprocal of `flush`: `flush` forces an immediate sync *out* to disk right
  // after a write; `reload` forces an immediate sync *in* from disk right before the op runs, so it
  // starts from the current mirror even if the service has been sitting idle since before an
  // external change landed (e.g. someone else's `git pull`). Equivalent to a `{ op: 'reload' }`
  // call immediately followed by this one, just one round trip instead of two — and safe to combine
  // with a mutation in the same request (`reload` then the op then `flush`, all one round trip),
  // since `reloadStore()` itself flushes any written graph first rather than discarding it. Offered on
  // every op that reads the store's current content.
  | { op: 'track'; graph?: string; paths: string[]; flush: boolean; reload: boolean; force: boolean }
  // `kg:track --reverse` (Aperas-crud-design.md §15) — read-only drift report, no mutation at all:
  // never dirties the store, so no `flush` field (nothing for one to flush).
  | { op: 'trackReverse'; graph?: string; reload: boolean }
  // `track: true` folds a `kg:track` refresh (against the same `paths`) in first — `kgIngest.ts`'s
  // own doc comment has the full reasoning (`ingestedHash === fileHash` doesn't know the file on
  // disk changed until something re-reads it, which only `track` does).
  | { op: 'ingest'; graph?: string; paths: string[]; flush: boolean; reload: boolean; track: boolean; force: boolean }
  // `viewRef` (Aperas-treeview-design.md §5/§8) — a `TreeView` id, or a `TreeNode`/`Link` ref for
  // `unfold`/`fold`'s own `ref`. Omitted `viewRef` resolves to the `"default"`-named view
  // (`node.ts`'s `ensureDefaultView`). A mutating `unfold`/`fold` writes the views graph, flushed at
  // its own interval — not the main graph `track`/`ingest`/etc. write — since it only ever touches
  // `TreeView.unfolds`, never `BlockNode`/`ArtifactNode`/`FolderNode`.
  // `peek: true` — no `--view` at all on the CLI invocation (distinct from `--view` supplied with
  // no name following it, which still keeps the bootstrap-and-mutate default-view behavior below):
  // read-only preview, touching no `TreeView` state at all, matching `kg:tree`'s own no-`--view`
  // default (issues/treeview.md).
  | { op: 'unfold'; graph?: string; ref: string; viewRef?: string; peek?: boolean; showTombstoned: boolean; flush: boolean; reload: boolean }
  | { op: 'fold'; graph?: string; ref: string; viewRef?: string; flush: boolean; reload: boolean }
  // `aperas zoom` (design/treeview.md's "root records the current zoom") — sets a `TreeView`'s
  // `root` to `ref` and unfolds it in the same call, so the apex both renders and shows its own
  // content by default. No `peek` mode, unlike `unfold`/`fold`: there's nothing to preview without
  // mutating, since setting the root *is* the point of the call.
  | { op: 'zoom'; graph?: string; ref: string; viewRef?: string; flush: boolean; reload: boolean }
  | { op: 'resolve'; graph?: string; paths: string[]; base?: string; createHolder: boolean; titles?: string[]; flush: boolean; reload: boolean }
  // `kg:insert` (Aperas-crud-design.md §7) — `markdown` present (even `''`) means create mode,
  // absent means move/promote mode; the CLI client decides which based on `process.stdin.isTTY`,
  // never this op itself. Piped content travels as a plain string field — the NDJSON framing above
  // already escapes embedded newlines, no special handling needed.
  | { op: 'insert'; graph?: string; path: string; base?: string; markdown?: string; after?: string; before?: string; flush: boolean; reload: boolean }
  // `kg:update` (Aperas-crud-design.md §9) — `markdown` always required (unlike `insert`'s, which
  // is absent in move/promote mode); `textOnly` selects the cheap raw-prepend path over the
  // default full reconcile.
  | { op: 'update'; graph?: string; path: string; base?: string; markdown: string; textOnly: boolean; flush: boolean; reload: boolean }
  // `kg:remove` (Aperas-crud-design.md §10) — recursive soft-tombstone, not a hard delete.
  | { op: 'remove'; graph?: string; path: string; base?: string; flush: boolean; reload: boolean }
  // `aperas revive` — a tombstoned block made live again with its own id (`reviveNode`, node.ts).
  | { op: 'revive'; graph?: string; path: string; base?: string; after?: string; flush: boolean; reload: boolean }
  // `aperas retype` — identity-preserving block type conversion (`to` is `h1`..`h6` or a bare type
  // name), the refactoring/migration escape hatch from the `type: target.type` pin every ordinary
  // write applies. Never touches `.text`; changing that stays `update`'s own job.
  | { op: 'retype'; graph?: string; path: string; base?: string; to: string; flush: boolean; reload: boolean }
  // `dryRun` (Aperas-crud-design.md §6): gates the **(o)** promotion bookkeeping (`.holder` clear,
  // `.text` derivation, `fileHash`/`ingestedHash`/`lastIngestedAt` refresh) — never runs for a dry
  // run, since nothing is actually written to disk then. `flush` only meaningful (but harmless
  // either way) when `!dryRun`, matching every other mutating op's own convention.
  | { op: 'project'; graph?: string; path: string; dryRun: boolean; force: boolean; flush: boolean; reload: boolean }
  // `viewRef` presence drives unfolded-mode rendering — replaces the old bare `unfoldedMode`
  // boolean (§5): a `--view` flag with no target view still resolves to `"default"`, so this is
  // never actually optional in practice, but stays typed that way to match `unfold`/`fold` above.
  // `pathArg` omitted (rather than defaulted to `'.'`) means "resolve from `viewRef`'s own `root`"
  // (design/treeview.md's "root records the current zoom", set by `aperas zoom`) — `runTree` itself
  // falls back to the corpus root if that view has none set.
  | { op: 'tree'; graph?: string; pathArg?: string; maxDepth?: number; noHolders: boolean; showTombstoned: boolean; viewRef?: string; detail?: 'long' | 'short'; reload: boolean }
  | { op: 'path'; graph?: string; idArg: string; reload: boolean }
  // `kg:backlinks` (Aperas-apeironngn-design.md §4 Step 13) — read-only reverse lookup, `reload`-
  // capable like `tree`/`path` above.
  | { op: 'backlinks'; graph?: string; pathArg: string; includeText: boolean; reload: boolean }
  | { op: 'show'; graph?: string; pathArg: string; reload: boolean }
  // `kg:profile` (Aperas-treeview-design.md §11) — addresses a `Profile` by its own `handle` field,
  // never a raw node id (`findProfileByHandle`, `node.ts`). Each is a standalone one-shot CLI call,
  // so there's no reason to withhold `reload` here.
  | { op: 'profileCreate'; handle: string; name?: string; kind?: string; flush: boolean; reload: boolean }
  | { op: 'profileList'; handle?: string; reload: boolean }
  | { op: 'profileRemove'; handle: string; flush: boolean; reload: boolean }
  // `kg:profile *-view` (Aperas-treeview-design.md §11) — a `TreeView`'s own `name` plays exactly
  // the addressable role `Profile.handle` does (stable, globally-unique, "set up before use"), so
  // these mirror the `profile*` shapes above one-for-one.
  | { op: 'profileCreateView'; name: string; profileHandle: string; flush: boolean; reload: boolean }
  | { op: 'profileListView'; name?: string; reload: boolean }
  | { op: 'profileRemoveView'; name: string; flush: boolean; reload: boolean }
  | { op: 'checkLinks'; repair: boolean; reload: boolean; flush: boolean; /** Ignore the stored status and sweep every graph. */ full?: boolean }
  // The counters of the run (`perfAccount.ts`), for `aperas service status`: reads nothing of the graph.
  | { op: 'perf' }
  // The search option: while no index exists it answers the running service's `search` setting and a marked-up field that says no index is built (`searchAnswer.ts`); reads nothing of the graph.
  | { op: 'search'; graph?: string; query: string; limit?: number; mode?: 'off' | 'text' | 'vector' | 'hybrid' };

// The list `SERVICE_OPS` and the operations of `ServiceRequest` are one set: this fails to compile while either has an operation the other lacks.
type OpsAreExhaustive = [ServiceRequest['op']] extends [(typeof SERVICE_OPS)[number]] ? ([(typeof SERVICE_OPS)[number]] extends [ServiceRequest['op']] ? true : never) : never;
export const OPS_ARE_EXHAUSTIVE: OpsAreExhaustive = true;

// An unresolved divergence (see `flush`/`clobber` above) doesn't just fail the request that hit
// it — it's recorded (`conflicts` in `service.ts`, one for each graph) and attached to *every*
// subsequent response, regardless of that request's own `op`, until `kg:reload --discard` or
// `kg:flush --clobber` resolves it. Otherwise a conflict the timer of a graph alone hits (never an
// explicit `flush`/`reload`) would sit unflushed forever with nothing ever surfacing it — no CLI
// command would have any reason to notice. `serviceClient.ts#request` prints this on the client
// side (this process's own stdio, not the service's `stdio: 'ignore'`'d one) on every call.
// `linkWarning` rides the same "attached to every response regardless of op" channel, for the same
// reason: the corpus link-integrity sweep runs at startup/reload (`service.ts#corpusLinkSweep`),
// where nothing is listening — drift that landed while the service was down (a `git pull`, a
// hand-edit, a `git restore`) would otherwise sit unreported until somebody thought to run
// `aperas check-links`, which is precisely the "being asked is the part that fails" mode this
// concern keeps hitting (`issues/linking.md`). Cleared the moment a later sweep comes back clean.
// `refused` marks a protocol error (`clientRefusal`): the request was not run, and `service` is the identity of the service that refused it, so that the client can say which
// project that run directory serves and which it resolved itself.
export type ServiceResponse =
  | { ok: true; result: unknown; conflict?: { content?: string; state?: string }; linkWarning?: string }
  | { ok: false; error: string; refused?: 'protocol'; service?: ServiceIdentity };

export function encodeMessage(msg: unknown): string {
  return JSON.stringify(msg) + '\n';
}

export function decodeMessage<T>(line: string): T {
  return JSON.parse(line) as T;
}
