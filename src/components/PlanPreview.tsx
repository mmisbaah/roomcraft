// A small top-down drawing of a plan — rooms and furniture footprints in their
// own colours. Used for Shuffle's alternatives, saved layouts and challenge
// entries, where a live 3D view per card would be far too heavy.
import type { PlacedItem, Room } from '../types';
import { ITEM_INDEX } from '../data/items';

interface Props {
  rooms: Room[];
  items: PlacedItem[];
  /** Draw only this room (and zoom to it). */
  roomId?: string;
  /** Item ids that are locked on the viewer's plan (drawn hatched). */
  locked?: Set<string>;
  height?: number;
}

export default function PlanPreview({ rooms, items, roomId, locked, height = 150 }: Props) {
  const shown = roomId ? rooms.filter((r) => r.id === roomId) : rooms;
  const pts = shown.flatMap((r) => r.poly);
  if (!pts.length) return <div className="plan-preview empty" style={{ height }} />;
  const minX = Math.min(...pts.map((p) => p.x)) - 0.3;
  const minY = Math.min(...pts.map((p) => p.y)) - 0.3;
  const w = Math.max(...pts.map((p) => p.x)) + 0.3 - minX;
  const h = Math.max(...pts.map((p) => p.y)) + 0.3 - minY;
  const its = items.filter((i) => !roomId || i.roomId === roomId);
  const order = (i: PlacedItem) => {
    const f = ITEM_INDEX.get(i.itemId);
    if (!f) return 9;
    return f.spec?.rug ? 0 : f.mount === 'floor' ? 1 : f.mount === 'surface' ? 2 : 3;
  };
  return (
    <svg className="plan-preview" viewBox={`${minX} ${minY} ${w} ${h}`} style={{ height }} role="img" aria-label="Plan preview">
      <defs>
        <pattern id="lockhatch" width="0.12" height="0.12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="0.06" height="0.12" fill="rgba(255,255,255,0.55)" />
        </pattern>
      </defs>
      {shown.map((r) => (
        <polygon key={r.id} points={r.poly.map((p) => `${p.x},${p.y}`).join(' ')} fill="#f7f6f2" stroke="#2f3646" strokeWidth={0.08} strokeLinejoin="round" />
      ))}
      {[...its].sort((a, b) => order(a) - order(b)).map((i) => {
        const f = ITEM_INDEX.get(i.itemId);
        if (!f || f.mount === 'ceiling' || f.mount === 'wall' || f.mount === 'surface') return null;
        const color = f.colors?.[i.colorIdx ?? 0] ?? f.color;
        return (
          <g key={i.uid} transform={`translate(${i.x} ${i.y}) rotate(${i.rot})`}>
            <rect x={-f.w / 2} y={-f.d / 2} width={f.w} height={f.d} rx={Math.min(0.06, f.d / 4)} fill={color} opacity={f.spec?.rug ? 0.45 : 0.95} stroke="rgba(0,0,0,0.25)" strokeWidth={0.02} />
            {locked?.has(f.id) && <rect x={-f.w / 2} y={-f.d / 2} width={f.w} height={f.d} fill="url(#lockhatch)" />}
          </g>
        );
      })}
    </svg>
  );
}
