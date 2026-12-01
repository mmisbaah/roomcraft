// Rough prices for the "Get this look" list. The catalogue has no real prices,
// so these are estimates: a typical retail price for the kind of piece, scaled
// by size and by tier (Max pieces are the premium designs). Shown with "est."
// everywhere — they're for budgeting, not quotes.
import type { FurnItem } from '../types';

/** Typical mid-range price for one piece, by kind (USD). */
const BY_KIND: Record<string, number> = {
  sofa: 900, sectional: 1600, loveseat: 650, accent: 320, armchair: 420, recliner: 600, ottoman: 140, pouf: 90,
  dining: 180, stool: 110, bench: 220, daybed: 700, chaise: 650,
  coffee: 260, side: 120, desk: 320, console: 280, nested: 190, vanity: 350,
  bookcase: 220, nightstand: 140, dresser: 520, shelving: 180, credenza: 600, sideboard: 650, buffet: 700,
  chest: 300, armoire: 900, wardrobe: 800, media: 450, cabinet: 380,
  platform: 650, panel: 750, upholstered: 900, canopy: 1200, sleigh: 1100, murphy: 1800, bunk: 700,
  arearug: 260, roundrug: 220, runner: 90, pillow: 30, throw: 45, curtain: 70, blind: 60, shade: 55,
  fridge: 1400, basecab: 450, island: 1600, range: 900, sinkbase: 420, pantry: 600, wallcab: 280, peninsula: 1200,
  hood: 380, dishwasher: 650, cart: 180, freezer: 450, drawerbank: 380, microwave: 300, cooktop: 650, recycle: 160,
  pendant: 140, flush: 80, semi: 95, chandelier: 420, track: 160, fan: 220, recessed: 60,
  floor: 130, table: 55, reading: 150, uplight: 110,
  artwork: 90, mirror: 120, clock: 45, canvas: 110, sculpture: 80, shelf: 60, tapestry: 70,
  monstera: 60, snake: 35, zz: 40, fiddle: 70, palm: 65, fern: 30,
  toilet: 320, bathtub: 900, shower: 750, towelrack: 70, crib: 380, changing: 220, treadmill: 900, washer: 700, dryer: 650,
};
const BY_TYPE: Record<string, number> = {
  tabletop: 30, tableplants: 25, succulents: 15, hangingplants: 30, trees: 120, walllight: 90, archlight: 60,
  functional: 70, nursery: 90, gym: 150, laundry: 120, office: 90, pantry: 40, outdoor: 180, closet: 120, doors: 350,
};
const TIER_X = { free: 1, pro: 1.45, max: 2.2 } as const;

export function estimatePrice(f: FurnItem): number {
  const base = BY_KIND[f.kind] ?? BY_TYPE[f.type] ?? 100;
  // Bigger than typical costs more, gently (square root of the footprint).
  const size = f.mount === 'floor' ? Math.min(1.6, Math.max(0.7, Math.sqrt((f.w * f.d) / 0.8))) : 1;
  const p = base * TIER_X[f.tier] * (f.kind in BY_KIND ? Math.sqrt(size) : 1);
  return Math.round(p / 5) * 5;
}

/**
 * Where "find similar" goes. A plain shopping search for now; swap in an
 * affiliate or retailer URL here (the {q} placeholder gets the search words).
 */
export const SHOP_SEARCH_URL = 'https://www.google.com/search?tbm=shop&q={q}';

export function shopLink(f: FurnItem): string {
  const words = `${f.style} ${f.name} ${Math.round(f.w * 100)}cm`;
  return SHOP_SEARCH_URL.replace('{q}', encodeURIComponent(words));
}

export const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
