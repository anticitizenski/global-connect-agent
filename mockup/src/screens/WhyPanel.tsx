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

export function WhyPanel({ turn, answering, onClose, initialStep, sample = false }: { turn: Turn; answering: string; onClose: () => void; initialStep?: number; sample?: boolean }) {
  // opened on a given step (an old address, the presenter): show that step, no auto-play
  const [step, setStep] = useState(initialStep ?? 0);
  const [auto, setAuto] = useState(initialStep === undefined);
  const root = useRef<HTMLElement>(null);
  const take = (f: () => void) => { setAuto(false); f(); };
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const stepDone = () => {
    if (!auto) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStep((s) => (s < STEPS.length - 1 ? s + 1 : s)), 1100);
  };
  useEffect(() => { setStep(initialStep ?? 0); setAuto(initialStep === undefined); }, [turn, initialStep]);

  // the panel slides in from the right edge
  useLayoutEffect(() => {
    if (root.current && !quiet()) gsap.fromTo(root.current, { x: 32, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.32, ease: 'out' });
  }, [turn]);

  return (
    <aside className="wp panel" ref={root} aria-label="Why this reply">
      <header className="wp-head">
        <span className="wp-title">Why this reply{sample && <span className="wp-sample" title="Illustrative values built from this conversation; the live Minion trace replaces them">sample</span>}</span>
        <button className="wp-x" onClick={onClose} aria-label="Close"><X size={16} aria-hidden /></button>
      </header>
      <p className="wp-answering" title={answering}>“{answering}”</p>
      {turn.mode === 'shadow' && (
        <p className="wp-shadow">
          Sent: <b>{MOVE[turn.legacy_move ?? turn.decision.move]}</b>, chosen by the hand-written rules.{' '}
          {turn.legacy_move && turn.legacy_move !== turn.decision.move
            ? <>Minion, in shadow, would have chosen <b>{MOVE[turn.decision.move].toLowerCase()}</b>: recorded, not sent.</>
            : <>Minion, in shadow, chose the same.</>}
        </p>
      )}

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

/* ---------- 1 · Imagine: the futures, played downward ----------
   The customer's line on top; under it each possible reply; under each reply the six kinds of customer it might be
   talking to, and how that future ends. At the foot of each column: how many kinds buy, and the share of all futures
   that end in a yes. A reply the code blocks is never played: it sits apart with the reason. */
function Imagine({ turn, onDone }: { turn: Turn; onDone: () => void }) {
  const scope = useRef<HTMLDivElement>(null);
  const nRef = useRef<HTMLElement>(null);
  const fs = turn.foresight;
  const open = fs.candidates.filter((c) => !c.blocked);
  const blocked = fs.candidates.filter((c) => c.blocked);
  const best = open.reduce((a, c) => (c.score > a.score ? c : a), open[0]);
  useStepTimeline((tl) => {
    const q = gsap.utils.selector(scope);
    count(tl, nRef.current, fs.n_futures, 0, { duration: 1.4 });
    tl.fromTo(q('.wv-root'), { scale: 0, transformOrigin: 'center' }, { scale: 1, duration: 0.2, ease: 'out' }, 0.1);
    tl.fromTo(q('.wv-branch'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.35, stagger: 0.08, ease: 'none' }, 0.2);
    tl.fromTo(q('.wv-head'), { autoAlpha: 0, y: -4 }, { autoAlpha: 1, y: 0, duration: 0.22, stagger: 0.08, ease: 'out' }, 0.45);
    tl.fromTo(q('.wv-rail'), { scaleY: 0, transformOrigin: 'top center' }, { scaleY: 1, duration: 0.9, ease: 'none' }, 0.6);
    // the kinds of customer appear row by row, in every column at once
    for (let k = 0; k < 6; k++) {
      tl.fromTo(q(`.wv-row[data-k="${k}"]`), { autoAlpha: 0, x: -6 }, { autoAlpha: 1, x: 0, duration: 0.2, ease: 'out' }, 0.65 + k * 0.14);
      tl.fromTo(q(`.wv-row[data-k="${k}"] .wv-dot`), { scale: 0 }, { scale: 1, duration: 0.18, ease: 'out' }, 0.75 + k * 0.14);
    }
    tl.fromTo(q('.wv-foot'), { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: 0.25, stagger: 0.08, ease: 'out' }, 1.6);
    q('.wv-score').forEach((el: Element) => count(tl, el, Number((el as HTMLElement).dataset.v), 1.6, { digits: 2, duration: 0.7 }));
    tl.fromTo(q('.wv-col.is-best'), { '--hl': 0 }, { '--hl': 1, duration: 0.4 }, 2.2);
    tl.fromTo(q('.wv-blocked'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3 }, 2.0);
  }, onDone, [turn]);

  const n = open.length;
  return (
    <div className="wp-step-body" ref={scope}>
      <p className="wv-lead">Each possible reply is played forward against <b className="mono" ref={nRef}>{fs.n_futures}</b> futures on a copy of the sandbox customer ({fs.ms} ms): who the customer might be, and how it ends.</p>
      <div className="wv">
        <span className="wv-root" aria-hidden />
        <svg className="wv-branches" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden>
          {open.map((c, i) => {
            const x = ((i + 0.5) / n) * 100;
            return <path key={c.id} className="wv-branch" d={`M50 3 C 50 16, ${x} 12, ${x} 28`} vectorEffect="non-scaling-stroke" />;
          })}
        </svg>
        <div className="wv-cols" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
          {open.map((c) => {
            const buys = c.personas.filter((p) => p.outcome === 'buy').length;
            return (
              <div key={c.id} className={`wv-col${c.id === best.id ? ' is-best' : ''}`}>
                <div className="wv-head">{MOVE[c.move]}</div>
                <ul className="wv-list">
                  <span className="wv-rail" aria-hidden />
                  {c.personas.map((p, k) => (
                    <li key={p.id} className="wv-row" data-k={k} title={p.path.map((x) => x.text).join(' · ')}>
                      <i className="wv-dot" style={{ background: OUT_COLOR[p.outcome] }} />
                      <span className="wv-who">{p.label}</span>
                      <span className="wv-out" style={{ color: OUT_COLOR[p.outcome] }}>{OUT.find((o) => o.k === p.outcome)?.label ?? p.outcome}</span>
                    </li>
                  ))}
                </ul>
                <div className="wv-foot">
                  <span><b className="mono">{buys}</b>/{c.personas.length} buy</span>
                  <span className="wv-yes"><b className="mono wv-score" data-v={c.score}>{c.score.toFixed(2)}</b> yes</span>
                </div>
              </div>
            );
          })}
        </div>
        {blocked.map((c) => (
          <div key={c.id} className="wv-blocked"><ShieldX size={14} aria-hidden /><span><s>{c.gist ?? c.en}</s><em>{c.blocked?.reason ?? 'blocked by code'} · never played</em></span></div>
        ))}
      </div>
      <p className="wv-note"><b>yes</b> = share of all futures for that reply that end in a purchase</p>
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
              <span className="wc-move">{MOVE[c.move]}{c.id === turn.decision.chosen && <span className="wc-pick">{turn.mode === 'shadow' ? 'Minion' : 'chosen'}</span>}{turn.mode === 'shadow' && turn.legacy_move && c.move === turn.legacy_move && c.id !== turn.decision.chosen && <span className="wc-pick wc-sent">sent</span>}</span>
              <b className="wc-score mono" data-v={c.score}>{c.score.toFixed(2)}</b>
            </span>
            <OutcomeBar c={c} />
          </button>
        ))}
        {blocked.map((c) => (
          <div key={c.id} className="wc-blocked" title={c.blocked?.reason}><ShieldX size={13} aria-hidden /><s>{c.gist ?? c.en}</s></div>
        ))}
      </div>
      <p className="wc-concl"><b>{MOVE[open[0].move]}</b> wins: {open[0].score.toFixed(2)} of its futures end in a yes{open[1] ? <>, against {open[1].score.toFixed(2)} for {MOVE[open[1].move].toLowerCase()}</> : null}.</p>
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
      <p className="wg-reason">{turn.mode === 'shadow' ? 'Minion (shadow): ' : ''}{turn.decision.reason}</p>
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
