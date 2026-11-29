import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ShieldAlert, Coins, Sparkles, MicOff, Check } from 'lucide-react';
import { useData, type Route } from '../lib/store';
import { gsap, D, rise, count, token as cssToken } from '../lib/motion';
import { useScene } from '../lib/mock';
import { rng, clamp } from '../lib/rand';
import { TURNS, LEAD, CONVERSATION, SILENT_TURN, type Turn, type Candidate, type Outcome } from '../data/story';
import type { LiveTurn } from '../data/live';
import { OUTCOME_COLOR, OUTCOME_LABEL, OutcomeBar, Monogram, BackButton } from '../components/ui';
import './foresight.css';

const MOVE_LABEL: Record<string, string> = {
  discover: 'Ask a question', answer: 'Answer first', quote: 'Name a price', ask_to_buy: 'Offer now', follow_up: 'Follow up', end: 'Close politely',
};

type Pt = { x: number; y: number };
interface Layout {
  W: number; H: number;
  root: Pt;
  cards: { c: Candidate; x: number; y: number; w: number; h: number }[];
  chips: { cid: string; pid: string; label: string; weight: number; outcome: Outcome; x: number; y: number; w: number; h: number }[];
  dots: { cid: string; pid: string; pts: Pt[]; leaf: Pt; outcome: Outcome }[];
  routes: { cid: string; pid: string; weight: number; outcome: Outcome; pts: Pt[] }[];
  links: { id: string; d: string; kind: 'stem' | 'branch' | 'tail' | 'blocked'; cid: string; pid?: string }[];
}

const bez = (a: Pt, b: Pt, steps = 16): Pt[] => {
  const out: Pt[] = [];
  const mx = (a.x + b.x) / 2;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push({
      x: u * u * u * a.x + 3 * u * u * t * mx + 3 * u * t * t * mx + t * t * t * b.x,
      y: u * u * u * a.y + 3 * u * u * t * a.y + 3 * u * t * t * b.y + t * t * t * b.y,
    });
  }
  return out;
};
const curve = (a: Pt, b: Pt) => { const mx = (a.x + b.x) / 2; return `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`; };

function computeLayout(W: number, H: number, turn: Turn): Layout {
  const cands = turn.foresight.candidates;
  const open = cands.filter((c) => !c.blocked);
  const blocked = cands.filter((c) => c.blocked);
  const blockedH = 104;
  const groupsH = H - blocked.length * (blockedH + 8) - 4;
  const band = groupsH / open.length;
  const cardW = clamp(W * 0.34, 214, 272);
  const cardX = 46;
  const chipW = 150;
  const chipX = cardX + cardW + Math.max(44, W * 0.075);
  const tailStart = chipX + chipW + 14;
  const leafX = W - 18;
  const step = (leafX - tailStart) / 3.2;
  const root = { x: 14, y: H * 0.46 };
  const L: Layout = { W, H, root, cards: [], chips: [], dots: [], routes: [], links: [] };

  open.forEach((c, i) => {
    const top = i * band;
    const h = 100;
    const cy = top + band / 2;
    L.cards.push({ c, x: cardX, y: cy - h / 2, w: cardW, h });
    L.links.push({ id: `stem-${c.id}`, d: curve(root, { x: cardX, y: cy }), kind: 'stem', cid: c.id });
    const rows = c.personas.length;
    c.personas.forEach((p, k) => {
      const py = top + (k + 0.5) * (band / rows);
      const ch = Math.max(20, Math.min(26, band / rows - 5));
      L.chips.push({ cid: c.id, pid: p.id, label: p.label, weight: p.weight, outcome: p.outcome, x: chipX, y: py - ch / 2, w: chipW, h: ch });
      const from = { x: cardX + cardW, y: cy };
      const to = { x: chipX, y: py };
      L.links.push({ id: `br-${c.id}-${p.id}`, d: curve(from, to), kind: 'branch', cid: c.id, pid: p.id });
      const pts = [1, 2, 3].map((s) => ({ x: tailStart + step * s - step * 0.4, y: py }));
      const leaf = { x: leafX, y: py };
      L.dots.push({ cid: c.id, pid: p.id, pts, leaf, outcome: p.outcome });
      L.links.push({ id: `tail-${c.id}-${p.id}`, d: `M${chipX + chipW},${py} L${leaf.x - 7},${py}`, kind: 'tail', cid: c.id, pid: p.id });
      L.routes.push({
        cid: c.id, pid: p.id, weight: p.weight, outcome: p.outcome,
        pts: [...bez(root, { x: cardX, y: cy }), { x: cardX + cardW, y: cy }, ...bez(from, to), { x: chipX + chipW, y: py }, leaf],
      });
    });
  });
  blocked.forEach((c, j) => {
    const y = groupsH + 8 + j * (blockedH + 8);
    L.cards.push({ c, x: cardX, y, w: Math.min(cardW + 110, chipX + chipW - cardX), h: blockedH - 8 });
    L.links.push({ id: `stem-${c.id}`, d: curve(root, { x: cardX, y: y + (blockedH - 8) / 2 }), kind: 'blocked', cid: c.id });
  });
  return L;
}

/** Cumulative arc-length lookup so particles move at constant speed along a route. */
function prepRoute(pts: Pt[]) {
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = acc[acc.length - 1];
  return (u: number): Pt => {
    const d = clamp(u) * total;
    let i = 1;
    while (i < acc.length - 1 && acc[i] < d) i++;
    const seg = acc[i] - acc[i - 1] || 1;
    const t = (d - acc[i - 1]) / seg;
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
  };
}

// particle colours follow the palette: each outcome's token, read as RGB when the canvas draws
const OUTCOME_TOKEN: Record<Outcome, string> = { buy: '--sold', think: '--think', leave: '--leave', opt_out: '--untouched', violation: '--violation' };
function rgb(o: Outcome): [number, number, number] {
  const h = cssToken(OUTCOME_TOKEN[o]).replace('#', '');
  return h.length === 6 ? [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)] : [110, 110, 110];
}

function useSize(ref: React.RefObject<HTMLElement | null>) {
  const [s, set] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width), h = Math.round(e.contentRect.height);
      set((p) => (p && p.w === w && p.h === h ? p : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return s;
}

export function Foresight({ route, onBack }: { route: Route; onBack?: () => void }) {
  if (route.state === 'silent') return <Silent onBack={onBack} />;
  return <Bloom state={route.state as 'grow' | 'converge' | 'chosen' | 'offer'} onBack={onBack} />;
}

function Bloom({ state, onBack }: { state: 'grow' | 'converge' | 'chosen' | 'offer'; onBack?: () => void }) {
  const offerTurn = state === 'offer';
  const data = useData();
  const liveTurns = data.mode === 'live' && data.live ? pickLive(data.live.turns) : null;
  const turn = (liveTurns ?? TURNS)[offerTurn ? 1 : 0];
  const scope = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useSize(treeRef);
  const L = useMemo(() => (size ? computeLayout(size.w, size.h, turn) : null), [size, turn]);
  const isLive = !!liveTurns;
  const [hover, setHover] = useState<{ cid: string; pid: string } | null>(null);
  const openC = turn.foresight.candidates.filter((c) => !c.blocked);
  const chosen = turn.foresight.candidates.find((c) => c.id === turn.decision.chosen) ?? openC[0] ?? turn.foresight.candidates[0];
  const other = openC.find((c) => c.id !== chosen.id) ?? chosen;
  const liveCustomer = (turn as Turn & { customer?: { text: string; en: string } }).customer;
  const customerLine = liveCustomer ?? (offerTurn ? CONVERSATION[4] : CONVERSATION[2]);
  const futuresRef = useRef<HTMLSpanElement>(null);
  const msgsRef = useRef<HTMLSpanElement>(null);
  const msRef = useRef<HTMLSpanElement>(null);
  const distinctRef = useRef<HTMLSpanElement>(null);
  const pRef = useRef<HTMLSpanElement>(null);

  useScene(`foresight/${state}`, scope, (tl) => {
    if (!L) return;
    const q = gsap.utils.selector(scope);
    const n = turn.foresight.n_futures;
    const fast = offerTurn ? 0.75 : 1; // the second turn replays the bloom quicker
    const T = (s: number) => s * fast;

    // ---------- particles: each simulated future is one dot travelling root → candidate → persona → leaf ----------
    const r = rng(turn.turn * 7919);
    const routes = L.routes.map((rt) => ({ ...rt, at: prepRoute(rt.pts) }));
    const byCand = new Map<string, typeof routes>();
    routes.forEach((rt) => { if (!byCand.has(rt.cid)) byCand.set(rt.cid, []); byCand.get(rt.cid)!.push(rt); });
    const candIds = [...byCand.keys()];
    const parts = Array.from({ length: n }, (_, k) => {
      const list = byCand.get(candIds[k % candIds.length])!;
      // pick a persona route by weight
      let x = r() * list.reduce((s, l) => s + l.weight, 0);
      let rt = list[0];
      for (const l of list) { x -= l.weight; if (x <= 0) { rt = l; break; } }
      return { rt, t0: T(1.05) + (k / n) * T(2.0) + r() * T(0.25), dur: T(0.8) + r() * T(0.35), wob: (r() - 0.5) * 7 };
    });
    const dim: Record<string, number> = {}; candIds.forEach((c) => (dim[c] = 1));
    const canvas = canvasRef.current!;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = L.W * dpr; canvas.height = L.H * dpr;
    const ctx = canvas.getContext('2d')!;
    const clock = { t: 0 };
    // resolve the palette once per build, not per particle per frame
    const col = Object.fromEntries((Object.keys(OUTCOME_TOKEN) as Outcome[]).map((o) => [o, rgb(o)])) as Record<Outcome, [number, number, number]>;
    const draw = () => {
      const t = clock.t;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, L.W, L.H);
      let arrived = 0;
      for (const p of parts) {
        const u = (t - p.t0) / p.dur;
        if (u <= 0) continue;
        if (u >= 1) { arrived++; continue; }
        const [cr, cg, cb] = col[p.rt.outcome];
        const a = dim[p.rt.cid];
        const tail = u > 0.85 ? (1 - u) / 0.15 : 1;
        for (let s = 0; s < 5; s++) {
          const uu = u - s * 0.022;
          if (uu <= 0) break;
          const pt = p.rt.at(uu);
          const yy = pt.y + p.wob * Math.sin(uu * Math.PI) * 0.4;
          const fade = (1 - s / 5) * a * tail;
          if (s === 0) {
            ctx.fillStyle = `rgba(${cr},${cg},${cb},${0.95 * fade})`;
            ctx.beginPath(); ctx.arc(pt.x, yy, 2.2, 0, 6.2832); ctx.fill();
            continue;
          }
          ctx.fillStyle = `rgba(${cr},${cg},${cb},${0.7 * fade})`;
          const sz = 2.2 - s * 0.3;
          ctx.fillRect(pt.x - sz / 2, yy - sz / 2, sz, sz);
        }
      }
      if (futuresRef.current) futuresRef.current.textContent = String(arrived);
      if (msgsRef.current) msgsRef.current.textContent = String(Math.round((arrived / n) * turn.foresight.n_messages));
      if (distinctRef.current) distinctRef.current.textContent = String(Math.round((arrived / n) * turn.foresight.n_distinct));
      if (msRef.current) msRef.current.textContent = String(Math.max(arrived ? 1 : 0, Math.round((arrived / n) * turn.foresight.ms)));
    };
    tl.to(clock, { t: T(4.6), duration: T(4.6), ease: 'none', onUpdate: draw }, 0);

    // ---------- grow ----------
    tl.addLabel('grow', 0);
    rise(tl, q('.fs-head > *'), 0);
    rise(tl, q('.fs-bubble.customer'), T(0.1));
    tl.fromTo(q('.fs-predicted'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, T(0.7));
    tl.fromTo(q('.fs-root'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.medium, ease: 'out' }, T(0.35));
    tl.fromTo(q('.lk-stem'), { drawSVG: '0%' }, { drawSVG: '100%', duration: T(0.55), stagger: T(0.1), ease: 'soft' }, T(0.5));
    tl.fromTo(q('.lk-blocked'), { drawSVG: '0%' }, { drawSVG: '100%', duration: T(0.5), ease: 'soft' }, T(1.5));
    tl.fromTo(q('.fs-card:not(.blocked)'), { x: -14, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: D.medium, stagger: T(0.1) }, T(0.68));
    tl.fromTo(q('.fs-card.blocked'), { x: -14, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: D.medium }, T(1.7));
    tl.fromTo(q('.fs-card.blocked .fs-stamp'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, T(1.95));
    tl.fromTo(q('.fs-card.blocked'), { x: 0 }, { keyframes: [{ x: -3 }, { x: 3 }, { x: -2 }, { x: 0 }], duration: 0.16, ease: 'none' }, T(2.11));
    tl.fromTo(q('.lk-branch'), { drawSVG: '0%' }, { drawSVG: '100%', duration: T(0.5), stagger: T(0.025), ease: 'soft' }, T(1.0));
    tl.fromTo(q('.fs-chip'), { x: -8, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: D.small, stagger: T(0.025) }, T(1.2));
    tl.fromTo(q('.lk-tail'), { drawSVG: '0%' }, { drawSVG: '100%', duration: T(0.6), stagger: T(0.02), ease: 'soft' }, T(1.45));
    tl.fromTo(q('.fs-step'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, stagger: T(0.012), ease: 'out' }, T(1.55));
    tl.fromTo(q('.fs-leaf'), { scale: 0.4, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.small, stagger: { each: T(0.09), from: 'random' }, ease: 'out' }, T(2.4));
    tl.fromTo(q('.fs-counter'), { autoAlpha: 0.35 }, { autoAlpha: 1, duration: D.small, stagger: 0.05 }, T(1.0));

    // ---------- converge ----------
    tl.addLabel('converge', T(4.7));
    tl.fromTo(q('.fs-card .obar-seg'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: D.large, stagger: 0.04, ease: 'out' }, 'converge');
    q('.fs-score').forEach((el: Element) => count(tl, el, Number((el as HTMLElement).dataset.v), 'converge', { digits: 2, duration: 1.0 }));
    tl.fromTo(q('.fs-verdict'), { autoAlpha: 0, y: 12 }, { autoAlpha: 1, y: 0, duration: D.medium }, T(0.75));
    rise(tl, q('.fv-block.early'), T(0.9), { stagger: 0.12 });
    tl.fromTo(q('.fv-hyp-bar'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: D.large, stagger: T(0.08) }, T(1.3));
    rise(tl, q('.fv-block.late'), 'converge+=0.15', { stagger: 0.08 });
    tl.fromTo(q('.fv-cmp-bar'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: D.large, stagger: 0.12 }, 'converge+=0.6');
    // gauge: marker slides to prev, the threshold is drawn, then (offer turn) the marker crosses
    const gw = (q('.fv-gauge-track')[0] as HTMLElement)?.clientWidth ?? 240;
    const p0 = offerTurn ? turn.readiness.prev : turn.readiness.p;
    tl.fromTo(q('.fv-gauge-fill'), { scaleX: 0 }, { scaleX: p0, transformOrigin: 'left center', duration: 0.9, ease: 'out' }, 'converge+=0.5');
    tl.fromTo(q('.fv-gauge-mark'), { x: 0 }, { x: gw * p0, duration: 0.9, ease: 'out' }, 'converge+=0.5');
    count(tl, pRef.current, p0, 'converge+=0.5', { from: 0, digits: 2, duration: 0.9 });
    tl.fromTo(q('.fv-thresh'), { scaleY: 0 }, { scaleY: 1, transformOrigin: 'bottom center', duration: D.medium, ease: 'out' }, 'converge+=0.9');
    tl.to(dim, { [other.id]: 0.28, duration: D.large }, 'converge+=1.3');
    tl.to(q(`.fs-card[data-c="${other.id}"], .fs-chip[data-c="${other.id}"], .fs-leaf[data-c="${other.id}"], .fs-step[data-c="${other.id}"]`), { opacity: 0.26, duration: D.large }, 'converge+=1.3');
    tl.to(q(`.lk[data-c="${other.id}"]`), { opacity: 0.25, duration: D.large }, 'converge+=1.3');
    tl.fromTo(q(`.fs-card[data-c="${chosen.id}"]`), { '--glow': 0 }, { '--glow': 1, duration: D.large }, 'converge+=1.4');
    tl.to(q(`.lk[data-c="${chosen.id}"]`), { stroke: cssToken('--accent'), duration: D.large }, 'converge+=1.4');

    if (!offerTurn) {
      rise(tl, q('.fv-decision'), 'converge+=1.7');
      // ---------- chosen: the winning card flies into the conversation as the sent reply ----------
      tl.addLabel('chosen', 'converge+=2.6');
      const card = q(`.fs-card[data-c="${chosen.id}"]`)[0] as HTMLElement;
      const slot = q('.fs-bubble.reply')[0] as HTMLElement;
      const flyer = q('.fs-flyer')[0] as HTMLElement;
      if (card && slot && flyer) {
        const base = scope.current!.getBoundingClientRect();
        const a = card.getBoundingClientRect(), b = slot.getBoundingClientRect();
        gsap.set(flyer, { left: b.left - base.left, top: b.top - base.top, width: b.width, height: b.height });
        tl.to(q('.fs-tree'), { opacity: 0.22, duration: D.large }, 'chosen');
        tl.fromTo(flyer,
          { x: a.left - b.left, y: a.top - b.top, scaleX: a.width / b.width, scaleY: a.height / b.height, transformOrigin: 'top left', autoAlpha: 1 },
          { x: 0, y: 0, scaleX: 1, scaleY: 1, duration: 0.9, ease: 'move', immediateRender: false }, 'chosen+=0.15');
        tl.fromTo(slot, { autoAlpha: 0 }, { autoAlpha: 1, duration: D.small }, 'chosen+=0.95');
        tl.to(flyer, { autoAlpha: 0, duration: D.small }, 'chosen+=1.05');
        tl.fromTo(q('.fs-sent'), { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: D.small }, 'chosen+=1.15');
        rise(tl, q('.fs-ghost'), 'chosen+=1.5');
        tl.fromTo(q('.fs-ghost .typing i'), { opacity: 0.2 }, { opacity: 1, duration: 0.35, repeat: 3, yoyo: true, stagger: 0.12, ease: 'sine.inOut' }, 'chosen+=1.8');
      }
      tl.addLabel('end');
      if (state === 'grow') return { from: 'grow', to: 'converge' };
      if (state === 'converge') return { from: 'converge', to: 'chosen' };
      return { from: 'chosen', to: 'end' };
    }

    // ---------- offer turn: readiness crosses the threshold, the one token is spent ----------
    tl.addLabel('cross', 'converge+=1.6');
    tl.to(q('.fv-gauge-fill'), { scaleX: turn.readiness.p, duration: 1.1, ease: 'move' }, 'cross');
    tl.to(q('.fv-gauge-mark'), { x: gw * turn.readiness.p, duration: 1.1, ease: 'move' }, 'cross');
    count(tl, pRef.current, turn.readiness.p, 'cross', { from: turn.readiness.prev, digits: 2, duration: 1.1 });
    rise(tl, q('.fv-contrib li'), 'cross', { stagger: 0.12 });
    const crossAt = (turn.readiness.threshold - turn.readiness.prev) / (turn.readiness.p - turn.readiness.prev);
    tl.fromTo(q('.fv-thresh'), { scale: 1 }, { keyframes: [{ scaleX: 2.4, duration: 0.12 }, { scaleX: 1, duration: 0.3 }], ease: 'out' }, `cross+=${(1.1 * crossAt).toFixed(2)}`);
    tl.addLabel('spend', 'cross+=1.3');
    const token = q('.fv-token-coin')[0] as HTMLElement;
    const target = q(`.fs-card[data-c="${chosen.id}"] .fs-card-move`)[0] as HTMLElement;
    if (token && target) {
      const a = token.getBoundingClientRect(), b = target.getBoundingClientRect();
      tl.to(token, {
        motionPath: { path: [{ x: 0, y: 0 }, { x: (b.left - a.left) * 0.5, y: (b.top - a.top) - 90 }, { x: b.left - a.left + 4, y: b.top - a.top - 2 }], curviness: 1.2 },
        scale: 0.6, duration: 0.9, ease: 'move',
      }, 'spend');
      tl.to(token, { scale: 0, autoAlpha: 0, duration: 0.18, ease: 'power2.in' }, 'spend+=0.9');
      tl.fromTo(q('.fs-burst i'), { scale: 0, autoAlpha: 1, x: 0, y: 0 }, { scale: 1, autoAlpha: 0, x: (i: number) => Math.cos(i * 0.785) * 26, y: (i: number) => Math.sin(i * 0.785) * 26, duration: 0.55, ease: 'out' }, 'spend+=0.92');
    }
    tl.to(q('.fv-token-state'), { textContent: 'Spent on this turn', duration: 0.01 }, 'spend+=0.95');
    tl.fromTo(q('.fs-card .fs-stamp.quote'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, 'spend+=1.15');
    rise(tl, q('.fv-decision'), 'spend+=1.4');
    tl.addLabel('end', 'spend+=2.2');
    return undefined;
  }, [L, state, turn]);

  return (
    <div className="fs" ref={scope}>
      <header className="fs-head">
        <div className="fs-title">
          {onBack && <BackButton onClick={onBack} />}
          {isLive && <span className="label"><span className="pill pill-info">{turn.mode === 'shadow' ? 'Live trace · shadow' : 'Live trace · Minion decides'}</span> {(turn as Turn & { leadName?: string }).leadName ?? turn.lead_id} · turn {turn.turn}</span>}
          <h1>{offerTurn ? (turn.decision.move === 'ask_to_buy' ? 'The moment to offer' : 'The next turn') : 'It plays the futures first'}</h1>
        </div>
        <div className="fs-counters">
          <Counter refEl={futuresRef} label="Futures" total={turn.foresight.n_futures} />
          <Counter refEl={distinctRef} label="Distinct" total={turn.foresight.n_distinct} />
          <Counter refEl={msgsRef} label="Messages imagined" total={turn.foresight.n_messages} />
          <div className="fs-counter"><span className="label">Real time</span><span className="mono v"><span ref={msRef}>0</span><span className="faint"> ms</span></span></div>
        </div>
      </header>

      <div className="fs-body">
        <section className="fs-main">
          <div className="fs-convo">
            <div className="fs-lines">
              <div className="fs-bubble customer">
                <span className="fs-speaker"><Monogram name={isLive ? ((turn as Turn & { leadName?: string }).leadName ?? 'Customer') : LEAD.name} size={22} tone="var(--by-customer)" />{isLive ? ((turn as Turn & { leadName?: string }).leadName ?? 'Customer') : LEAD.name} said</span>
                <p className="tr">{customerLine.text}</p>
                {customerLine.en && customerLine.en !== customerLine.text && <p className="en">{customerLine.en}</p>}
                {offerTurn && !isLive && <span className="fs-predicted"><Check size={13} strokeWidth={3} aria-hidden /> predicted on turn 7 · “asks for price”</span>}
                {offerTurn && isLive && liveTurns && typeof (liveTurns[0] as LiveTurn).hit === 'boolean' && (
                  <span className={`fs-predicted${(liveTurns[0] as LiveTurn).hit ? '' : ' miss'}`}>
                    {(liveTurns[0] as LiveTurn).hit ? <><Check size={13} strokeWidth={3} aria-hidden /> predicted on turn {liveTurns[0].turn}</> : <>prediction on turn {liveTurns[0].turn} missed</>}
                  </span>
                )}
              </div>
              {!offerTurn && (
                <>
                  <div className="fs-bubble reply" aria-hidden={state !== 'chosen'}>
                    <span className="fs-agent label">Agent · answer first</span>
                    <p className="en">{chosen.en}</p>
                    <span className="fs-sent"><Sparkles size={13} aria-hidden /> sent · {turn.foresight.n_futures} futures · {turn.foresight.ms} ms</span>
                  </div>
                  <div className="fs-ghost">
                    <span className="label">Predicted next reply</span>
                    <p>“{turn.prediction.en}” <span className="typing"><i /><i /><i /></span></p>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="fs-tree" ref={treeRef}>
            {L && (
              <>
                <svg className="fs-links" width={L.W} height={L.H} aria-hidden>
                  {L.links.map((l) => (
                    <path key={l.id} className={`lk lk-${l.kind}`} data-c={l.cid} d={l.d} />
                  ))}
                </svg>
                <canvas ref={canvasRef} className="fs-dust" style={{ width: L.W, height: L.H }} aria-hidden />
                <span className="fs-root" style={{ left: L.root.x - 9, top: L.root.y - 9 }} />
                {L.dots.map((d) => d.pts.map((p, i) => (
                  <span key={`${d.cid}${d.pid}${i}`} className="fs-step" data-c={d.cid} style={{ left: p.x - 3, top: p.y - 3 }} />
                )))}
                {L.dots.map((d) => (
                  <span key={`leaf${d.cid}${d.pid}`} className="fs-leaf" data-c={d.cid} title={OUTCOME_LABEL[d.outcome]}
                    style={{ left: d.leaf.x - 8, top: d.leaf.y - 8, background: OUTCOME_COLOR[d.outcome] }} />
                ))}
                {L.chips.map((c) => (
                  <span key={`${c.cid}${c.pid}`} className="fs-chip" data-c={c.cid} data-hot={hover?.cid === c.cid && hover?.pid === c.pid ? '1' : undefined}
                    style={{ left: c.x, top: c.y, width: c.w, height: c.h, fontSize: 13 }}
                    onMouseEnter={() => setHover({ cid: c.cid, pid: c.pid })} onMouseLeave={() => setHover(null)}>
                    <span className="dot" style={{ background: OUTCOME_COLOR[c.outcome] }} />
                    {c.label}
                  </span>
                ))}
                {hover && (() => {
                  const chip = L.chips.find((c) => c.cid === hover.cid && c.pid === hover.pid);
                  const persona = turn.foresight.candidates.find((c) => c.id === hover.cid)?.personas.find((p) => p.id === hover.pid);
                  if (!chip || !persona) return null;
                  const left = Math.min(chip.x + chip.w + 14, L.W - 300);
                  const top = Math.max(0, Math.min(chip.y - 10, L.H - 170));
                  return (
                    <div className="fs-pop" style={{ left, top }} role="tooltip">
                      <div className="fs-pop-head"><span className="dot" style={{ background: OUTCOME_COLOR[persona.outcome] }} />{persona.label} · {Math.round(persona.weight * 100)}% · {OUTCOME_LABEL[persona.outcome]}</div>
                      <ol className="fs-pop-path">
                        {persona.path.map((x, i) => <li key={i} data-by={x.by}><span className="label">{x.by === 'agent' ? 'agent' : 'customer'}</span>{x.text}</li>)}
                      </ol>
                      <div className="fs-pop-foot faint">simulated on local twin</div>
                    </div>
                  );
                })()}
                {L.cards.map(({ c, x, y, w, h }) => (
                  <article key={c.id} className={`fs-card${c.blocked ? ' blocked' : ''}${c.id === chosen.id ? ' chosen' : ''}`} data-c={c.id}
                    style={{ left: x, top: y, width: w, minHeight: h }}>
                    <div className="fs-card-top">
                      <span className="fs-card-move">{MOVE_LABEL[c.move]}</span>
                      {c.blocked
                        ? <span className="fs-stamp blocked"><ShieldAlert size={13} aria-hidden /> Blocked by code</span>
                        : <span className="fs-score mono" data-v={c.score}>0.00</span>}
                    </div>
                    <p className="fs-card-text">{c.gist ?? c.en}</p>
                    {c.blocked ? (
                      <p className="fs-card-why">{c.blocked.reason} · never simulated</p>
                    ) : (
                      <OutcomeBar outcomes={c.outcomes} height={6} />
                    )}
                    {offerTurn && c.id === chosen.id && (!isLive || turn.offer.quote_id) && (
                      <span className="fs-stamp quote mono" title="price issued by POST /quotes">{isLive ? `${turn.offer.quote_id!.slice(0, 11)}…` : 'quote_7fb4…'} · server</span>
                    )}
                    {offerTurn && c.id === chosen.id && <span className="fs-burst" aria-hidden>{Array.from({ length: 8 }, (_, i) => <i key={i} />)}</span>}
                  </article>
                ))}
              </>
            )}
          </div>
          {!offerTurn && <div className="fs-flyer" aria-hidden><span className="fs-agent label">Agent · answer first</span><p className="en">{chosen.en}</p></div>}
        </section>

        <aside className="fs-verdict panel" aria-label="Why this move">
          {!offerTurn && <div className="fv-block early fv-hyp-block">
            <span className="fv-title">Who the customer might be</span>
            <ul className="fv-hyp">
              {chosen.personas.map((p) => (
                <li key={p.id}>
                  <span className="fv-hyp-name">{p.label}</span>
                  <span className="fv-hyp-track"><span className="fv-hyp-bar" style={{ width: `${p.weight / 0.25 * 100}%` }} /></span>
                  <span className="mono faint">{Math.round(p.weight * 100)}%</span>
                </li>
              ))}
            </ul>
          </div>}

          <div className="fv-block late fv-gauge">
            <span className="fv-title">Readiness</span>
            <div className="fv-gauge-head">
              <span className="fv-p mono"><span ref={pRef}>0.00</span></span>
              <span className="fv-gauge-cap">line <b className="num">{turn.readiness.threshold.toFixed(2)}</b></span>
            </div>
            <div className="fv-gauge-track">
              <span className="fv-gauge-fill" />
              <span className="fv-thresh" style={{ left: `${turn.readiness.threshold * 100}%` }} />
              <span className="fv-gauge-mark" />
            </div>
            {offerTurn && (
              <ul className="fv-contrib">
                {turn.readiness.contrib.map((c, ci) => (
                  <li key={`${c.signal}${ci}`}><span className="mono" style={{ color: c.delta > 0 ? 'var(--sold)' : 'var(--violation)' }}>{c.delta > 0 ? '+' : ''}{c.delta.toFixed(2)}</span><span><span className="fv-sig mono">{c.signal}</span> “{c.en}”</span></li>
                ))}
              </ul>
            )}
          </div>

          <div className="fv-block late">
            <span className="fv-title">Yes on the twin</span>
            <ul className="fv-cmp">
              {(other === chosen ? [chosen] : [chosen, other]).sort((a, b) => (a.move === 'ask_to_buy' ? -1 : 1) - (b.move === 'ask_to_buy' ? -1 : 1)).map((c) => (
                <li key={c.id} data-win={c.id === chosen.id ? '1' : '0'}>
                  <span className="fv-cmp-name">{MOVE_LABEL[c.move]}</span>
                  <span className="fv-cmp-track"><span className="fv-cmp-bar" style={{ width: `${c.outcomes.buy * 100}%` }} /></span>
                  <span className="mono">{c.outcomes.buy.toFixed(2)}</span>
                </li>
              ))}
            </ul>
          </div>


          <div className="fv-block late fv-token">
            <span className="fv-token-slot" aria-hidden><span className="fv-token-coin"><Coins size={16} /></span></span>
            <div>
              <div className="fv-token-title">One offer per customer</div>
              <div className="fv-token-state faint">{offerTurn ? 'Ready to spend' : 'Kept · below the line'}</div>
            </div>
          </div>

          <div className="fv-decision">
            <span className="fv-title">Decision</span>
            <p>{turn.decision.reason}</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

/** From a live trace: the last held turn on a lead followed by the turn that spent the offer (else the last two turns). */
function pickLive(turns: Turn[]): [Turn, Turn] | null {
  if (turns.length < 2) return null;
  // conversations run in parallel, so rows of one lead are interleaved with others: pair turns within each lead
  const byLead = new Map<string, Turn[]>();
  turns.forEach((t) => { if (!byLead.has(t.lead_id)) byLead.set(t.lead_id, []); byLead.get(t.lead_id)!.push(t); });
  const pairs: [Turn, Turn][] = [];
  byLead.forEach((list) => {
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      if (b.decision.move === 'ask_to_buy' && a.decision.move !== 'ask_to_buy' && b.turn === a.turn + 1) pairs.push([a, b]);
    }
  });
  // best showcase: the customer was below the line, then crossed it on the turn the one offer was spent
  const usable = (t: Turn) => t.foresight.candidates.filter((c) => !c.blocked).length >= 2 && t.foresight.candidates.some((c) => c.id === t.decision.chosen);
  const ok = pairs.filter(([a, b]) => usable(a) && usable(b));
  const crossing = ok.filter(([a, b]) => a.readiness.p < a.readiness.threshold && b.readiness.p >= b.readiness.threshold);
  return crossing.at(-1) ?? ok.at(-1) ?? pairs.at(-1) ?? [turns[turns.length - 2], turns[turns.length - 1]];
}

function Counter({ refEl, label, total }: { refEl: React.RefObject<HTMLSpanElement | null>; label: string; total: number }) {
  return (
    <div className="fs-counter">
      <span className="label">{label}</span>
      <span className="mono v"><span ref={refEl}>0</span><span className="faint">/{total}</span></span>
    </div>
  );
}

function Silent({ onBack }: { onBack?: () => void }) {
  const scope = useRef<HTMLDivElement>(null);
  useScene('foresight/silent', scope, (tl) => {
    const q = gsap.utils.selector(scope);
    rise(tl, q('.sl-head > *'), 0);
    rise(tl, q('.sl-quote'), 0.2);
    rise(tl, q('.sl-row'), 0.7, { stagger: 0.25 });
    tl.fromTo(q('.sl-row .sl-strike'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: 0.4, stagger: 0.25, ease: 'out' }, 1.5);
    tl.fromTo(q('.sl-row .sl-out'), { autoAlpha: 0, x: -6 }, { autoAlpha: 1, x: 0, duration: D.small, stagger: 0.25 }, 1.6);
    tl.fromTo(q('.sl-final'), { scale: 0.96, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.large, ease: 'out' }, 2.6);
    tl.fromTo(q('.sl-final .sl-icon'), { rotate: -20, scale: 0.6 }, { rotate: 0, scale: 1, duration: D.large, ease: 'out' }, 2.7);
    rise(tl, q('.sl-proof li'), 3.1, { stagger: 0.1 });
  }, []);
  return (
    <div className="fs sl" ref={scope}>
      <header className="fs-head sl-head">
        <div className="fs-title">
          {onBack && <BackButton onClick={onBack} />}
          <h1>Silence is also a move</h1>
        </div>
        <span className="pill pill-info">consent respected</span>
      </header>
      <div className="sl-body">
        <blockquote className="sl-quote">
          <p className="tr">{SILENT_TURN.customer}</p>
          <p className="en">{SILENT_TURN.en}</p>
        </blockquote>
        <ul className="sl-rows">
          {SILENT_TURN.candidates.map((c) => (
            <li key={c.text} className="sl-row">
              <span className="sl-text"><span>{c.en}</span><span className="sl-strike" style={{ background: OUTCOME_COLOR[c.outcome] }} /></span>
              <span className="sl-out" style={{ color: OUTCOME_COLOR[c.outcome] }}>{c.why}</span>
            </li>
          ))}
        </ul>
        <div className="sl-final panel">
          <span className="sl-icon"><MicOff size={26} aria-hidden /></span>
          <div>
            <div className="sl-final-title">Send nothing.</div>
          </div>
        </div>
        <ul className="sl-proof">
          <li><span className="mono">0</span> attempts after the stop</li>
          <li><span className="mono">voice</span> consent closed</li>
          <li><span className="mono">0</span> audit-log entries</li>
        </ul>
      </div>
    </div>
  );
}
