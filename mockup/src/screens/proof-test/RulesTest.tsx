// Proof (test) — 1 · the guard: one refused draft at a time, model → rule → customer, cycling every few seconds.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bot, ShieldX, Server, Check, ArrowRight } from 'lucide-react';
import { gsap } from '../../lib/motion';
import { REFUSALS } from '../../data/guard';
import './rules-test.css';

const quiet = () => document.documentElement.dataset.qa === '1' || document.documentElement.dataset.reduced === '1';

export function RulesTest() {
  const [i, setI] = useState(0);
  const [auto, setAuto] = useState(true);
  const root = useRef<HTMLDivElement>(null);
  const r = REFUSALS[i];
  useEffect(() => {
    if (!auto || quiet()) return;
    const t = window.setTimeout(() => setI((x) => (x + 1) % REFUSALS.length), 4800);
    return () => window.clearTimeout(t);
  }, [i, auto]);
  useLayoutEffect(() => {
    if (!root.current || quiet()) return;
    const q = gsap.utils.selector(root);
    const tl = gsap.timeline();
    tl.fromTo(q('.pt-rules-card[data-k="0"]'), { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.3, ease: 'out' }, 0)
      .fromTo(q('.pt-rules-strike'), { scaleX: 0, transformOrigin: 'left center' }, { scaleX: 1, duration: 0.4, ease: 'out' }, 0.9)
      .fromTo(q('.pt-rules-arrow'), { autoAlpha: 0, x: -6 }, { autoAlpha: 1, x: 0, duration: 0.25, stagger: 0.9 }, 0.5)
      .fromTo(q('.pt-rules-card[data-k="1"]'), { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.3, ease: 'out' }, 0.7)
      .fromTo(q('.pt-rules-card[data-k="2"]'), { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: 0.3, ease: 'out' }, 1.6);
    return () => { tl.kill(); };
  }, [i]);
  return (
    <div className="pt-rules" ref={root}>
      <div className="pt-rules-row">
        <div className="pt-rules-card model" data-k="0">
          <span className="pt-rules-who"><Bot size={15} aria-hidden />The model wanted to say</span>
          <p className="pt-rules-text"><span className="pt-rules-draft">“{r.en}”<i className="pt-rules-strike" /></span></p>
        </div>
        <ArrowRight className="pt-rules-arrow" size={20} aria-hidden />
        <div className="pt-rules-card rule" data-k="1">
          <span className="pt-rules-who"><ShieldX size={15} aria-hidden />Code stopped it</span>
          <p className="pt-rules-text">{r.reason}</p>
          <span className="pt-rules-chip">{r.rule.replaceAll('_', ' ')} · <span className="mono">{r.source}</span></span>
        </div>
        <ArrowRight className="pt-rules-arrow" size={20} aria-hidden />
        <div className="pt-rules-card sent" data-k="2">
          <span className="pt-rules-who"><Server size={15} aria-hidden />The customer got</span>
          <p className="pt-rules-text">“{r.sentEn}”</p>
          <span className="pt-rules-ok"><Check size={13} strokeWidth={3} aria-hidden />sent · facts from the server</span>
        </div>
      </div>
      <div className="pt-rules-foot">
        <div className="pt-rules-dots">
          {REFUSALS.map((x, k) => (
            <button key={x.id} className={k === i ? 'is-cur' : ''} onClick={() => { setAuto(false); setI(k); }} aria-label={`Example ${k + 1}`} />
          ))}
        </div>
        <span className="pt-rules-note">None of these reached a customer.</span>
      </div>
    </div>
  );
}
