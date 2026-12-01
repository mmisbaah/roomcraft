// RoomCraft cloud API — shared by the Cloudflare Worker (embedded at deploy by
// scripts/deploy-cloudflare.mjs) and the Vite dev server (vite.config.ts, with
// an in-memory store), so local testing exercises exactly the code that runs.
//
// Storage is Workers KV (`env.SITE`):
//   proj/<id>  one document per project: plan data, comments, saved layouts
//              and votes. Anyone with the id can read it (that is the share
//              link); changing it needs the project's edit key, which is only
//              ever stored hashed.
//   chal/<week> the weekly design challenge: entries (a snapshot of each plan)
//              and votes.
//
// There are no accounts. Whoever holds a project's edit key can change it — the
// creator, or a partner they sent the invite link to.

const MAX_BODY = 600_000; // bytes
const MAX_COMMENTS = 500;
const MAX_VARIANTS = 12;
const MAX_ENTRIES = 200;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
const fail = (status, error) => json({ error }, status);

function randomId(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, bytes * 2);
}
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const ID_RE = /^[a-z0-9]{8,32}$/;
const WEEK_RE = /^\d{4}-W\d{2}$/;
const clip = (s, n) => String(s ?? '').slice(0, n);

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Error('too large');
  return text ? JSON.parse(text) : {};
}

/** The plan itself: rooms, items, walls. Shape-checked, not trusted. */
function cleanData(d) {
  if (!d || !Array.isArray(d.rooms) || !Array.isArray(d.items)) throw new Error('bad plan');
  return {
    rooms: d.rooms.slice(0, 40),
    items: d.items.slice(0, 2000),
    walls: Array.isArray(d.walls) ? d.walls.slice(0, 400) : [],
    activeRoomId: d.activeRoomId ?? null,
  };
}
const publicDoc = (doc) => {
  const { keyHash, ...rest } = doc; // eslint-disable-line no-unused-vars
  return rest;
};

async function getProject(env, id) {
  if (!ID_RE.test(id)) return null;
  return env.SITE.get('proj/' + id, { type: 'json' });
}
async function putProject(env, doc) {
  doc.updated = Date.now();
  await env.SITE.put('proj/' + doc.id, JSON.stringify(doc));
}

/** Apply one change to a project document. */
function applyOp(doc, op) {
  switch (op?.op) {
    case 'data':
      doc.data = cleanData(op.data);
      if (op.title != null) doc.title = clip(op.title, 80);
      return;
    case 'comment': {
      const c = op.comment ?? {};
      const text = clip(c.text, 500).trim();
      if (!text) throw new Error('empty comment');
      if (doc.comments.length >= MAX_COMMENTS) throw new Error('too many comments');
      doc.comments.push({ id: randomId(6), itemUid: clip(c.itemUid, 40), author: clip(c.author, 40) || 'Someone', text, at: Date.now() });
      return;
    }
    case 'uncomment':
      doc.comments = doc.comments.filter((c) => c.id !== op.id);
      return;
    case 'variant': {
      const v = op.variant ?? {};
      if (!Array.isArray(v.items)) throw new Error('bad layout');
      if (doc.variants.length >= MAX_VARIANTS) doc.variants.shift();
      doc.variants.push({ id: randomId(6), name: clip(v.name, 60) || 'Layout', author: clip(v.author, 40), roomId: clip(v.roomId, 40), items: v.items.slice(0, 600), at: Date.now() });
      return;
    }
    case 'unvariant':
      doc.variants = doc.variants.filter((v) => v.id !== op.id);
      delete doc.votes[op.id];
      return;
    case 'vote': {
      // One vote per person across the layouts: voting moves it.
      const voter = clip(op.voter, 40);
      if (!voter || !doc.variants.some((v) => v.id === op.variantId)) throw new Error('bad vote');
      for (const k of Object.keys(doc.votes)) doc.votes[k] = doc.votes[k].filter((x) => x !== voter);
      (doc.votes[op.variantId] ??= []).push(voter);
      return;
    }
    default:
      throw new Error('unknown change');
  }
}

async function projects(request, env, rest) {
  const [id] = rest;
  if (request.method === 'POST' && !id) {
    const body = await readBody(request);
    const editKey = randomId(16);
    const doc = {
      v: 1,
      id: randomId(6),
      keyHash: await sha256(editKey),
      created: Date.now(),
      title: clip(body.title, 80) || 'My home',
      data: cleanData(body.data),
      comments: [],
      variants: [],
      votes: {},
      remixOf: body.remixOf && ID_RE.test(body.remixOf) ? body.remixOf : null,
    };
    await putProject(env, doc);
    return json({ id: doc.id, editKey, doc: publicDoc(doc) }, 201);
  }
  if (!id) return fail(404, 'not found');
  const doc = await getProject(env, id);
  if (!doc) return fail(404, 'not found');
  if (request.method === 'GET') return json(publicDoc(doc));
  if (request.method === 'PUT') {
    const key = request.headers.get('x-edit-key') ?? '';
    if (!key || (await sha256(key)) !== doc.keyHash) return fail(403, 'this link is view-only');
    const body = await readBody(request);
    const ops = Array.isArray(body.ops) ? body.ops.slice(0, 20) : [];
    for (const op of ops) applyOp(doc, op);
    await putProject(env, doc);
    return json(publicDoc(doc));
  }
  return fail(405, 'method not allowed');
}

async function challenges(request, env, rest) {
  const [week, action] = rest;
  if (!WEEK_RE.test(week ?? '')) return fail(404, 'not found');
  const key = 'chal/' + week;
  const doc = (await env.SITE.get(key, { type: 'json' })) ?? { week, entries: [] };
  const url = new URL(request.url);
  const view = (voter) => ({
    week,
    entries: doc.entries
      .map((e) => ({ id: e.id, projectId: e.projectId, name: e.name, title: e.title, snapshot: e.snapshot, votes: e.votes.length, mine: !!voter && e.votes.includes(voter), at: e.at }))
      .sort((a, b) => b.votes - a.votes || a.at - b.at),
  });
  if (request.method === 'GET' && !action) return json(view(clip(url.searchParams.get('voter'), 40)));
  if (request.method !== 'POST') return fail(405, 'method not allowed');
  const body = await readBody(request);
  if (action === 'entries') {
    // Entering needs the project's edit key: you can only enter your own plan.
    const proj = await getProject(env, clip(body.projectId, 32));
    if (!proj || (await sha256(clip(body.editKey, 64))) !== proj.keyHash) return fail(403, 'not your project');
    const snapshot = { rooms: proj.data.rooms, items: proj.data.items.map(({ uid, itemId, roomId, x, y, rot }) => ({ uid, itemId, roomId, x, y, rot })) };
    const existing = doc.entries.find((e) => e.projectId === proj.id);
    if (existing) Object.assign(existing, { snapshot, name: clip(body.name, 40) || existing.name, title: proj.title });
    else {
      if (doc.entries.length >= MAX_ENTRIES) return fail(409, 'this challenge is full');
      doc.entries.push({ id: randomId(5), projectId: proj.id, name: clip(body.name, 40) || 'Anonymous', title: proj.title, snapshot, votes: [], at: Date.now() });
    }
    await env.SITE.put(key, JSON.stringify(doc));
    return json(view(clip(body.voter, 40)));
  }
  if (action === 'vote') {
    const voter = clip(body.voter, 40);
    const entry = doc.entries.find((e) => e.id === body.entryId);
    if (!voter || !entry) return fail(400, 'bad vote');
    // One vote per person per week; voting again moves it, voting the same entry removes it.
    const had = entry.votes.includes(voter);
    for (const e of doc.entries) e.votes = e.votes.filter((v) => v !== voter);
    if (!had) entry.votes.push(voter);
    await env.SITE.put(key, JSON.stringify(doc));
    return json(view(voter));
  }
  return fail(404, 'not found');
}

/** Entry point: returns a Response for /api/projects… and /api/challenges…, else null. */
export async function handleApi(request, env) {
  const url = new URL(request.url);
  const parts = url.pathname.replace(/^\/api\//, '').split('/').filter(Boolean);
  const [area, ...rest] = parts;
  try {
    if (area === 'projects') return await projects(request, env, rest);
    if (area === 'challenges') return await challenges(request, env, rest);
    return null;
  } catch (e) {
    return fail(400, String(e?.message ?? e).slice(0, 120));
  }
}

/** A KV stand-in for local development and tests. */
export function memoryKV() {
  const m = new Map();
  return {
    async get(k, opts) {
      const v = m.get(k);
      if (v == null) return null;
      return opts?.type === 'json' || opts === 'json' ? JSON.parse(v) : v;
    },
    async put(k, v) {
      m.set(k, v);
    },
  };
}
