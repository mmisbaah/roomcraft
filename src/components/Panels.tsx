// Side panels: share & plan together, shopping list, home progress, weekly
// challenge and what's new. One drawer, one panel at a time.
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import type { Panel } from '../store';
import { ITEM_INDEX } from '../data/items';
import { roomTitle } from '../logic/placement';
import { estimatePrice, money, shopLink } from '../lib/pricing';
import { roomProgress } from '../lib/progress';
import { BRIEFS, briefFor, isoWeek } from '../data/challenges';
import { NEWS, markNewsSeen } from '../data/whatsnew';
import { knownProjects, useCollab, type SavedLayout } from '../lib/collab';
import PlanPreview from './PlanPreview';
import type { FurnItem, Room } from '../types';
import { tierUnlocked } from '../types';

const TITLES: Record<Panel, string> = {
  share: '☁ Share & plan together',
  shop: '🛒 Get this look',
  progress: '🏠 Home progress',
  challenge: '🏆 Weekly challenge',
  whatsnew: "✨ What's new",
};

export default function Panels() {
  const panel = useStore((s) => s.panel);
  const setPanel = useStore((s) => s.setPanel);
  useEffect(() => {
    if (panel === 'whatsnew') markNewsSeen();
  }, [panel]);
  if (!panel) return null;
  return (
    <div className="drawer-wrap" onClick={() => setPanel(null)}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()} aria-label={TITLES[panel]}>
        <header className="drawer-head">
          <h2>{TITLES[panel]}</h2>
          <button className="modal-x" onClick={() => setPanel(null)} aria-label="Close">×</button>
        </header>
        <div className="drawer-body">
          {panel === 'share' && <SharePanel />}
          {panel === 'shop' && <ShopPanel />}
          {panel === 'progress' && <ProgressPanel />}
          {panel === 'challenge' && <ChallengePanel />}
          {panel === 'whatsnew' && <WhatsNewPanel />}
        </div>
      </aside>
    </div>
  );
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy-row">
      <input readOnly value={text} onFocus={(e) => e.currentTarget.select()} aria-label={label} />
      <button
        className="btn ghost"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
          } catch {
            /* clipboard blocked: the field is selectable */
          }
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        }}
      >
        {done ? '✓ Copied' : 'Copy'}
      </button>
    </div>
  );
}

function NameField() {
  const author = useCollab((s) => s.author);
  const setAuthor = useCollab((s) => s.setAuthor);
  return (
    <label className="field">
      <span>Your name (shown on comments and votes)</span>
      <input value={author} maxLength={40} placeholder="e.g. Sam" onChange={(e) => setAuthor(e.target.value)} />
    </label>
  );
}

// --------------------------------------------------------------- share
function SharePanel() {
  const c = useCollab();
  const rooms = useStore((s) => s.rooms);
  const select = useStore((s) => s.select);
  const [title, setTitle] = useState('My home');
  const known = knownProjects();
  const links = c.links();

  if (!c.cloud) {
    return (
      <div className="stack">
        <p>
          Save this plan to the cloud to get a link: anyone can <b>view</b> it in 3D and remix their own copy, and a separate
          invite link lets your partner <b>edit</b>, comment and vote with you — on any device.
        </p>
        <label className="field">
          <span>Name this plan</span>
          <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <button className="btn primary wide" disabled={!rooms.length || c.status === 'saving'} onClick={() => c.createCloud(title)}>
          {c.status === 'saving' ? 'Saving…' : '☁ Save to cloud & get links'}
        </button>
        {c.error && <p className="error">{c.error}</p>}
        {known.length > 0 && (
          <>
            <h3>Your cloud plans</h3>
            <ul className="plain-list">
              {known.map((p) => (
                <li key={p.id}>
                  <button className="link" onClick={() => c.open(p.id, p.key)}>{p.title}</button>
                  <span className="muted tiny"> · {new Date(p.updated).toLocaleDateString()}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    );
  }

  const byVotes = [...c.layouts].sort((a, b) => (c.votes[b.id]?.length ?? 0) - (c.votes[a.id]?.length ?? 0));
  return (
    <div className="stack">
      <p className="muted">
        <b>{c.cloud.title}</b> ·{' '}
        {c.cloud.key ? (c.status === 'saving' ? 'saving…' : c.dirty ? 'changes not saved yet' : 'saved ✓') : 'view only'}
      </p>
      {c.error && <p className="error">{c.error}</p>}
      <h3>View link</h3>
      <p className="tiny muted">Anyone with this link can look round in 3D and remix their own copy. They can't change yours.</p>
      <Copy text={links.view} label="View link" />
      {links.invite ? (
        <>
          <h3>Invite your partner</h3>
          <p className="tiny muted">
            This link can <b>edit</b>: send it only to people you plan with. Also how you carry on from another device.
          </p>
          <Copy text={links.invite} label="Invite link" />
        </>
      ) : (
        <button className="btn primary wide" onClick={() => c.remix()}>🔁 Remix this room (make my own copy)</button>
      )}

      <h3>Layouts to vote on</h3>
      {byVotes.length === 0 ? (
        <p className="tiny muted">Use 🎲 Shuffle and tap “Save to vote” on the layouts you like; your partner votes here.</p>
      ) : (
        <div className="vote-list">
          {byVotes.map((l, i) => (
            <LayoutCard key={l.id} layout={l} rooms={rooms} lead={i === 0 && (c.votes[l.id]?.length ?? 0) > 0} />
          ))}
        </div>
      )}

      <h3>Comments</h3>
      {c.comments.length === 0 ? (
        <p className="tiny muted">Select any piece and leave a comment on it in the panel on the right.</p>
      ) : (
        <ul className="comment-list">
          {[...c.comments].reverse().map((m) => {
            const it = useStore.getState().items.find((i) => i.uid === m.itemUid);
            const f = it && ITEM_INDEX.get(it.itemId);
            return (
              <li key={m.id}>
                <b>{m.author}</b>{' '}
                {f && <button className="link" onClick={() => select(it!.uid)}>on {f.name}</button>}
                <div>{m.text}</div>
              </li>
            );
          })}
        </ul>
      )}
      {c.cloud.key && <NameField />}
    </div>
  );
}

function LayoutCard({ layout, rooms, lead }: { layout: SavedLayout; rooms: Room[]; lead: boolean }) {
  const c = useCollab();
  const votes = c.votes[layout.id] ?? [];
  const mine = votes.includes(c.voter);
  return (
    <div className={lead ? 'variant lead' : 'variant'}>
      <div className="variant-head">
        <b>{layout.name}</b>
        <span className="muted tiny">{votes.length} vote{votes.length === 1 ? '' : 's'}{lead ? ' · leading' : ''}</span>
      </div>
      <PlanPreview rooms={rooms} items={layout.items} roomId={layout.roomId} height={120} />
      <div className="variant-actions">
        {c.cloud?.key && (
          <button className={mine ? 'btn primary' : 'btn ghost'} onClick={() => c.vote(layout.id)}>
            {mine ? '✓ Your vote' : '👍 Vote'}
          </button>
        )}
        <button className="btn ghost" onClick={() => c.applyLayout(layout)}>Use it</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- shop
const BUDGET_KEY = 'roomcraft:budget';
function ShopPanel() {
  const rooms = useStore((s) => s.rooms);
  const items = useStore((s) => s.items);
  const tier = useStore((s) => s.tier);
  const [budget, setBudget] = useState(() => Number(localStorage.getItem(BUDGET_KEY) ?? 8000) || 8000);
  const groups = useMemo(() => {
    return rooms.map((r) => {
      const map = new Map<string, { f: FurnItem; n: number }>();
      for (const i of items) {
        if (i.roomId !== r.id) continue;
        const f = ITEM_INDEX.get(i.itemId);
        if (!f) continue;
        const e = map.get(f.id) ?? { f, n: 0 };
        e.n++;
        map.set(f.id, e);
      }
      const lines = [...map.values()].sort((a, b) => estimatePrice(b.f) * b.n - estimatePrice(a.f) * a.n);
      return { room: r, lines, total: lines.reduce((s, l) => s + estimatePrice(l.f) * l.n, 0) };
    });
  }, [rooms, items]);
  const total = groups.reduce((s, g) => s + g.total, 0);
  const pct = Math.min(100, (total / Math.max(1, budget)) * 100);
  const csv = () => {
    const rows = [['Room', 'Item', 'Style', 'Size (cm)', 'Qty', 'Est. each (USD)', 'Find similar']];
    for (const g of groups) for (const l of g.lines) rows.push([roomTitle(g.room), l.f.name, l.f.style, `${Math.round(l.f.w * 100)}x${Math.round(l.f.d * 100)}`, String(l.n), String(estimatePrice(l.f)), shopLink(l.f)]);
    const blob = new Blob([rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'roomcraft-shopping-list.csv';
    a.click();
  };
  if (!items.length) return <p className="muted">Furnish a room first — then every piece shows up here with a size, an estimated price and a link to find something similar.</p>;
  return (
    <div className="stack">
      <div className="budget">
        <div className="budget-row">
          <span>Estimated total <b>{money(total)}</b></span>
          <span className={total > budget ? 'over' : 'muted'}>{total > budget ? `${money(total - budget)} over` : `${money(budget - total)} left`}</span>
        </div>
        <div className="meter"><div className={total > budget ? 'fill over' : 'fill'} style={{ width: `${pct}%` }} /></div>
        <label className="field">
          <span>Budget: {money(budget)}</span>
          <input type="range" min={500} max={40000} step={250} value={budget} onChange={(e) => { const v = Number(e.target.value); setBudget(v); localStorage.setItem(BUDGET_KEY, String(v)); }} />
        </label>
      </div>
      {groups.filter((g) => g.lines.length).map((g) => (
        <div key={g.room.id}>
          <h3>{roomTitle(g.room)} <span className="muted tiny">· {money(g.total)}</span></h3>
          <ul className="shop-list">
            {g.lines.map(({ f, n }) => (
              <li key={f.id}>
                <span className="swatch" style={{ background: f.color }} />
                <div className="grow">
                  <div>{f.name}{n > 1 ? ` ×${n}` : ''}{!tierUnlocked(f.tier, tier) && ' 🔒'}</div>
                  <div className="muted tiny">{f.style} · {Math.round(f.w * 100)}×{Math.round(f.d * 100)} cm</div>
                </div>
                <div className="right">
                  <div>{money(estimatePrice(f) * n)}</div>
                  <a className="tiny" href={shopLink(f)} target="_blank" rel="noopener noreferrer">find similar ↗</a>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <button className="btn ghost wide" onClick={csv}>⬇ Download list (CSV)</button>
      <p className="tiny muted">Prices are estimates for budgeting, not quotes.</p>
    </div>
  );
}

// ------------------------------------------------------------ progress
function ProgressPanel() {
  const rooms = useStore((s) => s.rooms);
  const items = useStore((s) => s.items);
  const setActive = useStore((s) => s.setActiveRoom);
  const aiFill = useStore((s) => s.aiFill);
  const setShuffleOpen = useStore((s) => s.setShuffleOpen);
  const setPanel = useStore((s) => s.setPanel);
  if (!rooms.length) return <p className="muted">Start a plan to track how far each room has come.</p>;
  const all = rooms.map((r) => ({ r, p: roomProgress(r, items) }));
  const home = Math.round(all.reduce((s, x) => s + x.p.pct, 0) / all.length);
  return (
    <div className="stack">
      <div className="home-meter">
        <div className="big">{home}%</div>
        <div className="muted">of your home is furnished</div>
        <div className="meter"><div className="fill" style={{ width: `${home}%` }} /></div>
      </div>
      {all.map(({ r, p }) => (
        <div key={r.id} className="progress-room">
          <div className="budget-row">
            <b>{roomTitle(r)}</b>
            <span>{p.pct}%</span>
          </div>
          <div className="meter"><div className={p.pct >= 90 ? 'fill done' : 'fill'} style={{ width: `${p.pct}%` }} /></div>
          {p.missing.length > 0 && <div className="tiny muted">Still needs: {p.missing.join(', ')}</div>}
          <div className="variant-actions">
            {p.pieces === 0 ? (
              <button className="btn primary" onClick={() => aiFill({ roomId: r.id })}>✨ Fill this room</button>
            ) : (
              <button className="btn ghost" onClick={() => { setActive(r.id); setPanel(null); setShuffleOpen(true); }}>🎲 Shuffle it</button>
            )}
            <button className="btn ghost" onClick={() => { setActive(r.id); setPanel(null); }}>Go to room</button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ----------------------------------------------------------- challenge
interface Entry { id: string; projectId: string; name: string; title: string; snapshot: { rooms: Room[]; items: { uid: string; itemId: string; roomId: string; x: number; y: number; rot: number }[] }; votes: number; mine: boolean }
function ChallengePanel() {
  const week = isoWeek();
  const brief = briefFor(week);
  const c = useCollab();
  const applyPlan = useStore((s) => s.applyPlan);
  const setMode = useStore((s) => s.setMode);
  const toastMsg = useStore((s) => s.toastMsg);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const r = await fetch(`/api/challenges/${week}?voter=${c.voter}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setEntries(d.entries);
    } catch (e) {
      setErr(`Couldn't load entries (${(e as Error).message}).`);
      setEntries([]);
    }
  };
  useEffect(() => {
    void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const start = () => {
    c.reset();
    const id = `ch-${Date.now().toString(36)}`;
    applyPlan({
      rooms: [{ id, kind: brief.kind, name: brief.title, note: brief.note, openings: [...brief.open], poly: [{ x: 0, y: 0 }, { x: brief.w, y: 0 }, { x: brief.w, y: brief.h }, { x: 0, y: brief.h }] }],
      items: [],
    });
    setMode('furnish');
    useStore.getState().setPanel(null);
    toastMsg('Challenge room ready — fill it, shuffle it, make it yours, then enter it here.');
  };
  const enter = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (!c.cloud?.key) {
        const ok = await c.createCloud(brief.title);
        if (!ok) throw new Error(useCollab.getState().error ?? 'could not save');
      } else await c.save();
      const cl = useCollab.getState().cloud!;
      const r = await fetch(`/api/challenges/${week}/entries`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: cl.id, editKey: cl.key, name: c.author || 'Anonymous', voter: c.voter }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setEntries(d.entries);
      toastMsg('Entered! Share the challenge with friends so they can vote.');
    } catch (e) {
      setErr(`Couldn't enter: ${(e as Error).message}`);
    }
    setBusy(false);
  };
  const vote = async (entryId: string) => {
    const r = await fetch(`/api/challenges/${week}/vote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entryId, voter: c.voter }) });
    const d = await r.json();
    if (r.ok) setEntries(d.entries);
  };
  const next = BRIEFS[(BRIEFS.indexOf(brief) + 1) % BRIEFS.length];
  return (
    <div className="stack">
      <div className="brief">
        <div className="tiny muted">This week · {week}</div>
        <h3>{brief.title}</h3>
        <div className="muted">{brief.w} × {brief.h} m · {brief.note}</div>
      </div>
      <div className="variant-actions">
        <button className="btn ghost" onClick={start}>Start this challenge</button>
        <button className="btn primary" disabled={busy} onClick={enter}>{busy ? 'Entering…' : 'Enter my current plan'}</button>
      </div>
      <NameField />
      {err && <p className="error">{err}</p>}
      <h3>Entries {entries ? `(${entries.length})` : ''}</h3>
      {entries === null ? (
        <p className="muted">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="tiny muted">No entries yet this week — be the first.</p>
      ) : (
        <div className="vote-list">
          {entries.map((e, i) => (
            <div key={e.id} className={i === 0 && e.votes > 0 ? 'variant lead' : 'variant'}>
              <div className="variant-head">
                <b>{e.name}</b>
                <span className="muted tiny">{e.votes} vote{e.votes === 1 ? '' : 's'}{i === 0 && e.votes > 0 ? ' · leading' : ''}</span>
              </div>
              <PlanPreview rooms={e.snapshot.rooms} items={e.snapshot.items.map((it) => ({ ...it, colorIdx: 0 }))} height={110} />
              <div className="variant-actions">
                <button className={e.mine ? 'btn primary' : 'btn ghost'} onClick={() => vote(e.id)}>{e.mine ? '✓ Your vote' : '👍 Vote'}</button>
                <button className="btn ghost" onClick={() => c.open(e.projectId, null)}>Look round</button>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="tiny muted">One vote each per week. Next week: “{next.title}”.</p>
    </div>
  );
}

// ------------------------------------------------------------ what's new
function WhatsNewPanel() {
  return (
    <div className="stack">
      {NEWS.map((n) => (
        <article key={n.id} className="news">
          <div className="tiny muted">{n.date}</div>
          <h3>{n.title}</h3>
          <p>{n.body}</p>
        </article>
      ))}
    </div>
  );
}

// --------------------------------------------- comments on a selected item
export function ItemComments({ itemUid }: { itemUid: string }) {
  const c = useCollab();
  const setPanel = useStore((s) => s.setPanel);
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const mine = c.comments.filter((m) => m.itemUid === itemUid);
  if (!c.cloud) {
    return (
      <div className="comments">
        <button className="link tiny" onClick={() => setPanel('share')}>💬 Share this plan to comment with your partner</button>
      </div>
    );
  }
  return (
    <div className="comments">
      <h4>💬 Comments {mine.length ? `(${mine.length})` : ''}</h4>
      {mine.map((m) => (
        <div key={m.id} className="comment">
          <b>{m.author}</b> {m.text}
          {c.cloud?.key && <button className="link tiny" onClick={() => c.deleteComment(m.id)} aria-label="Delete comment">✕</button>}
        </div>
      ))}
      {c.cloud.key && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!text.trim()) return;
            if (!c.author) c.setAuthor('Me');
            try {
              await c.addComment(itemUid, text);
              setText('');
              setErr(null);
            } catch (x) {
              setErr((x as Error).message);
            }
          }}
        >
          <input value={text} maxLength={500} placeholder="Too big? Different colour?" onChange={(e) => setText(e.target.value)} aria-label="Add a comment" />
        </form>
      )}
      {err && <p className="error tiny">{err}</p>}
    </div>
  );
}

/** Banner for a view-only shared link. */
export function SharedBanner() {
  const cloud = useCollab((s) => s.cloud);
  const remix = useCollab((s) => s.remix);
  const error = useCollab((s) => s.error);
  if (!cloud || cloud.key) return null;
  return (
    <div className="shared-banner">
      <span>👀 You're looking at <b>{cloud.title}</b>, shared with you. Changes you make here aren't saved to it.</span>
      <button className="btn primary" onClick={() => remix()}>🔁 Remix this room</button>
      {error && <span className="error tiny">{error}</span>}
    </div>
  );
}
