// 🚶 Walkthrough: look round the plan at eye height. Drag to look, WASD /
// arrows (or the view mover) to walk. You stay inside the rooms and pass from
// one to the next only through a door.
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import type { Room, Vec2 } from '../types';
import { distPointSeg, pointInPoly, polyCentroid } from '../logic/geometry';

export const EYE = 1.6;

export interface WalkState {
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  start: { x: number; z: number; yaw: number };
  keys: Set<string>;
}

/** Can a person stand here? Inside a room (clear of its walls) or in a doorway. */
export function canStand(rooms: Room[], x: number, z: number): boolean {
  const p: Vec2 = { x, y: -z };
  for (const r of rooms) {
    if (pointInPoly(p, r.poly)) {
      let near = Infinity;
      for (let i = 0; i < r.poly.length; i++) {
        if (r.openings[i] === 'door') continue;
        near = Math.min(near, distPointSeg(p, r.poly[i], r.poly[(i + 1) % r.poly.length]));
      }
      if (near >= 0.22) return true;
    }
    // Doorways: the strip either side of a door edge, so you can step through.
    for (let i = 0; i < r.poly.length; i++) {
      if (r.openings[i] !== 'door') continue;
      if (distPointSeg(p, r.poly[i], r.poly[(i + 1) % r.poly.length]) <= 0.45) return true;
    }
  }
  return false;
}

/** Where a walk starts: the room's middle, facing along its longest side. */
export function walkStart(room: Room): { x: number; z: number; yaw: number } {
  const c = polyCentroid(room.poly);
  const xs = room.poly.map((p) => p.x);
  const ys = room.poly.map((p) => p.y);
  const wide = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
  // Step back towards one end so most of the room is in front.
  const back = wide ? { x: Math.min(...xs) + 0.6, y: c.y } : { x: c.x, y: Math.max(...ys) - 0.6 };
  const from = { x: (back.x + c.x) / 2, y: (back.y + c.y) / 2 };
  const dx = c.x - from.x;
  const dz = -c.y - -from.y;
  // three.js yaw: 0 looks down -z; positive turns left.
  const yaw = Math.atan2(-dx, -dz);
  return { x: from.x, z: -from.y, yaw };
}

/** Move by (sx right, sf forward) metres relative to where you're facing. */
export function walkBy(w: WalkState, rooms: Room[], sx: number, sf: number) {
  const fx = -Math.sin(w.yaw);
  const fz = -Math.cos(w.yaw);
  const rx = Math.cos(w.yaw);
  const rz = -Math.sin(w.yaw);
  const nx = w.x + rx * sx + fx * sf;
  const nz = w.z + rz * sx + fz * sf;
  // Slide along walls instead of stopping dead.
  if (canStand(rooms, nx, nz)) {
    w.x = nx;
    w.z = nz;
  } else if (canStand(rooms, nx, w.z)) w.x = nx;
  else if (canStand(rooms, w.x, nz)) w.z = nz;
}

/** Drives the camera from the walk state every frame. */
export function WalkCam({ walk, rooms }: { walk: WalkState; rooms: Room[] }) {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyQ', 'KeyE'].includes(e.code)) {
        walk.keys.add(e.code);
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    const up = (e: KeyboardEvent) => walk.keys.delete(e.code);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      walk.keys.clear();
    };
  }, [walk]);
  useFrame((_, dt) => {
    const k = walk.keys;
    const step = Math.min(dt, 0.1) * 1.6;
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const s = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const turn = (k.has('ArrowLeft') || k.has('KeyQ') ? 1 : 0) - (k.has('ArrowRight') || k.has('KeyE') ? 1 : 0);
    if (f || s) walkBy(walk, rooms, s * step, f * step);
    if (turn) walk.yaw += turn * Math.min(dt, 0.1) * 1.6;
    camera.position.set(walk.x, EYE, walk.z);
    camera.rotation.set(walk.pitch, walk.yaw, 0, 'YXZ');
  });
  return null;
}
