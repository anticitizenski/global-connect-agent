import gsap from 'gsap';
import { CustomEase } from 'gsap/CustomEase';
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin';
import { Flip } from 'gsap/Flip';
import { SplitText } from 'gsap/SplitText';
import { MotionPathPlugin } from 'gsap/MotionPathPlugin';
import { useGSAP } from '@gsap/react';

gsap.registerPlugin(CustomEase, DrawSVGPlugin, Flip, SplitText, MotionPathPlugin, useGSAP);

// Tahtasi motion: one curve (--ease-out), two durations (120 ms acknowledge, 180 ms arrive).
// Things arrive quickly and settle; nothing takes the scenic route. The older names all point at the one curve.
CustomEase.create('out', '0.22,0.61,0.36,1');
CustomEase.create('move', '0.22,0.61,0.36,1');
CustomEase.create('soft', '0.22,0.61,0.36,1');
CustomEase.create('land', '0.22,0.61,0.36,1');

gsap.defaults({ ease: 'out', duration: 0.18 });
// Deterministic frame pacing on the projector: no catch-up jumps after a stall.
gsap.ticker.lagSmoothing(0);

export const D = {
  micro: 0.12,
  small: 0.18,
  medium: 0.18,
  large: 0.36,
  hero: 0.6,
  stagger: 0.03,
} as const;

/** The one entrance used everywhere (Tahtasi rise-in): 4 px up + fade, 180 ms, 30 ms between neighbours. */
export function rise(tl: gsap.core.Timeline, targets: gsap.TweenTarget, at: gsap.Position = '>', opts: gsap.TweenVars = {}) {
  return tl.fromTo(targets, { y: 4, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: D.medium, stagger: D.stagger, ease: 'out', ...opts }, at);
}

/** A colour token resolved to its value, for GSAP colour tweens (GSAP cannot interpolate var()). Follows the palette. */
export function token(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Count a number up inside an element, formatted, tabular. */
export function count(tl: gsap.core.Timeline, el: Element | null, to: number, at: gsap.Position, opts: { from?: number; digits?: number; duration?: number; suffix?: string; prefix?: string; group?: boolean } = {}) {
  if (!el) return tl;
  const o = { v: opts.from ?? 0 };
  const fmt = (v: number) => {
    const n = opts.digits ? v.toFixed(opts.digits) : Math.round(v).toString();
    const g = opts.group ? Number(n).toLocaleString('en-US', { minimumFractionDigits: opts.digits ?? 0, maximumFractionDigits: opts.digits ?? 0 }) : n;
    return `${opts.prefix ?? ''}${g}${opts.suffix ?? ''}`;
  };
  el.textContent = fmt(o.v);
  return tl.to(o, { v: to, duration: opts.duration ?? 0.8, ease: 'out', onUpdate: () => { el.textContent = fmt(o.v); } }, at);
}

export { gsap, Flip, SplitText, useGSAP };
