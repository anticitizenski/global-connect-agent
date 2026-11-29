import { useEffect, type ReactNode } from 'react';
import { startLive, useLive } from '../lib/live';
import markUrl from '../assets/muztahtasi-mark.svg';
import { Radar, MessagesSquare, ShieldCheck, Presentation, X } from 'lucide-react';
import { SCREENS, go, type Route, type ScreenId, usePresenting, setPresenting, useData, setDataMode } from '../lib/store';
import { SectionBar } from './SectionBar';
import { Segmented } from './Segmented';
import './shell.css';

const ICONS: Record<ScreenId, typeof Radar> = { run: Radar, customer: MessagesSquare, proof: ShieldCheck };

/** the muztahtasi mark (assets/brand/tahtasi-mark.svg of the tahtasi project) */
export function Mark({ size = 28 }: { size?: number }) {
  return <img src={markUrl} width={size} height={size} alt="muztahtasi" className="mark" />;
}

/** Live or sample, always said on screen: the run, how fresh, and the switch (only while the live link answers). */
function DataBadge() {
  const data = useData();
  const l = useLive();
  if (l.up !== true) {
    return <span className="pill pill-warning data-badge" title={l.error ?? ''}>{l.up === null ? 'Connecting to the live run…' : 'Sample data · live link offline'}</span>;
  }
  const s = l.status;
  const w = s?.watcher;
  // how old the shown data is (the time the adapter read it); amber after 30 s so a stall is visible, never a blank
  const age = s?.now ? Math.max(0, Math.round((Date.now() - Date.parse(s.now)) / 1000)) : null;
  const stale = age !== null && age > 30;
  const agent = !w ? 'agent status unknown' : w.fresh && w.process_alive !== false ? 'agent running' : 'agent not reporting';
  return (
    <span className="data-badges">
      {data.mode === 'live'
        ? <span className={`pill ${stale ? 'pill-warning' : 'pill-success'} data-badge`} title={w?.line ?? ''}><i className="live-dot" aria-hidden />Live · run {s?.run.run_id?.slice(0, 8) ?? '—'} · {s?.run.kind ?? ''}{w?.hidden ? ' (hidden)' : ''} · {stale ? `updated ${age! < 120 ? `${age} s` : `${Math.round(age! / 60)} min`} ago` : agent}</span>
        : <span className="pill pill-warning data-badge">Sample data</span>}
      <Segmented size="sm" className="data-toggle" label="Data source" value={data.mode} onChange={(v) => setDataMode(v)}
        options={[{ value: 'live', label: 'Live' }, { value: 'sample', label: 'Sample' }] as const} />
    </span>
  );
}

export function Shell({ route, children, footer }: { route: Route; children: ReactNode; footer?: ReactNode }) {
  const presenting = usePresenting();
  useEffect(() => { startLive(); }, []);
  return (
    <div className="shell" data-presenting={presenting ? '1' : '0'}>
      <aside className="rail" aria-label="Sections">
        <div className="rail-head">
          <button className="mark-btn" onClick={() => go('run', 'idle')} title="Start over: choose the campaign and the lead base" aria-label="Start over: choose the campaign and the lead base"><Mark /></button>
          <span className="brand-name">muztahtasi</span>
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

      {!presenting && (
        <SectionBar route={route} extra={<DataBadge />} />
      )}
      <main className="stage">{children}</main>
      {footer}
    </div>
  );
}
