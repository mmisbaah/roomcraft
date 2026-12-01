/**
 * Do bedrooms and kitchens come out the way a person would arrange them?
 *
 * The companion to test-living.ts. Fails on the problems a real fill showed:
 * a bed floating with its headboard against nothing, one nightstand on the far
 * side of the room, cushions stood on the dresser, a 1.8 m cabinet run sticking
 * out of the wall like a peninsula, a fridge turned side-on in front of a
 * window, a plant on top of the fridge, a runner under the units and an
 * under-cabinet light on a bare wall. Every shape, every tier, several runs.
 */
import './test-dom-stub';
import { useStore } from './src/store';
import { LIBRARY } from './src/data/items';
import { CEILING_LIGHT_SPACING, isFlat } from './src/logic/placement';
import type { EdgeKind, FurnItem, PlacedItem, RoomKind, Tier, Vec2 } from './src/types';

const S = () => useStore.getState();
const BY = new Map(LIBRARY.map((f) => [f.id, f]));
const RUNS = Number(process.env.RUNS ?? 5);
const rect = (w: number, h: number): Vec2[] => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w, y: h },
  { x: 0, y: h },
];
type Shape = { name: string; kind: RoomKind; poly: Vec2[]; open: EdgeKind[] };
const L = (a: number, b: number, c: number, d: number): Vec2[] => [
  { x: 0, y: 0 },
  { x: a, y: 0 },
  { x: a, y: b },
  { x: c, y: b },
  { x: c, y: d },
  { x: 0, y: d },
];
const SHAPES: Shape[] = [
  // The bedroom from the screenshot: 7.73 x 4.02, window bottom, door right.
  { name: 'bed 7.73x4.02', kind: 'bedroom', poly: rect(7.73, 4.02), open: ['wall', 'door', 'window', 'wall'] },
  { name: 'bed 4x3.5', kind: 'bedroom', poly: rect(4, 3.5), open: ['window', 'wall', 'wall', 'door'] },
  // The narrow one from the second screenshot: 12 m², about 5.77 x 2.08.
  { name: 'bed narrow 5.77x2.08', kind: 'bedroom', poly: rect(5.77, 2.08), open: ['wall', 'door', 'window', 'wall'] },
  { name: 'bed 5x4.5', kind: 'bedroom', poly: rect(5, 4.5), open: ['wall', 'window', 'door', 'wall'] },
  { name: 'bed L', kind: 'bedroom', poly: L(6, 3, 3.5, 5.5), open: ['window', 'wall', 'wall', 'door', 'wall', 'wall'] },
  { name: 'guest 4.5x3.5', kind: 'guest', poly: rect(4.5, 3.5), open: ['wall', 'wall', 'window', 'door'] },
  { name: 'kids 4x4', kind: 'kids', poly: rect(4, 4), open: ['window', 'door', 'wall', 'wall'] },
  // The demo kitchen from the screenshot: 4.2 x 3.8, windows top and bottom.
  { name: 'kitchen demo', kind: 'kitchen', poly: rect(4.2, 3.8), open: ['window', 'wall', 'window', 'door'] },
  { name: 'kitchen 3x2.6', kind: 'kitchen', poly: rect(3, 2.6), open: ['wall', 'wall', 'window', 'door'] },
  { name: 'kitchen 5.5x4.5', kind: 'kitchen', poly: rect(5.5, 4.5), open: ['wall', 'window', 'wall', 'door'] },
  { name: 'kitchen galley', kind: 'kitchen', poly: rect(2.6, 5), open: ['door', 'wall', 'window', 'wall'] },
  { name: 'kitchen L', kind: 'kitchen', poly: L(5, 2.6, 2.6, 5), open: ['wall', 'window', 'wall', 'wall', 'door', 'wall'] },
];
const TIERS: Tier[] = ['free', 'pro', 'max'];

const FOREIGN: Record<string, Set<string>> = {
  bedroom: new Set(['sofa', 'sectional', 'dining', 'coffee', 'media', 'fridge', 'runner', 'stool', 'basecab']),
  guest: new Set(['sofa', 'sectional', 'dining', 'coffee', 'media', 'fridge', 'runner', 'stool']),
  kids: new Set(['sofa', 'sectional', 'coffee', 'media', 'fridge', 'runner', 'stool']),
  kitchen: new Set(['dresser', 'nightstand', 'wardrobe', 'armoire', 'sofa', 'sectional', 'media', 'platform', 'panel', 'upholstered', 'canopy', 'sleigh']),
};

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
const overlap = (a: PlacedItem, b: PlacedItem, slack = 0.02) => {
  const p = box(a);
  const q = box(b);
  return Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > slack && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > slack;
};
const gapBetween = (a: PlacedItem, b: PlacedItem) => {
  const p = box(a);
  const q = box(b);
  return Math.hypot(Math.max(0, Math.max(p.x0, q.x0) - Math.min(p.x1, q.x1)), Math.max(0, Math.max(p.y0, q.y0) - Math.min(p.y1, q.y1)));
};

/**
 * The room edge directly behind a piece (opposite its front), and how far its
 * back is from it — Infinity when its back faces no wall at all.
 */
function backWall(poly: Vec2[], kinds: EdgeKind[], it: PlacedItem): { gap: number; kind: EdgeKind | null; len: number } {
  const b = box(it);
  const fr = front(it.rot);
  let best = { gap: Infinity, kind: null as EdgeKind | null, len: 0 };
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const c = poly[(i + 1) % poly.length];
    const horiz = Math.abs(a.y - c.y) < 1e-6;
    const vert = Math.abs(a.x - c.x) < 1e-6;
    if (horiz && Math.abs(fr.y) > 0.5) {
      const lo = Math.min(a.x, c.x);
      const hi = Math.max(a.x, c.x);
      if (Math.min(b.x1, hi) - Math.max(b.x0, lo) < (b.x1 - b.x0) * 0.5) continue;
      const g = fr.y > 0 ? b.y0 - a.y : a.y - b.y1; // wall behind = opposite the front
      if (g >= -0.02 && g < best.gap) best = { gap: g, kind: kinds[i] ?? 'wall', len: hi - lo };
    } else if (vert && Math.abs(fr.x) > 0.5) {
      const lo = Math.min(a.y, c.y);
      const hi = Math.max(a.y, c.y);
      if (Math.min(b.y1, hi) - Math.max(b.y0, lo) < (b.y1 - b.y0) * 0.5) continue;
      const g = fr.x > 0 ? b.x0 - a.x : a.x - b.x1;
      if (g >= -0.02 && g < best.gap) best = { gap: g, kind: kinds[i] ?? 'wall', len: hi - lo };
    }
  }
  return best;
}
function distSeg(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function fill(shape: Shape, tier: Tier) {
  S().clearRoom();
  S().askRoom(null);
  S().setMode('draw');
  S().setTier(tier);
  S().addRoom(shape.poly, shape.open);
  const room = S().rooms[0];
  S().describeRoom(room.id, { name: '', kind: shape.kind, note: '' });
  S().clearItems();
  S().aiFill();
  return { room, items: S().items.filter((i) => i.roomId === room.id), toast: S().toast ?? '' };
}

for (const shape of SHAPES) {
  for (const tier of TIERS) {
    for (let run = 0; run < RUNS; run++) {
      const where = `${shape.name}/${tier}#${run}`;
      const { room, items, toast } = fill(shape, tier);
      const poly = room.poly;
      const kinds = room.openings;
      const of = (it: PlacedItem) => BY.get(it.itemId)!;
      const floor = items.filter((i) => of(i).mount === 'floor');
      const solid = floor.filter((i) => !isFlat(of(i)));

      // Shared: nothing foreign, no overlaps, casegoods back to a wall, lights apart,
      // nothing stood on a tall unit, cushions only on beds.
      const foreign = items.filter((i) => FOREIGN[shape.kind]?.has(of(i).kind));
      check('no off-kind pieces', foreign.length === 0, `${where}: ${foreign.map((i) => of(i).name).join(', ')}`);
      for (let a = 0; a < solid.length; a++)
        for (let b = a + 1; b < solid.length; b++)
          check('no furniture overlaps', !overlap(solid[a], solid[b]), `${where}: ${of(solid[a]).name} × ${of(solid[b]).name}`);
      for (const it of solid) {
        const f = of(it);
        if (f.type !== 'storage' && f.type !== 'kitchen') continue;
        if (['island', 'peninsula', 'cart'].includes(f.kind)) continue;
        const bw = backWall(poly, kinds, it);
        check('cabinets and units stand back to a wall', bw.gap <= 0.12, `${where}: ${f.name} back gap ${bw.gap.toFixed(2)}`);
      }
      const lights = items.filter((i) => ['ceilight', 'walllight', 'floorlamp'].includes(of(i).type));
      for (let a = 0; a < lights.length; a++)
        for (let b = a + 1; b < lights.length; b++)
          check('lights keep their spacing', Math.hypot(lights[a].x - lights[b].x, lights[a].y - lights[b].y) >= CEILING_LIGHT_SPACING - 1e-6, where);
      for (const s of items.filter((i) => of(i).mount === 'surface')) {
        const under = solid.find((o) => {
          const b = box(o);
          return s.x >= b.x0 - 0.03 && s.x <= b.x1 + 0.03 && s.y >= b.y0 - 0.03 && s.y <= b.y1 + 0.03;
        });
        if (under) check('nothing stands on a tall unit', of(under).h <= 1.1 || of(under).type === 'beds', `${where}: ${of(s).name} on ${of(under).name}`);
        if (of(s).type === 'textiles')
          check('cushions only on beds', !!under && of(under).type === 'beds', `${where}: ${of(s).name} on ${under ? of(under).name : 'nothing'}`);
      }

      // Every door opening gets a door, lying along the wall, inside it, swinging in.
      const doors = items.filter((i) => of(i).type === 'doors');
      poly.forEach((a, k) => {
        if ((kinds[k] ?? 'wall') !== 'door') return;
        const b = poly[(k + 1) % poly.length];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const inEdge = doors.filter((d) => distSeg(d, a, b) <= 0.1);
        check('every door opening has a door', inEdge.length === 1, `${where}: edge ${k} has ${inEdge.length}`);
        for (const d of inEdge) {
          const f = of(d);
          const fr = front(d.rot);
          const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
          check('door leaf lies along its wall', Math.abs(fr.x * u.x + fr.y * u.y) < 0.01, `${where}: rot ${d.rot}`);
          check('door fits between the corners', f.w <= len - 0.2, `${where}: ${f.name} ${f.w} in ${len.toFixed(2)}`);
          const c = poly.reduce((s, p) => ({ x: s.x + p.x / poly.length, y: s.y + p.y / poly.length }), { x: 0, y: 0 });
          check('door swings into the room', fr.x * (c.x - d.x) + fr.y * (c.y - d.y) > 0, where);
        }
      });
      check('no stray doors', doors.every((d) => poly.some((a, k) => (kinds[k] ?? 'wall') === 'door' && distSeg(d, a, poly[(k + 1) % poly.length]) <= 0.1)), where);
      for (const d of doors)
        for (const it of solid)
          check('nothing stands in a doorway', Math.hypot(it.x - d.x, it.y - d.y) > 0.5, `${where}: ${of(it).name}`);

      if (shape.kind !== 'kitchen') {
        // ---- bedroom
        const bed = items.find((i) => of(i).type === 'beds');
        if (!bed) {
          // Kids' rooms may take a bunk bed instead of a bed.
          check('has a bed', shape.kind === 'kids' && items.some((i) => of(i).kind === 'bunk'), where);
          continue;
        }
        const bw = backWall(poly, kinds, bed);
        check('headboard against a wall', bw.gap <= 0.1, `${where}: gap ${bw.gap.toFixed(2)}`);
        check('headboard on a solid wall', bw.kind === 'wall', `${where}: ${bw.kind}`);
        const stands = items.filter((i) => of(i).kind === 'nightstand');
        // A pair, wherever the head wall has room for one either side.
        const roomForPair = bw.len >= of(bed).w + 2 * 0.55;
        check('nightstands come as a pair', stands.length >= 2 || shape.kind !== 'bedroom' || !roomForPair, `${where}: ${stands.length}`);
        const bf = front(bed.rot);
        for (const ns of stands) {
          const rel = { x: ns.x - bed.x, y: ns.y - bed.y };
          const ahead = rel.x * bf.x + rel.y * bf.y; // negative = towards the head
          check('nightstands flank the head of the bed', gapBetween(ns, bed) <= 0.2 && ahead < 0, `${where}: gap ${gapBetween(ns, bed).toFixed(2)} ahead ${ahead.toFixed(2)}`);
        }
        const rug = floor.find((i) => isFlat(of(i)) && ['arearug', 'roundrug'].includes(of(i).kind));
        if (rug) check('rug lies under the bed', overlap(rug, bed, 0.2), where);
        const art = items.find((i) => of(i).kind === 'artwork');
        if (art && bw.gap <= 0.1) {
          const behind = { x: bed.x - bf.x * (size(of(bed), bed.rot).d / 2), y: bed.y - bf.y * (size(of(bed), bed.rot).d / 2) };
          // Measured from the headboard, whichever axis the bed lies on.
          const sz = size(of(bed), bed.rot);
          const half = (Math.abs(bf.x) * sz.w + Math.abs(bf.y) * sz.d) / 2;
          behind.x = bed.x - bf.x * half;
          behind.y = bed.y - bf.y * half;
          check('art hangs over the headboard', Math.hypot(art.x - behind.x, art.y - behind.y) <= 1.05, `${where}: ${Math.hypot(art.x - behind.x, art.y - behind.y).toFixed(2)} m`);
        }
      } else {
        // ---- kitchen
        const units = solid.filter((i) => of(i).type === 'kitchen' && !['island', 'peninsula', 'cart'].includes(of(i).kind));
        for (const k of ['fridge', 'sinkbase', 'range'])
          check('has a fridge, a sink and a cooker on every tier', units.some((u) => of(u).kind === k || (k === 'range' && of(u).kind === 'cooktop')), `${where}: no ${k}`);
        for (const u of units) {
          if (units.length > 1)
            check('units join up into a run', units.some((o) => o !== u && gapBetween(o, u) <= 0.06), `${where}: ${of(u).name} stands alone`);
          if (of(u).h >= 1.2) check('tall units never in front of a window', backWall(poly, kinds, u).kind !== 'window', `${where}: ${of(u).name}`);
        }
        const runner = floor.find((i) => of(i).kind === 'runner');
        if (runner) for (const u of solid) check('runner lies clear of the units', !overlap(runner, u), `${where}: under ${of(u).name}`);
        const island = solid.find((i) => ['island', 'peninsula'].includes(of(i).kind));
        if (island) for (const u of units) check('island keeps a walkway from the run', gapBetween(island, u) >= 0.9, `${where}: ${gapBetween(island, u).toFixed(2)} m`);
        for (const w of items.filter((i) => of(i).mount === 'wall' && ['hood', 'wallcab', 'undercab', 'backsplash', 'microwave'].includes(of(i).kind))) {
          const e = poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], kind: kinds[i] ?? 'wall' })).reduce((best, e) => (distSeg(w, e.a, e.b) < distSeg(w, best.a, best.b) ? e : best));
          check('wall units hang on solid wall', e.kind === 'wall', `${where}: ${of(w).name} on ${e.kind}`);
          check('wall units hang over a unit', units.some((u) => Math.hypot(u.x - w.x, u.y - w.y) <= Math.max(of(u).w, of(u).d) / 2 + 0.5), `${where}: ${of(w).name}`);
        }
        check('nothing reported as not fitting', !/didn't fit/.test(toast) || shape.name === 'kitchen 3x2.6', `${where}: ${toast}`);
      }
    }
  }
}

console.log(`bedroom/kitchen layout: ${checks} checks over ${SHAPES.length} shapes × ${TIERS.length} tiers × ${RUNS} runs`);
for (const [label, where] of fails) console.log(`  BAD ${label}: ${where.length}× — e.g. ${where.slice(0, 3).join(' | ')}`);
if (fails.size) {
  console.log(`${[...fails.values()].reduce((s, l) => s + l.length, 0)} FAILURES`);
  process.exit(1);
}
console.log('ALL CHECKS PASSED');
