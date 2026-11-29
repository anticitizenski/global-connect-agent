import { useEffect, useRef, useState } from 'react';
import { Bot, UserRound, ArrowRight, Phone, MessageCircle, Mail, ClipboardCheck } from 'lucide-react';
import { useData, type Route } from '../lib/store';
import { gsap, D, rise } from '../lib/motion';
import { useScene } from '../lib/mock';
import { ALONE, HUMAN, HANDOFFS, KIND_LABEL, loadHandoffs, type Handoff as HandoffRow } from '../data/handoffs';
import { Monogram } from '../components/ui';
import './handoff.css';

const CH = { call: Phone, whatsapp: MessageCircle, email: Mail } as const;

export function Handoff({ route }: { route: Route }) {
  const live = route.state === 'live';
  const scope = useRef<HTMLDivElement>(null);
  const data = useData();
  const [real, setReal] = useState<{ file: string; rows: HandoffRow[] } | null>(null);
  useEffect(() => { if (live && data.mode === 'live') loadHandoffs().then(setReal); else setReal(null); }, [live, data.mode]);
  const rows = real?.rows ?? HANDOFFS;
  useScene(`handoff/${route.state}`, scope, (tl) => {
    const q = gsap.utils.selector(scope);
    rise(tl, q('.ho-head > *'), 0);
    if (!live) {
      rise(tl, q('.ho-col-head'), 0.2, { stagger: 0.15 });
      rise(tl, q('.ho-alone li'), 0.45, { stagger: 0.08 });
      tl.fromTo(q('.ho-edge'), { scaleY: 0 }, { scaleY: 1, transformOrigin: 'top center', duration: 0.9, ease: 'out' }, 0.6);
      tl.fromTo(q('.ho-edge-label'), { autoAlpha: 0, scale: 0.9 }, { autoAlpha: 1, scale: 1, duration: D.medium, ease: 'out' }, 1.3);
      rise(tl, q('.ho-human li'), 1.0, { stagger: 0.08 });
      tl.fromTo(q('.ho-human li .ho-arrow'), { x: -10, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: D.small, stagger: 0.08 }, 1.4);
      rise(tl, q('.ho-foot'), 2.1);
      return;
    }
    rise(tl, q('.ho-card'), 0.25, { stagger: 0.35 });
    tl.fromTo(q('.ho-card .ho-quote'), { autoAlpha: 0, x: -8 }, { autoAlpha: 1, x: 0, duration: D.medium, stagger: 0.35 }, 0.5);
    tl.fromTo(q('.ho-card .ho-did'), { autoAlpha: 0, x: 8 }, { autoAlpha: 1, x: 0, duration: D.medium, stagger: 0.35 }, 0.85);
    tl.fromTo(q('.ho-card .ho-task'), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, stagger: 0.35, ease: 'out' }, 1.15);
    rise(tl, q('.ho-foot'), 2.6);
  }, [route.state, rows]);

  return (
    <div className="ho" ref={scope}>
      <header className="ho-head">
        <div className="fs-title">
          <h1>{live ? 'It stops at the edge and asks a person' : 'Alone inside the lines, a person beyond'}</h1>
        </div>
        <span className="pill" style={{ background: 'var(--human-soft)', color: 'var(--human)' }}><ClipboardCheck size={14} aria-hidden />tasks in the organizers’ CRM</span>
      </header>

      {!live ? (
        <div className="ho-map">
          <section className="ho-col ho-alone-col">
            <div className="ho-col-head"><Bot size={20} aria-hidden /><span>The agent does alone</span></div>
            <ul className="ho-alone">
              {ALONE.map((a) => <li key={a.k}><span className="ho-k">{a.k}</span></li>)}
            </ul>
          </section>
          <div className="ho-edge-wrap" aria-hidden>
            <span className="ho-edge" />
            <span className="ho-edge-label">edge of authority</span>
          </div>
          <section className="ho-col ho-human-col">
            <div className="ho-col-head"><UserRound size={20} aria-hidden /><span>It hands to a person</span></div>
            <ul className="ho-human">
              {HUMAN.map((h) => <li key={h.kind}><ArrowRight size={16} className="ho-arrow" aria-hidden /><span className="ho-k">{h.k}</span></li>)}
            </ul>
          </section>
        </div>
      ) : (
        <ul className="ho-cards">
          {rows.map((h) => {
            const Icon = CH[h.ch];
            return (
              <li key={h.lead} className="ho-card panel">
                <div className="ho-who">
                  <Monogram name={h.name} size={34} tone="var(--human)" />
                  <div><div className="ho-name">{h.name}</div><div className="faint ho-meta"><Icon size={13} aria-hidden /> {h.ch === 'call' ? 'call' : h.ch === 'whatsapp' ? 'WhatsApp' : 'e-mail'} · {h.at}</div></div>
                  <span className="ho-kind">{KIND_LABEL[h.kind]}</span>
                </div>
                <div className="ho-quote"><p>“{h.quote}”</p>{h.en && <p className="ho-en">{h.en}</p>}</div>
                <div className="ho-did"><UserRound size={14} aria-hidden /><p>{h.did}</p></div>
                <span className="ho-task mono"><ClipboardCheck size={13} aria-hidden /> CRM task {h.crm}</span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="ho-foot faint">{live ? (real ? `Live · ${real.file} · POST /activities` : 'Sample rows · POST /activities') : '2,000 random-move conversations · 0 of 7 hard rules broken'}</p>
    </div>
  );
}
