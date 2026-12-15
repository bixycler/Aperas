import { defineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const monorepoRoot = resolve(__dirname, '..', '..');

/** What `devServiceInfo.ts` prints: where the service listens, where its per-run token is, and the ids and name the page is given. */
interface DevService {
  httpPort: number;
  tokenPath: string;
  projectId: string;
  graphId: string;
  name: string;
}

/**
 * The dev server is a client of the service like the page the service itself serves: it asks `devServiceInfo.ts`
 * (a `tsx` process, see its doc comment) for the port, the token file and the ids, once, at the start of
 * `vite` (and not for `vite build`). The token is read again on every use, since a restart of the service
 * makes a new one.
 */
function startDevService(): DevService {
  const out = execFileSync(process.execPath, [resolve(monorepoRoot, 'node_modules/.bin/tsx'), resolve(__dirname, 'devServiceInfo.ts')], {
    cwd: monorepoRoot,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return JSON.parse(out.trim().split('\n').pop()!) as DevService;
}

const tokenOf = (dev: DevService): string => readFileSync(dev.tokenPath, 'utf-8').trim();

/** Gives `index.html` the object the service's page has, `window.__APERAS__`, `<` escaped as the service does. */
function aperasPageObject(dev: DevService): Plugin {
  return {
    name: 'aperas-page-object',
    transformIndexHtml() {
      const page = { projectId: dev.projectId, graphId: dev.graphId, name: dev.name, token: tokenOf(dev) };
      return [{ tag: 'script', children: `window.__APERAS__ = ${JSON.stringify(page).replace(/</g, '\\u003c')};`, injectTo: 'head-prepend' }];
    },
  };
}

export default defineConfig(({ command }) => {
  const dev = command === 'serve' ? startDevService() : undefined;
  return {
    plugins: [solid(), ...(dev ? [aperasPageObject(dev)] : [])],
    // Only lazy-loaded Mermaid internals exceed Vite's 500kB default (elk ~1.46MB is one GWT-compiled
    // file, not splittable); the entry chunk is what the real budget watches.
    build: {
      chunkSizeWarningLimit: 1500,
    },
    server: {
      port: 2737,
      // `/v1` goes to the service's TCP port with the token of its run added. The `Origin` header of the browser (the dev server's own) is dropped, since the
      // service answers a call with an `Origin` other than its own with 403, and `changeOrigin` makes `Host` the service's.
      proxy: dev
        ? {
            '/v1': {
              target: `http://127.0.0.1:${dev.httpPort}`,
              changeOrigin: true,
              configure: (proxy) => {
                proxy.on('proxyReq', (proxyReq) => {
                  proxyReq.removeHeader('origin');
                  proxyReq.setHeader('X-Aperas-Token', tokenOf(dev));
                });
              },
            },
          }
        : undefined,
    },
  };
});
