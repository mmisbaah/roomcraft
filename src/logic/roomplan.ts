// Bedroom and kitchen composers — the same idea as the living-room composer
// (livingplan.ts): the pieces that only make sense in relation to each other
// are laid out together, as one arrangement, before anything else is placed.
//
//  - Bedroom: the bed's head against a solid wall, a nightstand either side,
//    the rug under the lower two-thirds of the bed, a bench at its foot.
//  - Kitchen: the units in one continuous run with their backs to the walls
//    (turning a corner when one wall isn't enough), tall units at the ends of
//    the run and never in front of a window, an island only where it leaves a
//    walkway all round, a runner in front of the sink, and the wall units,
//    hood and under-cabinet lights over the units they belong to.
import type { FurnItem, PlacedItem, Vec2 } from '../types';
import { clamp01, distPointSeg, polyCentroid, rotatedSize } from './geometry';
import { inwardNormal, isFlat, snapRot, type EdgeInfo } from './placement';
import { openFit, rayToPoly } from './livingplan';

const WALL_GAP = 0.03;

type Placed = { placed: PlacedItem[]; dropped: PlacedItem[] };

interface Wall {
  i: number;
  a: Vec2;
  b: Vec2;
  u: Vec2;
  n: Vec2;
  len: number;
  kind: EdgeInfo['kind'];
}

/** The room's own walls that furniture can back onto, axis-aligned only. */
function wallsOf(poly: Vec2[], edges: EdgeInfo[]): Wall[] {
  const out: Wall[] = [];
  for (let i = 0; i < poly.length; i++) {
    const e = edges[i];
    if (!e) continue;
    if (Math.abs(e.a.x - e.b.x) > 1e-6 && Math.abs(e.a.y - e.b.y) > 1e-6) continue;
    const n = inwardNormal(poly, e.a, e.b);
    if (!n) continue;
    const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    out.push({ i, a: e.a, b: e.b, u: { x: (e.b.x - e.a.x) / len, y: (e.b.y - e.a.y) / len }, n, len, kind: e.kind });
  }
  return out;
}

const at = (w: Wall, t: number, dep: number): Vec2 => ({
  x: w.a.x + w.u.x * t + w.n.x * dep,
  y: w.a.y + w.u.y * t + w.n.y * dep,
});

// ---------------------------------------------------------------------------
// Bedroom
// ---------------------------------------------------------------------------

const BED_TYPES = new Set(['beds']);

export function isBedGroupPiece(f: FurnItem): boolean {
  if (f.mount !== 'floor') return false;
  if (BED_TYPES.has(f.type)) return true;
  if (f.type === 'storage' && f.kind === 'nightstand') return true;
  if (f.type === 'seating' && f.kind === 'bench') return true;
  return isFlat(f) && (f.kind === 'arearug' || f.kind === 'roundrug');
}

/**
 * Lay out the bed group. Null when no wall takes the bed, in which case the
 * caller falls back to the general fill.
 */
export function composeBedGroup(
  poly: Vec2[],
  edges: EdgeInfo[],
  others: PlacedItem[],
  byId: Map<string, FurnItem>,
  pieces: PlacedItem[],
  /** Random spread in the layout score: 0.05 normally; Shuffle asks for more. */
  jitter = 0.05,
): Placed | null {
  const F = (p: PlacedItem) => byId.get(p.itemId)!;
  const bed = pieces.find((p) => BED_TYPES.has(F(p).type));
  if (!bed) return null;
  const bf = F(bed);
  const stands = pieces.filter((p) => F(p).kind === 'nightstand');
  const rug = pieces.find((p) => isFlat(F(p)));
  const bench = pieces.find((p) => F(p).kind === 'bench');
  const doors = edges.filter((e) => e.kind === 'door');
  const center = polyCentroid(poly);
  let best: { score: number; placed: PlacedItem[] } | null = null;
  // The normal standard first; a room too narrow for it gets the bed tucked
  // into a corner with whatever side access the room allows, which still
  // beats a bed floating in the middle of the floor.
  // Last resort, a wide bed in a room barely wider than it: head to the short
  // wall with no side access to speak of. Still against a wall, never adrift.
  for (const [minSide, minFoot] of [[0.45, 0.6], [0.28, 0.45], [0, 0.45]]) {
    if (best) break;
  for (const w of wallsOf(poly, edges)) {
    if (w.kind === 'door') continue;
    if (w.len < bf.w + 0.1) continue;
    const ts = new Set<number>([w.len / 2]);
    // Every 25 cm along the wall, plus tucked into either corner (3 cm off the
    // side wall: a footprint exactly on the outline reads as outside the room).
    ts.add(bf.w / 2 + 0.03);
    ts.add(w.len - bf.w / 2 - 0.03);
    for (let t = bf.w / 2 + 0.03; t <= w.len - bf.w / 2 - 0.03 + 1e-6; t += 0.25) ts.add(Math.round(t * 100) / 100);
    for (const t of ts) {
      const placed: PlacedItem[] = [];
      const put = (p: PlacedItem, lat: number, dep: number, rot: number, flat = false) => {
        const q = at(w, t + lat, dep);
        if (!openFit(poly, edges, [...others, ...placed], byId, F(p), q.x, q.y, rot, p.uid, flat ? { skipOverlap: true } : undefined)) return false;
        placed.push({ ...p, x: q.x, y: q.y, rot });
        return true;
      };
      const rot = snapRot(w.n); // the foot points into the room
      if (!put(bed, 0, WALL_GAP + bf.d / 2, rot)) continue;
      let score = 0;
      // Room to walk round the foot of the bed.
      // Measured from the wall, inside the room: a ray started past the foot
      // can start outside a shallow room and report nonsense.
      const foot = rayToPoly(poly, at(w, t, 0.01), w.n) - 0.01 - (WALL_GAP + bf.d);
      if (foot < minFoot) continue;
      score += clamp01((foot - 0.6) / 0.6);
      // Nightstands flush with the head wall, one each side.
      const sides = [1, -1];
      for (const ns of stands) {
        const f = F(ns);
        for (const s of [...sides]) {
          if (put(ns, s * (bf.w / 2 + 0.06 + f.w / 2), WALL_GAP + f.d / 2, rot)) {
            sides.splice(sides.indexOf(s), 1);
            score += 2;
            break;
          }
        }
      }
      // Room to get into bed on at least one side.
      const mid = at(w, t, WALL_GAP + bf.d * 0.6);
      const sideRoom = Math.max(
        rayToPoly(poly, mid, w.u) - bf.w / 2,
        rayToPoly(poly, mid, { x: -w.u.x, y: -w.u.y }) - bf.w / 2,
      );
      // In a narrow room the bed goes into the corner with one side open;
      // 45 cm is tight but it's how a 2 m-wide room is furnished.
      if (sideRoom < minSide) continue;
      // One usable side beats two useless slivers: in a narrow room this pulls
      // the bed into the corner.
      score += 2 * clamp01(sideRoom / 0.6);
      // Bench across the foot, when it still leaves a walkway beyond it.
      if (bench) {
        const f = F(bench);
        if (foot - f.d - 0.08 >= 0.7 && put(bench, 0, WALL_GAP + bf.d + 0.08 + f.d / 2, rot)) score += 1;
      }
      // Rug across the bed, under its lower two-thirds.
      if (rug) {
        const f = F(rug);
        for (const turn of [90, 0]) {
          const across = turn === 0 ? f.w : f.d;
          const deep = turn === 0 ? f.d : f.w;
          if (across < bf.w) continue;
          const near = WALL_GAP + bf.d / 3;
          // Centred on the bed if it fits, otherwise nudged in from a wall.
          let laid = false;
          for (const lat of [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3, 0.45, -0.45]) {
            if (put(rug, lat, near + deep / 2, (rot + turn) % 360, true)) {
              laid = true;
              break;
            }
          }
          if (laid) {
            score += 1;
            break;
          }
        }
      }
      // A solid wall behind the headboard, never a window; away from the door.
      score += w.kind === 'wall' ? 3 : -2;
      if (doors.length) {
        const mid2 = at(w, t, WALL_GAP + bf.d / 2);
        score += 0.8 * clamp01(Math.min(...doors.map((d) => distPointSeg(mid2, d.a, d.b))) / 3);
      }
      score -= 0.6 * Math.abs(t - w.len / 2) / (w.len / 2 + 1e-6);
      const mid3 = at(w, t, WALL_GAP + bf.d / 2);
      score -= 0.1 * Math.hypot(mid3.x - center.x, mid3.y - center.y);
      score += Math.random() * jitter;
      if (!best || score > best.score) best = { score, placed };
    }
  }
  }
  return finish(pieces, best?.placed ?? null);
}

// ---------------------------------------------------------------------------
// Kitchen
// ---------------------------------------------------------------------------

/** Units that stand in the run, in the order a cook would want them. */
const RUN_ORDER = ['fridge', 'pantry', 'basecab', 'sinkbase', 'dishwasher', 'drawerbank', 'basecab', 'range', 'cooktop', 'recycle', 'basecab', 'basecab'];
const TALL_H = 1.2;
/** The three a kitchen can't work without — they outrank filler cabinets. */
const ESSENTIAL = new Set(['fridge', 'sinkbase', 'range', 'cooktop']);

export function isKitchenGroupPiece(f: FurnItem): boolean {
  if (f.mount !== 'floor') return false;
  if (f.type === 'kitchen') return ['fridge', 'pantry', 'basecab', 'sinkbase', 'dishwasher', 'drawerbank', 'range', 'cooktop', 'recycle', 'island', 'peninsula'].includes(f.kind);
  if (f.type === 'seating' && f.kind === 'stool') return true;
  return isFlat(f) && f.kind === 'runner';
}

export function composeKitchen(
  poly: Vec2[],
  edges: EdgeInfo[],
  others: PlacedItem[],
  byId: Map<string, FurnItem>,
  pieces: PlacedItem[],
  /** Random spread in the layout score: 0.05 normally; Shuffle asks for more. */
  jitter = 0.05,
): Placed | null {
  const F = (p: PlacedItem) => byId.get(p.itemId)!;
  const units = pieces.filter((p) => F(p).type === 'kitchen' && !['island', 'peninsula'].includes(F(p).kind));
  if (!units.length) return null;
  // Run order: take each kind's pieces in RUN_ORDER sequence.
  const pool = [...units];
  const seq: PlacedItem[] = [];
  for (const k of RUN_ORDER) {
    const i = pool.findIndex((p) => F(p).kind === k);
    if (i >= 0) seq.push(pool.splice(i, 1)[0]);
  }
  seq.push(...pool);
  const tall = seq.filter((p) => F(p).h >= TALL_H);
  const low = seq.filter((p) => F(p).h < TALL_H);
  const island = pieces.find((p) => ['island', 'peninsula'].includes(F(p).kind));
  const stools = pieces.filter((p) => F(p).kind === 'stool');
  const runner = pieces.find((p) => isFlat(F(p)));

  const walls = wallsOf(poly, edges);
  const search = (tallUnits: PlacedItem[], lowUnits: PlacedItem[]) => {
    let best: { score: number; placed: PlacedItem[] } | null = null;
    // A run starts in a corner and follows up to three walls round the room.
    for (let s = 0; s < walls.length; s++) {
      for (const dir of [1, -1]) {
        const chain: { w: Wall; from: 'a' | 'b' }[] = [];
        for (let k = 0; k < Math.min(3, walls.length); k++) {
          const w = walls[(s + dir * k + walls.length * 3) % walls.length];
          chain.push({ w, from: dir === 1 ? 'a' : 'b' });
        }
        // Tall units at the start of the run when it starts on a solid wall,
        // otherwise at its end.
        for (const tallFirst of [true, false]) {
          const order = tallFirst ? [...tallUnits, ...lowUnits] : [...lowUnits, ...tallUnits];
          const lay = layRun(chain, order);
          if (!lay) continue;
          if (!best || lay.score > best.score) best = lay;
        }
      }
    }
    return best;
  };
  // The fridge, sink and cooker come before any filler cabinet: when the walls
  // can't take everything, drop filler (biggest first) until all three fit.
  const essentials = units.filter((p) => ESSENTIAL.has(F(p).kind));
  let lows = [...low];
  let best = search(tall, lows);
  const missing = (b: typeof best) => !!b && essentials.some((e) => !b.placed.some((q) => q.uid === e.uid));
  while (missing(best)) {
    const filler = lows
      .filter((p) => ['basecab', 'drawerbank', 'recycle'].includes(F(p).kind))
      .sort((a, b) => F(b).w - F(a).w)[0];
    if (!filler) break;
    lows = lows.filter((p) => p !== filler);
    const next = search(tall, lows);
    if (!next) break;
    best = next;
  }
  if (!best) return null;
  return finish(pieces, best.placed);

  function layRun(chain: { w: Wall; from: 'a' | 'b' }[], order: PlacedItem[]) {
    const placed: PlacedItem[] = [];
    let score = 0;
    let ci = 0;
    let cursor = 0;
    let startPad = 0;
    let onWall = 0;
    const used = new Set<number>();
    let sink: { w: Wall; t: number; dep: number; rot: number } | null = null;
    let mainWall: Wall | null = null;
    let mainSpan = [Infinity, -Infinity];
    for (const p of order) {
      const f = F(p);
      let ok = false;
      // A piece that doesn't fit must not use up the rest of the run for the
      // pieces after it.
      const saved = { ci, cursor, startPad, onWall };
      while (ci < chain.length && !ok) {
        const { w, from } = chain[ci];
        if (w.kind === 'door') {
          ci++;
          cursor = 0;
          startPad = 0;
          onWall = 0;
          continue;
        }
        // Tall units never stand in front of a window.
        if (f.h >= TALL_H && w.kind === 'window') {
          if (chain.slice(ci + 1).some((c) => c.w.kind === 'wall')) {
            ci++;
            cursor = 0;
            // Only keep clear of the corner if the run really turns it.
            startPad = onWall ? 0.6 + WALL_GAP : 0;
            onWall = 0;
            continue;
          }
          break;
        }
        const pad = cursor === 0 ? startPad : 0;
        const t0 = cursor + pad;
        let placedHere = false;
        // Slide along until it fits (a door approach can interrupt a run).
        for (let t = t0; t + f.w <= w.len - 1e-6; t += 0.05) {
          const along = from === 'a' ? t + f.w / 2 : w.len - t - f.w / 2;
          const q = at(w, along, WALL_GAP + f.d / 2);
          const rot = snapRot(w.n);
          if (!openFit(poly, edges, [...others, ...placed], byId, f, q.x, q.y, rot, p.uid)) continue;
          placed.push({ ...p, x: q.x, y: q.y, rot });
          used.add(w.i);
          onWall++;
          cursor = t + f.w;
          placedHere = true;
          if (t > t0 + 0.06) score -= 0.5; // a gap in the run
          if (!mainWall) mainWall = w;
          if (w === mainWall) {
            mainSpan = [Math.min(mainSpan[0], along - f.w / 2), Math.max(mainSpan[1], along + f.w / 2)];
          }
          if (f.kind === 'sinkbase') {
            sink = { w, t: along, dep: WALL_GAP + f.d, rot };
            if (w.kind === 'window') score += 1; // the sink under the window
          }
          break;
        }
        if (placedHere) {
          ok = true;
          break;
        }
        // This wall is full: carry on round the corner, clear of this run.
        ci++;
        cursor = 0;
        startPad = onWall ? 0.6 + WALL_GAP : 0;
        onWall = 0;
      }
      if (ok) score += ESSENTIAL.has(f.kind) ? 8 : 5;
      else {
        ({ ci, cursor, startPad, onWall } = saved);
        if (f.h >= TALL_H) score -= 3;
      }
    }
    // One joined-up run: a unit standing on its own is a fault.
    const unitsPlaced = placed.filter((o) => F(o).type === 'kitchen');
    for (const o of unitsPlaced) {
      if (unitsPlaced.length < 2) break;
      const a = rotatedSize(F(o).w, F(o).d, o.rot);
      const touching = unitsPlaced.some((q) => {
        if (q === o) return false;
        const b = rotatedSize(F(q).w, F(q).d, q.rot);
        const gx = Math.abs(o.x - q.x) - (a.w + b.w) / 2;
        const gy = Math.abs(o.y - q.y) - (a.d + b.d) / 2;
        return Math.max(gx, gy) <= 0.06;
      });
      if (!touching) score -= 6;
    }
    if (!placed.length) return null;
    score -= 0.7 * (used.size - 1); // one straight run is tidier than an L or a U

    // Island parallel to the main run, with a walkway all round it.
    if (island && mainWall) {
      const f = F(island);
      const w: Wall = mainWall;
      const mid = (mainSpan[0] + mainSpan[1]) / 2;
      const dep = WALL_GAP + 0.65 + 1.05 + f.d / 2;
      const rot = snapRot(w.n);
      for (const lat of [0, 0.25, -0.25, 0.5, -0.5]) {
        const q = at(w, mid + lat, dep);
        if (!openFit(poly, edges, [...others, ...placed], byId, f, q.x, q.y, rot, island.uid)) continue;
        // 90 cm clear on every side.
        const sz = rotatedSize(f.w, f.d, rot);
        let clear = true;
        for (let i = 0; i < poly.length && clear; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % poly.length];
          const dd = distPointSeg(q, a, b) - (Math.abs((b.y - a.y)) > 1e-6 ? sz.w / 2 : sz.d / 2);
          if (dd < 0.9) clear = false;
        }
        if (!clear) continue;
        const isl = { ...island, x: q.x, y: q.y, rot };
        placed.push(isl);
        score += 2;
        // Stools along the far side, facing the island.
        stools.forEach((st, k) => {
          const sf = F(st);
          const off = (k - (stools.length - 1) / 2) * 0.5;
          const sq = at(w, mid + lat + off, dep + f.d / 2 + 0.05 + sf.d / 2);
          const srot = snapRot({ x: -w.n.x, y: -w.n.y });
          if (openFit(poly, edges, [...others, ...placed], byId, sf, sq.x, sq.y, srot, st.uid)) placed.push({ ...st, x: sq.x, y: sq.y, rot: srot });
        });
        break;
      }
    }

    // Runner in front of the sink, clear of the units and the island — and of
    // the deepest unit on that wall (a fridge stands proud of the counter).
    if (runner && sink) {
      const f = F(runner);
      const s0: { w: Wall; t: number; dep: number; rot: number } = sink;
      const deepest = Math.max(
        ...placed.filter((o) => Math.abs(distPointSeg(o, s0.w.a, s0.w.b) - 0.5) < 0.6).map((o) => F(o).d),
      );
      const s = { ...s0, dep: WALL_GAP + Math.max(deepest, s0.dep - WALL_GAP) };
      for (const shift of [0, 0.3, -0.3, 0.6, -0.6]) {
        const q = at(s.w, s.t + shift, s.dep + 0.08 + f.d / 2);
        if (!openFit(poly, edges, [...others, ...placed], byId, f, q.x, q.y, s.rot, runner.uid, { skipOverlap: true })) continue;
        const rs = rotatedSize(f.w, f.d, s.rot);
        const hits = placed.some((o) => {
          const of = F(o);
          if (isFlat(of)) return false;
          const os = rotatedSize(of.w, of.d, o.rot);
          return Math.abs(o.x - q.x) < (rs.w + os.w) / 2 - 0.02 && Math.abs(o.y - q.y) < (rs.d + os.d) / 2 - 0.02;
        });
        if (hits) continue;
        placed.push({ ...runner, x: q.x, y: q.y, rot: s.rot });
        break;
      }
    }
    return { score: score + Math.random() * jitter, placed };
  }
}

/** Wall-mount kitchen pieces that belong over a unit in the run. */
const OVER_RUN: Record<string, string[]> = {
  hood: ['range', 'cooktop'],
  wallcab: ['basecab', 'drawerbank', 'dishwasher'],
  undercab: ['basecab', 'sinkbase', 'drawerbank', 'dishwasher'],
  microwave: ['basecab', 'drawerbank'],
  backsplash: ['range', 'cooktop', 'sinkbase', 'basecab'],
};

export function isOverRunPiece(f: FurnItem): boolean {
  return f.mount === 'wall' && !!OVER_RUN[f.kind];
}

/**
 * Where a hood, wall cabinet, under-cabinet light or backsplash hangs: on the
 * wall right above a unit of the kind it serves, never over a window, and not
 * on top of another piece of the same kind. Null when the run has no such unit.
 */
export function spotOverRun(
  poly: Vec2[],
  edges: EdgeInfo[],
  items: PlacedItem[],
  byId: Map<string, FurnItem>,
  item: FurnItem,
): { x: number; y: number; rot: number } | null {
  const wants = OVER_RUN[item.kind];
  if (!wants) return null;
  const walls = wallsOf(poly, edges);
  for (const u of items) {
    const uf = byId.get(u.itemId);
    if (!uf || uf.mount !== 'floor' || !wants.includes(uf.kind)) continue;
    // The wall this unit backs onto.
    const back = { x: -Math.sin((u.rot * Math.PI) / 180), y: Math.cos((u.rot * Math.PI) / 180) };
    const w = walls.find((wl) => {
      const d = distPointSeg(u, wl.a, wl.b);
      const usz = rotatedSize(uf.w, uf.d, u.rot);
      const half = Math.abs(wl.n.x) > 0.5 ? usz.w / 2 : usz.d / 2;
      return Math.abs(d - half - WALL_GAP) < 0.08 && wl.n.x * back.x + wl.n.y * back.y < -0.9;
    });
    if (!w || w.kind !== 'wall') continue;
    const t = (u.x - w.a.x) * w.u.x + (u.y - w.a.y) * w.u.y;
    if (t - item.w / 2 < 0 || t + item.w / 2 > w.len) continue;
    const p = at(w, t, item.d / 2 + 0.06);
    const rot = ((((Math.atan2(-w.n.x, w.n.y) * 180) / Math.PI) % 360) + 360) % 360;
    const clash = items.some((o) => {
      const of = byId.get(o.itemId);
      return of && of.mount === 'wall' && of.kind === item.kind && Math.hypot(o.x - p.x, o.y - p.y) < ((of.w + item.w) / 2) * 0.9;
    });
    if (clash) continue;
    return { x: p.x, y: p.y, rot };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Bathroom
// ---------------------------------------------------------------------------
//
// A bathroom is three fixtures that all need a wall and a patch of floor in
// front of them: the shower or bath in a corner away from the door, the
// vanity and the toilet along the walls, nothing in the door's swing. The
// general fill scanned a 0.5 m grid and kept the whole door wall clear, which
// in a 2.4 x 2.6 m room left no place for a shower at all — and the space went
// to an armchair instead.

const BATH_TYPES = new Set(['vanity', 'toilet', 'shower', 'bathtub']);

export function isBathGroupPiece(f: FurnItem): boolean {
  return f.mount === 'floor' && BATH_TYPES.has(f.type);
}

type Box = { x0: number; y0: number; x1: number; y1: number };
const boxOf = (x: number, y: number, w: number, d: number): Box => ({ x0: x - w / 2, y0: y - d / 2, x1: x + w / 2, y1: y + d / 2 });
const hits = (a: Box, b: Box, pad = 0) => a.x0 < b.x1 - pad && b.x0 < a.x1 - pad && a.y0 < b.y1 - pad && b.y0 < a.y1 - pad;
const insideBox = (poly: Vec2[], b: Box) =>
  [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].every(([x, y]) => pointInPolyLoose({ x, y }, poly));
function pointInPolyLoose(p: Vec2, poly: Vec2[]): boolean {
  // on the outline counts as inside: a fixture's back sits on the wall line
  for (let i = 0; i < poly.length; i++) if (distPointSeg(p, poly[i], poly[(i + 1) % poly.length]) < 0.035) return true;
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Floor to keep clear in front of each fixture, and beside the toilet. */
// 55 cm in front of the toilet and basin (the usual 53 cm minimum), 60 cm to step out of a shower or bath.
const FRONT: Record<string, number> = { shower: 0.6, bathtub: 0.6, toilet: 0.55, vanity: 0.55 };

export function composeBath(
  poly: Vec2[],
  edges: EdgeInfo[],
  others: PlacedItem[],
  byId: Map<string, FurnItem>,
  pieces: PlacedItem[],
  jitter = 0.05,
): Placed | null {
  const F = (p: PlacedItem) => byId.get(p.itemId)!;
  const walls = wallsOf(poly, edges);
  if (!walls.length) return null;

  // Where people come in: in front of each door standing in this room's
  // outline, as deep as the leaf is wide. A door edge with no door in it yet
  // keeps its whole length clear, as before.
  const doorZones: Box[] = [];
  const doorPts: Vec2[] = [];
  for (const d of others) {
    const f = byId.get(d.itemId);
    if (!f || f.type !== 'doors') continue;
    const w = walls.find((x) => distPointSeg(d, x.a, x.b) < 0.35);
    if (!w) continue;
    const t = (d.x - w.a.x) * w.u.x + (d.y - w.a.y) * w.u.y;
    const depth = Math.max(0.9, Math.min(f.w, 1.0));
    const p0 = at(w, t - f.w / 2 - 0.05, 0);
    const p1 = at(w, t + f.w / 2 + 0.05, depth);
    doorZones.push({ x0: Math.min(p0.x, p1.x), y0: Math.min(p0.y, p1.y), x1: Math.max(p0.x, p1.x), y1: Math.max(p0.y, p1.y) });
    doorPts.push(at(w, t, 0.3));
  }
  for (const w of walls) {
    if (w.kind !== 'door' || doorZones.some((z) => distPointSeg({ x: (z.x0 + z.x1) / 2, y: (z.y0 + z.y1) / 2 }, w.a, w.b) < 1.2)) continue;
    const p0 = at(w, 0, 0);
    const p1 = at(w, w.len, 0.91);
    doorZones.push({ x0: Math.min(p0.x, p1.x), y0: Math.min(p0.y, p1.y), x1: Math.max(p0.x, p1.x), y1: Math.max(p0.y, p1.y) });
    doorPts.push(at(w, w.len / 2, 0.3));
  }
  const fixed: Box[] = others
    .filter((o) => {
      const f = byId.get(o.itemId);
      return f && f.mount === 'floor' && !isFlat(f) && Number.isFinite(o.x);
    })
    .map((o) => {
      const f = F(o);
      const sz = rotatedSize(f.w, f.d, o.rot);
      return boxOf(o.x, o.y, sz.w, sz.d);
    });

  type Spot = { p: PlacedItem; body: Box; front: Box; score: number };
  const spotsFor = (p: PlacedItem): Spot[] => {
    const f = F(p);
    const out: Spot[] = [];
    for (const w of walls) {
      const rot = snapRot(w.n);
      const sz = rotatedSize(f.w, f.d, rot);
      const along = Math.abs(w.u.x) * sz.w + Math.abs(w.u.y) * sz.d;
      const deep = Math.abs(w.n.x) * sz.w + Math.abs(w.n.y) * sz.d;
      if (along > w.len - 0.02) continue;
      const corner = f.type === 'shower' || f.type === 'bathtub';
      const lo = along / 2 + 0.01;
      const hi = w.len - along / 2 - 0.01;
      const ts = corner ? [lo, hi] : [];
      if (!corner) for (let t = lo; t <= hi + 1e-6; t += 0.05) ts.push(t);
      // the toilet's centre stays 40 cm from a side wall
      for (const t of ts) {
        if (f.type === 'toilet' && (t < 0.4 || t > w.len - 0.4)) continue;
        const c = at(w, t, WALL_GAP + deep / 2);
        const body = boxOf(c.x, c.y, sz.w, sz.d);
        if (!insideBox(poly, body)) continue;
        if (doorZones.some((z) => hits(body, z, 0.01)) || fixed.some((z) => hits(body, z, 0.01))) continue;
        // clear floor in front (the toilet's is a little wider than the pan)
        const fw = f.type === 'toilet' ? 0.76 : along;
        const fc = at(w, t, WALL_GAP + deep + FRONT[f.type] / 2);
        const fa = Math.abs(w.u.x) * fw + Math.abs(w.n.x) * FRONT[f.type];
        const fb = Math.abs(w.u.y) * fw + Math.abs(w.n.y) * FRONT[f.type];
        const front = boxOf(fc.x, fc.y, fa, fb);
        if (!insideBox(poly, front)) continue;
        let score = 0;
        const solid = w.kind === 'wall';
        const toDoor = doorPts.length ? Math.min(...doorPts.map((d) => Math.hypot(d.x - c.x, d.y - c.y))) : 2;
        if (corner) {
          score += 1.2 * Math.min(toDoor, 3); // the wet corner, away from the door
          if (f.type === 'shower' && w.kind === 'window') score -= 2;
        } else if (f.type === 'vanity') {
          score += solid ? 1.5 : -0.5; // a mirror wants a solid wall
          score += 0.4 * Math.max(0, 2 - toDoor); // by the way in
        } else {
          score += solid ? 0.5 : 0;
          score += 0.3 * Math.min(toDoor, 2); // not the first thing through the door
        }
        score += (Math.random() - 0.5) * jitter * 4;
        out.push({ p: { ...p, x: c.x, y: c.y, rot }, body, front, score });
      }
    }
    return out.sort((a, b) => b.score - a.score);
  };

  // Fixtures in order of how hard they are to fit; a few best partial layouts
  // are carried forward at each step.
  const wet = pieces.filter((p) => F(p).type === 'bathtub' || F(p).type === 'shower');
  const vanity = pieces.find((p) => F(p).type === 'vanity');
  const toilet = pieces.find((p) => F(p).type === 'toilet');
  const combos: PlacedItem[][] = [];
  const tub = wet.find((p) => F(p).type === 'bathtub');
  const shower = wet.find((p) => F(p).type === 'shower');
  const core = [vanity, toilet].filter(Boolean) as PlacedItem[];
  if (tub && shower) combos.push([tub, shower, ...core]);
  if (tub) combos.push([tub, ...core]);
  if (shower) combos.push([shower, ...core]);
  // never give up the toilet or the wet area for the vanity
  if (toilet && tub) combos.push([tub, toilet]);
  if (toilet && shower) combos.push([shower, toilet]);
  if (core.length) combos.push(core);
  if (toilet) combos.push([toilet]);

  type State = { placed: Spot[]; score: number };
  for (const combo of combos) {
    let beam: State[] = [{ placed: [], score: 0 }];
    for (const p of combo) {
      const cands = spotsFor(p);
      const next: State[] = [];
      for (const st of beam) {
        let n = 0;
        for (const c of cands) {
          // bodies never overlap anything; fronts may share floor but not stand on a body
          if (st.placed.some((q) => hits(c.body, q.body, 0.01) || hits(c.front, q.body, 0.01) || hits(c.body, q.front, 0.01))) continue;
          next.push({ placed: [...st.placed, c], score: st.score + c.score });
          if (++n >= 8) break;
        }
      }
      beam = next.sort((a, b) => b.score - a.score).slice(0, 12);
      if (!beam.length) break;
    }
    if (beam.length && beam[0].placed.length === combo.length) {
      const placed = beam[0].placed.map((s) => s.p);
      return { placed, dropped: pieces.filter((p) => !placed.some((q) => q.uid === p.uid)) };
    }
  }
  return null;
}

function finish(pieces: PlacedItem[], placed: PlacedItem[] | null): Placed | null {
  if (!placed) return null;
  const ids = new Set(placed.map((p) => p.uid));
  for (const p of placed) {
    const src = pieces.find((q) => q.uid === p.uid)!;
    src.x = p.x;
    src.y = p.y;
    src.rot = p.rot;
  }
  return { placed: pieces.filter((p) => ids.has(p.uid)), dropped: pieces.filter((p) => !ids.has(p.uid)) };
}
