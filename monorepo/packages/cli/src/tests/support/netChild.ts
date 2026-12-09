// A test process for `service/scratchNet.test.ts`: starts a scratch service through the harness, prints `READY <scratch root> <pid>`, and then ends the way its argument says: `throw` (an uncaught error, what a failing case of a test comes to), or `wait` (until it is signalled
// from outside). Not a test itself.
import { makeFixtureStore } from './fixture.ts';
import { isolateService, startService } from './serviceHarness.ts';

const mode = process.argv[2];
const fx = makeFixtureStore('net_demo');
const iso = await isolateService(fx);
const pid = await startService(iso);
console.log(`READY ${fx.root} ${pid}`);
if (mode === 'throw') throw new Error('the case failed');
setInterval(() => {}, 1000);
