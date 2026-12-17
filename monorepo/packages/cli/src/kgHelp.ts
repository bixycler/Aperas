/**
 * Shared `--help`/`-h` handling for every `kg:` CLI script. Checked at the very top of `main()`,
 * before `ensureServiceRunning()` — `--help` should never need the ApeironNgn service running, and
 * every script's own required-arg check (its `Usage: ...` message on `console.error` + exit 1)
 * would otherwise just treat `--help` as a missing/bogus argument instead of answering it.
 */

export interface HelpEntry {
  name: string;
  description: string;
}

export interface HelpSpec {
  description: string;
  usage: string | string[];
  args?: HelpEntry[];
  flags?: HelpEntry[];
  /** The verb takes `--graph <id>` (`graphFlag.ts`): its entry is added to the flags, and the verb names it in its own `usage`. */
  graph?: boolean;
  /** A line printed after everything else, set apart by a blank line. */
  footer?: string;
}

/** The entry of `--graph` in the list of flags of a verb that takes it. */
const GRAPH_FLAG: HelpEntry = { name: '--graph <id>', description: "The content graph a path with no graph of its own means (default: the default graph). An address aperas://<graph id>/<path>, the alias .threads/ and a node id name their graph by themselves, and the flag does not affect them." };

/** The last line of the top-level help and of the help of `serve` and `service`: where the HTTP API is and where it is documented. */
export const HTTP_API_HELP_LINE = 'HTTP API: /v1 on the port of the service (httpPort, default 2736); docs at /v1/docs and the OpenAPI file at /v1/openapi.yaml, both with no credential; see the README.';

export function wantsHelp(args: string[]): boolean {
  return args.includes('--help') || args.includes('-h');
}

function printEntries(title: string, entries: HelpEntry[]): void {
  console.log();
  console.log(`${title}:`);
  const width = Math.max(...entries.map((e) => e.name.length));
  for (const { name, description } of entries) {
    console.log(`  ${name.padEnd(width)}  ${description}`);
  }
}

export function printHelp(spec: HelpSpec): void {
  console.log(spec.description);
  console.log();
  console.log('Usage:');
  for (const line of Array.isArray(spec.usage) ? spec.usage : [spec.usage]) {
    console.log(`  ${line}`);
  }
  if (spec.args?.length) printEntries('Arguments', spec.args);
  const flags = spec.graph === true ? [...(spec.flags ?? []), GRAPH_FLAG] : spec.flags;
  if (flags?.length) printEntries('Flags', flags);
  if (spec.footer) {
    console.log();
    console.log(spec.footer);
  }
}
