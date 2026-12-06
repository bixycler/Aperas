// The caller's directory (design/packaging.md, "The caller's directory"; planning/core.md, Batch 17 step 3b, pieces 1 and 2): the one function `callerDirectory` returns `APERAS_CWD` when it is set
// and not empty, else the working directory; every reader of the config starts there and walks up to the nearest `aperas.config.json`, the nearest wins, and no config found is the refusal
// `NoGraphRootError`, with the words of `noGraphText`, that names the directory where the search began and whether `APERAS_CWD` was set. The settings are read from the config the walk-up finds and
// from no other, so a neighbour project's values never leak into this one's. No service is started: the readers are called on scratch configs, and the working directory is changed only to prove that
// `APERAS_CWD` wins over it.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getArtifactsDir } from '@aperas/core/artifacts';
import {
  DEFAULT_HTTP_PORT, DEFAULT_THREAD_SIZE_CAP, NoGraphRootError, callerDirectory, describeCallerDirectory, resolveArtifactsRoot, resolveEffectiveThreadSizeCap, resolveProjectConfig, resolveProjectName,
  resolveServiceSettings,
} from '@aperas/core/graphConfig';
import { getRunDir, resolveHttpPort } from '../../service/serviceLock';

const VARS = ['APERAS_CWD', 'APERAS_HTTP_PORT', 'APERAS_RUNTIME_DIR', 'XDG_RUNTIME_DIR', 'APERAS_THREAD_SIZE_CAP'] as const;
const uid = typeof process.getuid === 'function' ? `-${process.getuid()}` : '';

let base: string;
let xdg: string;
const saved: Record<string, string | undefined> = {};
let savedCwd: string;
beforeEach(() => {
  for (const v of VARS) { saved[v] = process.env[v]; delete process.env[v]; }
  savedCwd = process.cwd();
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-caller-')));
  for (let dir = base; ; dir = dirname(dir)) {
    assert.equal(existsSync(join(dir, 'aperas.config.json')), false, `an aperas.config.json at ${dir} would be found by a walk from the scratch directory`);
    if (dirname(dir) === dir) break;
  }
  xdg = join(base, 'xdg');
  process.env.XDG_RUNTIME_DIR = xdg;
});
afterEach(() => {
  process.chdir(savedCwd);
  for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; }
  rmSync(base, { recursive: true, force: true });
});

/** A project directory with its config and its mirror (`g/Apeiron`, `g/artifacts`); `body` is added to the config. */
function project(dir: string, body: Record<string, unknown> = {}): { dir: string; config: string; apeiron: string; artifacts: string } {
  const where = join(base, dir);
  mkdirSync(join(where, 'g', 'Apeiron'), { recursive: true });
  mkdirSync(join(where, 'g', 'artifacts'), { recursive: true });
  const config = join(where, 'aperas.config.json');
  writeFileSync(config, JSON.stringify({ projectId: `${dir.replace(/[^a-z0-9]+/g, '-')}.test`, graphs: [{ apeiron: 'g/Apeiron', artifacts: 'g/artifacts' }], ...body }, null, 2));
  return { dir: where, config, apeiron: join(where, 'g', 'Apeiron'), artifacts: join(where, 'g', 'artifacts') };
}
/** A directory with no config in it or above it. */
function nowhere(dir = 'nowhere'): string {
  const where = join(base, dir);
  mkdirSync(where, { recursive: true });
  return where;
}

/** The config of the project "Proj": every setting a reader looks for. */
const PROJ = { name: 'Proj Name', threadSizeCap: 37, httpPort: 52001, runtimeDir: './run' };
/** The config of "Other", a neighbour whose values must never leak into Proj's: every value differs. */
const OTHER = { name: 'Other Name', threadSizeCap: 91, httpPort: 52002, runtimeDir: './orun' };

describe('the function for the working directory', () => {
  test('APERAS_CWD set and not empty is the directory, made absolute; the working directory when it is empty or unset', () => {
    const here = nowhere('here');
    process.chdir(here);
    assert.equal(callerDirectory(), here, 'unset: the working directory');
    assert.deepEqual(describeCallerDirectory(), { dir: here, via: 'the working directory' });
    process.env.APERAS_CWD = '';
    assert.equal(callerDirectory(), here, 'empty: the working directory');
    assert.equal(describeCallerDirectory().via, 'the working directory');
    process.env.APERAS_CWD = join(base, 'elsewhere');
    assert.equal(callerDirectory(), join(base, 'elsewhere'), 'set: the variable, whether the directory exists or not');
    assert.deepEqual(describeCallerDirectory(), { dir: join(base, 'elsewhere'), via: 'APERAS_CWD' });
    process.env.APERAS_CWD = 'sub/dir';
    assert.equal(callerDirectory(), join(here, 'sub/dir'), 'a relative value is made absolute from the working directory');
  });

  test('a reader asked with no directory starts from APERAS_CWD, and not from the working directory', () => {
    const proj = project('proj', PROJ);
    const other = project('other', OTHER);
    process.chdir(other.dir);
    process.env.APERAS_CWD = proj.dir;
    assert.equal(resolveProjectConfig().configPath, proj.config);
    assert.equal(resolveProjectName(), 'Proj Name');
    assert.equal(resolveEffectiveThreadSizeCap(), 37);
    delete process.env.APERAS_CWD;
    assert.equal(resolveProjectConfig().configPath, other.config, 'unset: the working directory');
    process.env.APERAS_CWD = '';
    assert.equal(resolveProjectName(), 'Other Name', 'empty: the working directory');
  });

  test('the artifacts directory a bare getArtifactsDir() answers is the one of the config found from the caller\'s directory', () => {
    const proj = project('proj');
    process.chdir(nowhere());
    process.env.APERAS_CWD = proj.dir;
    assert.equal(getArtifactsDir(), proj.artifacts);
    assert.equal(resolveArtifactsRoot(), proj.artifacts);
  });
});

describe('the walk-up to the nearest config', () => {
  test('a command run from a subdirectory finds the config above it', () => {
    const proj = project('proj', PROJ);
    const below = join(proj.dir, 'a', 'b');
    mkdirSync(below, { recursive: true });
    assert.equal(resolveProjectConfig(below).configPath, proj.config);
    process.env.APERAS_CWD = below;
    assert.equal(resolveProjectConfig().configPath, proj.config);
    delete process.env.APERAS_CWD;
    process.chdir(below);
    assert.equal(resolveProjectConfig().configPath, proj.config, 'and so does the working directory');
  });

  test('the nearest of two nested configs wins, with its own values', () => {
    const outer = project('outer', PROJ);
    const inner = project('outer/inner', OTHER);
    assert.equal(resolveProjectConfig(inner.dir).configPath, inner.config);
    assert.equal(resolveProjectConfig(join(inner.dir, 'g')).configPath, inner.config);
    assert.equal(resolveProjectConfig(outer.dir).configPath, outer.config);
    assert.equal(resolveProjectConfig(join(outer.dir, 'g')).configPath, outer.config);
    assert.deepEqual([resolveProjectName(inner.dir), resolveEffectiveThreadSizeCap(inner.dir)], ['Other Name', 91]);
    assert.deepEqual([resolveProjectName(outer.dir), resolveEffectiveThreadSizeCap(outer.dir)], ['Proj Name', 37]);
  });

  test('a nested project that is broken is refused, and the parent\'s config is not used in its place', () => {
    const outer = project('outer', PROJ);
    mkdirSync(join(outer.dir, 'inner'));
    writeFileSync(join(outer.dir, 'inner', 'aperas.config.json'), '{ not json');
    assert.throws(() => resolveProjectConfig(join(outer.dir, 'inner')), (e: Error) => e.message.startsWith(join(outer.dir, 'inner', 'aperas.config.json')));
  });
});

describe('no config found', () => {
  test('is the refusal NoGraphRootError with the words of noGraphText: the directory where the search began, whether APERAS_CWD was set, and aperas init', () => {
    const where = nowhere();
    process.chdir(where);
    const unset = (() => { try { resolveProjectConfig(); } catch (e) { return e as Error; } return undefined; })();
    assert.ok(unset instanceof NoGraphRootError, String(unset));
    assert.ok(unset.message.startsWith('There is no graph: no aperas.config.json was found in '), unset.message);
    assert.ok(unset.message.includes(`${where} (where the search began: the working directory) or in any directory above it`), unset.message);
    assert.ok(unset.message.includes('APERAS_CWD is not set'), unset.message);
    assert.match(unset.message, /Nothing was created\./);
    assert.match(unset.message, /aperas init/);

    process.env.APERAS_CWD = nowhere('named');
    const set = (() => { try { resolveProjectConfig(); } catch (e) { return e as Error; } return undefined; })();
    assert.ok(set instanceof NoGraphRootError, String(set));
    assert.ok(set.message.includes(`${join(base, 'named')} (where the search began: APERAS_CWD) or in any directory above it`), set.message);
    assert.ok(set.message.includes(`APERAS_CWD is set to ${join(base, 'named')}`), set.message);

    process.env.APERAS_CWD = '';
    assert.ok(/APERAS_CWD is not set/.test((() => { try { resolveProjectConfig(); } catch (e) { return (e as Error).message; } return ''; })()), 'an empty value is not set');
  });

  test('an explicit start directory is named as the place the search began', () => {
    const where = nowhere('given');
    assert.throws(() => resolveProjectConfig(where), (e: Error) => e instanceof NoGraphRootError && e.message.includes(`${where} (where the search began)`));
  });

  test('refuses every reader: the settings, the cap, the name, the artifacts root and the run directory', () => {
    process.env.APERAS_CWD = nowhere();
    const refused = (e: unknown): boolean => e instanceof NoGraphRootError && /There is no graph/.test((e as Error).message);
    assert.throws(() => resolveServiceSettings(), refused);
    assert.throws(() => resolveEffectiveThreadSizeCap(), refused);
    assert.throws(() => resolveProjectName(), refused);
    assert.throws(() => resolveArtifactsRoot(), refused);
    assert.throws(() => getArtifactsDir(), refused);
    assert.throws(() => getRunDir(), refused);
    assert.throws(() => resolveHttpPort(), refused);
  });
});

describe('the settings follow the config found, and no other', () => {
  test('a project config found: the project\'s values, from the config, wherever the working directory stands', () => {
    const proj = project('proj', PROJ);
    project('other', OTHER);
    process.chdir(join(base, 'other'));
    process.env.APERAS_CWD = proj.dir;
    const s = resolveServiceSettings();
    assert.deepEqual([s.httpPort.value, s.httpPort.via, s.runtimeDir.value, s.runtimeDir.via, s.configPath, s.projectId, s.name], [52001, 'config', join(proj.dir, 'run'), 'config', proj.config, 'proj.test', 'Proj Name']);
    assert.deepEqual([resolveHttpPort(), getRunDir()], [52001, join(proj.dir, 'run')], 'and the readers of the lock side answer the same');
  });

  test('a config that sets none of them: the defaults, the run directory of its projectId, never a neighbour\'s values', () => {
    const bare = project('bare-proj');
    project('other', OTHER);
    process.chdir(join(base, 'other'));
    process.env.APERAS_CWD = bare.dir;
    const s = resolveServiceSettings();
    assert.deepEqual([s.httpPort.value, s.httpPort.via], [DEFAULT_HTTP_PORT, 'default']);
    assert.deepEqual([s.runtimeDir.value, s.runtimeDir.via], [join(xdg, `bare-proj.test-aperas${uid}`), 'default']);
    assert.match(s.runtimeDir.source, /XDG_RUNTIME_DIR\/<projectId>-aperas-<uid>, the projectId being bare-proj\.test/);
    assert.equal(s.name, 'bare-proj.test', 'the name is the projectId when the config has none');
    assert.equal(resolveEffectiveThreadSizeCap(), DEFAULT_THREAD_SIZE_CAP);
  });

  test('the environment wins over the config for the port and the run directory, and the thread cap', () => {
    const proj = project('proj', PROJ);
    process.env.APERAS_CWD = proj.dir;
    process.env.APERAS_HTTP_PORT = '45001';
    process.env.APERAS_RUNTIME_DIR = join(base, 'envrun');
    process.env.APERAS_THREAD_SIZE_CAP = '9';
    const s = resolveServiceSettings();
    assert.deepEqual([s.httpPort.value, s.httpPort.via, s.runtimeDir.value, s.runtimeDir.via], [45001, 'environment', join(base, 'envrun'), 'environment']);
    assert.equal(resolveEffectiveThreadSizeCap(), 9);
  });

  test('a config that cannot be read is an error that names the file, and no other config is used in its place', () => {
    const where = join(base, 'broken');
    mkdirSync(where);
    writeFileSync(join(where, 'aperas.config.json'), '{ not json');
    process.env.APERAS_CWD = where;
    const names = (e: Error): boolean => e.message.startsWith(`${join(where, 'aperas.config.json')} isn't valid JSON`);
    assert.throws(() => resolveEffectiveThreadSizeCap(), names);
    assert.throws(() => resolveProjectName(), names);
    assert.throws(() => resolveServiceSettings(), names);
  });
});
