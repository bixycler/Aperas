// The comparison of the client (`monorepo/packages/client`, the Rust binary `aperas`) with the Node CLI, byte for byte: each case runs both on one state of a scratch service, the state being put back between the two runs (`support/liveCompare.ts`), and
// standard output, standard error, the exit status, the files a verb leaves and what the graph says after it must be equal. The write verbs (`insert`, `update`, `remove`, `revive`, `retype`, `fold`, `zoom`, `profile`), `project` and the questions of `project`,
// `track` and `ingest` are here, and the accepted differences (`equivalent.test.ts`), each a pair of what each CLI says with the reason it is accepted. `npm run verify` does not run it; `npm run verify -- --suite compare` does.
// Each file is skipped on a machine with no cargo. It has a budget of 120 s wall at concurrency 2, declared below.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../compare/writesLive.test.ts',
  '../compare/accepted.test.ts',
  '../compare/editsLive.test.ts',
  '../compare/filesLive.test.ts',
  '../compare/filesLiveBareDefault.test.ts',
  '../compare/ingestLive.test.ts',
], 120);
