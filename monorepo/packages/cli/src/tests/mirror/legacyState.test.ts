// What is left of the older layout in a project, and what the start does about it (planning/core.md, Batch 17 step 3b, B2b; design/packaging.md, "The migration of the legacy state directory"): `legacyStateOf` looks at the
// file system and at the config alone, `legacyRefusal` gives the reason a start is refused (legacy state present, none of the new directories), `legacyWarning` the line the service logs once when legacy state is left beside a
// new directory, and `migrationScriptPath` where the script is when the running code lives in a checkout. Scratch projects only; no graph is opened.
import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readProjectConfig } from '@aperas/core/graphConfig';
import { LEGACY_FILES_SHOWN, legacyRefusal, legacyStateOf, legacyWarning, namedFiles } from '@aperas/core/legacyState';
import { migrationScriptPath } from '../../migrationScript.ts';
import { scratchDir } from '../support/oldFormProject.ts';

const SCRIPT = '/checkout/monorepo/scripts/migrate-project-graphs.py';

describe('the older layout in a project', () => {
  let work: string;
  let root: string;
  let n = 0;
  const put = (file: string, text = '[]'): void => { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), text); };
  const config = (graphs: unknown[] = [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], defaultId?: string) => {
    writeFileSync(join(root, 'aperas.config.json'), JSON.stringify({ projectId: 'legacy.test', default: defaultId, graphs }));
    return readProjectConfig(join(root, 'aperas.config.json'));
  };
  before(() => { work = scratchDir('aperas-legacy-state-'); });
  after(() => rmSync(work, { recursive: true, force: true }));
  beforeEach(() => { root = join(work, `p${n++}`); mkdirSync(join(root, 'Apeiron'), { recursive: true }); mkdirSync(join(root, 'artifacts'), { recursive: true }); });

  test('a project with none of it has nothing to refuse and nothing to warn about', () => {
    const project = config();
    assert.deepEqual(legacyStateOf(project), { files: [], newDirectories: [] });
    assert.equal(legacyRefusal(project, SCRIPT), null);
    assert.equal(legacyWarning(project, SCRIPT), null);
  });

  test('the lock, an empty projection folder and files of the mirror itself are no legacy state', () => {
    put('Apeiron/.state/service.lock', '{"runDir":"/x"}');
    put('Apeiron/ArtifactNode.jsonld');
    mkdirSync(join(root, 'artifacts/.threads/sub'), { recursive: true });
    const project = config();
    assert.deepEqual(legacyStateOf(project).files, []);
    assert.equal(legacyRefusal(project, SCRIPT), null);
  });

  test('each kind of leftover is named and refuses the start while the new directories are not there', () => {
    for (const file of ['Apeiron/.state/ArtifactNode.jsonld', 'Apeiron/.state/FolderNode.jsonld', 'Apeiron/.state/BlockNode.jsonld', 'Apeiron/.state/TreeView.jsonld', 'artifacts/.threads/coder.md', 'artifacts/.threads/deep/er/x.md']) {
      rmSync(join(root, 'Apeiron/.state'), { recursive: true, force: true });
      rmSync(join(root, 'artifacts/.threads'), { recursive: true, force: true });
      put(file);
      const project = config();
      const expected = file.startsWith('artifacts') ? join(root, 'artifacts/.threads') : join(root, file);
      assert.deepEqual(legacyStateOf(project).files, [expected], file);
      assert.equal(
        legacyRefusal(project, SCRIPT),
        `the project ${root} holds state of the older layout (${expected}) and none of the new directories (${join(root, '.threads/Apeiron')}, ${join(root, '.views')}); `
        + `migrate it first: python3 ${SCRIPT} ${root} (a dry run, which prints what it would do and changes nothing), then the same with --apply (add --backup <dir> to keep the old files)`, file);
      assert.equal(legacyWarning(project, SCRIPT), null, 'no warning while the start is refused');
    }
  });

  test('with a new directory made, the start is not refused and the leftovers are named in a warning', () => {
    put('Apeiron/.state/TreeView.jsonld');
    put('Apeiron/.state/BlockNode.jsonld');
    put('artifacts/.threads/coder.md');
    const project = config();
    for (const made of [['.threads/Apeiron'], ['.views'], ['.threads/Apeiron', '.views']]) {
      for (const d of made) mkdirSync(join(root, d), { recursive: true });
      assert.equal(legacyRefusal(project, SCRIPT), null, made.join(' '));
      assert.deepEqual(legacyStateOf(project).newDirectories.sort(), made.map((d) => join(root, d)).sort());
      const warning = legacyWarning(project, SCRIPT)!;
      assert.ok(warning.startsWith(`WARNING: state of the older layout is left in ${join(root, 'Apeiron/.state/BlockNode.jsonld')}, ${join(root, 'Apeiron/.state/TreeView.jsonld')}, ${join(root, 'artifacts/.threads')} and is not read; remove it`), warning);
      assert.ok(warning.includes(`python3 ${SCRIPT} ${root} is a dry run`), warning);
      rmSync(join(root, '.threads'), { recursive: true, force: true });
      rmSync(join(root, '.views'), { recursive: true, force: true });
    }
  });

  test('a new directory that is a file is not a directory', () => {
    put('Apeiron/.state/TreeView.jsonld');
    put('.views', 'x');
    const project = config();
    assert.deepEqual(legacyStateOf(project).newDirectories, []);
    assert.ok(legacyRefusal(project, SCRIPT) !== null);
  });

  test('the project graphs a config names are the new directories, wherever they are', () => {
    put('Apeiron/.state/TreeView.jsonld');
    mkdirSync(join(root, 'T'));
    writeFileSync(join(root, 'T/aperas.graph.json'), JSON.stringify({ graphId: 'threads.legacy.test' }));
    const project = config([{ apeiron: 'Apeiron', artifacts: 'artifacts' }, { apeiron: 'T', artifacts: 'Tart' }]);
    assert.deepEqual(legacyStateOf(project).newDirectories, [join(root, 'T')]);
    assert.equal(legacyRefusal(project, SCRIPT), null);
    assert.ok(legacyWarning(project, SCRIPT) !== null);
  });

  test('the message names at most ten files, then how many more, across the content mirrors', () => {
    const mirrors = ['one', 'two', 'three'].map((name) => ({ apeiron: `${name}/Apeiron`, artifacts: `${name}/artifacts` }));
    for (const name of ['one', 'two', 'three']) {
      mkdirSync(join(root, name, 'Apeiron'), { recursive: true });
      writeFileSync(join(root, name, 'Apeiron/aperas.graph.json'), JSON.stringify({ graphId: `${name}.kg` }));
      for (const f of ['ArtifactNode', 'FolderNode', 'BlockNode', 'TreeView']) put(`${name}/Apeiron/.state/${f}.jsonld`);
      put(`${name}/artifacts/.threads/x.md`);
    }
    const project = config(mirrors, 'one.kg');
    const { files } = legacyStateOf(project);
    assert.equal(files.length, 15);
    const message = legacyRefusal(project, SCRIPT)!;
    assert.ok(message.includes(`(${namedFiles(files)})`));
    assert.equal(namedFiles(files).split(', ').length, LEGACY_FILES_SHOWN + 1, 'ten paths and "and 5 more"');
    assert.ok(namedFiles(files).endsWith(', and 5 more'));
    assert.ok(!message.includes(files[10]!), 'the eleventh is not named');
    assert.equal(namedFiles(files.slice(0, 10)), files.slice(0, 10).join(', '), 'ten are all named');
  });

  test('without a checkout the message names the script by its place in the repository and says the package does not ship it', () => {
    put('Apeiron/.state/TreeView.jsonld');
    const message = legacyRefusal(config(), null)!;
    assert.match(message, /python3 monorepo\/scripts\/migrate-project-graphs\.py of the Aperas repository \(https:\/\/github\.com\/bixycler\/Aperas; the published package does not ship it\) /);
  });
});

describe('where the script is', () => {
  test('in a checkout the running code finds it, as an absolute path', () => {
    const path = migrationScriptPath();
    assert.ok(path !== null && path.endsWith('monorepo/scripts/migrate-project-graphs.py') && existsSync(path), String(path));
  });
  test('a bundle (the published package) finds none', () => {
    const dir = scratchDir('aperas-bundle-');
    try {
      assert.equal(migrationScriptPath(pathToFileURL(join(dir, 'a/b/c/dist/aperas.js')).href), null);
      // even with a scripts folder in the place the checkout has it, a directory not named monorepo is not a checkout
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      writeFileSync(join(dir, 'scripts/migrate-project-graphs.py'), '');
      assert.equal(migrationScriptPath(pathToFileURL(join(dir, 'packages/cli/src/x.ts')).href), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
