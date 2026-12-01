// Doors for AI Fill, and the span each door takes up in its wall.
//
// A room's door edge used to be a hole the full length of that wall, and AI
// Fill never put anything in it — so every filled room had a 3–4 m gap where
// its door should be. This puts a real door in each door opening (room edges
// marked as doors and built walls of kind door), and tells the 2D and 3D views
// which part of the edge the door actually occupies so the rest stays wall.
import type { EdgeKind, FurnItem, PlacedItem, RoomKind, Tier, Vec2 } from '../types';
import { tierUnlocked } from '../types';
import { pointInPoly } from './geometry';

/** How far off the wall line a door can stand and still count as in it. */
const ON_LINE = 0.3;
/** Space kept each side of the door for its jambs (6 cm) and a little trim. */
const CORNER = 0.08;

export interface DoorSpan {
  /** Distance along the edge from `a`, metres. */
  t0: number;
  t1: number;
}

/**
 * The stretches of edge a→b filled by a door. Empty when no door stands in it,
 * in which case the edge is drawn as before: one open passage.
 */
export function doorSpans(a: Vec2, b: Vec2, items: PlacedItem[], byId: Map<string, FurnItem>): DoorSpan[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [];
  const ux = dx / len;
  const uy = dy / len;
  const out: DoorSpan[] = [];
  for (const it of items) {
    const f = byId.get(it.itemId);
    if (!f || f.type !== 'doors') continue;
    const px = it.x - a.x;
    const py = it.y - a.y;
    const along = px * ux + py * uy;
    const off = Math.abs(px * -uy + py * ux);
    if (off > ON_LINE) continue;
    // The leaf lies along the door's local x; only its share along this edge counts.
    const r = (it.rot * Math.PI) / 180;
    const half = (f.w / 2) * Math.abs(Math.cos(r) * ux + Math.sin(r) * uy);
    if (half < 0.2) continue; // standing across the wall, not in it
    const t0 = Math.max(0, along - half);
    const t1 = Math.min(len, along + half);
    if (t1 - t0 > 0.2) out.push({ t0, t1 });
  }
  out.sort((p, q) => p.t0 - q.t0);
  // merge overlaps so the wall between them is never negative
  const merged: DoorSpan[] = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (last && s.t0 <= last.t1) last.t1 = Math.max(last.t1, s.t1);
    else merged.push({ ...s });
  }
  return merged;
}

/** The parts of an edge of length `len` that stay solid wall around the spans. */
export function solidBetween(len: number, spans: DoorSpan[]): DoorSpan[] {
  const out: DoorSpan[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.t0 - at > 0.01) out.push({ t0: at, t1: s.t0 });
    at = Math.max(at, s.t1);
  }
  if (len - at > 0.01) out.push({ t0: at, t1: len });
  return out;
}

// Which door suits which opening. Kinds are tried in order; the first unlocked
// one that fits the opening wins, so the free tier always gets a door.
const WIDE_ROOMS: RoomKind[] = ['living', 'dining'];
const GARDEN_ROOMS: RoomKind[] = ['sunroom'];
const SMALL_ROOMS: RoomKind[] = ['bathroom', 'closet', 'pantry', 'laundry'];

function preference(kind: RoomKind, opening: number): string[] {
  if (GARDEN_ROOMS.includes(kind) && opening >= 2.7) return ['sliding', 'french', 'double', 'single'];
  if (WIDE_ROOMS.includes(kind) && opening >= 2.4) return ['double', 'french', 'single'];
  if (SMALL_ROOMS.includes(kind)) return ['pocket', 'flush', 'single'];
  return ['single', 'flush'];
}

export interface DoorOpening {
  a: Vec2;
  b: Vec2;
  kind: EdgeKind;
}

/**
 * Doors for one room: one in each door opening that has none yet. `others` is
 * every item already in the plan (so a door shared by two rooms is hung once).
 */
export function planDoors(
  poly: Vec2[],
  edges: DoorOpening[],
  roomId: string,
  roomKind: RoomKind,
  others: PlacedItem[],
  library: FurnItem[],
  byId: Map<string, FurnItem>,
  tier: Tier,
  newUid: () => string,
  /** Door edges of the other rooms: a doorway is shared with the room facing it. */
  facing: DoorOpening[] = [],
): PlacedItem[] {
  const doors = library.filter((f) => f.type === 'doors' && tierUnlocked(f.tier, tier));
  if (!doors.length) return [];
  const out: PlacedItem[] = [];
  for (const e of edges) {
    if (e.kind !== 'door') continue;
    const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    if (len < 0.7) continue;
    const ux = (e.b.x - e.a.x) / len;
    const uy = (e.b.y - e.a.y) / len;
    const mid = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 };
    // A built partition only belongs to this room if it stands in it.
    const onBoundary = poly.some((p, i) => {
      const q = poly[(i + 1) % poly.length];
      return sameSeg(p, q, e.a, e.b);
    });
    if (!onBoundary && !pointInPoly(mid, poly)) continue;
    // Inward normal: the side of the edge the room is on.
    let nx = -uy;
    let ny = ux;
    if (onBoundary && !pointInPoly({ x: mid.x + nx * 0.2, y: mid.y + ny * 0.2 }, poly)) {
      nx = -nx;
      ny = -ny;
    }
    // Where along this edge a door may go. A door edge facing another room's
    // door edge across the wall is one doorway, so the door goes where the two
    // overlap — never hanging past the end of the room behind it. A long wall
    // facing two rooms gets one door into each.
    const stretches: DoorSpan[] = [];
    for (const f of facing) {
      const fl = Math.hypot(f.b.x - f.a.x, f.b.y - f.a.y);
      if (fl < 0.7) continue;
      const parallel = Math.abs(((f.b.x - f.a.x) / fl) * -uy + ((f.b.y - f.a.y) / fl) * ux) < 0.02;
      if (!parallel) continue;
      const off = Math.abs((f.a.x - e.a.x) * -uy + (f.a.y - e.a.y) * ux);
      if (off > ON_LINE + 0.05 || off < 1e-6) continue;
      const ta = (f.a.x - e.a.x) * ux + (f.a.y - e.a.y) * uy;
      const tb = (f.b.x - e.a.x) * ux + (f.b.y - e.a.y) * uy;
      const t0 = Math.max(0, Math.min(ta, tb));
      const t1 = Math.min(len, Math.max(ta, tb));
      if (t1 - t0 >= 0.7) stretches.push({ t0, t1 });
    }
    if (!stretches.length) stretches.push({ t0: 0, t1: len });

    const hung = doorSpans(e.a, e.b, [...others, ...out], byId);
    for (const st of stretches) {
      if (hung.some((h) => h.t1 > st.t0 + 0.05 && h.t0 < st.t1 - 0.05)) continue;
      const room = st.t1 - st.t0 - 2 * CORNER;
      let pick: FurnItem | undefined;
      for (const k of preference(roomKind, st.t1 - st.t0)) {
        pick = doors.find((f) => f.kind === k && f.w <= room);
        if (pick) break;
      }
      pick ??= doors.filter((f) => f.w <= room).sort((p, q) => Math.abs(p.w - 0.9) - Math.abs(q.w - 0.9))[0];
      if (!pick) continue;
      const tc = (st.t0 + st.t1) / 2;
      // Front faces into the room, so the leaf lies along the wall and swings in.
      const rot = Math.round((Math.atan2(nx, -ny) * 180) / Math.PI);
      const inset = onBoundary ? pick.d / 2 : 0;
      out.push({
        uid: newUid(),
        itemId: pick.id,
        roomId,
        x: e.a.x + ux * tc + nx * inset,
        y: e.a.y + uy * tc + ny * inset,
        rot: ((rot % 360) + 360) % 360,
        colorIdx: 0,
      });
    }
  }
  return out;
}

function sameSeg(p: Vec2, q: Vec2, a: Vec2, b: Vec2): boolean {
  const eq = (u: Vec2, v: Vec2) => Math.abs(u.x - v.x) < 1e-6 && Math.abs(u.y - v.y) < 1e-6;
  return (eq(p, a) && eq(q, b)) || (eq(p, b) && eq(q, a));
}
