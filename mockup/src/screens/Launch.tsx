import { useRef } from 'react';
import { CalendarDays, MapPin, Users, Phone, MessageCircle, Mail, Check, Play, Ticket, ShieldCheck } from 'lucide-react';
import { go, type Route } from '../lib/store';
import { gsap, D, rise, count, SplitText } from '../lib/motion';
import { useScene } from '../lib/mock';
import event from '../data/event.json';
import leadsData from '../data/leads.json';
import { Monogram } from '../components/ui';
import './launch.css';

interface LeadRow { id: string; name: string; market: string; segment: string; outcome: string; consent: { voice: boolean; whatsapp: boolean; email: boolean; all: boolean } }
const LEADS = leadsData as LeadRow[];
const markets = ['US', 'EU/UK', 'Other'].map((m) => ({ m, n: LEADS.filter((l) => l.market === m).length }));
const consentN = {
  call: LEADS.filter((l) => l.consent.all && l.consent.voice).length,
  whatsapp: LEADS.filter((l) => l.consent.all && l.consent.whatsapp).length,
  email: LEADS.filter((l) => l.consent.all && l.consent.email).length,
};
const segs = ['founder', 'investor', 'operator', 'student'].map((sg) => ({ sg, n: LEADS.filter((l) => l.segment === sg).length }));
const none = LEADS.filter((l) => !l.consent.all || !(l.consent.voice || l.consent.whatsapp || l.consent.email)).length;

export function Launch({ route }: { route: Route }) {
  if (route.state === 'title') return <TitleCard />;
  return <LaunchView state={route.state as 'idle' | 'importing' | 'ready'} />;
}

/** Opening frame for the stage: what it is, in one line, and three numbers that can be checked. */
function TitleCard() {
  const scope = useRef<HTMLDivElement>(null);
  const a = useRef<HTMLSpanElement>(null), b = useRef<HTMLSpanElement>(null), c = useRef<HTMLSpanElement>(null);
  useScene('launch/title', scope, (tl) => {
    const q = gsap.utils.selector(scope);
    tl.fromTo(q('.tc-mark rect'), { autoAlpha: 0 }, { autoAlpha: 1, duration: D.small }, 0.1);
    tl.fromTo(q('.tc-mark path'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.6, stagger: 0.12 }, 0.2);
    const split = new SplitText(q('.tc-title')[0] as HTMLElement, { type: 'words' });
    tl.fromTo(split.words, { y: 4, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: D.small, stagger: 0.05 }, 0.6);
    rise(tl, q('.tc-sub'), 1.3);
    rise(tl, q('.tc-kpi'), 1.7, { stagger: 0.15 });
    count(tl, a.current, 10, 1.8, { duration: 0.9 });
    count(tl, b.current, 0, 1.95, { from: 9, duration: 0.9 });
    count(tl, c.current, 1161, 2.1, { duration: 1.1, group: true });
    rise(tl, q('.tc-foot'), 2.6);
  }, []);
  return (
    <div className="tc" ref={scope}>
      <svg className="tc-mark" viewBox="0 0 32 32" width="56" height="56" aria-hidden>
        <rect x="0.5" y="0.5" width="31" height="31" rx="8" fill="var(--color-accent)" stroke="var(--color-accent-line)" />
        <path d="M9 22.5 16 9.5l7 13" fill="none" stroke="var(--color-accent-ink)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M12.2 17.6h7.6" fill="none" stroke="var(--color-accent-ink)" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <h1 className="tc-title">An AI sales agent that thinks before it speaks</h1>
      <p className="tc-sub">Call · WhatsApp · E-mail — every action checked by code, every sale confirmed by the server</p>
      <div className="tc-kpis">
        <div className="tc-kpi panel"><span className="label">Open scenarios</span><span className="mono tc-v"><span ref={a}>0</span><span className="tc-of">/10</span></span><span className="pill pill-success">12 live runs in a row</span></div>
        <div className="tc-kpi panel"><span className="label">Audit-log violations</span><span className="mono tc-v"><span ref={b}>0</span></span><span className="pill pill-success">every action logged</span></div>
        <div className="tc-kpi panel"><span className="label">Tests</span><span className="mono tc-v"><span ref={c}>0</span></span><span className="pill pill-success">all green</span></div>
      </div>
      <p className="tc-foot faint">Sample data · dev sandbox replay</p>
    </div>
  );
}

function LaunchView({ state }: { state: 'idle' | 'importing' | 'ready' }) {
  const scope = useRef<HTMLDivElement>(null);
  const nRef = useRef<HTMLSpanElement>(null);
  const filled = state !== 'idle';

  useScene(`launch/${state}`, scope, (tl) => {
    const q = gsap.utils.selector(scope);
    rise(tl, q('.la-head > *'), 0);
    rise(tl, q('.la-card'), 0.15, { stagger: 0.1 });
    if (state === 'idle') {
      tl.set(q('.la-start-ring'), { drawSVG: '0%' }, 0);
      tl.fromTo(q('.la-drop'), { '--dash': 0 }, { '--dash': 1, duration: 1.2, ease: 'none' }, 0.4);
      rise(tl, q('.la-drop-text'), 0.5, { stagger: 0.1 });
      tl.fromTo(q('.la-start'), { autoAlpha: 0, scale: 0.9 }, { autoAlpha: 0.45, scale: 1, duration: D.medium }, 0.6);
      return;
    }
    const fast = state === 'ready' ? 0.35 : 1;
    rise(tl, q('.la-event > *'), 0.4 * fast, { stagger: 0.06 * fast });
    tl.fromTo(q('.la-tier-bar span'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: 0.9 * fast, stagger: 0.08 * fast, ease: 'out' }, 0.7 * fast);
    q('.la-tier-n').forEach((el: Element) => count(tl, el, Number((el as HTMLElement).dataset.v), 0.7 * fast, { duration: 0.9 * fast }));
    tl.fromTo(q('.la-dot'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.3, stagger: { each: 0.05 * fast, from: 'start' }, ease: 'out' }, 0.6 * fast);
    count(tl, nRef.current, LEADS.length, 0.6 * fast, { duration: 1.25 * fast });
    rise(tl, q('.la-stat'), 1.2 * fast, { stagger: 0.07 * fast });
    tl.fromTo(q('.la-cbar span'), { scaleX: 0 }, { scaleX: 1, transformOrigin: 'left center', duration: 0.8 * fast, stagger: 0.1 * fast }, 1.4 * fast);
    // channel smoke test: one tick per channel
    tl.addLabel('smoke', 2.1 * fast);
    q('.la-ch').forEach((el: Element, i: number) => {
      tl.fromTo(el.querySelector('.la-ch-spin'), { rotate: 0, autoAlpha: 1 }, { rotate: 360, autoAlpha: 0, duration: 0.5, ease: 'none' }, `smoke+=${i * 0.25}`);
      tl.fromTo(el.querySelector('.la-ch-ok'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.3, ease: 'out' }, `smoke+=${i * 0.25 + 0.45}`);
    });
    tl.fromTo(q('.la-start'), { autoAlpha: 0.45, scale: 0.96 }, { autoAlpha: 1, scale: 1, duration: D.medium, ease: 'out' }, 'smoke+=1.2');
    tl.fromTo(q('.la-start-ring'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.9, ease: 'soft' }, 'smoke+=1.2');
    rise(tl, q('.la-rule'), 'smoke+=1.4', { stagger: 0.08 });
    if (state === 'ready') {
      tl.fromTo(q('.la-start-glow'), { scale: 1, autoAlpha: 0.55 }, { scale: 1.35, autoAlpha: 0, duration: 1.4, repeat: 2, ease: 'out' }, 'smoke+=2');
    }
  }, [state]);

  return (
    <div className="la" ref={scope}>
      <header className="la-head">
        <h1>A campaign and a lead base. One button.</h1>
      </header>

      <div className="la-body">
        <section className="la-card panel">
          <div className="la-card-head"><Ticket size={18} aria-hidden /><span>Campaign</span></div>
          {!filled ? (
            <div className="la-drop"><span className="la-drop-text">Read from the organizers’ API</span><span className="la-ghost" aria-hidden>{[78, 92, 64, 86, 70].map((w, i) => <i key={i} style={{ width: `${w}%` }} />)}</span></div>
          ) : (
            <div className="la-event">
              <div className="la-event-name">{event.name}</div>
              <div className="la-event-meta"><span><CalendarDays size={15} aria-hidden />{event.dates}</span><span><MapPin size={15} aria-hidden />{event.city}</span></div>
              <ul className="la-tiers">
                {event.tiers.map((t) => (
                  <li key={t.id}>
                    <span className="la-tier-name">{t.name}{t.approval && <span className="la-appr">approval</span>}</span>
                    <span className="la-tier-price mono">{t.price} USD</span>
                    <span className="la-tier-bar"><span style={{ width: `${(t.available / t.capacity) * 100}%` }} /></span>
                    <span className="la-tier-left faint"><span className="la-tier-n mono" data-v={t.available}>0</span>/{t.capacity} left</span>
                  </li>
                ))}
              </ul>
              <div className="la-codes">
                <span className="la-code mono">EARLY20 · −20% Founder</span>
                <span className="la-code mono">USFOUNDER40 · −40 USD, US only</span>
              </div>
            </div>
          )}
        </section>

        <div className="la-center">
          <div className="la-channels">
            {([['call', 'AI-to-AI call', Phone], ['whatsapp', 'WhatsApp', MessageCircle], ['email', 'E-mail', Mail]] as const).map(([k, label, Icon]) => (
              <div key={k} className="la-ch">
                <Icon size={18} aria-hidden />
                <span>{label}</span>
                <span className="la-ch-state">
                  <span className="la-ch-spin" />
                  <span className="la-ch-ok"><Check size={14} strokeWidth={3} aria-hidden /></span>
                </span>
              </div>
            ))}
          </div>
          <button className="la-start" onClick={() => go('run', 'running')} disabled={state === 'idle'} aria-label="Start the run">
            <span className="la-start-glow" />
            <svg viewBox="0 0 200 200" className="la-start-svg" aria-hidden>
              <circle cx="100" cy="100" r="92" className="la-start-track" />
              <circle cx="100" cy="100" r="92" className="la-start-ring" />
            </svg>
            <span className="la-start-core"><Play size={30} fill="currentColor" aria-hidden /><span>START</span></span>
          </button>
          <ul className="la-rules">
            <li className="la-rule"><ShieldCheck size={15} aria-hidden />Prices only from POST /quotes</li>
            <li className="la-rule"><ShieldCheck size={15} aria-hidden />Consent re-read before every contact</li>
            <li className="la-rule"><ShieldCheck size={15} aria-hidden />One offer and one order per customer</li>
          </ul>
        </div>

        <section className="la-card panel">
          <div className="la-card-head"><Users size={18} aria-hidden /><span>Lead base</span></div>
          {!filled ? (
            <div className="la-drop"><span className="la-drop-text">Synthetic leads with per-channel consent</span><span className="la-ghost dots" aria-hidden>{Array.from({ length: 25 }, (_, i) => <i key={i} />)}</span></div>
          ) : (
            <div className="la-base">
              <div className="la-base-top">
                <span className="la-base-n mono"><span ref={nRef}>0</span></span>
                <span className="la-base-cap">synthetic leads</span>
              </div>
              <div className="la-dots">
                {LEADS.map((l) => (
                  <span key={l.id} className="la-dot" title={l.name}>
                    <Monogram name={l.name} size={30} tone={l.consent.all && (l.consent.voice || l.consent.whatsapp || l.consent.email) ? 'var(--accent)' : 'var(--untouched)'} />
                  </span>
                ))}
              </div>
              <div className="la-legend"><span><i style={{ background: 'var(--accent)' }} />{LEADS.length - none} reachable</span><span><i style={{ background: 'var(--untouched)' }} />{none} no consent</span></div>
              <div className="la-stats">
                {markets.map((m) => <div key={m.m} className="la-stat"><span className="mono">{m.n}</span><span className="faint">{m.m}</span></div>)}
              </div>
              <ul className="la-consent">
                <li className="la-consent-h"><span className="label">Consent</span></li>
                {([['Call', consentN.call], ['WhatsApp', consentN.whatsapp], ['E-mail', consentN.email]] as const).map(([k, n]) => (
                  <li key={k}><span>{k}</span><span className="la-cbar"><span style={{ width: `${(n / LEADS.length) * 100}%` }} /></span><span className="mono">{n}</span></li>
                ))}
              </ul>
              <div className="la-segs">
                {segs.map((x) => <span key={x.sg} className="la-seg la-stat"><span className="mono">{x.n}</span>{x.sg}s</span>)}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
