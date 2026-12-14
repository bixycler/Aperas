// The cache file of the link status (`core/src/shell/linkStatus.ts`): `link-status.json` in the cache directory of the project (`perfDirOf`, `$XDG_CACHE_HOME/aperas/<projectId>`), derived from the mirror and safe to delete.
// A file that is missing, cannot be read, is not a link status, or was made by another layout or another version of the check is ignored with the reason, and the start makes the status by one full sweep: never an error.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { atomicWriteFile } from '@aperas/core/shell/atomicWrite';
import { LINK_STATUS_CODE_VERSION, LinkStatus } from '@aperas/core/shell/linkStatus';
import { perfDirOf } from './perfAccount';

export const LINK_STATUS_FILE = 'link-status.json';

export const linkStatusPathOf = (projectId: string): string => join(perfDirOf(projectId), LINK_STATUS_FILE);

/** The status the file holds, or `null` and why not (`why` is `absent` for no file). */
export function readLinkStatusFile(path: string): { status: LinkStatus; bytes: number } | { status: null; why: string } {
  if (!existsSync(path)) return { status: null, why: 'absent' };
  let text: string;
  try { text = readFileSync(path, 'utf-8'); } catch (e) { return { status: null, why: `unreadable (${e instanceof Error ? e.message : String(e)})` }; }
  const parsed = LinkStatus.parse(text);
  return parsed instanceof LinkStatus ? { status: parsed, bytes: Buffer.byteLength(text) } : { status: null, why: parsed.why };
}

/** Writes the file durably; gives the bytes written. A failure is the caller's to log: the status is a cache. */
export function writeLinkStatusFile(path: string, text: string): number {
  atomicWriteFile(path, text);
  return Buffer.byteLength(text);
}

/** The stamp of a graph: the code version of the check and the name and hash of each of its mirror files (`absent` for a file that is not there). One text, so that two stamps are equal when the files and the code are. */
export function graphStampOf(files: ReadonlyArray<{ name: string; hash: string | null }>): string {
  const hash = createHash('sha256').update(`${LINK_STATUS_CODE_VERSION}\n`);
  for (const f of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) hash.update(`${f.name}:${f.hash ?? 'absent'}\n`);
  return hash.digest('hex').slice(0, 32);
}
