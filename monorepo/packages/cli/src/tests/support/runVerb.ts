// A verb of the Node CLI run in this test process, ended as the dispatcher (`aperas.ts`) ends it, for the tests that compare it with the thin client (`client/*.test.ts`): `main()` of the verb with `process.argv`, standard input, the console and `process.exit`
// replaced for the call. What it prints to standard output and standard error and the status the dispatcher would exit with come back as they are, with nothing replaced in them.
import { Readable } from 'node:stream';

const VERBS: Record<string, () => Promise<{ main: () => Promise<void> }>> = {
  path: () => import('../../kgPath'),
  tree: () => import('../../kgTree'),
  unfold: () => import('../../kgUnfold'),
  fold: () => import('../../kgFold'),
  zoom: () => import('../../kgZoom'),
  backlinks: () => import('../../kgBacklinks'),
  show: () => import('../../kgShow'),
  resolve: () => import('../../kgResolve'),
  insert: () => import('../../kgInsert'),
  update: () => import('../../kgUpdate'),
  remove: () => import('../../kgRemove'),
  revive: () => import('../../kgRevive'),
  retype: () => import('../../kgRetype'),
  flush: () => import('../../kgFlush'),
  reload: () => import('../../kgReload'),
  profile: () => import('../../kgProfile'),
  'check-links': () => import('../../kgCheckLinks'),
  track: () => import('../../kgTrack'),
  ingest: () => import('../../kgIngest'),
  project: () => import('../../kgProject'),
  identity: () => import('../../kgIdentity'),
  skill: () => import('../../kgSkill'),
  init: () => import('../../kgInit'),
};

export interface VerbRun { stdout: string; stderr: string; status: number }

/** What `process.exit` throws in a verb that runs in this process, to end it with the code it asked for. */
class Exit extends Error {
  readonly code: number;
  constructor(code: number) { super(`exit ${code}`); this.code = code; }
}

/** Runs `aperas <verb> <args>` in this process: the status of a `process.exit` of the verb, else 1 and the `[aperas] Failed:` line for an error it throws, else 0. `stdin` is the text on standard input; none is a terminal. */
export async function runVerb(verb: string, args: string[], stdin?: string): Promise<VerbRun> {
  const load = VERBS[verb];
  if (!load) throw new Error(`runVerb has no verb '${verb}'`);
  const { main } = await load();
  const out: string[] = [];
  const err: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, write: process.stdout.write, argv: process.argv, exit: process.exit, stdin: Object.getOwnPropertyDescriptor(process, 'stdin') };
  console.log = (...a: unknown[]) => { out.push(`${a.map(String).join(' ')}\n`); };
  console.error = (...a: unknown[]) => { err.push(`${a.map(String).join(' ')}\n`); };
  console.warn = console.error;
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (/[\\/]kg[A-Za-z]+\.ts/.test(new Error().stack ?? '')) { out.push(String(chunk)); return true; }
    return (saved.write as (...a: unknown[]) => boolean).call(process.stdout, chunk, ...rest);
  }) as typeof process.stdout.write;
  process.exit = ((code?: number) => { throw new Exit(code ?? 0); }) as typeof process.exit;
  process.argv = ['node', `kg-${verb}.ts`, ...args];
  Object.defineProperty(process, 'stdin', { value: stdin === undefined ? { isTTY: true } : Readable.from([Buffer.from(stdin)]), configurable: true });
  let status = 0;
  try { await main(); } catch (e) {
    if (e instanceof Exit) status = e.code;
    else { status = 1; err.push(`[aperas] Failed: ${e instanceof Error ? e.message : String(e)}\n`); }
  } finally {
    console.log = saved.log; console.error = saved.error; console.warn = saved.warn; process.stdout.write = saved.write; process.argv = saved.argv; process.exit = saved.exit;
    if (saved.stdin) Object.defineProperty(process, 'stdin', saved.stdin);
  }
  return { stdout: out.join(''), stderr: err.join(''), status };
}
