// The on-screen view mover for the 3D view: a movement pad with a joystick to
// glide across the floor in any direction, plus rotate, zoom and recentre.
//
// Press and hold an arrow to keep moving; drag the centre knob to steer freely
// — the further you push it, the faster you go. Speed scales with how far the
// camera is from the floor, so a close-up view creeps and a wide one sweeps.
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';

/**
 * What the pad drives: the orbit camera, or the eye-level walkthrough camera.
 * `pan` moves sx metres to the screen's right and sf metres forward.
 */
export interface NavApi {
  pan: (sx: number, sf: number) => void;
  orbit: (radians: number) => void;
  zoom: (factor: number) => void;
  recenter: () => void;
  /** Metres per second at full stick. */
  speed: () => number;
}

interface Props {
  nav: NavApi;
  walking?: boolean;
}

const KNOB_RANGE = 30; // px the knob can travel from the middle

export default function ViewMover({ nav, walking }: Props) {
  // Current steering input: x = screen right, y = away from viewer, each -1..1.
  const steer = useRef({ x: 0, y: 0 });
  const spin = useRef(0); // -1 / 0 / 1
  const zoom = useRef(0); // -1 (in) / 0 / 1 (out)
  const raf = useRef<number | null>(null);
  const last = useRef(0);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const knobDrag = useRef<{ id: number; ox: number; oy: number } | null>(null);
  const navRef = useRef(nav);
  navRef.current = nav;

  const tick = (now: number) => {
    // Real elapsed time, so a slow device moves as far per second as a fast
    // one; a long stall is capped so the view doesn't leap.
    const dt = Math.min(0.25, Math.max(0, (now - (last.current || now)) / 1000));
    last.current = now;
    const n = navRef.current;
    const s = steer.current;
    const moving = s.x !== 0 || s.y !== 0 || spin.current !== 0 || zoom.current !== 0;
    if (moving) {
      const speed = n.speed();
      if (s.x || s.y) n.pan(s.x * speed * dt, s.y * speed * dt);
      if (spin.current) n.orbit(spin.current * 1.4 * dt);
      if (zoom.current) n.zoom(Math.pow(zoom.current > 0 ? 1.9 : 1 / 1.9, dt));
    }
    if (moving) raf.current = requestAnimationFrame(tick);
    else {
      raf.current = null;
      last.current = 0;
    }
  };
  const run = () => {
    if (raf.current == null) {
      // The clock starts at the press, so the first frame already moves.
      last.current = performance.now();
      raf.current = requestAnimationFrame(tick);
    }
  };
  useEffect(() => () => {
    if (raf.current != null) cancelAnimationFrame(raf.current);
  }, []);

  /**
   * Props for a press-and-hold button that sets one input while held. The
   * release is heard on the window, so letting go anywhere — or sliding off the
   * button first — stops the movement.
   */
  const hold = (start: () => void, stop: () => void) => ({
    onPointerDown: (e: RPointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      start();
      run();
      const end = () => {
        stop();
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        window.removeEventListener('blur', end);
      };
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      window.addEventListener('blur', end);
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  });
  const dir = (x: number, y: number) =>
    hold(
      () => (steer.current = { x, y }),
      () => (steer.current = { x: 0, y: 0 }),
    );
  // Keyboard activation (Enter/Space on a focused arrow) moves one step; a
  // pointer press is handled by the hold above (detail 0 = not from a pointer).
  const nudge = (x: number, y: number) => (e: React.MouseEvent) => {
    if (e.detail !== 0) return;
    navRef.current.pan(x * 0.5, y * 0.5);
  };

  const onKnobDown = (e: RPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    knobDrag.current = { id: e.pointerId, ox: e.clientX - knob.x, oy: e.clientY - knob.y };
  };
  const onKnobMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = knobDrag.current;
    if (!d || d.id !== e.pointerId) return;
    let x = e.clientX - d.ox;
    let y = e.clientY - d.oy;
    const len = Math.hypot(x, y);
    if (len > KNOB_RANGE) {
      x = (x / len) * KNOB_RANGE;
      y = (y / len) * KNOB_RANGE;
    }
    setKnob({ x, y });
    // Screen-down is towards the viewer, so up on the pad moves away.
    steer.current = { x: x / KNOB_RANGE, y: -y / KNOB_RANGE };
    run();
  };
  const onKnobUp = () => {
    knobDrag.current = null;
    setKnob({ x: 0, y: 0 });
    steer.current = { x: 0, y: 0 };
  };


  return (
    <div className="view-mover" aria-label="Move the 3D view">
      <div className="vm-pad">
        <button className="vm-arrow vm-n" aria-label="Move forward" title="Move forward (hold)" {...dir(0, 1)} onClick={nudge(0, 1)}>▲</button>
        <button className="vm-arrow vm-s" aria-label="Move back" title="Move back (hold)" {...dir(0, -1)} onClick={nudge(0, -1)}>▼</button>
        <button className="vm-arrow vm-w" aria-label="Move left" title="Move left (hold)" {...dir(-1, 0)} onClick={nudge(-1, 0)}>◀</button>
        <button className="vm-arrow vm-e" aria-label="Move right" title="Move right (hold)" {...dir(1, 0)} onClick={nudge(1, 0)}>▶</button>
        <button className="vm-arrow vm-ne" aria-label="Move forward right" {...dir(0.707, 0.707)} onClick={nudge(0.707, 0.707)}>◥</button>
        <button className="vm-arrow vm-nw" aria-label="Move forward left" {...dir(-0.707, 0.707)} onClick={nudge(-0.707, 0.707)}>◤</button>
        <button className="vm-arrow vm-se" aria-label="Move back right" {...dir(0.707, -0.707)} onClick={nudge(0.707, -0.707)}>◢</button>
        <button className="vm-arrow vm-sw" aria-label="Move back left" {...dir(-0.707, -0.707)} onClick={nudge(-0.707, -0.707)}>◣</button>
        <div
          className="vm-knob"
          role="slider"
          aria-label="Drag to move in any direction"
          title="Drag in any direction to move"
          style={{ transform: `translate(calc(-50% + ${knob.x}px), calc(-50% + ${knob.y}px))` }}
          onPointerDown={onKnobDown}
          onPointerMove={onKnobMove}
          onPointerUp={onKnobUp}
          onPointerCancel={onKnobUp}
        />
      </div>
      <div className="vm-side">
        <button aria-label={walking ? "Turn left" : "Rotate left"} title={walking ? "Turn left (hold)" : "Rotate left (hold)"} {...hold(() => (spin.current = -1), () => (spin.current = 0))}>⟲</button>
        <button aria-label={walking ? "Turn right" : "Rotate right"} title={walking ? "Turn right (hold)" : "Rotate right (hold)"} {...hold(() => (spin.current = 1), () => (spin.current = 0))}>⟳</button>
        <button aria-label={walking ? "Walk forward" : "Zoom in"} title={walking ? "Walk forward (hold)" : "Zoom in (hold)"} {...hold(() => (zoom.current = -1), () => (zoom.current = 0))}>＋</button>
        <button aria-label={walking ? "Walk back" : "Zoom out"} title={walking ? "Walk back (hold)" : "Zoom out (hold)"} {...hold(() => (zoom.current = 1), () => (zoom.current = 0))}>－</button>
        <button aria-label={walking ? "Back to the start" : "Recentre on the plan"} title={walking ? "Back to where the walk started" : "Recentre on the plan"} onClick={() => navRef.current.recenter()}>⌖</button>
      </div>
    </div>
  );
}
