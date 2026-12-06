/**
 * The state of the older layout, which the service refuses to start on (design/packaging.md, "The migration of the legacy state directory"). The older code kept the threads graph and the views graph in the
 * `Apeiron/.state/` of the content mirror (`ArtifactNode.jsonld`, `FolderNode.jsonld`, `BlockNode.jsonld` and `TreeView.jsonld`, beside the mirror lock) and the projections of the thread documents in the
 * `.threads/` folder of the mirror's `artifacts/`; the project graphs now have folders of their own (`.threads/Apeiron`, `.threads/artifacts`, `.views`, or where the config puts them). The script
 * `monorepo/scripts/migrate-project-graphs.py` moves a project from the one to the other.
 *
 * This module answers what is left of the older layout in a project and whether the new folders are there, from the config alone and without opening a graph: it only looks at the file system. Two outcomes:
 *  - legacy state present and neither new folder present: the start is refused (`legacyRefusal`), and nothing is started, locked or written;
 *  - legacy state present and at least one new folder present: the service starts and logs one WARNING (`legacyWarning`) that names the files left behind, which it neither reads nor writes.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIRECTORY, type ProjectConfig } from './graphConfig';

/** The kind files and the views file the older code kept in a mirror's `.state/` (the lock `service.lock` is no part of the state: the new service writes it there too). */
export const LEGACY_STATE_FILES: readonly string[] = ['ArtifactNode.jsonld', 'FolderNode.jsonld', 'BlockNode.jsonld', 'TreeView.jsonld'];
/** The name of the script that migrates a project, as it stands in the repository of Aperas. */
export const MIGRATION_SCRIPT_NAME = 'migrate-project-graphs.py';
/** Where the script is in the repository of Aperas. */
export const MIGRATION_SCRIPT_REPOSITORY_PATH = `monorepo/scripts/${MIGRATION_SCRIPT_NAME}`;
/** The most files a message names before it says how many more there are. */
export const LEGACY_FILES_SHOWN = 10;

export interface LegacyState {
  /** What is left of the older layout, as paths: the files of the `.state/` of each content mirror, and the `.threads` folder of the projection of each mirror that holds a file. */
  files: string[];
  /** The folders of the new layout that exist as directories: the `apeiron` of the threads graph and that of the views graph. */
  newDirectories: string[];
}

const isDirectory = (path: string): boolean => {
  try { return statSync(path).isDirectory(); } catch { return false; }
};

/** Whether a directory holds a file at any depth (an empty tree of directories holds nothing). */
function holdsAFile(directory: string): boolean {
  try {
    return readdirSync(directory, { recursive: true, withFileTypes: true }).some((entry) => !entry.isDirectory());
  } catch {
    return false;
  }
}

/** What the file system says of the older layout in `project` (only the content mirrors can hold it) and of the new folders. Reads directory entries, never a file. */
export function legacyStateOf(project: ProjectConfig): LegacyState {
  const files: string[] = [];
  for (const mirror of project.mirrors) {
    for (const name of LEGACY_STATE_FILES) {
      const path = join(mirror.apeiron, STATE_DIRECTORY, name);
      if (existsSync(path)) files.push(path);
    }
    if (mirror.artifacts !== null) {
      const projection = join(mirror.artifacts, '.threads');
      if (isDirectory(projection) && holdsAFile(projection)) files.push(projection);
    }
  }
  const newDirectories = [project.threads.apeiron, project.views.apeiron].filter(isDirectory);
  return { files, newDirectories };
}

/** The files a message names: at most `LEGACY_FILES_SHOWN`, then "and n more". */
export function namedFiles(files: readonly string[]): string {
  const shown = files.slice(0, LEGACY_FILES_SHOWN).join(', ');
  return files.length > LEGACY_FILES_SHOWN ? `${shown}, and ${files.length - LEGACY_FILES_SHOWN} more` : shown;
}

/** How a message names the script: by `scriptPath` (absolute) when the code knows where the checkout is, else by its place in the repository. */
function scriptLabel(scriptPath: string | null): string {
  return scriptPath ?? `${MIGRATION_SCRIPT_REPOSITORY_PATH} of the Aperas repository (https://github.com/bixycler/Aperas; the published package does not ship it)`;
}

/**
 * Why a start must be refused, or null when it need not be: legacy state is present and neither new folder is. The text is what follows `REFUSING TO START: `. `scriptPath` is the absolute path of the
 * migration script when the running code lives in a checkout that has it, else null.
 */
export function legacyRefusal(project: ProjectConfig, scriptPath: string | null): string | null {
  const { files, newDirectories } = legacyStateOf(project);
  if (files.length === 0 || newDirectories.length > 0) return null;
  const script = scriptLabel(scriptPath);
  return `the project ${project.projectDir} holds state of the older layout (${namedFiles(files)}) and none of the new directories (${project.threads.apeiron}, ${project.views.apeiron}); `
    + `migrate it first: python3 ${script} ${project.projectDir} (a dry run, which prints what it would do and changes nothing), then the same with --apply (add --backup <dir> to keep the old files)`;
}

/**
 * The WARNING the service logs once at its start, or null: legacy state is present and at least one new folder is. The files are named, and said to be neither read nor written. The script only migrates a project
 * whose new folders are not there, so the text says to remove the files by hand once the migrated state has been checked.
 */
export function legacyWarning(project: ProjectConfig, scriptPath: string | null): string | null {
  const { files, newDirectories } = legacyStateOf(project);
  if (files.length === 0 || newDirectories.length === 0) return null;
  return `WARNING: state of the older layout is left in ${namedFiles(files)} and is not read; remove it by hand once the migrated state is checked `
    + `(python3 ${scriptLabel(scriptPath)} ${project.projectDir} is a dry run; it stops while the old files and the new directories stand together)`;
}
