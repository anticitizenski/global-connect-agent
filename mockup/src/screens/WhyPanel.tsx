// TEST: "Why this reply?" as a side panel next to the chat (option 1 of the three sketches, 29.11).
// Opened only from the "Panel (test)" view of a customer; the Futures / Compare / Reply / Offer screens are untouched.
// Three short animated steps, more picture than text: 1 Imagine (the futures being played) → 2 Compare (pick a reply,
// see how its futures end) → 3 Choose (readiness moves against the offer line). On open it plays through the steps by
// itself; any click takes over. Numbers are the turn's SAMPLE values in the backend's trace shape (src/data/story.ts).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, ArrowLeft, ArrowRight, ShieldX, Check, MicOff } from 'lucide-react';
import { gsap, count } from '../lib/motion';
import { SILENT_TURN, type Turn, type Move, type Outcome, type Candidate } from '../data/story';
import { fmtDelta } from './readiness/model';
import './whypanel.css';

const MOVE: Record<Move, string> = {
  discover: 'Ask first', answer: 'Answer first', quote: 'Name the price', ask_to_buy: 'Offer now', follow_up: 'Follow up', end: 'Close',
};
const STEPS = ['Imagine', 'Compare', 'Choose'] as const;
const OUT: { k: Outcome; label: string; color: string }[] = [
  { k: 'buy', label: 'buys', color: 'var(--sold)' },
  { k: 'think', label: 'thinks', color: 'var(--think)' },
  { k: 'leave', label: 'leaves', color: 'var(--leave)' },
  { k: 'opt_out', label: 'stops', color: 'var(--untouched)' },
];
const OUT_COLOR: Record<Outcome, string> = { buy: 'var(--sold)', think: 'var(--think)', leave: 'var(--leave)', opt_out: 'var(--untouched)', violation: 'var(--color-danger)' };
const quiet = () => document.documentElement.dataset.qa === '1' || document.documentElement.dataset.reduced === '1';

/** run a step's timeline once on mount; tell the panel when it is done (for auto-play) */
function useStepTimeline(build: (tl: gsap.core.Timeline) => void, onDone: () => void, deps: unknown[]) {
  const done = useRef(onDone);
  done.current = onDone;
  useLayoutEffect(() => {
    const tl = gsap.timeline({ onComplete: () => done.current() });
    build(tl);
    if (quiet()) tl.progress(1);
    return () => { tl.kill(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function WhyPanel({ turn, answering, onClose }: { turn: Turn; answering: string; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(true);
  const root = useRef<HTMLElement>(null);
  const take = (f: () => void) => { setAuto(false); f(); };
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const stepDone = () => {
    if (!auto) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStep((s) => (s < STEPS.length - 1 ? s + 1 : s)), 1100);
  };
  useEffect(() => { setStep(0); setAuto(true); }, [turn]);

  // the panel slides in from the right edge
  useLayoutEffect(() => {
    if (root.current && !quiet()) gsap.fromTo(root.current, { x: 32, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.32, ease: 'out' });
  }, [turn]);

  return (
    <aside className="wp panel" ref={root} aria-label="Why this reply">
      <header className="wp-head">
        <span className="wp-title">Why this reply</span>
        <button className="wp-x" onClick={onClose} aria-label="Close"><X size={16} aria-hidden /></button>
      </header>
      <p className="wp-answering" title={answering}>“{answering}”</p>

      <ol className="wp-steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button className={`wp-step${i === step ? ' is-cur' : ''}${i < step ? ' is-done' : ''}`} onClick={() => take(() => setStep(i))} aria-current={i === step ? 'step' : undefined}>
              <span className="wp-step-n">{i < step ? <Check size={12} strokeWidth={3} aria-hidden /> : i + 1}</span>{s}
            </button>
            {i < STEPS.length - 1 && <span className={`wp-step-link${i < step ? ' is-done' : ''}`} aria-hidden />}
          </li>
        ))}
      </ol>

      <div className="wp-body" key={`${turn.turn}-${step}`}>
        {step === 0 && <Imagine turn={turn} onDone={stepDone} />}
        {step === 1 && <Compare turn={turn} onDone={stepDone} onPick={() => setAuto(false)} />}
        {step === 2 && <Choose turn={turn} onDone={() => {}} />}
      </div>

      <footer className="wp-foot">
        <button className="btn btn-ghost btn-sm" onClick={() => take(() => setStep((s) => Math.max(0, s - 1)))} disabled={step === 0}><ArrowLeft size={14} aria-hidden />Back</button>
        {auto && step < STEPS.length - 1 && <span className="wp-auto" aria-live="polite">playing…</span>}
        {step < STEPS.length - 1
          ? <button className="btn btn-primary btn-sm" onClick={() => take(() => setStep((s) => s + 1))}>{STEPS[step + 1]}<ArrowRight size={14} aria-hidden /></button>
          : <button className="btn btn-secondary btn-sm" onClick={onClose}>Done</button>}
      </footer>
    </aside>
  );
}

/* ---------- 1 · Imagine: the futures are played on the copy of the customer ---------- */
function Imagine({ turn, onDone }: { turn: Turn; onDone: () => void }) {
  const scope = useRef<HTMLDivElement>(null);
  const nRef = useRef<HTMLElement>(null), dRef = useRef<HTMLElement>(null);
  const fs = turn.foresight;
  const cands = [...fs.candidates.filter((c) => !c.blocked), ...fs.candidates.filter((c) => c.blocked)];
  useStepTimeline((tl) => {
    const q = gsap.utils.selector(scope);
    count(tl, nRef.current, fs.n_futures, 0, { duration: 1.6 });
    count(tl, dRef.current, fs.n_distinct, 0.2, { duration: 1.4 });
    tl.fromTo(q('.wt-root'), { scale: 0, transformOrigin: 'center' }, { scale: 1, duration: 0.25, ease: 'out' }, 0);
    tl.fromTo(q('.wt-trunk'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.45, stagger: 0.12, ease: 'none' }, 0.1);
    tl.fromTo(q('.wt-node'), { scale: 0, transformOrigin: 'center' }, { scale: 1, duration: 0.2, stagger: 0.12, ease: 'out' }, 0.4);
    tl.fromTo(q('.wt-label'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.2, stagger: 0.12 }, 0.45);
    tl.fromTo(q('.wt-twig'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.35, stagger: 0.04, ease: 'none' }, 0.7);
    tl.fromTo(q('.wt-leaf'), { scale: 0, transformOrigin: 'center' }, { scale: 1, duration: 0.2, stagger: 0.04, ease: 'out' }, 1.0);
    tl.fromTo(q('.wt-x'), { autoAlpha: 0, scale: 0.6, transformOrigin: 'center' }, { autoAlpha: 1, scale: 1, duration: 0.2 }, 0.7);
    tl.fromTo(q('.wp-legend > *'), { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: 0.2, stagger: 0.05 }, 1.5);
  }, onDone, [turn]);

  // a small fixed tree: root → each possible reply → one leaf per kind of customer, coloured by how that future ends
  const H = 168, rootY = H / 2, cx = 120, lx = 300;
  const ys = cands.map((_, i) => 26 + (i * (H - 52)) / Math.max(1, cands.length - 1));
  return (
    <div className="wp-step-body" ref={scope}>
      <div className="wp-figures">
        <div><b className="mono" ref={nRef}>{fs.n_futures}</b><span>futures</span></div>
        <div><b className="mono" ref={dRef}>{fs.n_distinct}</b><span>distinct</span></div>
        <div><b className="mono">{fs.ms}</b><span>ms</span></div>
      </div>
      <svg className="wt" viewBox={`0 0 320 ${H}`} role="img" aria-label="Futures played for each possible reply">
        {cands.map((c, i) => (
          <path key={`t${c.id}`} className={`wt-trunk${c.blocked ? ' blocked' : ''}`} d={`M10 ${rootY} C 60 ${rootY}, 60 ${ys[i]}, ${cx} ${ys[i]}`} />
        ))}
        {cands.map((c, i) => c.blocked ? null : c.personas.map((p, k) => {
          const ly = ys[i] + (k - (c.personas.length - 1) / 2) * 7.5;
          return <path key={`w${c.id}${k}`} className="wt-twig" d={`M${cx + 6} ${ys[i]} C ${cx + 70} ${ys[i]}, ${lx - 80} ${ly}, ${lx - 6} ${ly}`} />;
        }))}
        <circle className="wt-root" cx={10} cy={rootY} r={5} />
        {cands.map((c, i) => (
          <g key={`n${c.id}`}>
            {c.blocked
              ? <g className="wt-x"><circle cx={cx} cy={ys[i]} r={7} /><path d={`M${cx - 3} ${ys[i] - 3} L${cx + 3} ${ys[i] + 3} M${cx + 3} ${ys[i] - 3} L${cx - 3} ${ys[i] + 3}`} /></g>
              : <circle className="wt-node" cx={cx} cy={ys[i]} r={5} />}
            <text className={`wt-label${c.blocked ? ' blocked' : ''}`} x={cx - 4} y={ys[i] - 10} textAnchor="end">{c.blocked ? 'blocked' : MOVE[c.move]}</text>
          </g>
        ))}
        {cands.map((c, i) => c.blocked ? null : c.personas.map((p, k) => {
          const ly = ys[i] + (k - (c.personas.length - 1) / 2) * 7.5;
          return <circle key={`l${c.id}${k}`} className="wt-leaf" cx={lx} cy={ly} r={3.4} fill={OUT_COLOR[p.outcome]}><title>{`${p.label}: ${OUT.find((o) => o.k === p.outcome)?.label ?? p.outcome}`}</title></circle>;
        }))}
      </svg>
      <div className="wp-legend">{OUT.map((o) => <span key={o.k}><i style={{ background: o.color }} />{o.label}</span>)}</div>
    </div>
  );
}

/* ---------- 2 · Compare: pick a reply, see how its futures end ---------- */
function Compare({ turn, onDone, onPick }: { turn: Turn; onDone: () => void; onPick: () => void }) {
  const scope = useRef<HTMLDivElement>(null);
  const fs = turn.foresight;
  const open = fs.candidates.filter((c) => !c.blocked).sort((a, b) => b.score - a.score);
  const blocked = fs.candidates.filter((c) => c.blocked);
  const [sel, setSel] = useState(turn.decision.chosen);
  const cur = fs.candidates.find((c) => c.id === sel) ?? open[0];

  useStepTimeline((tl) => {
    const q = gsap.utils.selector(scope);
    tl.fromTo(q('.wc-card'), { y: 6, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.25, stagger: 0.1, ease: 'out' }, 0);
    tl.fromTo(q('.wc-card .wc-seg'), { scaleX: 0, transformOrigin: 'left center' }, { scaleX: 1, duration: 0.5, stagger: 0.06, ease: 'out' }, 0.25);
    q('.wc-card .wc-score').forEach((el: Element) => count(tl, el, Number((el as HTMLElement).dataset.v), 0.25, { digits: 2, duration: 0.8 }));
    tl.fromTo(q('.wc-blocked'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3 }, 0.6);
  }, onDone, [turn]);

  return (
    <div className="wp-step-body" ref={scope}>
      <div className="wc-cards">
        {open.map((c) => (
          <button key={c.id} className={`wc-card${c.id === cur.id ? ' is-sel' : ''}${c.id === turn.decision.chosen ? ' is-chosen' : ''}`} onClick={() => { onPick(); setSel(c.id); }} aria-pressed={c.id === cur.id}>
            <span className="wc-top">
              <span className="wc-move">{MOVE[c.move]}{c.id === turn.decision.chosen && <span className="wc-pick">chosen</span>}</span>
              <b className="wc-score mono" data-v={c.score}>{c.score.toFixed(2)}</b>
            </span>
            <OutcomeBar c={c} />
          </button>
        ))}
        {blocked.map((c) => (
          <div key={c.id} className="wc-blocked" title={c.blocked?.reason}><ShieldX size={13} aria-hidden /><s>{c.gist ?? c.en}</s></div>
        ))}
      </div>
      <Detail key={cur.id} c={cur} />
    </div>
  );
}

function OutcomeBar({ c }: { c: Candidate }) {
  return (
    <span className="wc-bar" aria-label="How the futures end">
      {OUT.map((o) => c.outcomes[o.k] > 0 && <i key={o.k} className="wc-seg" style={{ flexGrow: c.outcomes[o.k], background: o.color }} title={`${o.label} ${Math.round(c.outcomes[o.k] * 100)}%`} />)}
    </span>
  );
}

/** the picked reply, played out: each kind of customer and how their future ends */
function Detail({ c }: { c: Candidate }) {
  const scope = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!scope.current || quiet()) return;
    const q = gsap.utils.selector(scope);
    const tl = gsap.timeline();
    tl.fromTo(q('.wd-q'), { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: 0.22 }, 0);
    tl.fromTo(q('.wd-row'), { autoAlpha: 0, x: 8 }, { autoAlpha: 1, x: 0, duration: 0.22, stagger: 0.05, ease: 'out' }, 0.1);
    return () => { tl.kill(); };
  }, [c.id]);
  return (
    <div className="wd" ref={scope}>
      <p className="wd-q">“{c.gist ?? c.en}”</p>
      <ul className="wd-rows">
        {c.personas.map((p) => {
          const o = OUT.find((x) => x.k === p.outcome);
          return (
            <li key={p.id} className="wd-row" title={p.path.map((s) => s.text).join(' · ')}>
              <span className="wd-who">{p.label}</span>
              <span className="wd-out" style={{ ['--o' as string]: OUT_COLOR[p.outcome] }}><i />{o?.label ?? p.outcome}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- 3 · Choose: readiness moves against the offer line ---------- */
function Choose({ turn, onDone }: { turn: Turn; onDone: () => void }) {
  const scope = useRef<HTMLDivElement>(null);
  const pRef = useRef<HTMLElement>(null);
  const r = turn.readiness;
  const above = r.p >= r.threshold;
  useStepTimeline((tl) => {
    const q = gsap.utils.selector(scope);
    tl.fromTo(q('.wg-line'), { scaleY: 0, transformOrigin: 'bottom center' }, { scaleY: 1, duration: 0.3, ease: 'out' }, 0);
    tl.fromTo(q('.wg-fill'), { width: `${r.prev * 100}%` }, { width: `${r.p * 100}%`, duration: 1.1, ease: 'out' }, 0.25);
    count(tl, pRef.current, r.p, 0.25, { from: r.prev, digits: 2, duration: 1.1 });
    tl.fromTo(q('.wg-verdict'), { autoAlpha: 0, scale: 0.92 }, { autoAlpha: 1, scale: 1, duration: 0.25, ease: 'out' }, 1.3);
    tl.fromTo(q('.wm-row'), { autoAlpha: 0, x: 8 }, { autoAlpha: 1, x: 0, duration: 0.22, stagger: 0.08, ease: 'out' }, 1.45);
    tl.fromTo(q('.wg-reason'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3 }, 1.8);
  }, onDone, [turn]);
  return (
    <div className="wp-step-body" ref={scope}>
      <div className="wg">
        <div className="wg-top">
          <span className="label">Readiness to buy</span>
          <span className="wg-nums"><span className="mono wg-prev">{r.prev.toFixed(2)} →</span><b className="mono" ref={pRef}>{r.p.toFixed(2)}</b></span>
        </div>
        <span className="wg-track">
          <i className={`wg-fill${above ? ' is-over' : ''}`} style={{ width: `${r.p * 100}%` }} />
          <em className="wg-line" style={{ left: `${r.threshold * 100}%` }}><span>offer line {r.threshold.toFixed(2)}</span></em>
        </span>
        <span className={`wg-verdict${above ? ' go' : ''}`}>{above ? <><span className="wg-coin">$</span>Make the one offer now</> : 'Hold the offer · answer first'}</span>
      </div>
      <div className="wm">
        <span className="label">What moved it</span>
        {r.contrib.map((c, i) => (
          <div key={i} className="wm-row">
            <span className={`wm-d ${c.delta >= 0 ? 'up' : 'down'}`}>{fmtDelta(c.delta)}</span>
            <span className="wm-q">“{c.en}”</span>
          </div>
        ))}
      </div>
      <p className="wg-reason">{turn.decision.reason}</p>
    </div>
  );
}

/* ---------- Why silence: a small card in the same place, instead of a separate page ---------- */
const CH_LABEL = { call: 'Call', whatsapp: 'WhatsApp', email: 'E-mail' } as const;
export function WhySilence({ quote, consent, onClose }: { quote: string; consent: { call: boolean; whatsapp: boolean; email: boolean }; onClose: () => void }) {
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!root.current || quiet()) return;
    const q = gsap.utils.selector(root);
    const tl = gsap.timeline();
    tl.fromTo(root.current, { x: 32, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.32, ease: 'out' }, 0)
      .fromTo(q('.ws-try'), { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: 0.22, stagger: 0.18, ease: 'out' }, 0.25)
      .fromTo(q('.ws-strike'), { scaleX: 0, transformOrigin: 'left center' }, { scaleX: 1, duration: 0.3, stagger: 0.18, ease: 'out' }, 0.45)
      .fromTo(q('.ws-final'), { autoAlpha: 0, scale: 0.94 }, { autoAlpha: 1, scale: 1, duration: 0.3, ease: 'out' }, 1.1)
      .fromTo(q('.ws-ch'), { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: 0.22, stagger: 0.08, ease: 'out' }, 1.35);
    return () => { tl.kill(); };
  }, [quote]);
  return (
    <aside className="wp ws panel" ref={root} aria-label="Why silence">
      <header className="wp-head">
        <span className="wp-title">Why silence</span>
        <button className="wp-x" onClick={onClose} aria-label="Close"><X size={16} aria-hidden /></button>
      </header>
      <p className="wp-answering" title={quote}>“{quote}”</p>
      <ul className="ws-tries" aria-label="Replies it could send, each refused">
        {SILENT_TURN.candidates.map((c) => (
          <li key={c.en} className="ws-try" title={c.why}>
            <span className="ws-text"><span>{c.en}</span><i className="ws-strike" /></span>
            <span className="ws-why"><X size={12} strokeWidth={3} aria-hidden />{c.why}</span>
          </li>
        ))}
      </ul>
      <div className="ws-final"><span className="ws-mute"><MicOff size={18} aria-hidden /></span>Send nothing</div>
      <div className="ws-chs">
        {(['call', 'whatsapp', 'email'] as const).map((k) => (
          <span key={k} className={`ws-ch${consent[k] ? ' on' : ''}`}>{consent[k] ? <Check size={12} strokeWidth={3} aria-hidden /> : <X size={12} strokeWidth={3} aria-hidden />}{CH_LABEL[k]}</span>
        ))}
      </div>
    </aside>
  );
}
