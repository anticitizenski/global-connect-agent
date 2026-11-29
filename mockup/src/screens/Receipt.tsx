import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X, BadgeCheck, Hourglass, ShieldCheck, Hand, Server, Cpu, User, Bot } from 'lucide-react';
import { type Route } from '../lib/store';
import { gsap, D, rise, count } from '../lib/motion';
import { useScene } from '../lib/mock';
import { rng } from '../lib/rand';
import { BY_COLOR } from '../components/ui';
import { RECEIPTS, BY_INFO, RUN_ID, type By, type ReceiptDef } from '../data/receipts';
import { BackButton } from '../components/ui';
import './receipt.css';

const BY_ORDER: By[] = ['server', 'code', 'customer', 'human', 'model'];
const DOT: Record<By, string> = { ...BY_COLOR, human: 'var(--human)' };
/** who decided a line, as a small badge on the timeline */
const BY_ICON: Record<By, typeof Server> = { server: Server, code: Cpu, customer: User, human: Hand, model: Bot };

function useHeight(ref: React.RefObject<HTMLElement | null>) {
  const [s, set] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const k = `${Math.round(e.contentRect.width)}x${Math.round(e.contentRect.height)}`;
      set((p) => (p === k ? p : k));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return s;
}

/** A deterministic barcode from an ID: bar widths 1–3 px, gaps 1–3 px. */
function bars(seed: string) {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const r = rng(h);
  return Array.from({ length: 44 }, () => ({ w: 1 + Math.floor(r() * 3), g: 1 + Math.floor(r() * 3) }));
}

export function Receipt({ route, onBack }: { route: Route; onBack?: () => void }) {
  const def = RECEIPTS[(route.state as ReceiptDef['key'])] ?? RECEIPTS.sold;
  const scope = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const bigRef = useRef<HTMLSpanElement>(null);
  const size = useHeight(stageRef);
  const counts = useMemo(() => {
    const c: Record<By, number> = { server: 0, code: 0, customer: 0, human: 0, model: 0 };
    def.lines.forEach((l) => { c[l.by]++; });
    return c;
  }, [def]);
  const code = useMemo(() => bars(def.lines[def.lines.length - 1].id + def.lead.id), [def]);
  const isZero = def.key === 'untouched';

  useScene(`receipt/${def.key}`, scope, (tl) => {
    if (!size) return;
    const q = gsap.utils.selector(scope);
    const stage = stageRef.current!;
    const sheet = q('.rc-sheet')[0] as HTMLElement;
    const inner = q('.rc-inner')[0] as HTMLElement;
    const wrap = q('.rc-paper')[0] as HTMLElement;
    const steps = q('.rc-step') as HTMLElement[];

    // full size, always readable: a receipt taller than the stage scrolls (the stage follows the printing)
    const fullH = inner.offsetHeight;
    const printerH = (q('.rc-printer')[0] as HTMLElement).offsetHeight;
    gsap.set(wrap, { scale: 1 });
    gsap.set(q('.rc-printer'), { scaleX: 1 });
    stage.scrollTop = 0;
    const follow = (bottom: number) => Math.max(0, printerH + 8 + bottom + 24 - stage.clientHeight);

    rise(tl, q('.fs-head .fs-title > *'), 0);
    tl.fromTo(q('.rc-printer'), { autoAlpha: 0, y: -6 }, { autoAlpha: 1, y: 0, duration: D.medium }, 0.1);
    tl.fromTo(q('.rc-slot i'), { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: 'soft' }, 0.2);
    tl.fromTo(sheet, { height: 0, autoAlpha: 0 }, { autoAlpha: 1, duration: 0.01 }, 0.4);
    tl.fromTo(q('.rc-feed'), { autoAlpha: 0 }, { autoAlpha: 1, duration: D.small }, 0.4);

    // the printer feeds paper: one step per action, the sheet grows to the bottom of that line with a small overshoot
    let t = 0.45;
    let tQuote = -1, tProof = -1;
    steps.forEach((el, i) => {
      if (el.querySelector('.rc-id')?.textContent?.startsWith('quote_')) tQuote = t;
      const last = i === steps.length - 1;
      const bottom = last ? fullH : el.offsetTop + el.offsetHeight + 4;
      const isLine = el.classList.contains('rc-line');
      const isTotal = el.classList.contains('rc-total');
      tl.fromTo(el.querySelector('.rc-ink'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.14, ease: 'none' }, t);
      tl.to(sheet, { height: bottom, duration: isLine || isTotal ? 0.34 : 0.26, ease: 'out' }, t + 0.02);
      tl.to(stage, { scrollTop: follow(bottom), duration: 0.34, ease: 'out' }, t + 0.02);
      const stamp = el.querySelector('.rc-stamp');
      if (stamp) {
        tProof = t + 0.6;
        tl.fromTo(stamp, { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, t + 0.42);
        t += 0.42;
      }
      if (isTotal) {
        if (tProof < 0) tProof = t + 0.7;
        tl.fromTo(q('.rc-verdict'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.18, ease: 'out' }, t + 0.5);
        t += 0.5;
      }
      t += isLine ? 0.4 : isTotal ? 0.42 : 0.24;
    });
    tl.to(q('.rc-feed'), { autoAlpha: 0, duration: D.medium }, t);

    // side explanation
    rise(tl, q('.rc-side > *:not(.rc-proof)'), 0.55, { stagger: 0.09 });
    // the money figure exists only once the server has quoted it
    if (bigRef.current && tQuote >= 0) count(tl, bigRef.current, parseFloat(def.side.big), tQuote + 0.2, { digits: 2, duration: 0.9, from: 0 });
    rise(tl, q('.rc-proof'), tProof);
    tl.fromTo(q('.rc-legend-bar i'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: D.large, stagger: 0.08, ease: 'out' }, 1.2);
    tl.fromTo(q('.rc-proof'), { '--bar': 0 }, { '--bar': 1, duration: D.large, ease: 'out' }, tProof + 0.1);
    tl.to({}, { duration: 0.2 }, t + 0.2);
  }, [def.key, size]);

  return (
    <div className="fs rc" ref={scope} style={{ ['--tone' as string]: def.tone, ['--tone-soft' as string]: def.tone.replace(')', '-soft)') }}>
      <header className="fs-head">
        <div className="fs-title">
          {onBack && <BackButton onClick={onBack} />}
          <h1>Every action, every ID</h1>
        </div>
        <span className="tag mono">{RUN_ID}</span>
      </header>

      <div className="rc-body">
        <div className="rc-stage" ref={stageRef}>
          <div className="rc-printer" aria-hidden><span className="rc-slot"><i /></span></div>
          <div className="rc-paper">
            <div className="rc-sheet">
              <div className="rc-inner">
                <div className="rc-step rc-top">
                  <div className="rc-ink">
                    <div className="rc-brand mono">GLOBAL CONNECT 2027</div>
                    <div className="rc-sub mono">Istanbul · 15–16 May 2027 · sandbox receipt</div>
                  </div>
                </div>
                <div className="rc-step rc-who">
                  <div className="rc-ink">
                    <div className="rc-who-row"><span><span className="rc-name">{def.lead.name}</span><span className="rc-inline faint"> · {def.lead.segment} · {def.lead.city}</span></span><span className="mono">{def.lead.id}<span className="rc-inline faint"> · {def.lead.tier}</span></span></div>
                    <div className="rc-who-row faint"><span>{def.lead.segment} · {def.lead.city}</span><span>{def.lead.tier}</span></div>
                  </div>
                </div>
                {def.lines.map((l, i) => {
                  // the time is printed only when it changes, so a burst of checks reads as one moment
                  const newTime = i === 0 || def.lines[i - 1].t !== l.t;
                  const Icon = l.kind === 'refused' ? X : l.kind === 'gate' ? Hand : BY_ICON[l.by];
                  return (
                  <div key={i} className={`rc-step rc-line${l.kind ? ` ${l.kind}` : ''}`}>
                    <div className="rc-ink rc-row">
                      <span className="rc-badge" style={{ ['--by' as string]: DOT[l.by] }} title={`${BY_INFO[l.by].name} · ${BY_INFO[l.by].role}`}>
                        <Icon size={14} strokeWidth={l.kind === 'refused' ? 3 : 2.2} aria-hidden />
                      </span>
                      <span className="rc-main">
                        <span className="rc-what">{l.what}{l.kind === 'refused' && <span className="rc-off">not used</span>}</span>
                        <span className="rc-via"><span className="mono">{l.via}</span></span>
                      </span>
                      <span className="rc-end">
                        <span className="mono rc-id">{l.id}</span>
                        {l.note && <span className="mono rc-note">{l.note}</span>}
                        {newTime && <span className="rc-t mono">{l.t}</span>}
                      </span>
                    </div>
                    {l.stamp && (
                      <span className={`rc-stamp ${l.kind}`}>
                        {l.kind === 'gate' ? <Hourglass size={14} strokeWidth={2.4} aria-hidden /> : <BadgeCheck size={15} strokeWidth={2.4} aria-hidden />}
                        {l.stamp}
                      </span>
                    )}
                  </div>
                  );
                })}
                <div className="rc-step rc-total">
                  <div className="rc-ink rc-total-grid">
                    <span className="rc-verdict">{isZero && <ShieldCheck size={18} strokeWidth={2.4} aria-hidden />}{def.verdict}</span>
                    <div className="rc-sum">
                      <span className="rc-sum-label mono">{def.total.label}</span>
                      <span className="rc-sum-v mono">{def.total.value}{def.total.unit && <small> {def.total.unit}</small>}</span>
                      <span className="rc-sum-sub mono">{def.total.sub}</span>
                    </div>
                  </div>
                </div>
                <div className="rc-step rc-foot">
                  <div className="rc-ink rc-foot-row">
                    <span className="rc-bars" aria-hidden>{code.map((b, i) => <i key={i} style={{ width: b.w, marginRight: b.g }} />)}</span>
                    <span className="rc-foot-text mono">every ID above came from the organizers’ server</span>
                  </div>
                </div>
              </div>
              <span className="rc-feed" aria-hidden />
            </div>
          </div>
        </div>

        <aside className="rc-side" aria-label="What this receipt shows">
          <span className="label">{def.side.kicker}</span>
          <div className="rc-big">
            <span className="mono rc-big-v" ref={bigRef}>{def.side.big}</span>
            {def.side.bigUnit && <span className="rc-big-unit">{def.side.bigUnit}</span>}
          </div>
          <p className="rc-big-sub">
            {isZero && <ShieldCheck size={17} strokeWidth={2.4} aria-hidden />}
            {def.key === 'human' && <Hourglass size={16} strokeWidth={2.4} aria-hidden />}
            {def.key === 'sold' && <BadgeCheck size={17} strokeWidth={2.4} aria-hidden />}
            {def.side.bigSub}
          </p>
          {def.side.proof && (
            <div className="rc-proof">
              <span className="label">{def.side.proof.label}</span>
              <span className="mono rc-proof-id">{def.side.proof.id}</span>
              <span className="rc-proof-text">{def.side.proof.text}</span>
            </div>
          )}
          <div className="rc-legend">
            <span className="label">Who decided · lines</span>
            <span className="rc-legend-bar" aria-hidden>
              {BY_ORDER.filter((b) => counts[b] > 0).map((b) => (
                <i key={b} style={{ flexGrow: counts[b], background: DOT[b] }} />
              ))}
            </span>
            <ul>
              {BY_ORDER.filter((b) => b !== 'human' || counts.human > 0).map((b) => (
                <li key={b} data-zero={counts[b] === 0 ? '1' : '0'} data-by={b}>
                  <span className="dot" style={{ background: DOT[b] }} />
                  <span className="rc-legend-name">{BY_INFO[b].name}</span>
                  <span className="rc-legend-role">{BY_INFO[b].role}</span>
                  <span className="mono rc-legend-n">{counts[b]}</span>
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
