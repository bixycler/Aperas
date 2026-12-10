// Run with `commit` before a commit and when `init`, the service's no-graph answers or the way a command starts a process change: the test files that start the most `aperas` processes
// (`commands/init`, `service/noGraph`, `migrate/command`), each over ten seconds in its file, and `service/perfLog`, which starts two scratch services and which `service` has no room for in its budget. `commit` runs without them, `npm run verify:processes` runs them alone, and a bare `npm run verify` runs `commit` and then this suite, each against its own budget; together they are the former `commit` set.
// It has a budget of 30 s wall at concurrency 2, declared below.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../service/noGraph.test.ts',
  '../commands/init.test.ts',
  '../migrate/command.test.ts',
  '../service/perfLog.test.ts',
], 30);
