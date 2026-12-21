// Run when the caches or the search option of the service change: the service-level tests that start services of their own and look at what the service loads, keeps and writes besides the graph: the structural test of the search
// option (a service started with `off` loads no search module and adds no timer, queue or schema field), and later the tests of the link caches and the durable writes. The pure tests of those stay in `commit`. It has a budget of
// 25 s wall at concurrency 2, declared below.
import { defineSuite } from '../support/suite.mjs';

export default defineSuite(import.meta.url, [
  '../caches/searchOff.test.ts',
  '../caches/linkStatus.test.ts',
  '../caches/crashFlush.test.ts',
  '../caches/crashMove.test.ts',
], 25);
