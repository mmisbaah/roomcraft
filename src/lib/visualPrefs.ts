// Visual preferences that only change how things look: presentation plan
// symbols and the 3D room finishes. Kept apart from the main store (whose
// state the placement/rules tests exercise) and persisted per browser.
import { create } from 'zustand';

export type FloorFinish = 'plain' | 'oak' | 'tile' | 'concrete';
export type WallFinish = 'plain' | 'plaster' | 'brick';

interface Prefs {
  planSymbols: boolean;
  /** Blender models on/off at runtime (starts from `?models=`; not persisted). */
  modelsOn: boolean;
  floor: FloorFinish;
  wall: WallFinish;
  setPlanSymbols: (v: boolean) => void;
  setModelsOn: (v: boolean) => void;
  setFloor: (f: FloorFinish) => void;
  setWall: (w: WallFinish) => void;
}

/** `?models=0` turns the Blender models off (before/after comparisons, debugging). */
export const MODELS_ENABLED = (() => {
  try {
    return new URLSearchParams(window.location.search).get('models') !== '0';
  } catch {
    return true;
  }
})();

const KEY = 'roomcraft-visual-prefs-v1';

function load(): Partial<Prefs> {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
}

const saved = load();

export const useVisualPrefs = create<Prefs>((set, get) => {
  const persist = () => {
    const { planSymbols, floor, wall } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ planSymbols, floor, wall }));
    } catch {
      /* storage unavailable: preferences just won't persist */
    }
  };
  return {
    planSymbols: saved.planSymbols ?? false,
    modelsOn: MODELS_ENABLED,
    floor: (saved.floor as FloorFinish) ?? 'plain',
    wall: (saved.wall as WallFinish) ?? 'plain',
    setPlanSymbols: (v) => { set({ planSymbols: v }); persist(); },
    setModelsOn: (v) => set({ modelsOn: v }),
    setFloor: (f) => { set({ floor: f }); persist(); },
    setWall: (w) => { set({ wall: w }); persist(); },
  };
});

