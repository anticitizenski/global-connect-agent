// Proof (test) — 2 · the edge of authority: what the agent does alone (left) and what goes to a person (right),
// with real handoff examples dropping onto the right side one by one.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, UserRound, ClipboardList } from 'lucide-react';
import { gsap } from '../../lib/motion';
import { ALONE, HUMAN, HANDOFFS } from '../../data/handoffs';
import './authority-test.css';

const quiet = () => document.documentElement.dataset.qa === '1' || document.documentElement.dataset.reduced === '1';

export function AuthorityTest() {
  const [i, setI] = useState(0);
  const ex = useRef<HTMLDivElement>(null);
  const h = HANDOFFS[i];
  useEffect(() => {
    if (quiet()) return;
    const t = window.setTimeout(() => setI((x) => (x + 1) % HANDOFFS.length), 4200);
    return () => window.clearTimeout(t);
  }, [i]);
  useLayoutEffect(() => {
    if (!ex.current || quiet()) return;
    const q = gsap.utils.selector(ex);
    const tl = gsap.timeline();
    tl.fromTo(q('.pt-auth-ask'), { autoAlpha: 0, x: -40 }, { autoAlpha: 1, x: 0, duration: 0.4, ease: 'out' }, 0)
      .fromTo(q('.pt-auth-cross'), { scaleX: 0, transformOrigin: 'left center' }, { scaleX: 1, duration: 0.5, ease: 'out' }, 0.5)
      .fromTo(q('.pt-auth-task'), { autoAlpha: 0, x: 20 }, { autoAlpha: 1, x: 0, duration: 0.35, ease: 'out' }, 0.95);
    return () => { tl.kill(); };
  }, [i]);
  return (
    <div className="pt-auth">
      <div className="pt-auth-cols">
        <div className="pt-auth-col">
          <span className="pt-auth-head"><Check size={15} strokeWidth={3} aria-hidden />The agent does it alone</span>
          <ul>{ALONE.map((a) => <li key={a.k}><b>{a.k}</b><span>{a.d}</span></li>)}</ul>
        </div>
        <div className="pt-auth-line" aria-hidden><span>edge of authority</span></div>
        <div className="pt-auth-col human">
          <span className="pt-auth-head"><UserRound size={15} aria-hidden />A person decides</span>
          <ul>{HUMAN.map((a) => <li key={a.k} className={a.kind === h.kind ? 'is-hit' : ''}><b>{a.k}</b><span>{a.d}</span></li>)}</ul>
        </div>
      </div>
      <div className="pt-auth-ex" ref={ex} key={i}>
        <div className="pt-auth-ask"><span className="pt-auth-name">{h.name} asked</span>“{h.en || h.quote}”</div>
        <span className="pt-auth-cross" aria-hidden />
        <div className="pt-auth-task"><ClipboardList size={15} aria-hidden /><span><b>Task for a person</b> <span className="mono">{h.crm}</span><em>{h.did}</em></span></div>
      </div>
    </div>
  );
}
