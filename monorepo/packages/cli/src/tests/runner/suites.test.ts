// The real suites against the real test files: every test file outside `corpus/` is in exactly one of `commit`, `graphops`, `models`,
// `service`, `servicestate`, `caches`, `processes`, `client`, `compare`, `tools`, `cutover`, `differential` and `release`; the corpus files are in none of the thirteen and only in `demand`; `essential` is inside `commit`; `demand`
// lists the thirteen and the corpus files. Reads the suites through the runner's `--list`; runs no test.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const TESTS = join(import.meta.dirname, '..');
const RUNNER = join(TESTS, 'run.mjs');
const NOT_GROUPS = new Set(['suites', 'support', 'legacy']);

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : n.endsWith('.test.ts') ? [p] : [];
  });
}
/** Every test file on disk, relative to the tests directory, outside `legacy/`, `support/` and `suites/`. */
function onDisk(): string[] {
  return readdirSync(TESTS).sort().flatMap((n) => (statSync(join(TESTS, n)).isDirectory() && !NOT_GROUPS.has(n) ? walk(join(TESTS, n)) : []))
    .map((f) => relative(TESTS, f).split(sep).join('/'));
}
function listed(suite: string): string[] {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [RUNNER, '--list', '--suite', suite], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split('\n').filter(Boolean);
}

describe('suites', () => {
  const commit = listed('commit');
  const models = listed('models');
  const service = listed('service');
  const servicestate = listed('servicestate');
  const caches = listed('caches');
  const graphops = listed('graphops');
  const processes = listed('processes');
  const client = listed('client');
  const compare = listed('compare');
  const tools = listed('tools');
  const cutover = listed('cutover');
  const differential = listed('differential');
  const release = listed('release');
  const demand = listed('demand');
  const essential = listed('essential');
  const disk = onDisk();
  const corpus = disk.filter((f) => f.startsWith('corpus/'));

  test('every test file outside the corpus is in exactly one of commit, graphops, models, service, servicestate, caches, processes, client, compare, tools, cutover, differential and release', () => {
    for (const f of disk.filter((f) => !f.startsWith('corpus/'))) {
      const homes = [['commit', commit], ['graphops', graphops], ['models', models], ['service', service], ['servicestate', servicestate], ['caches', caches], ['processes', processes], ['client', client], ['compare', compare], ['tools', tools], ['cutover', cutover], ['differential', differential], ['release', release]].filter(([, list]) => (list as string[]).includes(f)).map(([n]) => n);
      assert.equal(homes.length, 1, `${f} is in ${homes.length === 0 ? 'none of commit, graphops, models, service, servicestate, caches, processes, client, compare, tools, cutover, differential and release' : homes.join(' and ')}`);
    }
  });

  test('the corpus files are in none of commit, graphops, models, service, servicestate, caches, processes, client, compare, tools, cutover, differential and release, and every one is in demand', () => {
    assert.ok(corpus.length > 0);
    for (const f of corpus) {
      for (const [name, list] of [['commit', commit], ['graphops', graphops], ['models', models], ['service', service], ['servicestate', servicestate], ['caches', caches], ['processes', processes], ['client', client], ['compare', compare], ['tools', tools], ['cutover', cutover], ['differential', differential], ['release', release]] as const) assert.ok(!list.includes(f), `${f} is in ${name}`);
      assert.ok(demand.includes(f), `${f} is not in demand`);
    }
  });

  test('no suite names a file that is not on disk, and essential is inside commit', () => {
    const all = new Set(disk);
    for (const f of [...commit, ...graphops, ...models, ...service, ...servicestate, ...caches, ...processes, ...client, ...compare, ...tools, ...cutover, ...differential, ...release, ...demand, ...essential]) assert.ok(all.has(f), `${f} is not a test file on disk`);
    for (const f of essential) assert.ok(commit.includes(f), `${f} is in essential and not in commit`);
  });

  test('a bare run is commit, then graphops, processes, caches and client: its selection is the five lists, in that order', () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [RUNNER, '--list'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split('\n').filter(Boolean), [...commit, ...graphops, ...processes, ...caches, ...client]);
  });

  test('demand is exactly the eleven suites and the corpus files', () => {
    assert.deepEqual([...demand].sort(), [...new Set([...commit, ...graphops, ...models, ...service, ...servicestate, ...caches, ...processes, ...client, ...compare, ...tools, ...cutover, ...differential, ...release, ...corpus])].sort());
  });
});
