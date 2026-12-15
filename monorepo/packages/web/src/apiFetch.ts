/**
 * The webapp's one client of the v1 API (design/packaging.md, "The interface of v1"): every call is
 * `POST /v1/projects/<projectId>/…` with a JSON body, carrying the per-run token in `X-Aperas-Token`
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

declare global {
  interface Window {
    __APERAS__?: AperasPage;
  }
}

export function pageInfo(): AperasPage {
  const info = window.__APERAS__;
  if (!info) throw new Error('The page has no `window.__APERAS__` object: it must be served by the Aperas service (or the dev server).');
  return info;
}

/** The route of an operation on the default graph, `graphs/<graphId>/<op>`; a project-level one (`views/list`) is given with `level: 'project'`. */
function routeUrl(info: AperasPage, route: string, level: 'graph' | 'project'): string {
  const prefix = `/v1/projects/${encodeURIComponent(info.projectId)}`;
  return level === 'graph' ? `${prefix}/graphs/${encodeURIComponent(info.graphId)}/${route}` : `${prefix}/${route}`;
}

export async function callApi<T>(route: string, body: Record<string, unknown> = {}, level: 'graph' | 'project' = 'graph'): Promise<T> {
  const info = pageInfo();
  const res = await fetch(routeUrl(info, route, level), {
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
