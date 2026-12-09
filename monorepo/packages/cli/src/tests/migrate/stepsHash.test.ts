// The hand rule of `STORED_SHAPE` (planning/core.md, piece 3 of Batch 19), as `PROTOCOL` has one for the wire: the files of the migration steps are hashed, and the hash must be the one recorded for the number the code stores. A change to a step
// that alters what a migrated mirror holds needs the number raised and the new hash recorded under it, in the same change, so that a mirror migrated by the older steps is not taken for one migrated by the newer. A change that does not alter what is stored
// (a message, a comment) records the new hash under the same number. The test fails until one of the two is done, and says which.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORED_SHAPE } from '@aperas/core/storedShape';

const CORE = join(import.meta.dirname, '..', '..', '..', '..', 'core', 'src');
/** The files whose behavior is the stored shape: the steps themselves and the conversion of a link to the stored form. */
const STEP_FILES = ['shell/migrate/steps.ts', 'linkConvert.ts'];

/** The hash recorded for each stored shape: 2 is the shape that `aperas migrate` of 0.4.0 leaves (shape 1 was the one before the descriptions of artifacts and folders were converted, and its steps are not kept). */
const RECORDED: Readonly<Record<number, string>> = {
  2: 'ae89bcd82f7cef58',
};

function stepsHash(): string {
  const hash = createHash('sha256');
  for (const file of STEP_FILES) hash.update(`${file}\n${readFileSync(join(CORE, file), 'utf-8').replace(/\r\n/g, '\n')}\n`);
  return hash.digest('hex').slice(0, 16);
}

test('the migration steps are the ones recorded for the stored shape the code stores', () => {
  const recorded = RECORDED[STORED_SHAPE];
  assert.ok(recorded !== undefined, `STORED_SHAPE is ${STORED_SHAPE} and no hash of the steps is recorded for it: add ${STORED_SHAPE}: '${stepsHash()}' to RECORDED`);
  assert.equal(stepsHash(), recorded, `the files of the migration steps (${STEP_FILES.join(', ')}) changed and STORED_SHAPE is still ${STORED_SHAPE}: if the change alters what a migrated mirror holds, raise STORED_SHAPE in core/src/storedShape.ts, add a step for the old shape and record '${stepsHash()}' under the new number; if it does not, record '${stepsHash()}' under ${STORED_SHAPE}`);
});

test('every recorded shape is a shape the code has had: none above the current one', () => {
  assert.deepEqual(Object.keys(RECORDED).map(Number).filter((n) => n > STORED_SHAPE), []);
});
