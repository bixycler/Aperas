/**
 * The stored shape (planning/core.md, piece 3 of Batch 19): the number of the shape in which the mirror stores its data (the form of the links of the text, the path derived and not stored, and whatever a later
 * batch changes), kept in the field `storedShape` of the `aperas.graph.json` of each graph's `apeiron` directory. A mirror with no such field is shape 0, which is every mirror of the layout before 0.4.0: its text
 * holds the compatible form of a link and its artifacts and folders store a `path`. `aperas migrate` brings a mirror to `STORED_SHAPE` and stamps it as its last step; a service of this code refuses to start on a
 * mirror of another shape, naming that command (an older shape) or saying that the mirror is newer than the code (a higher one).
 *
 * `STORED_SHAPE` is raised, by hand, in the change that alters what is stored and adds the step of `aperas migrate` that converts it; the test `migrate/stepsHash.test.ts` fails when the files of the steps change and the number does not.
 * A directory that holds no document (it is not there, or its kind files are empty) has nothing of an older shape: it reads as the current one, and the first dump written into it stamps it.
 */
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GRAPH_FILENAME } from './graphConfig';

/** The shape this code stores: 1 is the shape that Batches 16 and 18 left (the links of the text in the id form, the path derived); 2 is the same with the links of the descriptions of artifacts and folders converted too, which the steps of 1 skipped. */
export const STORED_SHAPE = 2;

/** The size of a kind file that holds no document: the text of an empty array. */
const EMPTY_FILE_BYTES = '[]\n'.length;

/** The `aperas.graph.json` of a graph's directory as an object, `{}` when there is no file; an error naming the file when it is no JSON object. */
function readGraphFile(apeiron: string): Record<string, unknown> {
  const file = join(apeiron, GRAPH_FILENAME);
  if (!existsSync(file)) return {};
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf-8')); } catch (e) { throw new Error(`${file}: not JSON (${(e as Error).message})`); }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file}: the file must hold a JSON object such as { "graphId": "aperas.kg", "storedShape": 2 }`);
  return raw as Record<string, unknown>;
}

/** The `storedShape` the `aperas.graph.json` of `apeiron` says, or undefined when there is no file or it says none. A value that is not a whole number of at least 1 is an error naming the file. */
export function readStoredShape(apeiron: string): number | undefined {
  const value = readGraphFile(apeiron).storedShape;
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new Error(`${join(apeiron, GRAPH_FILENAME)}: "storedShape" must be a whole number of at least 1, not ${JSON.stringify(value)}`);
  return value;
}

/** Whether a directory holds a document of the mirror: a kind file (`*.jsonld`) of more than an empty array. */
export function holdsDocuments(apeiron: string): boolean {
  if (!existsSync(apeiron)) return false;
  return readdirSync(apeiron).some((name) => name.endsWith('.jsonld') && statSync(join(apeiron, name)).size > EMPTY_FILE_BYTES);
}

/** The shape a mirror is in: its stamp; with none, 0 when the directory holds a document and the current shape when it holds none (nothing stored is nothing of an older shape). */
export function shapeOfMirror(apeiron: string): number {
  return readStoredShape(apeiron) ?? (holdsDocuments(apeiron) ? 0 : STORED_SHAPE);
}

/** Writes `storedShape` into the `aperas.graph.json` of `apeiron` (the file is made when there is none; its other fields stay), beside the file and renamed over it. */
export function writeStoredShape(apeiron: string, shape: number = STORED_SHAPE): void {
  const raw = readGraphFile(apeiron);
  const file = join(apeiron, GRAPH_FILENAME);
  const temporary = `${file}.tmp-${process.pid}`;
  writeFileSync(temporary, JSON.stringify({ ...raw, storedShape: shape }, null, 2) + '\n', 'utf-8');
  renameSync(temporary, file);
}

/** Stamps the current shape on a directory that has no stamp; one that has a stamp is left as it is. Gives whether it wrote. */
export function stampIfUnstamped(apeiron: string): boolean {
  if (readStoredShape(apeiron) !== undefined) return false;
  writeStoredShape(apeiron);
  return true;
}

/**
 * Why a service of this code cannot start on a mirror, or null when it can: the text that follows `REFUSING TO START: `. An older shape names `aperas migrate`; a newer one says the mirror is newer than the code.
 * `mirrors` are the `apeiron` directories of the project's graphs, each named in the text with its graph.
 */
export function storedShapeRefusal(mirrors: readonly { graphId: string; apeiron: string }[]): string | null {
  const older: string[] = [];
  const newer: string[] = [];
  for (const m of mirrors) {
    const shape = shapeOfMirror(m.apeiron);
    if (shape < STORED_SHAPE) older.push(`${m.graphId} (${m.apeiron}) is of stored shape ${shape}`);
    else if (shape > STORED_SHAPE) newer.push(`${m.graphId} (${m.apeiron}) is of stored shape ${shape}`);
  }
  if (newer.length > 0) return `${newer.join('; ')}, and this code stores shape ${STORED_SHAPE}: the mirror is newer than the code; run the service from a newer version of aperas`;
  if (older.length > 0) return `${older.join('; ')}, and this code stores shape ${STORED_SHAPE}: migrate the mirror first, with the service stopped: aperas migrate (a dry run, which changes nothing), then aperas migrate --apply (add --backup <dir> to keep the old files)`;
  return null;
}
