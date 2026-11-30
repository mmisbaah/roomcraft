// Top-down plan symbols rendered in Blender (public/symbols/{category}.webp),
// used by the 2D view's presentation mode. Each symbol maps exactly onto the
// item's w x d footprint with its back edge at the top, like the vector shapes.
import { useSyncExternalStore } from 'react';
import type { FurnItem, FurnType } from '../types';

const BASE = (import.meta as any).env?.BASE_URL ?? './';

type Entry = { status: 'loading' | 'ready' | 'failed'; img?: HTMLImageElement; rects?: Record<string, [number, number, number, number]> };
const sheets = new Map<FurnType, Entry>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};

function load(cat: FurnType) {
  if (sheets.has(cat)) return;
  const e: Entry = { status: 'loading' };
  sheets.set(cat, e);
  fetch(`${BASE}symbols/${cat}.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((meta) => {
      e.rects = meta.rects;
      const img = new Image();
      img.onload = () => {
        e.img = img;
        e.status = 'ready';
        emit();
      };
      img.onerror = () => {
        e.status = 'failed';
        emit();
      };
      img.src = `${BASE}symbols/${cat}.webp`;
    })
    .catch(() => {
      e.status = 'failed';
      emit();
    });
}

/** The symbol for an item, or null while it loads / if it failed (draw the vector shape). */
export function getPlanSymbol(f: FurnItem): { img: HTMLImageElement; x: number; y: number; w: number; h: number } | null {
  const e = sheets.get(f.type);
  if (!e) {
    load(f.type);
    return null;
  }
  if (e.status !== 'ready' || !e.img || !e.rects) return null;
  const r = e.rects[f.id];
  return r ? { img: e.img, x: r[0], y: r[1], w: r[2], h: r[3] } : null;
}

/** Re-render when sheets arrive. */
export function usePlanSymbolsVersion(): number {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => version,
  );
}
