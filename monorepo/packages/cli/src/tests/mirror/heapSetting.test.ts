// The heap of the service process (design/packaging.md, "Settings of the service"): `defaultHeapMb` is a share of the machine's memory between a floor and a cap, `heapMb` of the config
// and `APERAS_HEAP_MB` override it (the environment first), a value that is no whole number of MB of 256 or more is an error that names the file (config) or is passed over (environment),
// and `spawnService` hands the value to the process as `--max-old-space-size`. Scratch configs only; no service is started.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { HEAP_CAP_MB, HEAP_FLOOR_MB, HEAP_MB_ENV, defaultHeapMb, resolveServiceSettings } from '@aperas/core/graphConfig';

const GB = 1024 * 1024 * 1024;

describe('the heap of the service process', () => {
  let scratch: string;
  let saved: string | undefined;
  const config = (body: Record<string, unknown>): string => {
    const path = join(scratch, 'aperas.config.json');
    writeFileSync(path, JSON.stringify({ projectId: 'heap.test', graphs: [{ apeiron: 'Apeiron', artifacts: 'artifacts' }], ...body }));
    return path;
  };
  beforeEach(() => { saved = process.env[HEAP_MB_ENV]; delete process.env[HEAP_MB_ENV]; scratch = realpathSync(mkdtempSync(join(tmpdir(), 'aperas-heap-'))); mkdirSync(join(scratch, 'Apeiron')); });
  afterEach(() => { if (saved === undefined) delete process.env[HEAP_MB_ENV]; else process.env[HEAP_MB_ENV] = saved; rmSync(scratch, { recursive: true, force: true }); });

  test('the size: half of the memory, never under the floor and never over the cap', () => {
    assert.equal(defaultHeapMb(1 * GB), HEAP_FLOOR_MB, 'a small machine gets the floor');
    assert.equal(defaultHeapMb(3 * GB), HEAP_FLOOR_MB, 'half of 3 GB is under the floor');
    assert.equal(defaultHeapMb(8 * GB), 4096);
    assert.equal(defaultHeapMb(15 * GB), 7680);
    assert.equal(defaultHeapMb(16 * GB), 8192);
    assert.equal(defaultHeapMb(64 * GB), HEAP_CAP_MB, 'a large machine gets the cap');
    assert.equal(defaultHeapMb(0), HEAP_FLOOR_MB);
    assert.equal(defaultHeapMb(), defaultHeapMb(totalmem()), 'by default the memory of this machine');
  });

  test('the setting: the default over this machine, the config over it, the environment over both, a bad environment value passed over, a bad config value an error naming the file', () => {
    const path = config({});
    assert.deepEqual(resolveServiceSettings(scratch).heapMb.value, defaultHeapMb());
    assert.equal(resolveServiceSettings(scratch).heapMb.via, 'default');
    config({ '//heapMb': 9999 });
    assert.equal(resolveServiceSettings(scratch).heapMb.via, 'default', 'a hint key is a comment');
    config({ heapMb: 5000 });
    assert.deepEqual(resolveServiceSettings(scratch).heapMb, { value: 5000, via: 'config', source: path });
    process.env[HEAP_MB_ENV] = '3000';
    assert.deepEqual(resolveServiceSettings(scratch).heapMb, { value: 3000, via: 'environment', source: HEAP_MB_ENV });
    for (const bad of ['lots', '12.5', '10', '']) {
      process.env[HEAP_MB_ENV] = bad;
      assert.equal(resolveServiceSettings(scratch).heapMb.via, 'config', `the environment value ${JSON.stringify(bad)} is passed over`);
    }
    delete process.env[HEAP_MB_ENV];
    for (const bad of [10, 2048.5, '4096', true]) {
      config({ heapMb: bad });
      assert.throws(() => resolveServiceSettings(scratch), (e: Error) => e.message.includes(path) && e.message.includes('"heapMb"'), JSON.stringify(bad));
    }
  });

  test('the spawn: the flag is in both branches of spawnService, built from the setting', () => {
    const source = readFileSync(join(import.meta.dirname, '..', '..', 'service', 'serviceClient.ts'), 'utf8');
    assert.match(source, /--max-old-space-size=\$\{resolveServiceSettings\(\)\.heapMb\.value\}/);
    assert.match(source, /spawn\(tsxBin, \[heapFlag, serviceEntry\]/, 'the source branch');
    assert.match(source, /spawn\(process\.execPath, \[heapFlag, bundlePath, '--__service'\]/, 'the built branch');
  });
});
