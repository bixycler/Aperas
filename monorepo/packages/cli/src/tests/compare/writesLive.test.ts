// The client's three writes with notes (`remove`, `revive`, `retype`) against the Node CLI, both run live on the same state of a scratch service, in the cases of Node's own tests (`commands/remove.test.ts`, `commands/revive.test.ts`,
// `commands/reviveLinks.test.ts`, `linking/edits.test.ts`, `service/cliText.test.ts`): the arguments and the flags, the refusals, the usage lines, the notes a write carries and the lines a result makes.
//
// How a case is run on one state, twice, is `support/liveCompare.ts`'s. The paths of the scratch directory and the times are replaced, as `cliText.test.ts` does; ids need no replacing, since both runs see one state.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, rmSync } from 'node:fs';
import { wrap, type BlockNode } from '@aperas/core/shell/node';
import { runRemove } from '../../kgRemove';
import { runInsertText } from '../support/cliText.ts';
import { buildClientBinary, cargoTools, installClient, liveHarness, type LiveCase } from '../support/liveCompare.ts';
import { makeFixtureStore, type FixtureStore } from '../support/fixture.ts';
import { buildCorpus, ingestThreadDocument, type Corpus } from '../support/commandsCorpus.ts';
import { dumpMirror, isolateService, leftoverProcesses, startService, stopService, type ServiceIsolation } from '../support/serviceHarness.ts';

const { hasCargo } = await cargoTools();
const THREAD_CAP = 3;

describe('remove, revive and retype: the client and the Node CLI, run live on one state', { skip: !hasCargo() && 'no cargo on this machine' }, () => {
  let fx: FixtureStore;
  let iso: ServiceIsolation;
  let c: Corpus;
  let roots: string[] = [];
  /** The ids the last insert printed, in order: `$createdA` and `$createdB` in an argument are its first and second. */
  let created: string[] = [];
  /** Two removed blocks whose links cannot be made again, which only the engine can make (the CLI refuses such a link): a link that repeats its fragment, and a link to a node that is gone. */
  const extra: Record<string, string> = {};

  const normal = (text: string): string => {
    let out = text;
    for (const root of roots) out = out.split(root).join('<root>');
    return out.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>');
  };
  const remember = (stdout: string): void => {
    const ids = [...stdout.matchAll(/^aperas:\/\/id\/(BlockNode:[0-9A-Z]{13})  /gm)].map((m) => m[1]!);
    if (ids.length > 0) created = ids;
  };
  const fill = (text: string): string => text.replace(/\$([A-Za-z]+)/g, (_, key: string) => {
    if (key === 'createdA' || key === 'createdB') {
      const made = created[key === 'createdA' ? 0 : 1];
      if (made === undefined) throw new Error(`no insert has made ${key} yet`);
      return made;
    }
    const bare = /^code([A-Z].*)$/.exec(key);
    const name = bare ? `${bare[1]![0]!.toLowerCase()}${bare[1]!.slice(1)}` : key;
    const id = extra[name] ?? (c as unknown as Record<string, string>)[name];
    if (id === undefined) throw new Error(`the corpus has no '${key}'`);
    return bare ? id.split(':')[1]! : id;
  });

  let installed: { dir: string; binary: string };
  const live = liveHarness({ root: () => fx.root, binary: () => installed.binary, normal, fill, remember });
  const setup = live.setup;

  const check = (name: string, verb: string, args: string[], options: LiveCase = {}): void => {
    test(name, () => live.compare(name, verb, args, options));
  };

  before(async () => {
    await buildClientBinary();
    installed = installClient();
    fx = makeFixtureStore('cmd_demo');
    c = buildCorpus(fx);
    ingestThreadDocument(fx, 't.md', '# T\n\n- a\n- b\n- c\n');
    const made = (lines: string[]): string => lines[0]!.split('  ')[0]!.replace('aperas://id/', '');
    const repeat = made(runInsertText(fx.store, { path: c.dup, markdown: 'Plain text.\n' }).lines);
    (wrap(fx.store, repeat) as unknown as BlockNode).text = `Copied [back](aperas://id/${c.betaSec}#id/${c.betaSec}) here.`;
    runRemove(fx.store, { path: repeat });
    const target = made(runInsertText(fx.store, { path: c.dup, markdown: 'Target to be gone.\n' }).lines);
    const gone = made(runInsertText(fx.store, { path: c.dup, markdown: `Points at [it](aperas://id/${target}).\n` }).lines);
    runRemove(fx.store, { path: gone });
    fx.store.write.removeNode(fx.store.defaultGraph, target);
    extra.repeatBlock = repeat;
    extra.goneLinkBlock = gone;
    dumpMirror(fx);
    roots = [...new Set([fx.root, realpathSync(fx.root)])].sort((a, b) => b.length - a.length);
    live.open();
    iso = await isolateService(fx, { threadSizeCap: THREAD_CAP });
    await startService(iso);
  });
  after(async () => {
    live.close();
    rmSync(installed.dir, { recursive: true, force: true });
    try { await stopService(iso); } finally {
      try { assert.deepEqual(leftoverProcesses(iso), [], 'no process of the test service is left'); } finally { fx.cleanup(); }
    }
  });

  // remove (commands/remove.test.ts)
  check('remove a block by its deep path', 'remove', ['cmd_demo/alpha.md/Alpha'], { mustSucceed: true, stdoutHas: /^\[aperas remove\] Tombstoned 'cmd_demo\/alpha.md\/Alpha' \(BlockNode:/ });
  check('remove by a bare node code', 'remove', ['$codeBetaOther'], { mustSucceed: true });
  check('remove by a full id', 'remove', ['$betaOther'], { mustSucceed: true });
  check('remove with a base', 'remove', ['--base', 'cmd_demo/beta.md', 'Beta/Beta Section'], { mustSucceed: true });
  check('remove with the base after the path', 'remove', ['Beta/Beta Section', '--base', 'cmd_demo/beta.md'], { mustSucceed: true });
  check('remove by an aperas id link', 'remove', ['aperas://id/$itemOne'], { mustSucceed: true });
  check('remove and flush', 'remove', ['cmd_demo/dup.md/Dup/Item-Two', '--flush'], { mustSucceed: true });
  check('remove and reload first', 'remove', ['--reload', 'cmd_demo/dup.md/Dup/Item-Two'], { mustSucceed: true });
  check('remove, reload and flush, the flags between the arguments', 'remove', ['--base', 'cmd_demo/dup.md', '--flush', 'Dup/Item-One', '--reload'], { mustSucceed: true });
  check('remove an artifact', 'remove', ['cmd_demo/gamma.md'], { mustSucceed: true });
  check('remove a folder', 'remove', ['cmd_demo'], { mustSucceed: true });
  check('remove an artifact and then its block is refused', 'remove', ['$gamma'], { prep: async () => { await setup('remove', ['$gammaArt']); } });
  check('remove the root of the artifacts is refused', 'remove', ['.'], { mustRefuse: true, stderrHas: /Refusing to remove the artifacts root/ });
  check('remove a path that resolves to nothing is refused', 'remove', ['cmd_demo/alpha.md/Alpha/Nothing'], { mustRefuse: true, stderrHas: /isn't a tracked artifact/ });
  check('remove a path of an artifact that is not there is refused', 'remove', ['cmd_demo/nowhere.md'], { mustRefuse: true });
  check('remove a link is refused', 'remove', ['$alphaLinkToBeta'], { mustRefuse: true, stderrHas: /doesn't resolve to a removable node/ });
  check('remove with a base that is nothing is refused', 'remove', ['--base', 'cmd_demo/nowhere.md', 'X'], { mustRefuse: true });
  check('remove with no path prints the usage', 'remove', [], { mustRefuse: true, stderrHas: /^Usage: aperas remove/ });
  check('remove with only flags prints the usage', 'remove', ['--base', 'cmd_demo/beta.md', '--flush', '--reload'], { mustRefuse: true });
  check('remove with an empty path prints the usage', 'remove', [''], { mustRefuse: true });
  check('remove with a base and no value prints the usage', 'remove', ['--base'], { mustRefuse: true });
  check('remove in a thread over its cap carries the note', 'remove', ['.threads/t.md/Four'], {
    prep: async () => { await setup('insert', ['.threads/t.md'], '# Four\n'); },
    mustSucceed: true,
    stderrHas: /THREAD SIZE/,
  });
  check('remove twice', 'remove', ['$itemTwo'], { prep: async () => { await setup('remove', ['$itemTwo']); } });

  // revive (commands/revive.test.ts, commands/reviveLinks.test.ts)
  check('revive a removed block to the end of its container', 'revive', ['$itemOne'], { prep: async () => { await setup('remove', ['$itemOne']); }, mustSucceed: true, stdoutHas: /^\[aperas revive\] Revived '/ });
  check('revive by an aperas id link', 'revive', ['aperas://id/$itemTwo'], { prep: async () => { await setup('remove', ['$itemTwo']); }, mustSucceed: true });
  check('revive by the bare node code', 'revive', ['$codeBetaSec'], { prep: async () => { await setup('remove', ['$betaSec']); }, mustSucceed: true });
  check('revive after a sibling', 'revive', ['$itemTwo', '--after', '$itemOne'], { prep: async () => { await setup('remove', ['$itemTwo']); }, mustSucceed: true });
  check('revive after a block of another container', 'revive', ['$itemOne', '--after', '$betaOther'], { prep: async () => { await setup('remove', ['$itemOne']); }, mustSucceed: true });
  check('revive with a base, the flags in front', 'revive', ['--flush', '--reload', '--base', 'cmd_demo/dup.md', 'Dup/Item-One'], { prep: async () => { await setup('remove', ['$itemOne']); } });
  check('revive and flush', 'revive', ['$alphaSec', '--flush'], { prep: async () => { await setup('remove', ['$alphaSec']); }, mustSucceed: true });
  check('revive and reload first', 'revive', ['--reload', '$alphaSec'], { prep: async () => { await setup('remove', ['$alphaSec']); }, mustSucceed: true });
  check('revive a block with a link to another', 'revive', ['$createdA'], {
    prep: async () => { await setup('insert', ['cmd_demo/dup.md/Dup'], 'See [Beta Section](aperas://id/$betaSec) here.\n'); await setup('remove', ['$createdA']); },
    mustSucceed: true,
  });
  check('revive a block with a link that repeats its fragment skips the link', 'revive', ['$repeatBlock'], { mustSucceed: true, stdoutHas: /Link skipped \u2014 "back" .*repeats the anchor/ });
  check('revive a block with a link to a node that is gone skips the link', 'revive', ['$goneLinkBlock'], { mustSucceed: true, stdoutHas: /Link skipped \u2014 "it" .*names no node/ });
  check('revive a live block is refused', 'revive', ['$beta'], { mustRefuse: true, stderrHas: /is live: there is nothing to revive/ });
  check('revive a node that does not exist is refused', 'revive', ['BlockNode:0000000000000'], { mustRefuse: true, stderrHas: /not a block that exists/ });
  check('revive a removed artifact is refused', 'revive', ['$gammaArt'], { prep: async () => { await setup('remove', ['$gammaArt']); }, mustRefuse: true, stderrHas: /doesn't resolve to a block/ });
  check('revive the root block of a removed artifact is refused', 'revive', ['$gamma'], { mustRefuse: true });
  check('revive a folder is refused', 'revive', ['$folder'], { mustRefuse: true, stderrHas: /doesn't resolve to a block/ });
  check('revive a block after itself is refused', 'revive', ['$alphaSec', '--after', '$alphaSec'], { prep: async () => { await setup('remove', ['$alphaSec']); }, mustRefuse: true, stderrHas: /cannot be the same node/ });
  check('revive after a tombstone is refused', 'revive', ['$alphaSec', '--after', '$betaOther'], { prep: async () => { await setup('remove', ['$alphaSec']); await setup('remove', ['$betaOther']); }, mustRefuse: true, stderrHas: /is a tombstone: a node is revived after a live block/ });
  check('revive after the root block of an artifact is refused', 'revive', ['$alphaSec', '--after', '$alpha'], { prep: async () => { await setup('remove', ['$alphaSec']); }, mustRefuse: true, stderrHas: /is the root block of its artifact/ });
  check('revive after a node that is not there is refused', 'revive', ['$alphaSec', '--after', 'BlockNode:0000000000000'], { prep: async () => { await setup('remove', ['$alphaSec']); }, mustRefuse: true });
  check('revive a block whose container was removed is refused', 'revive', ['$alphaSec'], { prep: async () => { await setup('remove', ['$alpha']); }, mustRefuse: true, stderrHas: /is a tombstone itself: revive it first/ });
  check('revive a block whose child stays a tombstone, then the child', 'revive', ['$createdA'], {
    prep: async () => {
      await setup('insert', ['$betaOther'], '### Deep\n\nDeep text.\n');
      const deep = created[0]!;
      await setup('remove', ['$betaOther']);
      await setup('revive', ['$betaOther']);
      created = [deep];
    },
    mustSucceed: true,
  });
  check('revive the block that holds a tombstone', 'revive', ['$betaOther'], {
    prep: async () => { await setup('insert', ['$betaOther'], '### Deep\n\nDeep text.\n'); await setup('remove', ['$betaOther']); },
    mustSucceed: true,
  });
  check('revive a block that would take the path of a live block is refused', 'revive', ['$itemOne'], {
    prep: async () => { await setup('remove', ['$itemOne']); await setup('insert', ['cmd_demo/dup.md/Dup'], '## Item One\n\nA new one.\n'); },
    mustRefuse: true,
  });
  check('revive with no path prints the usage', 'revive', [], { mustRefuse: true, stderrHas: /^Usage: aperas revive/ });
  check('revive with only flags prints the usage', 'revive', ['--flush', '--after', '$alphaSec'], { mustRefuse: true });
  check('revive with an after and no value prints the usage', 'revive', ['$alphaSec', '--after'], { mustRefuse: true, stderrHas: /^Usage: aperas revive/ });
  check('revive with an empty after', 'revive', ['$alphaSec', '--after', ''], { prep: async () => { await setup('remove', ['$alphaSec']); } });
  check('revive with an empty path prints the usage', 'revive', [''], { mustRefuse: true });

  // retype (linking/edits.test.ts, service/cliText.test.ts)
  check('retype a list item to a heading depth', 'retype', ['cmd_demo/dup.md/Dup/Item-Two', '--to', 'h3'], { mustSucceed: true, stdoutHas: /^\[aperas retype\] / });
  check('retype to the same type is refused', 'retype', ['cmd_demo/dup.md/Dup/Item-Two', '--to', 'h2'], { mustRefuse: true });
  check('retype a heading to a list item, which folds the words into the text', 'retype', ['$betaSec', '--to', 'listItem'], { mustSucceed: true, stdoutHas: /text now: / });
  check('retype it back to a heading', 'retype', ['$betaSec', '--to', 'h2'], { prep: async () => { await setup('retype', ['$betaSec', '--to', 'listItem']); }, mustSucceed: true });
  check('retype a paragraph with no lead-in to a heading is untitled', 'retype', ['$createdA', '--to', 'h4'], {
    prep: async () => { await setup('insert', ['cmd_demo/dup.md/Dup'], 'Plain prose with no bold lead-in term at all.\n'); },
    mustSucceed: true,
    stdoutHas: /WARNING: no title could be derived/,
  });
  check('retype a heading with an anchor drops its props', 'retype', ['$createdA', '--to', 'paragraph'], {
    prep: async () => { await setup('insert', ['cmd_demo/dup.md/Dup'], "## Anchored <a name='dup/anchored' class='aperas-anchor aperas-tree'></a>\n\nBody.\n"); },
    mustSucceed: true,
  });
  check('retype to a paragraph', 'retype', ['$itemOne', '--to', 'paragraph'], { mustSucceed: true });
  check('retype with a base', 'retype', ['--base', 'cmd_demo/dup.md', 'Dup/Item-One', '--to', 'h4'], { mustSucceed: true });
  check('retype with the base after', 'retype', ['Dup/Item-One', '--to', 'h4', '--base', 'cmd_demo/dup.md'], { mustSucceed: true });
  check('retype and flush', 'retype', ['$itemOne', '--to', 'h3', '--flush'], { mustSucceed: true });
  check('retype and reload first', 'retype', ['--reload', '$itemOne', '--to', 'h3'], { mustSucceed: true });
  check('retype with the flags between the arguments', 'retype', ['--to', 'h3', '--flush', '$itemOne', '--reload'], { mustSucceed: true });
  check('retype to a bare heading is refused', 'retype', ['$itemOne', '--to', 'heading'], { mustRefuse: true });
  check('retype to a type that does not exist is refused', 'retype', ['$itemOne', '--to', 'nonsense'], { mustRefuse: true });
  check('retype to h7 is refused', 'retype', ['$itemOne', '--to', 'h7'], { mustRefuse: true });
  check('retype an artifact is refused', 'retype', ['$dupArt', '--to', 'h2'], { mustRefuse: true });
  check('retype a link is refused', 'retype', ['$alphaLinkToBeta', '--to', 'h2'], { mustRefuse: true });
  check('retype a path that is nothing is refused', 'retype', ['cmd_demo/nowhere.md/X', '--to', 'h2'], { mustRefuse: true });
  check('retype a removed block is refused', 'retype', ['$itemTwo', '--to', 'h3'], { prep: async () => { await setup('remove', ['$itemTwo']); }, mustRefuse: true });
  check('retype in a thread over its cap carries the note', 'retype', ['.threads/t.md/Four', '--to', 'h2'], { prep: async () => { await setup('insert', ['.threads/t.md'], '# Four\n'); }, mustSucceed: true, stderrHas: /THREAD SIZE/ });
  check('retype with no path prints the usage', 'retype', ['--to', 'h2'], { mustRefuse: true, stderrHas: /^Usage: aperas retype/ });
  check('retype with no type prints the usage', 'retype', ['$itemOne'], { mustRefuse: true });
  check('retype with a type and no value prints the usage', 'retype', ['$itemOne', '--to'], { mustRefuse: true });
  check('retype with an empty type prints the usage', 'retype', ['$itemOne', '--to', ''], { mustRefuse: true });
  check('retype with an empty path prints the usage', 'retype', ['', '--to', 'h2'], { mustRefuse: true });
  // accepted differences: the options that take a value are taken by position by Node, one after the other by the client (a pair each, with the reason)
  const byPosition = (nodeSays: RegExp | string): LiveCase => ({
    accepted: {
      stateDiffers: true,
      node: { status: nodeSays instanceof RegExp ? 0 : 1, stdout: nodeSays instanceof RegExp ? nodeSays : '', ...(typeof nodeSays === 'string' ? { stderr: nodeSays } : {}) },
      client: { status: 1, stdout: '', stderr: 'Usage: aperas retype [--base <path>] <path> --to <type>\n' },
      reason: 'options are taken out one after the other where Node takes them by position: a value that Node reads as the value of the option before it (`--base --to`, with `--to` its value) is read by the client as the option it is, so the call has no type and is refused with the usage',
    },
  });
  check('retype with --to as the value of --base', 'retype', ['--base', '--to', 'h3', '$itemOne'], byPosition(/^\[aperas retype\] BlockNode:[0-9A-Z]+: heading -> heading\n {2}was: ## Item One\n {2}now: ### Item One\n$/));
  check('retype with --to as the value of --base, after the path', 'retype', ['$itemOne', '--base', '--to', 'h3'], byPosition(/^\[aperas retype\] BlockNode:[0-9A-Z]+: heading -> heading\n {2}was: ## Item One\n {2}now: ### Item One\n$/));
  check('retype with --base as the type', 'retype', ['$itemOne', '--to', '--base', 'cmd_demo/dup.md'], byPosition("[aperas] Failed: Unknown target type '--base'. Use h1..h6, or one of: blockquote, code, html, listItem, paragraph, table, thematicBreak.\n"));
  check('remove with --flush as the value of --base is the same for both', 'remove', ['--base', '--flush', '$itemOne']);
  check('revive with --flush as the value of --after is the same for both', 'revive', ['$itemOne', '--after', '--flush'], { prep: async () => { await setup('remove', ['$itemOne']); } });
});
