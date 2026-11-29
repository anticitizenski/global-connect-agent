import { useEffect, type ReactNode } from 'react';
import { loadLiveTrace } from '../data/live';
import { Radar, MessagesSquare, ShieldCheck, Phone, MessageCircle, Mail, Presentation, X, Check } from 'lucide-react';
import { SCREENS, go, type Route, type ScreenId, usePresenting, setPresenting, useData, setDataMode, setLive } from '../lib/store';
import { SectionBar } from './SectionBar';
import { Segmented } from './Segmented';
import './shell.css';

const ICONS: Record<ScreenId, typeof Radar> = { run: Radar, customer: MessagesSquare, proof: ShieldCheck };

export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden className="mark">
      <rect x="0.5" y="0.5" width="31" height="31" rx="8" fill="var(--color-accent)" stroke="var(--color-accent-line)" />
      <path d="M9 22.5 16 9.5l7 13" fill="none" stroke="var(--color-accent-ink)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12.2 17.6h7.6" stroke="var(--color-accent-ink)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Shell({ route, children, footer }: { route: Route; children: ReactNode; footer?: ReactNode }) {
  const presenting = usePresenting();
  const data = useData();
  useEffect(() => {
    let alive = true;
    const poll = async () => { const t = await loadLiveTrace(); if (alive) setLive(t); };
    poll();
    const id = window.setInterval(poll, 15000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  const apiChange = route.screen === 'run' && route.state === 'apichange';
  return (
    <div className="shell" data-presenting={presenting ? '1' : '0'}>
      <aside className="rail" aria-label="Sections">
        <div className="rail-head">
          <Mark />
          <span className="brand-name">Foresight</span>
        </div>
        <nav className="rail-nav">
          {SCREENS.map((s) => {
            const Icon = ICONS[s.id];
            return (
              <button key={s.id} className="nav-item" aria-current={route.screen === s.id ? 'page' : undefined} onClick={() => go(s.id)} title={s.title}>
                <Icon size={16} strokeWidth={2} aria-hidden />
                <span className="nav-title">{s.title}</span>
              </button>
            );
          })}
        </nav>
        <div className="rail-foot">
          <button className="nav-item present-btn" aria-pressed={presenting} onClick={() => setPresenting(!presenting)} title={presenting ? 'Exit presenter' : 'Presenter mode'}>
            {presenting ? <X size={16} aria-hidden /> : <Presentation size={16} strokeWidth={2} aria-hidden />}
            <span className="nav-title">{presenting ? 'Exit presenter' : 'Presenter'}</span>
            <kbd className="kbd">{presenting ? 'Esc' : 'P'}</kbd>
          </button>
        </div>
      </aside>

      <header className="top">
        <div className="top-run">
          <span className="live"><span className="live-dot" />Sandbox run</span>
          <span className="top-meta">Istanbul 00:41</span>
        </div>
        <div className="top-stats">
          {data.live && (
            <Segmented size="sm" className="data-toggle" label="Data source" value={data.mode} onChange={(v) => setDataMode(v)}
              options={[{ value: 'sample', label: 'Sample' }, { value: 'live', label: 'Live trace' }] as const} />
          )}
          <span className={`pill ${apiChange ? 'pill-warning' : 'pill-success'}`}><Check size={14} strokeWidth={2.4} aria-hidden /><b className="num">{apiChange ? '3/10' : '10/10'}</b> sandbox</span>
          <span className="pill pill-success"><b className="num">0</b> violations</span>
          <span className="channels" aria-label="Channels live">
            <span className="chip" title="AI-to-AI call"><Phone size={14} aria-hidden />Call</span>
            <span className="chip" title="WhatsApp"><MessageCircle size={14} aria-hidden />WhatsApp</span>
            <span className="chip" title="E-mail"><Mail size={14} aria-hidden />E-mail</span>
          </span>
        </div>
      </header>
      {!presenting && <SectionBar route={route} />}
      <main className="stage">{children}</main>
      {footer}
    </div>
  );
}
