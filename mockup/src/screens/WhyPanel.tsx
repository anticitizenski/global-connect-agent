// TEST: "Why this reply?" as a side panel next to the chat (option 1 of the three sketches, 29.11).
// Opened only from the "Panel (test)" view of a customer; the Futures / Compare / Reply / Offer screens are untouched.
// One step at a time, so the panel never shows everything at once: 1 Imagine → 2 Compare → 3 Choose.
// Numbers are the turn's SAMPLE values in the backend's trace shape (src/data/story.ts).
import { useLayoutEffect, useRef, useState } from 'react';
import { X, ArrowLeft, ArrowRight, ShieldX, Check } from 'lucide-react';
import { gsap } from '../lib/motion';
import type { Turn, Move } from '../data/story';
import './whypanel.css';

const MOVE: Record<Move, string> = {
  discover: 'Ask first', answer: 'Answer first', quote: 'Name the price', ask_to_buy: 'Offer now', follow_up: 'Follow up later', end: 'Close',
};
const STEPS = ['Imagine', 'Compare', 'Choose'] as const;

export function WhyPanel({ turn, answering, onClose }: { turn: Turn; answering: string; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const fs = turn.foresight;
  const open = fs.candidates.filter((c) => !c.blocked).sort((a, b) => b.score - a.score);
  const blocked = fs.candidates.filter((c) => c.blocked);
  const chosen = fs.candidates.find((c) => c.id === turn.decision.chosen) ?? open[0];
  const personas = (chosen?.personas ?? []).slice().sort((a, b) => b.weight - a.weight);
  const r = turn.readiness;
  const above = r.p >= r.threshold;

  // the panel slides in from the right edge; each step rises in place
  useLayoutEffect(() => {
    if (root.current && document.documentElement.dataset.qa !== '1') gsap.fromTo(root.current, { x: 24, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.28, ease: 'out' });
  }, [turn]);
  useLayoutEffect(() => {
    if (body.current && document.documentElement.dataset.qa !== '1') gsap.fromTo(body.current.children, { y: 6, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.24, stagger: 0.05, ease: 'out' });
  }, [step, turn]);

  return (
    <aside className="wp panel" ref={root} aria-label="Why this reply">
      <header className="wp-head">
        <span className="wp-title">Why this reply</span>
        <button className="wp-x" onClick={onClose} aria-label="Close"><X size={16} aria-hidden /></button>
      </header>
      <p className="wp-answering"><span className="label">Answering</span>“{answering}”</p>

      <ol className="wp-steps" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button className={`wp-step${i === step ? ' is-cur' : ''}${i < step ? ' is-done' : ''}`} onClick={() => setStep(i)} aria-current={i === step ? 'step' : undefined}>
              <span className="wp-step-n">{i < step ? <Check size={12} strokeWidth={3} aria-hidden /> : i + 1}</span>{s}
            </button>
          </li>
        ))}
      </ol>

      <div className="wp-body" ref={body} key={step}>
        {step === 0 && (
          <>
            <div className="wp-big"><b className="mono">{fs.n_futures}</b><span>short futures played</span></div>
            <p className="wp-note">on a local copy of the sandbox customer · {fs.ms} ms</p>
            <div className="wp-sec">
              <span className="label">Who the customer might be</span>
              <ul className="wp-bars">
                {personas.map((p) => (
                  <li key={p.id}><span className="wp-bar-k">{p.label}</span><span className="wp-bar"><i style={{ width: `${Math.round(p.weight * 100 / Math.max(...personas.map((x) => x.weight)))}%` }} /></span><span className="wp-bar-v mono">{Math.round(p.weight * 100)}%</span></li>
                ))}
              </ul>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <span className="label">Each possible reply, played on the copy</span>
            {open.map((c) => (
              <div key={c.id} className={`wp-cand${c.id === chosen?.id ? ' is-chosen' : ''}`}>
                <div className="wp-cand-top">
                  <span className="wp-cand-move">{MOVE[c.move]}</span>
                  <span className="wp-cand-score mono">{c.score.toFixed(2)}</span>
                </div>
                <p className="wp-cand-text">{c.gist ?? c.en}</p>
                <span className="wp-bar"><i style={{ width: `${c.score * 100}%` }} /></span>
                <span className="wp-cand-cap">share of futures that end in a yes</span>
              </div>
            ))}
            {blocked.map((c) => (
              <div key={c.id} className="wp-blocked">
                <span className="wp-blocked-tag"><ShieldX size={13} aria-hidden />Blocked by code · never played</span>
                <s>{c.gist ?? c.en}</s>
              </div>
            ))}
          </>
        )}

        {step === 2 && (
          <>
            <div className="wp-sec">
              <span className="label">Readiness to buy</span>
              <div className="wp-ready">
                <b className="mono">{r.p.toFixed(2)}</b>
                <span className="wp-ready-line">offer line {r.threshold.toFixed(2)}</span>
              </div>
              <span className="wp-bar wp-bar-ready"><i className={above ? 'is-over' : ''} style={{ width: `${r.p * 100}%` }} /><em style={{ left: `${r.threshold * 100}%` }} /></span>
              <span className={`wp-verdict${above ? ' go' : ''}`}>{above ? 'Above the line: the one offer is made now' : 'Below the line: no offer yet'}</span>
            </div>
            <div className="wp-sec">
              <span className="label">Decision</span>
              <p className="wp-reason">{turn.decision.reason}</p>
            </div>
            <div className="wp-sec">
              <span className="label">Expected next</span>
              <p className="wp-next">“{turn.prediction.en}”</p>
            </div>
          </>
        )}
      </div>

      <footer className="wp-foot">
        <button className="btn btn-ghost btn-sm" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}><ArrowLeft size={14} aria-hidden />Back</button>
        {step < STEPS.length - 1
          ? <button className="btn btn-primary btn-sm" onClick={() => setStep((s) => s + 1)}>{STEPS[step + 1]}<ArrowRight size={14} aria-hidden /></button>
          : <button className="btn btn-secondary btn-sm" onClick={onClose}>Done</button>}
      </footer>
    </aside>
  );
}
