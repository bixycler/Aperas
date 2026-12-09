// The conversion of the internal references of a text to the stored form `[title](aperas://id/<ID>)` (design/linking.md: The conversion, The stored form, The input forms, The label).
// A pure function: no store and no I/O. What needs the graph comes in as two functions of the caller, `resolve` (a code that names no id by its text) and `titleOf` (the label of a reference written with none).
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { internalLinkOf } from './astParser';

const processor = unified().use(remarkParse).use(remarkGfm);

const ID_PREFIX = 'aperas://id/';
const ID_RE = /^[A-Za-z]+:[0-9A-Za-z]+$/;
/** An id written as plain text (`aperas://id/BlockNode:00E5BR67Z0001`), the second shape of a bare reference. */
const PLAIN_ID_RE = /aperas:\/\/id\/([A-Za-z]+:[0-9A-Za-z]+)/g;

/** Where the text lives, as `resolveOneCode` reads it: `basePath` for a deep path, `artifactPath` for a path or a fragment. Passed to `resolve` untouched. */
export interface LinkPlace {
  basePath: string | null;
  artifactPath: string | null;
}

export interface ConvertedLink {
  /** Offset in the returned text of the `[` that opens the stored link. */
  position: number;
  /** The id of the target, as stored. */
  id: string;
  /** The label as stored. */
  label: string;
}

export interface UnconvertedLink {
  /** Offset in the returned text of the `[` of the link left as it was written. */
  position: number;
  code: string;
  /** Set for a `#fragment` form: a miss is routine (an ordinary anchor link), not a dangling reference. */
  requiresAnchorMatch?: boolean;
}

export interface ConvertResult {
  text: string;
  /** Every internal reference of the returned text that is stored as `[title](aperas://id/<ID>)`, in text order. */
  links: ConvertedLink[];
  /** Internal-looking links whose code `resolve` could not give an id for; left as written. */
  unresolved: UnconvertedLink[];
}

interface Edit {
  start: number;
  end: number;
  replacement: string;
  id: string;
  label: string;
}

/** The id a code names by its text, with no look at the graph: `aperas://id/<ID>` and a `#id/<ID>` fragment of a compatible link (the path before it is not read). */
function idByText(code: string): string | null {
  let candidate: string | null = null;
  if (code.startsWith(ID_PREFIX)) candidate = code.slice(ID_PREFIX.length);
  else {
    const hash = code.indexOf('#id/');
    if (hash >= 0 && !code.includes('://')) candidate = code.slice(hash + 4);
  }
  return candidate !== null && ID_RE.test(candidate) ? candidate : null;
}

/**
 * Converts every internal reference of `text` to `[title](aperas://id/<ID>)`.
 * A link `[title](destination)` keeps its title as typed; a reference written with no label (an autolink `<aperas://id/<ID>>`, the id as plain text, an empty label `[](…)`) takes `titleOf(id)`, once.
 * `aperas://id/<ID>` and the `#id/<ID>` forms convert by their text; every other form (a deep path, a `#<slug-path>`, a whole-file link, the legacy `[[code]]`) goes through `resolve`, and a code it cannot resolve is left as written and reported in `unresolved`.
 * Inline code and code blocks are left alone. Converting the returned text again changes nothing.
 */
export function convertLinks(
  text: string,
  place: LinkPlace,
  resolve: (code: string, place: LinkPlace) => string | null,
  titleOf: (id: string) => string,
): ConvertResult {
  const edits: Edit[] = [];
  const kept: Array<{ start: number; id: string; label: string }> = [];
  const failed: Array<{ start: number; code: string; requiresAnchorMatch?: boolean }> = [];

  const walk = (node: any): void => {
    if (node.type === 'inlineCode' || node.type === 'code' || node.type === 'html') return;
    if (node.type === 'link') {
      const internal = internalLinkOf(node.url ?? '');
      if (!internal) return;
      const start: number = node.position.start.offset;
      const end: number = node.position.end.offset;
      const source = text.slice(start, end);
      const id = idByText(internal.code) ?? resolve(internal.code, place);
      if (id === null) {
        failed.push({ start, code: internal.code, ...(internal.requiresAnchorMatch ? { requiresAnchorMatch: true } : {}) });
        return;
      }
      const children: any[] = node.children ?? [];
      // An autolink (`<…>`) and an empty label have none to keep.
      const typed = source.startsWith('[') && children.length > 0
        ? text.slice(children[0].position.start.offset, children[children.length - 1].position.end.offset)
        : '';
      const label = typed.length > 0 ? typed : titleOf(id);
      const replacement = `[${label}](${ID_PREFIX}${id})`;
      if (replacement === source) kept.push({ start, id, label });
      else edits.push({ start, end, replacement, id, label });
      return;
    }
    if (node.type === 'text' && node.position) {
      const start: number = node.position.start.offset;
      const source = text.slice(start, node.position.end.offset);
      // Only where the source of the node is the text as it reads: an escape would shift the offsets of the match.
      if (source === node.value) {
        for (const m of source.matchAll(PLAIN_ID_RE)) {
          const at = start + (m.index ?? 0);
          const label = titleOf(m[1]);
          edits.push({ start: at, end: at + m[0].length, replacement: `[${label}](${ID_PREFIX}${m[1]})`, id: m[1], label });
        }
      }
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(processor.parse(text));

  edits.sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  let delta = 0;
  const links: ConvertedLink[] = [];
  const shiftOf = (offset: number): number => {
    // The shift of a source offset: every edit that ends at or before it moves it by its growth.
    let shift = 0;
    for (const e of edits) if (e.end <= offset) shift += e.replacement.length - (e.end - e.start);
    return shift;
  };
  for (const e of edits) {
    out += text.slice(cursor, e.start) + e.replacement;
    cursor = e.end;
    links.push({ position: e.start + delta, id: e.id, label: e.label });
    delta += e.replacement.length - (e.end - e.start);
  }
  out += text.slice(cursor);
  for (const k of kept) links.push({ position: k.start + shiftOf(k.start), id: k.id, label: k.label });
  links.sort((a, b) => a.position - b.position);
  const unresolved = failed.map((f) => ({ position: f.start + shiftOf(f.start), code: f.code, ...(f.requiresAnchorMatch ? { requiresAnchorMatch: true as const } : {}) }));
  return { text: out, links, unresolved };
}

/**
 * The reverse of `convertLinks`, for the projection (design/linking.md: The projection): rewrites the destination of every stored reference `[title](aperas://id/<ID>)` of `text` to the one `destinationOf(id)` gives (`<relative path>#id/<ID>` or `<relative path>`), leaving the label as stored.
 * A reference whose id gets `null` (no node, no place) stays in the stored form. Inline code, code blocks and raw HTML are left alone. A pure function, as `convertLinks` is: the places of the targets come in as `destinationOf`.
 */
export function projectLinks(text: string, destinationOf: (id: string) => string | null): string {
  if (!text.includes(ID_PREFIX)) return text;
  const edits: Array<{ start: number; end: number; replacement: string }> = [];
  const walk = (node: any): void => {
    if (node.type === 'inlineCode' || node.type === 'code' || node.type === 'html') return;
    if (node.type === 'link' && typeof node.url === 'string' && node.url.startsWith(ID_PREFIX) && node.position) {
      const start: number = node.position.start.offset;
      const end: number = node.position.end.offset;
      const source = text.slice(start, end);
      const id = node.url.slice(ID_PREFIX.length);
      // Only the written link `[label](aperas://id/<ID>)`: the stored form is never an autolink.
      const at = source.lastIndexOf(node.url);
      if (source.startsWith('[') && at > 0 && ID_RE.test(id)) {
        const destination = destinationOf(id);
        if (destination !== null) edits.push({ start: start + at, end: start + at + node.url.length, replacement: destination });
      }
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(processor.parse(text));
  let out = '';
  let cursor = 0;
  for (const e of edits.sort((a, b) => a.start - b.start)) {
    out += text.slice(cursor, e.start) + e.replacement;
    cursor = e.end;
  }
  return out + text.slice(cursor);
}
