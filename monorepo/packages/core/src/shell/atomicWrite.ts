// The durable write of one file: the text goes to a temporary file in the same directory, the file is flushed to the disk (`fsync`), the temporary file is renamed over the final name, and the directory is
// flushed so that the rename itself is on the disk. A reader of the final name sees the old text or the whole new text and never part of either, and after a power cut the file is one of the two.
// The temporary name is `<name>.tmp-<pid>`, which no reader of this code takes for a file of its own: it does not end in `.jsonld` (`holdsDocuments` in `storedShape.ts` counts those) and the loader reads only the names
// of the mapping. A write that fails removes its temporary file and passes the error on, leaving the final name as it was.
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** The name of the temporary file a write of `path` uses. */
export const temporaryNameOf = (path: string): string => `${path}.tmp-${process.pid}`;

/** Flushes a directory to the disk; a platform that cannot open a directory for it (Windows) goes without, since the rename is still whole there. */
function syncDirectory(dir: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch {
    // a directory that cannot be opened or flushed: the write is whole all the same
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The points of a flush where the test hook can kill the process: the temporary file is written (not yet flushed), it is flushed and the rename is next, the rename is done (the directory not yet flushed), and a file is whole and the next is not yet written. */
export type CrashPoint = 'temporary-written' | 'before-rename' | 'after-rename' | 'between-files';
export const CRASH_POINTS: readonly CrashPoint[] = ['temporary-written', 'before-rename', 'after-rename', 'between-files'];
/** What the write calls at each point of one file; made by `crashHookOf` only when the test variable is set. */
export type CrashHook = (point: CrashPoint) => void;

/**
 * The test-only hook of the crash test: `APERAS_TEST_CRASH_AT=<point>` or `<point>:<n>` makes the process kill itself with SIGKILL at that point of the n-th file (the first by default) of the flush the hook was made for. The service
 * makes the hook once per flush of a graph and passes it down; with the variable unset this gives `undefined`, and the writes make no check of their own beyond `crash?.(...)`. The production code never sets the variable.
 */
export function crashHookOf(env: NodeJS.ProcessEnv = process.env): CrashHook | undefined {
  const spec = env.APERAS_TEST_CRASH_AT;
  if (spec === undefined || spec === '') return undefined;
  const [point, nth] = spec.split(':');
  if (!CRASH_POINTS.includes(point as CrashPoint)) throw new Error(`APERAS_TEST_CRASH_AT names no crash point: ${spec}`);
  const wanted = nth === undefined ? 1 : Number(nth);
  let file = 0;
  return (at) => {
    if (at === 'temporary-written') file++;
    if (at !== point || file !== wanted) return;
    process.kill(process.pid, 'SIGKILL');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000); // the signal is delivered at once; this only holds the code still until it is
  };
}

/** The file a write of `path` replaces: the path itself, or what a link in it leads to, so that the rename replaces the file and not the link, and the directory flushed is the one that holds the file. */
function resolvedTarget(path: string): string {
  const inDirectory = join(realpathSync(dirname(path)), basename(path));
  try {
    if (lstatSync(inDirectory).isSymbolicLink()) return realpathSync(inDirectory);
  } catch {
    // no file yet, or a link that leads nowhere: the name stands
  }
  return inDirectory;
}

/** Writes `text` to `path` durably (see the top of this file). The directory of `path` is made when it is not there; `crash` is the test hook. */
export function atomicWriteFile(path: string, text: string | Uint8Array, crash?: CrashHook): void {
  mkdirSync(dirname(path), { recursive: true });
  const target = resolvedTarget(path);
  const dir = dirname(target);
  const temporary = temporaryNameOf(target);
  const bytes = typeof text === 'string' ? Buffer.from(text, 'utf-8') : text;
  let fd: number | undefined;
  try {
    fd = openSync(temporary, 'w');
    for (let done = 0; done < bytes.length; ) done += writeSync(fd, bytes, done, bytes.length - done);
    crash?.('temporary-written');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    crash?.('before-rename');
    renameSync(temporary, target);
  } catch (err) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* the original error is the one to pass on */ } }
    try { unlinkSync(temporary); } catch { /* none was made, or it is gone */ }
    throw err;
  }
  crash?.('after-rename');
  syncDirectory(dir);
}

/**
 * Removes the temporary files a killed write left beside the mirror files: for each directory of `files`, the names `<name of a file>.tmp-<digits>`. Called at the start of a service that holds the lock of the mirrors, when no write of
 * another process can be running. Gives the paths removed.
 */
export function removeLeftoverTemporaries(files: readonly string[]): string[] {
  const names = new Map<string, Set<string>>();
  for (const file of files) {
    const dir = dirname(file);
    if (!names.has(dir)) names.set(dir, new Set());
    names.get(dir)!.add(basename(file));
  }
  const removed: string[] = [];
  for (const [dir, wanted] of names) {
    let present: string[];
    try { present = readdirSync(dir); } catch { continue; }
    for (const name of present) {
      const m = /^(.+)\.tmp-\d+$/.exec(name);
      if (m === null || !wanted.has(m[1]!)) continue;
      try { unlinkSync(join(dir, name)); removed.push(join(dir, name)); } catch { /* gone already */ }
    }
  }
  return removed;
}
