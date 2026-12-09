// A scratch project in the stored shape 0, for the tests of `aperas migrate`: the commands corpus (`commandsCorpus.ts`) and a thread document that links into it, dumped, then changed in the files into what a mirror of 0.3.x holds: a stored `path` on every
// artifact and folder, a link of the text in a compatible form (a relative path, a `#id/` fragment), the offsets of a `Link` wrong, a live artifact with no parent (as `concepts.md`), a tombstoned artifact with no `formerParent`, and no stamp on any graph.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { derivePath } from '@aperas/core/shell/derivedPath';
import { buildCorpus, ingestThreadDocument, type Corpus } from './commandsCorpus.ts';
import { makeFixtureStore, writeScratchConfig, type FixtureStore } from './fixture.ts';

export type Doc = Record<string, any>;
export const readDocs = (file: string): Doc[] => JSON.parse(readFileSync(file, 'utf-8')) as Doc[];
export const writeDocs = (file: string, docs: Doc[]): void => writeFileSync(file, JSON.stringify(docs, null, 2) + '\n');

export interface OldShapeProject {
  fx: FixtureStore;
  corpus: Corpus;
  /** The thread document and its block, which links to the Alpha heading of the main graph. */
  thread: { artifact: string; block: string };
  /** The live artifact with no parent, and the tombstoned one. */
  parentless: string;
  tombstoned: string;
  /** The block whose text was put in a compatible form, and the ids of its links. */
  rewritten: { block: string; linkIds: string[] };
  /** The stored path of each artifact and folder, as the files hold it. */
  storedPaths: Map<string, string>;
  cleanup: () => void;
}

export function makeOldShapeProject(config: Record<string, unknown> = {}): OldShapeProject {
  const fx = makeFixtureStore('cmd_demo');
  if (Object.keys(config).length > 0) writeScratchConfig(fx.root, config);
  const corpus = buildCorpus(fx);
  const threadBlockText = `# Coder\n\n- **Ask**: see [alpha](aperas://id/${corpus.alpha}) now\n`;
  const threadArtifact = ingestThreadDocument(fx, 'coder.md', threadBlockText);
  const storedPaths = new Map<string, string>();
  for (const graph of [fx.store.defaultGraph, fx.store.threadsGraph]) {
    for (const kind of ['ArtifactNode', 'FolderNode']) for (const id of fx.store.engine.idsOfKind(graph, kind)) storedPaths.set(id, derivePath(fx.store, graph, id));
  }
  dumpMirror(fx.store.engine, fx.root, fx.store.mapping);
  const main = (kind: string): string => join(fx.apeironRoot, `${kind}.jsonld`);
  const threads = (kind: string): string => join(fx.threadsApeiron, `${kind}.jsonld`);
  // the stored path, as 0.3.x kept it
  for (const file of [main('ArtifactNode'), main('FolderNode'), threads('ArtifactNode'), threads('FolderNode')]) {
    writeDocs(file, readDocs(file).map((d) => ({ ...d, path: storedPaths.get(d['@id'])! })));
  }
  // a compatible form in the text of the Alpha heading, with the offsets of its Links gone wrong
  const blocks = readDocs(main('BlockNode'));
  const alpha = blocks.find((d) => d['@id'] === corpus.alpha)!;
  alpha.text = String(alpha.text).replace(`(aperas://id/${corpus.betaArt})`, '(./beta.md)').replace(`(aperas://id/${corpus.betaSec})`, `(#id/${corpus.betaSec})`);
  if (!String(alpha.text).includes('(./beta.md)') || !String(alpha.text).includes('(#id/')) throw new Error(`the Alpha text is not in the form the fixture expects: ${alpha.text}`);
  const linkIds: string[] = [];
  for (const link of alpha.links ?? []) {
    linkIds.push(link['@id']);
    for (const p of link.props ?? []) if (p.key === 'position') p.value = '999';
  }
  writeDocs(main('BlockNode'), blocks);
  // a live artifact with no parent, and a tombstoned artifact that kept no formerParent
  const folders = readDocs(main('FolderNode'));
  const artifacts = readDocs(main('ArtifactNode'));
  const folder = folders.find((d) => d['@id'] === corpus.folder)!;
  folder.children = folder.children.filter((c: string) => c !== corpus.gammaArt && c !== corpus.dupArt);
  const gamma = artifacts.find((d) => d['@id'] === corpus.gammaArt)!;
  delete gamma.parent;
  const dup = artifacts.find((d) => d['@id'] === corpus.dupArt)!;
  delete dup.parent;
  dup.tombstonedAt = '2026-12-01T00:00:00.000Z';
  writeDocs(main('FolderNode'), folders);
  writeDocs(main('ArtifactNode'), artifacts);
  for (const dir of [fx.apeironRoot, fx.threadsApeiron, fx.viewsRoot]) rmSync(join(dir, 'aperas.graph.json'), { force: true });
  if (existsSync(join(fx.apeironRoot, 'aperas.graph.json'))) throw new Error('the stamp is still there');
  return { fx, corpus, thread: { artifact: threadArtifact, block: [...storedPaths.keys()].length ? threadBlock(fx, threadArtifact) : '' }, parentless: corpus.gammaArt, tombstoned: corpus.dupArt, rewritten: { block: corpus.alpha, linkIds }, storedPaths, cleanup: fx.cleanup };
}

function threadBlock(fx: FixtureStore, artifact: string): string {
  const blocks = fx.store.engine.idsOfKind(fx.store.threadsGraph, 'BlockNode');
  const hit = blocks.find((id) => String(fx.store.engine.first(fx.store.threadsGraph, id, 'text') ?? '').includes('see ['));
  if (hit === undefined) throw new Error(`no block of the thread document ${artifact} holds the link`);
  return hit;
}
