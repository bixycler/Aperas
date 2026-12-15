/**
 * The checks of the production in-service HTTP listener, per discussion/webapp.md's "Auth for the
 * in-service listener": the threat is the browser (any page the user has open can reach a TCP
 * listener), not the network. `Host` rejects anything but this listener's own address (the
 * anti-DNS-rebinding control) and `Origin` is an allowlist of exactly this listener's own origin
 * (defence in depth). The v1 API (`httpApi.ts`) applies both to a call with no Bearer secret and then
 * checks the credential and its scope itself, so `checkAuth` below is what the static page passes: the
 * very first `GET /` that fetches `index.html` can't carry a token it doesn't have yet, since the page
 * is what hands the token to the browser (`staticServe.ts`).
 */
import { timingSafeEqual } from 'node:crypto';

export interface ListenerAuthContext {
  port: number;
  /** The address the listener binds (`httpBind`); absent means the loopback. */
  bind?: string;
}

export type AuthResult = { ok: true } | { ok: false; status: number; error: string };

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** The one origin this listener ever grants — used both to check an incoming `Origin` header and
 *  to answer a CORS preflight. Accepts either loopback spelling a browser might use. */
export function allowedOrigins(port: number): string[] {
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
}

const LOOPBACK_BINDS = ['127.0.0.1', '::1'];
const WILDCARD_BINDS = ['0.0.0.0', '::'];

/** The `Host` values this listener answers to: its own loopback address and name, and the address it binds when that is a concrete one. A wildcard bind adds nothing: no `Host` names it, so a caller on another address is refused until a name for it is designed. */
export function allowedHosts(port: number, bind?: string): string[] {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (bind === undefined || LOOPBACK_BINDS.includes(bind) || WILDCARD_BINDS.includes(bind)) return hosts;
  return [...hosts, bind.includes(':') ? `[${bind}]:${port}` : `${bind}:${port}`];
}

/** Whether a `Host` header is one this listener answers to (the control against DNS rebinding). */
export function hostAllowed(host: string | undefined, port: number, bind?: string): boolean {
  return host !== undefined && allowedHosts(port, bind).includes(host);
}

export function checkAuth(
  headers: { host?: string; origin?: string },
  ctx: ListenerAuthContext,
): AuthResult {
  if (!hostAllowed(headers.host, ctx.port, ctx.bind)) {
    return { ok: false, status: 400, error: 'Host must be this listener\'s own loopback address.' };
  }
  if (headers.origin !== undefined && !allowedOrigins(ctx.port).includes(headers.origin)) {
    return { ok: false, status: 403, error: 'Origin not allowed.' };
  }
  return { ok: true };
}
