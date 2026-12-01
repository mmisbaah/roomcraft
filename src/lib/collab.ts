// Cloud projects and planning together: save to the cloud, share a view link,
// invite a partner with an edit link, remix someone's room, comment on pieces
// and vote between saved layouts. Talks to the API in worker/api.js.
//
// There are no accounts: a project's edit key is what lets you change it. It
// is kept in this browser's storage and in the invite link, never in the
// address bar of a view link.
import { create } from 'zustand';
import { useStore } from '../store';
import type { PlacedItem, Room, BuiltWall } from '../types';

export interface ItemComment {
  id: string;
  itemUid: string;
  author: string;
  text: string;
  at: number;
}
export interface SavedLayout {
  id: string;
  name: string;
  author: string;
  roomId: string;
  items: PlacedItem[];
  at: number;
}
interface PlanData {
  rooms: Room[];
  items: PlacedItem[];
  walls: BuiltWall[];
  activeRoomId: string | null;
}
interface CloudDoc {
  id: string;
  title: string;
  updated: number;
  data: PlanData;
  comments: ItemComment[];
  variants: SavedLayout[];
  votes: Record<string, string[]>;
  remixOf?: string | null;
}
export interface CloudRef {
  id: string;
  /** Edit key, or null when this browser only has the view link. */
  key: string | null;
  title: string;
}
export interface KnownProject {
  id: string;
  key: string;
  title: string;
  updated: number;
}

type Status = 'idle' | 'saving' | 'saved' | 'error';

interface Collab {
  cloud: CloudRef | null;
  comments: ItemComment[];
  layouts: SavedLayout[];
  votes: Record<string, string[]>;
  status: Status;
  error: string | null;
  /** Server time of the version this browser last had. */
  synced: number;
  /** Local plan changes not yet saved. */
  dirty: boolean;
  author: string;
  voter: string;
  reset: () => void;
  setAuthor: (n: string) => void;
  createCloud: (title?: string) => Promise<boolean>;
  save: () => Promise<void>;
  open: (id: string, key: string | null) => Promise<boolean>;
  poll: () => Promise<void>;
  remix: () => Promise<boolean>;
  addComment: (itemUid: string, text: string) => Promise<void>;
  deleteComment: (id: string) => Promise<void>;
  saveLayout: (name: string, roomId: string, items: PlacedItem[]) => Promise<void>;
  deleteLayout: (id: string) => Promise<void>;
  vote: (layoutId: string) => Promise<void>;
  applyLayout: (layout: SavedLayout) => void;
  links: () => { view: string; invite: string | null };
}

const KNOWN_KEY = 'roomcraft:cloud-projects';
const ME_KEY = 'roomcraft:me';
const store = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem(k);
      return v ? (JSON.parse(v) as T) : d;
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* storage unavailable */
    }
  },
};

export const knownProjects = (): KnownProject[] => store.get<KnownProject[]>(KNOWN_KEY, []);
function remember(p: KnownProject) {
  const list = knownProjects().filter((q) => q.id !== p.id);
  list.unshift(p);
  store.set(KNOWN_KEY, list.slice(0, 30));
}
const keyFor = (id: string) => knownProjects().find((p) => p.id === id)?.key ?? null;

function me(): { author: string; voter: string } {
  const m = store.get<{ author?: string; voter?: string }>(ME_KEY, {});
  if (!m.voter) {
    m.voter = Math.random().toString(36).slice(2, 12);
    store.set(ME_KEY, m);
  }
  return { author: m.author ?? '', voter: m.voter };
}

const planNow = (): PlanData => {
  const s = useStore.getState();
  return { rooms: s.rooms, items: s.items, walls: s.walls, activeRoomId: s.activeRoomId };
};

async function api(method: string, path: string, body?: unknown, key?: string | null) {
  const r = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(key ? { 'x-edit-key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error ?? `HTTP ${r.status}`);
  return data;
}

const setUrl = (id: string | null) => {
  try {
    const u = new URL(window.location.href);
    u.searchParams.delete('k');
    if (id) u.searchParams.set('p', id);
    else u.searchParams.delete('p');
    window.history.replaceState(null, '', u.toString());
  } catch {
    /* no history API (tests) */
  }
};

export const useCollab = create<Collab>((set, get) => {
  const absorb = (doc: CloudDoc) =>
    set({ comments: doc.comments ?? [], layouts: doc.variants ?? [], votes: doc.votes ?? {}, synced: doc.updated });
  const change = async (ops: unknown[]) => {
    const c = get().cloud;
    if (!c?.key) throw new Error('This link is view-only.');
    const doc = (await api('PUT', `/api/projects/${c.id}`, { ops }, c.key)) as CloudDoc;
    absorb(doc);
    return doc;
  };
  const loadPlan = (doc: CloudDoc) => {
    useStore.getState().applyPlan(doc.data);
    set({ dirty: false });
  };
  return {
    cloud: null,
    comments: [],
    layouts: [],
    votes: {},
    status: 'idle',
    error: null,
    synced: 0,
    dirty: false,
    ...me(),
    reset: () => {
      setUrl(null);
      set({ cloud: null, comments: [], layouts: [], votes: {}, status: 'idle', error: null, synced: 0, dirty: false });
    },
    setAuthor: (author) => {
      store.set(ME_KEY, { ...store.get(ME_KEY, {}), author });
      set({ author });
    },
    createCloud: async (title) => {
      const plan = planNow();
      if (!plan.rooms.length) {
        set({ error: 'Draw or load a room first.' });
        return false;
      }
      set({ status: 'saving', error: null });
      try {
        const r = await api('POST', '/api/projects', { data: plan, title: title || 'My home' });
        remember({ id: r.id, key: r.editKey, title: r.doc.title, updated: r.doc.updated });
        set({ cloud: { id: r.id, key: r.editKey, title: r.doc.title }, status: 'saved', dirty: false });
        absorb(r.doc);
        setUrl(r.id);
        return true;
      } catch (e) {
        set({ status: 'error', error: (e as Error).message });
        return false;
      }
    },
    save: async () => {
      const c = get().cloud;
      if (!c?.key) return;
      set({ status: 'saving' });
      try {
        const doc = await change([{ op: 'data', data: planNow() }]);
        remember({ id: c.id, key: c.key, title: doc.title, updated: doc.updated });
        set({ status: 'saved', dirty: false, error: null });
      } catch (e) {
        set({ status: 'error', error: (e as Error).message });
      }
    },
    open: async (id, key) => {
      try {
        const doc = (await api('GET', `/api/projects/${id}`)) as CloudDoc;
        const k = key ?? keyFor(id);
        if (k) remember({ id, key: k, title: doc.title, updated: doc.updated });
        set({ cloud: { id, key: k, title: doc.title }, status: 'saved', error: null });
        absorb(doc);
        loadPlan(doc);
        setUrl(id);
        return true;
      } catch (e) {
        set({ error: `Couldn't open that room: ${(e as Error).message}` });
        return false;
      }
    },
    poll: async () => {
      const c = get().cloud;
      if (!c) return;
      try {
        const doc = (await api('GET', `/api/projects/${c.id}`)) as CloudDoc;
        if (doc.updated <= get().synced) return;
        // A partner changed it. Take their plan unless there are edits here
        // that haven't been saved yet (those win on the next save).
        absorb(doc);
        if (!get().dirty) loadPlan(doc);
      } catch {
        /* offline: try again next time */
      }
    },
    remix: async () => {
      const c = get().cloud;
      set({ status: 'saving', error: null });
      try {
        const r = await api('POST', '/api/projects', { data: planNow(), title: `${c?.title ?? 'Room'} (remix)`, remixOf: c?.id });
        remember({ id: r.id, key: r.editKey, title: r.doc.title, updated: r.doc.updated });
        set({ cloud: { id: r.id, key: r.editKey, title: r.doc.title }, status: 'saved', comments: [], layouts: [], votes: {}, synced: r.doc.updated, dirty: false });
        setUrl(r.id);
        return true;
      } catch (e) {
        set({ status: 'error', error: (e as Error).message });
        return false;
      }
    },
    addComment: async (itemUid, text) => {
      await change([{ op: 'comment', comment: { itemUid, text, author: get().author } }]);
    },
    deleteComment: async (id) => {
      await change([{ op: 'uncomment', id }]);
    },
    saveLayout: async (name, roomId, items) => {
      await change([{ op: 'variant', variant: { name, roomId, author: get().author, items: items.filter((i) => i.roomId === roomId) } }]);
    },
    deleteLayout: async (id) => {
      await change([{ op: 'unvariant', id }]);
    },
    vote: async (layoutId) => {
      await change([{ op: 'vote', variantId: layoutId, voter: get().voter }]);
    },
    applyLayout: (layout) => {
      const s = useStore.getState();
      useStore.setState({ items: [...s.items.filter((i) => i.roomId !== layout.roomId), ...layout.items], selected: null });
    },
    links: () => {
      const c = get().cloud;
      const base = `${window.location.origin}${window.location.pathname}`;
      if (!c) return { view: base, invite: null };
      return { view: `${base}?p=${c.id}`, invite: c.key ? `${base}?p=${c.id}&k=${c.key}` : null };
    },
  };
});

/** Open a project named in the address bar (?p=id, optionally &k=editKey). */
export async function openFromUrl(): Promise<void> {
  try {
    const u = new URL(window.location.href);
    const id = u.searchParams.get('p');
    if (!id) return;
    const key = u.searchParams.get('k');
    useStore.getState().setWelcomeOpen(false);
    const ok = await useCollab.getState().open(id, key);
    // A view link opens straight into 3D; an edit link into the plan.
    if (ok) useStore.getState().setMode(useCollab.getState().cloud?.key ? 'furnish' : '3d');
  } catch {
    /* no window (tests) */
  }
}

/**
 * Keep the cloud copy current: mark local edits dirty and save them a little
 * after they stop (every save is one write to the store, so edits are batched),
 * and check for a partner's changes every 20 seconds.
 */
export function startCloudSync(): () => void {
  let timer: number | undefined;
  let last = useStore.getState();
  const unsub = useStore.subscribe((s) => {
    if (s.rooms === last.rooms && s.items === last.items && s.walls === last.walls) return;
    last = s;
    const c = useCollab.getState();
    if (!c.cloud?.key) return;
    useCollab.setState({ dirty: true });
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void useCollab.getState().save(), 6000);
  });
  const poll = window.setInterval(() => {
    if (document.visibilityState === 'visible') void useCollab.getState().poll();
  }, 20000);
  return () => {
    unsub();
    window.clearTimeout(timer);
    window.clearInterval(poll);
  };
}

// Debug/verification hook, like __rcStore.
if (typeof window !== 'undefined') (window as unknown as { __rcCollab: typeof useCollab }).__rcCollab = useCollab;
