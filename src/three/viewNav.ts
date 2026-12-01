// Camera moves for the 3D view, shared by the on-screen view mover and the
// keyboard: pan along the floor, orbit round the point you're looking at, zoom,
// and recentre on the plan. Every move keeps the look-at point within the plan
// (plus a margin), so the house can't be lost off into empty ground.
import { Vector3, type Camera } from 'three';

/** The parts of drei's OrbitControls these moves use. */
export interface NavControls {
  target: Vector3;
  update: () => void;
  minDistance: number;
  maxDistance: number;
}

/** Plan extent in 3D world coordinates (x, z), with a margin added. */
export interface NavBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Screen-right and screen-forward, flattened onto the floor. */
export function groundAxes(cam: Camera): { right: Vector3; fwd: Vector3 } {
  const m = cam.matrixWorld.elements;
  const right = new Vector3(m[0], 0, m[2]).normalize();
  const fwd = new Vector3(-m[8], 0, -m[10]).normalize();
  return { right, fwd };
}

/**
 * Slide the view across the floor: `sx` metres to the screen's right, `sf`
 * metres away from the viewer. Camera and look-at point move together, so the
 * angle and height stay exactly as they were.
 */
export function panBy(cam: Camera, controls: NavControls, sx: number, sf: number, bounds?: NavBounds): void {
  const { right, fwd } = groundAxes(cam);
  let nx = controls.target.x + right.x * sx + fwd.x * sf;
  let nz = controls.target.z + right.z * sx + fwd.z * sf;
  if (bounds) {
    nx = Math.min(Math.max(nx, bounds.minX), bounds.maxX);
    nz = Math.min(Math.max(nz, bounds.minZ), bounds.maxZ);
  }
  const dx = nx - controls.target.x;
  const dz = nz - controls.target.z;
  controls.target.x = nx;
  controls.target.z = nz;
  cam.position.x += dx;
  cam.position.z += dz;
  controls.update();
}

/** Turn the view round the look-at point (radians, positive = anticlockwise from above). */
export function orbitBy(cam: Camera, controls: NavControls, angle: number): void {
  const t = controls.target;
  const ox = cam.position.x - t.x;
  const oz = cam.position.z - t.z;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  cam.position.x = t.x + ox * c - oz * s;
  cam.position.z = t.z + ox * s + oz * c;
  controls.update();
}

/** Move closer (factor < 1) or further away (factor > 1), within the zoom limits. */
export function zoomBy(cam: Camera, controls: NavControls, factor: number): void {
  const off = new Vector3().subVectors(cam.position, controls.target);
  const d = off.length();
  const nd = Math.min(Math.max(d * factor, controls.minDistance), controls.maxDistance);
  off.multiplyScalar(nd / (d || 1));
  cam.position.copy(controls.target).add(off);
  controls.update();
}

/** Back to the opening view of the plan. */
export function recenter(cam: Camera, controls: NavControls, cx: number, cz: number): void {
  controls.target.set(cx, 0, cz);
  cam.position.set(cx + 6.5, 7, cz + 8.5);
  controls.update();
}
