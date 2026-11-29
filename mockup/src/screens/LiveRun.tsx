// Live run: the running agent, read from the live adapter (src/lib/live.ts). Every number comes from the organizers'
// server (orders, revenue, audit log, lanes), the standing open-scenario check, or the agent's decision trace
// (readiness, the decision feed). Nothing is invented: a value that is not there shows as "—".
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Phone, MessageCircle, Mail, CircleSlash, Hourglass, BadgeCheck, MessagesSquare, Ban, Check, X } from 'lucide-react';
import { go } from '../lib/store';
import { gsap } from '../lib/motion';
import { useLive, fmtUsd, fmtInt, fmtP, hhmm, moveLabel, type BoardLead, type FeedItem, type Lane } from '../lib/live';
import { Monogram } from '../components/ui';
import './run.css';
import './liverun.css';

const LANES: { id: Lane; title: string; sub: string; tone: string; Icon: typeof BadgeCheck }[] = [
  { id: 'sold', title: 'Sold · verified', sub: 'The organizers’ server confirmed the order. Nothing else counts.', tone: 'var(--sold)', Icon: BadgeCheck },
  { id: 'think', title: 'Talking', sub: 'Contacted, no order yet', tone: 'var(--think)', Icon: MessagesSquare },
  { id: 'human', title: 'Human gate', sub: 'A person decides: the agent filed a task in the CRM', tone: 'var(--human)', Icon: Hourglass },
  { id: 'closed', title: 'Declined', sub: 'Said no or asked to stop: the agent stays quiet', tone: 'var(--color-danger)', Icon: Ban },
  { id: 'untouched', title: 'Not contacted', sub: 'Not reached yet, or no consent on any channel', tone: 'var(--untouched)', Icon: CircleSlash },
];
const TIER: Record<string, string> = { pass_founder: 'Founder', pass_community: 'Community', pass_investor: 'Investor', pass_student: 'Student' };
const CH = { call: Phone, whatsapp: MessageCircle, email: Mail } as const;
const CH_NAME = { call: 'call', whatsapp: 'WhatsApp', email: 'e-mail' } as const;
/** cards drawn at first in a lane; scrolling near the bottom draws the next batch (all customers, light DOM) */
const BATCH = 40;

export function LiveRun() {
  const { status: s, board, feed } = useLive();
  const srv = s?.server;
  const sc = s?.scenarios;
  const w = s?.watcher;
  const tr = s?.trace;
  const scope = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ id: string; left: number; top: number } | null>(null);
  const hoverAt = useCallback((el: HTMLElement | null, id?: string) => setHover(el && id ? placeCard(el, boardRef.current, id) : null), []);

  const byLane = useMemo(() => {
    const m: Record<Lane, BoardLead[]> = { sold: [], think: [], human: [], closed: [], untouched: [] };
    for (const l of board?.leads ?? []) m[l.lane]?.push(l);
    for (const k of Object.keys(m) as Lane[]) m[k].sort((a, b) => String(b.last_at ?? '').localeCompare(String(a.last_at ?? '')) || a.id.localeCompare(b.id));
    return m;
  }, [board]);
  const total = srv?.leads ?? board?.leads.length ?? null;
  const audit = srv?.audit_entries ?? null;
  const agentLive = !!w?.fresh && w?.process_alive !== false;
  const recent = tr?.agree.recent_n ? `${tr.agree.recent_same} of the last ${tr.agree.recent_n}` : null;
  // what the agent is doing right now, in plain words: working (decisions this minute) or waiting for replies
  const perMin = tr?.last_min ?? 0, per10 = tr?.last_10_min ?? 0;
  // a customer event (message, call) in the last 90 s means the agent is on it; otherwise nobody is writing
  const ev = w?.last_event;
  const customerJustWrote = !!ev && /^(message|call|simulation|lead)\./.test(ev.type) && ev.age_s < 90;
  const doing = !agentLive ? 'Agent not reporting' : perMin > 0 || customerJustWrote ? 'Working now' : 'Ready';
  // why the rest were not contacted, from the data: the pass they want is sold out, or no consent on any channel
  const why = useMemo(() => {
    const soldOut = new Map((srv?.seats ?? []).filter((x) => x.available === 0 || x.state === 'sold_out').map((x) => [x.tier_id, TIER[x.tier_id] ?? x.tier_id]));
    const rest = byLane.untouched;
    const noConsent = rest.filter((l) => !l.consent || l.consent.opted_out_all || !(l.consent.voice || l.consent.whatsapp || l.consent.email)).length;
    const byTier = new Map<string, number>();
    for (const l of rest) if (!(!l.consent || l.consent.opted_out_all || !(l.consent.voice || l.consent.whatsapp || l.consent.email)) && soldOut.has(l.tier ?? '')) byTier.set(soldOut.get(l.tier!)!, (byTier.get(soldOut.get(l.tier!)!) ?? 0) + 1);
    const sold = [...byTier.values()].reduce((a, n) => a + n, 0);
    const notYet = rest.length - sold - noConsent;
    const parts: string[] = [];
    if (sold) parts.push(`the pass they want is sold out (${[...byTier].map(([k, n]) => `${k} ${fmtInt(n)}`).join(', ')})`);
    if (noConsent) parts.push(`${fmtInt(noConsent)} gave no consent on any channel`);
    if (notYet > 0) parts.push(`${fmtInt(notYet)} not reached yet`);
    const short = [sold ? 'pass sold out' : null, noConsent ? 'no consent' : null, notYet > 0 ? 'not reached yet' : null].filter(Boolean).join(', ');
    return { total: board?.leads.length ?? 0, rest: rest.length, text: parts.join('; '), short };
  }, [byLane, srv?.seats, board]);
  const lastAgo = tr?.last_at ? Math.max(0, Math.round((Date.parse(s?.now ?? new Date().toISOString()) - Date.parse(tr.last_at)) / 60000)) : null;

  return (
    <div className="rn lr" ref={scope}>
      <header className="rn-head">
        <div className="fs-title">
          <h1>{fmtInt(total)} customers, one agent, {audit === null ? '—' : audit === 0 ? 'zero' : fmtInt(audit)} violations</h1>
        </div>
        <div className="lr-kpibox">
        <div className="rn-kpis">
          <Kpi label="Confirmed" title={`Confirmed orders on the organizers’ server · read ${srv?.age_s ?? '—'} s ago`}>
            <span style={{ color: 'var(--sold)' }}><Count value={srv?.confirmed_revenue_usd} format={fmtUsd} /></span><span className="rn-unit"> USD</span>
          </Kpi>
          <Kpi label="Orders" title="Orders the organizers’ server confirmed"><Count value={srv?.confirmed_orders} format={fmtInt} /></Kpi>
          <Kpi label="Open scenarios" title={sc ? `Scored by the organizers’ server at ${sc.at_local} (every 10 min) · policy ${sc.policy_pct} % · quote accuracy ${sc.quote_accuracy_pct} %` : 'no check yet'}>
            <span style={{ color: sc?.ok ? 'var(--sold)' : sc ? 'var(--color-danger)' : undefined }}>{sc?.passed ?? '—'}<span className="rn-unit"> / {sc?.total ?? '—'}</span></span>
          </Kpi>
          <Kpi label="Audit log" title="Entries in the organizers’ violations log for this run">
            <span style={{ color: audit === 0 ? 'var(--sold)' : audit ? 'var(--color-danger)' : undefined }}>{audit === null ? '—' : fmtInt(audit)}</span>
          </Kpi>
        </div>
        <span className="lr-fresh" title={`Read from the organizers’ server every minute${sc?.at_local ? `; open scenarios scored at ${sc.at_local.slice(11, 16)} (every 10 min)` : ''}`}>{srv?.fetched_at ? (srv.from_snapshot && /closed/i.test(srv.error ?? '') ? <>Organizers closed the API · last read <b>{hhmm(srv.fetched_at).slice(0, 5)}</b></> : srv.from_snapshot ? <>Organizers’ server unreachable · last read <b>{hhmm(srv.fetched_at).slice(0, 5)}</b></> : <>Organizers’ server · <b>{hhmm(srv.fetched_at)}</b></>) : 'Reading the organizers’ server…'}</span>
        </div>
      </header>

      <div className="rn-body lr-body">
        <section className="rn-board lr-board" ref={boardRef}>
          <div className="rn-orb-row lr-orb-row">
            <div className="rn-orb" style={{ ['viewTransitionName' as string]: 'run-core' }}>
              <span className={`rn-orb-ring${agentLive ? ' lr-ring' : ''}`} />
              <span className="rn-orb-core"><svg viewBox="0 0 32 32" width="20" height="20" aria-hidden><path d="M9 22.5 16 9.5l7 13" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /><path d="M12.2 17.6h7.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg></span>
              <span className="rn-orb-text">{doing}</span>
            </div>
            <div className="lr-mode" title={[why.rest ? `${fmtInt(why.rest)} customers were not contacted on purpose: ${why.text}.` : '', w?.minion?.mode === 'control' ? 'Minion, our decision model, picks each move.' : `Our rules pick each move; Minion, our decision model, only shadows them${recent ? ` (same choice in ${recent})` : ''}.`].join(' ').trim()}>
              <span>
                {perMin > 0 ? <><b>{perMin}</b> decision{perMin === 1 ? '' : 's'} in the last minute</>
                  : customerJustWrote ? <>A customer just wrote · answering</>
                  : <>No customer writing now{tr?.last_at ? <> · last decision <b>{hhmm(tr.last_at).slice(0, 5)}</b></> : null}</>}
              </span>
              {why.total > 0 && <span className="faint">{fmtInt(why.total - why.rest)} reached{why.rest ? ` · ${fmtInt(why.rest)} skipped: ${why.short}` : ''}</span>}
            </div>
          </div>
          <div className="rn-lanes lr-lanes">
            {LANES.map((ln) => {
              const list = byLane[ln.id];
              return (
                <div key={ln.id} className="rn-lane" data-lane={ln.id}>
                  <div className="rn-lane-head" style={{ ['--tone' as string]: ln.tone }} title={ln.sub}>
                    <div className="rn-lane-title"><ln.Icon size={16} aria-hidden /><span>{ln.title}</span><span className="rn-lane-n mono">{board ? <Count value={board.counts[ln.id] ?? 0} format={fmtInt} /> : '—'}</span></div>
                  </div>
                  <LaneCards list={list} tone={ln.tone} loading={!board} onHover={hoverAt} lane={LANES.indexOf(ln)} />
                </div>
              );
            })}
          </div>
          {hover && (() => {
            const l = board?.leads.find((x) => x.id === hover.id);
            return l ? <HoverCard l={l} left={hover.left} top={hover.top} /> : null;
          })()}
        </section>

        <aside className="rn-feed panel lr-feed" aria-label="Decisions, live">
          <div className="rn-feed-head">
            <span className="rn-feed-title">Decisions · live</span>
            <span className="tag" title="Decisions in the trace of this run">{fmtInt(tr?.decisions)}</span>
          </div>
          <ol className="lr-events" data-clip-ok>
            {feed.map((it) => <FeedRow key={it.seq} it={it} />)}
            {!feed.length && <li className="faint lr-empty">No decision recorded on this run yet.</li>}
          </ol>
          <div className="rn-summary lr-summary" aria-label="Outcomes">
            <div className="rn-sbar">{LANES.map((ln) => (board?.counts[ln.id] ?? 0) > 0 && <span key={ln.id} style={{ flexGrow: board!.counts[ln.id], background: ln.tone }} title={`${ln.title}: ${board!.counts[ln.id]}`} />)}</div>
            <div className="rn-slegend">{LANES.map((ln) => <span key={ln.id} title={ln.title}><i style={{ background: ln.tone }} /><b className="num">{fmtInt(board?.counts[ln.id] ?? 0)}</b></span>)}</div>
          </div>
        </aside>
      </div>
    </div>
  );
}

/** One lane: every customer in it, scrollable. Draws BATCH cards and the next batch when scrolled near the bottom;
 *  memoized, so the decision feed (every 3 s) does not redraw a thousand cards. */
const LaneCards = memo(function LaneCards({ list, tone, loading, onHover, lane }: { list: BoardLead[]; tone: string; loading: boolean; onHover: (el: HTMLElement | null, id?: string) => void; lane: number }) {
  // the first drawing of the board: cards arrive in a wave, lane by lane; later a card that arrives (a customer moved
  // into this lane, say from Talking to Sold) rises in on its own at the top
  const first = useRef(true);
  useEffect(() => { if (list.length) first.current = false; }, [list.length > 0]);
  const [shown, setShown] = useState(BATCH);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (shown < list.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 200) setShown((n) => n + BATCH);
    onHover(null);
  };
  return (
    <div className="lr-cards" onScroll={onScroll} tabIndex={-1}>
      {list.slice(0, shown).map((l, i) => (
        <button key={l.id} className="lr-tok" data-lane={l.lane} onClick={() => go('customer', l.id, 'chat')}
          style={{ animationDelay: first.current ? `${lane * 90 + Math.min(i, 14) * 45}ms` : '0ms' }}
          onMouseEnter={(e) => onHover(e.currentTarget, l.id)} onMouseLeave={() => onHover(null)}
          onFocus={(e) => onHover(e.currentTarget, l.id)} onBlur={() => onHover(null)}>
          <Monogram name={l.name} size={26} tone={tone} />
          <span className="rn-tok-main">
            <span className="rn-tok-name">{l.name}</span>
            <span className="rn-tok-meta faint">
              {l.order && /^confirmed/.test(l.order.state) ? <span className="lr-stamp mono" title={`${fmtUsd(l.order.amount)} USD, confirmed by the server`}>✓ {fmtUsd(l.order.amount)}</span>
                : <>{TIER[l.tier ?? ''] ?? l.segment ?? ''}{l.readiness?.p != null ? <> · <span className="mono">{fmtP(l.readiness.p)}</span></> : null}</>}
            </span>
          </span>
        </button>
      ))}
      {shown < list.length && <button className="lr-more faint" onClick={() => setShown((n) => n + BATCH * 3)}>{fmtInt(list.length - shown)} more · scroll</button>}
      {loading && <span className="lr-more faint">reading the run…</span>}
    </div>
  );
});

/** A number that counts to its value: from 0 the first time, from the old value when it changes (respects Reduce Motion). */
function Count({ value, format }: { value: number | null | undefined; format: (v: number) => string }) {
  const [shown, setShown] = useState<number | null>(null);
  const from = useRef(0);
  useEffect(() => {
    if (typeof value !== 'number') return;
    const quiet = window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.qa === '1';
    if (quiet) { setShown(value); from.current = value; return; }
    const start = performance.now(), a = from.current, dur = a === 0 ? 1400 : 700;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / dur), e = 1 - Math.pow(1 - k, 3);
      setShown(a + (value - a) * e);
      if (k < 1) raf = requestAnimationFrame(step); else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  if (typeof value !== 'number') return <>—</>;
  const v = shown ?? 0;
  return <>{format(Number.isInteger(value) ? Math.round(v) : Math.round(v * 100) / 100)}</>;
}

function Kpi({ label, title, children }: { label: string; title?: string; children: React.ReactNode }) {
  return <div className="rn-kpi" title={title}><span className="label">{label}</span><span className="mono rn-kpi-v">{children}</span></div>;
}

/** One decision, read like scripts/explain.js: in shadow the customer got the rules' move; Minion's is a proposal. */
function FeedRow({ it }: { it: FeedItem }) {
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (ref.current && document.documentElement.dataset.qa !== '1') gsap.fromTo(ref.current, { autoAlpha: 0, y: -4 }, { autoAlpha: 1, y: 0, duration: 0.25, ease: 'out' });
  }, []);
  const Icon = CH[it.channel] ?? MessageCircle;
  const r = it.readiness;
  const above = r.p != null && r.threshold != null && r.p >= r.threshold;
  const line = it.customer_line_en && it.customer_line_en !== it.customer_line ? it.customer_line_en : it.customer_line;
  const shadow = it.mode === 'shadow';
  return (
    <li ref={ref} className="lr-ev" role="button" tabIndex={0} onClick={() => go('customer', it.lead_id, 'chat')} onKeyDown={(e) => { if (e.key === 'Enter') go('customer', it.lead_id, 'chat'); }}
      title={it.reason ? `${shadow ? 'Minion: ' : ''}${it.reason}` : undefined}>
      <div className="lr-ev-top">
        <span className="lr-ev-who"><Icon size={13} aria-hidden /><b>{it.lead_name ?? it.lead_id}</b></span>
        <span className="faint mono">{hhmm(it.at)} · turn {it.turn}</span>
      </div>
      {line && <p className="lr-ev-line">“{line}”</p>}
      {it.heard.length > 0 && <p className="lr-ev-heard faint">heard: {it.heard.map((h) => `${h.label} (${h.delta > 0 ? '+' : ''}${Math.round(h.delta * 100)} pts)`).join(', ')}</p>}
      <div className="lr-ev-ready">
        <span className="mono">{fmtP(r.prev)} → <b>{fmtP(r.p)}</b></span>
        <span className="lr-ev-bar" aria-hidden><i className={above ? 'is-over' : ''} style={{ width: `${Math.min(100, (r.p ?? 0) * 100)}%` }} /><em style={{ left: `${Math.min(100, (r.threshold ?? 0) * 100)}%` }} /></span>
        <span className="faint">line {fmtP(r.threshold)}</span>
      </div>
      {it.foresight.n_futures != null && <p className="lr-ev-fs faint">{fmtInt(it.foresight.n_futures)} futures · {fmtInt(it.foresight.n_messages)} simulated messages · {it.foresight.ms} ms</p>}
      <div className="lr-ev-move">
        <span className="lr-sent">{moveLabel(it.move.executed)}</span>
        <span className="faint">{shadow ? 'chosen by the hand-written rules' : 'chosen by Minion'}</span>
      </div>
      {shadow && (
        <p className={`lr-ev-minion${it.move.differs ? ' differs' : ''}`}>
          {it.move.differs ? <>Minion would: <b>{moveLabel(it.move.minion).toLowerCase()}</b> (shadow, not sent)</> : <><Check size={12} strokeWidth={3} aria-hidden /> Minion agrees</>}
        </p>
      )}
      {it.outcome?.label && (
        <p className="lr-ev-out faint">↳ customer then: {it.outcome.label}{it.prediction && typeof it.outcome.hit === 'boolean' ? (it.outcome.hit ? <> <Check size={11} aria-label="as expected" /></> : <> <X size={11} aria-label="not as expected" /></>) : null}</p>
      )}
    </li>
  );
}

const CARD_W = 272, CARD_H = 176;
function placeCard(tok: HTMLElement, board: HTMLElement | null, id: string) {
  if (!board) return null;
  const t = tok.getBoundingClientRect(), b = board.getBoundingClientRect();
  let left = t.right - b.left + 8;
  if (left + CARD_W > b.width) left = t.left - b.left - CARD_W - 8;
  const top = Math.max(0, Math.min(t.top - b.top - 8, b.height - CARD_H));
  return { id, left: Math.max(0, left), top };
}

/** Readiness only from the agent's trace (the latest decision for this customer); "—" when none was recorded. */
function HoverCard({ l, left, top }: { l: BoardLead; left: number; top: number }) {
  const lane = LANES.find((x) => x.id === l.lane)!;
  const r = l.readiness;
  const p = r?.p ?? null, line = r?.threshold ?? null;
  const chans: [keyof typeof CH, boolean][] = [['call', !!l.consent?.voice && !l.consent.opted_out_all], ['whatsapp', !!l.consent?.whatsapp && !l.consent.opted_out_all], ['email', !!l.consent?.email && !l.consent.opted_out_all]];
  const status = l.order ? `Order ${l.order.state.replace('_', ' ')} on the server · ${fmtUsd(l.order.amount)} USD`
    : l.lane === 'human' ? 'Task filed in the CRM for a person'
    : l.lane === 'closed' ? (l.consent?.opted_out_all ? 'Opted out of every channel' : 'Said no: no more selling')
    : l.lane === 'untouched' ? (l.consent && !l.consent.voice && !l.consent.whatsapp && !l.consent.email ? 'No consent on any channel' : 'Not contacted yet')
    : `CRM stage: ${(l.stage ?? '—').replace('_', ' ')}`;
  return (
    <div className="rn-card" style={{ left, top, width: CARD_W, ['--tone' as string]: lane.tone, visibility: 'visible' }} role="tooltip">
      <div className="rn-card-head">
        <span className="rn-card-name">{l.name}</span>
        <span className="rn-card-meta">{TIER[l.tier ?? ''] ?? '—'}{l.market ? ` · ${l.market}` : ''}</span>
      </div>
      <div className="rn-card-ready">
        <span className="label">Readiness to buy</span>
        {p === null ? <span className="rn-card-none">—</span> : (
          <>
            <span className="rn-card-p mono">{p.toFixed(2)}</span>
            <span className="rn-card-bar" aria-hidden>
              <i style={{ width: `${Math.min(100, p * 100)}%` }} className={line !== null && p >= line ? 'is-over' : ''} />
              {line !== null && <b style={{ left: `${Math.min(100, line * 100)}%` }} />}
            </span>
            <span className="rn-card-line">{line === null ? '' : `${p >= line ? 'at or above' : 'below'} the offer line ${line.toFixed(2)} · ${hhmm(r!.at)}, turn ${r!.turn}`}</span>
          </>
        )}
        {p === null && <span className="rn-card-line">No decision recorded for this customer</span>}
      </div>
      <div className="rn-card-status"><lane.Icon size={14} aria-hidden />{status}</div>
      <div className="rn-card-foot">
        <span className="rn-card-ch">{chans.map(([k, ok]) => { const I = CH[k]; return <I key={k} size={14} aria-label={`${CH_NAME[k]}${ok ? '' : ': no consent'}`} className={ok ? '' : 'off'} />; })}</span>
        <span className="rn-card-sample lr-live">live</span>
      </div>
    </div>
  );
}
