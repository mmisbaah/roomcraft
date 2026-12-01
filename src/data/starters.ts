// Starting plans: a real home layout in one tap, furnished by AI Fill and
// opened in 3D, so a first visit gets to "that's my flat" without drawing.
// Rooms sit 0.2 m apart (the wall between them). Openings run per edge:
// top, right, bottom, left for these rectangles (2D y points down).
import type { EdgeKind, RoomKind, Vec2 } from '../types';

export interface StarterRoom {
  kind: RoomKind;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  open: EdgeKind[];
}
export interface StarterPlan {
  id: string;
  title: string;
  blurb: string;
  emoji: string;
  rooms: StarterRoom[];
}

export const STARTERS: StarterPlan[] = [
  {
    id: 'studio',
    title: 'Studio flat',
    blurb: 'Living, kitchen and bath · 31 m²',
    emoji: '🛋️',
    rooms: [
      { kind: 'living', name: 'Living & sleeping', x: 0, y: 0, w: 5, h: 4.2, open: ['window', 'wall', 'wall', 'door'] },
      { kind: 'kitchen', name: 'Kitchen', x: 5.2, y: 0, w: 2.6, h: 2.4, open: ['window', 'wall', 'door', 'wall'] },
      { kind: 'bathroom', name: 'Bathroom', x: 5.2, y: 2.6, w: 2.6, h: 1.6, open: ['door', 'wall', 'wall', 'wall'] },
    ],
  },
  {
    id: 'one-bed',
    title: '1-bed flat',
    blurb: 'Living, bedroom, kitchen, bath · 51 m²',
    emoji: '🛏️',
    rooms: [
      { kind: 'living', name: 'Living room', x: 0, y: 0, w: 5, h: 4.2, open: ['window', 'wall', 'door', 'wall'] },
      { kind: 'bedroom', name: 'Bedroom', x: 5.2, y: 0, w: 3.6, h: 4.2, open: ['window', 'wall', 'door', 'wall'] },
      { kind: 'kitchen', name: 'Kitchen', x: 0, y: 4.4, w: 3, h: 2.6, open: ['door', 'wall', 'window', 'wall'] },
      { kind: 'bathroom', name: 'Bathroom', x: 3.2, y: 4.4, w: 2.4, h: 2.6, open: ['door', 'wall', 'window', 'wall'] },
    ],
  },
  {
    id: 'two-bed',
    title: '2-bed flat',
    blurb: 'Two bedrooms, living, kitchen, bath · 70 m²',
    emoji: '🏠',
    rooms: [
      { kind: 'living', name: 'Living room', x: 0, y: 0, w: 5.2, h: 4.4, open: ['window', 'wall', 'door', 'wall'] },
      { kind: 'kitchen', name: 'Kitchen', x: 5.4, y: 0, w: 3.2, h: 4.4, open: ['window', 'wall', 'door', 'wall'] },
      { kind: 'bedroom', name: 'Main bedroom', x: 0, y: 4.6, w: 4, h: 3.6, open: ['door', 'wall', 'window', 'wall'] },
      { kind: 'kids', name: "Kids' room", x: 4.2, y: 4.6, w: 3.2, h: 3.6, open: ['door', 'wall', 'window', 'wall'] },
      { kind: 'bathroom', name: 'Bathroom', x: 7.6, y: 4.6, w: 2.4, h: 2.6, open: ['door', 'window', 'wall', 'wall'] },
    ],
  },
  {
    id: 'open-plan',
    title: 'Open-plan home',
    blurb: 'Lounge, dining, kitchen, bedroom · 78 m²',
    emoji: '🍽️',
    rooms: [
      { kind: 'living', name: 'Lounge', x: 0, y: 0, w: 6, h: 4.6, open: ['window', 'door', 'wall', 'wall'] },
      { kind: 'dining', name: 'Dining', x: 6.2, y: 0, w: 3.6, h: 4.6, open: ['window', 'wall', 'door', 'door'] },
      { kind: 'kitchen', name: 'Kitchen', x: 6.2, y: 4.8, w: 3.6, h: 3, open: ['door', 'window', 'wall', 'wall'] },
      { kind: 'bedroom', name: 'Bedroom', x: 0, y: 4.8, w: 4, h: 3.8, open: ['door', 'wall', 'window', 'wall'] },
    ],
  },
];

export const starterPoly = (r: StarterRoom): Vec2[] => [
  { x: r.x, y: r.y },
  { x: r.x + r.w, y: r.y },
  { x: r.x + r.w, y: r.y + r.h },
  { x: r.x, y: r.y + r.h },
];
