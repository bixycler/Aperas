// The hand rule of `LINK_STATUS_CODE_VERSION` (planning/packaging.md, "Link status"), as `STORED_SHAPE` has one in `migrate/stepsHash.test.ts`: the files that decide what a link is, how a code resolves and what the sweep finds are hashed,
// and the hash must be the one recorded for the number the code carries. A change to one of them that can change what the sweep finds needs the number raised in `core/src/shell/linkStatus.ts` and the new hash recorded under it, in the
// same change, so that a status cache made by the older code is not taken for the newer's. A change that cannot (a message, a comment) records the new hash under the same number. The test fails until one of the two is done, and says which.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LINK_STATUS_CODE_VERSION } from '@aperas/core/shell/linkStatus';

const CORE = join(import.meta.dirname, '..', '..', '..', '..', 'core', 'src');
/** The files whose behavior is what a link is (the parser), how a code resolves (the resolvers and the lookups they use), what the sweep finds of a node, and how the status keeps it. */
const CHECK_FILES = ['astParser.ts', 'shell/linkIntegrity.ts', 'shell/linkStatus.ts', 'shell/artifacts.ts', 'shell/resolve.ts', 'shell/resolveCreate.ts', 'shell/address.ts'];

/** The hash recorded for each version of the check. */
const RECORDED: Readonly<Record<number, string>> = {
  1: 'f0576fb4f4758015',
  2: '7e6155e9652743d6',
};

function checkHash(): string {
  const hash = createHash('sha256');
  for (const file of CHECK_FILES) hash.update(`${file}\n${readFileSync(join(CORE, file), 'utf-8').replace(/\r\n/g, '\n')}\n`);
  return hash.digest('hex').slice(0, 16);
}

test('the files that decide what a link is and how it resolves are the ones recorded for the version of the check', () => {
  const recorded = RECORDED[LINK_STATUS_CODE_VERSION];
  assert.ok(recorded !== undefined, `LINK_STATUS_CODE_VERSION is ${LINK_STATUS_CODE_VERSION} and no hash of the files is recorded for it: add ${LINK_STATUS_CODE_VERSION}: '${checkHash()}' to RECORDED`);
  assert.equal(checkHash(), recorded, `the files of the check (${CHECK_FILES.join(', ')}) changed and LINK_STATUS_CODE_VERSION is still ${LINK_STATUS_CODE_VERSION}: if the change can alter what the sweep finds, raise LINK_STATUS_CODE_VERSION in core/src/shell/linkStatus.ts and record '${checkHash()}' under the new number; if it cannot, record '${checkHash()}' under ${LINK_STATUS_CODE_VERSION}`);
});

test('every recorded version is one the code has had: none above the current one', () => {
  assert.deepEqual(Object.keys(RECORDED).map(Number).filter((n) => n > LINK_STATUS_CODE_VERSION), []);
});
