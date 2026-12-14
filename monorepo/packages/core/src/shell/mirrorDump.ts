// The dump (planning/core.md, Batch 9 steps 1 and 5; design/core.md, "Format", "Orders in the mirror", "A flush is a dump"): the shell reads the
// records of each kind of each graph out of the engine through its persistence API, serializes them and rebuilds nothing from pairs. A
// document lists `@id`, `@type` and the kind's fields in the order the schema declares them; a field that is unset or an empty set is left
// out, except the containment field, which is always written, as an empty array when empty; the documents of a file, the embedded entries
// of a set field and the values of a reference set are in id order by code point (`compareIds`, never `localeCompare`); a value is written
// as it was read. Which file holds the records of a graph and a kind is the mapping the caller passes in (`mirrorFiles.ts`).
// Only the service writes the mirror and a flush rewrites a whole file; when it runs, and the guard against a file that changed on
// disk, are the service's. This file decides neither.
import { mkdirSync } from 'node:fs';
import { atomicWriteFile } from './atomicWrite';
import { dirname, resolve } from 'node:path';
import { compareIds } from '@aperas/core/apeironNgn/order';
import type { Engine, GraphName, Id, Value } from '@aperas/core/apeironNgn/interface';
import type { FieldDef, KindDef } from '@aperas/core/apeironNgn/schema';
import { stampIfUnstamped } from '../storedShape';
import { checkMapping, checkMappingKinds, documentsText, type MirrorFile, type MirrorMapping } from './mirrorFiles';

/** A document of the mirror, as JSON: `@id` and `@type` first, then the fields in the schema's order. */
export type MirrorDocument = Record<string, unknown>;

/** What one file of a dump holds. */
export interface DumpedFile {
  readonly graph: GraphName;
  readonly kind: string;
  /** The path written, resolved from the root. */
  readonly path: string;
  readonly documents: number;
}

/** Literal values of a set: by the name of their type and then by value, a plain comparison (a set of literals does not occur in the Aperas schema). */
function compareLiterals(a: Value, b: Value): number {
  if (typeof a !== typeof b) return typeof a < typeof b ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reads documents out of one engine. Built for an engine once, so that the kind definitions are looked up once. */
class Reader {
  private readonly engine: Engine;
  private readonly kinds: ReadonlyMap<string, KindDef>;

  constructor(engine: Engine) {
    this.engine = engine;
    this.kinds = new Map(engine.schema.kinds.map((k) => [k.name, k]));
  }

  /** The document of a node, with the embedded nodes it owns written inline; nothing for an id with no record in the graph. */
  document(graph: GraphName, id: Id): MirrorDocument | undefined {
    const record = this.engine.record(graph, id);
    if (record === undefined) return undefined;
    const kind = this.kinds.get(record.kind)!;
    const held = new Map(record.fields.map((f) => [f.name, f.values]));
    const doc: MirrorDocument = { '@id': id, '@type': record.kind };
    for (const field of kind.fields) {
      const values = held.get(field.name) ?? [];
      const written = this.write(graph, field, values);
      if (written !== undefined) doc[field.name] = written;
    }
    return doc;
  }

  /** The value of one field as the document writes it, or nothing when the document leaves the field out. */
  private write(graph: GraphName, field: FieldDef, values: readonly Value[]): unknown {
    const containment = this.engine.schema.roles.containment;
    if (field.name === containment && field.storage !== 'literal' && !field.derived) return [...values];
    if (values.length === 0) return undefined;
    if (field.storage === 'embed') {
      const ids = [...(values as readonly Id[])].sort(compareIds);
      // An embedded node with no record cannot be written inline; its id stands, as the owner holds it.
      return ids.map((id) => this.document(graph, id) ?? id);
    }
    if (field.cardinality === 'one' || field.cardinality === 'optional') return values[0];
    if (field.cardinality === 'ordered') return [...values];
    return field.storage === 'literal' ? [...values].sort(compareLiterals) : [...(values as readonly Id[])].sort(compareIds);
  }
}

/** The document of one node, as the dump writes it (`kg:show` prints it): nothing for an id with no record in the graph. */
export function documentOf(engine: Engine, graph: GraphName, id: Id): MirrorDocument | undefined {
  return new Reader(engine).document(graph, id);
}

/** A reader of documents over one engine, for a caller that reads many (`dumpCache.ts`): the document of a node as the dump writes it, nothing for an id with no record in the graph. */
export function documentReader(engine: Engine): (graph: GraphName, id: Id) => MirrorDocument | undefined {
  const reader = new Reader(engine);
  return (graph, id) => reader.document(graph, id);
}

/** The documents of one kind in one graph, sorted by `@id` by code point. */
export function dumpDocuments(engine: Engine, graph: GraphName, kind: string): MirrorDocument[] {
  const reader = new Reader(engine);
  return engine.idsOfKind(graph, kind).sort(compareIds).map((id) => reader.document(graph, id)!);
}

/** The text of the file of one kind in one graph. */
export function dumpText(engine: Engine, graph: GraphName, kind: string): string {
  return documentsText(dumpDocuments(engine, graph, kind));
}

/**
 * Writes every file of the mapping, whole, under `root` (a relative file is taken from it): the file for a graph and kind holds the records
 * of that kind in that graph, and a file with no record holds an empty array. The directory of a file is made when it is not there.
 * Nothing is read back and nothing is decided about when to write. A directory written into that has no `storedShape` gets the current one.
 */
export function dumpMirror(engine: Engine, root: string, mapping: MirrorMapping, select: (file: MirrorFile) => boolean = () => true): DumpedFile[] {
  checkMapping(mapping);
  checkMappingKinds(engine.schema, mapping);
  const written: DumpedFile[] = [];
  for (const entry of mapping) {
    if (!select(entry)) continue;
    const { graph, kind, file } = entry;
    const documents = dumpDocuments(engine, graph, kind);
    const path = resolve(root, file);
    mkdirSync(dirname(path), { recursive: true });
    atomicWriteFile(path, documentsText(documents));
    stampIfUnstamped(dirname(path)); // a dump writes the shape of this code, and says so in the directory it writes (storedShape.ts)
    written.push({ graph, kind, path, documents: documents.length });
  }
  return written;
}
