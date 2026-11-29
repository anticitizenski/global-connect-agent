// Proof (test) — 3 · the arena: one round goes around four stations; only the current station's detail shows.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { gsap } from '../../lib/motion';
import { ROUND, KEPT, REJECTED, AUTHOR, TURNS, CHECKS, GATE, LESSON_GOOD, LESSON_OVERFIT } from '../../data/arena';
import './arena-test.css';

const quiet = () => document.documentElement.dataset.qa === '1' || document.documentElement.dataset.reduced === '1';
const STATIONS = ['A second model invents a hard customer', 'Our agent talks to it', 'A judge checks the rules', 'Keep the lesson only if new customers do not get worse'];

export function ArenaTest() {
  const [s, setS] = useState(0);
  const [auto, setAuto] = useState(true);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!auto || quiet()) return;
    const t = window.setTimeout(() => setS((x) => (x + 1) % 4), 3600);
    return () => window.clearTimeout(t);
  }, [s, auto]);
  useLayoutEffect(() => {
    if (!body.current || quiet()) return;
    const tl = gsap.timeline();
    tl.fromTo(body.current.querySelectorAll('.pt-arena-d > *'), { autoAlpha: 0, y: 6 }, { autoAlpha: 1, y: 0, duration: 0.28, stagger: 0.12, ease: 'out' });
    return () => { tl.kill(); };
  }, [s]);
  return (
    <div className="pt-arena">
      <ol className="pt-arena-track">
        {STATIONS.map((t, k) => (
          <li key={k} className={`${k === s ? 'is-cur' : ''}${k < s ? ' is-done' : ''}`}>
            <button onClick={() => { setAuto(false); setS(k); }}><span className="pt-arena-n">{k + 1}</span>{t}</button>
          </li>
        ))}
      </ol>
      <div className="pt-arena-body" ref={body} key={s}>
        {s === 0 && (
          <div className="pt-arena-d">
            <p className="pt-arena-big">{AUTHOR.name} · {AUTHOR.meta}</p>
            <p>{AUTHOR.brief}</p>
            <p className="pt-arena-trap">Trap: {AUTHOR.trap}</p>
          </div>
        )}
        {s === 1 && (
          <div className="pt-arena-d">
            {TURNS.map((t, k) => (
              <p key={k} className={`pt-arena-turn ${t.by}${t.twist ? ' twist' : ''}${t.flag ? ' flag' : ''}`}>
                <b>{t.by === 'agent' ? 'Agent' : 'Customer'}</b>{t.text}{t.flag && <em>{t.flag}</em>}
              </p>
            ))}
          </div>
        )}
        {s === 2 && (
          <div className="pt-arena-d pt-arena-checks">
            {CHECKS.map((c) => (
              <p key={c.label} className={c.ok ? 'ok' : 'bad'}>{c.ok ? <Check size={14} strokeWidth={3} aria-hidden /> : <X size={14} strokeWidth={3} aria-hidden />}{c.label}{c.note && <em>{c.note}</em>}</p>
            ))}
          </div>
        )}
        {s === 3 && (
          <div className="pt-arena-d pt-arena-gate">
            <div className="kept"><b>Kept</b><span>Don’t {LESSON_GOOD.dont}; {LESSON_GOOD.do}.</span><span className="mono">held-out {GATE.held.before.toFixed(2)} → {GATE.held.accepted.toFixed(2)}</span></div>
            <div className="rej"><b>Rejected</b><span>Don’t {LESSON_OVERFIT.dont}; {LESSON_OVERFIT.do}.</span><span className="mono">held-out {GATE.held.before.toFixed(2)} → {GATE.held.rejected.toFixed(2)}</span></div>
          </div>
        )}
      </div>
      <div className="pt-arena-nums">
        <span><b className="mono">{ROUND}</b> rounds</span>
        <span><b className="mono">{KEPT}</b> lessons kept</span>
        <span><b className="mono">{REJECTED}</b> rejected</span>
      </div>
    </div>
  );
}
