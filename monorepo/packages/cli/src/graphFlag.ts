/**
 * The flag `--graph <id>` (design/packaging.md, "The two kinds of route"): the verbs that act on a graph's content, and `flush`, take it and send it as the field `graph` of their request. It scopes a path with no graph of its own to that content graph (the default graph when it is
 * absent); an address `aperas://<graph id>/<path>`, the alias `.threads/` and a node id name their graph by themselves, so the flag is no conflict with them. `check-links`, `reload` and `profile` take none. Each verb takes the flag out of its arguments here before it reads its own.
 */

export interface TakenGraph {
  /** The graph the flag named, or undefined when the arguments have none. */
  graph: string | undefined;
  /** The arguments without the flag and its value. */
  rest: string[];
}

/** Takes `--graph <id>` or `--graph=<id>` out of the arguments. A flag with no value after it is an error, and so is a second one. */
export function takeGraphFlag(args: string[]): TakenGraph {
  const rest: string[] = [];
  let graph: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    let value: string | undefined;
    if (arg === '--graph') {
      value = args[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) throw new Error("'--graph' needs the id of a graph of the project: --graph <id>.");
      i++;
    } else if (arg.startsWith('--graph=')) {
      value = arg.slice('--graph='.length);
      if (value === '') throw new Error("'--graph' needs the id of a graph of the project: --graph <id>.");
    } else {
      rest.push(arg);
      continue;
    }
    if (graph !== undefined) throw new Error("'--graph' is given twice; a call acts on one graph.");
    graph = value;
  }
  return { graph, rest };
}
