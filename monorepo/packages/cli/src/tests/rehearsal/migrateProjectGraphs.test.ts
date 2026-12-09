// The migration of a project to the project graphs (planning/core.md, Batch 17 step 3b, B2b): `scripts/migrate-project-graphs.py <project-dir> [--apply] [--backup <dir>]` moves the threads graph out of the `Apeiron/.state/`
// of the default mirror into `.threads/Apeiron`, `TreeView.jsonld` into `.views`, the projections `artifacts/.threads/*.md` into `.threads/artifacts`, strips the prefix `.threads/` from the stored path of the thread
// documents, makes the `.threads` folder the root folder of the threads graph, takes its id out of the `children` of the root folder of the main graph and adds `.threads/` and `.views/` to the `.gitignore`.
// Without `--apply` it is a dry run that changes no byte. Only scratch projects built in the older layout (`support/oldFormProject.ts`) are used; neither the real project nor the real mirror is read or written.
// The cases: the dry run, the apply (the layout byte for byte, the second run), the usage errors, every stop with nothing written, the notes, the shapes of project (symlinked mirror, two mirrors, a nested folder),
// `--backup`, a failure between the writes, the writer against the engine's own dump, and the mutations of the script (each one a test must catch).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { graphSettingsOf, readProjectConfig } from '@aperas/core/graphConfig';
import { closeDb, loadRefusal, openDb } from '@aperas/core/shell/db';
import { migrateScratchProject } from '../support/corpus.ts';
import { dumpMirror } from '@aperas/core/shell/mirrorDump';
import { documentsText } from '@aperas/core/shell/mirrorFiles';
import { F_ROOT, F_THREADS } from '../support/mirrorFixture.ts';
import { GITIGNORE_COMMENT } from '../../kgInit.ts';
import { changedPaths, manifestOf, oldFormFiles, newFormThreads, projectionsOf, scratchDir, writeOldFormProject, writeSymlinkedProject, type OldFormOptions } from '../support/oldFormProject.ts';

const SCRIPT = resolve(import.meta.dirname, '../../../../../scripts/migrate-project-graphs.py');

interface Outcome { status: number | null; stdout: string; stderr: string }
const py = (script: string, args: string[]): Outcome => {
  const r = spawnSync('python3', [script, ...args], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, LD_LIBRARY_PATH: undefined } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const migrate = (args: string[]): Outcome => py(SCRIPT, args);

const manifest = manifestOf;
const read = (root: string, file: string): string => readFileSync(join(root, file), 'utf8');
const changed = changedPaths;

describe('migrate-project-graphs.py', () => {
  let work: string;
  let n = 0;
  const project = (options: OldFormOptions = {}): string => { const root = join(work, `p${n++}`); writeOldFormProject(root, options); return root; };
  before(() => { work = scratchDir('aperas-migrate-project-'); });
  after(() => rmSync(work, { recursive: true, force: true }));

  test('a dry run prints the plan and changes no byte, and is the default', () => {
    const root = project();
    const before = manifest(root);
    for (const args of [[root], [root, '--dry'], [root, '--backup', join(work, 'never')]]) {
      const r = migrate(args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /\(dry run, nothing written\)/);
      assert.match(r.stdout, /MIGRATION: dry run, nothing written \(add --apply to do it/);
      assert.match(r.stdout, /move\s+\.threads\/Apeiron\/BlockNode\.jsonld\s+\d+ records, \d+ bytes, byte for byte/);
      assert.match(r.stdout, /rewrite\s+\.threads\/Apeiron\/ArtifactNode\.jsonld\s+2 records/);
      assert.match(r.stdout, /move\s+\.views\/TreeView\.jsonld\s+3 records/);
      assert.match(r.stdout, /move\s+\.threads\/artifacts\/coder\.md/);
      assert.match(r.stdout, /rewrite\s+Apeiron\/FolderNode\.jsonld.*FolderNode:/);
      assert.match(r.stdout, /counts: artifacts 2, folders 1, blocks 6, views 3; paths rewritten 2; projections moved 2/);
      assert.deepEqual(changed(before, manifest(root)), [], 'the project is as it was');
    }
    assert.equal(existsSync(join(work, 'never')), false, 'a dry run makes no backup');
  });

  test('--apply produces the layout, byte for byte, and the second run has nothing to do', () => {
    const root = project();
    const before = manifest(root);
    const files = oldFormFiles();
    const r = migrate([root, '--apply']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /MIGRATION: done$/m);
    const expected = newFormThreads();
    // the threads graph: paths without the prefix, the root folder with the fields `init` gives it, the blocks byte for byte
    assert.equal(read(root, '.threads/Apeiron/ArtifactNode.jsonld'), documentsText(expected.ArtifactNode));
    assert.equal(read(root, '.threads/Apeiron/FolderNode.jsonld'), documentsText(expected.FolderNode));
    assert.equal(read(root, '.threads/Apeiron/BlockNode.jsonld'), files['Apeiron/.state/BlockNode.jsonld']);
    const folder = JSON.parse(read(root, '.threads/Apeiron/FolderNode.jsonld'));
    assert.deepEqual(folder, [{ '@id': F_THREADS, '@type': 'FolderNode', title: 'Artifacts', path: '.', root: true, children: expected.FolderNode[0]!.children }]);
    assert.deepEqual(Object.keys(folder[0]), ['@id', '@type', 'title', 'path', 'root', 'children'], 'the key order of a root folder made by init');
    for (const a of JSON.parse(read(root, '.threads/Apeiron/ArtifactNode.jsonld'))) assert.ok(!a.path.startsWith('.threads/') && a.parent === F_THREADS, a.path);
    // the views and the projections
    assert.equal(read(root, '.views/TreeView.jsonld'), files['Apeiron/.state/TreeView.jsonld']);
    for (const [path, text] of Object.entries(projectionsOf())) assert.equal(read(root, `.threads/artifacts/${path}`), text, path);
    // the root folder of the main graph no longer lists the `.threads` folder; nothing else of it changed
    const main = JSON.parse(read(root, 'Apeiron/FolderNode.jsonld'));
    assert.ok(!main.find((d: any) => d['@id'] === F_ROOT).children.includes(F_THREADS));
    const was = JSON.parse(files['Apeiron/FolderNode.jsonld']!);
    was.find((d: any) => d['@id'] === F_ROOT).children = main.find((d: any) => d['@id'] === F_ROOT).children;
    assert.deepEqual(main, was);
    // the old files are gone, `.state` and the lock stay, the rest of the mirror is untouched
    const after = manifest(root);
    for (const f of ['ArtifactNode', 'FolderNode', 'BlockNode', 'TreeView']) assert.ok(!(`Apeiron/.state/${f}.jsonld` in after), f);
    assert.ok(!Object.keys(after).some((k) => k.startsWith('artifacts/.threads')), 'artifacts/.threads is removed');
    assert.ok('Apeiron/.state/' in after);
    for (const k of ['Apeiron/ArtifactNode.jsonld', 'Apeiron/BlockNode.jsonld', 'Apeiron/Profile.jsonld', 'artifacts/docs/design.md', 'aperas.config.json']) assert.equal(after[k], before[k], k);
    // .gitignore: made, with the comment and the two lines
    assert.equal(read(root, '.gitignore'), `${GITIGNORE_COMMENT}\n.threads/\n.views/\n`);
    // a second run (dry, then applied) has nothing to do and changes no byte
    for (const args of [[root], [root, '--apply']]) {
      const again = migrate(args);
      assert.equal(again.status, 0, again.stdout + again.stderr);
      assert.match(again.stdout, /MIGRATION: nothing to do$/m);
      assert.deepEqual(changed(after, manifest(root)), []);
    }
  });

  test('a folder below .threads loses the prefix from its path, with its documents', () => {
    const root = project({ nested: true });
    assert.equal(migrate([root, '--apply']).status, 0);
    const folders = JSON.parse(read(root, '.threads/Apeiron/FolderNode.jsonld')) as Array<Record<string, unknown>>;
    assert.deepEqual(folders.map((f) => f.path).sort(), ['.', 'old']);
    assert.equal(read(root, '.threads/Apeiron/ArtifactNode.jsonld'), documentsText(newFormThreads({ nested: true }).ArtifactNode));
    assert.equal(read(root, '.threads/artifacts/old/archive.md'), '# Archive\n');
    assert.equal(existsSync(join(root, 'artifacts/.threads')), false);
  });

  test('the .gitignore gets the lines it lacks, at its end, and no other line changes', () => {
    const cases: Array<[string | undefined, string]> = [
      ['node_modules/\n.threads/', `node_modules/\n.threads/\n${GITIGNORE_COMMENT}\n.views/\n`],
      ['node_modules/\nartifacts/.threads/\n', `node_modules/\nartifacts/.threads/\n${GITIGNORE_COMMENT}\n.threads/\n.views/\n`],
      [`${GITIGNORE_COMMENT}\n.threads/\n.views/\nApeiron/.state/\n`, `${GITIGNORE_COMMENT}\n.threads/\n.views/\nApeiron/.state/\n`],
      ['', `${GITIGNORE_COMMENT}\n.threads/\n.views/\n`],
    ];
    for (const [before, after] of cases) {
      const root = project({ gitignore: before });
      assert.equal(migrate([root, '--apply']).status, 0);
      assert.equal(read(root, '.gitignore'), after, JSON.stringify(before));
    }
  });

  describe('a config in the older form (the key graph)', () => {
    const OLD = { graph: { apeiron: 'Apeiron', artifacts: 'artifacts' }, name: 'Scratch Brain', threadSizeCap: 10000 };
    const oldConfig = (root: string, config: Record<string, unknown> = OLD): void => writeFileSync(join(root, 'aperas.config.json'), JSON.stringify(config, null, 2) + '\n');
    const config = (root: string): Record<string, unknown> => JSON.parse(read(root, 'aperas.config.json'));

    test('the dry run says it, the apply writes projectId first and graphs for graph, and keeps name and threadSizeCap', () => {
      const root = project();
      oldConfig(root);
      const before = manifest(root);
      const dry = migrate([root]);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      assert.match(dry.stdout, /config: aperas\.config\.json is in the older form \("graph"\); it becomes the current form, with projectId scratch-brain/);
      assert.match(dry.stdout, /rewrite\s+aperas\.config\.json\s+projectId scratch-brain/);
      assert.deepEqual(changed(before, manifest(root)), [], 'a dry run changes no byte');
      const backup = join(work, `cfg-backup-${n}`);
      const r = migrate([root, '--apply', '--backup', backup]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(config(root), { projectId: 'scratch-brain', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], name: 'Scratch Brain', threadSizeCap: 10000 });
      assert.deepEqual(Object.keys(config(root)), ['projectId', 'graphs', 'name', 'threadSizeCap']);
      assert.equal(readFileSync(join(backup, 'aperas.config.json'), 'utf8'), before['aperas.config.json'], 'the old config is in the backup');
      assert.equal(readGraphs(root).length, 1);
      const again = migrate([root, '--apply']);
      assert.match(again.stdout, /MIGRATION: nothing to do$/m);
      assert.equal(config(root).projectId, 'scratch-brain');
    });

    const readGraphs = (root: string): unknown[] => readProjectConfig(join(root, 'aperas.config.json')).mirrors as unknown[];

    test('--project-id overrides the id of the name; an id the config has is kept; the id is the one of aperas init', () => {
      for (const [args, config0, expected] of [
        [['--project-id', 'ubrain.prj'], OLD, 'ubrain.prj'],
        [[], { ...OLD, name: '  AI Twin Brain!! ' }, 'ai-twin-brain'],
        [[], { ...OLD, name: 'v1.2_x' }, 'v1-2-x'],
        [[], { projectId: 'kept.prj', ...OLD }, 'kept.prj'],
      ] as const) {
        const root = project();
        oldConfig(root, config0 as Record<string, unknown>);
        const r = migrate([root, '--apply', ...args]);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.equal(config(root).projectId, expected);
      }
    });

    test('a name that gives no id, an id that is not valid, or one that differs from the config: a usage error, nothing written', () => {
      for (const [args, config0, message] of [
        [[], { ...OLD, name: '!!!' }, /gives no valid project id.*pass one with --project-id/],
        [[], { graph: OLD.graph }, /The config, which has no "name", gives no valid project id/],
        [[], { ...OLD, name: 'id' }, /gives no valid project id/],
        [['--project-id', 'Bad_Id'], OLD, /--project-id "Bad_Id" gives no valid project id/],
        [['--project-id', 'other'], { projectId: 'kept.prj', ...OLD }, /differs from the "projectId"/],
        [['--project-id'], OLD, /--project-id takes an id/],
      ] as const) {
        const root = project();
        oldConfig(root, config0 as Record<string, unknown>);
        const before = manifest(root);
        for (const extra of [[], ['--apply']]) {
          const r = migrate([root, ...extra, ...args]);
          assert.equal(r.status, 2, r.stdout + r.stderr);
          assert.match(r.stderr, message);
          assert.deepEqual(changed(before, manifest(root)), []);
        }
      }
    });

    test('--project-id for a config in the current form is refused when it differs', () => {
      const root = project();
      const r = migrate([root, '--project-id', 'other.prj']);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /is for a config in the older form/);
    });

    test('a project already in the layout, with only the config in the older form: the config alone is rewritten', () => {
      const root = project();
      assert.equal(migrate([root, '--apply']).status, 0);
      oldConfig(root);
      const before = manifest(root);
      const dry = migrate([root]);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      assert.match(dry.stdout, /MIGRATION: dry run, nothing written/);
      assert.deepEqual(changed(before, manifest(root)), []);
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /MIGRATION: done$/m);
      assert.deepEqual(changed(before, manifest(root)), ['aperas.config.json']);
      assert.equal(config(root).projectId, 'scratch-brain');
    });
  });

  describe('usage errors write nothing', () => {
    const usage = (args: string[], message: RegExp): void => {
      const root = project();
      const before = manifest(root);
      const r = migrate(args.map((a) => (a === 'ROOT' ? root : a)));
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.match(r.stderr, message);
      assert.deepEqual(changed(before, manifest(root)), []);
    };
    test('no argument: the text of the script on stderr', () => {
      const r = migrate([]);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /One-time migration of a project/);
      assert.equal(r.stdout, '');
    });
    test('--help and a first argument that starts with a dash', () => usage(['--help'], /usage error: the first argument must be the project directory/));
    test('a directory with no config (no walk-up)', () => {
      const root = project();
      const sub = join(root, 'Apeiron');
      assert.equal(sub.length > 0, true);
      const r = migrate([sub]);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /one that holds aperas\.config\.json/);
    });
    test('an unknown flag, --apply with --dry, --backup without a directory', () => {
      usage(['ROOT', '--now'], /unknown argument '--now'/);
      usage(['ROOT', '--apply', '--dry'], /opposites/);
      usage(['ROOT', '--backup'], /--backup takes a directory/);
    });
    test('a config that cannot be read, or in the older form', () => {
      const root = project();
      writeFileSync(join(root, 'aperas.config.json'), '{ not json');
      let r = migrate([root]);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /cannot be read as JSON/);
      writeFileSync(join(root, 'aperas.config.json'), JSON.stringify({ projectId: 'x.prj', graph: { apeiron: 'Apeiron', artifacts: 'artifacts' }, graphs: [] }));
      r = migrate([root]);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /both "graph" and "graphs"/);
    });
  });

  describe('the stops: every condition listed, exit 2, nothing written', () => {
    /** Builds a project, lets `edit` break it, and expects the stop `message` in the output of both the dry run and the apply, with every byte as it was. */
    const stops = (edit: (root: string) => void, message: RegExp, options: OldFormOptions = {}): void => {
      const root = project(options);
      edit(root);
      const before = manifest(root);
      for (const args of [[root], [root, '--apply']]) {
        const r = migrate(args);
        assert.equal(r.status, 2, r.stdout + r.stderr);
        assert.match(r.stdout, /STOP: \d+ condition\(s\) the script cannot decide; nothing was written/);
        assert.match(r.stdout, message);
        assert.doesNotMatch(r.stdout, /MIGRATION:/);
        assert.deepEqual(changed(before, manifest(root)), []);
      }
    };
    const edited = (root: string, file: string, change: (docs: any[]) => void): void => {
      const docs = JSON.parse(read(root, file));
      change(docs);
      writeFileSync(join(root, file), documentsText(docs));
    };

    test('a file it does not recognise in .state', () => stops((r) => writeFileSync(join(r, 'Apeiron/.state/port-view.jsonld'), '[]'), /port-view\.jsonld is not a file the older code left in a \.state directory/));
    test('a file it does not recognise in artifacts/.threads', () => {
      stops((r) => writeFileSync(join(r, 'artifacts/.threads/notes.txt'), 'x'), /notes\.txt is not a projection of the older code \(only \.md files are recognised/);
    });
    test('a directory in .state', () => stops((r) => mkdirSync(join(r, 'Apeiron/.state/sub')), /sub is not a file the older code left/));
    test('legacy files in another mirror', () => {
      const root = project();
      const second = join(root, 'Second');
      mkdirSync(join(second, 'Apeiron/.state'), { recursive: true });
      mkdirSync(join(second, 'artifacts'), { recursive: true });
      writeFileSync(join(second, 'Apeiron/aperas.graph.json'), JSON.stringify({ graphId: 'second.kg' }));
      writeFileSync(join(second, 'Apeiron/.state/TreeView.jsonld'), '[]');
      writeFileSync(join(root, 'aperas.config.json'), JSON.stringify({ projectId: 'scratch.test', default: 'tree', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: 'Second/Apeiron', artifacts: 'Second/artifacts' }] }));
      const before = manifest(root);
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 2, r.stdout);
      assert.match(r.stdout, /TreeView\.jsonld is in the \.state directory of the mirror second\.kg, which is not the default mirror/);
      assert.deepEqual(changed(before, manifest(root)), []);
    });
    test('a .threads or .views folder that is not empty: already or half migrated', () => {
      stops((r) => { mkdirSync(join(r, '.views')); writeFileSync(join(r, '.views/TreeView.jsonld'), '[]'); }, /legacy files are present and .*\.views exist and are not empty: already migrated or half migrated; nothing was changed/);
      stops((r) => { mkdirSync(join(r, '.threads/Apeiron'), { recursive: true }); writeFileSync(join(r, '.threads/Apeiron/ArtifactNode.jsonld'), '[]'); }, /already migrated or half migrated/);
    });
    test('a path without the prefix', () => stops((r) => edited(r, 'Apeiron/.state/ArtifactNode.jsonld', (d) => { d[0].path = 'coder.md'; }), /has the path 'coder\.md', which does not begin with \.threads\//));
    test('an id defined twice', () => stops((r) => edited(r, 'Apeiron/.state/BlockNode.jsonld', (d) => d.push({ ...d[0] })), /id defined twice: BlockNode:/));
    test('an id defined in the legacy files and in the main FolderNode', () => stops((r) => edited(r, 'Apeiron/FolderNode.jsonld', (d) => d.push({ '@id': 'ArtifactNode:00T5MX0000050', '@type': 'FolderNode', path: 'x' })), /id defined twice: ArtifactNode:00T5MX0000050/));
    test('a thread document whose parent is not the .threads folder', () => stops((r) => edited(r, 'Apeiron/.state/ArtifactNode.jsonld', (d) => { d[0].parent = F_ROOT; }), /thread document .* has the parent .*which is not the \.threads folder/));
    test('a .threads folder whose children are not exactly its documents', () => stops((r) => edited(r, 'Apeiron/.state/FolderNode.jsonld', (d) => { d[0].children = d[0].children.slice(1); }), /lists children that are not exactly its documents and folders/));
    test('a children id defined nowhere', () => stops((r) => edited(r, 'Apeiron/.state/BlockNode.jsonld', (d) => { d[0].children = ['BlockNode:00T5MX9999999']; }), /names BlockNode:00T5MX9999999, which is defined in none of the files this script reads/));
    test('a root folder of the main graph that is absent while the .threads folder names it', () => stops((r) => edited(r, 'Apeiron/FolderNode.jsonld', (d) => d.splice(d.findIndex((x: any) => x['@id'] === F_ROOT), 1)), /names the parent FolderNode:.*no such folder is in/));
    test('a folder with a field it does not know', () => stops((r) => edited(r, 'Apeiron/.state/FolderNode.jsonld', (d) => { d[0].projectedHash = 'x'; }), /fields this script does not know: projectedHash/));
    test('a folder of the threads graph that is not under .threads', () => stops((r) => edited(r, 'Apeiron/.state/FolderNode.jsonld', (d) => d.push({ '@id': 'FolderNode:00T5MX0000300', '@type': 'FolderNode', path: 'docs', children: [] })), /has the path 'docs', which is not \.threads or below it/));
    test('a file that is not JSON', () => stops((r) => writeFileSync(join(r, 'Apeiron/.state/BlockNode.jsonld'), '[{'), /BlockNode\.jsonld cannot be read as JSON/));
    test('several conditions are all listed', () => {
      const root = project();
      writeFileSync(join(root, 'Apeiron/.state/a.jsonld'), '[]');
      writeFileSync(join(root, 'artifacts/.threads/b.txt'), 'x');
      const r = migrate([root]);
      assert.equal(r.status, 2);
      assert.match(r.stdout, /STOP: 2 condition\(s\)/);
      assert.match(r.stdout, /a\.jsonld/);
      assert.match(r.stdout, /b\.txt/);
    });
  });

  describe('a service running on the project', () => {
    const live = (apeiron: string): { runDir: string; options: OldFormOptions } => {
      const runDir = join(work, `run${n++}`);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, 'apeironngn.lock'), JSON.stringify({ pid: process.pid, pairs: [{ apeiron, artifacts: '' }] }));
      return { runDir, options: { lock: { runDir } } };
    };
    const dead = (): number => { const r = spawnSync(process.execPath, ['-e', '0']); return (r as unknown as { pid: number }).pid; };

    test('the older lock with a live pid stops an apply and is a note in a dry run', () => {
      const root = project({ lock: { pid: process.pid } });
      const before = manifest(root);
      const dry = migrate([root]);
      assert.equal(dry.status, 0, dry.stdout);
      assert.match(dry.stdout, new RegExp(`NOTE: a service is running on this project \\(pid ${process.pid}, from the pid in the lock\\); stop it first \\(a dry run goes on; the apply refuses\\)`));
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 2);
      assert.match(r.stdout, /a service is running on this project \(pid \d+, from the pid in the lock\); stop it first/);
      assert.deepEqual(changed(before, manifest(root)), []);
    });
    test('a { runDir } lock whose runtime lock names a live pid stops an apply', () => {
      const root = join(work, `p${n++}`);
      const { runDir, options } = live(join(root, 'Apeiron'));
      writeOldFormProject(root, options);
      const before = manifest(root);
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 2, r.stdout);
      assert.match(r.stdout, new RegExp(`from the runtime lock in ${runDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.deepEqual(changed(before, manifest(root)), []);
    });
    test('a stale lock (a dead pid; no run directory; a runtime lock of a dead pid; a service of another mirror) is only a note', () => {
      const root = join(work, `p${n++}`);
      const deadPid = dead();
      const runDir = join(work, `run${n++}`);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, 'apeironngn.lock'), JSON.stringify({ pid: deadPid, pairs: [] }));
      const other = join(work, `run${n++}`);
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, 'apeironngn.lock'), JSON.stringify({ pid: process.pid, pairs: [{ apeiron: '/elsewhere', artifacts: '' }] }));
      const reasons: Array<[OldFormOptions['lock'], RegExp]> = [
        [{ pid: deadPid }, /stale \(the pid \d+ in the lock is dead\)/],
        [{ runDir: join(work, 'no-such-run-dir') }, /stale \(the run directory .* does not exist\)/],
        [{ runDir }, /stale \(the runtime lock in .* names the dead pid/],
        [{ runDir: other }, /stale \(the service of the run directory .* does not serve this mirror\)/],
      ];
      for (const [lock, expected] of reasons) {
        rmSync(root, { recursive: true, force: true });
        writeOldFormProject(root, { lock });
        const r = migrate([root, '--apply']);
        assert.equal(r.status, 0, r.stdout);
        assert.match(r.stdout, expected);
        assert.match(r.stdout, /MIGRATION: done$/m);
        assert.ok(existsSync(join(root, 'Apeiron/.state/service.lock')), 'the lock is left alone');
      }
    });
  });

  describe('the shapes of project', () => {
    test('a mirror reached through a symlink, outside the project directory', () => {
      const proj = join(work, `p${n++}`);
      const mirror = join(work, `m${n++}`);
      writeSymlinkedProject(proj, mirror);
      const before = manifest(mirror);
      const dry = migrate([proj]);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      assert.deepEqual(changed(before, manifest(mirror)), []);
      const r = migrate([proj, '--apply']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      // the new directories are beside the config; the mirror (outside) lost its legacy files and the root folder entry
      assert.equal(read(proj, '.threads/Apeiron/ArtifactNode.jsonld'), documentsText(newFormThreads().ArtifactNode));
      assert.equal(read(proj, '.threads/artifacts/coder.md'), projectionsOf()['coder.md']);
      assert.ok(!existsSync(join(mirror, 'Apeiron/.state/BlockNode.jsonld')));
      assert.ok(!existsSync(join(mirror, 'artifacts/.threads')));
      assert.ok(!read(mirror, 'Apeiron/FolderNode.jsonld').includes(F_THREADS));
      assert.equal(read(proj, '.gitignore'), `${GITIGNORE_COMMENT}\n.threads/\n.views/\n`);
      assert.match(migrate([proj]).stdout, /MIGRATION: nothing to do$/m);
    });
    test('two content mirrors, the legacy files in the default one', () => {
      const root = project();
      const second = join(root, 'Second');
      mkdirSync(join(second, 'Apeiron'), { recursive: true });
      mkdirSync(join(second, 'artifacts'), { recursive: true });
      writeFileSync(join(second, 'Apeiron/aperas.graph.json'), JSON.stringify({ graphId: 'second.kg' }));
      writeFileSync(join(root, 'Apeiron/aperas.graph.json'), JSON.stringify({ graphId: 'first.kg' }));
      writeFileSync(join(root, 'aperas.config.json'), JSON.stringify({ projectId: 'scratch.test', default: 'first.kg', graphs: [{ apeiron: 'Second/Apeiron', artifacts: 'Second/artifacts' }, { apeiron: 'Apeiron', artifacts: 'artifacts' }] }));
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /default mirror: .*\/Apeiron \(artifacts/);
      assert.equal(read(root, '.threads/Apeiron/ArtifactNode.jsonld'), documentsText(newFormThreads().ArtifactNode));
      assert.ok(!existsSync(join(second, 'Apeiron/.state')), 'the other mirror is untouched');
    });
    test('the project graphs named by records of the config go where the records say', () => {
      const root = project();
      const t = join(root, 'Elsewhere/T');
      const v = join(root, 'Elsewhere/V');
      mkdirSync(t, { recursive: true });
      mkdirSync(v, { recursive: true });
      writeFileSync(join(t, 'aperas.graph.json'), JSON.stringify({ graphId: 'threads.scratch.test' }));
      writeFileSync(join(v, 'aperas.graph.json'), JSON.stringify({ graphId: 'views.scratch.test' }));
      writeFileSync(join(root, 'aperas.config.json'), JSON.stringify({ projectId: 'scratch.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: 'Elsewhere/T', artifacts: 'Elsewhere/Tart' }, { apeiron: 'Elsewhere/V', artifacts: '' }] }));
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(read(root, 'Elsewhere/T/ArtifactNode.jsonld'), documentsText(newFormThreads().ArtifactNode));
      assert.equal(read(root, 'Elsewhere/V/TreeView.jsonld'), oldFormFiles()['Apeiron/.state/TreeView.jsonld']);
      assert.equal(read(root, 'Elsewhere/Tart/coder.md'), projectionsOf()['coder.md']);
      assert.equal(existsSync(join(root, '.threads')), false, 'the default folder is not made');
      assert.equal(existsSync(join(root, '.gitignore')), false, 'no .gitignore line for a place the config names');
    });
    test('a project with only some of the files (no TreeView, no projections) migrates what there is', () => {
      const root = project();
      rmSync(join(root, 'Apeiron/.state/TreeView.jsonld'));
      rmSync(join(root, 'artifacts/.threads'), { recursive: true });
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(existsSync(join(root, '.views')), false);
      assert.equal(existsSync(join(root, '.threads/Apeiron/BlockNode.jsonld')), true);
      assert.match(migrate([root]).stdout, /MIGRATION: nothing to do$/m);
    });
    test('a project with no legacy file at all has nothing to do, whether or not the new directories exist', () => {
      const root = project();
      for (const f of ['ArtifactNode', 'FolderNode', 'BlockNode', 'TreeView']) rmSync(join(root, `Apeiron/.state/${f}.jsonld`));
      rmSync(join(root, 'artifacts/.threads'), { recursive: true });
      const before = manifest(root);
      for (const args of [[root], [root, '--apply']]) {
        const r = migrate(args);
        assert.equal(r.status, 0);
        assert.match(r.stdout, /MIGRATION: nothing to do$/m);
      }
      mkdirSync(join(root, '.threads/Apeiron'), { recursive: true });
      writeFileSync(join(root, '.threads/Apeiron/ArtifactNode.jsonld'), '[]');
      assert.match(migrate([root, '--apply']).stdout, /MIGRATION: nothing to do$/m);
      rmSync(join(root, '.threads'), { recursive: true });
      assert.deepEqual(changed(before, manifest(root)), []);
    });
  });

  describe('--backup', () => {
    test('copies every file the run removes or rewrites, under its path in the project, before the first change', () => {
      const root = project({ gitignore: 'node_modules/\n' });
      const before = manifest(root);
      const backup = join(work, `backup${n++}`);
      const dry = migrate([root, '--backup', backup]);
      assert.equal(dry.status, 0, dry.stdout);
      assert.match(dry.stdout, /backup\s+.*8 files, each under its path relative to the project directory/);
      assert.equal(existsSync(backup), false);
      const r = migrate([root, '--apply', '--backup', backup]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const kept = manifest(backup);
      for (const f of ['Apeiron/.state/ArtifactNode.jsonld', 'Apeiron/.state/FolderNode.jsonld', 'Apeiron/.state/BlockNode.jsonld', 'Apeiron/.state/TreeView.jsonld', 'artifacts/.threads/coder.md', 'artifacts/.threads/grapher.md', 'Apeiron/FolderNode.jsonld', '.gitignore']) {
        assert.equal(kept[f], before[f], f);
      }
      assert.ok(!('Apeiron/.state/service.lock' in kept) && !('Apeiron/ArtifactNode.jsonld' in kept), 'only what the run removes or rewrites');
      // an apply into the same directory again is refused: it is not empty
      const again = migrate([root, '--backup', backup]);
      assert.equal(again.status, 2);
      assert.match(again.stderr, /must not exist or be an empty directory/);
    });
    test('refuses a directory that is not empty, that lies inside the project, or that holds the project', () => {
      const root = project();
      const before = manifest(root);
      const full = join(work, `backup${n++}`);
      mkdirSync(full);
      writeFileSync(join(full, 'x'), '1');
      for (const [dir, message] of [[full, /must not exist or be an empty directory/], [join(root, 'backup'), /must lie outside the project directory and every mirror/], [work, /must lie outside the project directory and every mirror/]] as const) {
        const r = migrate([root, '--apply', '--backup', dir]);
        assert.equal(r.status, 2, dir);
        assert.match(r.stderr, message);
      }
      assert.deepEqual(changed(before, manifest(root)), []);
    });
  });

  test('a failure between the writes removes what the run made and leaves the legacy files as they were', { skip: process.getuid?.() === 0 }, () => {
    const root = project({ gitignore: 'node_modules/\n' });
    mkdirSync(join(root, '.views'));
    chmodSync(join(root, '.views'), 0o555);
    const before = manifest(root);
    try {
      const r = migrate([root, '--apply']);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /MIGRATION: failed before any file of the older layout was removed/);
      assert.match(r.stdout, /every legacy file is as it was/);
    } finally {
      chmodSync(join(root, '.views'), 0o755);
    }
    assert.deepEqual(changed(before, manifest(root)), [], 'every byte is as it was, the threads graph that was written first is gone again');
  });

  test('the writer is the engine\'s: the new code refuses the migrated project while it stores a path, loads it with nothing to report once `aperas migrate` has dropped it, and dumps the same bytes', () => {
    const root = project({ nested: true });
    assert.equal(migrate([root, '--apply']).status, 0);
    const config = readProjectConfig(join(root, 'aperas.config.json'));
    const refused = openDb(config.mirrors[0]!.apeiron, graphSettingsOf(config), config.configPath);
    try {
      assert.equal(refused.load.errors.length, 5, 'every artifact and folder of the three graphs carries a path');
      assert.match(loadRefusal(refused.load)!, /run `aperas migrate`/);
    } finally {
      closeDb(refused.db);
    }
    migrateScratchProject(root);
    const written = manifest(root);
    const opened = openDb(config.mirrors[0]!.apeiron, graphSettingsOf(config), config.configPath);
    try {
      assert.deepEqual({ errors: opened.load.errors, rejected: opened.load.rejected, warnings: opened.warnings, dangling: opened.load.dangling }, { errors: [], rejected: [], warnings: [], dangling: [] });
      dumpMirror(opened.db.engine, root, opened.db.mapping);
    } finally {
      closeDb(opened.db);
    }
    const after = manifest(root);
    const kinds = ['Apeiron/FolderNode.jsonld', '.threads/Apeiron/ArtifactNode.jsonld', '.threads/Apeiron/FolderNode.jsonld', '.threads/Apeiron/BlockNode.jsonld', '.views/TreeView.jsonld'];
    for (const k of kinds) assert.equal(after[k], written[k], `${k}: the file without its path is what the engine dumps`);
  });

  describe('the mutations of the script (a copy with one rule broken) are caught', () => {
    const mutant = (from: string, to: string): string => {
      const text = readFileSync(SCRIPT, 'utf8');
      assert.ok(text.includes(from), `the script holds ${from}`);
      const path = join(work, `mutant${n++}.py`);
      writeFileSync(path, text.replace(from, to));
      return path;
    };
    const applied = (script: string): string => { const root = project(); const r = py(script, [root, '--apply']); assert.equal(r.status, 0, r.stdout + r.stderr); return root; };
    test('the prefix is not stripped', () => {
      const root = applied(mutant('b["path"] = a["path"][len(THREADS_PREFIX):]', 'b["path"] = a["path"]'));
      assert.notEqual(read(root, '.threads/Apeiron/ArtifactNode.jsonld'), documentsText(newFormThreads().ArtifactNode));
    });
    test('the entry of the root folder stays', () => {
      const root = applied(mutant('d["children"] = [c for c in d["children"] if c != h_id]', 'd["children"] = list(d["children"])'));
      assert.ok(read(root, 'Apeiron/FolderNode.jsonld').includes(F_THREADS));
    });
    test('the projections are not moved', () => {
      const root = applied(mutant('copy_new(path, os.path.join(t_artifacts, rel), undo)', 'pass'));
      assert.equal(existsSync(join(root, '.threads/artifacts/coder.md')), false);
    });
  });
});
