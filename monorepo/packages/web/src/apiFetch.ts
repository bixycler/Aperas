/**
 * The webapp's one client of the v1 API (design/packaging.md, "The interface of v1"): every call is
 * `POST /v1/projects/<projectId>/<op>` (the project-level route, which follows a path to its graph) with a JSON body, carrying the per-run token in `X-Aperas-Token`
 * (the browser scope: eight operations, constrained fields). The service's own page hands the page
 * the project id, the default graph id, the project name and the token in `window.__APERAS__`
 * (`staticServe.ts`); the dev server adds the same object to `index.html` (`vite.config.ts`).
 *
 * An answer is `{ok, result}` or `{ok:false, error:{code, message}}`; a failure throws an `Error` with
 * the message of the service, or a line naming the status when the answer is not that envelope.
 */
export interface AperasPage {
  projectId: string;
  graphId: string;
  name: string;
  token: string;
}

export function pageInfo(): AperasPage {
  // Read through `globalThis`, so that the file also compiles without the DOM types (the tests of the CLI import it and stub `window`).
  const info = (globalThis as unknown as { window?: { __APERAS__?: AperasPage } }).window?.__APERAS__;
  if (!info) throw new Error('The page has no `window.__APERAS__` object: it must be served by the Aperas service (or the dev server).');
  return info;
}

/** The route of an operation at the project's level, `/v1/projects/<projectId>/<route>`: the twin of the per-graph route, which follows an argument (a path, an address, a node id, the alias `.threads/`) to the graph that holds it. The page never uses a per-graph route, which rejects an argument of another graph. */
export function routeUrl(info: AperasPage, route: string): string {
  return `/v1/projects/${encodeURIComponent(info.projectId)}/${route}`;
}

export async function callApi<T>(route: string, body: Record<string, unknown> = {}): Promise<T> {
  const info = pageInfo();
  const res = await fetch(routeUrl(info, route), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Aperas-Token': info.token },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let answer: { ok?: boolean; result?: T; error?: { message?: string } } | undefined;
  try { answer = JSON.parse(text); } catch { /* not the envelope */ }
  if (!res.ok || answer?.ok !== true) throw new Error(answer?.error?.message ?? `${route}: ${res.status}`);
  return answer.result as T;
}
