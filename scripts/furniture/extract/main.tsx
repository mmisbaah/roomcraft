// Renders every library item through the procedural PrimitiveBody (src/three/Furniture.tsx)
// and serialises its parts — primitive type + parameters, transform relative to the
// item origin, and material — so the Blender pipeline rebuilds each piece with exactly
// the same layout, anchor and orientation the app uses. Driven by Playwright
// (scripts/furniture/extract.cjs); the result is read from window.__parts.
import { createRoot } from 'react-dom/client';
import { Canvas, useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { Group, Matrix4, Mesh, MeshStandardMaterial, Texture } from 'three';
import { LIBRARY } from '../../../src/data/items';
import { PrimitiveBody } from '../../../src/three/Furniture';

const PRIMS = new Set(['BoxGeometry', 'CylinderGeometry', 'SphereGeometry', 'ConeGeometry', 'TorusGeometry', 'CapsuleGeometry', 'CircleGeometry', 'PlaneGeometry', 'RingGeometry']);

function texData(t: Texture | null | undefined): string | null {
  const img: any = t?.image;
  if (!img) return null;
  try {
    if (img instanceof HTMLCanvasElement) return img.toDataURL('image/png');
  } catch { /* tainted */ }
  return null;
}

function serialise(root: Group, itemId: string) {
  root.updateMatrixWorld(true);
  const inv = new Matrix4().copy(root.matrixWorld).invert();
  const parts: any[] = [];
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || !m.visible) return;
    let hidden = false;
    for (let p: any = m; p && p !== root; p = p.parent) if (p.visible === false) hidden = true;
    if (hidden) return;
    const g: any = m.geometry;
    const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as MeshStandardMaterial;
    const rel = new Matrix4().multiplyMatrices(inv, m.matrixWorld);
    const part: any = {
      type: g.type,
      params: g.parameters ?? null,
      matrix: rel.elements.slice(),
      color: mat?.color ? '#' + mat.color.getHexString() : '#cccccc',
      opacity: mat?.opacity ?? 1,
      transparent: !!mat?.transparent,
      emissive: (mat as any)?.emissive ? '#' + (mat as any).emissive.getHexString() : '#000000',
      emissiveIntensity: (mat as any)?.emissiveIntensity ?? 0,
      roughness: (mat as any)?.roughness ?? 0.7,
      metalness: (mat as any)?.metalness ?? 0,
      side: mat?.side ?? 0,
      map: texData((mat as any)?.map),
    };
    if (!PRIMS.has(g.type)) {
      const pos = g.attributes.position;
      part.positions = Array.from(pos.array as ArrayLike<number>);
      part.index = g.index ? Array.from(g.index.array as ArrayLike<number>) : null;
      const uv = g.attributes.uv;
      if (uv) part.uv = Array.from(uv.array as ArrayLike<number>);
    }
    parts.push(part);
  });
  return { id: itemId, parts };
}

function Harvest() {
  const { scene } = useThree();
  useEffect(() => {
    const out: Record<string, any> = {};
    for (const child of scene.children) {
      const id = (child as any).userData?.itemId;
      if (id) out[id] = serialise(child as Group, id);
    }
    (window as any).__parts = out;
  }, [scene]);
  return null;
}

function App() {
  return (
    <Canvas frameloop="never" gl={{ preserveDrawingBuffer: false }}>
      {LIBRARY.map((it) => (
        <group key={it.id} userData={{ itemId: it.id }}>
          <PrimitiveBody item={it} />
        </group>
      ))}
      <Harvest />
    </Canvas>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
