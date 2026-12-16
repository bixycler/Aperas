// The client's file verbs on a project whose default graph has no files folder (`"artifacts": ""`), against the Node CLI, both run live on the same state of a scratch service (`support/liveCompare.ts`): the threads graph has a route of its own, so
// `track --reverse`, `track` and `project` of a thread document, and a node named by its id, reach their graph with no content mirror that has a files folder to go through. Two projects: one where another content mirror (`notes.kg`) has a files
// folder, and one where none has, so the sweep of `track` has no graph to cover and the refusal is the default graph's own. A scratch service only: nothing here touches the real service.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORED_SHAPE } from '@aperas/core/storedShape';
import { buildClientBinary, cargoTools, installClient, liveHarness, GRAPH_DIRS, type LiveCase } from '../support/liveCompare.ts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, updateScratchConfig, type ServiceIsolation } from '../support/serviceHarness.ts';
import { runIngest } from '../../kgIngest';

const { hasCargo } = await cargoTools();
const NOTES = 'notes.kg';

/** What the call leaves in the project: every file and folder with its mode and bytes, except the mirrors (flushed on timers of the service), its run directory and the cache. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const skip = new Set(['Apeiron', '.views', 'run', 'cache', 'aperas.config.json']);
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (skip.has(name)) continue;
      const full = join(dir, name);
      const rel = full.slice(root.length);
      const st = lstatSync(full);
      if (st.isDirectory()) { out[rel] = `dir ${(st.mode & 0o777).toString(8)}`; walk(full); }
      else if (st.isSymbolicLink()) out[rel] = 'symlink';
      else if (name.startsWith('aperas.graph') || name.startsWith('aperas.catalog')) continue;
      else out[rel] = `file ${(st.mode & 0o777).toString(8)} ${readFileSync(full).toString('base64')}`;
    }
  };
  walk(root);
  return out;
}


/** One project: the default graph with no files folder, `notes.kg` with one (`notesFiles`) or with none. */
function suite(title: string, notesFiles: boolean, cases: (check: (name: string, verb: string, args: string[], options?: LiveCase) => void, root: () => string) => void): void {
  describe(title, { skip: !hasCargo() && 'no cargo on this machine' }, () => {
    let fx: FixtureStore;
    let iso: ServiceIsolation;
    let c: Corpus;
    let roots: string[] = [];
    const normal = (text: string): string => {
      let out = text;
      for (const root of roots) out = out.split(root).join('<root>');
      return out.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>');
    };
    const fill = (text: string): string => text.replace(/\$([A-Za-z]+)/g, (_, key: string) => {
      const id = (c as unknown as Record<string, string>)[key];
      if (id === undefined) throw new Error(`the corpus has no '${key}'`);
      return id;
    });
    let installed: { dir: string; binary: string };
    const live = liveHarness({ root: () => fx.root, binary: () => installed.binary, normal, fill, dirs: [...GRAPH_DIRS, 'artifacts', 'Notes'], tree: () => tree(fx.root) });
    const probes: [string, string[]][] = [['track', ['--reverse']], ['show', ['.threads/t.md']], ['show', [`aperas://${NOTES}/design/x.md`]]];
    const check = (name: string, verb: string, args: string[], options: LiveCase = {}): void => {
      test(name, () => live.compare(name, verb, args, { probes, stdin: '', newIds: true, ...options }));
    };

    before(async () => {
      await buildClientBinary();
    installed = installClient();
      fx = makeFixtureStore('cmd_demo');
      c = buildCorpus(fx);
      runIngest(fx.store, [], true, false);
      (c as unknown as Record<string, string>).threadArt = ingestThreadDocument(fx, 't.md', '# T\n\n- a\n- b\n- c\n');
      dumpMirror(fx);
      mkdirSync(join(fx.root, 'Notes', 'Apeiron'), { recursive: true });
      writeFileSync(join(fx.root, 'Notes', 'Apeiron', 'aperas.graph.json'), JSON.stringify({ graphId: NOTES, storedShape: STORED_SHAPE }));
      mkdirSync(join(fx.root, 'Notes', 'artifacts', 'design'), { recursive: true });
      writeFileSync(join(fx.root, 'Notes', 'artifacts', 'design', 'x.md'), '# Intro\n\nHello from notes.kg.\n');
      const config = JSON.parse(readFileSync(fx.configPath, 'utf-8')) as { graphs: Array<{ apeiron: string; artifacts?: string }> };
      updateScratchConfig(fx, { graphs: [{ ...config.graphs[0]!, artifacts: '' }, { apeiron: 'Notes/Apeiron', artifacts: notesFiles ? 'Notes/artifacts' : '' }], default: 'tree' });
      roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
      iso = await isolateService(fx);
      await startService(iso);
      live.open();
      await live.setup('ingest', ['--track', `aperas://${NOTES}/design/x.md`]).catch(() => undefined);
    });
    after(async () => {
      live.close();
      rmSync(installed.dir, { recursive: true, force: true });
      try { await stopService(iso); } finally {
        try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
      }
    });

    cases(check, () => fx.root);
  });
}

suite('the file verbs of the client on a project whose default graph has no files folder, and another graph that has one', true, (check, root) => {
  const NOTES_X = `aperas://${NOTES}/design/x.md`;
  check('track --reverse reports the notes graph and the threads graph, and not the default graph', 'track', ['--reverse'], { mustSucceed: true, stdoutHas: /aperas:\/\/notes\.kg\/[\s\S]*'\.threads/ });
  check('track --reverse after a reload', 'track', ['--reverse', '--reload'], { mustSucceed: true });
  check('a sweep covers the notes graph alone', 'track', [], { mustSucceed: true, stdoutHas: /Tracked 0 artifact\(s\), skipped 1 unchanged/ });
  check('a path of the notes graph', 'track', [NOTES_X], { mustSucceed: true });
  check('a thread document', 'track', ['.threads/t.md'], { mustSucceed: true, stdoutHas: /skipped 1 unchanged/ });
  check('a thread document by its address', 'track', ['aperas://threads.scratch.test/t.md'], { mustSucceed: true });
  check('a plain path is the default graph\'s, and the default graph has no files folder', 'track', ['design/x.md'], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: tracking design\/x\.md is refused: the graph "tree" \(<root>\/Apeiron\) has no artifacts directory/ });
  check('a plain path, reloaded first', 'track', ['design/x.md', '--reload'], { mustRefuse: true });
  check('a thread document and a plain path', 'track', ['.threads/t.md', 'design/x.md'], { mustRefuse: true });
  check('ingest: a sweep covers the notes graph alone', 'ingest', [], { mustSucceed: true, stdoutHas: /No artifacts required ingestion/ });
  check('ingest: a sweep with a track', 'ingest', ['--track', '--flush', '--reload'], { mustSucceed: true });
  check('ingest: a path of the notes graph', 'ingest', [NOTES_X], { mustSucceed: true });
  check('ingest: a path of the notes graph, edited, with a track', 'ingest', [NOTES_X, '--track'], { prep: async () => { writeFileSync(join(root(), 'Notes', 'artifacts', 'design', 'x.md'), '# Intro\n\nEdited.\n'); }, mustSucceed: true });
  check('ingest: a thread document alone: the folder step is the default graph\'s, which has no files folder, and refuses', 'ingest', ['.threads/t.md'], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: the graph "tree" \(<root>\/Apeiron\) has no artifacts directory/ });
  check('ingest: a thread document alone, with a track', 'ingest', ['.threads/t.md', '--track'], { mustRefuse: true });
  check('ingest: a thread document and a path of the notes graph', 'ingest', ['.threads/t.md', NOTES_X, '--track'], { mustSucceed: true });
  check('ingest: a plain path is the default graph\'s, and the default graph has no files folder', 'ingest', ['design/x.md'], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: ingesting design\/x\.md is refused: the graph "tree" \(<root>\/Apeiron\) has no artifacts directory/ });
  check('ingest: a plain path, reloaded first', 'ingest', ['design/x.md', '--reload'], { mustRefuse: true });
  check('ingest: a thread document and a plain path', 'ingest', ['.threads/t.md', 'design/x.md'], { mustRefuse: true });
  check('ingest: a node of the default graph named by its id', 'ingest', ['$betaArt'], { mustRefuse: true });
  check('project of a thread document, a dry run', 'project', ['.threads/t.md', '--dry-run'], { mustSucceed: true });
  check('project of a thread document', 'project', ['.threads/t.md'], { mustSucceed: true, stdoutHas: /to '<root>\/\.threads\/artifacts\/t\.md'/ });
  check('project of a path of the notes graph', 'project', [NOTES_X], { mustSucceed: true });
  check('project of a plain path is refused with the default graph\'s words', 'project', ['cmd_demo/alpha.md'], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: projecting cmd_demo\/alpha\.md is refused: the graph "tree"/ });
  check('project of a node of the default graph named by its id is refused in the words of the graph the node is in', 'project', ['$betaArt'], { mustRefuse: true, stderrHas: /the graph "tree"/ });
  check('project of a node of the threads graph named by its id', 'project', ['$threadArt'], { mustRefuse: true, stderrHas: /No ingested ArtifactNode or FolderNode found for/ });
});

suite('the file verbs of the client on a project where no content mirror has a files folder', false, (check) => {
  check('track --reverse reports the threads graph alone', 'track', ['--reverse'], { mustSucceed: true, stdoutHas: /'\.threads/ });
  check('track --reverse after a reload', 'track', ['--reverse', '--reload'], { mustSucceed: true });
  check('a sweep has no graph to cover: the default graph\'s refusal', 'track', [], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: the graph "tree" \(<root>\/Apeiron\) has no artifacts directory \("artifacts": ""\), so there is no projection to read or write$/m });
  check('a sweep, with every flag', 'track', ['--force', '--no-prompt', '--flush', '--reload'], { mustRefuse: true });
  check('a thread document is tracked', 'track', ['.threads/t.md'], { mustSucceed: true, stdoutHas: /skipped 1 unchanged/ });
  check('a plain path is refused', 'track', ['design/x.md'], { mustRefuse: true });
  check('a path of the graph with no files folder is refused', 'track', [`aperas://${NOTES}/design/x.md`], { mustRefuse: true, stderrHas: /the graph "notes\.kg"/ });
  check('ingest: a sweep has no graph to cover: the default graph\'s refusal', 'ingest', [], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: the graph "tree" \(<root>\/Apeiron\) has no artifacts directory/m });
  check('ingest: a sweep with a track and every flag', 'ingest', ['--track', '--force', '--no-prompt', '--flush', '--reload'], { mustRefuse: true });
  check('ingest: a thread document alone: the folder step is the default graph\'s, which has no files folder, and refuses', 'ingest', ['.threads/t.md'], { mustRefuse: true, stderrHas: /^\[aperas\] Failed: the graph "tree" \(<root>\/Apeiron\) has no artifacts directory/ });
  check('ingest: a thread document alone, with a track', 'ingest', ['.threads/t.md', '--track'], { mustRefuse: true });
  check('ingest: a plain path is refused', 'ingest', ['design/x.md'], { mustRefuse: true });
  check('ingest: a path of the graph with no files folder is refused', 'ingest', [`aperas://${NOTES}/design/x.md`], { mustRefuse: true, stderrHas: /the graph "notes\.kg"/ });
  check('ingest: a node named by its id is refused in the words of the graph the node is in', 'ingest', ['$betaArt'], { mustRefuse: true });
  check('project of a thread document', 'project', ['.threads/t.md'], { mustSucceed: true });
  check('project of a plain path is refused', 'project', ['cmd_demo/alpha.md'], { mustRefuse: true });
  check('project of a node named by its id is refused in the words of the graph the node is in', 'project', ['$betaArt'], { mustRefuse: true, stderrHas: /the graph "tree"/ });
});
