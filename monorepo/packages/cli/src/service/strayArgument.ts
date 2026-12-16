/**
 * The stray argument (design/packaging.md, "The two kinds of route"): a per-graph route `/graphs/<graph>/<op>` serves its graph alone, so an argument of the request that resolves by itself to another graph (an address `aperas://<graph id>/<path>`, the alias `.threads/`, a node id of
 * another graph) is rejected, naming both graphs. A project-level route does not call this: it follows an argument to its graph. What an argument resolves to is `graphNamedBy` of `core/shell/address.ts`, the rule every path argument is read by.
 */
import type { Db } from '@aperas/core/shell/db';
import { graphNamedBy } from '@aperas/core/shell/address';
import type { ServiceRequest } from './serviceProtocol';

/** The fields of a request that hold a path, an address or a node id: the arguments a route's graph has to hold. The name of a view (`viewRef`) is no argument of this kind, nor is the text written. */
const ARGUMENT_FIELDS = ['path', 'pathArg', 'ref', 'idArg', 'paths', 'base', 'after', 'before'] as const;

/** The refusal of the first argument of `req` that resolves to a graph other than `routeGraph`, or null when there is none. A node of the views graph (a view, a tree node) names no graph of content, so an argument that is one is left to the operation. */
export function strayArgumentRefusal(db: Db, req: ServiceRequest, routeGraph: string): string | null {
  const fields = req as unknown as Record<string, unknown>;
  for (const field of ARGUMENT_FIELDS) {
    const value = fields[field];
    for (const arg of Array.isArray(value) ? value : [value]) {
      if (typeof arg !== 'string') continue;
      const named = graphNamedBy(db, arg);
      if (named !== undefined && named !== routeGraph && named !== db.viewsGraph) {
        return `The argument ${JSON.stringify(arg)} of ${req.op} resolves to the graph ${JSON.stringify(named)}, and this route serves the graph ${JSON.stringify(routeGraph)} alone. `
          + `Send it to the project-level route of ${req.op} (/v1/projects/<projectId>/${req.op}), which follows an argument to its graph. Nothing was changed.`;
      }
    }
  }
  return null;
}
