// The release packages (`packRelease.mjs`): packed into tarballs, installed into scratch prefixes and run. It builds the client and the payload (with the webapp) and runs `npm install -g` three times,
// so it is outside a bare `npm run verify`; run it with `npm run verify -- --suite release` when the packaging, the launcher, the postinstall or the client's lookup of the bundle changes. The `demand` suite includes it.
// It has a budget of 90 s wall at concurrency 2, declared below.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../release/package.test.ts',
], 90);
