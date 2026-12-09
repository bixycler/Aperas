// The one-off marking of the roots (planning/core.md, Batch 18 stored-path pieces): `scripts/mark-graph-roots.py <project-dir> [--apply] [--backup <dir>]` adds `"root": true`, directly after `path`, to the folder with the
// path `.` in `FolderNode.jsonld` of each content mirror and of the threads graph, and changes nothing else. Without `--apply` it is a dry run that changes no byte. Scratch projects only; neither the real project nor
// the real mirror is read or written.
// The cases: the dry run, the apply (the one field, the key order, no other byte), the second run, `--backup`, the usage errors, every stop with nothing written, the notes, two mirrors and an explicit threads record.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { changedPaths, manifestOf, scratchDir } from '../support/oldFormProject.ts';

const SCRIPT = resolve(import.meta.dirname, '../../../../../scripts/mark-graph-roots.py');

interface Outcome { status: number | null; stdout: string; stderr: string }
const mark = (args: string[]): Outcome => {
  const r = spawnSync('python3', [SCRIPT, ...args], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, LD_LIBRARY_PATH: undefined } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

const dump = (docs: unknown[]): string => `${JSON.stringify(docs, null, 2)}\n`;
const F_KG = 'FolderNode:00AAAAAAAA000';
const F_SUB = 'FolderNode:00AAAAAAAA001';
const F_TH = 'FolderNode:00BBBBBBBB000';
const kgFolders = (): unknown[] => [
  { '@id': F_KG, '@type': 'FolderNode', props: [{ '@id': `${F_KG}:props:StringProp:00AAAAAAAA900`, '@type': 'StringProp', key: 'description', value: 'the root' }], title: 'Artifacts', path: '.', children: ['ArtifactNode:00AAAAAAAA002', F_SUB] },
  { '@id': F_SUB, '@type': 'FolderNode', title: 'design', path: 'design', parent: F_KG, children: [] },
];
const thFolders = (): unknown[] => [{ '@id': F_TH, '@type': 'FolderNode', title: 'Artifacts', path: '.', children: [] }];

interface Options { kg?: unknown[]; threads?: unknown[] | null; config?: Record<string, unknown> }
/** A project in the form after the migration of the layout, with the roots not marked. */
function writeProject(root: string, options: Options = {}): void {
  const put = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  put('aperas.config.json', `${JSON.stringify(options.config ?? { projectId: 'p.prj', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }] }, null, 2)}\n`);
  put('Apeiron/FolderNode.jsonld', dump(options.kg ?? kgFolders()));
  put('Apeiron/BlockNode.jsonld', '[]\n');
  put('Apeiron/.state/service.lock', '{"pid":4194999}\n');
  put('artifacts/design/a.md', '# A\n');
  if (options.threads !== null) { put('.threads/Apeiron/FolderNode.jsonld', dump(options.threads ?? thFolders())); put('.threads/Apeiron/BlockNode.jsonld', '[]\n'); }
  put('.views/TreeView.jsonld', '[]\n');
}
const read = (root: string, file: string): any[] => JSON.parse(readFileSync(join(root, file), 'utf8'));

describe('mark-graph-roots.py', () => {
  let work: string;
  let n = 0;
  const project = (options: Options = {}): string => { const root = join(work, `p${n++}`); writeProject(root, options); return root; };
  before(() => { work = scratchDir('aperas-mark-roots-'); });
  after(() => rmSync(work, { recursive: true, force: true }));

  test('a dry run prints the plan and changes no byte, and is the default', () => {
    const root = project();
    const before = manifestOf(root);
    for (const args of [[root], [root, '--dry'], [root, '--backup', join(work, 'never')]]) {
      const r = mark(args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /\(dry run, nothing written\)/);
      assert.match(r.stdout, new RegExp(`rewrite\\s+Apeiron/FolderNode\\.jsonld\\s+knowledge graph tree: root: true on ${F_KG}, after path; 2 records`));
      assert.match(r.stdout, new RegExp(`rewrite\\s+\\.threads/Apeiron/FolderNode\\.jsonld\\s+threads graph: root: true on ${F_TH}, after path; 1 records`));
      assert.match(r.stdout, /views graph: .*\.views \(no folder, nothing to mark\)/);
      assert.match(r.stdout, /MARKING: dry run, nothing written \(add --apply to do it/);
      assert.deepEqual(changedPaths(before, manifestOf(root)), [], 'the project is as it was');
    }
    assert.equal(existsSync(join(work, 'never')), false, 'a dry run makes no backup');
  });

  test('--apply adds root: true after path to the root folder of each graph and nothing else, and the second run has nothing to do', () => {
    const root = project();
    const before = manifestOf(root);
    const r = mark([root, '--apply']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /MARKING: done$/m);
    const kg = read(root, 'Apeiron/FolderNode.jsonld');
    assert.deepEqual(Object.keys(kg.find((d) => d['@id'] === F_KG)), ['@id', '@type', 'props', 'title', 'path', 'root', 'children']);
    assert.equal(kg.find((d) => d['@id'] === F_KG).root, true);
    assert.equal('root' in kg.find((d) => d['@id'] === F_SUB), false, 'a folder below is not marked');
    assert.deepEqual(kg.map((d) => { const { root: _r, ...rest } = d; return rest; }), kgFolders().slice().sort((a: any, b: any) => (a['@id'] < b['@id'] ? -1 : 1)));
    assert.deepEqual(read(root, '.threads/Apeiron/FolderNode.jsonld'), [{ '@id': F_TH, '@type': 'FolderNode', title: 'Artifacts', path: '.', root: true, children: [] }]);
    assert.deepEqual(changedPaths(before, manifestOf(root)).sort(), ['.threads/Apeiron/FolderNode.jsonld', 'Apeiron/FolderNode.jsonld']);
    const after = manifestOf(root);
    for (const args of [[root], [root, '--apply']]) {
      const again = mark(args);
      assert.equal(again.status, 0, again.stdout + again.stderr);
      assert.match(again.stdout, /MARKING: nothing to do$/m);
      assert.match(again.stdout, /keep\s+Apeiron\/FolderNode\.jsonld/);
      assert.deepEqual(changedPaths(after, manifestOf(root)), []);
    }
  });

  test('--backup keeps the files it rewrites, under their paths, and only those', () => {
    const root = project();
    const backup = join(work, 'backup-1');
    const was = { kg: readFileSync(join(root, 'Apeiron/FolderNode.jsonld'), 'utf8'), th: readFileSync(join(root, '.threads/Apeiron/FolderNode.jsonld'), 'utf8') };
    const r = mark([root, '--apply', '--backup', backup]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(join(backup, 'Apeiron/FolderNode.jsonld'), 'utf8'), was.kg);
    assert.equal(readFileSync(join(backup, '.threads/Apeiron/FolderNode.jsonld'), 'utf8'), was.th);
    assert.deepEqual(Object.keys(manifestOf(backup)).filter((k) => !k.endsWith('/')).sort(), ['.threads/Apeiron/FolderNode.jsonld', 'Apeiron/FolderNode.jsonld']);
  });

  test('a graph already marked is kept, and the other is marked', () => {
    const kg = kgFolders() as any[];
    kg[0] = { '@id': F_KG, '@type': 'FolderNode', title: 'Artifacts', path: '.', root: true, children: [] };
    const root = project({ kg });
    const r = mark([root, '--apply']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /keep\s+Apeiron\/FolderNode\.jsonld/);
    assert.equal(read(root, '.threads/Apeiron/FolderNode.jsonld')[0].root, true);
  });

  test('two content mirrors and an explicit threads record: each is marked', () => {
    const root = join(work, `p${n++}`);
    writeProject(root, { config: { projectId: 'p.prj', default: 'tree', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: 'Second/Apeiron', artifacts: 'Second/artifacts' }, { apeiron: 'Th/Apeiron', artifacts: 'Th/artifacts' }] }, threads: null });
    const put = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
    put('Second/Apeiron/aperas.graph.json', '{"graphId":"second"}\n');
    put('Second/Apeiron/FolderNode.jsonld', dump([{ '@id': 'FolderNode:00CCCCCCCC000', '@type': 'FolderNode', title: 'Artifacts', path: '.', children: [] }]));
    put('Th/Apeiron/aperas.graph.json', '{"graphId":"threads.p.prj"}\n');
    put('Th/Apeiron/FolderNode.jsonld', dump(thFolders()));
    const r = mark([root, '--apply']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const f of ['Apeiron', 'Second/Apeiron', 'Th/Apeiron']) assert.equal(read(root, `${f}/FolderNode.jsonld`).find((d) => d.path === '.').root, true, f);
    assert.equal(existsSync(join(root, '.threads')), false, 'the implicit folder is not made');
  });

  test('a threads graph with no FolderNode.jsonld is a note, not a stop', () => {
    const root = project({ threads: null });
    const r = mark([root, '--apply']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /NOTE: the threads graph has no FolderNode\.jsonld/);
    assert.equal(read(root, 'Apeiron/FolderNode.jsonld').find((d) => d.path === '.').root, true);
  });

  test('a file not in the writer\'s form is said so, and written in it', () => {
    const root = project();
    writeFileSync(join(root, 'Apeiron/FolderNode.jsonld'), JSON.stringify(kgFolders()));
    const r = mark([root]);
    assert.match(r.stdout, /not in the writer's form/);
    assert.equal(mark([root, '--apply']).status, 0);
    assert.equal(readFileSync(join(root, 'Apeiron/FolderNode.jsonld'), 'utf8').endsWith('\n'), true);
  });

  test('the usage errors name the problem and write nothing', () => {
    const root = project();
    const before = manifestOf(root);
    for (const [args, re] of [
      [[], /project-dir/],
      [[join(work, 'nowhere')], /must be the project directory/],
      [[root, '--apply', '--dry'], /opposites/],
      [[root, '--frob'], /unknown argument/],
      [[root, '--backup'], /--backup takes a directory/],
      [[root, '--backup', join(root, 'inside')], /outside the project directory/],
    ] as Array<[string[], RegExp]>) {
      const r = mark(args);
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout + r.stderr, re);
    }
    assert.deepEqual(changedPaths(before, manifestOf(root)), []);
  });

  describe('every stop writes nothing and exits 2', () => {
    const stops: Array<[string, Options | ((root: string) => void), RegExp]> = [
      ['two folders with the path .', { kg: [...(kgFolders() as any[]), { '@id': 'FolderNode:00AAAAAAAA005', '@type': 'FolderNode', title: 'X', path: '.', children: [] }] }, /2 folders have the path \./],
      ['no folder with the path .', { kg: [kgFolders()[1]!] }, /0 folders have the path \./],
      ['a root folder with a parent', { kg: [{ '@id': F_KG, '@type': 'FolderNode', title: 'Artifacts', path: '.', parent: F_SUB, children: [] }] }, /has a parent/],
      ['a root of another value', { kg: [{ '@id': F_KG, '@type': 'FolderNode', title: 'Artifacts', path: '.', root: 'yes', children: [] }] }, /root 'yes', which is not true/],
      ['the threads folder of the older layout', { threads: [{ '@id': F_TH, '@type': 'FolderNode', title: 'threads', path: '.threads', children: [] }] }, /threads graph: 0 folders have the path \./],
      ['a kind file that is not JSON', (root) => writeFileSync(join(root, 'Apeiron/FolderNode.jsonld'), 'not json'), /cannot be read as JSON/],
      ['no FolderNode.jsonld in a content mirror', (root) => rmSync(join(root, 'Apeiron/FolderNode.jsonld')), /Apeiron\/FolderNode\.jsonld does not exist/],
      ['a state of the older layout', (root) => { mkdirSync(join(root, 'Apeiron/.state'), { recursive: true }); writeFileSync(join(root, 'Apeiron/.state/FolderNode.jsonld'), '[]\n'); }, /run migrate-project-graphs\.py first/],
    ];
    for (const [name, change, re] of stops) {
      test(name, () => {
        const root = project(typeof change === 'function' ? {} : change);
        if (typeof change === 'function') change(root);
        const before = manifestOf(root);
        for (const args of [[root], [root, '--apply']]) {
          const r = mark(args);
          assert.equal(r.status, 2, r.stdout + r.stderr);
          assert.match(r.stdout, /STOP: \d+ condition/);
          assert.match(r.stdout, re);
          assert.deepEqual(changedPaths(before, manifestOf(root)), []);
        }
      });
    }
  });

  test('a service running on a graph: a note in the dry run, a stop in the apply', () => {
    const root = project();
    writeFileSync(join(root, 'Apeiron/.state/service.lock'), `${JSON.stringify({ pid: process.pid })}\n`);
    const before = manifestOf(root);
    const dry = mark([root]);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /NOTE: knowledge graph tree: a service is running on this graph/);
    const applied = mark([root, '--apply']);
    assert.equal(applied.status, 2, applied.stdout + applied.stderr);
    assert.match(applied.stdout, /a service is running on this graph .* stop it first/);
    assert.deepEqual(changedPaths(before, manifestOf(root)), []);
  });
});
