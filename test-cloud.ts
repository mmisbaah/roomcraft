/**
 * The cloud API: projects, share links (read-only), edit keys, comments,
 * layout voting and the weekly challenge — run against the in-memory store the
 * dev server uses, with exactly the handler the Worker runs.
 */
// @ts-expect-error plain JS module
import { handleApi, memoryKV } from './worker/api.js';

const env = { SITE: memoryKV() };
let failures = 0;
let checks = 0;
const ok = (label: string, cond: boolean, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'BAD '} ${label}${detail ? ` — ${detail}` : ''}`);
};
const call = async (method: string, path: string, body?: unknown, key?: string) => {
  const r: Response = await handleApi(
    new Request('http://x' + path, {
      method,
      headers: { 'content-type': 'application/json', ...(key ? { 'x-edit-key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  return { status: r.status, body: await r.json() };
};
const plan = { rooms: [{ id: 'r1', poly: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }], openings: [], kind: 'living', name: '', note: '' }], items: [{ uid: 'a', itemId: 'seating-0', roomId: 'r1', x: 1, y: 1, rot: 0, colorIdx: 0 }], walls: [] };

(async () => {
  console.log('Projects:');
  const c = await call('POST', '/api/projects', { data: plan, title: 'Test flat' });
  ok('create returns an id and an edit key', c.status === 201 && /^[a-z0-9]+$/.test(c.body.id) && c.body.editKey?.length >= 16);
  const { id, editKey } = c.body;
  const g = await call('GET', `/api/projects/${id}`);
  ok('anyone with the link can read it', g.status === 200 && g.body.data.items.length === 1 && g.body.title === 'Test flat');
  ok('the edit key is never returned', !('keyHash' in g.body) && !JSON.stringify(g.body).includes(editKey));
  const ro = await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'data', data: plan }] });
  ok('changing it without the key is refused', ro.status === 403);
  const bad = await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'data', data: plan }] }, 'wrongkeywrongkey');
  ok('a wrong key is refused', bad.status === 403);
  const two = { ...plan, items: [...plan.items, { ...plan.items[0], uid: 'b', x: 2 }] };
  const u = await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'data', data: two }] }, editKey);
  ok('the key holder can save', u.status === 200 && u.body.data.items.length === 2);
  ok('a malformed plan is rejected', (await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'data', data: { rooms: 1 } }] }, editKey)).status === 400);
  ok('an unknown project is a 404', (await call('GET', '/api/projects/zzzzzzzzzzzz')).status === 404);

  console.log('\nComments and voting:');
  const cm = await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'comment', comment: { itemUid: 'a', author: 'Sam', text: 'Too big for this wall?' } }] }, editKey);
  ok('a comment pins to an item', cm.body.comments.length === 1 && cm.body.comments[0].itemUid === 'a' && cm.body.comments[0].author === 'Sam');
  ok('an empty comment is rejected', (await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'comment', comment: { text: '  ' } }] }, editKey)).status === 400);
  const v = await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'variant', variant: { name: 'Cosy', items: plan.items } }, { op: 'variant', variant: { name: 'Open', items: two.items } }] }, editKey);
  const [va, vb] = v.body.variants;
  ok('layouts can be saved for voting', v.body.variants.length === 2);
  await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'vote', variantId: va.id, voter: 'p1' }, { op: 'vote', variantId: va.id, voter: 'p2' }] }, editKey);
  const vv = await call('PUT', `/api/projects/${id}`, { ops: [{ op: 'vote', variantId: vb.id, voter: 'p1' }] }, editKey);
  ok('one vote per person: voting again moves it', vv.body.votes[va.id].length === 1 && vv.body.votes[vb.id].length === 1);

  console.log('\nWeekly challenge:');
  const wk = '2026-W49';
  const notMine = await call('POST', `/api/challenges/${wk}/entries`, { projectId: id, editKey: 'nope', name: 'X' });
  ok('only the owner can enter a plan', notMine.status === 403);
  const en = await call('POST', `/api/challenges/${wk}/entries`, { projectId: id, editKey, name: 'Sam' });
  ok('the owner can enter it', en.status === 200 && en.body.entries.length === 1 && en.body.entries[0].snapshot.items.length === 2);
  const again = await call('POST', `/api/challenges/${wk}/entries`, { projectId: id, editKey, name: 'Sam R' });
  ok('entering again updates the entry', again.body.entries.length === 1 && again.body.entries[0].name === 'Sam R');
  const eid = en.body.entries[0].id;
  const vote = await call('POST', `/api/challenges/${wk}/vote`, { entryId: eid, voter: 'v1' });
  ok('a vote counts', vote.body.entries[0].votes === 1 && vote.body.entries[0].mine === true);
  const unvote = await call('POST', `/api/challenges/${wk}/vote`, { entryId: eid, voter: 'v1' });
  ok('voting the same entry again takes it back', unvote.body.entries[0].votes === 0);
  ok('a malformed week is a 404', (await call('GET', '/api/challenges/thisweek')).status === 404);
  ok('other /api paths are left alone', (await handleApi(new Request('http://x/api/create-checkout', { method: 'POST' }), env)) === null);

  console.log(`\n${failures ? `${failures} CHECK(S) FAILED` : 'ALL CHECKS PASSED'} (${checks} total)`);
  process.exit(failures ? 1 : 0);
})();
