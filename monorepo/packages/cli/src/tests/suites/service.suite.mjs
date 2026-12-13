// Run when the start, the stop, the restart or the settings of the service change: the test files of `service/` that start, stop and restart services of their own on scratch roots and look at the lifecycle, the port,
// the handshake, the grace window, the handoff between projects and the settings. The files that look at the status, the locks and the start (`mirrorLock`, `status`, `statusLock`, `startupSweep`,
// `storedShape`, `startWait`) are in `servicestate`. The files of `service/` that send operations to a running service and check the answers (`ops`, `flush`, `refusal`, `refusalLength`,
// `refusedLeavesNothing`, `noGraph`, `splitCharacter`, `splitRequest`) stay in `commit`. It has a budget of 29 s wall at concurrency 2, declared below; the slowest files come first so that the two lanes end together.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../service/legacyLayout.test.ts',
  '../service/scratchNet.test.ts',
  '../service/handshake.test.ts',
  '../service/busy.test.ts',
  '../service/port.test.ts',
  '../service/lifecycle.test.ts',
  '../service/severalMirrors.test.ts',
  '../service/projectHandoff.test.ts',
  '../service/graceWindow.test.ts',
  '../service/settings.test.ts',
  '../service/socketModes.test.ts',
], 29);
