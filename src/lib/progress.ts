// "How finished is this room?" — the pieces a room of its type can't do
// without, a touch of decor, and enough furniture on the floor. Drives the Home
// progress panel: unfinished rooms are a reason to come back.
import type { FurnItem, PlacedItem, Room } from '../types';
import { ITEM_INDEX } from '../data/items';
import { polyArea } from '../logic/geometry';

type Need = { label: string; ok: (kind: string, type: string) => boolean };
const k = (label: string, ...kinds: string[]): Need => ({ label, ok: (kind) => kinds.includes(kind) });
const t = (label: string, ...types: string[]): Need => ({ label, ok: (_kind, type) => types.includes(type) });

const NEEDS: Record<string, Need[]> = {
  living: [k('Sofa', 'sofa', 'sectional'), k('Coffee table', 'coffee'), k('Rug', 'arearug', 'roundrug'), k('Chair', 'accent', 'armchair', 'loveseat')],
  bedroom: [t('Bed', 'beds'), k('Nightstand', 'nightstand'), k('Dresser or wardrobe', 'dresser', 'wardrobe', 'armoire')],
  guest: [t('Bed', 'beds'), k('Nightstand', 'nightstand'), k('Dresser', 'dresser', 'wardrobe', 'armoire')],
  kids: [{ label: 'Bed', ok: (kind, type) => type === 'beds' || kind === 'bunk' }, k('Desk', 'desk'), k('Toy storage', 'chest', 'bookcase', 'toybin')],
  kitchen: [k('Fridge', 'fridge'), k('Sink', 'sinkbase'), k('Cooker', 'range', 'cooktop')],
  dining: [{ label: 'Dining table', ok: (kind, type) => type === 'dining' && ['dining', 'round', 'trestle', 'oval', 'bar', 'banquet'].includes(kind) }, k('Chairs', 'dining')],
  bathroom: [t('Toilet', 'toilet'), t('Vanity', 'vanity'), t('Shower or bath', 'shower', 'bathtub')],
  office: [k('Desk', 'desk', 'standing'), k('Chair', 'taskchair', 'accent', 'armchair'), k('Storage', 'bookcase', 'filing', 'shelving')],
  study: [k('Desk', 'desk'), k('Chair', 'taskchair', 'accent', 'armchair', 'dining'), k('Bookcase', 'bookcase', 'shelving')],
  nursery: [k('Crib', 'crib', 'bassinet'), k('Changing table', 'changing'), k('Storage', 'dresser', 'chest')],
};

export interface RoomProgress {
  pct: number;
  missing: string[];
  pieces: number;
}

export function roomProgress(room: Room, items: PlacedItem[]): RoomProgress {
  const mine = items
    .filter((i) => i.roomId === room.id)
    .map((i) => ITEM_INDEX.get(i.itemId))
    .filter((f): f is FurnItem => !!f);
  const needs = NEEDS[room.kind] ?? [];
  const missing = needs.filter((n) => !mine.some((f) => n.ok(f.kind, f.type))).map((n) => n.label);
  const essentials = needs.length ? (needs.length - missing.length) / needs.length : mine.length ? 1 : 0;
  const decor = mine.some((f) => ['walldecor', 'floorplants', 'tableplants', 'trees', 'tabletop'].includes(f.type)) ? 1 : 0;
  const floor = mine.filter((f) => f.mount === 'floor' && !f.spec?.rug).reduce((s, f) => s + f.w * f.d, 0);
  const area = Math.abs(polyArea(room.poly)) || 1;
  const cover = Math.min(1, floor / area / 0.1);
  if (!decor) missing.push('Decor');
  const pct = Math.round((essentials * 0.7 + decor * 0.1 + cover * 0.2) * 100);
  return { pct: mine.length ? pct : 0, missing, pieces: mine.length };
}
