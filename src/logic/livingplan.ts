// Living-room composer: lays the seating group out as one arrangement.
//
// The general fill places pieces one at a time, each at the best free spot it
// can find, and then a set of repair passes tries to pull them into relation
// with each other. For a living room that produced a side table parked where
// the coffee table belongs, chairs that couldn't talk to the sofa, a loveseat
// facing the wall and a rug that missed the group. A seating group is a single
// design decision, so it is placed as one: pick a wall for the sofa, then put
// everything else where it belongs relative to it, and score whole layouts
// against each other rather than pieces.
//
// Local frame, per candidate wall: `u` runs along the wall, `n` points into the
// room. A layout is a set of (lateral, depth) offsets from a point on the wall.
import type { EdgeKind, FurnItem, PlacedItem, Vec2 } from '../types';
import { clamp01, distPointSeg, pointInPoly, polyCentroid, rotatedSize } from './geometry';
import { CLEARANCE } from './rules';
import {
  ceilingLightGrid,
  CEILING_LIGHT_SPACING,
  clearOfItems,
  inwardNormal,
  rotRectInsidePoly,
  isFlat,
  isLight,
  lightSpacingClear,
  MIN_FLOOR_GAP,
  snapRot,
  type EdgeInfo,
} from './placement';

/** Distance between a segment and an axis-aligned rect (0 when they touch). */
function segRectGap(a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): number {
  const inside = (p: Vec2) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
  if (inside(a) || inside(b)) return 0;
  const c = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const p = c[i];
    const q = c[(i + 1) % 4];
    best = Math.min(best, distPointSeg(a, p, q), distPointSeg(b, p, q), distPointSeg(p, a, b), distPointSeg(q, a, b));
  }
  return best;
}

/**
 * Exact placement test: inside the room outline, clear of door approaches and
 * built partitions, and clear of other furniture by the usual rules. Unlike the
 * 0.5 m grid it reaches every wall, whatever the room's dimensions.
 */
export function openFit(
  poly: Vec2[],
  edges: EdgeInfo[],
  items: PlacedItem[],
  byId: Map<string, FurnItem>,
  item: FurnItem,
  x: number,
  y: number,
  rot: number,
  excludeUid?: string,
  opts?: { skipOverlap?: boolean; floatSeating?: boolean },
): boolean {
  const { w, d } = rotatedSize(item.w, item.d, rot);
  // rotRectInsidePoly turns the native footprint itself.
  if (!rotRectInsidePoly(poly, x, y, item.w, item.d, rot)) return false;
  const x0 = x - w / 2;
  const x1 = x + w / 2;
  const y0 = y - d / 2;
  const y1 = y + d / 2;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const builtWall = i >= poly.length;
    if (e.kind === 'door') {
      if (segRectGap(e.a, e.b, x0, y0, x1, y1) < CLEARANCE.doorApproach - 1e-6) return false;
    } else if (builtWall && segRectGap(e.a, e.b, x0, y0, x1, y1) < 0.1) return false;
  }
  return clearOfItems(poly, items, byId, item, x, y, rot, excludeUid, opts);
}

/** Sofa back to the wall. */
const WALL_GAP = 0.05;
/** Sofa front to coffee table — the middle of the 35–45 cm guidance, tried first. */
const COFFEE_GAPS = [0.42, 0.38, 0.45];
/** Coffee table to a chair pulled up to it — knees, then a walking line. */
const CHAIR_TO_TABLE = 0.45;
/** Side table to sofa arm. */
const SIDE_GAP = 0.08;

const SOFA_KINDS = new Set(['sofa', 'sectional']);
const SEAT_KINDS = new Set(['loveseat', 'accent', 'armchair', 'recliner']);
const FOOTSTOOL_KINDS = new Set(['ottoman', 'pouf']);
const MEDIA_KINDS = new Set(['media', 'credenza', 'sideboard', 'console']);

/** Which pieces the composer arranges. Everything else is left to the general fill. */
export function isGroupPiece(f: FurnItem): boolean {
  if (f.mount !== 'floor') return false;
  if (f.type === 'seating') return SOFA_KINDS.has(f.kind) || SEAT_KINDS.has(f.kind) || FOOTSTOOL_KINDS.has(f.kind);
  if (f.type === 'tables') return f.kind === 'coffee' || f.kind === 'side';
  if (f.type === 'storage') return MEDIA_KINDS.has(f.kind);
  return isFlat(f) && (f.kind === 'arearug' || f.kind === 'roundrug');
}

type Slot = 'flankL' | 'flankR' | 'opp' | 'oppL' | 'oppR';

interface Frame {
  a: Vec2;
  u: Vec2;
  n: Vec2;
  t: number;
  kind: EdgeKind;
  len: number;
}

const world = (fr: Frame, lat: number, dep: number): Vec2 => ({
  x: fr.a.x + fr.u.x * (fr.t + lat) + fr.n.x * dep,
  y: fr.a.y + fr.u.y * (fr.t + lat) + fr.n.y * dep,
});

/** Distance from a point along a direction to the first room edge it meets. */
export function rayToPoly(poly: Vec2[], p: Vec2, dir: Vec2): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const den = dir.x * ey - dir.y * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((a.x - p.x) * ey - (a.y - p.y) * ex) / den;
    const s = ((a.x - p.x) * dir.y - (a.y - p.y) * dir.x) / den;
    if (t > 1e-6 && s >= -1e-6 && s <= 1 + 1e-6 && t < best) best = t;
  }
  return best;
}

interface Layout {
  score: number;
  placed: PlacedItem[];
  frame: Frame;
  /** Depth of the far edge of the coffee table (or where it would be). */
  coffeeFar: number;
}

/**
 * Arrange `pieces` (picked but not yet positioned) as a seating group.
 * Returns the pieces it positioned and the ones it could not fit, or null when
 * not even the sofa fits on a wall — the caller then falls back to the general
 * fill for all of them.
 */
export function composeLivingGroup(
  poly: Vec2[],
  edges: EdgeInfo[],
  others: PlacedItem[],
  byId: Map<string, FurnItem>,
  pieces: PlacedItem[],
  /** Random spread in the layout score: 0.05 normally; Shuffle asks for more. */
  jitter = 0.05,
): { placed: PlacedItem[]; dropped: PlacedItem[] } | null {
  const F = (p: PlacedItem) => byId.get(p.itemId)!;
  const sofa = pieces.find((p) => F(p).type === 'seating' && SOFA_KINDS.has(F(p).kind));
  if (!sofa) return null;
  const sf = F(sofa);
  const coffee = pieces.find((p) => F(p).kind === 'coffee');
  const sides = pieces.filter((p) => F(p).kind === 'side');
  const rug = pieces.find((p) => isFlat(F(p)));
  const media = pieces.find((p) => F(p).type === 'storage');
  // Loveseat first: it is the bigger piece, and the one the layout has to find
  // a side for; chairs fill in around it.
  const stool = pieces.find((p) => FOOTSTOOL_KINDS.has(F(p).kind));
  const seats = pieces
    .filter((p) => p !== sofa && p !== stool && F(p).type === 'seating')
    .sort((a, b) => (F(b).kind === 'loveseat' ? 1 : 0) - (F(a).kind === 'loveseat' ? 1 : 0));

  const doors = edges.filter((e) => e.kind === 'door');
  const center = polyCentroid(poly);
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const longX = spanX >= spanY;
  const aspect = Math.max(spanX, spanY) / Math.max(0.1, Math.min(spanX, spanY));
  const longHalf = Math.max(spanX, spanY) / 2;
  let best: Layout | null = null;

  for (let i = 0; i < poly.length; i++) {
    const e = edges[i];
    if (!e || e.kind === 'door') continue;
    const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    if (len < sf.w + 0.1) continue;
    // 90° rotations only: the floor grid and every footprint are axis-aligned.
    if (Math.abs(e.a.x - e.b.x) > 1e-6 && Math.abs(e.a.y - e.b.y) > 1e-6) continue;
    const n = inwardNormal(poly, e.a, e.b);
    if (!n) continue;
    const u = { x: (e.b.x - e.a.x) / len, y: (e.b.y - e.a.y) / len };
    const ts = new Set<number>([len / 2]);
    for (let t = sf.w / 2; t <= len - sf.w / 2 + 1e-6; t += 0.25) ts.add(Math.round(t * 100) / 100);
    for (const t of ts) {
      const frame: Frame = { a: e.a, u, n, t, kind: e.kind, len };
      const lay = layoutAt(frame);
      if (!lay) continue;
      // Prefer a solid wall behind the sofa, a centred group, a clear walkway in
      // front of it, and keeping the group away from the door.
      const mid = world(frame, 0, lay.coffeeFar / 2);
      const room = rayToPoly(poly, world(frame, 0, 0.01), n) - lay.coffeeFar;
      let s = lay.score;
      s += e.kind === 'wall' ? 1.2 : 0;
      s -= 0.8 * Math.abs(t - len / 2) / (len / 2 + 1e-6);
      s += 0.8 * clamp01((room - 0.6) / 1.4);
      if (doors.length) {
        const dd = Math.min(...doors.map((d) => distPointSeg(mid, d.a, d.b)));
        s += 0.6 * clamp01(dd / 4);
      }
      // The group anchors the room. In a long room that means the long wall,
      // facing across: on an end wall the group fills one end and leaves the
      // middle of the room as an empty corridor.
      s -= 0.15 * Math.hypot(mid.x - center.x, mid.y - center.y);
      if (aspect >= 1.25) {
        const off = longX ? Math.abs(mid.x - center.x) : Math.abs(mid.y - center.y);
        s -= 2.0 * clamp01(off / (longHalf || 1));
      }
      s += Math.random() * jitter;
      if (!best || s > best.score) best = { ...lay, score: s };
    }
  }
  if (!best) return null;

  const placedIds = new Set(best.placed.map((p) => p.uid));
  for (const p of best.placed) {
    const src = pieces.find((q) => q.uid === p.uid)!;
    src.x = p.x;
    src.y = p.y;
    src.rot = p.rot;
  }
  return {
    placed: pieces.filter((p) => placedIds.has(p.uid)),
    dropped: pieces.filter((p) => !placedIds.has(p.uid)),
  };

  // -------------------------------------------------------------------------
  function layoutAt(fr: Frame): Omit<Layout, 'frame'> & { frame: Frame } | null {
    const placed: PlacedItem[] = [];
    const fits = (p: PlacedItem, x: number, y: number, rot: number, flat = false) =>
      openFit(poly, edges, [...others, ...placed], byId, F(p), x, y, rot, p.uid, flat ? { skipOverlap: true } : { floatSeating: true });
    const put = (p: PlacedItem, lat: number, dep: number, rot: number, flat = false): boolean => {
      const w = world(fr, lat, dep);
      if (!fits(p, w.x, w.y, rot, flat)) return false;
      placed.push({ ...p, x: w.x, y: w.y, rot });
      return true;
    };
    const back = snapRot(fr.n); // facing into the room
    const facingIn = (dir: Vec2) => snapRot(dir);
    let score = 0;

    // Sofa, back to the wall.
    if (!put(sofa!, 0, WALL_GAP + sf.d / 2, back)) return null;
    const sofaFront = WALL_GAP + sf.d;

    // Coffee table, centred in front of it.
    let cHalf = 0.5;
    let cMid = sofaFront + 0.42 + 0.3;
    let coffeeFar = cMid + 0.3;
    if (coffee) {
      const cf = F(coffee);
      let ok = false;
      for (const g of COFFEE_GAPS) {
        if (put(coffee, 0, sofaFront + g + cf.d / 2, back)) {
          cHalf = cf.w / 2;
          cMid = sofaFront + g + cf.d / 2;
          coffeeFar = sofaFront + g + cf.d;
          ok = true;
          break;
        }
      }
      // A sofa with no room for its coffee table in front of it is the wrong wall.
      if (!ok) return null;
      score += 3;
    }

    // Side tables at the sofa arms, flush with the wall.
    const ends = [1, -1];
    for (const sd of sides) {
      const f = F(sd);
      for (const s of [...ends]) {
        if (put(sd, s * (sf.w / 2 + SIDE_GAP + f.w / 2), WALL_GAP + f.d / 2, back)) {
          ends.splice(ends.indexOf(s), 1);
          score += 1;
          break;
        }
      }
    }

    // Other seats around the coffee table. Try the arrangements that suit the
    // number of seats and keep whichever seats the most.
    const seatAt = (p: PlacedItem, slot: Slot): boolean => {
      const f = F(p);
      if (slot === 'flankL' || slot === 'flankR') {
        const s = slot === 'flankR' ? 1 : -1;
        // Turned to face along the wall, towards the table: depth runs along u.
        const lat = s * (cHalf + CHAIR_TO_TABLE + f.d / 2);
        // A little forward of the table's middle: the chair still faces the
        // table squarely, and the coffee table — not the side table at the
        // sofa arm, which sits in line with it — is unambiguously its table.
        const dep = Math.max(cMid + 0.2, sofaFront + MIN_FLOOR_GAP + 0.03 + f.w / 2);
        return put(p, lat, dep, facingIn({ x: -s * fr.u.x, y: -s * fr.u.y }));
      }
      const lat = slot === 'opp' ? 0 : (slot === 'oppR' ? 1 : -1) * (f.w / 2 + 0.08);
      return put(p, lat, coffeeFar + CHAIR_TO_TABLE + f.d / 2, facingIn({ x: -fr.n.x, y: -fr.n.y }));
    };
    const configs: Slot[][] =
      seats.length === 0
        ? [[]]
        : seats.length === 1
          ? [['flankR'], ['flankL'], ['opp']]
          : seats.length === 2
            ? F(seats[0]).kind === 'loveseat'
              ? [['flankL', 'flankR'], ['opp', 'flankR'], ['opp', 'flankL'], ['flankR', 'opp'], ['flankL', 'opp']]
              : [['flankL', 'flankR'], ['oppL', 'oppR'], ['opp', 'flankR'], ['flankL', 'opp']]
            : [['opp', 'flankL', 'flankR'], ['flankL', 'flankR', 'opp'], ['flankR', 'flankL', 'opp']];
    const base = placed.length;
    let bestSeats: PlacedItem[] = [];
    for (const cfg of configs) {
      placed.length = base;
      cfg.forEach((slot, k) => seats[k] && seatAt(seats[k], slot));
      const got = placed.slice(base);
      // A TV unit wants the opposite wall clear, so chairs at the table ends win a tie.
      if (got.length > bestSeats.length) bestSeats = got;
      if (got.length === seats.length) break;
    }
    placed.length = base;
    placed.push(...bestSeats);
    score += 4 * bestSeats.length;

    // Ottoman or pouf: whichever place at the table is still free — a table
    // end first, then across from the sofa.
    if (stool) {
      const f = F(stool);
      const spots: [number, number][] = [
        [cHalf + 0.35 + f.d / 2, cMid],
        [-(cHalf + 0.35 + f.d / 2), cMid],
        [0, coffeeFar + 0.35 + f.d / 2],
        [cHalf * 0.6, coffeeFar + 0.35 + f.d / 2],
        [-cHalf * 0.6, coffeeFar + 0.35 + f.d / 2],
      ];
      for (const [lat, dep] of spots) {
        if (put(stool, lat, dep, back)) {
          score += 1;
          break;
        }
      }
    }

    // TV unit on the wall the sofa faces.
    if (media) {
      const f = F(media);
      const reach = rayToPoly(poly, world(fr, 0, 0.01), fr.n);
      const room = reach - coffeeFar;
      if (Number.isFinite(reach) && room >= 1.2) {
        for (const lat of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1]) {
          if (put(media, lat, reach - WALL_GAP - f.d / 2, facingIn({ x: -fr.n.x, y: -fr.n.y }))) {
            score += 1.5;
            break;
          }
        }
      }
    }

    // Rug: long side along the sofa, front legs of the sofa on it, coffee table
    // wholly on it.
    if (rug) {
      const f = F(rug);
      for (const turn of [0, 90]) {
        const along = turn === 0 ? f.w : f.d;
        const deep = turn === 0 ? f.d : f.w;
        if (along < deep && turn === 0) continue;
        let near = sofaFront - 0.25;
        if (near + deep < coffeeFar + 0.05) near = coffeeFar + 0.05 - deep;
        if (near > sofaFront - 0.08) continue;
        let done = false;
        for (const lat of [0, 0.25, -0.25, 0.5, -0.5]) {
          if (Math.abs(lat) + cHalf > along / 2 + 0.05 - 0.05) break;
          if (put(rug, lat, near + deep / 2, back + turn, true)) {
            score += 1;
            done = true;
            break;
          }
        }
        if (done) break;
      }
    }
    // A second seating zone keeps a walkway (0.9 m) from the first, so no
    // chair of one group ends up with its back against the other's table.
    const zones = others.filter((o) => {
      const f = byId.get(o.itemId);
      return f && f.mount === 'floor' && !isFlat(f) && (f.type === 'seating' || f.type === 'tables');
    });
    if (zones.length) {
      for (const p of placed) {
        const f = F(p);
        if (isFlat(f)) continue;
        const a = rotatedSize(f.w, f.d, p.rot);
        for (const o of zones) {
          const of = byId.get(o.itemId)!;
          const b = rotatedSize(of.w, of.d, o.rot);
          const gx = Math.abs(p.x - o.x) - (a.w + b.w) / 2;
          const gy = Math.abs(p.y - o.y) - (a.d + b.d) / 2;
          if (Math.max(gx, gy) < 0.9) return null;
        }
      }
    }
    return { score, placed, frame: fr, coffeeFar };
  }
}

/**
 * Slide the room's ceiling-light lattice so the pendant lands over `target`
 * (the coffee table). The whole lattice moves together, so the count and the
 * 3 m spacing are exactly what they were; it only moves when every shifted
 * point still sits comfortably inside the room.
 */
export function relatticeOverTable(
  poly: Vec2[],
  roomItems: PlacedItem[],
  byId: Map<string, FurnItem>,
  target: Vec2,
): boolean {
  const lights = roomItems.filter((i) => byId.get(i.itemId)?.type === 'ceilight');
  const pendant = lights.find((i) => {
    const k = byId.get(i.itemId)!.kind;
    return k === 'pendant' || k === 'chandelier';
  });
  if (!pendant) return false;
  const lattice = ceilingLightGrid(poly);
  if (lattice.length !== lights.length) return false;
  const margin = 0.4;
  const inside = (p: Vec2) => {
    if (!pointInPoly(p, poly)) return false;
    for (let i = 0; i < poly.length; i++) {
      if (distPointSeg(p, poly[i], poly[(i + 1) % poly.length]) < margin) return false;
    }
    return true;
  };
  let bestShift: Vec2[] | null = null;
  let bestK = -1;
  let bestOff = Infinity;
  for (let k = 0; k < lattice.length; k++) {
    const off = { x: target.x - lattice[k].x, y: target.y - lattice[k].y };
    const shifted = lattice.map((p) => ({ x: p.x + off.x, y: p.y + off.y }));
    if (!shifted.every(inside)) continue;
    const m = Math.hypot(off.x, off.y);
    if (m < bestOff) {
      bestOff = m;
      bestShift = shifted;
      bestK = k;
    }
  }
  if (!bestShift) return false;
  pendant.x = bestShift[bestK].x;
  pendant.y = bestShift[bestK].y;
  const free = bestShift.filter((_, k) => k !== bestK);
  for (const l of lights) {
    if (l === pendant) continue;
    let j = 0;
    for (let k = 1; k < free.length; k++) {
      if (Math.hypot(free[k].x - l.x, free[k].y - l.y) < Math.hypot(free[j].x - l.x, free[j].y - l.y)) j = k;
    }
    l.x = free[j].x;
    l.y = free[j].y;
    free.splice(j, 1);
  }
  return true;
}

/**
 * Candidate spots tucked into the room's corners for a floor piece (a plant, a
 * lamp lighting a dark corner), best first: away from the door and from the
 * seating group, which already has its own light and greenery.
 */
export function cornerSpots(
  poly: Vec2[],
  edges: EdgeInfo[],
  items: PlacedItem[],
  byId: Map<string, FurnItem>,
  item: FurnItem,
  avoid: PlacedItem[] = [],
): { x: number; y: number; rot: number; s: number }[] {
  const out: { x: number; y: number; rot: number; s: number }[] = [];
  const nPoly = poly.length;
  for (let i = 0; i < nPoly; i++) {
    const prev = poly[(i - 1 + nPoly) % nPoly];
    const v = poly[i];
    const next = poly[(i + 1) % nPoly];
    const n1 = inwardNormal(poly, prev, v);
    const n2 = inwardNormal(poly, v, next);
    if (!n1 || !n2) continue;
    // Both inward normals point away from the corner only at a convex corner.
    const probe = { x: v.x + (n1.x + n2.x) * 0.05, y: v.y + (n1.y + n2.y) * 0.05 };
    if (!pointInPoly(probe, poly)) continue;
    for (const rot of [0, 90]) {
      const { w, d } = rotatedSize(item.w, item.d, rot);
      const hx = w / 2 + 0.06;
      const hy = d / 2 + 0.06;
      // Offset by the half-size along whichever axis each normal points.
      const ox = n1.x * (Math.abs(n1.x) > 0.5 ? hx : hy) + n2.x * (Math.abs(n2.x) > 0.5 ? hx : hy);
      const oy = n1.y * (Math.abs(n1.y) > 0.5 ? hy : hx) + n2.y * (Math.abs(n2.y) > 0.5 ? hy : hx);
      const x = v.x + ox;
      const y = v.y + oy;
      if (!openFit(poly, edges, items, byId, item, x, y, rot)) continue;
      if (isLight(item) && !lightSpacingClear(items, byId, x, y, item)) continue;
      let s = 0;
      if (avoid.length) s += 1.2 * clamp01(Math.min(...avoid.map((o) => Math.hypot(o.x - x, o.y - y))) / 5);
      s += 0.3; // a corner is the natural place for a plant or a lamp
      s += Math.random() * 0.05;
      out.push({ x, y, rot, s });
    }
  }
  return out.sort((a, b) => b.s - a.s);
}

/**
 * A floor lamp beside a seat in the group: past a sofa arm (beyond its side
 * table) or at a chair's outer side. Rule 1 still applies, so in a room whose
 * pendant hangs over the coffee table this usually finds nothing, and the lamp
 * lights a corner instead.
 */
export function lampBesideSeat(
  poly: Vec2[],
  edges: EdgeInfo[],
  items: PlacedItem[],
  byId: Map<string, FurnItem>,
  lamp: FurnItem,
  group: PlacedItem[],
): { x: number; y: number; rot: number } | null {
  const seatsFirst = [...group].sort(
    (a, b) => (SOFA_KINDS.has(byId.get(b.itemId)!.kind) ? 1 : 0) - (SOFA_KINDS.has(byId.get(a.itemId)!.kind) ? 1 : 0),
  );
  for (const s of seatsFirst) {
    const f = byId.get(s.itemId)!;
    if (f.type !== 'seating') continue;
    const sz = rotatedSize(f.w, f.d, s.rot);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = s.x + dx * (sz.w / 2 + MIN_FLOOR_GAP + 0.02 + lamp.w / 2);
      const y = s.y + dy * (sz.d / 2 + MIN_FLOOR_GAP + 0.02 + lamp.d / 2);
      if (openFit(poly, edges, items, byId, lamp, x, y, 0)) return { x, y, rot: 0 };
    }
  }
  // Past a side table at the sofa arm — the lamp-table-sofa line.
  for (const t of group) {
    const f = byId.get(t.itemId)!;
    if (f.kind !== 'side') continue;
    const sz = rotatedSize(f.w, f.d, t.rot);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = t.x + dx * (sz.w / 2 + MIN_FLOOR_GAP + 0.02 + lamp.w / 2);
      const y = t.y + dy * (sz.d / 2 + MIN_FLOOR_GAP + 0.02 + lamp.d / 2);
      if (openFit(poly, edges, items, byId, lamp, x, y, 0)) return { x, y, rot: 0 };
    }
  }
  return null;
}

/**
 * Spots along the walls for a piece that stands against one (a bookcase, a
 * plant): back to the wall, never across a door's approach, best first by how
 * far they keep from the seating group and the door. Storage that fronts onto
 * the room may not stand on a window wall unless nothing else is left.
 */
export function wallSpots(
  poly: Vec2[],
  edges: EdgeInfo[],
  items: PlacedItem[],
  byId: Map<string, FurnItem>,
  item: FurnItem,
  avoid: PlacedItem[] = [],
  /** Pieces to butt up against (a kitchen run being extended). */
  join: PlacedItem[] = [],
): { x: number; y: number; rot: number; s: number }[] {
  const out: { x: number; y: number; rot: number; s: number }[] = [];
  const tall = item.h >= CLEARANCE.tallItemH;
  for (let i = 0; i < poly.length; i++) {
    const e = edges[i];
    if (!e || e.kind === 'door') continue;
    const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    const n = inwardNormal(poly, e.a, e.b);
    if (!n || len < item.w) continue;
    const u = { x: (e.b.x - e.a.x) / len, y: (e.b.y - e.a.y) / len };
    const rot = snapRot(n);
    for (let t = item.w / 2 + 0.05; t <= len - item.w / 2 - 0.05 + 1e-6; t += 0.25) {
      const x = e.a.x + u.x * t + n.x * (WALL_GAP + item.d / 2);
      const y = e.a.y + u.y * t + n.y * (WALL_GAP + item.d / 2);
      if (!openFit(poly, edges, items, byId, item, x, y, rot)) continue;
      let s = 0;
      const plant = item.type === 'floorplants' || item.type === 'trees';
      if (e.kind === 'window') s += plant ? 0.4 : tall ? -2 : -0.4;
      // The door's approach is already kept clear by openFit; beyond that the
      // entrance end of the room is as good a place as any, and steering away
      // from it is what left the first third of long rooms bare.
      if (avoid.length) s += 1.2 * clamp01(Math.min(...avoid.map((o) => Math.hypot(o.x - x, o.y - y))) / 5);
      if (join.length) {
        const sz = rotatedSize(item.w, item.d, rot);
        const touching = join.some((o) => {
          const of = byId.get(o.itemId)!;
          const os = rotatedSize(of.w, of.d, o.rot);
          const gx = Math.abs(o.x - x) - (sz.w + os.w) / 2;
          const gy = Math.abs(o.y - y) - (sz.d + os.d) / 2;
          return Math.max(gx, gy) <= 0.06 && Math.min(gx, gy) < 0;
        });
        if (!touching) continue; // a run piece only goes where it extends the run
        s += 2;
      }
      s += Math.random() * 0.05;
      out.push({ x, y, rot, s });
    }
  }
  return out.sort((a, b) => b.s - a.s);
}

/**
 * Slide a floor piece back onto the nearest wall it stands near. The general
 * fill works on a 0.5 m grid and can leave a bookcase or a plant floating a
 * hand's width off a wall that isn't on a half-metre line.
 */
export function snapToWall(
  poly: Vec2[],
  edges: EdgeInfo[],
  items: PlacedItem[],
  byId: Map<string, FurnItem>,
  it: PlacedItem,
): void {
  const f = byId.get(it.itemId);
  if (!f || f.mount !== 'floor' || isFlat(f)) return;
  const { w, d } = rotatedSize(f.w, f.d, it.rot);
  const others = items.filter((o) => o.uid !== it.uid);
  let best: { x: number; y: number; gap: number } | null = null;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const half = dx ? w / 2 : d / 2;
    const reach = rayToPoly(poly, { x: it.x, y: it.y }, { x: dx, y: dy }) - half;
    if (!Number.isFinite(reach) || reach < 0.08 || reach > 0.7) continue;
    const move = reach - 0.05;
    const x = it.x + dx * move;
    const y = it.y + dy * move;
    if (!openFit(poly, edges, others, byId, f, x, y, it.rot, it.uid)) continue;
    if (!best || reach < best.gap) best = { x, y, gap: reach };
  }
  if (best) {
    it.x = best.x;
    it.y = best.y;
  }
}

export { CEILING_LIGHT_SPACING };
