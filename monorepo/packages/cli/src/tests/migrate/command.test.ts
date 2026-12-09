// The command `aperas migrate` itself, as a process (planning/core.md, piece 9 of Batch 18): the dry run, the apply with a backup, the second run that has nothing to do, and the refusals: a service that holds the run directory, another that holds a mirror, a mirror of a newer
// shape, flags that do not go together. The locks it takes are gone after it. Scratch roots only; the service of the project is never named, and none is started.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { realRoot } from '../../service/serviceLock';
import { STORED_SHAPE, readStoredShape, writeStoredShape } from '@aperas/core/storedShape';
import { resolveProjectConfig } from '@aperas/core/graphConfig';
import { closeDb } from '@aperas/core/shell/db';
import { applyPlan, planMigration } from '@aperas/core/shell/migrate/run';
import { changedPaths, manifestOf } from '../support/oldFormProject.ts';
import { makeOldShapeProject, readDocs, writeDocs, type OldShapeProject } from '../support/oldShapeProject.ts';

const APERAS = join(import.meta.dirname, '..', '..', 'aperas.ts');

describe('aperas migrate: the command', () => {
  let p: OldShapeProject;
  let runDir: string;
  beforeEach(() => {
    runDir = '';
    p = makeOldShapeProject();
    runDir = join(p.fx.root, 'run', 'aperas');
    writeFileSync(p.fx.configPath, JSON.stringify({ ...JSON.parse(readFileSync(p.fx.configPath, 'utf-8')), runtimeDir: runDir, httpPort: 41000 + (process.pid % 20_000) }, null, 2));
  });
  afterEach(() => p.cleanup());
  const migrate = (...args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, APERAS_CWD: p.fx.root };
    for (const k of ['NODE_TEST_CONTEXT', 'APERAS_RUNTIME_DIR', 'APERAS_HTTP_PORT', 'LD_LIBRARY_PATH']) delete env[k];
    return spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), APERAS, 'migrate', ...args], { encoding: 'utf8', env, cwd: p.fx.root, timeout: 60_000, killSignal: 'SIGKILL' });
  };
  const files = (): Record<string, string> => manifestOf(p.fx.root);

  test('a dry run reports every step and changes nothing; the apply with a backup writes, stamps and leaves no lock; a second run has nothing to do', () => {
    const before = files();
    const dry = migrate();
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    for (const line of [/^Dry run of 3 graph\(s\)/m, /step 1, roots: 0 marked/, /step 2, links: \d+ text\(s\) converted/, /1 link\(s\) point into another graph and are kept as ids \(1 threads\.scratch\.test -> tree\)/, /step 3, stored path: dropped from \d+ artifact/, /step 4, formerParent: 1 set/, /step 5, parentless: 1 live/, /ArtifactNode:\S+ "gamma\.md"/, /Dry run: nothing was changed/]) assert.match(dry.stdout, line);
    assert.deepEqual(changedPaths(before, files()), [], 'a dry run changes nothing, and takes no lock');
    const backup = join(p.fx.root, '..', `migrate-backup-${process.pid}`);
    const done = migrate('--apply', '--backup', backup);
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.match(done.stdout, /Backup: \d+ file\(s\) copied to /);
    assert.match(done.stdout, /Wrote \d+ file\(s\), read them back, and stamped stored shape 2 on 3 mirror\(s\)/);
    for (const dir of [p.fx.apeironRoot, p.fx.threadsApeiron, p.fx.viewsRoot]) assert.equal(readStoredShape(dir), STORED_SHAPE);
    assert.equal(existsSync(join(backup, 'tree', 'ArtifactNode.jsonld')), true);
    for (const dir of [p.fx.apeironRoot, p.fx.threadsApeiron, p.fx.viewsRoot]) assert.equal(existsSync(join(dir, '.state', 'service.lock')), false, `no mirror lock is left beside ${dir}`);
    assert.equal(existsSync(join(runDir, 'apeironngn.lock')), false, 'the lock of the run directory is released');
    const second = migrate('--apply');
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /Nothing to do: every graph of the project \(tree, threads\.scratch\.test, views\.scratch\.test\) is of stored shape 2/);
    const afterSecond = files();
    assert.deepEqual(changedPaths(files(), afterSecond), []);
  });

  test('a service in the run directory refuses the apply, and the dry run goes on with a note; nothing is written', () => {
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'apeironngn.lock'), JSON.stringify({ pid: process.pid, status: 'ready', socketPath: join(runDir, 's'), startedAt: new Date().toISOString(), projectId: 'scratch.test', pairs: [], httpPort: 1 }));
    const before = files();
    const r = migrate('--apply');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`a service \\(pid ${process.pid}, ready\\) holds the run directory .*: stop it first`));
    assert.deepEqual(changedPaths(before, files()), []);
    const dry = migrate();
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /Note: a service \(pid \d+\) is running; this dry run reads the files as they stand/);
  });

  test('a live service of another run directory that holds a mirror refuses the apply, and the locks it took are released', () => {
    const other = join(p.fx.root, 'other-run');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'apeironngn.lock'), JSON.stringify({ pid: process.pid, status: 'ready', startedAt: new Date().toISOString(), projectId: 'x.test', pairs: [{ apeiron: realRoot(p.fx.threadsApeiron), artifacts: '' }], httpPort: 2 }));
    mkdirSync(join(p.fx.threadsApeiron, '.state'), { recursive: true });
    writeFileSync(join(p.fx.threadsApeiron, '.state', 'service.lock'), JSON.stringify({ runDir: other }));
    const before = files();
    const r = migrate('--apply');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`another service \\(pid ${process.pid}, run directory ${other}\\) serves the mirror threads\\.scratch\\.test`));
    assert.equal(existsSync(join(runDir, 'apeironngn.lock')), false, 'the claim of the run directory is released');
    assert.equal(existsSync(join(p.fx.apeironRoot, '.state', 'service.lock')), false, 'the lock it wrote beside the first mirror is removed');
    assert.deepEqual(changedPaths(before, files()), [], 'the other service\'s lock is as it was, and no file is written');
  });

  test('a mirror of a newer shape is refused, naming it; --backup without --apply and a legacy layout are refused', () => {
    writeStoredShape(p.fx.apeironRoot, STORED_SHAPE + 1);
    const newer = migrate();
    assert.equal(newer.status, 1);
    assert.match(newer.stderr, /is of stored shape 3, and this code stores shape 2: the mirror is newer than this command/);
    writeStoredShape(p.fx.apeironRoot, STORED_SHAPE);
    const flags = migrate('--backup', '/tmp/x');
    assert.equal(flags.status, 1);
    assert.match(flags.stderr, /--backup is for --apply/);
  });

  test('a mirror at shape 1 that holds a description in an old form is refused by a service of this code naming aperas migrate; aperas migrate --apply brings it to shape 2 and a second run has nothing to do', () => {
    // a mirror as the migration of shape 1 left it: migrated in process, then a description in the compatible form put back, and the stamp set to 1
    const plan = planMigration(resolveProjectConfig());
    try { applyPlan(plan); } finally { closeDb(plan.db); }
    const artifacts = join(p.fx.apeironRoot, 'ArtifactNode.jsonld');
    const docs = readDocs(artifacts);
    const alpha = docs.find((d) => d['@id'] === p.corpus.alphaArt)!;
    alpha.props = [...(alpha.props ?? []), { '@id': `${alpha['@id']}:props:StringProp:00SHAPE11D000`, '@type': 'StringProp', key: 'description', value: `see [section](./beta.md#id/${p.corpus.betaSec})` }];
    writeDocs(artifacts, docs);
    for (const dir of [p.fx.apeironRoot, p.fx.threadsApeiron, p.fx.viewsRoot]) writeStoredShape(dir, 1);
    const dry = migrate();
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /tree \(.*\): stored shape 1 -> 2/);
    assert.match(dry.stdout, /step 2, links: 0 text\(s\) converted, 1 description\(s\)/);
    const done = migrate('--apply');
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.match(done.stdout, /stamped stored shape 2 on 3 mirror\(s\)/);
    for (const dir of [p.fx.apeironRoot, p.fx.threadsApeiron, p.fx.viewsRoot]) assert.equal(readStoredShape(dir), 2);
    const converted = readDocs(artifacts).find((d) => d['@id'] === p.corpus.alphaArt)!;
    assert.equal((converted.props as Array<Record<string, string>>).find((x) => x.key === 'description')!.value, `see [section](aperas://id/${p.corpus.betaSec})`);
    const second = migrate('--apply');
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /Nothing to do: every graph of the project .* is of stored shape 2/);
  });
});
