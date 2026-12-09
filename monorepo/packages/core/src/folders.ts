/**
 * Aperas Phase 1: FolderNode tree building — engine-agnostic (Aperas-apeironngn-design.md §4
 * rollout, archiving step). Builds the structural layer of the fractal tree — one FolderNode per
 * directory under AperasKG/artifacts/, each absorbing its own README.md (if present) per
 * AperasKG/artifacts/Aperas-core-ontology-design.md §4.A. README.md is never exposed as a
 * separate ArtifactNode; its top-level parsed blocks become the FolderNode's own children,
 * alongside nested FolderNodes and ArtifactNode references.
 *
 * `shell/folders.ts` reuses `buildFolderTree`/`collectFolderPaths`/`countFolders` directly.
 * The TerminusDB `client`-based commit wrappers (`getFolderRecord`/`ingestFolderTree`) that used to
 * live here moved to `foldersTdb.ts`, headed to `.archive/` with `kgCli.ts`.
 *
 * A README's own content children get the same reconciliation an `ArtifactNode` already gets
 * (`node.ts`'s `ingestFromDisk`, via `reconcile.ts`'s `reconcileTree`) — matching by content
 * against the existing FolderNode's own `readmeChildren` (when present) and carrying forward a matched
 * block's old id, rather than the pre-Task-3 behavior of re-minting every README content block's
 * id on every single ingestion. That churn was invisible before nothing in the rendered output
 * depended on those ids; `astParser.ts`/`project.ts`'s id-anchor (AperasKG/artifacts/planning/
 * linking.md's Task 3) made it visible (`verify.ts`'s FolderNode README stability test caught it).
 * `reconcileTree` itself needs no `Store` (pure), so it runs right here; only *applying* the
 * tombstones it returns for genuinely-removed old content needs one, so those bubble up through
 * `pendingTombstones` (an output array) for the `Store`-aware caller (`shell/folders.ts`) to apply.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseMarkdownTree, extractAbstract, parseFrontmatterFields, collectLinkCodesFromText, extractLangFromFrontmatter, type ParsedBlockNode, type DocLang } from './astParser';
import { isReadmeFilename, type PendingLinkCodes } from './artifacts';
import { generateNodeId } from './snowflake';
import { carryForwardProp, type PropEntry } from './props';
import { reconcileTree } from './reconcile';

export interface ParsedFolderNode {
  "@type": "FolderNode";
  folderId: string;
  path: string;
  title: string;
  text?: string;
  children: unknown[];
  props?: PropEntry[];
}

/** What `buildFolderTree` asks of the graph by a path: the shell answers each from the one map of live nodes by path
 *  (`shell/lookups.ts`'s `liveAtPath`), so none of them is a copy made before the walk. */
export interface FolderReaders {
  /** The bare snowflake of the live FolderNode at `path`, whose id a rebuilt folder keeps. */
  folderKeyAt(path: string): string | undefined;
  /** The bare snowflake of the live ArtifactNode at `path`, by which the folder refers to it. */
  artifactKeyAt(path: string): string | undefined;
  /** What of the live FolderNode at `path` a rebuild carries forward: its `props` and its README content in reconcile shape. */
  existingAt(path: string): { props?: PropEntry[]; readmeChildren?: ParsedBlockNode[] } | undefined;
  /** Converts the internal references of a README's fresh parse (its blocks) and of its `description` to the stored form, before the reconcile compares; `path` is the README's own path. */
  convertTree?(root: ParsedBlockNode, path: string, lang: DocLang): void;
  /** Decides which of the ids that the anchors of a README's fresh parse give its blocks keep (`shell/givenIds.ts`), before the conversion and the reconcile; `folderKey` is the folder that holds the README, `path` the README's own. */
  resolveIds?(root: ParsedBlockNode, folderKey: string, path: string): void;
  convertText?(text: string, path: string): string;
}

export function buildFolderTree(
  absoluteDir: string,
  artifactsDir: string,
  readers: FolderReaders,
  pendingTombstones: any[] = [],
  pendingDescriptionLinks: PendingLinkCodes[] = []
): ParsedFolderNode {
  const relPath = relative(artifactsDir, absoluteDir);
  const isRoot = relPath === '';
  const path = isRoot ? '.' : relPath;
  const title = isRoot ? 'Artifacts' : relPath.split('/').pop()!;
  const folderId = readers.folderKeyAt(path) ?? generateNodeId();

  const entries = readdirSync(absoluteDir).sort();

  const structuralChildren: unknown[] = [];
  let readmeChildren: unknown[] = [];
  let readmeText = '';
  let readmeProps: PropEntry[] | undefined;

  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    const fullPath = join(absoluteDir, entry);
    const stat = statSync(fullPath);

    if (stat.isDirectory()) {
      structuralChildren.push(buildFolderTree(fullPath, artifactsDir, readers, pendingTombstones, pendingDescriptionLinks));
      continue;
    }
    if (!entry.endsWith('.md')) continue;

    if (isReadmeFilename(entry)) {
      const content = readFileSync(fullPath, 'utf-8');
      const { root: parsedRoot, frontmatter } = parseMarkdownTree(content);
      // Copy, not consume (Aperas-apeironngn-design.md, ArtifactNode/FolderNode.text): a real
      // README is usually headed (`# Title` first, not a bare leading paragraph), so requiring a
      // literal top-level paragraph to consume produced an empty abstract for the common case.
      // `extractAbstract` finds the first non-blank descendant text anywhere in the tree instead
      // — the same primitive `ArtifactNode.text` already used — and nothing is removed from
      // `readmeChildren`, so this deliberately duplicates whatever that text already is among the
      // README's own rendered children.
      readers.resolveIds?.(parsedRoot, folderId, relative(artifactsDir, fullPath));
      readers.convertTree?.(parsedRoot, relative(artifactsDir, fullPath), extractLangFromFrontmatter(frontmatter));
      readmeText = extractAbstract(parsedRoot);
      // Reconcile against the existing FolderNode's own README content (if any), the same
      // `reconcileTree` an `ArtifactNode` uses (`node.ts`'s `ingestFromDisk`) — matches by content,
      // carries a matched block's old id forward onto the fresh parse, and reports genuinely
      // removed old content as tombstones (collected into `pendingTombstones` for the `Store`-aware
      // caller to apply — this function itself has no `Store`). A folder with no README yet has no
      // existing FolderNode at all — first-time ingest, nothing to reconcile against, same as
      // `ArtifactNode.ingestFromDisk`'s own `hadContent` gate.
      const existing = readers.existingAt(path);
      const existingReadmeChildren = existing?.readmeChildren;
      if (existingReadmeChildren) {
        const oldRoot = { type: 'root', title: 'Document Root', blockId: '', children: existingReadmeChildren };
        const { finalTree, tombstones } = reconcileTree(oldRoot, parsedRoot);
        readmeChildren = finalTree.children;
        pendingTombstones.push(...tombstones);
      } else {
        readmeChildren = parsedRoot.children;
      }
      // One `StringProp` per frontmatter key, not one opaque blob — same redesign, same
      // `carryForwardProp` id-preservation, as `ArtifactNode.ingestFromDisk` (discussion/core.md's
      // 2026-09-20 entry). `description` is author-opt-in only — never seeded from `readmeText`:
      // tried once corpus-wide, reverted the same day, since a README's first descendant is
      // routinely not a real description at all. `description`'s own markdown links are extracted
      // the same way any block's text is and bubbled up via `pendingDescriptionLinks` (this function
      // has no `Store` to resolve them against itself) for `shell/folders.ts`'s
      // `ingestFolderTree` to resolve once the whole tree write actually lands, keyed by this
      // folder's own bare snowflake.
      const frontmatterFields = parseFrontmatterFields(frontmatter);
      if (frontmatterFields.description && readers.convertText) frontmatterFields.description = readers.convertText(frontmatterFields.description, relative(artifactsDir, fullPath));
      readmeProps = Object.keys(frontmatterFields).length > 0
        ? Object.entries(frontmatterFields).map(([key, value]) => carryForwardProp(existing?.props, key, value))
        : undefined;
      const descriptionLinkCodes = collectLinkCodesFromText(frontmatterFields.description ?? '');
      if (descriptionLinkCodes.length > 0) pendingDescriptionLinks.push({ blockId: folderId, codes: descriptionLinkCodes });
      // readmeChildren are relocated straight into FolderNode.children, never kept under a
      // persisted root block of their own — no `.parent` stamping needed here any more
      // (Aperas-apeironngn-design.md §5's `parent`/`PARENT_PRED` merge): `FolderNode.children = ...`
      // stamps each top-level child's real `parent` to this folder automatically, as a side effect
      // of the containment write, once this parsed tree reaches `node.ts`'s `hydrateFromParsed`.
    } else {
      const artifactPath = relative(artifactsDir, fullPath);
      // Reference an independently tracked/ingested ArtifactNode by its actual (Snowflake)
      // id rather than by path — path is no longer the key, so `ArtifactNode:${path}` would
      // be a broken reference. A file not yet tracked (no artifactId assigned) is skipped
      // rather than referenced incorrectly; kg:track runs before kg:ingest in the normal flow.
      const artifactId = readers.artifactKeyAt(artifactPath);
      if (artifactId) {
        structuralChildren.push(`ArtifactNode:${artifactId}`);
      } else {
        console.warn(`[Aperas Folders] '${artifactPath}' has no tracked ArtifactNode yet — omitting from folder tree until tracked.`);
      }
    }
  }

  return {
    "@type": "FolderNode",
    folderId,
    path,
    title,
    ...(readmeText ? { text: readmeText } : {}),
    ...(readmeProps ? { props: readmeProps } : {}),
    children: [...readmeChildren, ...structuralChildren]
  };
}

/** Every FolderNode path in a freshly-built tree, root included, for rename-detection bookkeeping. */
export function collectFolderPaths(node: ParsedFolderNode, out: Map<string, ParsedFolderNode>): void {
  out.set(node.path, node);
  for (const child of node.children) {
    if (typeof child === 'object' && child !== null && (child as any)['@type'] === 'FolderNode') {
      collectFolderPaths(child as ParsedFolderNode, out);
    }
  }
}

export function countFolders(node: ParsedFolderNode): number {
  const nested = node.children.filter(
    (c): c is ParsedFolderNode => typeof c === 'object' && c !== null && (c as any)['@type'] === 'FolderNode'
  );
  return 1 + nested.reduce((sum, c) => sum + countFolders(c), 0);
}

