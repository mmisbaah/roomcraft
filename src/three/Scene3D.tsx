// 3D room view: floor, walls (with windows & doors), furniture, orbit camera.

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { EquirectangularReflectionMapping, Fog, MOUSE, RepeatWrapping, SRGBColorSpace, NoColorSpace, Shape, Texture, TextureLoader, TOUCH, Vector3 } from 'three';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { EdgeKind, Room, Vec2 } from '../types';
import { polyArea, polyCentroid } from '../logic/geometry';
import { objectHotkey } from '../logic/hotkeys';
import { useStore } from '../store';
import { content3DRef, camera3DRef } from '../refs';
import { Furniture, CEIL_H } from './Furniture';
import ViewMover, { type NavApi } from './ViewMover';
import { orbitBy, panBy, recenter, zoomBy, type NavBounds } from './viewNav';
import { WalkCam, walkBy, walkStart, type WalkState } from './Walk';
import { selectActiveRoom } from '../store';
import { useVisualPrefs, type FloorFinish, type WallFinish } from '../lib/visualPrefs';
import { doorSpans, solidBetween, type DoorSpan } from '../logic/doors';
import { wallPieces } from '../logic/home';
import { ITEM_INDEX } from '../data/items';

const WALL_H_BASE = CEIL_H;
const WALL_H = WALL_H_BASE;
const WALL_T = 0.12;
/** Top of a door opening; above it the wall closes over as a head. */
const DOOR_HEAD = 2.1;

const BASE = (import.meta as any).env?.BASE_URL ?? './';
const finishLoader = new TextureLoader();
const finishCache = new Map<string, Texture>();

/** A finish texture with its own repeat (the image itself is shared). */
function finishTex(name: string, srgb: boolean, rx: number, ry: number): Texture {
  let base = finishCache.get(name);
  if (!base) {
    base = finishLoader.load(`${BASE}textures/${name}.webp`);
    base.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    finishCache.set(name, base);
  }
  const t = base.clone();
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(rx, ry);
  t.needsUpdate = true;
  return t;
}

const FLOOR_TEX: Record<Exclude<FloorFinish, 'plain'>, string> = { oak: 'floor_oak', tile: 'floor_tile', concrete: 'floor_concrete' };
const WALL_TEX: Record<Exclude<WallFinish, 'plain'>, string> = { plaster: 'wall_plaster', brick: 'wall_brick' };

/** Wall material: plain paint, or the chosen finish tiled to the block's size. */
function WallMaterial({ w, h, color = '#f3efe8' }: { w: number; h: number; color?: string }) {
  const wall = useVisualPrefs((s) => s.wall);
  const maps = useMemo(() => {
    if (wall === 'plain') return null;
    const n = WALL_TEX[wall];
    const tile = wall === 'brick' ? 1.2 : 2.0;
    return { map: finishTex(n, true, w / tile, h / tile), normal: finishTex(`${n}_n`, false, w / tile, h / tile) };
  }, [wall, w, h]);
  if (!maps) return <meshStandardMaterial color={color} roughness={0.92} />;
  return <meshStandardMaterial map={maps.map} normalMap={maps.normal} roughness={0.9} />;
}

/** Soft studio environment (rendered in Blender) for reflections and fill light. */
function StudioEnvironment() {
  const { scene } = useThree();
  useEffect(() => {
    let alive = true;
    const t = finishLoader.load(
      `${BASE}env/studio.webp`,
      (tex) => {
        if (!alive) return;
        tex.mapping = EquirectangularReflectionMapping;
        tex.colorSpace = SRGBColorSpace;
        scene.environment = tex;
        (scene as any).environmentIntensity = 0.55;
      },
      undefined,
      () => { /* optional: the room is still lit by the lights below */ },
    );
    return () => {
      alive = false;
      if (scene.environment === t) scene.environment = null;
      t.dispose();
    };
  }, [scene]);
  return null;
}

/** Floor & wall finishes (Pro). */
function FinishesPanel() {
  const tier = useStore((s) => s.tier);
  const setUpgradeOpen = useStore((s) => s.setUpgradeOpen);
  const floor = useVisualPrefs((s) => s.floor);
  const wall = useVisualPrefs((s) => s.wall);
  const setFloor = useVisualPrefs((s) => s.setFloor);
  const setWall = useVisualPrefs((s) => s.setWall);
  const pro = tier !== 'free';
  const gate = (apply: () => void, plain: boolean) => {
    if (plain || pro) apply();
    else setUpgradeOpen(true);
  };
  return (
    <div className="finishes-panel" aria-label="Room finishes">
      <label>
        Floor{!pro && <i className="pill pill-pro">Pro</i>}
        <select value={floor} onChange={(e) => { const v = e.target.value as FloorFinish; gate(() => setFloor(v), v === 'plain'); }}>
          <option value="plain">Plain</option>
          <option value="oak">Oak planks</option>
          <option value="tile">Ceramic tile</option>
          <option value="concrete">Polished concrete</option>
        </select>
      </label>
      <label>
        Walls{!pro && <i className="pill pill-pro">Pro</i>}
        <select value={wall} onChange={(e) => { const v = e.target.value as WallFinish; gate(() => setWall(v), v === 'plain'); }}>
          <option value="plain">Paint</option>
          <option value="plaster">Limewash plaster</option>
          <option value="brick">Exposed brick</option>
        </select>
      </label>
    </div>
  );
}

function WallSegment({
  a,
  b,
  kind,
  spans = [],
  thick = WALL_T,
  lift = 0,
}: {
  a: Vec2;
  b: Vec2;
  kind: EdgeKind;
  /** Where doors stand in a door edge; the rest of the edge stays wall. */
  spans?: DoorSpan[];
  /** Wall thickness: a wall shared by two rooms fills the gap between them. */
  thick?: number;
  /** A hair of extra height so overlapping walls at a junction don't flicker. */
  lift?: number;
}) {
  const WALL_T = thick;
  const WALL_H = WALL_H_BASE + lift;
  // 2D (x, y) maps to 3D (x, 0, -y) so the top-down 2D view matches.
  const ax = a.x;
  const az = -a.y;
  const bx = b.x;
  const bz = -b.y;
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  const rotY = Math.atan2(-dz, dx);

  return (
    <group position={[(ax + bx) / 2, 0, (az + bz) / 2]} rotation={[0, rotY, 0]}>
      {kind === 'wall' && (
        <mesh position={[0, WALL_H / 2, 0]} castShadow receiveShadow>
          <boxGeometry args={[len, WALL_H, WALL_T]} />
          <WallMaterial w={len} h={WALL_H} />
        </mesh>
      )}
      {kind === 'window' && (
        <>
          <mesh position={[0, 0.45, 0]} castShadow receiveShadow>
            <boxGeometry args={[len, 0.9, WALL_T]} />
            <WallMaterial w={len} h={0.9} />
          </mesh>
          <mesh position={[0, 1.5, 0]} castShadow>
            <boxGeometry args={[len, 1.2, 0.03]} />
            <meshStandardMaterial color="#a7d4f0" transparent opacity={0.32} roughness={0.1} metalness={0.1} />
          </mesh>
          <mesh position={[0, 2.4, 0]} castShadow receiveShadow>
            <boxGeometry args={[len, 0.6, WALL_T]} />
            <WallMaterial w={len} h={0.6} />
          </mesh>
          {/* sill */}
          <mesh position={[0, 0.93, 0]} receiveShadow>
            <boxGeometry args={[len, 0.06, WALL_T + 0.08]} />
            <meshStandardMaterial color="#e6e0d6" roughness={0.85} />
          </mesh>
        </>
      )}
      {kind === 'door' && spans.length > 0 && (
        <>
          {solidBetween(len, spans).map((w, i) => (
            <mesh key={`w${i}`} position={[(w.t0 + w.t1) / 2 - len / 2, WALL_H / 2, 0]} castShadow receiveShadow>
              <boxGeometry args={[w.t1 - w.t0, WALL_H, WALL_T]} />
              <WallMaterial w={w.t1 - w.t0} h={WALL_H} />
            </mesh>
          ))}
          {spans.map((sp, i) => {
            const sw = sp.t1 - sp.t0;
            const cx = (sp.t0 + sp.t1) / 2 - len / 2;
            const head = WALL_H - DOOR_HEAD;
            return (
              <group key={`d${i}`} position={[cx, 0, 0]}>
                <mesh position={[0, DOOR_HEAD + head / 2, 0]} castShadow receiveShadow>
                  <boxGeometry args={[sw, head, WALL_T]} />
                  <WallMaterial w={sw} h={head} />
                </mesh>
                {[-1, 1].map((s) => (
                  <mesh key={s} position={[(s * sw) / 2 + s * 0.03, DOOR_HEAD / 2, 0]} castShadow>
                    <boxGeometry args={[0.06, DOOR_HEAD, WALL_T + 0.02]} />
                    <meshStandardMaterial color="#d9d2c5" roughness={0.85} />
                  </mesh>
                ))}
              </group>
            );
          })}
        </>
      )}
      {kind === 'door' && spans.length === 0 && (
        <>
          <mesh position={[0, 2.4, 0]} castShadow receiveShadow>
            <boxGeometry args={[len, 0.6, WALL_T]} />
            <WallMaterial w={len} h={0.6} />
          </mesh>
          {/* jambs */}
          {[-1, 1].map((s) => (
            <mesh key={s} position={[(s * len) / 2 - s * 0.03, WALL_H / 2 - 0.3, 0]} castShadow>
              <boxGeometry args={[0.06, WALL_H - 0.6, WALL_T + 0.02]} />
              <meshStandardMaterial color="#d9d2c5" roughness={0.85} />
            </mesh>
          ))}
        </>
      )}
    </group>
  );
}

function Floor({ room }: { room: Vec2[] }) {
  const shape = useMemo(() => {
    const s = new Shape();
    room.forEach((p, i) => {
      if (i === 0) s.moveTo(p.x, p.y);
      else s.lineTo(p.x, p.y);
    });
    s.closePath();
    return s;
  }, [room]);

  const finish = useVisualPrefs((st) => st.floor);
  const maps = useMemo(() => {
    if (finish === 'plain') return null;
    const n = FLOOR_TEX[finish];
    // shape UVs are in metres; one texture tile covers 2 m
    return { map: finishTex(n, true, 0.5, 0.5), normal: finishTex(`${n}_n`, false, 0.5, 0.5) };
  }, [finish]);
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <shapeGeometry args={[shape]} />
      {maps ? (
        <meshStandardMaterial map={maps.map} normalMap={maps.normal} roughness={finish === 'concrete' ? 0.55 : 0.8} />
      ) : (
        <meshStandardMaterial color="#e9e2d5" roughness={0.95} />
      )}
    </mesh>
  );
}

/** Centre of a room outline. */
function planCentroid(rooms: Room[]): Vec2 {
  if (!rooms.length) return { x: 0, y: 0 };
  // Average the per-room centroids: weighted by area so a big room pulls the
  // camera towards the part of the plan that matters.
  let ax = 0;
  let ay = 0;
  let total = 0;
  for (const r of rooms) {
    const c = polyCentroid(r.poly);
    const a = polyArea(r.poly);
    ax += c.x * a;
    ay += c.y * a;
    total += a;
  }
  return total > 0 ? { x: ax / total, y: ay / total } : polyCentroid(rooms[0].poly);
}

export default function Scene3D() {
  const rooms = useStore((s) => s.rooms);
  const items = useStore((s) => s.items);
  const pieces = useMemo(() => wallPieces(rooms, items, ITEM_INDEX), [rooms, items]);
  const walls = useStore((s) => s.walls);
  const select = useStore((s) => s.select);
  const tryMove = useStore((s) => s.tryMove);
  const tryMoveRaw = useStore((s) => s.tryMoveRaw);
  const pan3d = useVisualPrefs((s) => s.pan3d);
  const setPan3d = useVisualPrefs((s) => s.setPan3d);
  const controlsRef = useRef<(() => any) | null>(null);
  // Where the view may wander: the plan's extent plus 3 m all round, in 3D
  // world coordinates (plan y runs along -z).
  const navBounds = useMemo<NavBounds>(() => {
    const pts = rooms.flatMap((r) => r.poly);
    if (!pts.length) return { minX: -10, maxX: 10, minZ: -10, maxZ: 10 };
    const xs = pts.map((p) => p.x);
    const zs = pts.map((p) => -p.y);
    const m = 3;
    return { minX: Math.min(...xs) - m, maxX: Math.max(...xs) + m, minZ: Math.min(...zs) - m, maxZ: Math.max(...zs) + m };
  }, [rooms]);
  const navBoundsRef = useRef(navBounds);
  navBoundsRef.current = navBounds;

  // Walkthrough: an eye-level camera. The orbit view is put back on exit.
  const activeRoom = useStore(selectActiveRoom);
  const [walking, setWalking] = useState(false);
  const walkRef = useRef<WalkState | null>(null);
  const orbitPose = useRef<{ cam: [number, number, number]; target: [number, number, number] } | null>(null);
  const toggleWalk = () => {
    const cam = camera3DRef.current;
    const controls = controlsRef.current?.();
    if (!cam || !controls) return;
    if (!walking) {
      const room = activeRoom ?? rooms[0];
      if (!room) return;
      orbitPose.current = { cam: [cam.position.x, cam.position.y, cam.position.z], target: [controls.target.x, controls.target.y, controls.target.z] };
      const st = walkStart(room);
      walkRef.current = { x: st.x, z: st.z, yaw: st.yaw, pitch: -0.08, start: st, keys: new Set() };
      setWalking(true);
    } else {
      setWalking(false);
      const pose = orbitPose.current;
      if (pose) {
        cam.position.set(...pose.cam);
        controls.target.set(...pose.target);
        cam.rotation.set(0, 0, 0);
        controls.update();
      }
    }
  };
  const look = useRef<{ x: number; y: number } | null>(null);

  // Record the 3D view as a video clip (stops by itself after 20 s).
  const [rec, setRec] = useState<{ left: number } | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const toggleRecord = () => {
    if (recorder.current) {
      recorder.current.stop();
      return;
    }
    const canvas = document.querySelector<HTMLCanvasElement>('.scene3d-wrap canvas');
    if (!canvas || typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
      useStore.getState().toastMsg("Recording isn't supported in this browser.");
      return;
    }
    const type = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    const r = new MediaRecorder(canvas.captureStream(30), type ? { mimeType: type, videoBitsPerSecond: 6_000_000 } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    let left = 20;
    const timer = window.setInterval(() => {
      left -= 1;
      setRec({ left });
      if (left <= 0 && r.state !== 'inactive') r.stop();
    }, 1000);
    r.onstop = () => {
      window.clearInterval(timer);
      recorder.current = null;
      setRec(null);
      const blob = new Blob(chunks, { type: r.mimeType || 'video/webm' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `roomcraft-${walking ? 'walkthrough' : 'tour'}.${(r.mimeType || '').includes('mp4') ? 'mp4' : 'webm'}`;
      a.click();
      useStore.getState().toastMsg('Clip saved - share it with whoever you plan with.');
    };
    r.start(500);
    recorder.current = r;
    setRec({ left });
  };

  // Keyboard: arrows/WASD nudge the selection, R rotates, Del removes —
  // the same shortcuts as the 2D view (which unmounts while 3D is shown).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape') {
        const st = useStore.getState();
        if (st.selected) st.select(null);
        return;
      }

      // In 3D mode, compute camera-relative directions for arrows/WASD
      if (camera3DRef.current) {
        const cam = camera3DRef.current;
        // Camera basis vectors in world space (columns of matrixWorld)
        const m = cam.matrixWorld.elements;
        const right = new Vector3(m[0], m[1], m[2]).normalize(); // screen right
        const fwd = new Vector3(-m[8], -m[9], -m[10]).normalize(); // screen forward (away from cam)

        // Project to ground plane (XZ)
        right.y = 0; right.normalize();
        fwd.y = 0; fwd.normalize();

        // Map world XZ to 2D store coords: 2D (x, y) <-> 3D (x, -z)
        const worldTo2D = (wx: number, wz: number) => ({ dx: wx, dy: -wz });

        // Screen up = move object AWAY from camera on ground = forward direction
        // Screen right = move object to screen right = right direction
        const handled = objectHotkey(e, {
          ArrowUp: () => worldTo2D(fwd.x, fwd.z),
          ArrowDown: () => worldTo2D(-fwd.x, -fwd.z),
          ArrowLeft: () => worldTo2D(-right.x, -right.z),
          ArrowRight: () => worldTo2D(right.x, right.z),
          KeyW: () => worldTo2D(fwd.x, fwd.z),
          KeyS: () => worldTo2D(-fwd.x, -fwd.z),
          KeyA: () => worldTo2D(-right.x, -right.z),
          KeyD: () => worldTo2D(right.x, right.z),
        });
        if (handled) return;

        // Nothing selected: the arrow keys (and WASD) move the map instead.
        const controls = controlsRef.current?.();
        const step: Record<string, [number, number]> = {
          ArrowUp: [0, 1], KeyW: [0, 1], ArrowDown: [0, -1], KeyS: [0, -1],
          ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0],
        };
        const dir = step[e.code] ?? step[e.key];
        if (controls && dir && !useStore.getState().selected && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          const k = e.shiftKey ? 1.5 : 0.5;
          panBy(cam, controls, dir[0] * k, dir[1] * k, navBoundsRef.current);
          return;
        }
      }

      objectHotkey(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!rooms.length) return null;
  // Frame the whole plan, not just one room, so every space is visible at once.
  const c = planCentroid(rooms);
  const target: [number, number, number] = [c.x, 0, -c.y];

  // What the view mover drives: the orbit camera, or the walk.
  const orbitNav = (fn: (cam: NonNullable<typeof camera3DRef.current>, ctl: any) => void) => {
    const cam = camera3DRef.current;
    const ctl = controlsRef.current?.();
    if (cam && ctl) fn(cam, ctl);
  };
  const nav: NavApi = walking
    ? {
        pan: (sx, sf) => {
          if (walkRef.current) walkBy(walkRef.current, rooms, sx, sf);
        },
        orbit: (a) => {
          if (walkRef.current) walkRef.current.yaw -= a;
        },
        zoom: (f) => {
          if (walkRef.current) walkBy(walkRef.current, rooms, 0, (1 - f) * 4);
        },
        recenter: () => {
          const w = walkRef.current;
          if (w) Object.assign(w, { x: w.start.x, z: w.start.z, yaw: w.start.yaw, pitch: -0.08 });
        },
        speed: () => 1.6,
      }
    : {
        pan: (sx, sf) => orbitNav((cam, ctl) => panBy(cam, ctl, sx, sf, navBounds)),
        orbit: (a) => orbitNav((cam, ctl) => orbitBy(cam, ctl, a)),
        zoom: (f) => orbitNav((cam, ctl) => zoomBy(cam, ctl, f)),
        recenter: () => orbitNav((cam, ctl) => recenter(cam, ctl, c.x, -c.y)),
        speed: () => {
          const cam = camera3DRef.current;
          const ctl = controlsRef.current?.();
          return cam && ctl ? Math.min(Math.max(cam.position.distanceTo(ctl.target) * 0.45, 1.5), 9) : 3;
        },
      };

  return (
    <div
      className={walking ? 'scene3d-wrap walking' : 'scene3d-wrap'}
      onPointerDown={(e) => {
        if (!walking || (e.target as HTMLElement).tagName !== 'CANVAS') return;
        look.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        const w = walkRef.current;
        if (!walking || !look.current || !w) return;
        w.yaw -= (e.clientX - look.current.x) * 0.005;
        w.pitch = Math.max(-1.1, Math.min(0.9, w.pitch - (e.clientY - look.current.y) * 0.004));
        look.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={() => (look.current = null)}
      onPointerLeave={() => (look.current = null)}
    >
    <Canvas
      shadows
      className="scene3d"
      dpr={[1, 2]}
      gl={{ preserveDrawingBuffer: true, antialias: true }}
      camera={{ position: [c.x + 6.5, 7, -c.y + 8.5], fov: 42, near: 0.1, far: 500 }}
      onCreated={({ gl, scene, camera, get }) => {
        gl.setClearColor('#e9edf4');
        // Ground fades into the sky so the plane's edge is never visible.
        scene.fog = new Fog('#e9edf4', 55, 190);
        // Debug/verification hook: allows a manual render when rAF is throttled.
        (window as any).__rcDebug = { gl, scene, camera, controls: () => get().controls };
        controlsRef.current = () => get().controls;
        // Store camera ref for camera-relative movement
        camera3DRef.current = camera;
      }}
    >
      <hemisphereLight args={['#ffffff', '#b9c2d0', 0.5]} />
      <StudioEnvironment />
      <directionalLight
        position={[9, 14, 6]}
        intensity={1.7}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-12}
        shadow-camera-right={12}
        shadow-camera-top={12}
        shadow-camera-bottom={-12}
        shadow-bias={-0.0004}
      />
      <directionalLight position={[-7, 8, -9]} intensity={0.45} />

      <group ref={content3DRef}>
        {rooms.map((r) => (
          <Floor key={r.id} room={r.poly} />
        ))}
        {/* One home: a wall two rooms share is drawn once, solid across the
            gap between them, with the door or archway cut through it. */}
        {pieces.map((w, n) => (
          <WallSegment key={w.key} a={w.a} b={w.b} kind={w.open ? 'door' : w.kind} spans={w.spans} thick={w.thick} lift={w.shared ? 0.002 + (n % 7) * 0.0004 : 0} />
        ))}
        {/* free-built partitions (🧱 tool) */}
        {walls.map((w) => (
          <WallSegment key={w.id} a={w.a} b={w.b} kind={w.kind} spans={w.kind === 'door' ? doorSpans(w.a, w.b, items, ITEM_INDEX) : undefined} />
        ))}
        <Suspense fallback={null}>
          {items.map((p) => (
            <Furniture key={p.uid} p={p} onSelect={select} onMove={tryMoveRaw} />
          ))}
        </Suspense>
      </group>

      {/* ground plane — extends past the fog so there is never a visible edge */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[c.x, -0.03, -c.y]} receiveShadow>
        <planeGeometry args={[600, 600]} />
        <meshStandardMaterial color="#c9d6b4" roughness={1} />
      </mesh>

      {walking && walkRef.current && <WalkCam walk={walkRef.current} rooms={rooms} />}
      <OrbitControls
        makeDefault
        enabled={!walking}
        target={target}
        enableDamping
        dampingFactor={0.08}
        minDistance={2}
        maxDistance={40}
        maxPolarAngle={Math.PI * 0.47}
        // Pan slides along the floor, like moving a map — not up into the sky.
        screenSpacePanning={false}
        // Rotate mode: drag orbits, right-drag / Shift-drag / two fingers pan.
        // Pan mode swaps them: drag (or one finger) moves the map.
        mouseButtons={pan3d ? { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE } : { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN }}
        touches={pan3d ? { ONE: TOUCH.PAN, TWO: TOUCH.DOLLY_ROTATE } : { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN }}
      />
    </Canvas>
    <ViewMover nav={nav} walking={walking} />
    <div className="nav3d" role="group" aria-label="3D navigation">
      <button className={pan3d ? '' : 'on'} onClick={() => setPan3d(false)} title="Drag to rotate (right-drag or Shift-drag pans)">
        🔄 Rotate
      </button>
      <button className={pan3d ? 'on' : ''} onClick={() => setPan3d(true)} title="Drag to move the map (right-drag rotates)" disabled={walking}>
        ✋ Pan
      </button>
      <span className="nav3d-sep" />
      <button className={walking ? 'on' : ''} onClick={toggleWalk} title={walking ? 'Back to the overview' : 'Walk through at eye height: drag to look, WASD or arrows to walk'}>
        🚶 {walking ? 'Stop walking' : 'Walk'}
      </button>
      <button className={rec ? 'on rec' : ''} onClick={toggleRecord} title="Record the 3D view as a video clip">
        {rec ? `⏹ Stop (${rec.left}s)` : '⏺ Record'}
      </button>
    </div>
    <FinishesPanel />
    </div>
  );
}
