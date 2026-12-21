// A move of a block to another graph through the real service, killed between the two mirror writes of its flush (`APERAS_TEST_CRASH_AT`, `core/src/shell/atomicWrite.ts`), and a flush that the graph which receives the
// record refuses (design/core.md, "A move across graphs"; the issue "no automated test of the flush order of a move"):
//   - a flush writes the graph that receives the record before the graph that gives it: killed after the receiver's file of blocks is renamed, the record stands in both files and in neither never;
//   - the next start refuses that mirror (an id carried by two documents) and names the id, `--start-anyway` keeps the receiver's copy, the dropped copy is in a side file beside the source's file, and the flush that
//     follows leaves the record in one file, the receiver's, with one copy of it on every start after;
//   - killed after the receiver's file of containers only (the new host is an artifact), the receiver lists an id that it holds no record of: the start drops the entry with a warning, the move is rolled back, and the
//     flush that follows writes the receiver again, so that the warning does not return at the next start;
//   - when the receiver cannot be written (its file changed on disk since the service read it) the flush is refused and the source's file is not written, so the record is still there.
// Only a kill of the process is proved here, not a cut of power. The service is the real one, in the scratch directory of `support/serviceHarness.ts`.
import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newDb } from '@aperas/core/shell/db';
import { isolateService, leftoverProcesses, serviceLog, startService, stopScratchServices, type ServiceIsolation } from '../support/serviceHarness.ts';
import { MAIN_ID, NOTES_ID, makeTwoMirrors, type TwoMirrors } from '../support/severalMirrors.ts';
import { request } from '../../service/serviceClient';
import { getLockPath, isProcessAlive, readLock } from '../../service/serviceLock';
import { treeLines, type TreeResult } from '../../kgTree';

describe('a move across graphs and its flush', () => {
  let tm: TwoMirrors | undefined;
  let iso: ServiceIsolation<TwoMirrors> | undefined;
  let saved: string | undefined;
  const blockFile = (dir: string): string => join(dir, 'BlockNode.jsonld');
  const idsIn = (path: string): string[] => [...readFileSync(path, 'utf-8').matchAll(/^ {4}"@id": "([^"]+)"/gm)].map((m) => m[1]!);
  const sideFiles = (dir: string): string[] => readdirSync(dir).filter((n) => /^BlockNode\.jsonld\.rejected-.+\.json$/.test(n));
  /** The place of the file of the blocks among the files of the receiving graph, as the number the crash hook counts files by. */
  const placeOfBlocks = (): number => newDb([{ graph: MAIN_ID, directory: 'Apeiron' }, { graph: NOTES_ID, directory: 'Notes/Apeiron' }]).mapping.filter((m) => m.graph === NOTES_ID).findIndex((m) => m.file.endsWith('BlockNode.jsonld')) + 1;

  const begin = async (): Promise<{ tm: TwoMirrors; iso: ServiceIsolation<TwoMirrors> }> => {
    tm = makeTwoMirrors();
    // The two mirrors hold the same small tree, so the paths of the paragraphs are the same; the one that moves gets a title of its own, as a slug path of the target must be free.
    const text = readFileSync(blockFile(tm.mainApeiron), 'utf-8');
    assert.ok(text.includes('"title": "Hello"'));
    writeFileSync(blockFile(tm.mainApeiron), text.replace('"title": "Hello"', '"title": "Moved"'));
    saved = process.env.APERAS_CWD;
    process.env.APERAS_CWD = tm.root;
    iso = await isolateService(tm);
    return { tm, iso };
  };
  afterEach(async () => {
    delete process.env.APERAS_TEST_CRASH_AT;
    try { if (iso !== undefined) await stopScratchServices(iso); } finally {
      try { if (iso !== undefined) assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally {
        if (saved === undefined) delete process.env.APERAS_CWD; else process.env.APERAS_CWD = saved;
        tm?.cleanup();
        tm = undefined; iso = undefined;
      }
    }
  });

  test('killed after the receiver is written: the record is in both files, the start refuses, --start-anyway keeps the receiver\'s copy and the flush leaves one', async () => {
    const { tm, iso } = await begin();
    const moved = tm.main.paragraph;
    assert.ok(idsIn(blockFile(tm.mainApeiron)).includes(moved) && !idsIn(blockFile(tm.notesApeiron)).includes(moved));
    process.env.APERAS_TEST_CRASH_AT = `after-rename:${placeOfBlocks()}`;
    const pid = await startService(iso);
    await request({ op: 'insert', path: moved, after: tm.notes.paragraph, flush: false, reload: false });
    request({ op: 'flush', clobber: false }).catch(() => undefined); // the client never settles a request whose socket closes with no answer
    for (let i = 0; i < 250 && isProcessAlive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(isProcessAlive(pid), false, 'the service is gone');
    delete process.env.APERAS_TEST_CRASH_AT;

    assert.ok(idsIn(blockFile(tm.notesApeiron)).includes(moved), 'the receiver was written first: the record is in its file');
    assert.ok(idsIn(blockFile(tm.mainApeiron)).includes(moved), 'the source was not written: the record is still in its file');
    await stopScratchServices(iso).catch(() => []);
    if (readLock() !== null) rmSync(getLockPath(), { force: true });

    // The start without the option refuses, naming the id.
    const from = serviceLog(iso).length;
    await assert.rejects(startService(iso), (e: unknown) => e instanceof Error && /REFUSING TO START/.test(e.message) && e.message.includes(moved) && e.message.includes('--start-anyway'));
    assert.ok(serviceLog(iso).slice(from).some((l) => l.includes(moved)), 'the log names the id');
    assert.equal(existsSync(getLockPath()), false, 'no lock is left');

    // The start with the option keeps the receiver's copy: the block is in memory, under its new place, and the dropped copy is in a side file beside the source's file.
    await startService(iso, { startAnyway: true });
    const shown = treeLines(await request<TreeResult>({ op: 'tree', pathArg: tm.notes.artifact, noHolders: false, showTombstoned: false, reload: false })).join('\n');
    assert.ok(shown.includes(moved), 'the moved block is in the graph, under the receiver\'s artifact');
    const sides = sideFiles(tm.mainApeiron);
    assert.equal(sides.length, 1, `one side file beside the source's file: ${sides.join(', ')}`);
    assert.deepEqual((JSON.parse(readFileSync(join(tm.mainApeiron, sides[0]!), 'utf-8')) as Array<{ '@id': string }>).map((d) => d['@id']), [moved], 'the side file holds the dropped copy and nothing else');
    assert.ok(serviceLog(iso).some((l) => l.includes('START-ANYWAY') && l.includes(moved)), 'the log says the parent rule settled it');

    // The flush leaves one copy, the receiver's.
    await request({ op: 'flush', clobber: false });
    assert.equal(idsIn(blockFile(tm.mainApeiron)).includes(moved), false, 'the source\'s file no longer holds it');
    assert.equal(idsIn(blockFile(tm.notesApeiron)).filter((id) => id === moved).length, 1, 'the receiver\'s file holds it once');
    await stopScratchServices(iso);
    if (readLock() !== null) rmSync(getLockPath(), { force: true });

    // Every start after is clean: no option, no refusal.
    await startService(iso);
    const again = treeLines(await request<TreeResult>({ op: 'tree', pathArg: tm.notes.artifact, noHolders: false, showTombstoned: false, reload: false })).join('\n');
    assert.ok(again.includes(moved));
  });

  test('killed after the receiver\'s file of containers only: the entry is dropped with a warning, the next flush clears it, and the next start does not warn', async () => {
    const { tm, iso } = await begin();
    const moved = tm.main.paragraph;
    const containers = join(tm.notesApeiron, 'ArtifactNode.jsonld');
    process.env.APERAS_TEST_CRASH_AT = 'after-rename:1'; // the file of the artifacts is the first file of the receiver
    const pid = await startService(iso);
    await request({ op: 'insert', path: moved, after: tm.notes.heading, flush: false, reload: false }); // the new host is the artifact
    request({ op: 'flush', clobber: false }).catch(() => undefined);
    for (let i = 0; i < 250 && isProcessAlive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(isProcessAlive(pid), false, 'the service is gone');
    delete process.env.APERAS_TEST_CRASH_AT;
    assert.ok(readFileSync(containers, 'utf-8').includes(moved), 'the receiver\'s artifact lists the id');
    assert.equal(idsIn(blockFile(tm.notesApeiron)).includes(moved), false, 'and holds no record of it');
    assert.ok(idsIn(blockFile(tm.mainApeiron)).includes(moved), 'the source still holds the record');
    await stopScratchServices(iso).catch(() => []);
    if (readLock() !== null) rmSync(getLockPath(), { force: true });

    // The first start loads without the option, drops the entry with a warning, and leaves the id where it was.
    const from = serviceLog(iso).length;
    await startService(iso);
    const first = serviceLog(iso).slice(from).filter((l) => l.includes(moved) && l.includes('the entry is dropped'));
    assert.equal(first.length, 1, 'one warning at the first start');
    assert.ok(treeLines(await request<TreeResult>({ op: 'tree', pathArg: tm.main.artifact, noHolders: false, showTombstoned: false, reload: false })).join('\n').includes(moved), 'the move is rolled back: the block is under the source\'s artifact');
    // The load marked the receiver as changed: a flush with no write of the user's writes its files, and the entry is gone.
    await request({ op: 'flush', clobber: false });
    assert.equal(readFileSync(containers, 'utf-8').includes(moved), false, 'the flush wrote the receiver\'s file again, without the entry');
    await stopScratchServices(iso);
    if (readLock() !== null) rmSync(getLockPath(), { force: true });

    // The second start has nothing to warn of.
    const next = serviceLog(iso).length;
    await startService(iso);
    assert.deepEqual(serviceLog(iso).slice(next).filter((l) => l.includes(moved)), [], 'no line of the second start names the id');
  });

  test('a receiver that cannot be written refuses the flush and the source\'s file is not written', async () => {
    const { tm, iso } = await begin();
    const moved = tm.main.paragraph;
    await startService(iso);
    const mainBefore = readFileSync(blockFile(tm.mainApeiron), 'utf-8');
    await request({ op: 'insert', path: moved, after: tm.notes.paragraph, flush: false, reload: false });
    // An external write to the receiver's file after the service read it (a pull, a hand-edit): its flush is refused as a divergence.
    writeFileSync(blockFile(tm.notesApeiron), `${readFileSync(blockFile(tm.notesApeiron), 'utf-8')}\n`);
    await assert.rejects(request({ op: 'flush', clobber: false }), /changed on disk since this service last read it/);
    assert.equal(readFileSync(blockFile(tm.mainApeiron), 'utf-8'), mainBefore, 'the source\'s file is as it was: the record is still there');
    assert.ok(idsIn(blockFile(tm.mainApeiron)).includes(moved));
    assert.equal(idsIn(blockFile(tm.notesApeiron)).includes(moved), false, 'and the receiver did not get it');
    await request({ op: 'reload', discard: true }); // the disk's state is kept over the pending move, so that the service stops clean
  });
});
