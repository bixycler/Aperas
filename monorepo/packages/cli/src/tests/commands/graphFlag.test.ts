// The flag `--graph <id>` of the Node CLI (`graphFlag.ts`): taken out of the arguments of a verb in both of its forms, refused with no value or twice.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { takeGraphFlag } from '../../graphFlag';
import { printHelp } from '../../kgHelp';

describe('takeGraphFlag', () => {
  test('takes --graph <id> and --graph=<id> out of the arguments, wherever it stands, and leaves the others in order', () => {
    assert.deepEqual(takeGraphFlag(['design/x.md', '--graph', 'notes.kg', '--reload']), { graph: 'notes.kg', rest: ['design/x.md', '--reload'] });
    assert.deepEqual(takeGraphFlag(['--graph=notes.kg', 'a', 'b']), { graph: 'notes.kg', rest: ['a', 'b'] });
    assert.deepEqual(takeGraphFlag(['--flush', 'p', '--graph', 'g']), { graph: 'g', rest: ['--flush', 'p'] });
    assert.deepEqual(takeGraphFlag(['a', '--view', 'v']), { graph: undefined, rest: ['a', '--view', 'v'] }, 'no flag: the arguments as they are');
    assert.deepEqual(takeGraphFlag([]), { graph: undefined, rest: [] });
  });

  test('a flag with no value, with another flag as its value, or given twice is an error that names the flag', () => {
    for (const args of [['--graph'], ['--graph', '--reload'], ['--graph='], ['x', '--graph', '']]) assert.throws(() => takeGraphFlag(args), /'--graph' needs the id of a graph/, JSON.stringify(args));
    assert.throws(() => takeGraphFlag(['--graph', 'a', '--graph=b']), /'--graph' is given twice/);
  });

  test('a verb that takes the flag lists it in its help, and one that does not does not', () => {
    const printed: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => { printed.push(args.map(String).join(' ')); };
    try {
      printHelp({ description: 'd', usage: 'aperas x', graph: true, flags: [{ name: '--reload', description: 'r' }] });
      printHelp({ description: 'd', usage: 'aperas y', flags: [{ name: '--reload', description: 'r' }] });
    } finally { console.log = log; }
    const text = printed.join('\n');
    assert.equal(text.split('--graph <id>').length - 1, 1, 'once, for the first verb');
    assert.match(text, /--graph <id> {2}The content graph a path with no graph of its own means/);
  });
});
