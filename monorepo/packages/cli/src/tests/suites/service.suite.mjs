// Run when the service, the lock, the settings or the handshake change: the test files of `service/` that start, stop and restart services of their own on scratch roots and look at the service itself, its lock and mirror lock,
// its settings, its handshake, its status and the sweep at its start. The files of `service/` that send operations to a running service and check the answers (`ops`, `flush`, `refusal`, `refusalLength`,
// `refusedLeavesNothing`, `noGraph`, `splitCharacter`, `splitRequest`) stay in `commit`. It has a budget of 40 s wall at concurrency 2, declared below; the slowest files come first so that the two lanes end together.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../service/legacyLayout.test.ts',
  '../service/busy.test.ts',
  '../service/status.test.ts',
  '../service/statusLock.test.ts',
  '../service/mirrorLock.test.ts',
  '../service/startupSweep.test.ts',
  '../service/handshake.test.ts',
  '../service/storedShape.test.ts',
  '../service/startWait.test.ts',
  '../service/port.test.ts',
  '../service/lifecycle.test.ts',
  '../service/scratchNet.test.ts',
  '../service/settings.test.ts',
  '../service/projectHandoff.test.ts',
  '../service/severalMirrors.test.ts',
], 40);
