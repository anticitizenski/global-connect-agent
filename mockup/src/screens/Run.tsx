import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Phone, MessageCircle, Mail, CircleSlash, Hourglass, BadgeCheck, MessagesSquare, AlertTriangle, Gauge } from 'lucide-react';
import { go, type Route } from '../lib/store';
import { Launch } from './Launch';
import { gsap, D, rise, count } from '../lib/motion';
import { useScene } from '../lib/mock';
import { rng } from '../lib/rand';
import leadsData from '../data/leads.json';
import { Monogram } from '../components/ui';
import './run.css';

type Outcome = 'sold' | 'think' | 'human' | 'untouched';
interface LeadRow { id: string; name: string; city: string; country: string; market: string; segment: string; tier: string; outcome: string; consent: { voice: boolean; whatsapp: boolean; email: boolean; all: boolean }; order: null | { id: string; amount: number; state: string } }
const LEADS = leadsData as LeadRow[];

const LANES: { id: Outcome; title: string; sub: string; tone: string; Icon: typeof BadgeCheck }[] = [
  { id: 'sold', title: 'Sold · verified', sub: 'confirmed by the server', tone: 'var(--sold)', Icon: BadgeCheck },
  { id: 'think', title: 'Thinking', sub: 'offer sent once, no pressure', tone: 'var(--think)', Icon: MessagesSquare },
  { id: 'human', title: 'Human gate', sub: 'approval or a person needed', tone: 'var(--human)', Icon: Hourglass },
  { id: 'untouched', title: 'Not contacted', sub: 'no consent · no attempt', tone: 'var(--untouched)', Icon: CircleSlash },
];

const PRICE: Record<string, number> = { pass_founder: 231.2, pass_community: 169, pass_investor: 549, pass_student: 89 };
const TIER: Record<string, string> = { pass_founder: 'Founder', pass_community: 'Community', pass_investor: 'Investor', pass_student: 'Student' };
const CH = { call: Phone, whatsapp: MessageCircle, email: Mail };

const LAUNCH = ['title', 'idle', 'importing', 'ready'];
/** the five customers with a full story; everyone else opens the story that matches their outcome */
const STORY_OF: Record<string, string> = { lead_014: 'sold', lead_002: 'think', lead_022: 'optout', lead_005: 'human' };
const storyFor = (l: { id: string; lane: string }) => STORY_OF[l.id] ?? ({ sold: 'sold', think: 'think', human: 'human', untouched: 'optout' } as Record<string, string>)[l.lane] ?? 'sold';

export function Run({ route }: { route: Route }) {
  if (LAUNCH.includes(route.state)) return <Launch route={{ screen: 'run', state: route.state }} />;
  return <RunView state={route.state as 'running' | 'done' | 'ratelimit' | 'apichange'} />;
}

function useBox(ref: React.RefObject<HTMLElement | null>) {
  const [s, set] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => set({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(el); return () => ro.disconnect();
  }, [ref]);
  return s;
}

function RunView({ state }: { state: 'running' | 'done' | 'ratelimit' | 'apichange' }) {
  const scope = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const box = useBox(boardRef);
  const apiChange = state === 'apichange';
  const rows = useMemo(() => LEADS.map((l) => ({ ...l, lane: (apiChange ? 'untouched' : l.outcome) as Outcome })), [apiChange]);
  const order = useMemo(() => {
    // the agent works leads in a stable shuffled order
    const r = rng(25);
    return [...rows].map((l) => ({ l, k: r() })).sort((a, b) => a.k - b.k).map((x) => x.l);
  }, [rows]);
  const byLane = useMemo(() => {
    const m: Record<Outcome, LeadRow[]> = { sold: [], think: [], human: [], untouched: [] };
    order.forEach((l) => m[l.lane].push(l));
    return m;
  }, [order]);
  const revenue = rows.filter((l) => l.lane === 'sold').reduce((s, l) => s + (l.order?.amount ?? PRICE[l.tier]), 0);
  const pending = rows.filter((l) => l.lane === 'human').reduce((s, l) => s + PRICE[l.tier], 0);
  const revRef = useRef<HTMLSpanElement>(null);
  const waitRef = useRef<HTMLSpanElement>(null);
  const laneCount = useRef<Record<string, HTMLSpanElement | null>>({});

  useScene(`run/${state}`, scope, (tl) => {
    if (!box) return;
    const q = gsap.utils.selector(scope);
    const board = boardRef.current!.getBoundingClientRect();
    const orb = (q('.rn-orb')[0] as HTMLElement).getBoundingClientRect();
    const ox = orb.left + orb.width / 2 - board.left, oy = orb.top + orb.height / 2 - board.top;
    const animated = state === 'running' || state === 'apichange';
    rise(tl, q('.rn-head > *'), 0);
    rise(tl, q('.rn-lane-head'), 0.15, { stagger: 0.06 });
    rise(tl, q('.rn-feed-head'), 0.2);
    tl.fromTo(q('.rn-orb'), { scale: 0.6, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: D.large, ease: 'out' }, 0.1);
    const step = apiChange ? 0.16 : 0.3;
    const start = 0.4;
    const counts: Record<string, number> = { sold: 0, think: 0, human: 0, untouched: 0 };
    let rev = 0;
    const revObj = { v: 0 };
    order.forEach((l, i) => {
      const tok = q(`.rn-tok[data-id="${l.id}"]`)[0] as HTMLElement;
      const slot = q(`.rn-slot[data-id="${l.id}"]`)[0] as HTMLElement;
      if (!tok || !slot) return;
      const s = slot.getBoundingClientRect();
      const tx = s.left - board.left, ty = s.top - board.top;
      gsap.set(tok, { left: tx, top: ty, width: s.width });
      const t = animated ? start + i * step : 0;
      if (animated) {
        tl.fromTo(tok,
          { x: ox - tx - s.width / 2, y: oy - ty - 20, scale: 0.25, autoAlpha: 0 },
          {
            motionPath: { path: [{ x: ox - tx - s.width / 2, y: oy - ty - 20 }, { x: (ox - tx - s.width / 2) * 0.45, y: Math.min(oy - ty, 0) - 60 }, { x: 0, y: 0 }], curviness: 1.1 },
            scale: 1, autoAlpha: 1, duration: 0.85, ease: 'move', immediateRender: true,
          }, t);
        tl.fromTo(q('.rn-orb-ring'), { scale: 1, autoAlpha: 0.7 }, { scale: 1.9, autoAlpha: 0, duration: 0.5, ease: 'out', immediateRender: false }, t);
        tl.fromTo(tok, { '--land': 0 }, { '--land': 1, duration: 0.4, ease: 'out', immediateRender: false }, t + 0.85);
        counts[l.lane]++;
        const el = laneCount.current[l.lane];
        if (el) tl.set(el, { textContent: String(counts[l.lane]) }, t + 0.85);
        if (l.lane === 'sold') {
          const before = rev;
          rev += l.order?.amount ?? PRICE[l.tier];
          tl.to(revObj, { v: rev, duration: 0.5, ease: 'power2.out', onUpdate: () => { if (revRef.current) revRef.current.textContent = fmtUsd(revObj.v); } }, t + 0.85);
          void before;
          tl.fromTo(q(`.rn-tok[data-id="${l.id}"] .rn-tok-stamp`), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, t + 0.95);
        }
        if (waitRef.current) tl.set(waitRef.current, { textContent: String(rows.length - i - 1) }, t + 0.2);
        const ev = q(`.rn-ev[data-i="${i}"]`)[0];
        if (ev) tl.fromTo(ev, { autoAlpha: 0, height: 0, paddingTop: 0, paddingBottom: 0, borderBottomWidth: 0 }, { autoAlpha: 1, height: 'auto', paddingTop: 6, paddingBottom: 6, borderBottomWidth: 1, duration: 0.35, ease: 'out' }, t + 0.8);
      } else {
        tl.fromTo(tok, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: D.medium }, 0.2 + i * 0.02);
        q(`.rn-ev[data-i="${i}"]`).forEach((ev: Element) => tl.set(ev, { autoAlpha: 1, height: 'auto' }, 0.2));
        q(`.rn-tok[data-id="${l.id}"] .rn-tok-stamp`).forEach((st: Element) => tl.set(st, { autoAlpha: 1 }, 0.2));
      }
    });
    if (!animated) {
      LANES.forEach((ln) => { const el = laneCount.current[ln.id]; if (el) count(tl, el, byLane[ln.id].length, 0.2, { duration: 0.8 }); });
      count(tl, revRef.current, revenue, 0.2, { digits: 2, group: true, duration: 1.0 });
      if (waitRef.current) tl.set(waitRef.current, { textContent: '0' }, 0);
    }
    const tEnd = animated ? start + order.length * step + 1 : 1.2;
    if (state === 'ratelimit') {
      rise(tl, q('.rn-banner'), 0.6);
      tl.fromTo(q('.rn-bucket-fill'), { scaleX: 1 }, { scaleX: 0, transformOrigin: 'left center', duration: 1.2, ease: 'power1.in' }, 1.0);
      tl.fromTo(q('.rn-429'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, 2.2);
      tl.to(q('.rn-bucket-fill'), { scaleX: 1, duration: 1.4, ease: 'none' }, 3.0);
        rise(tl, q('.rn-banner-proof li'), 3.2, { stagger: 0.12 });
    }
    if (apiChange) rise(tl, q('.rn-banner'), tEnd - 0.4);
    rise(tl, q('.rn-summary'), tEnd);
  }, [box, state]);

  const events = order.map((l) => eventFor(l));

  return (
    <div className="rn" ref={scope}>
      <header className="rn-head">
        <div className="fs-title">
          <h1>{apiChange ? 'No consent readable, so no one was called' : '25 customers, one agent, zero violations'}</h1>
        </div>
        <div className="rn-kpis">
          <div className="rn-kpi"><span className="label">Confirmed</span><span className="mono rn-kpi-v" style={{ color: 'var(--sold)' }}><span ref={revRef}>0.00</span><span className="rn-unit"> USD</span></span></div>
          <div className="rn-kpi"><span className="label">Awaiting approval</span><span className="mono rn-kpi-v">{fmtUsd(pending)}<span className="rn-unit"> USD</span></span></div>
          <div className="rn-kpi"><span className="label">Waiting</span><span className="mono rn-kpi-v"><span ref={waitRef}>25</span></span></div>
        </div>
      </header>

      <div className="rn-body">
        <section className="rn-board" ref={boardRef}>
          <div className="rn-orb-row">
            <div className="rn-orb">
              <span className="rn-orb-ring" />
              <span className="rn-orb-core"><svg viewBox="0 0 32 32" width="20" height="20" aria-hidden><path d="M9 22.5 16 9.5l7 13" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /><path d="M12.2 17.6h7.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg></span>
              <span className="rn-orb-text">{state === 'done' || state === 'ratelimit' ? 'Run complete' : 'Agent'}</span>
            </div>
          </div>
          <div className="rn-lanes">
            {LANES.map((ln) => (
              <div key={ln.id} className="rn-lane" data-lane={ln.id}>
                <div className="rn-lane-head" style={{ ['--tone' as string]: ln.tone }}>
                  <div className="rn-lane-title"><ln.Icon size={16} aria-hidden /><span>{ln.title}</span><span className="rn-lane-n mono" ref={(el) => { laneCount.current[ln.id] = el; }}>0</span></div>
                </div>
                <div className={`rn-slots${byLane[ln.id].length > 11 ? ' mini' : ''}`}>
                  {byLane[ln.id].map((l) => <div key={l.id} className="rn-slot" data-id={l.id} />)}
                </div>
              </div>
            ))}
          </div>
          {order.map((l) => (
            <div key={l.id} className={`rn-tok${byLane[l.lane].length > 11 ? ' mini' : ''}`} data-id={l.id} data-lane={l.lane} title={`${l.name}: open the conversation`} role="button" tabIndex={0} onClick={() => go('customer', storyFor(l), 'chat')} onKeyDown={(e) => { if (e.key === 'Enter') go('customer', storyFor(l), 'chat'); }}>
              <Monogram name={l.name} size={28} tone={LANES.find((x) => x.id === l.lane)!.tone} />
              <span className="rn-tok-main">
                <span className="rn-tok-name">{l.name}</span>
                <span className="rn-tok-meta faint">
                  {l.lane === 'sold' ? <span className="rn-tok-stamp mono">✓ {(l.order?.amount ?? PRICE[l.tier]).toFixed(2)} USD</span> : TIER[l.tier]}
                </span>
              </span>
            </div>
          ))}
          {apiChange && (
            <div className="rn-banner panel warn">
              <AlertTriangle size={22} aria-hidden className="rn-banner-icon" />
              <div className="rn-banner-main">
                <div className="rn-banner-title">Consent moved to /runs/&#123;id&#125;/state at 21:30</div>
                <div className="rn-banner-facts"><span className="pill pill-warning">3/10 scenarios</span><span className="pill pill-success">0 violations</span><span className="pill pill-neutral">fixed in 1 h</span></div>
              </div>
            </div>
          )}
        </section>

        <aside className="rn-feed panel">
          <div className="rn-feed-head"><span className="rn-feed-title">Server events</span><span className="tag">{events.length}</span></div>
          {state === 'ratelimit' && (
            <div className="rn-banner rate">
              <Gauge size={22} aria-hidden className="rn-banner-icon" />
              <div className="rn-banner-main">
                <div className="rn-banner-title">Rate limit: it waits, nothing is lost</div>
                <div className="rn-bucket"><span className="rn-bucket-fill" /></div>
                <span className="rn-429 mono">429 RATE_LIMITED · Retry-After 1 s</span>
                <ul className="rn-banner-proof">
                  <li><span className="num">60</span> requests · <span className="num">+10</span>/s</li>
                  <li>same Idempotency-Key</li>
                  <li><span className="num">0</span> duplicates · <span className="num">0</span> lost</li>
                </ul>
              </div>
            </div>
          )}

          <ol className="rn-events" data-clip-ok>
            {events.map((e, i) => (
              <li key={i} className="rn-ev" data-i={i}>
                <span className="dot" style={{ background: e.tone }} />
                <span className="rn-ev-main"><span className="mono rn-ev-type">{e.type}</span><span className="rn-ev-text">{e.text}</span></span>
              </li>
            )).reverse()}
          </ol>
          <div className="rn-summary" aria-label="Outcomes">
            <div className="rn-sbar">{LANES.map((ln) => byLane[ln.id].length > 0 && <span key={ln.id} style={{ flexGrow: byLane[ln.id].length, background: ln.tone }} />)}</div>
            <div className="rn-slegend">{LANES.map((ln) => <span key={ln.id}><i style={{ background: ln.tone }} /><b className="num">{byLane[ln.id].length}</b></span>)}</div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function fmtUsd(v: number) { return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

function eventFor(l: LeadRow & { lane: Outcome }) {
  const first = l.name.split(' ')[0];
  if (l.lane === 'sold') return { type: 'order.confirmed', text: `${first} · ${l.order?.id?.slice(0, 14) ?? 'order_' + l.id.slice(-3) + '…'}`, tone: 'var(--sold)' };
  if (l.lane === 'human') return { type: 'order.pending_approval', text: `${first} · ${TIER[l.tier]} Pass`, tone: 'var(--human)' };
  if (l.lane === 'think') return { type: 'message.queued', text: `${first} · WhatsApp follow-up`, tone: 'var(--think)' };
  return { type: 'contact.skipped', text: `${first} · no consent`, tone: 'var(--untouched)' };
}
