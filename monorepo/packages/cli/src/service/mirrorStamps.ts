// The stamps of the files of the mirror (the service's guard against a file that changed on disk): what the service knows of each file it last read or wrote,
// the hash of its text and the facts `stat` gives of it. A flush asks whether a file still is what the stamp says before it writes over it; the facts of `stat`
// answer that without reading the file, and the file is read and hashed only when they differ, so that a file whose bytes are the same (a `touch`, a
// checkout of the same content) is not taken for an outside change. A stamp made at a write takes the hash of the text just written, and reads nothing back.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { computeFileHash } from '@aperas/core/artifacts';

/** What `stat` says of a file: a write through any path changes the change time, which no caller can set. */
interface FileFacts {
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

/** The stamp of one file: the hash of its text and the facts of it, or `null` when it does not exist. */
export type Stamp = { readonly hash: string; readonly facts: FileFacts } | null;

/** The stamps of files, keyed by the path of the file. */
export type Stamps = Record<string, Stamp>;

function factsOf(path: string): FileFacts | null {
  try {
    const s = statSync(path, { bigint: true });
    return { ino: s.ino, size: s.size, mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs };
  } catch {
    return null;
  }
}

const sameFacts = (a: FileFacts, b: FileFacts): boolean => a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** The stamp of a file as it is on disk: read and hashed. `size`, when given, takes the bytes read. */
export function stampOfFile(path: string, size?: { bytes: number }): Stamp {
  if (!existsSync(path)) return null;
  const facts = factsOf(path);
  const text = readFileSync(path, 'utf-8');
  if (size) size.bytes += Buffer.byteLength(text);
  if (facts === null) return null;
  return { hash: computeFileHash(text), facts };
}

/** The stamp of a file just written with `text`: the hash of the text, and the facts of the file as the write left it. Nothing is read back. */
export function stampOfWrite(path: string, text: string): Stamp {
  const facts = factsOf(path);
  return facts === null ? null : { hash: computeFileHash(text), facts };
}

/** The bytes of a stamp's file, as `stat` gave them; 0 for none. */
export const stampBytes = (stamp: Stamp): number => (stamp === null ? 0 : Number(stamp.facts.size));

/** Whether a file is no longer what its stamp says: it came or went, or its facts differ and its text hashes otherwise. Reads the file only when the facts differ. */
export function divergedFile(path: string, known: Stamp | undefined): boolean {
  if (known === undefined) return true; // a file the service holds no stamp of is not one it may write over
  const facts = factsOf(path);
  if (known === null) return facts !== null;
  if (facts === null) return true;
  if (sameFacts(facts, known.facts)) return false;
  return computeFileHash(readFileSync(path, 'utf-8')) !== known.hash;
}

/** Which of `files` no longer match their last-known stamp: empty when nothing outside touched them since the service last read or wrote them. */
export function divergedFiles(files: readonly string[], known: Stamps): string[] {
  return files.filter((file) => divergedFile(file, known[file]));
}
