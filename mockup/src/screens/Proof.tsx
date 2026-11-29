import { useEffect, useRef, useState } from 'react';
import { type Route } from '../lib/store';
import { SceneGate } from '../lib/mock';
import { Guard } from './Guard';
import { Handoff } from './Handoff';
import { Arena } from './Arena';
import { Wall } from './Wall';
import { ProofTest } from './proof-test/ProofTest';
import './proof.css';

const SECTIONS = [
  { id: 'guard', C: Guard, def: 'list' },
  { id: 'authority', C: Handoff, def: 'map' },
  { id: 'arena', C: Arena, def: 'accepted' },
  { id: 'wall', C: Wall, def: 'now' },
] as const;

/** Rules, the edge of authority, self-play and the scenario wall as one page, top to bottom. */
export function Proof({ route }: { route: Route }) {
  // 29.11 15:05: the rebuilt page (rules, edge of authority, arena with "How to read") is the Proof page now;
  // the old sections stay in the code (ProofPage) but are not shown
  void route;
  return <ProofTest />;
}

export function ProofPage({ route }: { route: Route }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<Record<string, boolean>>({ [route.state]: true });
  
  // the address picks the section: scroll there and play it
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-sec="${route.state}"]`);
    if (el && ref.current) ref.current.scrollTop = el.offsetTop;
    setSeen((s) => ({ ...s, [route.state]: true }));
  }, [route.state, route.arg]);

  // scrolling by hand plays each section the first time it is mostly in view
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.intersectionRatio < 0.5) continue;
        const id = (e.target as HTMLElement).dataset.sec!;
        setSeen((s) => (s[id] ? s : { ...s, [id]: true }));
        // keep the address (and the section bar) in step with what is on screen
        if (!location.hash.startsWith(`#/proof/${id}`)) history.replaceState(null, '', `#/proof/${id}`);
      }
    }, { root, threshold: [0.5] });
    root.querySelectorAll('[data-sec]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className="pf-wrap">
    <div className="pf" ref={ref}>
      {SECTIONS.map(({ id, C, def }) => {
        const sub = route.state === id && route.arg ? route.arg : def;
        return (
          <section key={id} className="pf-sec" data-sec={id}>
            <SceneGate.Provider value={!!seen[id]}>
              <C key={`${id}/${sub}`} route={{ screen: 'proof', state: sub }} />
            </SceneGate.Provider>
          </section>
        );
      })}
    </div>
    </div>
  );
}
