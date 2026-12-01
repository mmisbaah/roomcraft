import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error — plain JS module shared with the Cloudflare Worker
import { handleApi, memoryKV } from './worker/api.js';

/**
 * The cloud API during `npm run dev`: the same handler the Worker runs, backed
 * by an in-memory store (projects vanish when the dev server restarts).
 */
function cloudApi(): Plugin {
  const env = { SITE: memoryKV() };
  return {
    name: 'roomcraft-cloud-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/projects') && !req.url?.startsWith('/api/challenges')) return next();
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const request = new Request('http://localhost' + req.url, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
        });
        const r = (await handleApi(request, env)) as Response | null;
        if (!r) return next();
        res.statusCode = r.status;
        r.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(Buffer.from(await r.arrayBuffer()));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), cloudApi()],
  // Relative asset URLs ("../assets/...") instead of absolute ones.
  // The packaged desktop app is loaded over file://, where a leading slash
  // resolves to the filesystem root (C:\assets\...) instead of the app
  // folder, so the bundle would never load and the window renders blank.
  base: './',
  server: {
    host: true,
    port: 5173,
  },
  css: {
    postcss: {},
    preprocessorOptions: {},
    // Use esbuild for CSS minification instead of lightningcss
  },
  build: {
    cssMinify: 'esbuild',
  },
});