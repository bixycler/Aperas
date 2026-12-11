// Run when the status, the locks or the start of the service change: the test files of `service/` that start services on scratch roots and look at what the service reports and refuses at its start (its status,
// its lock and mirror lock, the sweep at its start, the stored shape of the mirror, the wait for a start). The other files that start services of their own are in `service`. It has a budget of 26 s wall
// at concurrency 2, declared below; the slowest files come first so that the two lanes end together.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../service/mirrorLock.test.ts',
  '../service/status.test.ts',
  '../service/startWait.test.ts',
  '../service/startupSweep.test.ts',
  '../service/statusLock.test.ts',
  '../service/storedShape.test.ts',
], 26);
