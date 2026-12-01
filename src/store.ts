// Central app state (zustand).

import { create } from 'zustand';
import { ITEM_INDEX, LIBRARY } from './data/items';
import {
  cleanPolygon,
  distPointSeg,
  pointInPoly,
  polyArea,
  polyCentroid,
  polysOverlap,
  rotatedSize,
} from './logic/geometry';
import { blockWall, buildGridFor, CELL, type Grid } from './logic/grid';
import { findEnclosedFaces } from './logic/enclose';
import {
  CLOSE_RADIUS,
  dist2,
  snapWallPoint,
  startWallPoint,
  suggestOpenings,
  wallSegments,
  type WallSnapMode,
} from './logic/wallsnap';
import {
  canPlace,
  canPlaceManual,
  canPlaceRaw,
  findBestSpot,
  nextWallSpot,
  projectToWall,
  PRESETS,
  refineLayout,
  ROOM_LABEL,
  stepsFromNote,
  withCeilingLight,
  coverageBudget,
  floorPieceLimit,
  isFlat,
  oddCount,
  ceilingLightGrid,
  CHAIR_LIMIT,
  CHAIR_LIMIT_EXEMPT,
  REPEAT_EXEMPT,
  CATEGORY_LIMIT,
  DECOR_LIMIT,
  DECOR_TYPES,
  COVERAGE_FLOOR,
  DUPLICATE_FREE_AREA_MAX,
  KIND_SUBSTITUTES,
  ROOM_EXTRA_KINDS,
  presetKinds,
  isLight,
  type EdgeInfo,
  type PresetStep,
} from './logic/placement';
import { isChair } from './logic/roomrules';
import { styleById } from './data/styles';
import { STARTERS, starterPoly } from './data/starters';

export type Panel = 'share' | 'shop' | 'progress' | 'challenge' | 'whatsnew';

export interface FillOpts {
  roomId?: string;
  style?: string;
  tier?: Tier;
  quiet?: boolean;
  /** 0–1: how far from the single best arrangement to roam (Shuffle). */
  variety?: number;
}
import { composeLivingGroup, cornerSpots, isGroupPiece, lampBesideSeat, openFit, relatticeOverTable, snapToWall, wallSpots } from './logic/livingplan';
import { composeBath, composeBedGroup, composeKitchen, isBathGroupPiece, isBedGroupPiece, isKitchenGroupPiece, isOverRunPiece, spotOverRun } from './logic/roomplan';
import { activateLicense, getLicense, startCheckout } from './lib/checkout';
import { CLEARANCE, RULES } from './logic/rules';
import { planHome } from './logic/home';
import type {
  BuiltWall,
  EdgeKind,
  FurnItem,
  PlacedItem,
  Room,
  RoomKind,
  Tier,
  Vec2,
  ViewMode,
} from './types';
import { tierUnlocked } from './types';

let uidSeq = 0;
const nextUid = () => `p${++uidSeq}-${Date.now().toString(36)}`;
let wallSeq = 0;
const nextWallId = () => `w${++wallSeq}-${Date.now().toString(36)}`;

/**
 * Placement grid for a room with built walls: partition cells become blocked so
 * new furniture (and AI Fill) refuses to land on them. Door edges additionally
 * block a 36 in (0.91 m) approach zone — the door swing plus the entry path
 * (rules 1, 2, 17, 126) — so nothing can be dropped in front of a door.
 */
function makeGrid(rooms: Room[], walls: BuiltWall[]): Grid {
  const g = buildGridFor(rooms.map((r) => r.poly));
  for (const w of walls) blockWall(g, w.a, w.b);
  for (const r of rooms) {
    for (let i = 0; i < r.poly.length; i++) {
      if ((r.openings[i] ?? 'wall') === 'door') {
        blockWall(g, r.poly[i], r.poly[(i + 1) % r.poly.length], CLEARANCE.doorApproach);
      }
    }
  }
  for (const w of walls) {
    if (w.kind === 'door') blockWall(g, w.a, w.b, CLEARANCE.doorApproach);
  }
  return g;
}

/** Room edges + built partitions, so wall-mounted art/sconces can use either. */
/**
 * A door is an opening, not a picture of a door hung on the wall.
 *
 * When one lands on a wall it turns that stretch of wall into an opening —
 * jambs and a head with a hole between — so the leaf fills a real gap instead
 * of sitting on solid plaster. Returns the rooms with the edge converted, or
 * unchanged when the door is not close enough to a wall to be in one.
 */
function doorEdgeIndex(poly: Vec2[], x: number, y: number): number {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = distPointSeg({ x, y }, poly[i], poly[(i + 1) % poly.length]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return bestD <= 0.5 ? best : -1;
}

function withDoorOpening(rooms: Room[], roomId: string, x: number, y: number): Room[] {
  return rooms.map((r) => {
    if (r.id !== roomId) return r;
    const i = doorEdgeIndex(r.poly, x, y);
    if (i < 0) return r;
    if (r.openings[i] === 'door') return r;
    return { ...r, openings: r.openings.map((o, k) => (k === i ? 'door' : o)) };
  });
}

/**
 * Put a wall back if the last door standing in its opening has gone, so deleting
 * a door does not leave a hole with nothing in it.
 *
 * Only the one edge the door occupied is considered. A room's openings are
 * seeded with a suggested door that no door object has claimed, and sweeping
 * every door-looking edge would close those too — turning one deletion into a
 * plan-wide rewrite.
 */
function releaseDoorEdge(
  rooms: Room[],
  roomId: string,
  x: number,
  y: number,
  remaining: PlacedItem[],
): Room[] {
  return rooms.map((r) => {
    if (r.id !== roomId) return r;
    const idx = doorEdgeIndex(r.poly, x, y);
    if (idx < 0 || r.openings[idx] !== 'door') return r;
    const stillThere = remaining.some((it) => {
      if (it.roomId !== r.id) return false;
      if (ITEM_INDEX.get(it.itemId)?.type !== 'doors') return false;
      return doorEdgeIndex(r.poly, it.x, it.y) === idx;
    });
    if (stillThere) return r;
    return { ...r, openings: r.openings.map((o, k) => (k === idx ? 'wall' : o)) };
  });
}

export function edgesOf(poly: Vec2[], openings: EdgeKind[], walls: BuiltWall[] = []): EdgeInfo[] {
  const base = poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], kind: openings[i] ?? 'wall' }));
  return [...base, ...walls.map((w) => ({ a: w.a, b: w.b, kind: w.kind }))];
}

/** Suggest one window (longest edge) and one door (shortest edge). */
/**
 * Saved-project format. v1 stored a single `room`; v2 stores every room on the
 * plan. Loading accepts both so projects saved by earlier builds still open.
 */
interface ProjectV1 {
  room: Vec2[];
  openings: EdgeKind[];
  items: PlacedItem[];
  roomKind: RoomKind;
  walls: BuiltWall[];
}

interface ProjectV2 {
  rooms: Room[];
  items: PlacedItem[];
  walls: BuiltWall[];
  activeRoomId: string | null;
}

type Project = ProjectV1 | ProjectV2;

const DEMO_ROOMS: Room[] = [
  {
    id: 'demo-living',
    poly: [
      { x: 0, y: 0 },
      { x: 5.6, y: 0 },
      { x: 5.6, y: 4.2 },
      { x: 2.2, y: 4.2 },
      { x: 2.2, y: 5.4 },
      { x: 0, y: 5.4 },
    ],
    openings: ['window', 'wall', 'wall', 'door', 'wall', 'wall'],
    kind: 'living',
    name: '',
    note: '',
  },
  {
    id: 'demo-kitchen',
    poly: [
      { x: 6.4, y: 0 },
      { x: 10.6, y: 0 },
      { x: 10.6, y: 3.8 },
      { x: 6.4, y: 3.8 },
    ],
    openings: ['window', 'wall', 'window', 'door'],
    kind: 'kitchen',
    name: '',
    note: '',
  },
];

const DEMO_WALLS: BuiltWall[] = [];

export interface AppState {
  tier: Tier;
  mode: ViewMode;
  draft: Vec2[] | null; // polygon currently being drawn
  /** Every enclosed space on the plan. */
  rooms: Room[];
  /** The room being edited / furnished; new items land here. */
  activeRoomId: string | null;
  /** Room the description dialog is open for, or null. */
  pendingRoomId: string | null;
  grid: Grid | null;
  items: PlacedItem[];
  selected: string | null;
  edgeEdit: boolean;
  /** Free-built partitions (🧱 tool), independent of the room outline. */
  walls: BuiltWall[];
  wallBuild: boolean;
  /**
   * Armed by the "Create room" button: the next drag on the ground lays out a
   * room as a plain rectangle. A room does not need walls — the walls are
   * decoration on the outline — and this is the direct way to say "make me a
   * room here" instead of tapping each corner and then tapping the first one
   * again to close the loop.
   */
  roomCreate: boolean;
  /** Chain of snapped points for the wall currently being drawn. */
  wallDraft: Vec2[] | null;
  /**
   * The chain point currently being repositioned, with where it was before the
   * move so Esc can put it back exactly. Only ever set for the last clicked
   * point — the ✊ Grab button stops there — because that is the one the user
   * has just placed and most often got slightly wrong.
   */
  wallGrab: { index: number; orig: Vec2 } | null;
  /**
   * Angle (rad) of the wall the current chain is drawn from; null = started on
   * free ground (falls back to the global 45° axes). Every segment of the
   * chain snaps to `wallRef + k*45°`, so new walls stay parallel / square to
   * the wall they were started from.
   */
  wallRef: number | null;
  /**
   * Wall-tool snapping. `align` keeps walls square and parallel; `free` lets a
   * wall sit at any angle, for plans that don't follow the grid.
   */
  wallSnap: WallSnapMode;
  upgradeOpen: boolean;
  welcomeOpen: boolean;
  /** 🎲 Shuffle dialog. */
  shuffleOpen: boolean;
  /** Which side panel is open, if any. */
  panel: Panel | null;
  checkingOut: boolean;
  toast: string | null;

  toastMsg: (m: string) => void;
  setMode: (m: ViewMode) => void;
  setTier: (t: Tier) => void;
  setActiveRoom: (id: string) => void;
  setRoomKind: (k: RoomKind) => void;
  setRoomName: (n: string) => void;
  /** Record what the room is for — name, purpose and a free-text description. */
  describeRoom: (id: string, patch: { name: string; kind: RoomKind; note: string }) => void;
  /** Open / dismiss the "what is this room?" dialog. */
  askRoom: (id: string | null) => void;
  /** Add a room from a closed outline and make it active. */
  addRoom: (poly: Vec2[], openings?: EdgeKind[]) => boolean;
  setRoomCreate: (v: boolean) => void;
  /** Delete a room along with everything inside it. */
  removeRoom: (id: string) => void;
  setEdgeEdit: (v: boolean) => void;
  setWallBuild: (v: boolean) => void;
  setWallSnap: (m: WallSnapMode) => void;
  addWallPoint: (p: Vec2) => void;
  finishWallDraft: () => void;
  grabWallPoint: () => void;
  moveWallGrab: (p: Vec2) => void;
  finishWallGrab: () => void;
  cancelWallGrab: () => void;
  removeWall: (id: string) => void;
  select: (uid: string | null) => void;
  setUpgradeOpen: (v: boolean) => void;
  setWelcomeOpen: (v: boolean) => void;
  setShuffleOpen: (v: boolean) => void;
  setPanel: (p: Panel | null) => void;
  /** Replace the plan with a saved one (cloud project, shared link, layout). */
  applyPlan: (d: { rooms: Room[]; items: PlacedItem[]; walls?: BuiltWall[]; activeRoomId?: string | null }) => void;

  addDraftPoint: (p: Vec2) => void;
  cancelDraft: () => void;
  closeDraft: () => void;
  clearRoom: () => void;

  addItem: (itemId: string) => void;
  tryMove: (uid: string, x: number, y: number) => boolean;
  tryMoveFine: (uid: string, x: number, y: number) => boolean;
  tryMoveRaw: (uid: string, x: number, y: number) => boolean;
  rotateSelected: () => void;
  duplicateSelected: () => void;
  removeSelected: () => void;
  setColorIdx: (uid: string, idx: number) => void;
  cycleEdge: (roomId: string, idx: number) => void;
  cycleWallEdge: (id: string) => void;

  /**
   * Furnish the plan. Options: only one room, a preferred style, the tier to
   * draw from (Shuffle's Pro look), and `quiet` to skip the toast. Button
   * handlers pass a click event, which is ignored.
   */
  aiFill: (opts?: FillOpts | unknown) => void;
  clearItems: () => void;

  checkout: (tier: 'pro' | 'max') => Promise<void>;
  handleCheckoutReturn: () => Promise<void>;
  saveProject: () => void;
  loadProject: () => void;
  loadDemo: () => void;
  /** Open a starting plan, furnish it and show it in 3D. */
  loadStarter: (id: string) => void;
}

function toast(get: () => AppState, set: (s: Partial<AppState>) => void, m: string) {
  set({ toast: m });
  window.clearTimeout((toast as any)._t);
  (toast as any)._t = window.setTimeout(() => {
    if (get().toast === m) set({ toast: null });
  }, 2800);
}

let roomSeq = 0;
const nextRoomId = () => `r${++roomSeq}-${Date.now().toString(36)}`;

/**
 * How many of one kind are reasonable in a single room.
 *
 * A kitchen has one fridge and one range — the working triangle is one of each.
 * Without this, a preset step that names a kind draws from the whole unlocked
 * pool and a kitchen can come out with four fridges and no hob. Past the cap a
 * step moves on to a different piece of the same category, which is how the
 * free rows end up as cabinet runs rather than duplicates.
 */
/** Rooms whose furniture is fixtures and storage, never armchairs or side tables. */
const UTILITY_ROOMS: RoomKind[] = ['bathroom', 'laundry', 'pantry', 'closet'];

const ROOM_QUANTITY: Record<string, number> = {
  'kitchen:fridge': 1,
  'kitchen:range': 1,
  'kitchen:cooktop': 1,
  'kitchen:sinkbase': 1,
  'kitchen:dishwasher': 1,
  'kitchen:hood': 1,
  'kitchen:microwave': 1,
  'kitchen:island': 1,
  'kitchen:peninsula': 1,
  'kitchen:pantry': 1,
  'kitchen:freezer': 1,
  'kitchen:cart': 1,
  'kitchen:recycle': 1,
  'kitchen:wallcab': 3,
  'kitchen:basecab': 4,
  'kitchen:drawerbank': 2,
  'dining:dining': 1,
  'dining:round': 1,
  'dining:trestle': 1,
  'dining:oval': 1,
  'dining:bar': 1,
  'dining:banquet': 1,
  'dining:buffet': 1,
  'dining:china': 1,
  'dining:console': 1,
  'dining:winerack': 1,
  'dining:etagere': 1,
  'dining:serving': 1,
  'dining:barcart': 1,
  'seating:sofa': 1,
  'seating:dining': 8,
  'seating:accent': 4,
  // Caps for the pieces a large room tops up with. Without these the coverage
  // top-up could happily add a fifth coffee table, because an uncapped kind has
  // no limit at all — the list of distinct items, not the count, was the only
  // brake. Repeated pieces are normal in a real room: two nightstands, four
  // dining chairs, a pair of side tables.
  'seating:loveseat': 1,
  'seating:bench': 2,
  'seating:stool': 4,
  'seating:ottoman': 2,
  'seating:pouf': 3,
  'tables:coffee': 2,
  'tables:dining': 2,
  'tables:round': 1,
  'tables:side': 4,
  'tables:console': 2,
  'tables:desk': 1,
  'tables:vanity': 1,
  'tables:accent': 3,
  'tables:nested': 1,
  'storage:bookcase': 3,
  'storage:nightstand': 4,
  'storage:dresser': 2,
  'storage:chest': 3,
  'storage:shelving': 3,
  'storage:cabinet': 3,
  'storage:credenza': 2,
  'storage:sideboard': 1,
  'storage:buffet': 1,
  'storage:armoire': 1,
  'storage:wardrobe': 1,
  'storage:media': 2,
  'beds:platform': 1,
  'beds:upholstered': 1,
  'beds:panel': 1,
  'beds:canopy': 1,
  'beds:sleigh': 1,
  'dining:bench': 2,
  // A nursery has one crib and one changing table; two of either is a mistake,
  // not a variety. Same reasoning for the single-occupancy kit in the other
  // rule-driven categories — a gym gets one treadmill, a laundry one washer.
  'nursery:crib': 1,
  'nursery:bunk': 1,
  'nursery:bassinet': 1,
  'nursery:changing': 1,
  'nursery:mobile': 1,
  'nursery:glider': 1,
  'nursery:pail': 1,
  'nursery:canopy': 1,
  'nursery:monitor': 1,
  'nursery:soundmachine': 1,
  'gym:treadmill': 1,
  'gym:bike': 1,
  'gym:rower': 1,
  'gym:squatrack': 1,
  'gym:weightbench': 1,
  'gym:dumbbellrack': 1,
  'gym:platetree': 1,
  'gym:cablemachine': 1,
  'laundry:washer': 1,
  'laundry:dryer': 1,
  'laundry:stackpair': 1,
  'laundry:utilsink': 1,
  'laundry:foldcounter': 1,
  'laundry:rod': 1,
  'laundry:dryingrack': 1,
  'laundry:ironingboard': 1,
  'laundry:trolley': 1,
  'office:desk': 1,
  'office:standing': 1,
  'office:filing': 1,
  'office:monitor': 1,
  'office:keyboard': 1,
  'office:mouse': 1,
  'office:printer': 1,
  'office:rollingladder': 1,
  'office:taskchair': 2,
  'pantry:pantrycab': 1,
  'pantry:pantrywine': 1,
  'pantry:stepstool': 1,
  'pantry:pantrycart': 2,
  'pantry:pantryshelf': 2,
  'outdoor:rattansofa': 1,
  'outdoor:porchswing': 1,
  'outdoor:bistro': 1,
  'outdoor:rattanchair': 2,
  'closet:closetdrawer': 1,
  'closet:closetisland': 1,
  'closet:rod2': 1,
  'closet:closetshelf': 2,
  'closet:shoerack': 1,
};

/**
 * Categories whose pieces stand on the floor and take up room. The coverage
 * top-up only draws from these: a rug you can walk on and a jar the size of a
 * fist do not make a large room look furnished, and adding them without limit
 * fills a room with clutter while its floor stays bare.
 */
/** Kinds that belong in a bedroom and never in a living room, however big. */
const BEDROOM_ONLY = new Set(['dresser', 'nightstand', 'wardrobe', 'armoire', 'chest', 'vanity', 'desk']);

const FURNITURE_TYPES = new Set<string>([
  'seating',
  'tables',
  'storage',
  'beds',
  'kitchen',
  'dining',
  'vanity',
  'bathtub',
  'shower',
  'toilet',
  'nursery',
  'gym',
  'laundry',
  'office',
  'pantry',
  'outdoor',
  'closet',
]);

/**
 * How many of one piece a single room may hold. Keyed by kind, falling back to
 * the category so an unlisted kind in a capped category (a new sofa, say) is
 * still held to the category's limit.
 */
function roomCap(type: string, kind: string): number {
  return ROOM_QUANTITY[`${type}:${kind}`] ?? ROOM_QUANTITY[type] ?? 99;
}

/** The room being edited. Falls back to the first room so callers stay total. */
function activeRoom(s: AppState): Room | null {
  return s.rooms.find((r) => r.id === s.activeRoomId) ?? s.rooms[0] ?? null;
}

/** The room an item belongs to — its own room, else the active one. */
function roomOfItem(s: AppState, it: PlacedItem): Room | null {
  return s.rooms.find((r) => r.id === it.roomId) ?? activeRoom(s);
}

/** Every room outline, for snapping, hit-testing and drawing. */
function roomPolys(s: AppState): Vec2[][] {
  return s.rooms.map((r) => r.poly);
}

/** Rooms containing a point — normally exactly one. */
function roomsAt(s: AppState, p: Vec2): Room[] {
  return s.rooms.filter((r) => pointInPoly(p, r.poly));
}

/** How a piece is being moved: coarse AI grid, 0.1 m keyboard step, or a drag. */
type MoveMode = 'snap' | 'fine' | 'raw';

/**
 * Shared body of the three movement actions.
 *
 * The room an item belongs to decides which walls it has to stay inside, and a
 * manual move re-derives that from where it is being dropped — so furniture can
 * be dragged from the living room into the kitchen, and it then belongs to that
 * room for AI Fill, rotation and wall anchoring. `fine` and `raw` are manual, so
 * they skip the door-approach clearance; `snap` keeps it because it is the
 * layout rule the AI designs to.
 */
function moveItem(
  st: AppState,
  set: (s: Partial<AppState>) => void,
  uid: string,
  x: number,
  y: number,
  mode: MoveMode,
): boolean {
  if (!st.grid) return false;
  const target = st.items.find((i) => i.uid === uid);
  if (!target) return false;
  const item = ITEM_INDEX.get(target.itemId);
  if (!item) return false;

  const own = roomOfItem(st, target);
  if (!own) return false;

  // Wall pieces stay anchored to the room they were placed in; free-standing
  // pieces adopt whichever room contains the drop point.
  const dest = item.mount === 'wall' ? own : roomsAt(st, { x, y })[0] ?? own;
  const edges = edgesOf(dest.poly, dest.openings, st.walls);

  if (item.mount === 'wall') {
    const spot = projectToWall(own.poly, edges, item, x, y);
    if (!spot) return false;
    if (!canPlace(st.grid, own.poly, st.items, ITEM_INDEX, item, spot.x, spot.y, spot.rot, uid))
      return false;
    set({
      items: st.items.map((i) =>
        i.uid === uid ? { ...i, x: spot.x, y: spot.y, rot: spot.rot } : i,
      ),
    });
    return true;
  }

  const step = mode === 'raw' ? 0 : mode === 'fine' ? 0.1 : 0.25;
  const sx = step ? Math.round(x / step) * step : x;
  const sy = step ? Math.round(y / step) * step : y;

  if (item.mount === 'ceiling') {
    // Ceiling pieces may not collide with each other.
    const clash = st.items.some((o) => {
      if (o.uid === uid) return false;
      const of = ITEM_INDEX.get(o.itemId);
      return (
        of &&
        of.mount === 'ceiling' &&
        Math.hypot(o.x - sx, o.y - sy) < ((of.w + item.w) / 2) * 0.8
      );
    });
    if (clash) return false;
  }

  const ok =
    mode === 'raw'
      ? canPlaceRaw(st.grid, dest.poly, st.items, ITEM_INDEX, item, sx, sy, target.rot, uid)
      : mode === 'fine'
        ? canPlaceManual(st.grid, dest.poly, st.items, ITEM_INDEX, item, sx, sy, target.rot, uid)
        : canPlace(st.grid, dest.poly, st.items, ITEM_INDEX, item, sx, sy, target.rot, uid);
  if (!ok) return false;

  const moved = st.items.map((i) => (i.uid === uid ? { ...i, x: sx, y: sy, roomId: dest.id } : i));
  // A door moves freely, so whether it is in an opening is decided by where it
  // lands: near a wall it opens that wall, away from one it closes the wall it
  // left. Dragging a door across a room must not leave a hole behind it.
  const isDoor = item.type === 'doors';
  const rooms = isDoor
    ? releaseDoorEdge(
        withDoorOpening(st.rooms, dest.id, sx, sy),
        dest.id,
        target.x,
        target.y,
        moved,
      )
    : st.rooms;
  set({
    items: moved,
    ...(isDoor && rooms !== st.rooms ? { rooms, grid: makeGrid(rooms, st.walls) } : {}),
  });
  return true;
}


export const useStore = create<AppState>((set, get) => ({
  tier: 'free',
  mode: 'draw',
  draft: null,
  rooms: [],
  activeRoomId: null,
  pendingRoomId: null,
  grid: null,
  items: [],
  selected: null,
  edgeEdit: false,
  walls: [],
  wallBuild: false,
  roomCreate: false,
  wallDraft: null,
  wallGrab: null,
  wallRef: null,
  wallSnap: 'align',
  upgradeOpen: false,
  welcomeOpen: true,
  shuffleOpen: false,
  panel: null,
  checkingOut: false,
  toast: null,

  toastMsg: (m) => toast(get, set, m),
  setMode: (m) => {
    const st = get();
    if ((m === 'furnish' || m === '3d') && (!st.rooms.length || !st.grid)) {
      toast(get, set, 'Draw a room first — click to place corners, then click the first point.');
      set({ mode: 'draw' });
      return;
    }
    // Commit any in-progress wall chain before leaving the 2D view.
    if (m === '3d' && st.wallDraft) get().finishWallDraft();
    set({
      mode: m,
      selected: m === '3d' ? null : st.selected,
      ...(m === '3d' ? { wallBuild: false, roomCreate: false, wallDraft: null, wallGrab: null, wallRef: null } : {}),
    });
  },
  setTier: (t) => set({ tier: t }),

  // -------------------------------------------------------------- rooms
  setActiveRoom: (id) => set({ activeRoomId: id, selected: null }),

  setRoomKind: (k) => {
    const st = get();
    if (!st.activeRoomId) return;
    set({ rooms: st.rooms.map((r) => (r.id === st.activeRoomId ? { ...r, kind: k } : r)) });
  },

  setRoomName: (n) => {
    const st = get();
    if (!st.activeRoomId) return;
    set({ rooms: st.rooms.map((r) => (r.id === st.activeRoomId ? { ...r, name: n } : r)) });
  },

  /**
   * Record what a room is for: its name, its purpose and a free-text note.
   * Dismisses the prompt. The note is kept on the room so AI Fill can read it
   * later — a description is allowed to be more specific than the category.
   */
  describeRoom: (id, patch) => {
    const st = get();
    set({
      rooms: st.rooms.map((r) =>
        r.id === id ? { ...r, name: patch.name, kind: patch.kind, note: patch.note } : r,
      ),
      pendingRoomId: null,
      activeRoomId: id,
    });
    toast(get, set, `${patch.name.trim() || ROOM_LABEL[patch.kind]} saved — AI Fill will use it.`);
  },

  askRoom: (id) => set({ pendingRoomId: id }),

  /**
   * Add a room from a closed outline and make it active. Rejects outlines that
   * are too small or that already sit inside an existing room, so drawing a
   * loop can never silently swallow the room you are working on.
   */
  addRoom: (poly, openings) => {
    const st = get();
    // Disarm either way: a rejected outline should not leave the tool armed to
    // fail again on the next drag.
    if (st.roomCreate) set({ roomCreate: false });
    const clean = cleanPolygon(poly);
    if (!clean) {
      toast(get, set, 'That loop is too small to be a room — aim for at least 4 m².');
      return false;
    }
    // A room must not overlap an existing one; two outlines sharing floor would
    // make furniture placement ambiguous.
    for (const r of st.rooms) {
      if (polysOverlap(clean, r.poly)) {
        toast(get, set, 'That loop overlaps an existing room — draw it in clear floor.');
        return false;
      }
    }
    const room: Room = {
      id: nextRoomId(),
      poly: clean,
      openings: openings ?? suggestOpenings(clean),
      kind: 'living',
      name: '',
      note: '',
    };
    const rooms = [...st.rooms, room];
    set({
      rooms,
      activeRoomId: room.id,
      // Ask what the space is for before anything is placed in it.
      pendingRoomId: room.id,
      grid: makeGrid(rooms, st.walls),
      mode: 'furnish',
    });
    return true;
  },

  setRoomCreate: (v) => {
    // Arming this means drawing a floor, not walls, and the two tools would
    // otherwise fight over the same gesture.
    set(v ? { roomCreate: true, wallBuild: false, draft: null, selected: null } : { roomCreate: false });
  },

  removeRoom: (id) => {
    const st = get();
    const rooms = st.rooms.filter((r) => r.id !== id);
    if (rooms.length === st.rooms.length) return;
    const nextActive = st.activeRoomId === id ? rooms[0]?.id ?? null : st.activeRoomId;
    set({
      rooms,
      activeRoomId: nextActive,
      pendingRoomId: st.pendingRoomId === id ? null : st.pendingRoomId,
      // Items in a deleted room have nowhere to live.
      items: st.items.filter((i) => i.roomId !== id),
      grid: rooms.length ? makeGrid(rooms, st.walls) : null,
      selected: null,
      mode: rooms.length ? st.mode : 'draw',
    });
    toast(get, set, 'Room deleted.');
  },

  setEdgeEdit: (v) => {
    if (v && get().wallDraft) get().finishWallDraft();
    set(v ? { edgeEdit: true, wallBuild: false, roomCreate: false, wallDraft: null, wallGrab: null, wallRef: null } : { edgeEdit: false });
  },

  // -------------------------------------------------------------- 🧱 walls
  setWallSnap: (m) => set({ wallSnap: m }),
  setWallBuild: (v) => {
    if (!v && get().wallDraft) get().finishWallDraft();
    set(
      v
        ? { wallBuild: true, roomCreate: false, wallDraft: null, wallGrab: null, wallRef: null, edgeEdit: false, selected: null }
        : { wallBuild: false, roomCreate: false, wallDraft: null, wallGrab: null, wallRef: null },
    );
  },
  addWallPoint: (p) => {
    const st = get();
    if (!st.wallBuild) return;
    const pts = st.wallDraft ?? [];

    // Start a new chain — remember which wall it is drawn from, so every
    // segment of the chain stays aligned to that wall.
    if (!pts.length) {
      const { pt, ref } = startWallPoint(p, roomPolys(st), st.walls, st.wallSnap);
      set({ wallDraft: [pt], wallGrab: null, wallRef: ref });
      toast(
        get,
        set,
        st.wallSnap === 'free'
          ? 'Free-drawing walls — corners and exact joins still snap. Esc finishes.'
          : ref !== null
            ? 'Wall started — every segment aligns to the wall you began from. Esc finishes.'
            : 'Wall started — click to extend, click the first point to close, Esc to finish.',
      );
      return;
    }

    const first = pts[0];

    // Clicking the first point closes the loop. Append it to the chain so the
    // closing segment becomes a real wall, then commit — finishWallDraft
    // recognises the repeated start point and turns the loop into a room.
    if (pts.length >= 3 && dist2(p, first) < CLOSE_RADIUS * CLOSE_RADIUS) {
      set({ wallDraft: [...pts, first], wallGrab: null });
      get().finishWallDraft();
      return;
    }

    const q = snapWallPoint(p, roomPolys(st), st.walls, pts, st.wallRef, st.wallSnap);
    const last = pts[pts.length - 1];
    if (dist2(q, last) < 0.2 * 0.2) return; // ignore tiny segments
    // Clicking back on the start point ends the chain (needs >= 2 segments).
    if (dist2(q, first) < 0.05 * 0.05 && pts.length >= 2) {
      get().finishWallDraft();
      return;
    }
    // A new point supersedes the grab: there is nothing left to re-position
    // once the user has carried on past it.
    set({ wallDraft: [...pts, q], wallGrab: null });
  },
  /**
   * Pick up the last clicked wall point so it can be re-positioned.
   *
   * Only the newest point is grabbable — it is the one the user has just placed
   * and most often wants to nudge, and keeping the target fixed means the
   * button needs no second tap to say which point it means. Grabbing with a
   * single-point chain is pointless (there is no segment to correct), so it is
   * refused.
   */
  grabWallPoint: () => {
    const st = get();
    if (!st.wallBuild || !st.wallDraft || st.wallDraft.length < 2) return;
    const index = st.wallDraft.length - 1;
    set({ wallGrab: { index, orig: { ...st.wallDraft[index] } } });
    toast(get, set, 'Grabbed the last wall point — move it, then ✓ Done, Enter or right-click.');
  },
  /**
   * Re-snap and store the grabbed point.
   *
   * The chain handed to the snapper stops just short of the grabbed point, so
   * its last element — the anchor — is the point before it. That makes the
   * grabbed point snap exactly as it did when first placed: same 45° lattice
   * against the same previous segment, same corner and T-junction rules. The
   * only difference from a fresh click is that the user's own point is absent
   * from the vertex list, so it cannot snap back onto itself.
   */
  moveWallGrab: (p) => {
    const st = get();
    const grab = st.wallGrab;
    if (!grab || !st.wallDraft) return;
    const pts = st.wallDraft;
    if (grab.index >= pts.length) return;
    const q = snapWallPoint(p, roomPolys(st), st.walls, pts.slice(0, grab.index), st.wallRef, st.wallSnap);
    const next = [...pts];
    next[grab.index] = q;
    set({ wallDraft: next });
  },
  /** Commit the move and let drawing carry on from the new position. */
  finishWallGrab: () => {
    set({ wallGrab: null });
    toast(get, set, 'Wall point moved — click to keep drawing.');
  },
  /** Abandon the move and put the point back exactly where it was. */
  cancelWallGrab: () => {
    const st = get();
    const grab = st.wallGrab;
    if (!grab || !st.wallDraft || grab.index >= st.wallDraft.length) {
      set({ wallGrab: null });
      return;
    }
    const next = [...st.wallDraft];
    next[grab.index] = grab.orig;
    set({ wallDraft: next, wallGrab: null });
  },
  /**
   * Commit the wall chain. When the chain came back to its own start the loop
   * encloses a space, so it becomes a room on the spot — that is how the 🧱
   * tool doubles as a room builder, and it means nobody has to redraw the same
   * outline a second time with the ✏️ draw tool.
   */
  finishWallDraft: () => {
    const st = get();
    if (!st.wallDraft) return;
    const pts = st.wallDraft;
    if (pts.length < 2) {
      set({ wallDraft: null, wallGrab: null, wallRef: null });
      return;
    }
    // A chain whose last point sits back on its first point has closed a loop.
    // Drop that repeated point: the room outline must not carry a zero-length
    // edge.
    const closed = pts.length >= 4 && dist2(pts[pts.length - 1], pts[0]) < CLOSE_RADIUS * CLOSE_RADIUS;
    const path = closed ? pts.slice(0, -1) : pts;

    const walls = [...st.walls];
    const newIds = new Set<string>();
    const addWall = (a: Vec2, b: Vec2) => {
      const id = nextWallId();
      newIds.add(id);
      walls.push({ id, a, b, kind: 'wall' });
    };
    for (let i = 1; i < path.length; i++) addWall(path[i - 1], path[i]);
    // An explicitly closed chain gets its closing wall too, so that case is
    // just another enclosed loop rather than a special case of its own.
    if (closed) addWall(path[path.length - 1], path[0]);

    // Whatever these walls have now boxed in becomes a room. This is what
    // catches the everyday case: three sides drawn fresh while the fourth
    // belongs to the room next door, so the loop closes without the user ever
    // clicking back to their own start point. Existing rooms contribute their
    // outlines to the search for the same reason — they own real edges that
    // close loops. Only faces involving a wall from this chain count, so a
    // leftover loop elsewhere on the plan cannot ambush the user.
    const roomEdges = get().rooms.flatMap((r) =>
      r.poly.map((p, i) => ({ id: `room:${r.id}:${i}`, a: p, b: r.poly[(i + 1) % r.poly.length] })),
    );
    const faces = findEnclosedFaces(walls, roomEdges).filter((f) =>
      f.wallIds.some((id) => newIds.has(id)),
    );

    // A loop's walls are absorbed into the room outline — but only once the loop
    // is known to be a valid room. If it is too small, or it lands on a room
    // that is already there, the user drew those walls either way and they have
    // to survive as free-built partitions. Deciding this *before* the wall list
    // is rewritten is the whole point: doing it afterwards deleted the walls and
    // then announced that they had been kept.
    const wallIds = new Set(walls.map((w) => w.id));
    const consumed = new Set<string>();
    const made: Room[] = [];
    let tooSmall = 0;
    let clashCount = 0;
    for (const f of faces) {
      const clean = cleanPolygon(f.poly);
      if (!clean) {
        tooSmall++;
        continue;
      }
      if ([...get().rooms, ...made].some((r) => polysOverlap(clean, r.poly))) {
        clashCount++;
        continue;
      }
      // Room-outline edges helped find this face but are not free walls, so
      // only real wall ids may be removed.
      for (const id of f.wallIds) if (wallIds.has(id)) consumed.add(id);
      made.push({
        id: nextRoomId(),
        poly: clean,
        openings: suggestOpenings(clean),
        kind: 'living',
        name: '',
        note: '',
      });
    }

    const remaining = walls.filter((w) => !consumed.has(w.id));
    const rooms = [...get().rooms, ...made];

    set({
      wallDraft: null,
      wallGrab: null,
      wallRef: null,
      walls: remaining,
      ...(made.length
        ? {
            rooms,
            activeRoomId: made[0].id,
            // Ask what the room is for straight away: that is what picks the
            // furniture, so a room with no type is a room waiting to be wrong.
            pendingRoomId: made[0].id,
            mode: 'furnish' as const,
            selected: null,
          }
        : {}),
      grid: rooms.length ? makeGrid(rooms, remaining) : st.grid,
    });

    if (made.length === 1) {
      toast(
        get,
        set,
        `Room created — ${polyArea(made[0].poly).toFixed(1)} m². Name it and pick its type, then AI Fill.`,
      );
      return;
    }
    if (made.length > 1) {
      toast(
        get,
        set,
        `${made.length} rooms created — name them and pick their types, then AI Fill.`,
      );
      return;
    }
    if (tooSmall) {
      toast(get, set, 'Wall loop closed — too small to be a room, so it stayed walls.');
      return;
    }
    if (clashCount) {
      toast(get, set, 'Wall loop closed — it overlaps an existing room, so it stayed walls.');
      return;
    }
    toast(get, set, 'Wall finished.');
  },
  removeWall: (id) => {
    const st = get();
    const walls = st.walls.filter((w) => w.id !== id);
    set({ walls, grid: st.rooms.length ? makeGrid(st.rooms, walls) : st.grid });
  },
  select: (uid) => set({ selected: uid }),
  setUpgradeOpen: (v) => set({ upgradeOpen: v }),
  setWelcomeOpen: (v) => set({ welcomeOpen: v }),
  setShuffleOpen: (v) => {
    if (v && !activeRoom(get())) {
      toast(get, set, 'Draw or load a room first.');
      return;
    }
    set({ shuffleOpen: v });
  },
  setPanel: (p) => set({ panel: p }),
  applyPlan: (d) => {
    const rooms = d.rooms.map((r) => ({ ...r, note: r.note ?? '' }));
    const walls = d.walls ?? [];
    set({
      rooms,
      items: d.items.map((i) => ({ ...i, roomId: i.roomId ?? rooms[0]?.id })),
      walls,
      activeRoomId: d.activeRoomId && rooms.some((r) => r.id === d.activeRoomId) ? d.activeRoomId : (rooms[0]?.id ?? null),
      grid: makeGrid(rooms, walls),
      selected: null,
      draft: null,
      wallDraft: null,
      wallGrab: null,
      wallRef: null,
      wallBuild: false,
      welcomeOpen: false,
    });
  },

  addDraftPoint: (p) => {
    const draft = get().draft ?? [];
    if (draft.length >= 3) {
      const first = draft[0];
      if (Math.hypot(p.x - first.x, p.y - first.y) < 0.45) {
        set({ draft: [...draft] });
        get().closeDraft();
        return;
      }
    }
    set({ draft: [...draft, p] });
  },
  cancelDraft: () => set({ draft: null }),
  closeDraft: () => {
    const draft = get().draft;
    if (!draft || draft.length < 3) {
      toast(get, set, 'A room needs at least 3 corners.');
      return;
    }
    if (!get().addRoom(draft)) return;
    set({ draft: null });
  },
  clearRoom: () =>
    set({
      rooms: [],
      activeRoomId: null,
      draft: null,
      grid: null,
      items: [],
      selected: null,
      mode: 'draw',
      edgeEdit: false,
      walls: [],
      wallDraft: null,
      wallGrab: null,
      wallRef: null,
      wallBuild: false,
    }),

  addItem: (itemId) => {
    const st = get();
    const item = ITEM_INDEX.get(itemId);
    if (!item) return;
    const room = activeRoom(st);
    if (!st.grid || !room) {
      toast(get, set, 'Draw a room first.');
      return;
    }
    if (!tierUnlocked(item.tier, st.tier)) {
      set({ upgradeOpen: true });
      return;
    }
    const spot = findBestSpot(
      st.grid,
      room.poly,
      st.items,
      ITEM_INDEX,
      item,
      edgesOf(room.poly, room.openings, st.walls),
    );
    if (!spot) {
      toast(get, set, `No room for the ${item.name} — remove something first.`);
      return;
    }
    const placed: PlacedItem = {
      uid: nextUid(),
      itemId,
      roomId: room.id,
      x: spot.x,
      y: spot.y,
      rot: spot.rot,
      colorIdx: 0,
    };
    const rooms = item.type === 'doors' ? withDoorOpening(st.rooms, room.id, spot.x, spot.y) : st.rooms;
    set({
      items: [...st.items, placed],
      selected: placed.uid,
      ...(item.type === 'doors' ? { rooms, grid: makeGrid(rooms, st.walls) } : {}),
    });
    toast(get, set, `${item.name} placed.`);
  },

  tryMove: (uid, x, y) => moveItem(get(), set, uid, x, y, 'snap'),

  /** Fine-grained move for keyboard nudges (0.1 m snap instead of 0.25 m). */
  tryMoveFine: (uid, x, y) => moveItem(get(), set, uid, x, y, 'fine'),

  /** Raw move for drag operations - no snap, no door clearance, just collision + walls. */
  tryMoveRaw: (uid, x, y) => moveItem(get(), set, uid, x, y, 'raw'),


  rotateSelected: () => {
    const st = get();
    if (!st.selected || !st.grid) return;
    const target = st.items.find((i) => i.uid === st.selected);
    if (!target) return;
    const room = roomOfItem(st, target);
    if (!room) return;
    const item = ITEM_INDEX.get(target.itemId);
    if (!item) return;
    const edges = edgesOf(room.poly, room.openings, st.walls);

    if (item.mount === 'wall') {
      // Wall pieces hop to the next wall that fits.
      const spot = nextWallSpot(room.poly, st.items, ITEM_INDEX, item, edges, target.x, target.y);
      if (!spot) {
        toast(get, set, 'No other wall fits this piece.');
        return;
      }
      set({
        items: st.items.map((i) =>
          i.uid === target.uid ? { ...i, x: spot.x, y: spot.y, rot: spot.rot } : i,
        ),
      });
      toast(get, set, 'Moved to the next wall.');
      return;
    }

    const rot = target.rot + 90;
    if (!canPlace(st.grid, room.poly, st.items, ITEM_INDEX, item, target.x, target.y, rot, target.uid)) {
      toast(get, set, "Can't rotate there — not enough space.");
      return;
    }
    set({ items: st.items.map((i) => (i.uid === target.uid ? { ...i, rot } : i)) });
  },

  duplicateSelected: () => {
    const st = get();
    if (!st.selected || !st.grid) return;
    const target = st.items.find((i) => i.uid === st.selected);
    if (!target) return;
    const room = roomOfItem(st, target);
    if (!room) return;
    const item = ITEM_INDEX.get(target.itemId);
    if (!item) return;
    const spot = findBestSpot(
      st.grid,
      room.poly,
      st.items,
      ITEM_INDEX,
      item,
      edgesOf(room.poly, room.openings, st.walls),
      { rotations: [target.rot, ((target.rot + 90) % 360) as 0 | 90] },
    );
    if (!spot) {
      toast(get, set, 'No space for another one.');
      return;
    }
    const copy: PlacedItem = { ...target, uid: nextUid(), x: spot.x, y: spot.y, rot: spot.rot };
    const rooms = item.type === 'doors' ? withDoorOpening(st.rooms, copy.roomId, spot.x, spot.y) : st.rooms;
    set({
      items: [...st.items, copy],
      selected: copy.uid,
      ...(item.type === 'doors' ? { rooms, grid: makeGrid(rooms, st.walls) } : {}),
    });
    toast(get, set, `${item.name} duplicated.`);
  },

  removeSelected: () => {
    const st = get();
    if (!st.selected) return;
    const gone = st.items.find((i) => i.uid === st.selected);
    const items = st.items.filter((i) => i.uid !== st.selected);
    // Take the wall back if the door that opened it is the one being removed.
    const rooms =
      gone && ITEM_INDEX.get(gone.itemId)?.type === 'doors' && gone.roomId
        ? releaseDoorEdge(st.rooms, gone.roomId, gone.x, gone.y, items)
        : st.rooms;
    set({
      items,
      selected: null,
      ...(rooms !== st.rooms ? { rooms, grid: makeGrid(rooms, st.walls) } : {}),
    });
  },

  setColorIdx: (uid, idx) => {
    const st = get();
    const target = st.items.find((i) => i.uid === uid);
    if (!target) return;
    const item = ITEM_INDEX.get(target.itemId);
    if (!item) return;
    if (idx > 0 && st.tier !== 'max') {
      set({ upgradeOpen: true });
      toast(get, set, 'Colour swaps are a Max feature.');
      return;
    }
    set({ items: st.items.map((i) => (i.uid === uid ? { ...i, colorIdx: idx } : i)) });
  },

  /** Cycle one edge of the active room between wall / window / door. */
  /**
   * Cycle one edge of a room between wall / window / door. Takes the room id
   * explicitly (not just the active room) so clicking an edge in a room you
   * aren't currently editing still changes the right wall.
   */
  cycleEdge: (roomId, idx) => {
    const st = get();
    const room = st.rooms.find((r) => r.id === roomId) ?? activeRoom(st);
    if (!room) return;
    const order: EdgeKind[] = ['wall', 'window', 'door'];
    const cur = room.openings[idx] ?? 'wall';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    const openings = room.openings.map((o, i) => (i === idx ? next : o));
    const rooms = st.rooms.map((r) => (r.id === room.id ? { ...r, openings } : r));
    // Rebuild the grid so a new door edge blocks its swing + entry path.
    set({ rooms, grid: makeGrid(rooms, st.walls) });
    toast(get, set, `Edge → ${next}`);
  },

  /** Cycle the kind of a built wall between wall / window / door. */
  cycleWallEdge: (id) => {
    const st = get();
    const w = st.walls.find((x) => x.id === id);
    if (!w) return;
    const order: EdgeKind[] = ['wall', 'window', 'door'];
    const next = order[(order.indexOf(w.kind) + 1) % order.length];
    const walls = st.walls.map((x) => (x.id === id ? { ...x, kind: next } : x));
    set({ walls, grid: st.rooms.length ? makeGrid(st.rooms, walls) : st.grid });
    toast(get, set, `Wall → ${next}`);
  },

  aiFill: (rawOpts) => {
    const st = get();
    if (!st.grid || !st.rooms.length) {
      toast(get, set, 'Draw a room first.');
      return;
    }
    const opts: FillOpts =
      rawOpts && typeof rawOpts === 'object' && !('nativeEvent' in rawOpts) && !('target' in rawOpts) ? (rawOpts as FillOpts) : {};
    const fillTier = opts.tier ?? st.tier;
    const stylePref = styleById(opts.style).styles;

    // Fill every room with the objects its own type calls for, so a plan with a
    // living room and a kitchen gets a sofa and a run of worktops rather than
    // the same layout twice. The grid spans all rooms, so rooms can't collide.
    let placed = 0;
    let skipped = 0;
    let overBudget = 0;
    // Filling one room keeps every other room's furniture where it is.
    const items: PlacedItem[] = opts.roomId ? st.items.filter((i) => i.roomId !== opts.roomId) : [];

    // The home first, then its rooms. Doors are planned across the whole plan —
    // every room reachable from the front door, bedrooms off the hall rather
    // than through each other, open archways between living spaces — and door
    // edges nothing uses are closed. Furniture then keeps clear of each actual
    // doorway rather than of whole walls that were only marked as doors.
    const home = planHome(st.rooms, items, LIBRARY, ITEM_INDEX, fillTier, nextUid, opts.roomId);
    const fillGrid = buildGridFor(home.rooms.map((r) => r.poly));
    for (const w of st.walls) blockWall(fillGrid, w.a, w.b);
    for (const w of st.walls) if (w.kind === 'door') blockWall(fillGrid, w.a, w.b, CLEARANCE.doorApproach);
    for (const c of home.clear) blockWall(fillGrid, c.a, c.b, c.margin);
    // Doors kept from rooms not being refilled keep their swing clear too.
    for (const d of items) {
      const f = ITEM_INDEX.get(d.itemId);
      if (f?.type !== 'doors') continue;
      const r = (d.rot * Math.PI) / 180;
      const hw = f.w / 2 + 0.1;
      blockWall(fillGrid, { x: d.x - Math.cos(r) * hw, y: d.y - Math.sin(r) * hw }, { x: d.x + Math.cos(r) * hw, y: d.y + Math.sin(r) * hw }, 0.91);
    }

    for (const room of home.rooms) {
      if (opts.roomId && room.id !== opts.roomId) continue;
      // The description is read alongside the room's purpose, so "small galley
      // for two, opens to the lounge" narrows the objects the way the purpose
      // alone cannot.
      const roomArea = Math.abs(polyArea(room.poly));
      const steps = withCeilingLight([
        ...(PRESETS[room.kind] ?? PRESETS.living),
        ...stepsFromNote(room.note, room.kind),
      ]);
      // Rule 1 — one ceiling light per 3 m of lattice, so the count is whatever the
      // room's shape allows rather than an area calculation that ignores the
      // walls. One lattice point is reserved for the feature fitting the
      // presets already carry, which takes the point nearest the table it lights.
      const lights = Math.max(0, ceilingLightGrid(room.poly).length - 1);
      // Recessed, so they read as a grid of downlights rather than competing
      // with the pendant the preset puts in. Repeats are allowed for ceiling
      // lights (see the duplicate rule below): the library holds two recessed
      // fittings and a large room's lattice has a dozen points.
      for (let i = 0; i < lights; i++) steps.push({ type: 'ceilight', kind: 'recessed' });
      // Rule 1 goes down first. The lattice picks its own points, but a lamp
      // placed before the fittings gets to choose anywhere it likes and the
      // lattice is then forced to work around it — in a small room every point
      // can end up within 3 m of the one floor lamp, and the room is left with
      // no ceiling light at all. Fittings first, then the lamps find whatever
      // room is left; the pendant is moved onto its table later, in refineLayout.
      steps.sort((a, b) => (a.type === 'ceilight' ? 0 : 1) - (b.type === 'ceilight' ? 0 : 1));
      const roomKinds = presetKinds(steps);
      const dupFree = roomArea <= DUPLICATE_FREE_AREA_MAX;
      // Rule 2 — chairs are capped outside the dining room.
      const chairCap = CHAIR_LIMIT_EXEMPT.includes(room.kind) ? Infinity : CHAIR_LIMIT;
      const edges = edgesOf(room.poly, room.openings, st.walls);
      const inRoom: PlacedItem[] = [];

      // Quantity budget for this room. Floor furniture is what a room can feel
      // crowded by, so the two limits are counted against it only: wall, ceiling
      // and tabletop pieces add to the sense of a finished room without taking
      // any floor away, and stopping those short would just look unfinished.
      const budget = coverageBudget(roomArea) * roomArea;
      const pieceCap = floorPieceLimit(room.kind, roomArea);
      let floorArea = 0;
      let floorPieces = 0;
      // Living rooms get their seating group composed as one arrangement (see
      // logic/livingplan.ts). While `deferGroup` is on, group pieces are picked
      // and counted against the room's limits but not yet put down.
      // Rooms whose key pieces are laid out together as one arrangement:
      // living rooms (logic/livingplan.ts), bedrooms and kitchens (logic/roomplan.ts).
      const composer: 'living' | 'bed' | 'kitchen' | 'bath' | null =
        room.kind === 'living'
          ? 'living'
          : ['bedroom', 'guest', 'kids'].includes(room.kind)
            ? 'bed'
            : room.kind === 'kitchen'
              ? 'kitchen'
              : room.kind === 'bathroom'
                ? 'bath'
                : null;
      const composeHere = composer !== null;
      const groupPiece = (f: FurnItem) =>
        composer === 'living' ? isGroupPiece(f) : composer === 'bed' ? isBedGroupPiece(f) : composer === 'kitchen' ? isKitchenGroupPiece(f) : composer === 'bath' ? isBathGroupPiece(f) : false;
      let deferGroup = false;
      // Set once the coverage top-up has run out of the room's own kinds.
      let broadTopUp = false;
      let composed: PlacedItem[] = [];
      const deferred: PlacedItem[] = [];

      /**
       * Pick one item for a step and put it down. Returns false when nothing
       * could be placed, which is what both the main pass and the coverage
       * top-up below use to know when to stop.
       */
      const attempt = (
        step: PresetStep,
        allowRepeat = false,
        preferLarge = false,
        floorOnly = false,
        capScale = 1,
        dupFreeRoom = false,
      ): boolean => {
        // Unlocked candidates, preferring the requested kind.
        let pool = LIBRARY.filter(
          (i) => i.type === step.type && tierUnlocked(i.tier, fillTier),
        );
        if (!pool.length) return false;
        if (step.kind) {
          // The kind is binding. When this tier can't reach it, take the first
          // same-role stand-in that it can (a pouf for an ottoman), and
          // otherwise leave the step out. Falling back to the whole category
          // put dressers, dining chairs and runners into living rooms.
          let exact = pool.filter((i) => i.kind === step.kind);
          for (const alt of KIND_SUBSTITUTES[step.kind] ?? []) {
            if (exact.length) break;
            exact = pool.filter((i) => i.kind === alt);
          }
          pool = exact;
        } else {
          // A kind-less top-up step stays inside the kinds this room's own list
          // asks for, when the list names any in this category.
          // Widened (the room's own kinds are used up and it is still short of
          // its coverage floor), it may also take the extras that belong in a
          // room of its type. A room type with no extras list falls back to the
          // whole category, minus bedroom pieces outside the bedrooms.
          const allowed = roomKinds.get(step.type);
          const extrasForRoom = ROOM_EXTRA_KINDS[room.kind];
          // Only narrow when the room's list or its extras name something in
          // this category. A step that asks for the category outright, like a
          // bedroom's "a bed", takes any bed.
          const extra = extrasForRoom?.[step.type];
          if (extrasForRoom && (allowed?.size || extra?.length)) {
            pool = pool.filter((i) => allowed?.has(i.kind) || extra?.includes(i.kind));
          } else if (extrasForRoom) {
            // nothing named: leave the category whole
          } else if (!broadTopUp) {
            if (allowed?.size) pool = pool.filter((i) => allowed.has(i.kind));
          } else if (!['bedroom', 'guest', 'kids', 'nursery'].includes(room.kind)) {
            pool = pool.filter((i) => !BEDROOM_ONLY.has(i.kind));
          }
        }
        // No bookcase in a bathroom, whatever a shelving step substitutes.
        if (UTILITY_ROOMS.includes(room.kind) && room.kind !== 'closet') pool = pool.filter((i) => i.kind !== 'bookcase');
        if (!pool.length) return false;
        // R22 — the coffee table should be 1/2 to 2/3 the length of the sofa.
        if (step.kind === 'coffee') {
          const sofa = inRoom.find((it) => ITEM_INDEX.get(it.itemId)?.kind === 'sofa');
          if (sofa) {
            const sf = ITEM_INDEX.get(sofa.itemId)!;
            const fit = pool.filter(
              (i) => i.w >= CLEARANCE.coffeeLenMin * sf.w && i.w <= CLEARANCE.coffeeLenMax * sf.w,
            );
            if (fit.length) pool = fit;
          }
        }
        // Per-room quota, applied to the kind actually being placed: a kitchen
        // gets one fridge and one range, not four fridges. Also skips anything
        // already in the room, so a repeated step can't stack identical pieces.
        const heldOf = (kind: string) =>
          inRoom.filter((it) => ITEM_INDEX.get(it.itemId)?.kind === kind).length;
        // Rule 2 counts every chair, not chairs of one design: three dining
        // chairs and an accent chair is still three chairs over the limit.
        const heldChairs = () =>
          inRoom.filter((it) => isChair(ITEM_INDEX.get(it.itemId)!)).length;
        const eligible = pool.filter((p) => {
          // capScale lets a big room repeat its anchors. "One sofa" is right for
          // a 22 m² living room and wrong for 120 m², where a second seating
          // group is the difference between furnished and empty — and it is the
          // per-kind cap, not the piece budget, that binds first there.
          // The ceiling-light count is fixed by rule 7, not by taste: one per 9 m².
          // The per-kind cap exists to stop a room collecting nine of the same
          // chair, and applying it to downlights capped a large room well below
          // the number rule 7 asks for.
          if (step.type !== 'ceilight') {
            const cap = Math.max(1, Math.round(roomCap(p.type, p.kind) * capScale));
            if (heldOf(p.kind) >= cap) return false;
          }
          // Around a composed group, two of any one cabinet is plenty: a big
          // room is better left airy than lined with five identical bookcases.
          if (composed.length && p.type === 'storage' && heldOf(p.kind) >= 2) return false;
          // The top-up is chasing floor coverage, so a wall or ceiling piece
          // cannot help it. Without this it filled a kitchen with wall cabinets
          // — they are in a furniture category but never touch the floor, so
          // neither the coverage target nor the piece cap ever moved.
          if (floorOnly && p.mount !== 'floor') return false;
          // The main pass never repeats a piece, so a step listed twice can't
          // stack two identical sofas. The coverage top-up does allow it — a
          // second nightstand is correct, and refusing repeats there is what
          // left a large room unable to fill up at all.
          // Rule 2 — chairs, capped outside the dining room. This is checked before
          // allowRepeat, which only waives the duplicate rules: the third chair
          // is refused whether or not it is a different design, and the
          // coverage top-up does not get to buy its way past a hard cap.
          if (isChair(p) && heldChairs() >= chairCap) return false;
          // At most CATEGORY_LIMIT items of one category. Joinery and flat
          // textiles are exempt: a kitchen is made of cabinets, and a rug is
          // walked on rather than looked at.
          //
          // Chairs are exempt because rule 2 already governs them — it holds a
          // living room to two and lets a dining room have four, and stacking a
          // blanket two-on-top would break rule 4 outright. Above
          // DUPLICATE_FREE_AREA_MAX the cap lifts with rule 3: a 120 m² office
          // that may not hold a third desk cannot reach its floor, and crowding
          // is the only thing this cap exists to prevent — a room that size has
          // no crowding to prevent.
          if (
            !REPEAT_EXEMPT.has(p.kind) &&
            !isFlat(p) &&
            !isChair(p) &&
            // A kitchen is made of its units: fridge, sink and cooker are
            // three kitchen pieces and none of them is optional.
            p.type !== 'kitchen' &&
            roomArea <= DUPLICATE_FREE_AREA_MAX
          ) {
            // Pairs and runs (nightstands, cabinet runs) don't count against the
            // category: two nightstands must not crowd out the dresser.
            const heldOfType = inRoom.filter((it) => {
              const of = ITEM_INDEX.get(it.itemId);
              return of?.type === p.type && !REPEAT_EXEMPT.has(of.kind);
            }).length;
            if (heldOfType >= CATEGORY_LIMIT) return false;
          }
          // At most DECOR_LIMIT decorative items. A rug is not decor, and
          // paired decor is not counted either — one cushion on a sofa reads as
          // an oversight, so the pair rule 3 already exempts is exempt here too,
          // with the preset left in charge of how many there are.
          if (
            DECOR_TYPES.has(p.type) &&
            !isFlat(p) &&
            !REPEAT_EXEMPT.has(p.kind) &&
            roomArea <= DUPLICATE_FREE_AREA_MAX
          ) {
            const heldDecor = inRoom.filter((it) => {
              const of = ITEM_INDEX.get(it.itemId);
              return of ? DECOR_TYPES.has(of.type) && !isFlat(of) : false;
            }).length;
            if (heldDecor >= DECOR_LIMIT) return false;
          }
          // The coverage top-up waives the duplicate rule only where repeats are allowed
          // at all. In a duplicate-free room rule 3 still holds, because the two
          // failure modes are not equal: a hallway with two console tables is
          // something a person looks at and thinks is wrong, while missing the
          // coverage target is a number nobody ever sees.
          const repeatableHere =
            isChair(p) || REPEAT_EXEMPT.has(p.kind) || step.type === 'ceilight';
          if (allowRepeat && (repeatableHere || !dupFreeRoom)) return true;
          // Rule 1's downlights are the one thing a room is meant to repeat, so
          // they are exempt from the duplicate rule in every room, not just the
          // duplicate-free ones.
          if (step.type === 'ceilight') return true;
          if (dupFreeRoom) {
            // Rule 3 — one of each kind in the room. Judged by kind, not by
            // catalogue item: two differently named "Halo Side Table" rows are
            // still two side tables.
            //
            // Chairs and the exempt kinds may repeat outright, and they are
            // exempt from the per-item rule as well as the per-kind one. A
            // dining table is meant to have four chairs and the library holds
            // two dining designs, so refusing to repeat the same row would cap
            // the room at two chairs and break rule 4.
            if (isChair(p) || REPEAT_EXEMPT.has(p.kind)) return true;
            const key = `${p.type}:${p.kind}`;
            const already = inRoom.some((it) => {
              const of = ITEM_INDEX.get(it.itemId);
              return of ? `${of.type}:${of.kind}` === key : false;
            });
            if (already) return false;
          }
          // A matching pair of armchairs is the classic arrangement, in a big
          // room as much as a small one; rule 2 already caps how many chairs.
          if (isChair(p) && chairCap !== Infinity) return true;
          return !inRoom.some((it) => it.itemId === p.id);
        });
        if (!eligible.length) return false;
        // Topping up is about reaching a share of the floor, so take the big
        // pieces first: picking at random filled a large dining room with extra
        // chairs, which are 0.2 m² each, and barely moved the number. The top
        // three are still sampled at random so two fills of the same room do
        // not come out identical.
        // A chosen style narrows the choice wherever the room has one.
        if (stylePref.length) {
          const styled = eligible.filter((p) => stylePref.includes(p.style));
          if (styled.length) eligible.splice(0, eligible.length, ...styled);
        }
        // A small bathroom takes one of its most compact showers or baths (and,
        // when it is tiny, vanities): the wet area is the fixture it cannot do
        // without, and a 1.2 m enclosure will not go in a 1.6 m-deep room.
        const compactWet = composer === 'bath' && roomArea < 8 && (step.type === 'shower' || step.type === 'bathtub' || (step.type === 'vanity' && roomArea < 5.5));
        const pick = compactWet
          ? [...eligible].sort((a, b) => a.w * a.d - b.w * b.d)[Math.floor(Math.random() * Math.min(2, eligible.length))]
          : preferLarge
            ? [...eligible].sort((a, b) => b.w * b.d - a.w * a.d)[
                Math.floor(Math.random() * Math.min(3, eligible.length))
              ]
            : eligible[Math.floor(Math.random() * eligible.length)];

        // A light that lands too close to another light is retried against the rest
        // of the pool rather than dropped. Rule 1 is a hard spacing, and the
        // first candidate's spot is often fine — but when it is not, giving up
        // on the fitting leaves the room under-lit for want of trying the next
        // one.
        const tryPlace = (pick: (typeof eligible)[number]): boolean => {
          // Respect the room's quantity ceiling before trying to place. A rug or
          // a flat runner is walkable and never makes a room feel tight, so it is
          // exempt — the guideline is about furniture standing on the floor.
          const onFloor = pick.mount === 'floor' && !isFlat(pick);
          if (onFloor && (floorPieces >= pieceCap || floorArea + pick.w * pick.d > budget)) {
            overBudget++;
            return false;
          }
          // Place against everything already in the room *and* other rooms.
          if (deferGroup && groupPiece(pick)) {
            const it: PlacedItem = { uid: nextUid(), itemId: pick.id, roomId: room.id, x: NaN, y: NaN, rot: 0, colorIdx: 0 };
            inRoom.push(it);
            deferred.push(it);
            if (onFloor) {
              floorPieces++;
              floorArea += pick.w * pick.d;
            }
            return true;
          }
          let spot: { x: number; y: number; rot: number } | null = null;
          // Loose pieces keep away from everything already standing in the
          // room, not just the group, so they spread out instead of piling up.
          const standing = inRoom.filter((o) => {
            const of = ITEM_INDEX.get(o.itemId);
            return of && of.mount === 'floor' && !isFlat(of) && Number.isFinite(o.x);
          });
          if (composed.length) {
            // Around a composed group: a floor lamp stands beside a seat or
            // lights a corner (never parked mid-floor), plants take corners,
            // and everything else spreads out rather than crowding the group.
            const isLamp = pick.type === 'floorlamp' && pick.mount === 'floor';
            const isPlant = (pick.type === 'floorplants' || pick.type === 'trees') && pick.mount === 'floor';
            if (isLamp) {
              spot =
                lampBesideSeat(room.poly, edges, items, ITEM_INDEX, pick, composed) ??
                cornerSpots(room.poly, edges, items, ITEM_INDEX, pick, standing)[0] ??
                null;
              // Rule 1's spacing, not a lack of floor: nothing to report.
              if (!spot) return false;
            } else if (isPlant) {
              // Corners and walls compete on one score, so a plant can take
              // the bare end of the room by a window rather than the last
              // free corner beside everything else.
              const opts = [
                ...cornerSpots(room.poly, edges, items, ITEM_INDEX, pick, standing).slice(0, 1),
                ...wallSpots(room.poly, edges, items, ITEM_INDEX, pick, standing).slice(0, 1),
              ].sort((a, b) => b.s - a.s);
              spot = opts[0] ?? null;
            } else if (composer === 'kitchen' && pick.mount === 'floor' && pick.type === 'kitchen') {
              // A unit added after the run was laid joins the run.
              spot = wallSpots(room.poly, edges, items, ITEM_INDEX, pick, [], composed)[0] ?? null;
              if (!spot) return false;
            } else if (pick.mount === 'floor' && (pick.type === 'storage' || pick.type === 'functional' || (composer === 'bed' && pick.type === 'tables'))) {
              spot = wallSpots(room.poly, edges, items, ITEM_INDEX, pick, standing)[0] ?? null;
            } else if (composer === 'bed' && pick.mount === 'floor' && isChair(pick)) {
              // A bedroom chair takes a corner: a reading spot, not mid-floor.
              spot = cornerSpots(room.poly, edges, items, ITEM_INDEX, pick, standing)[0] ?? null;
            } else if (composer === 'kitchen' && isOverRunPiece(pick)) {
              // Hood over the range, wall units and lights over the counter.
              spot = spotOverRun(room.poly, edges, items, ITEM_INDEX, pick);
              if (!spot) return false;
            }
            if (!spot) spot = findBestSpot(fillGrid, room.poly, items, ITEM_INDEX, pick, edges, { spreadFrom: standing });
          } else {
            spot = findBestSpot(fillGrid, room.poly, items, ITEM_INDEX, pick, edges);
          }
          if (!spot) {
            // Only floor furniture that found no room is worth telling the
            // user about. A lamp held back by the light spacing, or a cushion
            // with no free table top, isn't cured by a bigger room — and
            // counting every candidate lamp tried made one lamp read as "11
            // didn't fit".
            if (pick.mount === 'floor' && !isLight(pick)) skipped++;
            return false;
          }
          const it: PlacedItem = {
            uid: nextUid(),
            itemId: pick.id,
            roomId: room.id,
            x: spot.x,
            y: spot.y,
            rot: spot.rot,
            colorIdx: 0,
          };
          if (composed.length && pick.mount === 'floor' && !isFlat(pick)) snapToWall(room.poly, edges, items, ITEM_INDEX, it);
          inRoom.push(it);
          items.push(it);
          placed++;
          if (onFloor) {
            floorPieces++;
            floorArea += pick.w * pick.d;
          }
          return true;
        };

        if (isLight(pick)) {
          const order = [...eligible].sort(() => Math.random() - 0.5);
          for (const candidate of order) {
            if (tryPlace(candidate)) return true;
          }
          return false;
        }
        return tryPlace(pick);
      };

      const runStep = (step: PresetStep) => {
        // Accessory groups are rounded to an odd number; everything else takes
        // the step's count as written.
        const want = step.count ?? 1;
        const count = step.group ? oddCount(want) : want;
        for (let c = 0; c < count; c++) attempt(step, false, false, false, 1, dupFree);
      };
      /**
       * Compose the picked-but-not-placed pieces in `deferred` as a seating
       * group. Pieces that don't fit the group are dropped (and un-counted),
       * or — when even the sofa found no wall and `fallback` is set — given
       * to the general fill instead.
       */
      const composeDeferred = (fallback: boolean): PlacedItem[] => {
        const compose = composer === 'bed' ? composeBedGroup : composer === 'kitchen' ? composeKitchen : composer === 'bath' ? composeBath : composeLivingGroup;
        // The bathroom works from where its door actually is, not the whole door wall.
        const around = composer === 'bath' ? [...items, ...home.doors] : items;
        const result = compose(room.poly, edges, around, ITEM_INDEX, deferred, 0.05 + (opts.variety ?? 0) * 9);
        const keep = result ? result.placed : [];
        const drop = result ? result.dropped : [...deferred];
        for (const it of drop) {
          const f = ITEM_INDEX.get(it.itemId)!;
          const spot = !result && fallback ? findBestSpot(fillGrid, room.poly, items, ITEM_INDEX, f, edges) : null;
          if (spot) {
            Object.assign(it, spot);
            items.push(it);
            placed++;
            continue;
          }
          inRoom.splice(inRoom.indexOf(it), 1);
          if (f.mount === 'floor' && !isFlat(f)) {
            floorPieces--;
            floorArea -= f.w * f.d;
          }
          // Extras the room simply has no walkway for — an island and its
          // stools, a bench at the foot of the bed, filler cabinets, a tall
          // pantry — are left out without apologising for it.
          // A nightstand with no room beside the bed is left out too: one
          // across the room from the bed is no use to anyone.
          const optional = ['island', 'peninsula', 'stool', 'basecab', 'drawerbank', 'pantry', 'bench', 'nightstand'].includes(f.kind);
          if (fallback && f.mount === 'floor' && !isFlat(f) && !optional) skipped++;
        }
        for (const it of keep) items.push(it);
        placed += keep.length;
        deferred.length = 0;
        return keep;
      };
      if (composeHere) {
        // 1. Ceiling lights, 2. pick the seating group, 3. compose it, 4. slide
        // the light lattice so the pendant hangs over the coffee table, 5. the
        // rest of the list fills in around it.
        const isGroupStep = (s: PresetStep) =>
          LIBRARY.some((f) => f.type === s.type && (!s.kind || f.kind === s.kind || (KIND_SUBSTITUTES[s.kind] ?? []).includes(f.kind)) && groupPiece(f));
        for (const step of steps) if (step.type === 'ceilight') runStep(step);
        deferGroup = true;
        for (const step of steps) if (step.type !== 'ceilight' && isGroupStep(step)) runStep(step);
        deferGroup = false;
        const keep = composeDeferred(true);
        composed = keep;
        const coffee = keep.find((i) => ITEM_INDEX.get(i.itemId)?.kind === 'coffee');
        // The pendant hangs over the coffee table, or the kitchen island.
        const over = coffee ?? keep.find((i) => ['island', 'peninsula'].includes(ITEM_INDEX.get(i.itemId)?.kind ?? ''));
        if (over) relatticeOverTable(room.poly, inRoom, ITEM_INDEX, over);
        for (const step of steps) if (step.type !== 'ceilight' && !isGroupStep(step)) runStep(step);
        // A big living room gets more greenery: one more plant per 15 m² past
        // 25 m². The plant placer sends each to the emptiest wall or corner,
        // which is what keeps the far end of a large room from standing bare.
        if (composer === 'living' && composed.length) {
          const extra = Math.max(0, Math.min(3, Math.floor((roomArea - 25) / 15)));
          const kinds = ['snake', 'zz', 'fiddle'];
          for (let k = 0; k < extra; k++) runStep({ type: 'floorplants', kind: kinds[k] });
        }
      } else {
        for (const step of steps) runStep(step);
      }

      // Coverage floor. The list above is a fixed count, so a big room came out
      // nearly bare — a 120 m² living room held 21 items across 5% of its floor,
      // which reads as an empty room rather than a furnished one. Keep going
      // through the same list until the furniture takes up its share of the
      // floor, or until nothing more fits. The share sits well under the
      // ceiling above, so the two rules never argue.
      // Aim a little past the floor. A candidate that will not quite fit is dropped
      // rather than nudged, so a room can stop just short of the target it was
      // aiming at; the small overshoot is what keeps "reaches the floor" true
      // rather than usually-true. The ceiling above still caps the result.
      const want = roomArea * COVERAGE_FLOOR * 1.1;
      // How much more of each piece this room's size justifies. Same curve as
      // the piece budget, so the two grow together.
      const capScale = dupFree ? 1 : Math.sqrt(roomArea / 22.5);
      // Once a room's own list is exhausted, top up from the major furniture
      // categories. A 120 m² office runs out of desk-and-chair long before it
      // runs out of floor, and a second bookcase is a better answer than a
      // fifth small desk accessory.
      const extraTypes = Object.keys(ROOM_EXTRA_KINDS[room.kind] ?? {}) as PresetStep['type'][];
      // Biggest pieces first. The top-up is chasing a share of the floor under
      // a piece cap, so a sideboard is worth three consoles; working through
      // the list in its written order spent the cap on small repeats and left
      // a large room short.
      const extrasHere = ROOM_EXTRA_KINDS[room.kind];
      const largestFor = (step: PresetStep) => {
        let best = 0;
        for (const f of LIBRARY) {
          if (f.type !== step.type || f.mount !== 'floor' || isFlat(f) || !tierUnlocked(f.tier, fillTier)) continue;
          const ok = step.kind
            ? f.kind === step.kind
            : roomKinds.get(step.type)?.has(f.kind) || extrasHere?.[step.type]?.includes(f.kind) || (!extrasHere && !roomKinds.get(step.type)?.size);
          if (ok) best = Math.max(best, f.w * f.d);
        }
        return best;
      };
      const topUp: PresetStep[] = [
        ...steps,
        // Utility rooms top up only from their own extras: a bathroom with
        // floor to spare does not get a dining chair or a side table.
        ...[...new Set<PresetStep['type']>([...extraTypes, ...(UTILITY_ROOMS.includes(room.kind) ? [] : (['seating', 'tables', 'storage'] as const))])].map((type) => ({ type })),
      ]
        .map((step, i) => ({ step, i, a: largestFor(step) }))
        .sort((x, y) => y.a - x.a || x.i - y.i)
        .map((x) => x.step);
      // A living room past 60 m² is furnished as two zones: a second seating
      // group (sofa, coffee table, side tables, rug) composed on another wall
      // before any loose pieces are topped up.
      if (composer === 'living' && composed.length && roomArea >= 60 && floorArea < want) {
        deferGroup = true;
        for (const step of [
          { type: 'seating', kind: 'sofa' },
          { type: 'seating', kind: 'loveseat' },
          { type: 'tables', kind: 'coffee' },
          { type: 'tables', kind: 'side' },
          { type: 'tables', kind: 'side' },
          { type: 'textiles', kind: 'arearug' },
        ] as PresetStep[]) {
          attempt(step, true, false, false, capScale, dupFree);
        }
        deferGroup = false;
        composed = [...composed, ...composeDeferred(false)];
      }
      let rounds = 0;
      while (floorArea < want && floorPieces < pieceCap && rounds < 12) {
        rounds++;
        let progressed = false;
        for (const step of topUp) {
          if (floorArea >= want || floorPieces >= pieceCap) break;
          // Only furniture counts towards floor coverage, so only furniture is
          // added here. Letting the top-up reach decor too filled a room with
          // 140 baskets — flat textiles are exempt from the ceiling, and small
          // pieces have no cap, so they piled up without ever tripping a limit.
          if (!FURNITURE_TYPES.has(step.type)) continue;
          // A composed group is finished: extra seats or tables topped up
          // around it would stand outside the arrangement.
          if (composer === 'living' && composed.length && (step.type === 'seating' || step.type === 'tables')) continue;
          if (attempt(step, true, true, true, capScale, dupFree)) progressed = true;
        }
        // Nothing in the room's own kinds fits any more. Widen once to the
        // whole category (still the room's own kind of furniture — see
        // `broadTopUp`), and stop when that stalls too.
        if (!progressed) {
          if (broadTopUp) break;
          broadTopUp = true;
        }
      }
      // Post-pass: apply the relational design rules (conversation circle,
      // coffee-table gap, nightstands, art placement, rug anchoring, …). It
      // works on this room's items only — a bedroom's bed shouldn't be related
      // to the sofa two rooms away — then the results are copied back by uid.
      const groupAt = new Map(composed.map((i) => [i.uid, { x: i.x, y: i.y, rot: i.rot }]));
      refineLayout(fillGrid, room.poly, inRoom, ITEM_INDEX, edges, room.kind, { composed: composed.length > 0 });
      if (groupAt.size) {
        // The repair passes are for loose pieces; the group keeps its layout.
        for (const it of inRoom) {
          const at = groupAt.get(it.uid);
          if (at) Object.assign(it, at);
        }
        // Anything a repair pass slid into the group's space goes elsewhere —
        // judged with the exact fit, which (unlike the grid) accepts pieces
        // tucked into corners and against walls off the half-metre lines.
        const outside = items.filter((o) => o.roomId !== room.id);
        for (const it of [...inRoom]) {
          if (groupAt.has(it.uid)) continue;
          const f = ITEM_INDEX.get(it.itemId)!;
          if (f.mount !== 'floor' || isFlat(f)) continue;
          const rest = [...outside, ...inRoom.filter((o) => o.uid !== it.uid)];
          if (openFit(room.poly, edges, rest, ITEM_INDEX, f, it.x, it.y, it.rot, it.uid)) continue;
          const spot =
            ((f.type === 'floorplants' || f.type === 'trees' || f.type === 'floorlamp')
              ? cornerSpots(room.poly, edges, rest, ITEM_INDEX, f, composed)[0]
              : undefined) ??
            wallSpots(room.poly, edges, rest, ITEM_INDEX, f, composed)[0] ??
            (f.type === 'floorlamp' ? null : findBestSpot(fillGrid, room.poly, rest, ITEM_INDEX, f, edges, { spreadFrom: composed }));
          if (spot) Object.assign(it, spot);
          else inRoom.splice(inRoom.indexOf(it), 1);
        }
      }
      for (const refined of inRoom) {
        const at = items.findIndex((i) => i.uid === refined.uid);
        if (at >= 0) items[at] = refined;
      }
      for (let k = items.length - 1; k >= 0; k--) {
        if (items[k].roomId === room.id && !inRoom.some((i) => i.uid === items[k].uid)) items.splice(k, 1);
      }
    }
    items.push(...home.doors);
    set({ items, rooms: home.rooms, grid: makeGrid(home.rooms, st.walls), selected: null });
    if (opts.quiet) return;
    const rooms = opts.roomId ? 1 : st.rooms.length;
    const notes: string[] = [];
    if (skipped) notes.push(`${skipped} didn't fit — try a bigger room`);
    if (overBudget) notes.push(`${overBudget} left out to keep the floor clear`);
    toast(
      get,
      set,
      notes.length
        ? `AI placed ${placed} items across ${rooms} room${rooms > 1 ? 's' : ''} (${notes.join('; ')}).`
        : `AI placed ${placed} items across ${rooms} room${rooms > 1 ? 's' : ''} using the ${RULES.length}-rule design guide.`,
    );
  },

  clearItems: () => set({ items: [], selected: null }),

  checkout: async (tier) => {
    if (get().checkingOut) return;
    set({ checkingOut: true });
    const res = await startCheckout(tier);
    set({ checkingOut: false });
    if (res === 'demo') {
      set({ tier, upgradeOpen: false });
      toast(get, set, `Demo checkout — ${tier === 'pro' ? 'Pro' : 'Max'} unlocked!`);
    } else if (res === 'error') {
      toast(get, set, 'Checkout failed — check your Paddle keys.');
    }
    // 'redirect' navigates away to Paddle Checkout.
  },

  // Called on app load: if we just returned from Paddle (?checkoutId=...),
  // verify the checkout server-side and activate the tier from the license.
  handleCheckoutReturn: async () => {
    const params = new URLSearchParams(window.location.search);
    const checkoutId = params.get('checkoutId');
    if (!checkoutId) return;

    const res = await activateLicense(checkoutId);
    if (res === 'ok') {
      const license = getLicense();
      if (license?.tier) {
        set({ tier: license.tier, upgradeOpen: false });
        toast(get, set, `${license.tier === 'pro' ? 'Pro' : 'Max'} activated — enjoy!`);
      }
    } else {
      toast(get, set, 'Activation failed — your payment may still be processing.');
    }
    // Clean the URL so a refresh doesn't re-activate.
    window.history.replaceState({}, '', window.location.pathname);
  },

  saveProject: () => {
    const st = get();
    if (!st.rooms.length) {
      toast(get, set, 'Nothing to save yet.');
      return;
    }
    const data: ProjectV2 = {
      rooms: st.rooms,
      items: st.items,
      walls: st.walls,
      activeRoomId: st.activeRoomId,
    };
    localStorage.setItem('roomcraft:project', JSON.stringify(data));
    toast(get, set, `Project saved — ${st.rooms.length} room${st.rooms.length > 1 ? 's' : ''}.`);
  },

  loadProject: () => {
    const raw = localStorage.getItem('roomcraft:project');
    if (!raw) {
      toast(get, set, 'No saved project found.');
      return;
    }
    try {
      const data = JSON.parse(raw) as Project;
      const v2 = data as ProjectV2;
      const v1 = data as ProjectV1;
      // v1 saved a single room; lift it into the room list so old projects open.
      let rooms: Room[];
      if (Array.isArray(v2.rooms) && v2.rooms.length) {
        // Rooms saved before descriptions existed have no `note` field.
        rooms = v2.rooms.map((r) => ({ ...r, note: r.note ?? '' }));
      } else if (Array.isArray(v1.room) && v1.room.length >= 3) {
        rooms = [
          {
            id: nextRoomId(),
            poly: v1.room,
            openings: v1.openings ?? [],
            kind: v1.roomKind ?? 'living',
            name: '',
            note: '',
          },
        ];
      } else {
        throw new Error('no room outline');
      }
      const walls = v2.walls ?? v1.walls ?? [];
      // Older saves predate roomId on items; attach them to the only room.
      const items = (v2.items ?? v1.items ?? []).map((i) => ({
        ...i,
        roomId: i.roomId ?? rooms[0].id,
      }));
      const activeRoomId =
        ('activeRoomId' in data ? data.activeRoomId : null) ?? rooms[0]?.id ?? null;
      set({
        rooms,
        activeRoomId,
        items,
        walls,
        grid: makeGrid(rooms, walls),
        mode: 'furnish',
        selected: null,
        draft: null,
        wallDraft: null,
        wallGrab: null,
        wallRef: null,
        wallBuild: false,
      });
      toast(get, set, `Project loaded — ${rooms.length} room${rooms.length > 1 ? 's' : ''}.`);
    } catch {
      toast(get, set, 'Saved project is corrupted.');
    }
  },

  loadStarter: (id) => {
    const plan = STARTERS.find((p) => p.id === id);
    if (!plan) return;
    const rooms: Room[] = plan.rooms.map((r) => ({
      id: nextRoomId(),
      poly: starterPoly(r),
      openings: [...r.open],
      kind: r.kind,
      name: r.name,
      note: '',
    }));
    set({
      rooms,
      activeRoomId: rooms[0].id,
      items: [],
      walls: [],
      grid: makeGrid(rooms, []),
      draft: null,
      selected: null,
      welcomeOpen: false,
      mode: 'furnish',
      edgeEdit: false,
      wallDraft: null,
      wallGrab: null,
      wallRef: null,
      wallBuild: false,
    });
    setTimeout(() => {
      get().aiFill({ quiet: true });
      set({ mode: '3d' });
      toast(get, set, `${plan.title} furnished — try 🎲 Shuffle for other layouts.`);
    }, 30);
  },

  loadDemo: () => {
    const walls = [...DEMO_WALLS];
    const rooms = DEMO_ROOMS.map((r) => ({ ...r, poly: r.poly.map((p) => ({ ...p })) }));
    const grid = makeGrid(rooms, walls);
    set({
      rooms,
      activeRoomId: rooms[0].id,
      items: [],
      walls,
      grid,
      draft: null,
      selected: null,
      welcomeOpen: false,
      mode: 'furnish',
      edgeEdit: false,
      wallDraft: null,
      wallGrab: null,
      wallRef: null,
      wallBuild: false,
    });
    // Fill after state commit.
    setTimeout(() => get().aiFill(), 30);
  },
}));

// Debug/verification hook: inspect app state from the console.
if (typeof window !== 'undefined') {
  (window as any).__rcStore = useStore;
  (window as any).__rcLib = LIBRARY;
}

/** Convenience selectors. */
export const selectActiveRoom = activeRoom;
export const selectRooms = (s: AppState) => s.rooms;
export const selectRoomPolys = roomPolys;
/** Floor area of the whole plan, in m². */
export const selectArea = (s: AppState) => s.rooms.reduce((n, r) => n + polyArea(r.poly), 0);
/** Bounding-box centre of the plan, used to frame the camera. */
export const selectCentroid = (s: AppState) => {
  if (!s.rooms.length) return { x: 0, y: 0 };
  const r = activeRoom(s);
  return r ? polyCentroid(r.poly) : { x: 0, y: 0 };
};
/** Total area of every room on the plan, in m². */
export const selectPlanArea = (s: AppState) =>
  s.rooms.reduce((n, r) => n + polyArea(r.poly), 0);
export { CELL, rotatedSize };
