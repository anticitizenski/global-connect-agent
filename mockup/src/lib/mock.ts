// Deterministic control over every scene for frame-by-frame QA and the presenter.
// Each screen registers the GSAP timeline of its current state; QA pauses it and seeks to any time.
import { createContext, useContext, useEffect, useRef } from 'react';
import { gsap, useGSAP } from './motion';
import { go, setPresenting, setDataMode } from './store';

/** false while a scene is not on screen yet (Proof sections): its timeline is built when it first shows. */
export const SceneGate = createContext(true);

let current: { id: string; tl: gsap.core.Timeline } | null = null;
let autoplay = true;
const listeners = new Set<() => void>();

export function register(id: string, tl: gsap.core.Timeline) {
  current = { id, tl };
  if (!autoplay) tl.pause(0);
  listeners.forEach((f) => f());
}

export function unregister(tl: gsap.core.Timeline) {
  if (current?.tl === tl) current = null;
}

export function currentTimeline() { return current?.tl ?? null; }

/**
 * Build a scene timeline inside a gsap context scoped to `scope`, rebuilt whenever deps change.
 * The builder gets a paused timeline; the hook registers it and plays it (unless QA froze playback).
 */
export function useScene(
  id: string,
  scope: React.RefObject<HTMLElement | null>,
  build: (tl: gsap.core.Timeline) => void | { from?: string; to?: string },
  deps: unknown[],
) {
  const tlRef = useRef<gsap.core.Timeline | null>(null);
  const on = useContext(SceneGate);
  useGSAP(() => {
    if (!scope.current || !on) return;
    const tl = gsap.timeline({ paused: true });
    const seg = build(tl);
    let ctl: gsap.core.Timeline = tl;
    if (seg && (seg.from || seg.to)) {
      // A state shows one segment of the full choreography: everything before it is already done.
      const from = seg.from ? tl.labels[seg.from] ?? 0 : 0;
      const to = seg.to ? tl.labels[seg.to] ?? tl.duration() : tl.duration();
      tl.progress(1).progress(0); // force render of all from-states once
      tl.seek(from, false);
      ctl = gsap.timeline({ paused: true }).add(tl.tweenFromTo(from, to, { ease: 'none' }));
    }
    tlRef.current = ctl;
    register(id, ctl);
    // Reduce Motion: show the finished state at once, no travel, no particles in flight
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reduced === '1';
    if (reduce && autoplay) ctl.progress(1);
    else if (autoplay) ctl.play(0);
    return () => { unregister(ctl); ctl.kill(); tl.kill(); };
  }, { scope, dependencies: [...deps, on], revertOnUpdate: true });
  return tlRef;
}

export function useTimelineListener(f: () => void) {
  useEffect(() => { listeners.add(f); return () => { listeners.delete(f); }; }, [f]);
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

declare global {
  interface Window { __mock: MockApi }
}

interface MockApi {
  go(screen: string, state?: string, arg?: string): Promise<{ id: string | null; duration: number }>;
  clear(): void;
  seek(t: number | { p: number }): Promise<number>;
  pause(): void;
  play(): void;
  finish(): Promise<void>;
  duration(): number;
  scene(): string | null;
  reduced(on: boolean): void;
  freeze(on: boolean): void;
  present(on: boolean): void;
  data(mode: 'sample' | 'live'): void;
}

window.__mock = {
  clear() { current = null; },
  async go(screen, state, arg) {
    go(screen as never, state, arg);
    await nextFrame();
    await nextFrame();
    return { id: current?.id ?? null, duration: current?.tl.duration() ?? 0 };
  },
  async seek(t) {
    const tl = current?.tl;
    if (!tl) return 0;
    tl.pause();
    const time = typeof t === 'number' ? t : tl.duration() * t.p;
    tl.seek(time, false);
    await nextFrame();
    return time;
  },
  pause() { current?.tl.pause(); },
  play() { current?.tl.play(); },
  async finish() { const tl = current?.tl; if (tl) { tl.pause(); tl.progress(1, false); } await nextFrame(); },
  duration() { return current?.tl.duration() ?? 0; },
  scene() { return current?.id ?? null; },
  reduced(on) { document.documentElement.dataset.reduced = on ? '1' : '0'; },
  /** freeze = new scenes start paused at 0 (for QA) */
  freeze(on) { autoplay = !on; document.documentElement.dataset.qa = on ? '1' : '0'; },
  present(on) { setPresenting(on); },
  data(mode) { setDataMode(mode); },
};
