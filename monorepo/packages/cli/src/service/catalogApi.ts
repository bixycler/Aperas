/**
 * The graph catalog of the HTTP API v1 (design/packaging.md, "The interface of v1", Catalog; "The handshake over the catalog"): `GET /v1/projects/<projectId>/graphs` lists the content mirrors of the project, `POST` on the same path creates one for
 * a graph id, and `DELETE /v1/projects/<projectId>/graphs/<graphId>` drops one. The calls are the backend scope's alone and the handler (`httpApi.ts`) answers them itself; the service (`service.ts`) runs each in the queue's slot, and it is the
 * service that rebuilds its store, identity, timers and mirror locks once the files here are written (`rebuildProject`).
 *
 * This module is the files and the rules. A graph created here has its mirror under `<project>/graphs/<graphId>/` (`Apeiron/` with the empty kind files and its `aperas.graph.json`, which says the graph id and the stored shape, and an empty
 * `artifacts/`), and a record of it in `aperas.catalog.json` beside the config, which the config reader (`graphConfig.ts`, `readProjectConfig`) reads after the config's own `graphs`; the config itself is never written. The rules of a drop:
 *  - only a graph of the catalog can be dropped: a graph the config lists, the default graph and the two project graphs are the config's, and the answer is 422 `refused` naming where to remove it;
 *  - nothing is dropped while any other graph points into it: views, threads and other content mirrors do, and the engine says so (`engine.dropGraph`); the answer is 409 `graph_in_use` and nothing is changed;
 *  - a drop removes the record from the catalog and the graph from the service, and never deletes a file: the directory of the mirror stays where it is, and making a graph of the same id again is 409 `conflict` while it does.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CATALOG_DIRECTORY, GRAPH_FILENAME, catalogPathOf, type ProjectConfig } from '@aperas/core/graphConfig';
import { isGraphName } from '@aperas/core/apeironNgn/graphName';
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { EMPTY_FILE_TEXT, KINDS_OF_ROLE, fileNameOfKind } from '@aperas/core/shell/mirrorFiles';
import { atomicWriteFile } from '@aperas/core/shell/atomicWrite';
import { ApiError } from './httpApi';

/** One graph of the list: its id, whether it is the default one, where its record is, and its directories relative to the project (`artifacts` null for a mirror with no projection). */
export interface GraphEntry {
  graphId: string;
  default: boolean;
  source: 'config' | 'catalog';
  apeiron: string;
  artifacts: string | null;
}

/** What the handler asks the service of the catalog. */
export type CatalogRequest = { method: 'list' } | { method: 'create'; graphId: string } | { method: 'drop'; graphId: string };

const shown = (project: ProjectConfig, path: string): string => relative(project.projectDir, path).split('\\').join('/');

/** The content mirrors of the project in the order the service serves them: the config's, then the catalog's. */
export function listGraphs(project: ProjectConfig): { graphs: GraphEntry[] } {
  return {
    graphs: project.mirrors.map((m): GraphEntry => ({
      graphId: m.graphId,
      default: m.graphId === project.defaultGraph,
      source: project.catalog.includes(m.graphId) ? 'catalog' : 'config',
      apeiron: shown(project, m.apeiron),
      artifacts: m.artifacts === null ? null : shown(project, m.artifacts),
    })),
  };
}

/** The directory of the mirror the API makes for `graphId`. */
export const mirrorDirectoryOf = (project: ProjectConfig, graphId: string): string => join(project.projectDir, CATALOG_DIRECTORY, graphId);

/** Refuses a graph id that cannot be created: not a graph name (400), one that is a graph of the project already (409 `conflict`), or one whose directory is there (409 `conflict`; a dropped graph leaves its files, and they are not taken up again). */
export function checkCreate(project: ProjectConfig, graphId: string): void {
  if (!isGraphName(graphId)) throw new ApiError(400, 'bad_request', `${JSON.stringify(graphId)} is not a graph name: a domain name such as "notes.kg" (lowercase labels of letters, digits and hyphens joined by dots; not "id").`);
  const taken = [...project.mirrors.map((m) => m.graphId), project.threads.graphId, project.views.graphId];
  if (taken.includes(graphId)) throw new ApiError(409, 'conflict', `The project ${project.projectId} has a graph ${JSON.stringify(graphId)} already. Nothing was created.`);
  const directory = mirrorDirectoryOf(project, graphId);
  if (existsSync(directory)) {
    throw new ApiError(409, 'conflict', `The directory ${shown(project, directory)} is there already (a graph that was dropped leaves its files): move or remove it by hand to make the graph ${JSON.stringify(graphId)} again. Nothing was created.`);
  }
}

/** The catalog file as an object, `{ graphs: [] }` when there is none; the text it was read from is given too, so that a failed change can put the file back as it was. */
function readCatalog(project: ProjectConfig): { text: string | null; graphs: Record<string, unknown>[] } {
  const file = catalogPathOf(project.configPath);
  if (!existsSync(file)) return { text: null, graphs: [] };
  const text = readFileSync(file, 'utf-8');
  const parsed = JSON.parse(text) as { graphs?: Record<string, unknown>[] }; // the project was read with this file, so it is valid JSON of this shape
  return { text, graphs: parsed.graphs ?? [] };
}

/** Writes the catalog file, atomically: with no record left the file is removed rather than written empty. */
function writeCatalog(project: ProjectConfig, graphs: Record<string, unknown>[]): void {
  const file = catalogPathOf(project.configPath);
  if (graphs.length === 0) { rmSync(file, { force: true }); return; }
  atomicWriteFile(file, JSON.stringify({ graphs }, null, 2) + '\n');
}

/** Puts the catalog file back as `text` held it (`null`: there was none). */
function restoreCatalog(project: ProjectConfig, text: string | null): void {
  const file = catalogPathOf(project.configPath);
  if (text === null) rmSync(file, { force: true }); else writeFileSync(file, text, 'utf-8');
}

/**
 * Makes the mirror of a new graph and its record in the catalog (`checkCreate` has passed). Gives the function that undoes it: the directory removed (it was made here) and the catalog file as it was. A failure part way undoes what was done and throws.
 */
export function writeNewGraph(project: ProjectConfig, graphId: string): () => void {
  const directory = mirrorDirectoryOf(project, graphId);
  const apeiron = join(directory, 'Apeiron');
  const artifacts = join(directory, 'artifacts');
  const before = readCatalog(project);
  const undo = (): void => {
    restoreCatalog(project, before.text);
    rmSync(directory, { recursive: true, force: true });
  };
  try {
    mkdirSync(apeiron, { recursive: true });
    mkdirSync(artifacts, { recursive: true });
    for (const kind of KINDS_OF_ROLE.content) writeFileSync(join(apeiron, fileNameOfKind(kind)), EMPTY_FILE_TEXT, 'utf-8');
    atomicWriteFile(join(apeiron, GRAPH_FILENAME), JSON.stringify({ graphId, storedShape: STORED_SHAPE }, null, 2) + '\n');
    writeCatalog(project, [...before.graphs, { apeiron: shown(project, apeiron), artifacts: shown(project, artifacts) }]);
  } catch (err) {
    undo();
    throw err;
  }
  return undo;
}

/** Refuses a drop that the rules say no to: a graph the config lists or a project graph (422 `refused`), and a graph the project does not have (404 `not_found`). */
export function checkDrop(project: ProjectConfig, graphId: string): void {
  if (graphId === project.threads.graphId || graphId === project.views.graphId) {
    throw new ApiError(422, 'refused', `${JSON.stringify(graphId)} is the ${graphId === project.threads.graphId ? 'threads' : 'views'} graph of the project, which the API does not drop. Nothing was changed.`);
  }
  if (!project.mirrors.some((m) => m.graphId === graphId)) {
    throw new ApiError(404, 'not_found', `No graph ${JSON.stringify(graphId)} in project ${project.projectId}; it has ${project.mirrors.map((m) => JSON.stringify(m.graphId)).join(', ')}.`);
  }
  if (!project.catalog.includes(graphId)) {
    throw new ApiError(422, 'refused', `${JSON.stringify(graphId)} is listed in ${shown(project, project.configPath)} and not made through the API, so it is dropped there, by hand; the API drops only the graphs of the catalog. Nothing was changed.`);
  }
}

/** Removes the record of `graphId` from the catalog file; no file is deleted. Gives the function that puts the file back as it was. */
export function removeFromCatalog(project: ProjectConfig, graphId: string): () => void {
  const before = readCatalog(project);
  const mirror = project.mirrors.find((m) => m.graphId === graphId)!;
  const apeiron = shown(project, mirror.apeiron);
  const kept = before.graphs.filter((g) => typeof g.apeiron !== 'string' || join(project.projectDir, g.apeiron) !== mirror.apeiron);
  if (kept.length === before.graphs.length) throw new ApiError(500, 'internal', `The catalog has no record of ${JSON.stringify(graphId)} at ${apeiron}.`);
  writeCatalog(project, kept);
  return () => restoreCatalog(project, before.text);
}
