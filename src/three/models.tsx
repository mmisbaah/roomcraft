// Blender-built furniture models (scripts/furniture/build.py).
//
// Every library item has a compressed GLB at public/models/{category}/{id}.glb.
// Each model carries two tintable material slots, `main` and `accent`; darker
// shades and baked ambient occlusion live in the vertex colours, so one file
// serves all three colourways. Shared surface textures (linen, oak, marble…) are
// named in the material extras (`rc_tex`) and loaded once from public/textures.
//
// Loading never blocks: while a model downloads, or if it fails or is blocked,
// the original procedural geometry from Furniture.tsx is shown instead.
import { Component, Suspense, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useGLTF } from '@react-three/drei';
import {
  Mesh,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  NoColorSpace,
  Texture,
  TextureLoader,
  type Object3D,
} from 'three';
import type { FurnItem } from '../types';
import { MODELS_ENABLED, useVisualPrefs } from '../lib/visualPrefs';

const BASE = (import.meta as any).env?.BASE_URL ?? './';

// ---------------------------------------------------------------- manifest
type Manifest = { models: Record<string, { url: string; bytes: number; tris: number }> };
let manifest: Manifest | null = null;
let manifestState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function loadModelManifest() {
  if (!MODELS_ENABLED || manifestState !== 'idle') return;
  manifestState = 'loading';
  fetch(`${BASE}models/manifest.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((m: Manifest) => {
      manifest = m;
      manifestState = 'ready';
      emit();
    })
    .catch((e) => {
      manifestState = 'failed';
      console.warn('[models] manifest unavailable, using procedural furniture:', e?.message ?? e);
      emit();
    });
}

function useManifestReady(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      loadModelManifest();
      return () => listeners.delete(cb);
    },
    () => manifestState === 'ready',
  );
}

export function modelUrl(id: string): string | null {
  const m = manifest?.models[id];
  return m ? `${BASE}${m.url}` : null;
}

/** Warm the cache for an item (library card hover). */
export function preloadModel(id: string) {
  loadModelManifest();
  const url = modelUrl(id);
  if (url) useGLTF.preload(url, false, true);
}

// ---------------------------------------------------------------- textures
const loader = new TextureLoader();
const texCache = new Map<string, Texture>();
const failedTex = new Set<string>();

function tex(path: string, srgb: boolean): Texture | null {
  if (failedTex.has(path)) return null;
  let t = texCache.get(path);
  if (!t) {
    t = loader.load(`${BASE}${path}`, undefined, undefined, () => failedTex.add(path));
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.anisotropy = 4;
    texCache.set(path, t);
  }
  return t;
}

export function surfaceTexture(name: string) {
  return { map: tex(`textures/${name}.webp`, true), normal: tex(`textures/${name}_n.webp`, false) };
}

export function contactTexture() {
  const t = tex('textures/contact.webp', true);
  if (t) t.wrapS = t.wrapT = 1001; // ClampToEdge
  return t;
}

// ---------------------------------------------------------------- model body
function prepare(src: Object3D, item: FurnItem): Object3D {
  const root = src.clone(true);
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const base = mesh.material as MeshStandardMaterial;
    const m = base.clone();
    const slot = (m.userData?.rc_slot as string) ?? m.name;
    if (slot === 'main') m.color.set(item.color);
    else if (slot === 'accent') m.color.set(item.accent);
    const texName = m.userData?.rc_tex as string | undefined;
    if (texName) {
      const t = surfaceTexture(texName);
      if (t.map) m.map = t.map;
      if (t.normal) {
        m.normalMap = t.normal;
        m.normalScale.set(0.5, 0.5);
      }
    }
    m.needsUpdate = true;
    mesh.material = m;
  });
  return root;
}

function ModelBody({ item, url }: { item: FurnItem; url: string }) {
  const gltf = useGLTF(url, false, true) as unknown as { scene: Object3D };
  const obj = useMemo(() => prepare(gltf.scene, item), [gltf.scene, item.color, item.accent]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={obj} />;
}

class ModelErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    console.warn('[models] model failed, using procedural furniture:', (e as Error)?.message ?? e);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Soft contact shadow under floor-standing pieces. */
function ContactShadow({ item }: { item: FurnItem }) {
  const t = contactTexture();
  if (!t) return null;
  return (
    <mesh position={[0, 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={-1}>
      <planeGeometry args={[item.w * 1.25, item.d * 1.25]} />
      <meshBasicMaterial map={t} transparent depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

/**
 * The Blender model when it is available, otherwise `fallback` (the procedural
 * Furniture.tsx geometry) — while loading, on error, or when models are off.
 */
export function ModelOrFallback({ item, fallback }: { item: FurnItem; fallback: ReactNode }) {
  const ready = useManifestReady();
  const on = useVisualPrefs((s) => s.modelsOn);
  const url = ready && on ? modelUrl(item.id) : null;
  const grounded = item.mount === 'floor' && !item.spec.rug;
  return (
    <>
      {url ? (
        <ModelErrorBoundary key={url} fallback={fallback}>
          <Suspense fallback={fallback}>
            <ModelBody item={item} url={url} />
          </Suspense>
        </ModelErrorBoundary>
      ) : (
        fallback
      )}
      {grounded && <ContactShadow item={item} />}
    </>
  );
}
