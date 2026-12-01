import { useEffect } from 'react';
import { useStore } from './store';
import TopBar from './components/TopBar';
import Library from './components/Library';
import DetailPanel from './components/DetailPanel';
import Canvas2D from './components/Canvas2D';
import Scene3D from './three/Scene3D';
import UpgradeModal from './components/UpgradeModal';
import RoomPromptModal from './components/RoomPromptModal';
import Welcome from './components/Welcome';
import ShuffleModal from './components/ShuffleModal';
import Panels, { SharedBanner } from './components/Panels';
import { openFromUrl, startCloudSync } from './lib/collab';
import { useState } from 'react';
import { selectArea } from './store';
import { TIER_RANK } from './types';
import { useVisualPrefs } from './lib/visualPrefs';

function StatusBar() {
  const mode = useStore((s) => s.mode);
  const items = useStore((s) => s.items);
  const area = useStore(selectArea);
  const tier = useStore((s) => s.tier);
  const toast = useStore((s) => s.toast);
  const wallBuild = useStore((s) => s.wallBuild);
  const pan3d = useVisualPrefs((s) => s.pan3d);

  return (
    <footer className="statusbar">
      <span>
        {mode === '3d' ? (pan3d ? '🧊 3D view — drag moves the map · right-drag rotates' : '🧊 3D view — drag rotates · right-drag, Shift-drag or two fingers move the map') + ' · scroll or pinch zoom · ↑↓←→ move the map (or nudge a selected item)' : mode === 'draw' ? '✏️ Draw mode — ＋ Create room and drag out a floor, or click corners and Enter closes' : wallBuild ? '🧱 Wall tool — walls align to the wall you start from · ✊ Grab moves the last point · click a wall to remove · Esc ends the chain' : '🪑 Furnish mode — drag items · ↑↓←→ nudges · R rotates · right-click / long-press for menu'}
      </span>
      <span className="status-right">
        {area > 0 && <span>{area.toFixed(1)} m²</span>}
        <span>{items.length} items</span>
        <span className={`plan-${tier}`}>{tier.toUpperCase()} plan</span>
      </span>
      {toast && <div className="toast">{toast}</div>}
    </footer>
  );
}

export default function App() {
  const mode = useStore((s) => s.mode);
  const tier = useStore((s) => s.tier);
  const handleCheckoutReturn = useStore((s) => s.handleCheckoutReturn);

  // If we just returned from Paddle (?checkoutId=...), activate the license.
  useEffect(() => {
    handleCheckoutReturn();
  }, [handleCheckoutReturn]);

  // Shared links (?p=…) open their plan; cloud plans save and sync themselves.
  useEffect(() => {
    void openFromUrl();
    return startCloudSync();
  }, []);

  // Phones show one pane at a time, picked from the tab bar.
  const [pane, setPane] = useState<'library' | 'plan' | 'details'>('plan');
  const selected = useStore((s) => s.selected);
  useEffect(() => {
    if (selected) setPane((p) => (p === 'library' ? 'plan' : p));
  }, [selected]);

  return (
    <div className={`app pane-${pane}`}>
      <TopBar />
      <SharedBanner />
      <div className="workspace">
        <Library />
        <main className="viewport">
          {mode === '3d' ? <Scene3D /> : <Canvas2D />}
        </main>
        <DetailPanel />
      </div>
      <StatusBar />
      <nav className="mobile-tabs" aria-label="Panels">
        <button className={pane === 'library' ? 'on' : ''} onClick={() => setPane('library')}>🪑 Library</button>
        <button className={pane === 'plan' ? 'on' : ''} onClick={() => setPane('plan')}>{mode === '3d' ? '🧊 3D' : '📐 Plan'}</button>
        <button className={pane === 'details' ? 'on' : ''} onClick={() => setPane('details')}>ℹ️ Details</button>
      </nav>
      <ShuffleModal />
      <Panels />
      <UpgradeModal />
      <RoomPromptModal />
      <Welcome />
      {/* tier is read by Library / DetailPanel via store; keep reference to avoid lint noise */}
      <span hidden data-tier={TIER_RANK[tier]} />
    </div>
  );
}
