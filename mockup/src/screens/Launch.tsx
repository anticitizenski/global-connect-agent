import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Users, Phone, MessageCircle, Mail, Check, Play, Ticket, ChevronDown, Upload, FileText, X, ArrowRight } from 'lucide-react';
import { go, type Route } from '../lib/store';
import { gsap, rise } from '../lib/motion';
import { useScene } from '../lib/mock';
import event from '../data/event.json';
import leadsData from '../data/leads.json';
import { useLaunchData } from '../lib/launch-live';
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
type StepId = 'campaign' | 'leads';
type State = 'idle' | 'importing' | 'ready';

/** how long the "reading" bar runs after a pick (QA and Reduce Motion skip it) */
const READ_MS = { campaign: 1800, leads: 1400 };
const quiet = () => {
  const d = document.documentElement.dataset;
  return d.qa === '1' || d.reduced === '1' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
};

export function Launch({ route }: { route: Route }) {
  const state = route.state as State;
  // a new phase starts from its own picks (the presenter and the section bar jump between phases)
  return <LaunchView key={state} state={state} />;
}

/**
 * A short foldable path: 1 Campaign (what it sells, which channels) → 2 Lead base → START.
 * Each step opens below its header, so nothing overlaps; a finished step folds into a one-line summary with a tick,
 * and the next one opens. START appears only at the end of the path.
 * Both inputs come from the organizers' API here; the upload zone lists any added file (reading files is not wired).
 */
function LaunchView({ state }: { state: State }) {
  const scope = useRef<HTMLDivElement>(null);
  const filled = state !== 'idle';
  const [camp, setCamp] = useState(filled);
  const [campDone, setCampDone] = useState(state === 'ready');
  const [base, setBase] = useState(state === 'ready');
  const [baseDone, setBaseDone] = useState(state === 'ready');
  const [open, setOpen] = useState<StepId | null>(state === 'ready' ? null : 'campaign');
  const [reading, setReading] = useState<StepId | null>(null);
  const [on, setOn] = useState<Record<Channel, boolean>>({ call: true, whatsapp: true, email: true });
  const [campFiles, setCampFiles] = useState<Picked[]>([]);
  const [baseFiles, setBaseFiles] = useState<Picked[]>([]);
  const nOn = Object.values(on).filter(Boolean).length;
  const ready = campDone && baseDone;
  // the campaign and the lead base: live from the organizers' API, or the sample (src/lib/launch-live.ts)
  const D = useLaunchData();
  const event = D.event, CODES = D.codes, LEADS = { length: D.leads.n }, none = D.leads.none, markets = D.leads.markets;

  useScene(`launch/${state}`, scope, (tl) => {
    const q = gsap.utils.selector(scope);
    rise(tl, q('.la-head > *'), 0);
    rise(tl, q('.la-step'), 0.12, { stagger: 0.1 });
  }, [state]);

  const pickCampaign = () => {
    if (camp) { setCamp(false); setCampDone(false); return; }
    setCamp(true); setReading('campaign');
  };
  const pickBase = () => {
    if (base) { setBase(false); setBaseDone(false); return; }
    setBase(true); setReading('leads');
  };
  const finishCampaign = () => { setCampDone(true); setOpen(baseDone ? null : 'leads'); };
  const finishBase = () => { setBaseDone(true); setOpen(campDone ? null : 'campaign'); };
  const flip = (c: Channel) => setOn((s) => (s[c] && nOn === 1 ? s : { ...s, [c]: !s[c] }));
  const toggle = (s: StepId) => setOpen((o) => (o === s ? null : s));

  return (
    <div className="la" ref={scope}>
      <header className="la-head">
        <h1>A campaign and a lead base. One button.</h1>
      </header>

      <div className="la-body">
        <ol className="la-steps">
          {/* 1 · Campaign */}
          <li className={`la-step${open === 'campaign' ? ' is-open' : ''}${campDone ? ' is-done' : ''}${!campDone ? ' is-current' : ''}`}>
            <button className="la-step-head" onClick={() => toggle('campaign')} aria-expanded={open === 'campaign'}>
              <StepBadge n={1} done={campDone} />
              <span className="la-step-text">
                <span className="la-step-title"><Ticket size={15} aria-hidden />Campaign</span>
                <span className="la-step-sum">{camp ? `${event.name} · ${D.tiers.length} passes · ${nOn} channels` : 'Choose a campaign and its channels'}</span>
              </span>
              <ChevronDown size={18} aria-hidden className="la-chev" />
            </button>
            <Fold open={open === 'campaign'}>
              <div className="la-sec">
                <button className={`la-item${camp ? ' is-on' : ''}`} onClick={pickCampaign} aria-pressed={camp}>
                  <span className="la-item-text">
                    <span className="la-item-name">{event.name}</span>
                    <span className="la-item-meta">{event.city} · {event.dates} · organizers’ API</span>
                  </span>
                  <span className="la-radio">{camp && <Check size={14} strokeWidth={3} aria-hidden />}</span>
                </button>
                <AddFiles label="Add a campaign" accept=".md,.txt,.pdf,.doc,.docx,.xls,.xlsx,.csv" types=".md · .pdf · .docx · .xlsx" files={campFiles} setFiles={setCampFiles} />
              </div>
              {camp && reading === 'campaign' && <Reading label="Reading products, prices and codes" ms={READ_MS.campaign} onDone={() => setReading(null)} />}
              {camp && reading !== 'campaign' && (
                <Reveal>
                  <div className="la-sec">
                    <span className="label rv">Products</span>
                    <div className="la-prods">
                      {D.tiers.map((t) => (
                        <div key={t.id} className="la-prod rv">
                          <span className="la-prod-name">{t.name.replace(' Pass', '')}</span>
                          <span className="la-prod-price mono">{t.price} <span className="faint">USD</span></span>
                        </div>
                      ))}
                    </div>
                    <div className="la-codes rv">{CODES.map((c) => <span key={c} className="la-code mono">{c}</span>)}</div>
                  </div>
                  <div className="la-sec">
                    <span className="label rv">Channels</span>
                    <div className="la-chips">
                      {CHANNELS.map(([k, label, full, Icon]) => (
                        <button key={k} className={`la-chip rv${on[k] ? ' is-on' : ''}`} onClick={() => flip(k)} aria-pressed={on[k]} aria-label={full} title={full}>
                          <Icon size={16} aria-hidden />
                          <span className="la-chip-label">{label}</span>
                          <span className="la-ch-ok"><Check size={12} strokeWidth={3} aria-hidden /></span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="la-foot rv">
                    <button className="btn btn-primary la-next" onClick={finishCampaign}>
                      {baseDone ? 'Done' : 'Next: lead base'}<ArrowRight size={16} aria-hidden />
                    </button>
                  </div>
                </Reveal>
              )}
            </Fold>
          </li>

          {/* 2 · Lead base */}
          <li className={`la-step${open === 'leads' ? ' is-open' : ''}${baseDone ? ' is-done' : ''}${campDone && !baseDone ? ' is-current' : ''}${!campDone && !baseDone ? ' is-later' : ''}`}>
            <button className="la-step-head" onClick={() => toggle('leads')} aria-expanded={open === 'leads'}>
              <StepBadge n={2} done={baseDone} />
              <span className="la-step-text">
                <span className="la-step-title"><Users size={15} aria-hidden />Lead base</span>
                <span className="la-step-sum">{base ? `Sandbox leads · ${LEADS.length} leads · ${LEADS.length - none} reachable` : 'Choose who to contact'}</span>
              </span>
              <ChevronDown size={18} aria-hidden className="la-chev" />
            </button>
            <Fold open={open === 'leads'}>
              <div className="la-sec">
                <button className={`la-item${base ? ' is-on' : ''}`} onClick={pickBase} aria-pressed={base}>
                  <span className="la-item-text">
                    <span className="la-item-name">Sandbox leads</span>
                    <span className="la-item-meta">{LEADS.length.toLocaleString('en-US')} synthetic leads · organizers’ API{D.live ? ' · live' : ' · sample'}</span>
                  </span>
                  <span className="la-radio">{base && <Check size={14} strokeWidth={3} aria-hidden />}</span>
                </button>
                <AddFiles label="Add a lead base" accept=".xls,.xlsx,.csv,.pdf,.json,.txt" types=".xlsx · .csv · .pdf" files={baseFiles} setFiles={setBaseFiles} />
              </div>
              {base && reading === 'leads' && <Reading label="Reading leads and consent per channel" ms={READ_MS.leads} onDone={() => setReading(null)} />}
              {base && reading !== 'leads' && (
                <Reveal>
                  <div className="la-sec">
                    <div className="la-nums">
                      <div className="rv"><span className="mono">{LEADS.length}</span><span className="faint">leads</span></div>
                      <div className="rv"><span className="mono">{LEADS.length - none}</span><span className="faint">reachable</span></div>
                      <div className="rv"><span className="mono">{none}</span><span className="faint">no consent</span></div>
                    </div>
                    <div className="la-markets rv">{markets.map((m) => <span key={m.m}><b className="mono">{m.n}</b> {m.m}</span>)}</div>
                  </div>
                  <div className="la-sec">
                    <span className="label rv">Fields</span>
                    <div className="la-fields rv">{FIELDS.map((f) => <span key={f} className="pill pill-neutral">{f}</span>)}</div>
                  </div>
                  <div className="la-foot rv">
                    <button className="btn btn-primary la-next" onClick={finishBase}>
                      {campDone ? 'Done' : 'Next: campaign'}<ArrowRight size={16} aria-hidden />
                    </button>
                  </div>
                </Reveal>
              )}
            </Fold>
          </li>
        </ol>

        {/* 3 · START, only at the end of the path */}
        {ready && <Start />}
      </div>
    </div>
  );
}

function StepBadge({ n, done }: { n: number; done: boolean }) {
  return <span className="la-badge" aria-hidden>{done ? <Check size={14} strokeWidth={3} /> : n}</span>;
}

/** a step body that folds open and shut (height animates through grid rows) */
function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div className={`la-fold${open ? ' is-open' : ''}`} aria-hidden={!open}>
      <div className="la-fold-in">{open && <div className="la-fold-pad">{children}</div>}</div>
    </div>
  );
}

/** what was read appears piece by piece (`.rv` children), channel ticks last */
function Reveal({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current || quiet()) return;
    const q = gsap.utils.selector(ref);
    const tl = gsap.timeline();
    tl.fromTo(q('.rv'), { y: 6, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.34, stagger: 0.06, ease: 'out' });
    const oks = q('.la-chip.is-on .la-ch-ok');
    if (oks.length) tl.fromTo(oks, { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.26, stagger: 0.18, ease: 'out' }, '-=0.15');
    return () => { tl.kill(); };
  }, []);
  return <div ref={ref} className="la-reveal">{children}</div>;
}

/** a short "reading" bar after a pick, then the result replaces it */
function Reading({ label, ms, onDone }: { label: string; ms: number; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t = setTimeout(() => done.current(), quiet() ? 0 : ms);
    return () => clearTimeout(t);
  }, [ms]);
  return (
    <div className="la-reading" role="status">
      <span className="la-reading-label">{label}…</span>
      <span className="la-reading-bar"><i style={{ animationDuration: `${ms}ms` }} /></span>
    </div>
  );
}

/**
 * START becomes the run, in three overlapping moves (one view transition, driven step by step):
 *  1. the button itself flies up and turns into the agent badge at the top of the board
 *     (shared element `run-core`: START here, `.rn-orb` on Live run);
 *  2. the path of steps slides up and away, so nothing is covered;
 *  3. the board opens out of the agent badge as a growing circle; the customers then fly out of it.
 * Without View Transitions (or in QA / Reduce Motion) it is a plain switch.
 */
type VT = { ready: Promise<void>; finished: Promise<void> };
function launch(btn: HTMLElement) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => VT };
  if (!doc.startViewTransition || quiet()) { go('run', 'running'); return; }
  const root = document.documentElement;
  const stage = document.querySelector('.stage') as HTMLElement | null;
  btn.style.setProperty('view-transition-name', 'run-core');
  root.classList.add('vt-launch');
  let at = { x: 0, y: 0 };
  const vt = doc.startViewTransition(() => {
    flushSync(() => go('run', 'running', undefined, { plain: true }));
    // where the agent badge landed on the new page, relative to the stage
    const orb = document.querySelector('.rn-orb'), s = stage?.getBoundingClientRect();
    if (orb && s) { const o = orb.getBoundingClientRect(); at = { x: o.left + o.width / 2 - s.left, y: o.top + o.height / 2 - s.top }; }
  });
  vt.ready.then(() => {
    const ease = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
    root.animate({ transform: ['translateY(0)', 'translateY(-56px)'], opacity: [1, 0] },
      { duration: 320, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'both', pseudoElement: '::view-transition-old(stage)' });
    root.animate({ clipPath: [`circle(24px at ${at.x}px ${at.y}px)`, `circle(150% at ${at.x}px ${at.y}px)`] },
      { duration: 760, delay: 260, easing: ease, fill: 'both', pseudoElement: '::view-transition-new(stage)' });
  }).catch(() => {});
  vt.finished.finally(() => root.classList.remove('vt-launch'));
}

/** the button grows out of the end of the path */
function Start() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const q = gsap.utils.selector(el);
    if (quiet()) { gsap.set(q('.la-start-ring'), { drawSVG: '100%' }); return; }
    const tl = gsap.timeline();
    tl.fromTo(q('.la-path'), { scaleY: 0 }, { scaleY: 1, transformOrigin: 'top center', duration: 0.3, ease: 'out' })
      .fromTo(q('.la-start'), { autoAlpha: 0, scale: 0.85 }, { autoAlpha: 1, scale: 1, duration: 0.45, ease: 'out' }, 0.2)
      .fromTo(q('.la-start-ring'), { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.9, ease: 'soft' }, 0.35)
      .fromTo(q('.la-start-glow'), { scale: 1, autoAlpha: 0.5 }, { scale: 1.3, autoAlpha: 0, duration: 1.4, repeat: 2, ease: 'out' }, 1.1);
    return () => { tl.kill(); };
  }, []);
  return (
    <div className="la-go" ref={ref}>
      <span className="la-path" aria-hidden />
      <button className="la-start" onClick={(e) => launch(e.currentTarget)} aria-label="Start the run">
        <span className="la-start-glow" />
        <svg viewBox="0 0 200 200" className="la-start-svg" aria-hidden>
          <circle cx="100" cy="100" r="92" className="la-start-track" />
          <circle cx="100" cy="100" r="92" className="la-start-ring" />
        </svg>
        <span className="la-start-core"><Play size={30} fill="currentColor" aria-hidden /><span>START</span></span>
      </button>
    </div>
  );
}

interface Picked { name: string; size: number }
const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

function AddFiles({ label, accept, types, files, setFiles }: { label: string; accept: string; types: string; files: Picked[]; setFiles: React.Dispatch<React.SetStateAction<Picked[]>> }) {
  const [over, setOver] = useState(false);
  const add = (list: FileList | null) => {
    // copy now: the input's FileList is live and is emptied when the input is reset right after
    const picked = Array.from(list ?? []).map((x) => ({ name: x.name, size: x.size }));
    if (picked.length) setFiles((f) => [...f, ...picked]);
  };
  return (
    <>
      <label
        className={`la-add${over ? ' is-over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
      >
        <input type="file" multiple accept={accept} className="la-add-input" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
        <Upload size={16} aria-hidden />
        <span>{files.length ? 'Add more files' : label}</span>
        <span className="la-add-types">{types}</span>
      </label>
      {files.length > 0 && (
        <ul className="la-files">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`}>
              <FileText size={14} aria-hidden />
              <span className="la-file-name">{f.name}</span>
              <span className="la-file-size">{size(f.size)}</span>
              <button className="la-file-x" aria-label={`Remove ${f.name}`} onClick={() => setFiles((s) => s.filter((_, j) => j !== i))}><X size={14} aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
