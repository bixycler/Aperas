// The accepted differences between the client and the Node CLI, each a pair: what the Node CLI says and what the client says for one call, on one state of a scratch service, with the reason the difference is accepted (`ACCEPTED` below).
// Every other call is compared byte for byte (`writesLive`, `editsLive`, `filesLive`, `filesLiveBareDefault`, `ingestLive`), and the pairs of an error of the file system that `project` reports are in `filesLive` (they need its files). A pair is only for a difference that was decided: a new
// difference is a failure of the comparison until it is a pair here with its reason. The files a call leaves and what the graph says after it are still compared.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, rmSync } from 'node:fs';
import { buildClientBinary, cargoTools, installClient, liveHarness, type Accepted } from '../support/liveCompare.ts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';

const { hasCargo } = await cargoTools();

interface Pair { name: string; verb: string; args: string[]; accepted: Accepted }

const DEPTH_ZERO = /^aperas:\/\/tree\/cmd_demo\nFolderNode:\S+  \[FolderNode\]  cmd_demo\n│ …\n$/;
const DEPTH_ONE = /^(?![\s\S]*# Alpha)[\s\S]*alpha\.md/;
const DEPTH_FULL = /alpha\.md\n│ │ [^\n]*# Alpha/;
const OWN_SENTENCE = "the client refuses with the sentence of the service's own check of the field, where Node refuses with its own";
export const ACCEPTED: Pair[] = [
  {
    name: '`tree --format xml` is refused with the service\'s sentence', verb: 'tree', args: ['cmd_demo', '--format', 'xml'],
    accepted: {
      node: { status: 1, stdout: '', stderr: "[aperas] Failed: '--format' must be 'text' or 'render-tree', got 'xml'.\n" },
      client: { status: 1, stdout: '', stderr: '[aperas] Failed: The field "format" of tree must be one of "text", "render-tree".\n' },
      reason: OWN_SENTENCE,
    },
  },
  {
    name: '`--depth 0x1` is read as a decimal', verb: 'tree', args: ['cmd_demo', '--depth', '0x1'],
    accepted: { node: { status: 0, stdout: DEPTH_ONE }, client: { status: 0, stdout: DEPTH_FULL }, reason: 'the client reads a depth as a decimal number and a text that is not one as none; JavaScript reads `0x1` as 1' },
  },
  {
    name: 'an empty `--depth` is read as a decimal', verb: 'tree', args: ['cmd_demo', '--depth', ''],
    accepted: { node: { status: 0, stdout: DEPTH_ZERO }, client: { status: 0, stdout: DEPTH_FULL }, reason: 'the client reads a depth as a decimal number and a text that is not one as none; JavaScript reads an empty text as 0' },
  },
  {
    name: '`--depth Infinity` is read as a decimal', verb: 'tree', args: ['cmd_demo', '--depth', 'Infinity'],
    accepted: { node: { status: 0, stdout: DEPTH_ZERO }, client: { status: 0, stdout: DEPTH_FULL }, reason: 'the client reads a depth as a decimal number and a text that is not one as none; JavaScript reads `Infinity` as a number' },
  },
];

describe('the accepted differences between the client and the Node CLI, each a pair with its reason', { skip: !hasCargo() && 'no cargo on this machine' }, () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let c: Corpus;
  let roots: string[] = [];
  let installed: { dir: string; binary: string };
  const normal = (text: string): string => {
    let out = text;
    for (const root of roots) out = out.split(root).join('<root>');
    return out.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>');
  };
  const fill = (text: string): string => text.replace(/\$([A-Za-z]+)/g, (_, key: string) => (c as unknown as Record<string, string>)[key] ?? key);
  const live = liveHarness({ root: () => fx.root, binary: () => installed.binary, normal, fill });

  before(async () => {
    await buildClientBinary();
    installed = installClient();
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    dumpMirror(fx);
    roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
    live.open();
    iso = await isolateService(fx);
    await startService(iso);
  });
  after(async () => {
    live.close();
    rmSync(installed.dir, { recursive: true, force: true });
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  for (const pair of ACCEPTED) {
    test(`${pair.name}: ${pair.accepted.reason}`, () => live.compare(pair.name, pair.verb, pair.args, { accepted: pair.accepted }));
  }
  // an unknown graph is not a difference: both CLIs print the service's sentence
  test('an unknown `--graph` is refused with the same sentence by both', () => live.compare('unknown graph', 'tree', ['cmd_demo', '--graph', 'nothing.here'], { mustRefuse: true, stderrHas: /nothing\.here/ }));
  test('every pair has a reason', () => {
    for (const pair of ACCEPTED) assert.ok(pair.accepted.reason.length > 20, pair.name);
  });
});
