// The warm-up of the service (planning/core.md, the write profile, item 6; `service/warmUp.ts`): the write path runs on a throwaway store and it finishes with no error, as many times as it is asked; the project's own graph is not
// read or written by it (it has no handle of it), and a warm-up of no round does nothing.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { warmUp, WARM_UP_ROUNDS } from '../../service/warmUp';

describe('the warm-up of the write path', () => {
  test('a round runs the insert, the updates and the check of a write with no error', () => {
    const result = warmUp(1);
    assert.equal(result.error, undefined);
    assert.ok(result.ms > 0);
  });

  test('the rounds of the service run through, and none is asked for none is run', () => {
    assert.ok(WARM_UP_ROUNDS >= 2);
    assert.equal(warmUp(WARM_UP_ROUNDS).error, undefined);
    assert.equal(warmUp(0).error, undefined);
  });
});
