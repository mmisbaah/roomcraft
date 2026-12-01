// The weekly design challenge: one brief per ISO week, the same for everyone,
// cycling through this list. Entries and votes live in the cloud API.
import type { EdgeKind, RoomKind } from '../types';

export interface Brief {
  title: string;
  kind: RoomKind;
  w: number;
  h: number;
  note: string;
  open: EdgeKind[];
}

export const BRIEFS: Brief[] = [
  { title: 'A 12 m² studio that sleeps two', kind: 'bedroom', w: 4, h: 3, note: 'sleeps two, a desk to work from', open: ['window', 'wall', 'door', 'wall'] },
  { title: 'The cosiest reading nook', kind: 'living', w: 3.6, h: 3.2, note: 'reading chair, lots of books, warm light', open: ['window', 'wall', 'wall', 'door'] },
  { title: 'A galley kitchen that cooks for six', kind: 'kitchen', w: 2.6, h: 5, note: 'room for two cooks', open: ['door', 'wall', 'window', 'wall'] },
  { title: 'A living room for movie nights', kind: 'living', w: 5, h: 4.2, note: 'everyone can see the screen', open: ['window', 'wall', 'door', 'wall'] },
  { title: "A kids' room for two siblings", kind: 'kids', w: 4, h: 3.6, note: 'two beds, a play corner', open: ['window', 'door', 'wall', 'wall'] },
  { title: 'A home office you want to sit in', kind: 'office', w: 3.4, h: 3, note: 'calm, tidy, good light', open: ['window', 'wall', 'door', 'wall'] },
  { title: 'Dinner for eight', kind: 'dining', w: 4.4, h: 3.8, note: 'seats eight comfortably', open: ['window', 'wall', 'door', 'door'] },
  { title: 'A guest room in 9 m²', kind: 'guest', w: 3, h: 3, note: 'feels like a hotel', open: ['window', 'wall', 'door', 'wall'] },
  { title: 'A tiny spa bathroom', kind: 'bathroom', w: 2.6, h: 2.2, note: 'bath and plants', open: ['window', 'wall', 'door', 'wall'] },
  { title: 'A bedroom with a view', kind: 'bedroom', w: 4.2, h: 3.8, note: 'bed faces the window', open: ['window', 'wall', 'door', 'wall'] },
  { title: 'Open-plan living for a narrow flat', kind: 'living', w: 6.5, h: 2.8, note: 'long and thin, no wasted space', open: ['window', 'wall', 'wall', 'door'] },
  { title: 'A sunroom full of green', kind: 'sunroom', w: 4, h: 3.4, note: 'as many plants as it can take', open: ['window', 'window', 'door', 'wall'] },
];

/** ISO week id, e.g. "2026-W49". */
export function isoWeek(d = new Date()): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function briefFor(week: string): Brief {
  const n = Number(week.slice(6)) + Number(week.slice(0, 4)) * 53;
  return BRIEFS[n % BRIEFS.length];
}
