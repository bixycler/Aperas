// The client (`monorepo/packages/client`, a Rust binary): `cargo build` and `cargo test` of the crate, and the binary run against a real scratch service for a few verbs and compared with the Node CLI on the same state (`live`), with the six verbs that run on Node and the version.
// Skipped on a machine with no cargo, where the build of the client is left out. The first build of the crate fetches its one crate, so it needs the network once.
// A bare `npm run verify` runs it after `caches`; `npm run verify -- --suite client` runs it alone. It has a budget of 60 s wall at concurrency 2, declared below.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../client/cargo.test.ts',
  '../client/live.test.ts',
], 60);
