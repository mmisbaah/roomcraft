// Library thumbnails rendered in Blender (scripts/furniture/build.py), one per
// colourway, packed into a sprite sheet per category (public/thumbs/).
// Falls back to the vector ItemThumb until the sheet has loaded, or if it fails.
import { useSyncExternalStore } from 'react';
import type { FurnItem, FurnType } from '../types';
import ItemThumb from './ItemThumb';

const BASE = (import.meta as any).env?.BASE_URL ?? './';

type SheetMeta = { w: number; h: number; items: Record<string, ([number, number] | null)[]> };
type Sheet = { status: 'loading' | 'ready' | 'failed'; meta?: SheetMeta; src: string; sw: number; sh: number };

const sheets = new Map<FurnType, Sheet>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};

function load(cat: FurnType) {
  if (sheets.has(cat)) return;
  const src = `${BASE}thumbs/${cat}.webp`;
  const sheet: Sheet = { status: 'loading', src, sw: 0, sh: 0 };
  sheets.set(cat, sheet);
  fetch(`${BASE}thumbs/${cat}.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((meta: SheetMeta) => {
      sheet.meta = meta;
      const img = new Image();
      img.onload = () => {
        sheet.sw = img.naturalWidth;
        sheet.sh = img.naturalHeight;
        sheet.status = 'ready';
        emit();
      };
      img.onerror = () => {
        sheet.status = 'failed';
        emit();
      };
      img.src = src;
    })
    .catch(() => {
      sheet.status = 'failed';
      emit();
    });
}

/** Preload a category's thumbnail sheet. */
export function preloadThumbs(cat: FurnType) {
  load(cat);
}

function useSheet(cat: FurnType): Sheet | undefined {
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      load(cat);
      return () => listeners.delete(cb);
    },
    () => version,
  );
  return sheets.get(cat);
}

export default function SpriteThumb({
  item,
  colorIdx = 0,
  locked = false,
}: {
  item: FurnItem;
  colorIdx?: number;
  locked?: boolean;
}) {
  const s = useSheet(item.type);
  const cell = s?.status === 'ready' ? s.meta?.items[item.id]?.[colorIdx] : null;
  if (!s || !cell || !s.meta) {
    return <ItemThumb item={{ ...item, color: item.colors[colorIdx] ?? item.color }} locked={locked} />;
  }
  const { w, h } = s.meta;
  const [x, y] = cell;
  return (
    <span
      className={`sprite-thumb${locked ? ' locked' : ''}`}
      role="img"
      aria-label={item.name}
      style={{
        backgroundImage: `url(${s.src})`,
        backgroundSize: `${(s.sw / w) * 100}% ${(s.sh / h) * 100}%`,
        backgroundPosition: `${s.sw > w ? (x / (s.sw - w)) * 100 : 0}% ${s.sh > h ? (y / (s.sh - h)) * 100 : 0}%`,
      }}
    />
  );
}
