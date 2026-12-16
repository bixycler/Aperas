/**
 * ApeironNgn implementation of `kg:track`/`kg:ingest`'s artifact half (Aperas-apeironngn-design.md
 * §4 rollout — "the big one"). §4 rollout step 3 folded the per-node work onto `ArtifactNode`
 * (`node.ts`'s `trackFromDisk`/`ingestFromDisk`) — what's left here is the store-wide search/sweep
 * that has no single node to be `this` until *after* it runs: finding an artifact by path,
 * detecting renames across the whole tracked set, and resolving each ingested block's wikilinks
 * (a multi-block sweep, run once per artifact after its own tree write completes).
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { artifactsRootOf, graphOfId, nodeExists, liveDocumentIdsOfKind, pathGraphs, type Db } from './db';
import { aliasedPath, graphPathOfLink, shownPath, withFilesGraph } from './address';
import type { GraphName } from '@aperas/core/apeironNgn/interface';
import { wrap, createNode, tombstoneLiveSubtree, findEnclosingArtifactId } from './node';
import type { ArtifactNode, FolderNode, BlockNode, TreeNode, Link, ApeironNode, IngestResult } from './node';
import { nodeKindFromId } from './nodeIds';
import { resolveDeepPathDetail, makeRootFolder } from './resolveCreate';
import { derivePath, tryDerivePath, NO_PARENT } from './derivedPath';
import { generateNodeId } from '../snowflake';
import { listArtifactFiles, expandArtifactPaths, type PendingLinkCodes } from '../artifacts';
import { parseMarkdownTree, extractAbstract, stripInlineAnchors, findLeadInSpliceOffset, collectLinkCodesFromText, rememberLinkCodes, rememberTreeLinkCodes, textMayHoldLink, extractLangFromFrontmatter, HEADING_TREE_ANCHOR_PROP, type ParsedBlockNode, type DocLang, type LinkOccurrence } from '../astParser';
import { convertLinks, type LinkPlace } from '../linkConvert';
import { isStoredForm } from '../storedForm';
import { getProp, getProps, type PropEntry, type HasProps } from '../props';
import { matchLeftoverByAbstract } from '../reconcile';
import { planIngestRun, type IngestRun } from './givenIds';
import { relativeToCanonicalArtifactPath } from '../leadingPart';

const APERAS_TREE_PREFIX = 'aperas://tree/';
const APERAS_ID_PREFIX = 'aperas://id/';

/** Prop key an artifact's own currently-unresolved link codes are stashed under, one entry per
 *  distinct code (`getProps`'s plural form) — `retryDanglingRefs` below is the sole reader, retrying
 *  each on a later ingestion elsewhere in the corpus in case a matching target has since appeared.
 *  Rewritten wholesale by `resolveBlockLinks` on every ingestion (the complete current dangling set,
 *  same "rebuilt from the fresh parse every time" spirit `reconcile.ts` already applies to props),
 *  never appended to — an old entry disappears the moment its code either resolves or is edited out
 *  of the text entirely. */
const DANGLING_REF_PROP = 'danglingRef';

/** Whether `code` is a `requiresAnchorMatch`-style bare `#fragment`/`path#fragment` reference,
 *  re-derived from the code string alone — the same classification `astParser.ts`'s
 *  `collectLinkCodes` used when it first flagged the occurrence, needed again here because
 *  `retryDanglingRefs` only has the bare code string to go on (a `LinkOccurrence`'s own
 *  `requiresAnchorMatch` flag isn't persisted, just the code). */
function isFragmentForm(code: string): boolean {
  return !code.startsWith(APERAS_TREE_PREFIX) && !code.startsWith(APERAS_ID_PREFIX) && code.includes('#');
}

/** Whether `code` is a bare relative-path reference with no fragment — the other half of the
 *  Compatible/Pre-Ingestion Context split (`astParser.ts`'s matching extraction branch), re-derived
 *  from the string alone for the same reason `isFragmentForm` is: `retryDanglingRefs` only has the
 *  bare code. Scoped to the exact shape design/linking.md documents (`./`/`../`-leading), so it
 *  never collides with a bare snowflake, a full node id, or an `aperas://`/`[[...]]`-origin code —
 *  none of which are ever written with a leading dot in this corpus. */
function isBareRelativePath(code: string): boolean {
  return code === '.' || code === '..' || code.startsWith('./') || code.startsWith('../');
}

/** Resolves a bare relative-path code with no fragment — cross-file navigation to the whole target
 *  artifact/folder, the other half of `resolveFragmentCode`'s "which file" vs. "which block within
 *  it" split. Canonicalizing the path (`leadingPart.ts`'s OS-relative arithmetic, not
 *  `resolveDeepPathDetail`'s uniform per-segment `..`) names exactly one file or folder, so — like
 *  the fragment form's own `id/` shortcut — no anchor-matching gate applies, and (matching
 *  `resolveFragmentCode`'s own choice) no holder is ever minted for a target that doesn't exist. */
function resolveBarePathCode(store: Db, code: string, currentArtifactPath: string | null): string | null {
  if (currentArtifactPath === null) return null;
  let targetPath = relativeToCanonicalArtifactPath(currentArtifactPath, code);
  // A path that walks up exactly to the root (`..`, `.`, `../..`) has no segment left, which the arithmetic answers with null: the root folder is named when one more segment would be the first of the namespace.
  if (targetPath === null) {
    if (relativeToCanonicalArtifactPath(currentArtifactPath, `${code}/x`) !== 'x') return null;
    targetPath = '.';
  }
  // The path is the one a reference reads where no graph is named, so a thread document (`.threads/x.md`) is reached from the threads graph's namespace and `../design/x.md` from it lands in the default graph's; the directory `threads.<projectId>` is the threads graph.
  const { graph, path } = graphPathOfLink(store, targetPath);
  return store.maps.liveAtPath(path, { graph, kind: 'ArtifactNode' }) ?? store.maps.liveAtPath(path, { graph, kind: 'FolderNode' }) ?? null;
}

/** The per-code resolution dispatch shared by `resolveBlockLinks`'s own pass and
 *  `retryDanglingRefs`'s later retry of a stashed dangling code — same two branches either way:
 *  a fragment-form code goes through the anchor-matching gate (`resolveFragmentCode`), anything
 *  else through the ordinary deep-path grammar. `basePath`/`artifactPath` are usually the same
 *  value at a retry site (only the referring *artifact's* own path is kept, not which specific
 *  block within it held the code) — sound for every code this corpus actually writes (always an
 *  absolute `/`-rooted path, or `aperas://`, neither of which ever consults `base` at all) and for
 *  every fragment-form code (which only ever needs the artifact's own path); a hand-authored
 *  *relative*, non-absolute `[[code]]`/`aperas://tree/` form relying on one specific block's own
 *  nested position as its base is the one shape this doesn't reproduce exactly on retry — not used
 *  anywhere in the corpus today. */
/** `createHolder` defaults to `true` (the two in-repo write-path callers below both want a
 *  not-yet-existing deep-path target minted as a placeholder rather than left dangling) — pass
 *  `false` for a genuinely read-only resolution (`linkIntegrity.ts`'s `checkLinkIntegrity`, which
 *  must never mutate the graph as a side effect of a diagnostic scan; `resolveDeepPathDetail`
 *  itself returns `null` on a miss rather than minting anything once `createHolder` is `false`). */
export function resolveOneCode(store: Db, code: string, basePath: string | null, artifactPath: string | null, createHolder = true): string | null {
  if (isFragmentForm(code)) return resolveFragmentCode(store, code, artifactPath);
  if (isBareRelativePath(code)) return resolveBarePathCode(store, code, artifactPath);
  return resolveDeepPathDetail(store, code, {
    base: basePath ?? undefined,
    createHolder,
    titles: titlesFromCode(code),
  })?.id ?? null;
}

/** What the conversion of links to the stored form (`linkConvert.ts`) asks of the graph, for a text that lives at `artifactPath`: `resolve` gives the id a code names; with `mint`, for a target of a path form that is not there yet it makes a placeholder (a node with the `holder` flag) and gives its id, so that the reference is stored as an id from the first write (design/linking.md, A target that does not exist yet); a compatible form (`#fragment`, `./path.md`) never makes one and stays as written. The first pass of a text goes without `mint`, because the target may be a block that the same text creates, and a placeholder made before it would collide with it; the pass after the write goes with it. `titleOf` is the label of a node. */
export function graphLinkEnvironment(store: Db, mint: boolean) {
  const resolve = (code: string, place: LinkPlace): string | null => {
    try {
      // A reference with a target is read from the place of the text; one with none gets its placeholder relative to the document, the base that the first pass of a later ingest or update reads it from, so that the same text finds the same placeholder again.
      const id = resolveOneCode(store, code, place.basePath, place.artifactPath, false)
        ?? (mint ? resolveOneCode(store, code, place.artifactPath, place.artifactPath, true) : null);
      // An id of the shape of a node id only: a malformed address (`aperas://id/<ID>#id/<ID>`) comes back from the resolver as the text after the prefix, and is left as written for the refusal to name.
      return id !== null && /^[A-Za-z]+:[0-9A-Za-z]+$/.test(id) ? id : null;
    } catch {
      return null;
    }
  };
  const titleOf = (id: string): string => {
    if (!nodeExists(store, id)) return id;
    const title = (wrap(store, id) as unknown as { title?: unknown }).title;
    return typeof title === 'string' && title.length > 0 ? title.replace(/^#+\s*/, '') : id;
  };
  return { resolve, titleOf };
}

/** Converts the internal references of one text to the stored form; `unresolved` tells whether a link was left as written. */
export function convertTextLinks(store: Db, text: string, artifactPath: string | null, basePath: string | null = artifactPath, mint = false): { text: string; unresolved: boolean } {
  if (!text.includes('](') && !text.includes('aperas://') && !text.includes('[[')) return { text, unresolved: false };
  const { resolve, titleOf } = graphLinkEnvironment(store, mint);
  const result = convertLinks(text, { basePath, artifactPath }, resolve, titleOf);
  return { text: result.text, unresolved: result.unresolved.length > 0 };
}

/** Converts the text of one parsed block in place; when it changes, the title of a list item or paragraph is re-derived from it (the lead-in term, as the parser takes it) and the link occurrences are read again. Returns `null` for a block with no text, else whether links were left as written. */
function convertParsedBlock(store: Db, node: ParsedBlockNode, artifactPath: string | null, basePath: string | null, lang: DocLang, mint = false): { unresolved: boolean; changed: boolean } | null {
  if (!node.text) return null;
  if (isStoredForm(node.text, node.linkCodes)) return { unresolved: false, changed: false }; // the parse found nothing but references in the stored form: converting would give the text back
  const result = convertTextLinks(store, node.text, artifactPath, basePath, mint);
  const changed = result.text !== node.text;
  if (changed) {
    node.text = result.text;
    if (node.type === 'paragraph' || node.type === 'listItem') {
      const offset = findLeadInSpliceOffset(node.text.trim(), lang);
      if (offset !== null) {
        const title = node.text.trim().slice(0, offset).trim();
        if (title.length > 0) node.title = title;
      }
    }
    const codes = collectLinkCodesFromText(node.text);
    if (codes.length > 0) node.linkCodes = codes;
    else delete node.linkCodes;
  }
  return { unresolved: result.unresolved, changed };
}

/** Converts every block of a parsed tree (first pass, before the reconcile compares): returns the texts, as converted, that still hold a link left as written, for `convertParsedTreeAgain`. */
export function convertParsedTree(store: Db, root: ParsedBlockNode, artifactPath: string | null, lang: DocLang): Set<string> {
  const pending = new Set<string>();
  const walk = (node: ParsedBlockNode): void => {
    const done = convertParsedBlock(store, node, artifactPath, artifactPath, lang);
    if (done?.unresolved && node.text) pending.add(node.text);
    for (const child of node.children ?? []) walk(child);
  };
  for (const child of root.children ?? []) walk(child);
  return pending;
}

/** Where the text piped to `insert` or `update` for `owner` lives: the display path of the artifact that holds `owner` (or is it) and that artifact's language; `null` path for an owner outside any artifact (a folder). */
export function pipedPlaceOf(store: Db, owner: TreeNode): { artifactPath: string | null; lang: DocLang } {
  const artifactId = findEnclosingArtifactId(owner);
  if (artifactId === null) return { artifactPath: null, lang: 'en' };
  const artifact = wrap(store, artifactId) as unknown as ArtifactNode;
  return { artifactPath: artifact.toDisplayPath(), lang: extractLangFromFrontmatter(getProp(artifact as unknown as HasProps, 'frontmatter')) };
}

/** Converts the text of the parse of a piped input to the stored form, every block of it, before the link check and the write; titles and link codes follow the converted text. A link whose target is not there stays as written. */
export function convertPipedTree(store: Db, root: ParsedBlockNode, owner: TreeNode): void {
  const { artifactPath, lang } = pipedPlaceOf(store, owner);
  convertParsedTree(store, root, artifactPath, lang);
  rememberTreeLinkCodes(root); // the check of the write reads the stored text of these blocks, which is this text, with the occurrences found here
}

/** The pass after the write of `insert` and `update`, the counterpart of `convertParsedTreeAgain`: for each block of `pending` whose stored text still holds a reference left as written, converts it again, now with a placeholder for a target that is still not there, and replaces its entry in `pending` with the link codes of the new text. A target the draft itself created is found by this pass, and a target that never exists gets its placeholder. */
export function convertStoredBlocksAgain(store: Db, pending: PendingLinkCodes[]): void {
  for (const entry of pending) {
    if (!entry.codes.some((c) => !c.code.startsWith(APERAS_ID_PREFIX))) continue;
    const fullId = fullIdForKey(store, entry.blockId);
    if (!nodeExists(store, fullId) || nodeKindFromId(fullId) !== 'BlockNode') continue;
    const block = wrap(store, fullId) as unknown as BlockNode;
    if (!block.text) continue;
    const { artifactPath, lang } = pipedPlaceOf(store, block);
    const result = convertTextLinks(store, block.text, artifactPath, block.toDisplayPath(), true);
    if (result.text === block.text) continue;
    block.text = result.text;
    if (block.type === 'paragraph' || block.type === 'listItem') {
      const offset = findLeadInSpliceOffset(result.text.trim(), lang);
      if (offset !== null) {
        const title = result.text.trim().slice(0, offset).trim();
        if (title.length > 0) block.title = title;
      }
    }
    entry.codes = collectLinkCodesFromText(result.text);
    if (textMayHoldLink(result.text)) rememberLinkCodes(result.text, entry.codes);
  }
}

/** Second pass, once the document is written: converts again the blocks whose text (as `convertParsedTree` returned it) still held a link left as written, for the target the same file creates; stored text and title follow. Returns, for each block that changed, its link occurrences read again (by the bare id of the block). */
export function convertParsedTreeAgain(store: Db, root: ParsedBlockNode, pending: Set<string>, artifactPath: string | null, lang: DocLang): Map<string, LinkOccurrence[]> {
  const changedBlocks = new Map<string, LinkOccurrence[]>();
  const walk = (node: ParsedBlockNode): void => {
    if (node.text && pending.has(node.text)) {
      const id = `BlockNode:${node.blockId}`;
      const block = nodeExists(store, id) ? (wrap(store, id) as unknown as BlockNode) : null;
      const done = convertParsedBlock(store, node, artifactPath, block ? block.toDisplayPath() : artifactPath, lang, true);
      if (done?.changed && block) {
        block.text = node.text;
        block.title = node.title;
        changedBlocks.set(node.blockId, node.linkCodes ?? []);
      }
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const child of root.children ?? []) walk(child);
  return changedBlocks;
}

/** `resolveBlockLinks`'s `titles` computation (below) is a separate, non-resolution pass over
 *  `code` for `--create-holder`'s placeholder-naming — it isn't scheme-aware the way
 *  `resolveDeepPathDetail` itself is, so an `aperas://tree/`/`aperas://id/` prefix has to be
 *  stripped (or, for an id code, skipped entirely — it has zero name-tokens) before splitting, or
 *  the scheme markers themselves get counted as bogus extra segments (AperasKG/artifacts/planning/
 *  linking.md's "Required companion fix"). */
function titlesFromCode(code: string): string[] {
  if (code.startsWith(APERAS_ID_PREFIX)) return [];
  const stripped = code.startsWith(APERAS_TREE_PREFIX) ? code.slice(APERAS_TREE_PREFIX.length) : code;
  return stripped.split('/').filter((s) => s.length > 0 && s !== '.' && s !== '..');
}

/** Walks `.parent` up from `block` to its owning `ArtifactNode`/`FolderNode`, returning that node's
 *  own `path` (a node of the threads graph with the alias `.threads` in front, as a reference to it reads) — deliberately *not* `block.toPath()`, which appends every intervening heading's own
 *  slug segment too (needed for slug-path addressing, wrong here): resolving a compatible-context
 *  fragment link's relative file-path part (`leadingPart.ts`) is anchored to the *artifact's* own
 *  location on disk, regardless of which heading within it the link happens to sit in. */
export function artifactPathOfBlock(block: BlockNode): string | null {
  let current: TreeNode = block;
  for (;;) {
    const kind = nodeKindFromId(current.id);
    if (kind === 'ArtifactNode' || kind === 'FolderNode') {
      const graph = graphOfId(block.store, current.id);
      const path = derivedPathOrNull(block.store, current.id);
      return path === null ? null : aliasedPath(block.store, graph, path);
    }
    if (kind !== 'BlockNode') return null;
    const parent = (current as unknown as BlockNode).parent;
    if (!parent) return null;
    current = parent;
  }
}

/** The Anchor-Matching Requirement (AperasKG/artifacts/design/linking.md's Topology section):
 *  `candidateId` was found by the ordinary name-token tree-walk (matching `fragment` against
 *  *current* titles, live), which only makes it a *candidate* — accepted only if it also carries a
 *  literal, matching `class="aperas-anchor"` tag, distinguishing a deliberate internal reference
 *  from an ordinary, unrelated same-page anchor link that happens to share the same fragment shape.
 *  A heading's tree-anchor(s) are stashed in a prop at parse time (`astParser.ts`'s
 *  `stripTrailingHeadingAnchors`); a list item/paragraph has no such prop, so its own `text` is
 *  scanned literally instead — either way, only a *tree*-anchor counts here (an `id/...` fragment
 *  never reaches this check at all — see `resolveFragmentCode` below). */
function candidateCarriesAnchor(store: Db, candidateId: string, fragment: string): boolean {
  if (nodeKindFromId(candidateId) !== 'BlockNode') return false;
  const node = wrap(store, candidateId) as unknown as BlockNode;
  const marker = `name='${fragment}' class='aperas-anchor`;
  if (node.type === 'heading') {
    // `getProp` (props.ts) is typed against the pure-parser's plain `PropEntry[]` shape; a live,
    // store-backed node's own `.props` getter returns the same shape at runtime (`project.ts`'s
    // `withFrontmatter` already relies on this for `ArtifactNode`) but under a looser declared
    // type — same `as any` project.ts itself uses (its own `getProp` callers are typed `node: any`).
    return (getProp(node as any, HEADING_TREE_ANCHOR_PROP) ?? '').includes(marker);
  }
  return (node.text ?? '').includes(marker);
}

/**
 * Resolves a `requiresAnchorMatch` code (`astParser.ts`'s `LinkOccurrence`) — a bare `#fragment` or
 * `path#fragment` link, syntactically identical to an ordinary anchor link until proven otherwise.
 * An `id/<ID>` fragment reroutes straight to the direct-id tier, ignoring the file-path part
 * entirely (unambiguous by construction, so no anchor-matching gate applies). Any other fragment:
 * the leading file-path part (empty for a same-document link) is resolved to a concrete artifact
 * path via `leadingPart.ts`'s relative→canonical direction — ordinary OS-relative arithmetic, not
 * `resolveCreate.ts`'s own uniform per-segment `..` (a different counting rule; see `leadingPart.ts`'s
 * own doc comment) — then the fragment's own slug segments are walked from there with
 * `createHolder: false` (a coincidental, non-internal anchor-link match must never mint placeholder
 * structure), and the result must pass `candidateCarriesAnchor` to be accepted at all.
 */
function resolveFragmentCode(store: Db, code: string, currentArtifactPath: string | null): string | null {
  const hashIndex = code.indexOf('#');
  const filePath = code.slice(0, hashIndex);
  const fragment = code.slice(hashIndex + 1);

  if (fragment.startsWith('id/')) {
    return resolveDeepPathDetail(store, `${APERAS_ID_PREFIX}${fragment.slice(3)}`)?.id ?? null;
  }

  if (currentArtifactPath === null) return null;
  const baseArtifactPath = relativeToCanonicalArtifactPath(currentArtifactPath, filePath);
  if (baseArtifactPath === null || fragment === '') return null;

  let candidateId: string | null;
  try {
    candidateId = resolveDeepPathDetail(store, fragment, { base: baseArtifactPath, createHolder: false })?.id ?? null;
  } catch {
    // `findChild`'s own ambiguity throw — an unrelated, coincidental multi-match is just "no
    // confident candidate" for a link that was never confirmed to be an internal reference at all.
    return null;
  }
  return candidateId && candidateCarriesAnchor(store, candidateId, fragment) ? candidateId : null;
}

export interface TrackResult {
  tracked: boolean;
}

/** Registers or refreshes the lightweight ArtifactNode for a single file of the artifacts root of `graph` (default: the default graph), minting a fresh one if
 *  none is tracked yet — `ArtifactNode.trackFromDisk` (`node.ts`) handles both cases uniformly now
 *  that there's no separate `artifactId` to mint (a brand-new node's `fileHash` just reads
 *  `undefined`, so it's unconditionally "changed"). */
export function trackArtifact(store: Db, artifactPath: string, graph: GraphName = store.defaultGraph): TrackResult {
  const existingId = store.maps.liveAtPath(artifactPath, { graph, kind: 'ArtifactNode' });
  // The file is read before a new record is made: a file that cannot be read (missing, a directory) throws here and leaves no record behind.
  const content = readFileSync(join(artifactsRootOf(store, graph), artifactPath), 'utf-8');
  return store.write.guard(() => {
    const node = (existingId ? wrap(store, existingId) : createNode(store, `ArtifactNode:${generateNodeId()}`, { graph })) as unknown as ArtifactNode;
    const result = node.trackFromDisk(artifactPath, content);
    attachArtifact(store, node.id, artifactPath, graph);
    return result;
  });
}

/** The path of an artifact or a folder as its parent chain gives it (`derivedPath.ts`), `null` where the chain does not reach the root of its graph. */
export function derivedPathOrNull(store: Db, id: string): string | null {
  const graph = graphOfId(store, id);
  if (graph === undefined) return null;
  try {
    return derivePath(store, graph, id);
  } catch {
    return null;
  }
}

/** A path named on the command line that no live node has by derivation: refused with "path undeterminable: no parent" when a live artifact or folder of the graph that has no derivable path (`concepts.md`) carries the last segment of the path as its title,
 *  since that node is the one the path means and its place cannot be derived; any other path is a plain miss and returns. */
export function refuseUnderivablePath(store: Db, graph: GraphName, path: string): void {
  const title = path.split('/').pop() ?? path;
  for (const kind of ['ArtifactNode', 'FolderNode'] as const) {
    for (const id of liveDocumentIdsOfKind(store, kind, [graph])) {
      if (store.engine.first(graph, id, 'title') !== title) continue;
      const found = tryDerivePath(store, graph, id);
      if ('why' in found) throw new Error(`${NO_PARENT} (${id}: ${found.why}); '${path}' names it and cannot be ingested or projected until it has a parent.`);
    }
  }
}

/** The path of a live artifact as the sweeps read it: derived from the parent chain, never the stored `path`. The callers only ask for a node `placedLive` has let through. */
function derivedPathOf(store: Db, id: string): string {
  const graph = graphOfId(store, id);
  if (graph === undefined) throw new Error(`ApeironNgn: '${id}' does not exist.`);
  return derivePath(store, graph, id);
}

/** Puts the artifact `artifactId` under the folder its file's directory names, making the folders of the chain that do not exist (and the root folder of the graph, when there is none yet), as the creation of a holder does, so that the node has
 *  a derived path from the moment it is made and a second `track` of the file finds it. A path that cannot reach the root (absolute, empty or `.`/`..` segments, or a directory segment held by an artifact) is refused, and nothing is made. */
export function attachArtifact(store: Db, artifactId: string, artifactPath: string, graph: GraphName): void {
  const segments = artifactPath.split('/');
  if (artifactPath === '' || segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(`'${artifactPath}' cannot be tracked: its chain of folders does not reach the root of the artifacts.`);
  }
  const folders = segments.slice(0, -1);
  let current = store.maps.liveAtPath('.', { graph, kind: 'FolderNode' });
  // Look the whole chain up first, so that a refusal leaves nothing made.
  const plan: Array<{ title: string; id?: string }> = [];
  let host = current;
  for (const title of folders) {
    const match = host === undefined ? undefined : (wrap(store, host) as unknown as FolderNode).treeChildren.find((c) => (c as unknown as { title?: string }).title === title && !(c as unknown as { tombstonedAt?: string }).tombstonedAt);
    if (match !== undefined && nodeKindFromId(match.id) !== 'FolderNode') {
      throw new Error(`'${artifactPath}' cannot be tracked: '${title}' is not a folder, so the chain of folders does not reach the root of the artifacts.`);
    }
    plan.push({ title, id: match?.id });
    host = match?.id;
  }
  if (current === undefined) current = makeRootFolder(store, graph);
  let path = '';
  for (const step of plan) {
    path = path === '' ? step.title : `${path}/${step.title}`;
    let id = step.id;
    if (id === undefined) {
      id = `FolderNode:${generateNodeId()}`;
      const folder = createNode(store, id, { graph }) as unknown as FolderNode;
      folder.title = step.title;
      (wrap(store, current) as unknown as FolderNode).appendChild(id);
    }
    current = id;
  }
  const parent = wrap(store, current) as unknown as FolderNode;
  if (!parent.treeChildren.some((c) => c.id === artifactId)) parent.appendChild(artifactId);
}

export interface ArtifactSweepStats {
  renamed: number;
  removed: number;
}

/** Registers/refreshes ArtifactNodes for every file under `AperasKG/artifacts/`, first detecting
 *  renames/moves across the whole tracked set via `reconcile.ts`'s Gestalt matcher (same abstract-
 *  text similarity `kg:ingest`'s own reconciliation uses) — a rename mutates the existing node in
 *  place (`trackFromDisk`); an unmatched removal is tombstoned.
 *
 *  `force` (Aperas-crud-design.md §14): same held-back-by-default gate as `ingestFolderTree`'s own
 *  removal step — a real `ArtifactNode` whose file disappeared from disk is left alone (not
 *  tombstoned) and its path reported via `pendingRemovals` instead, unless `force` is true. Renames
 *  are unaffected — only the removal step itself is gated. */
export function trackAllArtifacts(store: Db, force: boolean = false, graph: GraphName = store.defaultGraph): { results: TrackResult[]; sweep: ArtifactSweepStats; pendingRemovals: string[] } {
  const artifactsDir = artifactsRootOf(store, graph);
  const files = listArtifactFiles(artifactsDir);
  const diskSet = new Set(files);

  // Only the nodes of `graph` are compared with the files of its artifacts root: the paths of every other graph (the threads graph, another content mirror) are relative to a root of its own, and a sweep that took
  // one for a removed file would tombstone it or move it to a path of this tree.
  const liveIds = liveDocumentIdsOfKind(store, 'ArtifactNode', [graph]);

  const diskOnlyPaths = files.filter((f) => store.maps.liveAtPath(f, { graph, kind: 'ArtifactNode' }) === undefined);
  // Aperas-crud-design.md §6: same fix as ingestFolderTree's own dbOnlyPaths — a holder-flagged
  // ArtifactNode not found on disk is never evidence of removal, so it's excluded here before it
  // can ever reach `removedCandidates` below and get tombstoned by this sweep.
  const dbOnlyIds = liveIds.filter((id) => {
    const node = wrap(store, id) as unknown as ArtifactNode;
    // A node whose chain does not reach the root has no path to compare with the files (the node of a README that an explicit ingest tracked, which the folder step takes out of its folder): the sweep leaves it alone.
    const path = derivedPathOrNull(store, id);
    return path !== null && !diskSet.has(path) && !node.holder;
  });

  const addedCandidates = diskOnlyPaths.map((path) => {
    const content = readFileSync(join(artifactsDir, path), 'utf-8');
    return { key: extractAbstract(parseMarkdownTree(content).root), item: path };
  });
  const removedCandidates = dbOnlyIds.map((id) => ({ key: ((wrap(store, id) as unknown as ArtifactNode).text as string) ?? '', item: id }));

  const { matched, stillRemoved } = matchLeftoverByAbstract(removedCandidates, addedCandidates);

  const sweep: ArtifactSweepStats = { renamed: 0, removed: 0 };
  const pendingRemovals: string[] = [];

  for (const { old: oldId, new: newPath } of matched as Array<{ old: string; new: string }>) {
    const node = wrap(store, oldId) as unknown as ArtifactNode;
    console.log(`[ApeironNgn Artifacts] Detected rename '${derivedPathOf(store, oldId)}' -> '${newPath}'`);
    node.trackFromDisk(newPath);
    attachArtifact(store, oldId, newPath, graph);
    sweep.renamed++;
  }

  for (const id of stillRemoved as string[]) {
    const node = wrap(store, id) as unknown as ArtifactNode;
    const removedPath = derivedPathOf(store, id);
    if (!force) {
      console.log(`[ApeironNgn Artifacts] '${removedPath}' would be tombstoned as removed — held back pending confirmation (re-run with --force to apply).`);
      pendingRemovals.push(removedPath);
      continue;
    }
    console.log(`[ApeironNgn Artifacts] Tombstoning removed artifact '${removedPath}'`);
    tombstoneLiveSubtree(node, new Date().toISOString());
    sweep.removed++;
  }

  const renamedIntoPaths = new Set((matched as Array<{ new: string }>).map((m) => m.new));
  const results: TrackResult[] = [];
  for (const file of files) {
    if (renamedIntoPaths.has(file)) continue; // already fully handled by the rename write above
    results.push(trackArtifact(store, file, graph));
  }

  return { results, sweep, pendingRemovals };
}

/** Scoped counterpart to `trackAllArtifacts`'s rename detection, for `kg:track`/`kg:ingest`'s
 *  explicit-`<path>...` branch (`runTrack`, kgTrack.ts): the "old docs migrate one at a time"
 *  plan (AperasKG/artifacts/discussion/cli.md) means a real corpus-wide sweep can't be the answer
 *  here — `trackAllArtifacts`'s own `listArtifactFiles()` walks *everything* under `artifacts/`,
 *  `archive/` included, which is exactly what turned an ordinary rename attempt into a hard,
 *  unrelated failure (a pre-existing slug-path collision inside `archive/Aperas-dev-status.md`).
 *
 *  This never lists a directory at all. The "added" side is only ever the paths the caller
 *  actually gave (already known — no reason to discover more), filtered to ones with no live
 *  ArtifactNode yet; the "removed" side is only already-*tracked* ArtifactNodes whose own recorded
 *  `path` no longer exists on disk (a cheap `existsSync` per already-known path, not a directory
 *  listing) — so untouched, never-yet-tracked territory like `archive/` can never enter either
 *  side of the match, no matter how large it is.
 *
 *  Uses the same `matchLeftoverByAbstract` (`reconcile.ts`) `trackAllArtifacts` uses below —
 *  order-independent exact-key matching now that its own former position-sensitivity is fixed
 *  (see that function's doc comment).
 *
 *  Deliberately does not tombstone anything: unlike `trackAllArtifacts`, an unmatched "removed"
 *  candidate here just stays exactly as before (still live, still pointing at its old, now-missing
 *  path) rather than being tombstoned — a scoped call only ever knows about the path(s) it was
 *  given, never enough context to be sure nothing else refers to what's now missing. Removal stays
 *  the full sweep's own decision to make, once that path is safe to run again. */
export function trackArtifactsScoped(store: Db, paths: string[], graph: GraphName = store.defaultGraph): { results: TrackResult[]; sweep: ArtifactSweepStats } {
  const artifactsDir = artifactsRootOf(store, graph);
  const newPaths = paths.filter((p) => store.maps.liveAtPath(p, { graph, kind: 'ArtifactNode' }) === undefined);

  const addedCandidates = newPaths.map((path) => {
    const content = readFileSync(join(artifactsDir, path), 'utf-8');
    return { key: extractAbstract(parseMarkdownTree(content).root), item: path };
  });
  const removedCandidates = liveDocumentIdsOfKind(store, 'ArtifactNode', [graph])
    .filter((id) => {
      const node = wrap(store, id) as unknown as ArtifactNode;
      const path = derivedPathOrNull(store, id);
      return path !== null && !node.holder && !existsSync(join(artifactsDir, path));
    })
    .map((id) => ({ key: stripInlineAnchors(((wrap(store, id) as unknown as ArtifactNode).text as string) ?? ''), item: id }));

  const { matched } = matchLeftoverByAbstract(removedCandidates, addedCandidates);

  const sweep: ArtifactSweepStats = { renamed: 0, removed: 0 };
  const renamedIntoPaths = new Set<string>();
  for (const { old: oldId, new: newPath } of matched as Array<{ old: string; new: string }>) {
    const node = wrap(store, oldId) as unknown as ArtifactNode;
    console.log(`[ApeironNgn Artifacts] Detected rename '${derivedPathOf(store, oldId)}' -> '${newPath}' (scoped)`);
    node.trackFromDisk(newPath);
    attachArtifact(store, oldId, newPath, graph);
    sweep.renamed++;
    renamedIntoPaths.add(newPath);
  }

  const results = paths.map((p) => (renamedIntoPaths.has(p) ? { tracked: true } : trackArtifact(store, p, graph)));
  return { results, sweep };
}

/** Whether a block's resolved link outcome actually differs — this is *not* the same question as
 *  "did its text change" (`reconcile.ts`'s own `changed`): the same `[[wikilink]]` code can
 *  resolve differently across two separate ingestions purely because the *target*'s existence
 *  changed elsewhere in the graph in between (a forward reference that was dangling now resolves,
 *  or vice versa) — reconciling this artifact's own tree can never see that, since it's a property
 *  of the rest of the graph, not of this artifact's content. */
function targetSetsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

export interface LinkResolutionStats {
  /** Total `[[wikilink]]` codes across every pending block that resolved to a live target. */
  resolved: number;
  /** Total codes that didn't resolve to anything (logged individually as they're hit). */
  dangling: number;
  /** Blocks whose resolved target *set* differs from before this ingestion — the gained/lost
   *  distinction `reconciliation`'s own `changed` can't make, reported as its own line rather than
   *  folded into that count (Aperas-apeironngn-design.md's ingest rollout notes — a link's
   *  resolution outcome and a block's own authored content are orthogonal facts). */
  changed: number;
  /** The links `findRefusedLinks` flagged that the `'skip'` policy left unlinked (not those set aside for a retry within an ingest run), each with the reason for the refusal. */
  skipped: Array<{ link: string; reason: string }>;
}

/** Whether two position lists hold the same occurrences, whatever order they were read in — purely a
 *  "does the stored `props` need rewriting at all" check, *not* an identity-match condition
 *  (`resolveBlockLinks` matches wikilink `Link` identity on `target` alone; see its own doc comment
 *  for why). The stored list comes back in the engine's order for a set of `props`, which promises
 *  none, and the fresh list is in text order, so the two are compared sorted: otherwise a `Link`
 *  whose positions did not change would have its `StringProp`s rewritten, with new ids, on every
 *  ingest (planning/core.md, "Which order differences are accepted"). */
function positionsEqual(a: number[], b: number[]): boolean {
  const sorted = (list: number[]): number[] => [...list].sort((x, y) => x - y);
  const left = sorted(a);
  const right = sorted(b);
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

/**
 * Resolves each block's raw `linkCodes` into real `Link` subdocuments, run *after* the tree's own
 * write (the implicit `[[wikilink]]` base needs an already-persisted `.parent` chain) — a
 * multi-block sweep over the union of every block with pending codes *and* every block that had
 * wikilink `Link`s before this ingestion (`oldWikilinksByBlock`) — a block whose `[[wikilink]]`s
 * were all removed has no entry in `pending` at all (`extractLinkCodes` only records blocks with at
 * least one code), so it would never get its now-stale `Link`s cleaned up if the sweep only walked
 * `pending`. `oldLinkTargets` (`ingestFromDisk`'s own doc comment) is this same artifact's per-block
 * resolved target sets from *before* this ingestion — diffed against each block's freshly-resolved
 * set here to compute `changed`, the one comparison only possible at this point in the pipeline
 * (not during reconciliation, before any of this ran).
 *
 * One `Link` per distinct target per block, not per raw occurrence (Aperas-apeironngn-design.md §4
 * Step 8). `oldWikilinksByBlock` (id/target/positions, captured by `ingestFromDisk` before
 * `hydrateFromParsed` touched anything) is what makes a wikilink `Link`'s identity stable across a
 * re-ingestion that doesn't actually change it (§5's "tractable half" of the Link-tombstone open
 * question): a freshly-resolved target reuses an old `Link`'s id whenever some old entry names the
 * *same target* — `target` is the real identity key for a wikilink edge, not the position list, so
 * matching is on target alone. `position` drifting (an edit earlier in the same block's text shifts
 * every later occurrence's offset, with no change to the wikilink itself) is deliberately *not*
 * grounds to mint a fresh `Link` — a matched `Link`'s `props` are instead rewritten in place to the
 * fresh position list when they differ, keeping its id (and anything referencing it, e.g.
 * `TreeView.unfolds`) stable. A target with no old match at all mints a fresh `Link`. `block.links`
 * is written exactly once at the end with the full surviving set (wikilink `Link`s either
 * reused-and-repositioned or freshly minted) — `writeField`'s own embed-diff
 * cleanup deletes whatever old wikilink `Link` isn't in that final set, i.e. one whose target
 * disappeared from this block's text entirely.
 */

/** Every `PendingLinkCodes.blockId`/`oldWikilinksByBlock` key used to name an ordinary `BlockNode`
 *  content leaf, so hardcoding the `BlockNode:` prefix was safe. `ArtifactNode`/`FolderNode` owning
 *  real wikilinks of their own (discussion/core.md's 2026-09-20 frontmatter `description` redesign
 *  — the container's own bare snowflake now legitimately appears as a `blockId` too) exposed the
 *  assumption: snowflakes are globally unique across kinds, never reused, so trying each prefix in
 *  turn and taking whichever actually exists resolves either shape correctly, with the by-far-most-
 *  common case (`BlockNode`) checked first. */
export function fullIdForKey(store: Db, key: string): string {
  if (nodeExists(store, `BlockNode:${key}`)) return `BlockNode:${key}`;
  if (nodeExists(store, `ArtifactNode:${key}`)) return `ArtifactNode:${key}`;
  if (nodeExists(store, `FolderNode:${key}`)) return `FolderNode:${key}`;
  return `BlockNode:${key}`;
}

/** A strict full node id (`Kind:` + a valid 13-character snowflake, optionally `:` and a deeper
 *  embedded id) — the shape `resolveCreate.ts`'s `resolveDirectOrSnowflake` passes through unchecked. */
const DIRECT_ID_RE = /^(BlockNode|ArtifactNode|FolderNode):[0-9A-HJKMNP-TV-Z]{13}(:.*)?$/;

/** What is wrong with a link code, when anything is — see `classifyLinkCode`. */
export type LinkCodeProblem =
  | { kind: 'repeated-anchor'; code: string; fragment: string; suggestion: string }
  | { kind: 'unknown-id'; code: string; id: string };

/** The id a code addresses directly, for the three direct-id spellings (`[[BlockNode:X]]`,
 *  `aperas://id/BlockNode:X`, `path#id/BlockNode:X`); `null` for every other code. Deliberately the
 *  same slicing the resolvers do (`resolveFragmentCode`, `resolveCreate.ts`'s `aperas://id/` branch),
 *  so what is checked here is exactly the id that would become the `Link`'s target. */
function directIdOfCode(code: string): string | null {
  if (code.startsWith(APERAS_ID_PREFIX)) return code.slice(APERAS_ID_PREFIX.length);
  if (code.startsWith(APERAS_TREE_PREFIX)) return null;
  const hashIndex = code.indexOf('#');
  if (hashIndex !== -1) {
    const fragment = code.slice(hashIndex + 1);
    return fragment.startsWith('id/') ? fragment.slice(3) : null;
  }
  return DIRECT_ID_RE.test(code) ? code : null;
}

function idNamesANode(store: Db, id: string): boolean {
  try {
    return nodeExists(store, id);
  } catch {
    return false; // an id that is not even a well-formed IRI part names nothing
  }
}

/** Whether `code` is one the writer must refuse, and why (`null` when it is fine): (1) an address
 *  that repeats `#id/` (`path#id/X#id/X`, `aperas://id/X#id/X`), whatever the repeated ids are — the
 *  shape a link takes when copied back from a preview that appended its own anchor; (2) a direct-id
 *  spelling whose id names no node in `store`. A link to a not-yet-existing *deep path* is neither:
 *  it places a holder, as it always has. Pure and read-only. */
export function classifyLinkCode(store: Db, code: string): LinkCodeProblem | null {
  const parts = code.split('#id/');
  const directId = directIdOfCode(code);
  if (parts.length > 2 || (directId !== null && directId.includes('#id/'))) {
    const repeated = parts.slice(1).map((id) => `#id/${id}`);
    const unique = [...new Set(repeated)];
    return {
      kind: 'repeated-anchor',
      code,
      // `aperas://id/X#id/X` has one `#id/` fragment, repeating the id the scheme already names.
      fragment: repeated.length > 1 && unique.length === 1 ? `${unique[0]} (${repeated.length} times)` : repeated.join(' '),
      suggestion: parts.length > 2 ? `${parts[0]}#id/${parts[1]}` : parts[0],
    };
  }
  if (directId !== null && !idNamesANode(store, directId)) return { kind: 'unknown-id', code, id: directId };
  return null;
}

/** One refused link, ready to print. */
export interface RefusedLink {
  blockId: string;
  artifactPath: string | null;
  linkText: string | undefined;
  problem: LinkCodeProblem;
}

/** Why a link is refused, as a clause that follows its label. */
export function refusalReason(r: RefusedLink): string {
  if (r.problem.kind === 'repeated-anchor') {
    return `repeats the anchor ${r.problem.fragment} in "${r.problem.code}" — an address carries its id once; use "${r.problem.suggestion}"`;
  }
  return `points to id "${r.problem.id}", which names no node in the graph ("${r.problem.code}")`;
}

function describeRefusal(r: RefusedLink): string {
  const where = `block ${r.blockId}${r.artifactPath ? ` (${r.artifactPath})` : ''}`;
  const label = r.linkText !== undefined ? `link "${r.linkText}"` : 'a link';
  return `${where}: ${label} ${refusalReason(r)}.`;
}

/** The links among `pending` that must not become a `Link`: each classified by `classifyLinkCode`,
 *  except one the block already has stored. A block's existing wikilink to exactly the target such a
 *  code would resolve to (`oldWikilinksByBlock`) is left alone — refusing it would make unchanged
 *  content unwritable (an ingest of a file, or an edit of a heading above it, re-extracts every code
 *  in the subtree), and it costs nothing to keep: no new bad `Link` appears. Those remain visible to
 *  `check-links`, which is what the repair of stored bad targets starts from. Read-only; touches nothing
 *  in `store`. */
export function findRefusedLinks(
  store: Db,
  pending: PendingLinkCodes[],
  oldWikilinksByBlock: Map<string, Array<{ id: string; target: string; positions: number[] }>> = new Map()
): RefusedLink[] {
  const refused: RefusedLink[] = [];
  for (const { blockId, codes } of pending) {
    let context: { fullId: string; basePath: string | null; artifactPath: string | null } | null = null;
    for (const occ of codes) {
      const problem = classifyLinkCode(store, occ.code);
      if (!problem) continue;
      if (!context) {
        const fullId = fullIdForKey(store, blockId);
        const block = wrap(store, fullId) as unknown as BlockNode;
        context = { fullId, basePath: nodeExists(store, fullId) ? block.toDisplayPath() : null, artifactPath: nodeExists(store, fullId) ? artifactPathOfBlock(block) : null };
      }
      let wouldTarget: string | null = null;
      try {
        wouldTarget = resolveOneCode(store, occ.code, context.basePath, context.artifactPath, false);
      } catch {
        wouldTarget = null;
      }
      if (wouldTarget !== null && (oldWikilinksByBlock.get(blockId) ?? []).some((w) => w.target === wouldTarget)) continue;
      refused.push({ blockId: context.fullId, artifactPath: context.artifactPath, linkText: occ.text, problem });
    }
  }
  return refused;
}

/** Throws one `Error` naming every link `findRefusedLinks` returns for `pending` (block, link text,
 *  and the repeated fragment or the id that names no node); does nothing when there are none.
 *  Exported so a write path can call it *before* it changes anything. */
export function assertLinksAcceptable(
  store: Db,
  pending: PendingLinkCodes[],
  oldWikilinksByBlock: Map<string, Array<{ id: string; target: string; positions: number[] }>> = new Map()
): void {
  const refused = findRefusedLinks(store, pending, oldWikilinksByBlock);
  if (refused.length === 0) return;
  throw new Error(
    `Refusing to store ${refused.length} link(s) that cannot point anywhere:\n` + refused.map((r) => `  - ${describeRefusal(r)}`).join('\n')
  );
}

/** What `resolveBlockLinks` does with a link `findRefusedLinks` flags: `'throw'` (the default, every
 *  write path) refuses the whole call before any `Link` is touched; `'skip'` (ingest from disk, where
 *  the tree is already written and its hash recorded, so a throw would strand the file) leaves that
 *  one link unlinked, warns naming it, and carries on. */
export type BadLinkPolicy = 'throw' | 'skip';

export function resolveBlockLinks(
  store: Db,
  pending: PendingLinkCodes[],
  oldLinkTargets: Map<string, Set<string>> = new Map(),
  oldWikilinksByBlock: Map<string, Array<{ id: string; target: string; positions: number[] }>> = new Map(),
  artifactId?: string,
  onBadLink: BadLinkPolicy = 'throw',
  run?: IngestRun
): LinkResolutionStats {
  let resolved = 0;
  let dangling = 0;
  let changed = 0;
  const danglingCodes = new Set<string>();
  // Before any block's `.links` is rewritten: a link that cannot point anywhere is refused (or, for
  // ingest, set aside) here, so the throw never leaves some blocks relinked and others not.
  const refused = findRefusedLinks(store, pending, oldWikilinksByBlock);
  if (refused.length > 0 && onBadLink === 'throw') assertLinksAcceptable(store, pending, oldWikilinksByBlock);
  // A link to an id that no node has yet but that an anchor of a file of this run gives (design/core.md, A link to an id given in the same ingest) is accepted: it is set aside as a reference to retry, and `retryDanglingRefs` stores it once the
  // run has written the block. An id that no node and no anchor of the run holds stays refused.
  const awaited = (r: RefusedLink): boolean => r.problem.kind === 'unknown-id' && run?.claims.has(r.problem.id) === true;
  const awaiting = new Set<string>(refused.filter(awaited).map((r) => `${r.blockId}\u0000${r.problem.code}`));
  const skipped = new Set<string>(refused.filter((r) => !awaited(r)).map((r) => `${r.blockId}\u0000${r.problem.code}`));
  for (const r of refused) if (!awaited(r)) console.warn(`[ApeironNgn Artifacts] Link not stored — ${describeRefusal(r)}`);
  const skippedLinks = refused.filter((r) => !awaited(r)).map((r) => ({ link: r.linkText ?? r.problem.code, reason: refusalReason(r) }));
  const codesByBlock = new Map(pending.map((p) => [p.blockId, p.codes]));
  const blockIds = new Set([...codesByBlock.keys(), ...oldWikilinksByBlock.keys()]);
  for (const blockId of blockIds) {
    const codes = codesByBlock.get(blockId) ?? [];
    const fullId = fullIdForKey(store, blockId);
    const block = wrap(store, fullId) as unknown as BlockNode;
    const basePath = block.toDisplayPath();
    const artifactPath = artifactPathOfBlock(block);
    const newTargets = new Set<string>();
    const positionsByTarget = new Map<string, number[]>();
    for (const { code, position, requiresAnchorMatch } of codes) {
      if (skipped.has(`${fullId}\u0000${code}`)) continue;
      if (awaiting.has(`${fullId}\u0000${code}`)) { danglingCodes.add(code); continue; } // no Link to a node that is not there: the retry at the end of the run stores it
      let target: string | null = null;
      try {
        target = resolveOneCode(store, code, basePath, artifactPath);
      } catch (err: any) {
        console.warn(`[ApeironNgn Artifacts] Link target '[[${code}]]' in block ${blockId} failed to resolve: ${err.message || err}`);
      }
      if (target) {
        newTargets.add(target);
        resolved++;
        const positions = positionsByTarget.get(target);
        if (positions) positions.push(position);
        else positionsByTarget.set(target, [position]);
      } else {
        // Stashed for `retryDanglingRefs` either way — a matching target minted elsewhere later
        // should get picked back up regardless of which form the code takes. Only a non-fragment
        // code (an explicit `[[code]]`/`aperas://` reference, always meant as internal) is actually
        // *warned* about here, though: a `#fragment` that never resolves is routine, not dangling —
        // most such links are ordinary anchors, never meant as an internal reference at all (see
        // `LinkOccurrence.requiresAnchorMatch`'s own doc comment) — so it stays silent.
        danglingCodes.add(code);
        if (!requiresAnchorMatch) {
          console.warn(`[ApeironNgn Artifacts] Link target '[[${code}]]' in block ${blockId} didn't resolve to any live node — skipping.`);
          dangling++;
        }
      }
    }

    const oldWikilinks = oldWikilinksByBlock.get(blockId) ?? [];
    const wikilinkIds = [...positionsByTarget.entries()].map(([target, positions]) => {
      const reused = oldWikilinks.find((w) => w.target === target);
      if (!reused) return block.mintWikilink(target, positions);
      if (!positionsEqual(reused.positions, positions)) {
        // Same edge (same target), just re-anchored — an unrelated edit earlier in this block's
        // own text shifts every later occurrence's offset without the wikilink itself having
        // "changed" in any sense a reader would recognize, so position drift alone must not churn
        // the `Link`'s id (Aperas-apeironngn-design.md §5 — target is the real identity key here,
        // `position` is metadata *on* that identity, not part of it). Updates in place: `Link.
        // props` is itself `storageKind: 'embed'` (Step 8), so this assignment's own embed-diff
        // (`writeField`) deletes the stale position `StringProp`s and mints the fresh ones, without
        // touching the `Link`'s own id or its `target`.
        (wrap(store, reused.id) as unknown as Link).props = positions.map(
          (position) => ({ '@type': 'StringProp', key: 'position', value: String(position) })
        ) as unknown as ApeironNode[];
      }
      return reused.id;
    });
    block.links = wikilinkIds.length ? (wikilinkIds as unknown as ApeironNode[]) : undefined;

    if (!targetSetsEqual(oldLinkTargets.get(blockId) ?? new Set(), newTargets)) changed++;
  }

  // Rewrite the artifact's own `danglingRef` props wholesale to exactly the current set — an old
  // entry not reproduced here either resolved just now or its code was edited out of the text
  // entirely, either way no longer worth retrying. `artifactId` is only absent for a caller with no
  // real artifact context (none exist today; kept optional so this stays a pure addition).
  if (artifactId) {
    const artifact = wrap(store, artifactId) as unknown as { props?: ApeironNode[] };
    const survivingProps = ((artifact.props as unknown as PropEntry[] | undefined) ?? []).filter((p) => p.key !== DANGLING_REF_PROP);
    const freshDanglingProps = [...danglingCodes].map((code) => ({ '@type': 'StringProp' as const, key: DANGLING_REF_PROP, value: code }));
    const merged = [...survivingProps, ...freshDanglingProps];
    artifact.props = merged.length ? (merged as unknown as ApeironNode[]) : undefined;
  }

  return { resolved, dangling, changed, skipped: skippedLinks };
}

/**
 * Retries every currently-stashed `danglingRef` across every live artifact, against the graph's
 * *current* state — the fix for a real gap: an artifact's own text not changing means it never gets
 * re-ingested, so a link it couldn't resolve when it was last ingested stays exactly that stale
 * forever, even after whatever it was looking for genuinely comes into existence somewhere else in
 * the corpus (a new anchor, a renamed heading, an artifact ingested for the first time). Called once
 * per `kg:ingest` invocation (`kgIngest.ts`'s `runIngest`), after the explicitly-requested artifacts
 * and the folder tree are both already settled, so retried resolutions see the fullest possible
 * picture. An artifact with at least one now-resolvable code is force-reingested via
 * `bypassUnchangedCheck` (`node.ts`'s `ingestFromDisk`) — its own text is unchanged, so this isn't a
 * real re-parse, just a fresh run of link resolution against a tree that didn't need rebuilding;
 * `resolveBlockLinks` running again is what actually mints the newly-resolvable `Link`s and clears
 * the now-stale `danglingRef` entries. One pass, not a fixed-point loop to a cascade's own end — a
 * chain of three or more artifacts each newly unblocking the next is vanishingly unlikely in
 * practice, and not worth the added complexity to cover today.
 */
export function retryDanglingRefs(store: Db, force: boolean = false, graphs: readonly GraphName[] = pathGraphs(store)): { reingested: string[]; failed: IngestFailure[] } {
  const reingested: string[] = [];
  const failed: IngestFailure[] = [];
  for (const id of liveDocumentIdsOfKind(store, 'ArtifactNode', graphs)) {
    const artifact = wrap(store, id) as unknown as ArtifactNode;
    const danglingCodes = getProps(artifact as unknown as any, DANGLING_REF_PROP);
    if (danglingCodes.length === 0) continue;
    const graph = graphOfId(store, id)!;
    const artifactPath = derivedPathOf(store, id);
    // The path as a reference to the node reads it (a thread document with the alias `.threads`): the base of the codes it holds.
    const referencePath = aliasedPath(store, graph, artifactPath);
    const hasNewlyResolvable = danglingCodes.some((code) => {
      try {
        return withFilesGraph(store, graph, () => resolveOneCode(store, code, referencePath, referencePath)) !== null;
      } catch {
        return false;
      }
    });
    if (!hasNewlyResolvable) continue;
    // Same isolate-per-file fix as `ingestOne` above, and the same reason: one artifact's retry
    // failing here must not abort every other artifact still queued in this same pass.
    try {
      const result = withFilesGraph(store, graph, () => ingestArtifact(store, artifactPath, force, true, graph));
      if (result && !result.pendingConfirmation) reingested.push(shownPath(store, graph, artifactPath));
    } catch (err: any) {
      failed.push({ path: shownPath(store, graph, artifactPath), error: err?.message ?? String(err) });
    }
  }
  return { reingested, failed };
}

/** AST-parses and commits a tracked artifact into a fractal tree of BlockNodes, delegating the
 *  actual work to `ArtifactNode.ingestFromDisk` (`node.ts`) — this wrapper only finds the node and
 *  resolves the wikilinks it turned up, once its own tree write has finished.
 *
 *  `force` (Aperas-crud-design.md §14): passed straight through to `ingestFromDisk`. When it comes
 *  back with `pendingConfirmation` set, the *body* write was held back — but `pendingLinks` isn't
 *  empty even then any more (discussion/core.md's 2026-09-20 redesign): `description` is applied
 *  unconditionally, ahead of the tombstone-confirmation gate (`ingestFromDisk`'s own doc comment),
 *  so its own link codes still need resolving here regardless of which branch fired.
 *
 *  `bypassUnchangedCheck`: passed straight through to `ingestFromDisk` — see its own doc comment
 *  (`node.ts`); `retryDanglingRefs` below is the one caller that ever passes `true`. */
export function ingestArtifact(store: Db, artifactPath: string, force: boolean = false, bypassUnchangedCheck: boolean = false, graph: GraphName = store.defaultGraph, run?: IngestRun): (IngestResult & { linkResolution: LinkResolutionStats; pendingConfirmation?: Array<{ blockId: string; type?: string; title?: string }> }) | null {
  const existingId = store.maps.liveAtPath(artifactPath, { graph, kind: 'ArtifactNode' });
  if (!existingId) {
    throw new Error(`Artifact '${artifactPath}' is not tracked yet — run track first.`);
  }
  const record = wrap(store, existingId) as unknown as ArtifactNode;
  // A file whose ingestion throws leaves none of the blocks and links it made (the write layer's `guard`); what it changed in nodes that were already there stays.
  return store.write.guard(() => {
    const result = record.ingestFromDisk(force, bypassUnchangedCheck, run);
    if (!result) return null;
    const { pendingLinks: firstLinks, oldLinkTargets, oldWikilinksByBlock, secondPass, ...rest } = result;
    const pendingLinks = secondPass ? secondPass() : firstLinks;
    const linkResolution = resolveBlockLinks(store, pendingLinks, oldLinkTargets, oldWikilinksByBlock, existingId, 'skip', run);
    return { ...rest, linkResolution };
  });
}

/** `ingestArtifact`'s own non-null result shape, incl. `linkResolution` — named once here so
 *  `ingestAllArtifacts`/`ingestArtifacts` don't each separately (and driftably) redeclare it. */
type SingleIngestResult = NonNullable<ReturnType<typeof ingestArtifact>>;

/** One file's ingestion failing mid-batch (a bad wikilink, a parse error, anything `ingestArtifact`
 *  throws) — collected rather than left to propagate. */
export interface IngestFailure {
  path: string;
  error: string;
}

/** Shared by `ingestAllArtifacts`/`ingestArtifacts`: runs `ingestArtifact` for one file, catching
 *  anything it throws into an `IngestFailure` instead of letting it escape the loop — the fix for
 *  "a multi-artifact `kg:ingest` isn't transactional" (issues/core.md): without this, one bad file
 *  partway through a batch left every earlier file's writes already committed with no rollback,
 *  and every later file in the same run never attempted at all. True all-or-nothing would need a
 *  store-wide snapshot/rollback primitive that doesn't exist here; isolating failures per file
 *  instead — matching the pattern this module already uses for `untracked` below — means a bad
 *  file no longer silently aborts the rest of the batch, and the caller gets an accurate report of
 *  exactly what succeeded and what didn't instead of a mid-loop throw. */
function ingestOne(store: Db, file: string, force: boolean, ingested: Array<{ path: string } & SingleIngestResult>, failed: IngestFailure[], graph: GraphName = store.defaultGraph, run?: IngestRun): void {
  try {
    const result = ingestArtifact(store, file, force, false, graph, run);
    if (result) ingested.push({ path: aliasedPath(store, graph, file), ...result });
  } catch (err: any) {
    failed.push({ path: file, error: err?.message ?? String(err) });
  }
}

/** Ingests every already-tracked artifact whose file hash has changed since its last ingestion.
 *  A file on disk with no `ArtifactNode` yet is skipped (reported via `untracked`, not thrown)
 *  rather than aborting the whole sweep — run `kg:track` (or pass the path directly to
 *  `kg:ingest`) to pick it up. `untracked` is returned rather than logged directly because this
 *  runs inside the shared service process, spawned with `stdio: 'ignore'` (`serviceClient.ts`) —
 *  anything printed here is discarded; only the CLI client that issued the request can surface it. */
export function ingestAllArtifacts(store: Db, force: boolean = false, graph: GraphName = store.defaultGraph): { ingested: Array<{ path: string } & SingleIngestResult>; untracked: string[]; failed: IngestFailure[] } {
  const files = listArtifactFiles(artifactsRootOf(store, graph));
  const ingested: Array<{ path: string } & SingleIngestResult> = [];
  const untracked: string[] = [];
  const failed: IngestFailure[] = [];
  const run = planIngestRun(store, graph, files);
  for (const file of files) {
    if (store.maps.liveAtPath(file, { graph, kind: 'ArtifactNode' }) === undefined) {
      untracked.push(file);
      continue;
    }
    ingestOne(store, file, force, ingested, failed, graph, run);
  }
  return { ingested, untracked, failed };
}

/** Ingests exactly the given artifact paths of the artifacts root of `graph` (default: the default graph; `expandArtifactPaths` turns any directory among them
 *  into every artifact file under it, recursively — `kg:ingest archive` ingests the whole folder).
 *  Assumes every path is already tracked — `kgIngest.ts`'s `runIngest` tracks each one first (and
 *  rebuilds the folder tree) *before* calling this, specifically so a brand-new file's own folder
 *  is already attached by the time this ingests it and resolves its wikilinks against it. */
export function ingestArtifacts(store: Db, paths: string[], force: boolean = false, graph: GraphName = store.defaultGraph): { ingested: Array<{ path: string } & SingleIngestResult>; failed: IngestFailure[] } {
  const ingested: Array<{ path: string } & SingleIngestResult> = [];
  const failed: IngestFailure[] = [];
  const files = expandArtifactPaths(paths, artifactsRootOf(store, graph));
  const run = planIngestRun(store, graph, files);
  for (const path of files) {
    ingestOne(store, path, force, ingested, failed, graph, run);
  }
  return { ingested, failed };
}
