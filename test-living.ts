/**
 * Does AI Fill produce a living room a person would actually arrange?
 *
 * The other suites check rules one at a time. This one looks at the room the
 * way someone opening the 3D view does, and fails on the things that made a
 * real fill unusable: a second rug stacked on the first, a side table parked
 * where the coffee table belongs, chairs that can't talk to the sofa, a dresser
 * standing in for a TV unit, and all the furniture bunched in the middle third.
 *
 * Every shape is filled on every tier, several times over, because the fill
 * samples at random and the free plan has the fewest pieces to work with.
 */
import './test-dom-stub';
import { useStore } from './src/store';
import { LIBRARY } from './src/data/items';
import { isFlat, CEILING_LIGHT_SPACING } from './src/logic/placement';
import type { EdgeKind, FurnItem, PlacedItem, Tier, Vec2 } from './src/types';

const S = () => useStore.getState();
const BY = new Map(LIBRARY.map((f) => [f.id, f]));
const RUNS = Number(process.env.RUNS ?? 6);

type Shape = { name: string; poly: Vec2[]; open: EdgeKind[] };
const rect = (w: number, h: number, _open: EdgeKind[]): Vec2[] => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w, y: h },
  { x: 0, y: h },
];
const SHAPES: Shape[] = [
  // The room from the screenshot: long and narrow, door on a short wall.
  { name: '7.6x3.83 door-end', poly: rect(7.6, 3.83, []), open: ['wall', 'wall', 'window', 'door'] },
  { name: '6.2x4.7 door-long', poly: rect(6.2, 4.7, []), open: ['door', 'window', 'wall', 'wall'] },
  { name: '5x4.5', poly: rect(5, 4.5, []), open: ['wall', 'window', 'wall', 'door'] },
  { name: '4x3.6 small', poly: rect(4, 3.6, []), open: ['window', 'wall', 'door', 'wall'] },
  { name: '9x6 large', poly: rect(9, 6, []), open: ['window', 'wall', 'window', 'door'] },
  { name: '12x10 xl', poly: rect(12, 10, []), open: ['wall', 'window', 'wall', 'door'] },
  {
    name: 'L-shape',
    poly: [
      { x: 0, y: 0 },
      { x: 7, y: 0 },
      { x: 7, y: 3 },
      { x: 4, y: 3 },
      { x: 4, y: 6 },
      { x: 0, y: 6 },
    ],
    open: ['window', 'wall', 'wall', 'door', 'wall', 'wall'],
  },
];
const TIERS: Tier[] = ['free', 'pro', 'max'];

/** Kinds that have no business in a living room, whatever the tier. */
const FOREIGN = new Set([
  'dining', 'dresser', 'nightstand', 'desk', 'runner', 'wardrobe', 'armoire', 'vanity', 'stool', 'buffet',
]);
const RUGS = new Set(['arearug', 'roundrug']);
const SOFAS = new Set(['sofa', 'sectional']);
const CHAIRS = new Set(['accent', 'armchair', 'recliner']);

const fails = new Map<string, string[]>();
let checks = 0;
function check(label: string, cond: boolean, where: string) {
  checks++;
  if (cond) return;
  const l = fails.get(label) ?? [];
  l.push(where);
  fails.set(label, l);
}

const front = (rot: number): Vec2 => {
  const r = (rot * Math.PI) / 180;
  return { x: Math.sin(r), y: -Math.cos(r) };
};
const size = (f: FurnItem, rot: number) =>
  Math.round(((rot % 180) + 180) % 180) === 90 ? { w: f.d, d: f.w } : { w: f.w, d: f.d };
const box = (it: PlacedItem) => {
  const f = BY.get(it.itemId)!;
  const s = size(f, it.rot);
  return { x0: it.x - s.w / 2, x1: it.x + s.w / 2, y0: it.y - s.d / 2, y1: it.y + s.d / 2 };
};
const overlap = (a: PlacedItem, b: PlacedItem) => {
  const p = box(a);
  const q = box(b);
  return Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 0.02 && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > 0.02;
};
/** Clear distance between two footprints (0 when touching or overlapping). */
const gapBetween = (a: PlacedItem, b: PlacedItem) => {
  const p = box(a);
  const q = box(b);
  const dx = Math.max(0, Math.max(p.x0, q.x0) - Math.min(p.x1, q.x1));
  const dy = Math.max(0, Math.max(p.y0, q.y0) - Math.min(p.y1, q.y1));
  return Math.hypot(dx, dy);
};
function distSeg(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
/** Gap between an item's footprint and the nearest room edge. */
function wallGap(poly: Vec2[], it: PlacedItem) {
  const b = box(it);
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const c = poly[(i + 1) % poly.length];
    if (Math.abs(a.y - c.y) < 1e-6) {
      if (Math.min(a.x, c.x) < b.x1 - 0.05 && Math.max(a.x, c.x) > b.x0 + 0.05)
        best = Math.min(best, Math.min(Math.abs(b.y0 - a.y), Math.abs(b.y1 - a.y)));
    } else if (Math.abs(a.x - c.x) < 1e-6) {
      if (Math.min(a.y, c.y) < b.y1 - 0.05 && Math.max(a.y, c.y) > b.y0 + 0.05)
        best = Math.min(best, Math.min(Math.abs(b.x0 - a.x), Math.abs(b.x1 - a.x)));
    }
  }
  return best;
}

/** How many room edges an item's footprint is within 0.3 m of. */
function wallsNear(poly: Vec2[], it: PlacedItem) {
  const b = box(it);
  let n = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const c = poly[(i + 1) % poly.length];
    const horiz = Math.abs(a.y - c.y) < 1e-6;
    const lo = horiz ? Math.min(a.x, c.x) : Math.min(a.y, c.y);
    const hi = horiz ? Math.max(a.x, c.x) : Math.max(a.y, c.y);
    const [s0, s1] = horiz ? [b.x0, b.x1] : [b.y0, b.y1];
    if (hi < s0 || lo > s1) continue;
    const gap = horiz ? Math.min(Math.abs(b.y0 - a.y), Math.abs(b.y1 - a.y)) : Math.min(Math.abs(b.x0 - a.x), Math.abs(b.x1 - a.x));
    if (gap <= 0.3) n++;
  }
  return n;
}

function fill(shape: Shape, tier: Tier) {
  S().clearRoom();
  S().askRoom(null);
  S().setMode('draw');
  S().setTier(tier);
  S().addRoom(shape.poly, shape.open);
  const room = S().rooms[0];
  S().describeRoom(room.id, { name: '', kind: 'living', note: '' });
  S().clearItems();
  S().aiFill();
  return { room, items: S().items.filter((i) => i.roomId === room.id) };
}

for (const shape of SHAPES) {
  for (const tier of TIERS) {
    for (let run = 0; run < RUNS; run++) {
      const where = `${shape.name}/${tier}#${run}`;
      const { room, items } = fill(shape, tier);
      const poly = room.poly;
      const of = (it: PlacedItem) => BY.get(it.itemId)!;
      const kindOf = (k: string) => items.filter((i) => of(i).kind === k);
      const floor = items.filter((i) => of(i).mount === 'floor');
      const solid = floor.filter((i) => !isFlat(of(i)));

      // 1 — nothing foreign, one floor rug, no overlaps between solid pieces.
      const foreign = items.filter((i) => FOREIGN.has(of(i).kind));
      check('no off-kind pieces (dining chair, dresser, runner…)', foreign.length === 0,
        `${where}: ${foreign.map((i) => of(i).name).join(', ')}`);
      const rugs = floor.filter((i) => isFlat(of(i)) && RUGS.has(of(i).kind));
      const sofas = items.filter((i) => SOFAS.has(of(i).kind));
      check('one floor rug per seating group', rugs.length <= Math.max(1, sofas.length), `${where}: ${rugs.length} rugs, ${sofas.length} sofas`);
      const flats = floor.filter((i) => isFlat(of(i)));
      for (let a = 0; a < flats.length; a++)
        for (let b = a + 1; b < flats.length; b++)
          check('flat textiles never stack', !overlap(flats[a], flats[b]), `${where}: ${of(flats[a]).name} × ${of(flats[b]).name}`);
      for (let a = 0; a < solid.length; a++)
        for (let b = a + 1; b < solid.length; b++)
          check('no furniture overlaps', !overlap(solid[a], solid[b]), `${where}: ${of(solid[a]).name} × ${of(solid[b]).name}`);

      // 2 — the seating group(s). Each piece is judged against its own group:
      // the nearest sofa for tables, the nearest coffee table for seats.
      check('has a sofa', sofas.length > 0, where);
      if (!sofas.length) continue;
      const nearest = (it: PlacedItem, pool: PlacedItem[]) =>
        pool.reduce((b, o) => (Math.hypot(o.x - it.x, o.y - it.y) < Math.hypot(b.x - it.x, b.y - it.y) ? o : b));
      const coffees = kindOf('coffee');
      check('has a coffee table', coffees.length > 0, where);
      for (const sofa of sofas) {
        check('sofa backs onto a wall', wallGap(poly, sofa) <= 0.2, `${where}: gap ${wallGap(poly, sofa).toFixed(2)}`);
      }
      for (const coffee of coffees) {
        const sofa = nearest(coffee, sofas);
        const sf = front(sofa.rot);
        const rel = { x: coffee.x - sofa.x, y: coffee.y - sofa.y };
        const ahead = rel.x * sf.x + rel.y * sf.y;
        const lateral = Math.abs(rel.x * sf.y - rel.y * sf.x);
        check('coffee table is in front of the sofa', ahead > 0 && lateral <= 0.3, `${where}: ahead ${ahead.toFixed(2)} lateral ${lateral.toFixed(2)}`);
        const g = gapBetween(sofa, coffee);
        check('coffee table 35–50 cm from the sofa', g >= 0.33 && g <= 0.52, `${where}: ${g.toFixed(2)} m`);
      }
      for (const side of kindOf('side')) {
        const sofa = nearest(side, sofas);
        const sf = front(sofa.rot);
        const rel = { x: side.x - sofa.x, y: side.y - sofa.y };
        const ahead = rel.x * sf.x + rel.y * sf.y;
        const g = gapBetween(sofa, side);
        check('side tables sit at the sofa ends', g <= 0.25 && ahead < 0.5, `${where}: gap ${g.toFixed(2)} ahead ${ahead.toFixed(2)}`);
      }
      const anchors = coffees.length ? coffees : sofas;
      for (const ch of items.filter((i) => CHAIRS.has(of(i).kind) || of(i).kind === 'loveseat')) {
        const anchor = nearest(ch, anchors);
        const d = { x: anchor.x - ch.x, y: anchor.y - ch.y };
        const len = Math.hypot(d.x, d.y);
        const fr = front(ch.rot);
        const dot = (fr.x * d.x + fr.y * d.y) / (len || 1);
        check('chairs and loveseat face the group', dot > 0.6, `${where}: ${of(ch).name} dot ${dot.toFixed(2)}`);
        check('chairs and loveseat within talking distance', len <= 2.6, `${where}: ${of(ch).name} ${len.toFixed(2)} m`);
      }
      for (const st of items.filter((i) => ['ottoman', 'pouf'].includes(of(i).kind))) {
        const anchor = nearest(st, anchors);
        check('ottoman or pouf belongs to the group', Math.hypot(anchor.x - st.x, anchor.y - st.y) <= 2.0,
          `${where}: ${Math.hypot(anchor.x - st.x, anchor.y - st.y).toFixed(2)} m`);
      }
      for (const rug of rugs) {
        if (!coffees.length) break;
        const coffee = nearest(rug, coffees);
        const sofa = nearest(coffee, sofas);
        const r = box(rug);
        const c = box(coffee);
        check('rug sits under the coffee table', c.x0 >= r.x0 - 0.05 && c.x1 <= r.x1 + 0.05 && c.y0 >= r.y0 - 0.05 && c.y1 <= r.y1 + 0.05, where);
        check('rug reaches under the sofa front', overlap(rug, sofa), where);
      }
      for (const lamp of items.filter((i) => of(i).type === 'floorlamp' && of(i).mount === 'floor')) {
        const near = Math.min(...solid.filter((o) => o.uid !== lamp.uid && of(o).type === 'seating').map((o) => gapBetween(lamp, o)), Infinity);
        const bySide = Math.min(...kindOf('side').map((o) => gapBetween(lamp, o)), Infinity);
        // Rule 1 keeps every light 3 m from the next, so with a pendant over the
        // coffee table a lamp often can't stand by the sofa; lighting a corner
        // is the other place a floor lamp belongs.
        check('floor lamp stands beside a seat or lights a corner', near <= 0.6 || bySide <= 0.3 || wallsNear(poly, lamp) >= 2,
          `${where}: ${near.toFixed(2)} m, ${wallsNear(poly, lamp)} walls`);
      }

      // 3 — the rest of the room.
      for (const p of items.filter((i) => ['floorplants', 'trees'].includes(of(i).type) && of(i).mount === 'floor')) {
        check('floor plants stand by a wall', wallGap(poly, p) <= 0.35, `${where}: ${of(p).name} ${wallGap(poly, p).toFixed(2)}`);
      }
      const edges = poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], kind: room.openings[i] ?? 'wall' }));
      for (const w of items.filter((i) => of(i).mount === 'wall')) {
        const e = edges.reduce((best, e) => (distSeg(w, e.a, e.b) < distSeg(w, best.a, best.b) ? e : best));
        if (of(w).spec.windowPref) check('curtains hang at a window', e.kind === 'window', `${where}: ${of(w).name} on ${e.kind}`);
        else if (of(w).type === 'walldecor') check('wall decor hangs on a solid wall', e.kind === 'wall', `${where}: ${of(w).name} on ${e.kind}`);
      }
      const pendant = kindOf('pendant')[0];
      const coffee = coffees[0];
      if (pendant && coffee)
        check('pendant hangs over the coffee table', Math.hypot(pendant.x - coffee.x, pendant.y - coffee.y) <= 0.6, where);
      // Lights stay the rule's distance apart (the fill's own rule 1 — the
      // composer must not break it to get a lamp beside the sofa).
      const lights = items.filter((i) => ['ceilight', 'walllight', 'floorlamp'].includes(of(i).type));
      for (let a = 0; a < lights.length; a++)
        for (let b = a + 1; b < lights.length; b++)
          check('lights keep their spacing', Math.hypot(lights[a].x - lights[b].x, lights[a].y - lights[b].y) >= CEILING_LIGHT_SPACING - 1e-6, where);

      // 4 — spread: in a long room no third is left bare.
      const xs = poly.map((p) => p.x);
      const ys = poly.map((p) => p.y);
      const W = Math.max(...xs) - Math.min(...xs);
      const H = Math.max(...ys) - Math.min(...ys);
      const long = Math.max(W, H);
      if (long >= 6 && shape.poly.length === 4) {
        const axis = W >= H ? 'x' : 'y';
        const lo = axis === 'x' ? Math.min(...xs) : Math.min(...ys);
        const thirds = [0, 0, 0];
        for (const it of solid) {
          const v = (axis === 'x' ? it.x : it.y) - lo;
          thirds[Math.min(2, Math.max(0, Math.floor(v / (long / 3))))]++;
        }
        check('no third of a long room is left bare', thirds.every((n) => n > 0), `${where}: ${thirds.join('/')}`);
      }
    }
  }
}

console.log(`living-room layout: ${checks} checks over ${SHAPES.length} shapes × ${TIERS.length} tiers × ${RUNS} runs`);
for (const [label, where] of fails) {
  console.log(`  BAD ${label}: ${where.length}× — e.g. ${where.slice(0, 3).join(' | ')}`);
}
if (fails.size) {
  console.log(`${[...fails.values()].reduce((s, l) => s + l.length, 0)} FAILURES`);
  process.exit(1);
}
console.log('ALL CHECKS PASSED');
