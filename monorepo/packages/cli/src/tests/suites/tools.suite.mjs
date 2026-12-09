// Run when the runner (`run.mjs`), `support/suite.mjs`, `support/reporter.mjs` or a suite file changes: the runner's own test, whose cases start the runner as a process.
// The rehearsal and the smoke list of the cutover are in the `cutover` suite and the tests of the differential run (`scripts/differential/`) are in the `differential` suite.
// It also holds the built copy of the service (`shell/builtRefresh.test.ts`: the refresh, its failures and the shim; `service/builtService.test.ts`: a service started from a bundle, a refresh over it, and the agreement of a bundle service and a source service), which make a bundle.
// It has a budget of 30 s wall at concurrency 2, declared below.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../service/builtService.test.ts',
  '../runner/runner.test.ts',
  '../shell/builtRefresh.test.ts',
], 30);
