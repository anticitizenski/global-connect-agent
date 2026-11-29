import { useRef } from 'react';
import { ShieldX, Check, ChevronRight } from 'lucide-react';
import type { Route } from '../lib/store';
import { gsap, D, rise } from '../lib/motion';
import { useScene } from '../lib/mock';
import { REFUSALS } from '../data/guard';
import evidence from '../data/evidence.json';
import './guard.css';

const STEPS = [
  { key: 'model', tone: 'var(--by-model)', title: 'Model proposes' },
  { key: 'code', tone: 'var(--by-code)', title: 'Guard checks every sentence' },
  { key: 'server', tone: 'var(--by-server)', title: 'Server decides what is true' },
] as const;

export function Guard({ route }: { route: Route }) {
  const scope = useRef<HTMLDivElement>(null);
  const r = evidence.rehearsal;
  const fuzzM = (evidence.fuzz.conversations / 1e6).toFixed(2);

  useScene(`guard/${route.state}`, scope, (tl) => {
    const q = gsap.utils.selector(scope);
    rise(tl, q('.fs-head .fs-title > *'), 0);
    rise(tl, q('.gd-stat'), 0.12, { stagger: 0.07 });
    tl.fromTo(q('.gd-table'), { autoAlpha: 0 }, { autoAlpha: 1, duration: D.medium }, 0.2);
    rise(tl, q('.gd-step'), 0.3, { stagger: 0.12 });
    tl.fromTo(q('.gd-link'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: 0.36, stagger: 0.12, ease: 'soft' }, 0.5);
    rise(tl, q('.gd-draft'), 0.75, { stagger: 0.07 });

    // one refusal at a time: strike the draft, stamp the rule, shake, then slide in what was sent
    const T0 = 1.25, GAP = 0.62;
    REFUSALS.forEach((f, i) => {
      const at = T0 + i * GAP;
      const row = `.gd-row[data-r="${f.id}"]`;
      tl.fromTo(q(`${row} .gd-x.tr`), { backgroundSize: '0% 2px' }, { backgroundSize: '100% 2px', duration: 0.34, ease: 'power2.inOut' }, at);
      tl.fromTo(q(`${row} .gd-x.en`), { backgroundSize: '0% 1.5px' }, { backgroundSize: '100% 1.5px', duration: 0.3, ease: 'power2.inOut' }, at + 0.1);
      tl.to(q(`${row} .gd-draft`), { opacity: 0.74, duration: D.small }, at + 0.3);
      tl.fromTo(q(`${row} .gd-chip`), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, at + 0.36);
      tl.fromTo(q(`${row} .gd-sent`), { x: -18, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: D.medium, ease: 'out' }, at + 0.62);
      tl.fromTo(q(`${row} .gd-mark`), { scale: 0.4 }, { scale: 1, duration: D.small, ease: 'out', immediateRender: false }, at + 0.7);
    });
    const end = T0 + (REFUSALS.length - 1) * GAP + 1.2;
    rise(tl, q('.gd-foot > *'), end, { stagger: 0.08 });
  }, [route.state]);

  return (
    <div className="fs gd" ref={scope}>
      <header className="fs-head">
        <div className="fs-title">
          <h1>What the code refused</h1>
        </div>
        <div className="gd-stats">
          <div className="gd-stat zero"><span className="label">Violations</span><span className="mono v">{r.violations}</span></div>
          <div className="gd-stat"><span className="label">Rehearsals</span><span className="mono v">{r.conversations}</span></div>
          <div className="gd-stat fuzz"><span className="label">Fuzzed</span><span className="mono v">{fuzzM}M</span></div>
        </div>
      </header>

      <div className="gd-body">
        <section className="gd-table panel" aria-label="Refused drafts">
          <div className="gd-strip">
            {STEPS.map((s, i) => (
              <div key={s.key} className="gd-step" style={{ ['--tone' as string]: s.tone }}>
                <span className="gd-step-n mono">{i + 1}</span>
                <div className="gd-step-text">
                  <span className="gd-step-title">{s.title}</span>
                </div>
                {i < STEPS.length - 1 && (
                  <span className="gd-link" aria-hidden><ChevronRight size={16} strokeWidth={2.4} /></span>
                )}
              </div>
            ))}
          </div>

          <ol className="gd-rows">
            {REFUSALS.map((f) => (
              <li key={f.id} className="gd-row" data-r={f.id}>
                <div className="gd-draft">
                  <p className="gd-tr"><span className="gd-x tr">“{f.tr}”</span></p>
                </div>
                <div className="gd-rule">
                  <span className="gd-chip mono"><ShieldX size={14} strokeWidth={2.2} aria-hidden />{f.rule}<i>·</i>{f.source}</span>
                </div>
                <div className="gd-sent">
                  <p className="gd-tr">
                    <span className="gd-mark"><Check size={12} strokeWidth={3.2} aria-hidden />sent</span>
                    {f.sentTr}
                  </p>
                  <p className="gd-en">{f.sentEn}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <footer className="gd-foot">
          <span className="gd-foot-dot" aria-hidden />
          <p><strong>None of these reached a customer.</strong></p>
        </footer>
      </div>
    </div>
  );
}
