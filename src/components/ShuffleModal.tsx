// 🎲 Shuffle: three alternative layouts for the active room, side by side, in a
// chosen style. Keep one, or shuffle again. On the free plan the third card is
// a "Pro look" drawn from the whole catalogue: it shows what the room could be,
// with an unlock button rather than an apply button.
import { useEffect, useState } from 'react';
import { selectActiveRoom, useStore } from '../store';
import { ITEM_INDEX } from '../data/items';
import { STYLE_PRESETS } from '../data/styles';
import { roomTitle } from '../logic/placement';
import { tierUnlocked, type PlacedItem, type Tier } from '../types';
import PlanPreview from './PlanPreview';
import { useCollab } from '../lib/collab';

interface Variant {
  items: PlacedItem[];
  tier: Tier;
  locked: Set<string>;
}

export default function ShuffleModal() {
  const open = useStore((s) => s.shuffleOpen);
  const setOpen = useStore((s) => s.setShuffleOpen);
  const room = useStore(selectActiveRoom);
  const rooms = useStore((s) => s.rooms);
  const tier = useStore((s) => s.tier);
  const setUpgradeOpen = useStore((s) => s.setUpgradeOpen);
  const [style, setStyle] = useState('any');
  const [variants, setVariants] = useState<Variant[]>([]);
  const [saved, setSaved] = useState<number | null>(null);
  const cloud = useCollab((s) => s.cloud);
  const saveLayout = useCollab((s) => s.saveLayout);

  const generate = (styleId = style) => {
    const st = useStore.getState();
    const r = selectActiveRoom(st);
    if (!r) return;
    const before = st.items;
    const out: Variant[] = [];
    // A layout's fingerprint: what stands where, roughly. Shuffle keeps trying
    // until each card differs from the ones before it.
    const sig = (its: PlacedItem[]) =>
      its
        .filter((i) => i.roomId === r.id)
        .map((i) => `${i.itemId}@${Math.round(i.x * 2)},${Math.round(i.y * 2)},${i.rot}`)
        .sort()
        .join('|');
    const seen = new Set<string>();
    for (let k = 0; k < 3; k++) {
      const proLook = k === 2 && st.tier !== 'max';
      const t: Tier = proLook ? 'max' : st.tier;
      let items: PlacedItem[] = before;
      for (let attempt = 0; attempt < 6; attempt++) {
        useStore.setState({ items: before });
        st.aiFill({ roomId: r.id, style: styleId, tier: t, quiet: true, variety: k === 0 && attempt === 0 ? 0.15 : 0.6 + attempt * 0.1 });
        items = useStore.getState().items;
        if (!seen.has(sig(items))) break;
      }
      seen.add(sig(items));
      const locked = new Set(
        items
          .filter((i) => i.roomId === r.id)
          .map((i) => ITEM_INDEX.get(i.itemId))
          .filter((f) => f && !tierUnlocked(f.tier, st.tier))
          .map((f) => f!.id),
      );
      out.push({ items, tier: t, locked });
    }
    // Nothing changes until a layout is kept.
    useStore.setState({ items: before });
    setVariants(out);
    setSaved(null);
  };

  useEffect(() => {
    if (open) generate();
    else setVariants([]);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !room) return null;
  const keep = (v: Variant) => {
    useStore.setState({ items: v.items, selected: null });
    useStore.getState().toastMsg('Layout applied — Shuffle again any time.');
    setOpen(false);
  };

  return (
    <div className="overlay" onClick={() => setOpen(false)}>
      <div className="modal shuffle" onClick={(e) => e.stopPropagation()}>
        <button className="modal-x" onClick={() => setOpen(false)} aria-label="Close">×</button>
        <h2>🎲 Shuffle {roomTitle(room)}</h2>
        <p className="muted center">Three fresh layouts for this room. Keep the one you like, or shuffle again.</p>
        <div className="style-chips" role="radiogroup" aria-label="Style">
          {STYLE_PRESETS.map((sp) => (
            <button
              key={sp.id}
              role="radio"
              aria-checked={style === sp.id}
              className={style === sp.id ? 'chip on' : 'chip'}
              onClick={() => {
                setStyle(sp.id);
                generate(sp.id);
              }}
            >
              {sp.emoji} {sp.label}
            </button>
          ))}
        </div>
        <div className="variants">
          {variants.map((v, k) => {
            const lockedCount = v.items.filter((i) => i.roomId === room.id && v.locked.has(i.itemId)).length;
            const count = v.items.filter((i) => i.roomId === room.id && ITEM_INDEX.get(i.itemId)?.mount === 'floor').length;
            const pro = lockedCount > 0;
            return (
              <div key={k} className={pro ? 'variant pro' : 'variant'}>
                <div className="variant-head">
                  <b>{pro ? '✨ Pro look' : `Layout ${k + 1}`}</b>
                  <span className="muted tiny">{count} pieces</span>
                </div>
                <PlanPreview rooms={rooms} items={v.items} roomId={room.id} locked={v.locked} />
                {pro ? (
                  <>
                    <p className="tiny muted">Uses {lockedCount} {tier === 'free' ? 'Pro/Max' : 'Max'} piece{lockedCount > 1 ? 's' : ''} (hatched).</p>
                    <button className="btn primary wide" onClick={() => setUpgradeOpen(true)}>🔓 Unlock this look</button>
                  </>
                ) : (
                  <div className="variant-actions">
                    <button className="btn primary" onClick={() => keep(v)}>Keep this</button>
                    {cloud?.key && (
                      <button
                        className="btn ghost"
                        title="Save for your partner to vote on"
                        onClick={async () => {
                          await saveLayout(`${roomTitle(room)} · ${STYLE_PRESETS.find((s) => s.id === style)?.label ?? ''} ${k + 1}`, room.id, v.items);
                          setSaved(k);
                        }}
                      >
                        {saved === k ? '✓ Saved' : '🗳 Save to vote'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="welcome-actions">
          <button className="btn ghost" onClick={() => generate()}>🔄 Shuffle again</button>
        </div>
      </div>
    </div>
  );
}
