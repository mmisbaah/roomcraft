// Deploy the built app (dist/) to Cloudflare as a Worker backed by Workers KV.
//
//   npm run build && CLOUDFLARE_ACCOUNT_ID=... node scripts/deploy-cloudflare.mjs [hostname]
//
// Why packs: the build is ~21 MB across ~830 files (models, sprite sheets,
// textures), far over a Worker's script size limit, and writing every file as
// its own KV key would burn through the free tier's daily write quota. So files
// are concatenated into ~40 "packs" (one per model category, plus thumbnails,
// symbols, textures and the app shell). The Worker embeds a small index
// (path -> pack, offset, length, type, etag) and serves each request as a slice
// of its pack; KV caches packs at the edge.
//
// Pack keys are prefixed with a build id, so a deploy uploads the new packs,
// switches the Worker over atomically, then deletes the previous build's keys.
//
// Auth: reads CLOUDFLARE_API_TOKEN if set; in the Claude Code cloud sandbox the
// network proxy injects the account credential, so a placeholder is sent.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN || 'proxy-injected';
const SCRIPT = process.env.WORKER_NAME || 'roomcraft';
const NAMESPACE = process.env.KV_NAMESPACE || 'roomcraft-site';
const HOST = process.argv[2] || 'roomcraft.mellowpilot.com';
const ZONE_NAME = HOST.split('.').slice(-2).join('.');
const CF = 'https://api.cloudflare.com/client/v4';
if (!ACCOUNT) throw new Error('CLOUDFLARE_ACCOUNT_ID is required');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

async function api(method, url, body, headers = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(CF + url, { method, body, headers: { Authorization: `Bearer ${TOKEN}`, ...headers } });
    const text = await r.text();
    let d;
    try { d = JSON.parse(text); } catch { d = { success: r.ok, raw: text }; }
    if (r.status === 429 || r.status >= 500) { await new Promise((res) => setTimeout(res, 1500 * (attempt + 1))); continue; }
    if (!d.success) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(d.errors ?? d.raw).slice(0, 300)}`);
    return d.result;
  }
  throw new Error(`${method} ${url}: gave up after retries`);
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

function packOf(rel) {
  const [top, sub] = rel.split('/');
  if (top === 'models' && sub && sub !== 'manifest.json') return `models-${sub}`;
  if (top === 'thumbs' || top === 'symbols') return top;
  if (top === 'textures' || top === 'env') return 'textures';
  return 'app';
}

// ---- 1. pack dist/ ------------------------------------------------------------
const files = walk(DIST).map((f) => path.relative(DIST, f).split(path.sep).join('/'))
  .filter((rel) => !rel.split('/').some((seg) => seg.startsWith('.'))).sort(); // skip .deploy.json etc.
const packs = new Map();
const index = {};
for (const rel of files) {
  const buf = fs.readFileSync(path.join(DIST, rel));
  const name = packOf(rel);
  if (!packs.has(name)) packs.set(name, []);
  const chunks = packs.get(name);
  const offset = chunks.reduce((s, b) => s + b.length, 0);
  chunks.push(buf);
  index['/' + rel] = [name, offset, buf.length, TYPES[path.extname(rel).toLowerCase()] ?? 'application/octet-stream',
    crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)];
}
const buildId = crypto.createHash('sha1').update(JSON.stringify(index)).digest('hex').slice(0, 10);
console.log(`${files.length} files -> ${packs.size} packs, build ${buildId}`);

// ---- 2. KV namespace + upload -------------------------------------------------------
const spaces = await api('GET', `/accounts/${ACCOUNT}/storage/kv/namespaces?per_page=100`);
let ns = spaces.find((n) => n.title === NAMESPACE);
if (!ns) ns = await api('POST', `/accounts/${ACCOUNT}/storage/kv/namespaces`, JSON.stringify({ title: NAMESPACE }), { 'Content-Type': 'application/json' });
const keyOf = (name) => `${buildId}/${name}`;
let uploaded = 0;
for (const [name, chunks] of packs) {
  const body = Buffer.concat(chunks);
  await api('PUT', `/accounts/${ACCOUNT}/storage/kv/namespaces/${ns.id}/values/${encodeURIComponent(keyOf(name))}`, body,
    { 'Content-Type': 'application/octet-stream' });
  uploaded += body.length;
  process.stdout.write(`  uploaded ${name} (${(body.length / 1024).toFixed(0)} KB)\n`);
}
console.log(`uploaded ${(uploaded / 1048576).toFixed(1)} MB to KV namespace ${NAMESPACE}`);

// ---- 3. Worker ---------------------------------------------------------------------
// The cloud API (projects, share links, comments, votes, weekly challenge) is
// the same module the dev server runs — see worker/api.js.
const API_SRC = fs.readFileSync(path.join(ROOT, 'worker', 'api.js'), 'utf8');
const worker = API_SRC + `
const INDEX = ${JSON.stringify(index)};
const BUILD = ${JSON.stringify(buildId)};

function cacheFor(path, type) {
  if (type.startsWith('text/html')) return 'no-cache, no-transform';
  if (path.startsWith('/assets/')) return 'public, max-age=31536000, immutable, no-transform'; // hashed by Vite
  return 'public, max-age=86400, no-transform';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const r = await handleApi(request, env);
      if (r) return r;
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    let hit = INDEX[p];
    if (!hit && !p.split('/').pop().includes('.')) hit = INDEX['/index.html']; // app routes
    if (!hit) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const [pack, offset, length, type, etag] = hit;
    const headers = { 'content-type': type, 'cache-control': cacheFor(p, type), etag: '"' + etag + '"',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' };
    if (request.headers.get('if-none-match') === headers.etag) return new Response(null, { status: 304, headers });
    const buf = await env.SITE.get(BUILD + '/' + pack, { type: 'arrayBuffer', cacheTtl: 86400 });
    if (!buf) return new Response('Asset pack missing', { status: 503 });
    return new Response(request.method === 'HEAD' ? null : buf.slice(offset, offset + length), { headers });
  },
};
`;
const form = new FormData();
form.append('metadata', new Blob([JSON.stringify({
  main_module: 'worker.js', compatibility_date: '2024-11-01',
  bindings: [{ type: 'kv_namespace', name: 'SITE', namespace_id: ns.id }],
})], { type: 'application/json' }));
form.append('worker.js', new Blob([worker], { type: 'application/javascript+module' }), 'worker.js');
await api('PUT', `/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}`, form);
console.log(`worker ${SCRIPT} deployed (${(worker.length / 1024).toFixed(0)} KB script)`);

// ---- 4. custom domain ----------------------------------------------------------------
const zones = await api('GET', `/zones?name=${ZONE_NAME}`);
if (!zones.length) throw new Error(`zone ${ZONE_NAME} not found on this account`);
await api('PUT', `/accounts/${ACCOUNT}/workers/domains`, JSON.stringify({ environment: 'production', hostname: HOST, service: SCRIPT, zone_id: zones[0].id }),
  { 'Content-Type': 'application/json' });
console.log(`https://${HOST} -> ${SCRIPT}`);

// ---- 5. remove the previous build's packs ------------------------------------------------
const keys = await api('GET', `/accounts/${ACCOUNT}/storage/kv/namespaces/${ns.id}/keys?limit=1000`);
const stale = keys.map((k) => k.name).filter((k) => !k.startsWith(buildId + '/'));
if (stale.length) {
  await api('DELETE', `/accounts/${ACCOUNT}/storage/kv/namespaces/${ns.id}/bulk`, JSON.stringify(stale), { 'Content-Type': 'application/json' });
  console.log(`removed ${stale.length} stale pack(s)`);
}
fs.writeFileSync(path.join(ROOT, 'dist', '.deploy.json'), JSON.stringify({ buildId, host: HOST, files: files.length }, null, 1));
