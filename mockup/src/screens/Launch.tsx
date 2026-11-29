import { useEffect, useRef, useState } from 'react';
import { Users, Phone, MessageCircle, Mail, Check, Play, Ticket, ChevronDown, Upload } from 'lucide-react';
import { go, type Route } from '../lib/store';
import { gsap, D, rise } from '../lib/motion';
import { useScene } from '../lib/mock';
import event from '../data/event.json';
import leadsData from '../data/leads.json';
import './launch.css';

interface LeadRow { id: string; name: string; market: string; segment: string; outcome: string; consent: { voice: boolean; whatsapp: boolean; email: boolean; all: boolean } }
const LEADS = leadsData as LeadRow[];
const markets = ['US', 'EU/UK', 'Other'].map((m) => ({ m, n: LEADS.filter((l) => l.market === m).length }));
const none = LEADS.filter((l) => !l.consent.all || !(l.consent.voice || l.consent.whatsapp || l.consent.email)).length;
const CODES = ['EARLY20 · −20% Founder', 'USFOUNDER40 · −40 USD, US only'];
const FIELDS = ['name', 'market', 'segment', 'language', 'consent per channel'];

type Channel = 'call' | 'whatsapp' | 'email';
// short labels as in the top bar; the full name is the chip's accessible name
const CHANNELS = [['call', 'Call', 'AI-to-AI call', Phone], ['whatsapp', 'WhatsApp', 'WhatsApp', MessageCircle], ['email', 'E-mail', 'E-mail', Mail]] as const;
type Menu = 'campaign' | 'leads' | null;
type State = 'idle' | 'importing' | 'ready';

export function Launch({ route }: { route: Route }) {
  const state = route.state as State;
  // a new phase starts from its own picks (the presenter and the section bar jump between phases)
  return <LaunchView key={state} state={state} />;
}

/**
 * Two pickers and one button. The campaign picker holds the campaign's products and the channels to use;
 * the lead base picker holds what was read from the base. Both are loaded from the organizers' API here;
 * the upload zone is where any file (md, pdf, doc, xlsx) will go later.
 */
function LaunchView({ state }: { state: State }) {
  const scope = useRef<HTMLDivElement>(null);
  const pickers = useRef<HTMLDivElement>(null);
  const filled = state !== 'idle';
  const [camp, setCamp] = useState(filled);
  const [base, setBase] = useState(filled);
  const [open, setOpen] = useState<Menu>(state === 'importing' ? 'campaign' : null);
  const [on, setOn] = useState<Record<Channel, boolean>>({ call: true, whatsapp: true, email: true });
  const nOn = Object.values(on).filter(Boolean).length;
  const ready = camp && base;

  // close on a click outside the pickers or on Esc
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!pickers.current?.contains(e.target as Node)) setOpen(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  // picked both by hand on the empty screen: the button wakes up
  useEffect(() => {
    if (state !== 'idle' || !ready) return;
    const q = gsap.utils.selector(scope);
    gsap.to(q('.la-start'), { autoAlpha: 1, scale: 1, duration: D.medium, ease: 'out' });
    gsap.fromTo(q('.la-start-ring'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.9, ease: 'soft' });
  }, [ready, state]);

  useScene(`launch/${state}`, scope, (tl) => {
    const q = gsap.utils.selector(scope);
    rise(tl, q('.la-head > *'), 0);
    rise(tl, q('.la-pick'), 0.15, { stagger: 0.08 });
    if (state === 'idle') {
      tl.set(q('.la-start-ring'), { drawSVG: '0%' }, 0);
      tl.fromTo(q('.la-start'), { autoAlpha: 0, scale: 0.9 }, { autoAlpha: 0.45, scale: 1, duration: D.medium }, 0.4);
      return;
    }
    const fast = state === 'ready' ? 0.35 : 1;
    if (state === 'importing') {
      // the campaign opens: what was read from it, then a smoke test per channel
      rise(tl, q('.la-pop-sec'), 0.5, { stagger: 0.12 });
      rise(tl, q('.la-prod'), 0.75, { stagger: 0.06 });
    }
    tl.addLabel('smoke', 1.3 * fast);
    q('.la-chip').forEach((el: Element, i: number) => {
      tl.fromTo(el.querySelector('.la-ch-spin'), { rotate: 0, autoAlpha: 1 }, { rotate: 360, autoAlpha: 0, duration: 0.5, ease: 'none' }, `smoke+=${i * 0.25}`);
      tl.fromTo(el.querySelector('.la-ch-ok'), { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.3, ease: 'out' }, `smoke+=${i * 0.25 + 0.45}`);
    });
    tl.fromTo(q('.la-start'), { autoAlpha: 0.45, scale: 0.96 }, { autoAlpha: 1, scale: 1, duration: D.medium, ease: 'out' }, 'smoke+=1.2');
    tl.fromTo(q('.la-start-ring'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.9, ease: 'soft' }, 'smoke+=1.2');
    if (state === 'ready') {
      tl.fromTo(q('.la-start-glow'), { scale: 1, autoAlpha: 0.55 }, { scale: 1.35, autoAlpha: 0, duration: 1.4, repeat: 2, ease: 'out' }, 'smoke+=2');
    }
  }, [state]);

  const toggle = (m: Exclude<Menu, null>) => setOpen((o) => (o === m ? null : m));
  const flip = (c: Channel) => setOn((s) => (s[c] && nOn === 1 ? s : { ...s, [c]: !s[c] }));

  return (
    <div className={`la${open ? ' has-menu' : ''}`} ref={scope}>
      <header className="la-head">
        <h1>A campaign and a lead base. One button.</h1>
      </header>

      <div className="la-body">
        <div className="la-pickers" ref={pickers}>
          {/* Campaign */}
          <div className="la-pick">
            <button className={`la-trigger${open === 'campaign' ? ' is-open' : ''}`} onClick={() => toggle('campaign')} aria-expanded={open === 'campaign'} aria-haspopup="dialog">
              <Ticket size={18} aria-hidden className="la-trigger-ic" />
              <span className="la-trigger-text">
                <span className="la-trigger-label">Campaign</span>
                <span className={`la-trigger-value${camp ? '' : ' is-empty'}`}>{camp ? event.name : 'Choose a campaign'}</span>
              </span>
              {camp && <span className="la-trigger-meta">{event.tiers.length} passes · {nOn} channels</span>}
              <ChevronDown size={18} aria-hidden className="la-chev" />
            </button>
            {open === 'campaign' && (
              <div className="la-pop" role="dialog" aria-label="Campaign">
                <div className="la-pop-sec">
                  <button className={`la-item${camp ? ' is-on' : ''}`} onClick={() => setCamp(true)}>
                    <span className="la-item-text">
                      <span className="la-item-name">{event.name}</span>
                      <span className="la-item-meta">{event.city} · {event.dates} · organizers’ API</span>
                    </span>
                    {camp && <Check size={16} strokeWidth={2.5} aria-hidden className="la-item-check" />}
                  </button>
                  <div className="la-add" aria-disabled>
                    <Upload size={16} aria-hidden />
                    <span>Add a campaign</span>
                    <span className="la-add-types">.md · .pdf · .docx · .xlsx</span>
                  </div>
                </div>
                {camp && (
                  <>
                    <div className="la-pop-sec">
                      <span className="label">Products</span>
                      <div className="la-prods">
                        {event.tiers.map((t) => (
                          <div key={t.id} className="la-prod">
                            <span className="la-prod-name">{t.name.replace(' Pass', '')}{t.approval && <span className="la-appr" title="Needs approval">approval</span>}</span>
                            <span className="la-prod-price mono">{t.price} <span className="faint">USD</span></span>
                          </div>
                        ))}
                      </div>
                      <div className="la-codes">{CODES.map((c) => <span key={c} className="la-code mono">{c}</span>)}</div>
                    </div>
                    <div className="la-pop-sec">
                      <span className="label">Channels</span>
                      <div className="la-chips">
                        {CHANNELS.map(([k, label, full, Icon]) => (
                          <button key={k} className={`la-chip${on[k] ? ' is-on' : ''}`} onClick={() => flip(k)} aria-pressed={on[k]} aria-label={full} title={full}>
                            <Icon size={16} aria-hidden />
                            <span className="la-chip-label">{label}</span>
                            <span className="la-ch-state">
                              <span className="la-ch-spin" />
                              <span className="la-ch-ok"><Check size={12} strokeWidth={3} aria-hidden /></span>
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Lead base */}
          <div className="la-pick">
            <button className={`la-trigger${open === 'leads' ? ' is-open' : ''}`} onClick={() => toggle('leads')} aria-expanded={open === 'leads'} aria-haspopup="dialog">
              <Users size={18} aria-hidden className="la-trigger-ic" />
              <span className="la-trigger-text">
                <span className="la-trigger-label">Lead base</span>
                <span className={`la-trigger-value${base ? '' : ' is-empty'}`}>{base ? 'Sandbox leads' : 'Choose a lead base'}</span>
              </span>
              {base && <span className="la-trigger-meta">{LEADS.length} leads · {LEADS.length - none} reachable</span>}
              <ChevronDown size={18} aria-hidden className="la-chev" />
            </button>
            {open === 'leads' && (
              <div className="la-pop la-pop-end" role="dialog" aria-label="Lead base">
                <div className="la-pop-sec">
                  <button className={`la-item${base ? ' is-on' : ''}`} onClick={() => setBase(true)}>
                    <span className="la-item-text">
                      <span className="la-item-name">Sandbox leads</span>
                      <span className="la-item-meta">{LEADS.length} synthetic leads · organizers’ API</span>
                    </span>
                    {base && <Check size={16} strokeWidth={2.5} aria-hidden className="la-item-check" />}
                  </button>
                  <div className="la-add" aria-disabled>
                    <Upload size={16} aria-hidden />
                    <span>Add a lead base</span>
                    <span className="la-add-types">.xlsx · .csv · .pdf</span>
                  </div>
                </div>
                {base && (
                  <>
                    <div className="la-pop-sec">
                      <div className="la-nums">
                        <div><span className="mono">{LEADS.length}</span><span className="faint">leads</span></div>
                        <div><span className="mono">{LEADS.length - none}</span><span className="faint">reachable</span></div>
                        <div><span className="mono">{none}</span><span className="faint">no consent</span></div>
                      </div>
                      <div className="la-markets">{markets.map((m) => <span key={m.m}><b className="mono">{m.n}</b> {m.m}</span>)}</div>
                    </div>
                    <div className="la-pop-sec">
                      <span className="label">Fields</span>
                      <div className="la-fields">{FIELDS.map((f) => <span key={f} className="pill pill-neutral">{f}</span>)}</div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        <button className="la-start" onClick={() => go('run', 'running')} disabled={!ready} aria-label="Start the run">
          <span className="la-start-glow" />
          <svg viewBox="0 0 200 200" className="la-start-svg" aria-hidden>
            <circle cx="100" cy="100" r="92" className="la-start-track" />
            <circle cx="100" cy="100" r="92" className="la-start-ring" />
          </svg>
          <span className="la-start-core"><Play size={30} fill="currentColor" aria-hidden /><span>START</span></span>
        </button>
      </div>
    </div>
  );
}
