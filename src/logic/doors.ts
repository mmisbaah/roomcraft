// The span each door takes up in its wall, and which door suits an opening.
//
// A door edge used to be a hole the full length of that wall. The 2D and 3D
// views ask doorSpans which part of a wall a door actually occupies so the
// rest stays wall; logic/home.ts decides where the doors go.
import type { FurnItem, PlacedItem, RoomKind, Vec2 } from '../types';

/** How far off the wall line a door can stand and still count as in it. */
const ON_LINE = 0.3;
/** Space kept each side of the door for its jambs (6 cm) and a little trim. */
export const CORNER = 0.08;

export interface DoorSpan {
  /** Distance along the edge from `a`, metres. */
  t0: number;
  t1: number;
}

/**
 * The stretches of edge a→b filled by a door. Empty when no door stands in it,
 * in which case the edge is drawn as before: one open passage.
 */
export function doorSpans(a: Vec2, b: Vec2, items: PlacedItem[], byId: Map<string, FurnItem>, tol = ON_LINE): DoorSpan[] {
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
    if (off > tol) continue;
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

export function preference(kind: RoomKind, opening: number): string[] {
  if (GARDEN_ROOMS.includes(kind) && opening >= 2.7) return ['sliding', 'french', 'double', 'single'];
  if (WIDE_ROOMS.includes(kind) && opening >= 2.4) return ['double', 'french', 'single'];
  if (SMALL_ROOMS.includes(kind)) return ['pocket', 'flush', 'single'];
  return ['single', 'flush'];
}
