// The cache of serialized documents (planning/core.md, the cheaper flush): the text of each file of the mirror, kept as the serialized text of each of its
// documents, so that a flush serializes again only the documents a write changed and joins the rest. The bytes are those of `dumpText` (`mirrorDump.ts`),
// byte for byte: a document is `JSON.stringify(document, null, 2)` indented by two spaces, as it stands inside the array that `documentsText` writes.
//   - The engine tells the cache of every node whose record a write may have changed (`observeChanges` of the interface); the cache keeps those ids, graph by graph, and
//     serializes them again when the text of a file of that graph is asked for. A node changed is serialized again as its own document, and so is each of
//     its owners up the chain of its id, since a document writes the nodes it embeds inline.
//   - A file is read whole from the engine the first time its text is asked for, and after a graph was created or dropped.
//   - The cache holds the text of every document of the files it was asked for, about the size of those files.
import type { Engine, GraphName, Id } from '@aperas/core/apeironNgn/interface';
import { compareIds } from '@aperas/core/apeironNgn/order';
import { kindOfId, ownerOfId } from '@aperas/core/apeironNgn/ids';
import { documentReader, type MirrorDocument } from './mirrorDump';
import { EMPTY_FILE_TEXT } from './mirrorFiles';

/** The serialized text of one document as it stands in the array of its file: two spaces deeper than `JSON.stringify(document, null, 2)`. */
const documentText = (document: MirrorDocument): string => JSON.stringify(document, null, 2).replace(/\n/g, '\n  ');

/** The documents of one file: their ids in the order of `compareIds`, and the text of each. */
interface FileEntry {
  readonly ids: Id[];
  readonly texts: Map<Id, string>;
}

/** Where `id` stands in the sorted `ids`, or where it would be put. */
function placeOf(ids: readonly Id[], id: Id): { at: number; found: boolean } {
  let lo = 0;
  let hi = ids.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const c = compareIds(ids[mid]!, id);
    if (c === 0) return { at: mid, found: true };
    if (c < 0) lo = mid + 1;
    else hi = mid;
  }
  return { at: lo, found: false };
}

export class DumpCache {
  private readonly engine: Engine;
  private readonly read: (graph: GraphName, id: Id) => MirrorDocument | undefined;
  /** The files read, by graph and then by kind. */
  private readonly files = new Map<GraphName, Map<string, FileEntry>>();
  /** The nodes changed since the files of their graph were last brought up to date; `all` when the graph was created or dropped. */
  private readonly dirty = new Map<GraphName, Set<Id> | 'all'>();
  private readonly stop: () => void;

  constructor(engine: Engine) {
    this.engine = engine;
    this.read = documentReader(engine);
    this.stop = engine.observeChanges((graph, id) => this.mark(graph, id));
  }

  /** Stops listening to the engine: a cache of an engine that is let go. */
  dispose(): void {
    this.stop();
    this.files.clear();
    this.dirty.clear();
  }

  private mark(graph: GraphName, id: Id | undefined): void {
    if (!this.files.has(graph)) return; // nothing of this graph is held: it is read whole when asked for
    const held = this.dirty.get(graph);
    if (held === 'all') return;
    if (id === undefined) { this.dirty.set(graph, 'all'); return; }
    if (held === undefined) this.dirty.set(graph, new Set([id]));
    else held.add(id);
  }

  /** The text of the file of `kind` in `graph`, as `dumpText` gives it. */
  text(graph: GraphName, kind: string): string {
    this.update(graph);
    let byKind = this.files.get(graph);
    if (byKind === undefined) {
      byKind = new Map();
      this.files.set(graph, byKind);
    }
    let entry = byKind.get(kind);
    if (entry === undefined) {
      const ids = this.engine.idsOfKind(graph, kind).sort(compareIds);
      const texts = new Map<Id, string>();
      for (const id of ids) texts.set(id, documentText(this.read(graph, id)!));
      entry = { ids, texts };
      byKind.set(kind, entry);
    }
    if (entry.ids.length === 0) return EMPTY_FILE_TEXT;
    const parts = new Array<string>(entry.ids.length);
    for (let i = 0; i < entry.ids.length; i++) parts[i] = entry.texts.get(entry.ids[i]!)!;
    return `[\n  ${parts.join(',\n  ')}\n]\n`;
  }

  /** Serializes again the documents of the files held of `graph` that the changes since the last call name. */
  private update(graph: GraphName): void {
    const held = this.dirty.get(graph);
    if (held === undefined) return;
    this.dirty.delete(graph);
    const byKind = this.files.get(graph);
    if (byKind === undefined) return;
    if (held === 'all') { this.files.delete(graph); return; }
    const done = new Set<Id>();
    for (const changed of held) {
      // The node itself and each of its owners: the document of an owner writes what it embeds inline.
      for (let id: Id | undefined = changed; id !== undefined; id = ownerOfId(id)) {
        if (done.has(id)) continue;
        done.add(id);
        const kind = kindOfId(id);
        const entry = kind === undefined ? undefined : byKind.get(kind);
        if (entry !== undefined) this.refresh(graph, entry, id);
      }
    }
  }

  /** Brings the document of `id` in `entry` up to the engine: serialized again, put in, or taken out. */
  private refresh(graph: GraphName, entry: FileEntry, id: Id): void {
    const { at, found } = placeOf(entry.ids, id);
    const document = this.read(graph, id);
    if (document === undefined) {
      if (found) { entry.ids.splice(at, 1); entry.texts.delete(id); }
      return;
    }
    if (!found) entry.ids.splice(at, 0, id);
    entry.texts.set(id, documentText(document));
  }
}
