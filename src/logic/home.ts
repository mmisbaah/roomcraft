// The plan as one home rather than a set of boxes.
//
// Rooms are drawn separately, each with its own outline, so on their own two
// neighbours are two walls with a strip of nothing between them, and a door is
// whatever each room happens to mark. This module reads the rooms together:
//
// - sharedWalls: where two rooms face each other across one wall (touching,
//   or up to 35 cm apart — the wall's thickness);
// - wallPieces: the walls to draw — every shared wall once, as one solid wall
//   that fills the gap, and the rest of each room's edges as before;
// - homeLinks: which rooms open into which, through a door or an archway;
// - planHome: the doors a real home would have — every room reachable from
//   the front door, bedrooms off the hall or living room rather than through
//   each other, the bathroom not off the kitchen, living spaces joined by open
//   archways where the plan asks for open plan — and the door edges it does
//   not use closed back into wall.
import type { EdgeKind, FurnItem, PlacedItem, Room, RoomKind, Tier, Vec2 } from '../types';
import { tierUnlocked } from '../types';
import { pointInPoly, polyArea } from './geometry';
import { CORNER, doorSpans, preference, type DoorSpan } from './doors';

/** Rooms further apart than this are not sharing a wall. */
const MAX_GAP = 0.35;
/** Shortest shared stretch worth treating as one wall. */
const MIN_SHARED = 0.3;
/** Shortest stretch a door fits in: the narrowest leaf plus its jambs. */
const MIN_DOOR = 0.8 + 2 * CORNER;
/** Matches the 3D wall thickness, so a shared wall covers both rooms' walls. */
export const WALL_T = 0.12;

export interface Face {
  room: string;
  edge: number;
  /** Stretch of that room's edge, metres from its start vertex. */
  t0: number;
  t1: number;
}
export interface SharedWall {
  a: Face;
  b: Face;
  gap: number;
  /** Centre line of the shared wall, running with face a. */
  p0: Vec2;
  p1: Vec2;
}

type Seg = { a: Vec2; b: Vec2; len: number; ux: number; uy: number; nx: number; ny: number };

function seg(poly: Vec2[], i: number): Seg {
  const a = poly[i];
  const b = poly[(i + 1) % poly.length];
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1e-9;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  // inward normal
  let nx = -uy;
  let ny = ux;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (!pointInPoly({ x: mid.x + nx * 0.05, y: mid.y + ny * 0.05 }, poly)) {
    nx = -nx;
    ny = -ny;
  }
  return { a, b, len, ux, uy, nx, ny };
}

export function sharedWalls(rooms: Room[]): SharedWall[] {
  const out: SharedWall[] = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const A = rooms[i];
      const B = rooms[j];
      for (let ea = 0; ea < A.poly.length; ea++) {
        const sa = seg(A.poly, ea);
        if (sa.len < MIN_SHARED) continue;
        for (let eb = 0; eb < B.poly.length; eb++) {
          const sb = seg(B.poly, eb);
          if (sb.len < MIN_SHARED) continue;
          // parallel, facing away from each other (back to back)
          if (Math.abs(sa.ux * sb.uy - sa.uy * sb.ux) > 0.01) continue;
          if (sa.nx * sb.nx + sa.ny * sb.ny > -0.99) continue;
          // B lies on A's outer side, within a wall's thickness
          const off = -((sb.a.x - sa.a.x) * sa.nx + (sb.a.y - sa.a.y) * sa.ny);
          if (off < -1e-6 || off > MAX_GAP) continue;
          const ta = (sb.a.x - sa.a.x) * sa.ux + (sb.a.y - sa.a.y) * sa.uy;
          const tb = (sb.b.x - sa.a.x) * sa.ux + (sb.b.y - sa.a.y) * sa.uy;
          const t0 = Math.max(0, Math.min(ta, tb));
          const t1 = Math.min(sa.len, Math.max(ta, tb));
          if (t1 - t0 < MIN_SHARED) continue;
          const at = (t: number) => ({ x: sa.a.x + sa.ux * t, y: sa.a.y + sa.uy * t });
          const proj = (p: Vec2) => (p.x - sb.a.x) * sb.ux + (p.y - sb.a.y) * sb.uy;
          const q0 = proj(at(t0));
          const q1 = proj(at(t1));
          const h = off / 2;
          out.push({
            a: { room: A.id, edge: ea, t0, t1 },
            b: { room: B.id, edge: eb, t0: Math.max(0, Math.min(q0, q1)), t1: Math.min(sb.len, Math.max(q0, q1)) },
            gap: off,
            p0: { x: at(t0).x - sa.nx * h, y: at(t0).y - sa.ny * h },
            p1: { x: at(t1).x - sa.nx * h, y: at(t1).y - sa.ny * h },
          });
        }
      }
    }
  }
  return out;
}

const edgeOf = (r: Room, k: number) => ({ a: r.poly[k], b: r.poly[(k + 1) % r.poly.length] });

/** A door edge with no door anywhere on it is one open passage, as drawn before. */
function edgeOpen(r: Room, k: number, items: PlacedItem[], byId: Map<string, FurnItem>): boolean {
  if ((r.openings[k] ?? 'wall') !== 'door') return false;
  const e = edgeOf(r, k);
  return doorSpans(e.a, e.b, items, byId).length === 0;
}

export interface WallPiece {
  key: string;
  a: Vec2;
  b: Vec2;
  /** Full thickness, centred on a→b. */
  thick: number;
  kind: EdgeKind;
  /** Door openings along a→b. */
  spans: DoorSpan[];
  /** The whole piece is an open passage (an archway, or a door edge with no door yet). */
  open: boolean;
  shared: boolean;
}

/** Interval maths on [0, len]. */
function subtract(len: number, cut: DoorSpan[]): DoorSpan[] {
  const s = [...cut].sort((p, q) => p.t0 - q.t0);
  const out: DoorSpan[] = [];
  let at = 0;
  for (const c of s) {
    if (c.t0 - at > 0.01) out.push({ t0: at, t1: c.t0 });
    at = Math.max(at, c.t1);
  }
  if (len - at > 0.01) out.push({ t0: at, t1: len });
  return out;
}

/**
 * Every wall to draw. Shared walls come once, thick enough to fill the gap
 * between the two rooms, and carry the door or archway between them; what is
 * left of each room's edges is drawn on the edge itself as before.
 */
let pieceCache: { rooms: Room[]; items: PlacedItem[]; out: WallPiece[] } | null = null;

export function wallPieces(rooms: Room[], items: PlacedItem[], byId: Map<string, FurnItem>): WallPiece[] {
  // The plan redraws on every pointer move; the walls only change with the
  // rooms or the furniture (a door moving), so the last answer is kept.
  if (pieceCache && pieceCache.rooms === rooms && pieceCache.items === items) return pieceCache.out;
  const out = computeWallPieces(rooms, items, byId);
  pieceCache = { rooms, items, out };
  return out;
}

function computeWallPieces(rooms: Room[], items: PlacedItem[], byId: Map<string, FurnItem>): WallPiece[] {
  const shared = sharedWalls(rooms);
  const byId2 = new Map(rooms.map((r) => [r.id, r]));
  const out: WallPiece[] = [];
  const insideAny = (p: Vec2) => rooms.some((r) => pointInPoly(p, r.poly));

  shared.forEach((w, n) => {
    const A = byId2.get(w.a.room)!;
    const B = byId2.get(w.b.room)!;
    const thick = w.gap + WALL_T;
    const len = Math.hypot(w.p1.x - w.p0.x, w.p1.y - w.p0.y);
    const ux = (w.p1.x - w.p0.x) / len;
    const uy = (w.p1.y - w.p0.y) / len;
    // Stretch each end over the junction it meets: into a crossing wall when
    // there is a room beyond it, or to the outer face when it reaches outside.
    const ext = (sx: number) => {
      const end = sx < 0 ? w.p0 : w.p1;
      const far = { x: end.x + ux * sx * 0.3, y: end.y + uy * sx * 0.3 };
      const side = thick / 2 + 0.15;
      const interior = insideAny({ x: far.x - uy * side, y: far.y + ux * side }) || insideAny({ x: far.x + uy * side, y: far.y - ux * side });
      return interior ? thick / 2 : WALL_T / 2;
    };
    const e0 = ext(-1);
    const e1 = ext(1);
    const p0 = { x: w.p0.x - ux * e0, y: w.p0.y - uy * e0 };
    const p1 = { x: w.p1.x + ux * e1, y: w.p1.y + uy * e1 };
    const spans = doorSpans(p0, p1, items, byId, w.gap / 2 + 0.3).filter((s) => s.t0 >= e0 - 0.01 && s.t1 <= e0 + len + 0.01);
    const open = !spans.length && (edgeOpen(A, w.a.edge, items, byId) || edgeOpen(B, w.b.edge, items, byId));
    out.push({ key: `s${n}-${A.id}-${w.a.edge}-${B.id}-${w.b.edge}`, a: p0, b: p1, thick, kind: spans.length || open ? 'door' : 'wall', spans, open, shared: true });
  });

  for (const r of rooms) {
    r.poly.forEach((_, k) => {
      const { a, b } = edgeOf(r, k);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const kind: EdgeKind = r.openings[k] ?? 'wall';
      const cuts = shared.flatMap((w) => [w.a, w.b]).filter((f) => f.room === r.id && f.edge === k);
      const rest = cuts.length ? subtract(len, cuts.map((f) => ({ t0: f.t0, t1: f.t1 }))) : [{ t0: 0, t1: len }];
      for (const iv of rest) {
        const pa = { x: a.x + ((b.x - a.x) * iv.t0) / len, y: a.y + ((b.y - a.y) * iv.t0) / len };
        const pb = { x: a.x + ((b.x - a.x) * iv.t1) / len, y: a.y + ((b.y - a.y) * iv.t1) / len };
        let pk: EdgeKind = kind;
        let spans: DoorSpan[] = [];
        let open = false;
        if (kind === 'door') {
          spans = doorSpans(pa, pb, items, byId);
          // An edge partly shared keeps its door where its doors are; the
          // stretches beside them are wall. Only a door edge with no door on it
          // anywhere stays one open passage, as before.
          open = !spans.length && !cuts.length && edgeOpen(r, k, items, byId);
          if (!spans.length && !open) pk = 'wall';
        }
        out.push({ key: `e-${r.id}-${k}-${iv.t0.toFixed(2)}`, a: pa, b: pb, thick: WALL_T, kind: pk, spans, open, shared: false });
      }
    });
  }
  return out;
}

// ------------------------------------------------------------------ links

export interface Link {
  a: string;
  /** null: the outside — a front (or garden) door. */
  b: string | null;
  kind: 'door' | 'arch';
  /** Room edges this link opens. */
  edges: { room: string; edge: number }[];
}

/** Living spaces that can open into each other without a door. */
const OPEN_PLAN: RoomKind[] = ['living', 'dining', 'kitchen'];
export const isPublic = (k: string) => (OPEN_PLAN as string[]).includes(k);
const PRIVATE: RoomKind[] = ['bedroom', 'kids', 'guest', 'nursery', 'bathroom', 'closet'];

/** Which rooms open into which, as the plan stands. */
export function homeLinks(rooms: Room[], items: PlacedItem[], byId: Map<string, FurnItem>): Link[] {
  const links: Link[] = [];
  const shared = sharedWalls(rooms);
  const R = new Map(rooms.map((r) => [r.id, r]));
  for (const w of shared) {
    const thick = w.gap;
    const spans = doorSpans(w.p0, w.p1, items, byId, thick / 2 + 0.3);
    const edges = [
      { room: w.a.room, edge: w.a.edge },
      { room: w.b.room, edge: w.b.edge },
    ];
    if (spans.length) links.push({ a: w.a.room, b: w.b.room, kind: 'door', edges });
    else if (edgeOpen(R.get(w.a.room)!, w.a.edge, items, byId) || edgeOpen(R.get(w.b.room)!, w.b.edge, items, byId))
      links.push({ a: w.a.room, b: w.b.room, kind: 'arch', edges });
  }
  // doors to the outside: on a stretch of edge no other room faces
  for (const r of rooms) {
    r.poly.forEach((_, k) => {
      const { a, b } = edgeOf(r, k);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const cuts = shared.flatMap((w) => [w.a, w.b]).filter((f) => f.room === r.id && f.edge === k);
      for (const iv of subtract(len, cuts.map((f) => ({ t0: f.t0, t1: f.t1 })))) {
        if (iv.t1 - iv.t0 < 0.5) continue;
        const pa = { x: a.x + ((b.x - a.x) * iv.t0) / len, y: a.y + ((b.y - a.y) * iv.t0) / len };
        const pb = { x: a.x + ((b.x - a.x) * iv.t1) / len, y: a.y + ((b.y - a.y) * iv.t1) / len };
        // only doors standing on this room's own side count as its outside door
        const mine = items.filter((i) => i.roomId === r.id);
        if (doorSpans(pa, pb, mine, byId, 0.1).length) links.push({ a: r.id, b: null, kind: 'door', edges: [{ room: r.id, edge: k }] });
      }
    });
  }
  return links;
}

// --------------------------------------------------------------- planning

/** How public a room is: lower is nearer the front door. */
function rank(k: RoomKind): number {
  switch (k) {
    case 'entryway':
    case 'hallway':
      return 0;
    case 'living':
      return 1;
    case 'dining':
      return 2;
    case 'kitchen':
      return 3;
    case 'sunroom':
    case 'office':
    case 'study':
    case 'library':
      return 4;
    case 'gym':
    case 'laundry':
    case 'pantry':
      return 5;
    default:
      return 6;
  }
}

function pickRoot(rooms: Room[]): Room {
  for (const want of [['entryway', 'hallway'], ['living'], ['dining'], ['kitchen']] as RoomKind[][]) {
    const r = rooms.find((x) => want.includes(x.kind));
    if (r) return r;
  }
  return [...rooms].sort((p, q) => Math.abs(polyArea(q.poly)) - Math.abs(polyArea(p.poly)))[0];
}

/** A rectangle to keep clear in front of a door or archway, for the fill grid. */
export interface Clear {
  a: Vec2;
  b: Vec2;
  margin: number;
}

export interface HomePlan {
  rooms: Room[];
  doors: PlacedItem[];
  clear: Clear[];
}

interface Candidate {
  w: SharedWall;
  /** How many of the two faces the plan marks as a door. */
  marks: number;
  len: number;
}

/**
 * Decide the doors for the home. `existing` are items that stay (another
 * room's furniture and doors when only one room is being filled); `only`
 * limits changes to links that touch that room.
 */
export function planHome(
  rooms: Room[],
  existing: PlacedItem[],
  library: FurnItem[],
  byId: Map<string, FurnItem>,
  tier: Tier,
  newUid: () => string,
  only?: string,
): HomePlan {
  const R = new Map(rooms.map((r) => [r.id, { ...r, openings: [...r.openings] }]));
  const out: PlacedItem[] = [];
  const clear: Clear[] = [];
  const doorsLib = library.filter((f) => f.type === 'doors' && tierUnlocked(f.tier, tier) && !f.spec.ribs);
  if (!rooms.length) return { rooms, doors: out, clear };
  const shared = sharedWalls(rooms);
  const kindOf = (id: string) => R.get(id)!.kind;
  const isDoorEdge = (f: Face) => (R.get(f.room)!.openings[f.edge] ?? 'wall') === 'door';
  const inScope = (a: string, b: string | null) => !only || a === only || b === only;

  // Links that already exist (doors kept from rooms not being refilled).
  const used = new Set<string>(); // `${room}:${edge}`
  const markUsed = (f: Face) => used.add(`${f.room}:${f.edge}`);
  const linked = new Map<string, Set<string>>();
  const join = (a: string, b: string) => {
    if (!linked.has(a)) linked.set(a, new Set());
    if (!linked.has(b)) linked.set(b, new Set());
    linked.get(a)!.add(b);
    linked.get(b)!.add(a);
  };
  const cands: Candidate[] = [];
  for (const w of shared) {
    const len = w.a.t1 - w.a.t0;
    if (doorSpans(w.p0, w.p1, existing, byId, w.gap / 2 + 0.3).length) {
      join(w.a.room, w.b.room);
      markUsed(w.a);
      markUsed(w.b);
      continue;
    }
    if (len >= MIN_DOOR) cands.push({ w, marks: (isDoorEdge(w.a) ? 1 : 0) + (isDoorEdge(w.b) ? 1 : 0), len });
  }

  // ---- connect every room, cheapest first, from the front of the home
  const root = pickRoot(rooms);
  const reached = new Set<string>([root.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [a, set] of linked) if (reached.has(a)) for (const b of set) if (!reached.has(b)) { reached.add(b); grew = true; }
  }
  const cost = (from: string, to: string, c: Candidate) => {
    const P = kindOf(from);
    const T = kindOf(to);
    let k = rank(P) - 2 * c.marks + (c.marks === 0 ? 3 : 0) - 0.1 * Math.min(c.len, 3);
    if (PRIVATE.includes(P)) k += T === 'bathroom' || T === 'closet' ? 3 : 30; // no corridor bedrooms
    if (P === 'kitchen' && T === 'bathroom') k += 12;
    if (P === 'bathroom' || P === 'closet') k += 40;
    if (T === 'pantry' && P === 'kitchen') k -= 3;
    return k;
  };
  const tree: { from: string; to: string; c: Candidate }[] = [];
  for (;;) {
    let best: { from: string; to: string; c: Candidate; k: number } | null = null;
    for (const c of cands) {
      const ra = reached.has(c.w.a.room);
      const rb = reached.has(c.w.b.room);
      if (ra === rb) continue;
      const from = ra ? c.w.a.room : c.w.b.room;
      const to = ra ? c.w.b.room : c.w.a.room;
      const k = cost(from, to, c);
      if (!best || k < best.k) best = { from, to, c, k };
    }
    if (!best) break;
    tree.push(best);
    reached.add(best.to);
  }
  // Open plan: living spaces the plan joins on both sides open into each other.
  const extraArches = cands.filter(
    (c) => c.marks === 2 && isPublic(kindOf(c.w.a.room)) && isPublic(kindOf(c.w.b.room)) && !tree.some((t) => t.c === c),
  );

  // ---- doors or archways
  // An archway is an edge left open, so the open face must face only the one
  // room and carry no door; otherwise the link gets a door after all.
  const facesOn = (f: Face) => shared.filter((w) => (w.a.room === f.room && w.a.edge === f.edge) || (w.b.room === f.room && w.b.edge === f.edge)).length;
  const doorEdges = new Set<string>();
  type Plan = { from: string; to: string; c: Candidate; arch: boolean };
  const plans: Plan[] = [
    ...tree.map((t) => ({ ...t, arch: false })),
    ...extraArches.map((c) => ({ from: c.w.a.room, to: c.w.b.room, c, arch: true })),
  ].filter((p) => inScope(p.from, p.to));
  for (const p of plans) {
    if (!p.arch && p.c.marks === 2 && isPublic(kindOf(p.from)) && isPublic(kindOf(p.to)) && p.c.len >= 1.0) p.arch = true;
  }
  // doors first, so archways know which edges carry a door
  const hostFace = (p: Plan): Face => (p.c.w.a.room === p.to ? p.c.w.a : p.c.w.b);
  for (const p of plans) if (!p.arch) doorEdges.add(`${hostFace(p).room}:${hostFace(p).edge}`);
  for (const p of plans) {
    if (!p.arch) continue;
    const ok = [p.c.w.a, p.c.w.b].find((f) => isDoorEdge(f) && facesOn(f) === 1 && !doorEdges.has(`${f.room}:${f.edge}`));
    if (!ok) {
      p.arch = false;
      doorEdges.add(`${hostFace(p).room}:${hostFace(p).edge}`);
    }
  }

  const pickDoor = (kind: RoomKind, room: number) => {
    let pick: FurnItem | undefined;
    for (const k of preference(kind, room + 2 * CORNER)) {
      pick = doorsLib.find((f) => f.kind === k && f.w <= room);
      if (pick) break;
    }
    return pick ?? doorsLib.filter((f) => f.w <= room).sort((p, q) => Math.abs(p.w - 0.9) - Math.abs(q.w - 0.9))[0];
  };
  const hang = (roomId: string, edge: number, t0: number, t1: number, kind: RoomKind, nearCorner: boolean) => {
    const r = R.get(roomId)!;
    const s = seg(r.poly, edge);
    const pick = pickDoor(kind, t1 - t0 - 2 * CORNER);
    if (!pick) return false;
    // A bedroom door goes by a corner, so the rest of the wall is usable; a
    // living-room door sits in the middle of its stretch.
    let tc = (t0 + t1) / 2;
    if (nearCorner && t1 - t0 >= pick.w + 2 * CORNER + 0.5) {
      const atCorner = (t: number) => r.poly.some((v) => Math.hypot(v.x - (s.a.x + s.ux * t), v.y - (s.a.y + s.uy * t)) < 0.06);
      const m = CORNER + 0.07 + pick.w / 2;
      tc = atCorner(t0) ? t0 + m : atCorner(t1) ? t1 - m : t0 + m;
    }
    const x = s.a.x + s.ux * tc + s.nx * (pick.d / 2);
    const y = s.a.y + s.uy * tc + s.ny * (pick.d / 2);
    const rot = ((Math.round((Math.atan2(s.nx, -s.ny) * 180) / Math.PI) % 360) + 360) % 360;
    out.push({ uid: newUid(), itemId: pick.id, roomId, x, y, rot, colorIdx: 0 });
    const half = pick.w / 2 + 0.1;
    clear.push({
      a: { x: s.a.x + s.ux * (tc - half), y: s.a.y + s.uy * (tc - half) },
      b: { x: s.a.x + s.ux * (tc + half), y: s.a.y + s.uy * (tc + half) },
      margin: Math.max(0.91, Math.min(pick.w, 1.0)),
    });
    if ((r.openings[edge] ?? 'wall') !== 'door') r.openings[edge] = 'door';
    used.add(`${roomId}:${edge}`);
    return true;
  };

  for (const p of plans) {
    const f = hostFace(p);
    const other = f === p.c.w.a ? p.c.w.b : p.c.w.a;
    if (p.arch) {
      for (const g of [p.c.w.a, p.c.w.b]) {
        R.get(g.room)!.openings[g.edge] = 'door';
        markUsed(g);
      }
      const s = seg(R.get(f.room)!.poly, f.edge);
      clear.push({ a: { x: s.a.x + s.ux * f.t0, y: s.a.y + s.uy * f.t0 }, b: { x: s.a.x + s.ux * f.t1, y: s.a.y + s.uy * f.t1 }, margin: 0.6 });
      continue;
    }
    if (hang(f.room, f.edge, f.t0, f.t1, kindOf(f.room), PRIVATE.includes(kindOf(f.room)) || kindOf(f.room) === 'office')) markUsed(other);
  }

  // ---- front door
  const exterior = (r: Room, k: number) => {
    const s = seg(r.poly, k);
    const cuts = shared.flatMap((w) => [w.a, w.b]).filter((f) => f.room === r.id && f.edge === k);
    return subtract(s.len, cuts.map((f) => ({ t0: f.t0, t1: f.t1 }))).filter((iv) => iv.t1 - iv.t0 >= MIN_DOOR);
  };
  const facesRoom = (room: string, k: number) => shared.some((w) => (w.a.room === room && w.a.edge === k) || (w.b.room === room && w.b.edge === k));
  const hasFront = existing.some((d) => {
    if (byId.get(d.itemId)?.type !== 'doors') return false;
    const r = R.get(d.roomId);
    if (!r) return false;
    return r.poly.some((_, k) => exterior(r, k).some((iv) => {
      const s = seg(r.poly, k);
      const along = (d.x - s.a.x) * s.ux + (d.y - s.a.y) * s.uy;
      const off = Math.abs((d.x - s.a.x) * s.nx + (d.y - s.a.y) * s.ny);
      return off < 0.15 && along > iv.t0 && along < iv.t1;
    }));
  });
  if (!hasFront) {
    // A door edge on the outside, the front room's first; failing that, the
    // front room's longest outside wall that is not a window.
    const order = [root, ...[...R.values()].filter((r) => r.id !== root.id).sort((p, q) => rank(p.kind) - rank(q.kind))];
    let done = false;
    for (const r of order) {
      if (done) break;
      if (only && r.id !== only && r.id !== root.id) continue;
      // edges wholly on the outside before ones that also face a room
      const ks = r.poly
        .map((_, k) => k)
        .filter((k) => (r.openings[k] ?? 'wall') === 'door')
        .sort((p, q) => Number(facesRoom(r.id, p)) - Number(facesRoom(r.id, q)));
      for (const k of ks) {
        if (done) break;
        const iv = exterior(r, k).sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0))[0];
        if (iv && hang(r.id, k, iv.t0, iv.t1, r.kind, false)) done = true;
      }
    }
    const rr = R.get(root.id)!;
    if (!done && (!only || only === root.id)) {
      const opts = rr.poly
        .map((_, k) => ({ k, iv: exterior(rr, k).sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0))[0] }))
        .filter((o) => o.iv && (rr.openings[o.k] ?? 'wall') === 'wall')
        .sort((p, q) => q.iv.t1 - q.iv.t0 - (p.iv.t1 - p.iv.t0));
      if (opts[0]) hang(rr.id, opts[0].k, opts[0].iv.t0, opts[0].iv.t1, rr.kind, false);
    }
  }

  // ---- other outside door edges: a garden door from a sunroom; a flat has one way in
  for (const r of R.values()) {
    if (only && r.id !== only) continue;
    r.poly.forEach((_, k) => {
      if ((r.openings[k] ?? 'wall') !== 'door' || used.has(`${r.id}:${k}`)) return;
      const iv = exterior(r, k).sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0))[0];
      const faces = shared.some((w) => (w.a.room === r.id && w.a.edge === k) || (w.b.room === r.id && w.b.edge === k));
      if (iv && !faces && r.kind === 'sunroom') hang(r.id, k, iv.t0, iv.t1, r.kind, false);
    });
  }

  // ---- door edges nothing uses go back to wall
  for (const r of R.values()) {
    if (only && r.id !== only) continue;
    r.openings = r.openings.map((o, k) => (o === 'door' && !used.has(`${r.id}:${k}`) ? 'wall' : o));
  }
  // An edge whose shared stretches all stay wall but which faces a room the
  // plan opened elsewhere is fine; nothing else to do.
  return { rooms: rooms.map((r) => R.get(r.id)!), doors: out, clear };
}

void edgeOf;
