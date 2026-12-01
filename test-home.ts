/**
 * Does a filled plan read as one home rather than separate boxes?
 *
 * Fills every starter plan, on every tier, several times, and fails when:
 * - a piece stands (even partly) outside the room it belongs to, or an
 *   ornament sits on furniture in another room;
 * - a room cannot be reached from the front door through doorways;
 * - a bedroom is a corridor to another room, or the bathroom is only reached
 *   through the kitchen;
 * - the home has no front door, doors overlap, or furniture blocks a doorway;
 * - a door edge is left as a hole: every opening holds a door or is an open
 *   archway between two living spaces.
 */
import './test-dom-stub';
import { useStore } from './src/store';
import { LIBRARY } from './src/data/items';
import { STARTERS } from './src/data/starters';
import { rotRectInsidePoly, supportAt } from './src/logic/placement';
import { homeLinks, isPublic } from './src/logic/home';
import { pointInPoly, polyArea } from './src/logic/geometry';
import type { PlacedItem, Room, Tier } from './src/types';

const S = () => useStore.getState();
const BY = new Map(LIBRARY.map((f) => [f.id, f]));
const RUNS = Number(process.env.RUNS ?? 3);
const TIERS: Tier[] = ['free', 'pro', 'max'];

const fails = new Map<string, string[]>();
let checks = 0;
function check(label: string, cond: boolean, where: string) {
  checks++;
  if (cond) return;
  const l = fails.get(label) ?? [];
  l.push(where);
  fails.set(label, l);
}

const roomAt = (rooms: Room[], x: number, y: number) => rooms.find((r) => pointInPoly({ x, y }, r.poly));

for (const plan of STARTERS) {
  for (const tier of TIERS) {
    for (let run = 0; run < RUNS; run++) {
      const where = `${plan.id}/${tier}#${run}`;
      S().setTier(tier);
      S().loadStarter(plan.id);
      S().aiFill({ quiet: true, variety: run * 0.01 });
      const { rooms, items } = S();
      const byRoom = new Map(rooms.map((r) => [r.id, r]));
      const of = (i: PlacedItem) => BY.get(i.itemId)!;

      // ---- every piece in its own room
      for (const it of items) {
        const f = of(it);
        const room = byRoom.get(it.roomId)!;
        if (f.type === 'doors') continue;
        if (f.mount === 'floor' || f.mount === 'ceiling') {
          check('pieces stay inside their room', rotRectInsidePoly(room.poly, it.x, it.y, Math.max(0.01, f.w - 0.03), Math.max(0.01, f.d - 0.03), it.rot), `${where}: ${f.name} (${room.kind})`);
        } else {
          check('pieces stay inside their room', pointInPoly(it, room.poly), `${where}: ${f.name} (${room.kind})`);
        }
        if (f.mount === 'surface' && supportAt(items, BY, it.x, it.y) != null) {
          const under = items.find((o) => o.uid !== it.uid && of(o).mount === 'floor' && Math.abs(o.x - it.x) < of(o).w && Math.abs(o.y - it.y) < of(o).w && roomAt(rooms, o.x, o.y) === roomAt(rooms, it.x, it.y));
          check('ornaments sit on furniture in the same room', !!under, `${where}: ${f.name}`);
        }
      }

      // ---- a bathroom is a bathroom: toilet, shower or bath, basin; no lounge furniture
      for (const r of rooms.filter((x) => x.kind === 'bathroom')) {
        const fx = items.filter((i) => i.roomId === r.id).map(of).filter((f) => f.mount === 'floor' && !f.spec.rug);
        check('bathrooms have a toilet', fx.some((f) => f.type === 'toilet'), where);
        check('bathrooms have a shower or a bath', fx.some((f) => f.type === 'shower' || f.type === 'bathtub'), where);
        if (Math.abs(polyArea(r.poly)) >= 5) check('bathrooms have a basin', fx.some((f) => f.type === 'vanity'), where);
        const odd = fx.filter((f) => ['seating', 'tables', 'beds'].includes(f.type) || f.kind === 'bookcase');
        check('no lounge furniture in a bathroom', odd.length === 0, `${where}: ${odd.map((f) => f.name).join(', ')}`);
      }

      // ---- doors and circulation
      const links = homeLinks(rooms, items, BY);
      const front = links.filter((l) => l.b === null);
      check('the home has one front door', front.length === 1, `${where}: ${front.length}`);
      const root = front[0]?.a ?? rooms[0].id;
      const seen = new Set([root]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const l of links) {
          if (!l.b) continue;
          if (seen.has(l.a) !== seen.has(l.b)) {
            seen.add(l.a);
            seen.add(l.b);
            grew = true;
          }
        }
      }
      for (const r of rooms) check('every room is reachable from the front door', seen.has(r.id), `${where}: ${r.kind}`);
      const kindOf = (id: string | null) => (id ? byRoom.get(id)!.kind : 'outside');
      for (const r of rooms) {
        const mine = links.filter((l) => l.a === r.id || l.b === r.id);
        if (['bedroom', 'kids', 'guest', 'nursery'].includes(r.kind)) {
          const through = mine.filter((l) => {
            const other = kindOf(l.a === r.id ? l.b : l.a);
            return other !== 'bathroom' && other !== 'closet';
          });
          check('bedrooms are not corridors', through.length === 1, `${where}: ${r.kind} has ${through.length}`);
        }
        if (r.kind === 'bathroom') {
          const others = mine.map((l) => kindOf(l.a === r.id ? l.b : l.a));
          check('bathroom is not reached only through the kitchen', others.some((k) => k !== 'kitchen'), `${where}: ${others.join(',')}`);
        }
      }
      for (const l of links) {
        if (l.kind === 'arch') check('open archways only join living spaces', isPublic(kindOf(l.a)) && isPublic(kindOf(l.b)), `${where}: ${kindOf(l.a)}-${kindOf(l.b)}`);
      }

      // ---- door edges hold a door or are an archway; doors don't overlap or get blocked
      const doors = items.filter((i) => of(i).type === 'doors');
      for (let a = 0; a < doors.length; a++)
        for (let b = a + 1; b < doors.length; b++) {
          const d = Math.hypot(doors[a].x - doors[b].x, doors[a].y - doors[b].y);
          check('doors do not overlap', d >= (of(doors[a]).w + of(doors[b]).w) / 2 - 0.01, where);
        }
      for (const r of rooms)
        r.poly.forEach((a, k) => {
          if (r.openings[k] !== 'door') return;
          const b = r.poly[(k + 1) % r.poly.length];
          const served = links.some((l) => (l.a === r.id || l.b === r.id) && l.edges.some((e) => e.room === r.id && e.edge === k));
          check('every door edge is used', served, `${where}: ${r.kind} edge ${k}`);
          void a; void b;
        });
      for (const d of doors) {
        const f = of(d);
        for (const it of items) {
          const g = of(it);
          if (g.mount !== 'floor' || g.spec.rug || g.type === 'doors') continue;
          // the swing: a door-wide square either side of the leaf
          const r = (d.rot * Math.PI) / 180;
          const ux = Math.cos(r), uy = Math.sin(r);
          const px = it.x - d.x, py = it.y - d.y;
          const along = Math.abs(px * ux + py * uy);
          const across = Math.abs(-px * uy + py * ux);
          check('nothing stands in a doorway', !(along < f.w / 2 + 0.05 && across < Math.min(0.9, f.w) + 0.1), `${where}: ${g.name} at ${f.name}`);
        }
      }
    }
  }
}

// ---- re-filling one room leaves the rest of the home as it was
for (const plan of STARTERS) {
  S().setTier('free');
  S().loadStarter(plan.id);
  S().aiFill({ quiet: true });
  const sig = () => homeLinks(S().rooms, S().items, BY).map((l) => `${l.kind}:${[l.a, l.b].sort().join('-')}`).sort().join('|');
  const doors = () => S().items.filter((i) => BY.get(i.itemId)!.type === 'doors').length;
  const s0 = sig();
  const d0 = doors();
  for (const r of [...S().rooms]) {
    S().aiFill({ quiet: true, roomId: r.id });
    check('re-filling one room keeps the home\'s doorways', sig() === s0 && doors() === d0, `${plan.id}: refill ${r.kind}`);
  }
}

console.log(`whole home: ${checks} checks over ${STARTERS.length} plans × ${TIERS.length} tiers × ${RUNS} runs`);
for (const [label, where] of fails) console.log(`  BAD ${label}: ${where.length}× — e.g. ${where.slice(0, 3).join(' | ')}`);
if (fails.size) {
  console.log(`${[...fails.values()].reduce((s, l) => s + l.length, 0)} FAILURES`);
  process.exit(1);
}
console.log('ALL CHECKS PASSED');
