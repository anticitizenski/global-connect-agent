import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Phone, MessageCircle, Mail, Check, X, Server, Cpu, User } from 'lucide-react';
import { line as d3line, area as d3area, curveMonotoneX } from 'd3-shape';
import { go, type Route } from '../lib/store';
import { gsap, D, rise } from '../lib/motion';
import { useScene } from '../lib/mock';
import { STORIES, langOf, type Story } from '../data/stories';
import { TURNS, type Line, type Stamp } from '../data/story';
import { Monogram } from '../components/ui';
import './lead.css';

const CH_ICON = { call: Phone, whatsapp: MessageCircle, email: Mail } as const;
const CH_NAME = { call: 'AI-to-AI call', whatsapp: 'WhatsApp', email: 'E-mail' } as const;
const BY_ICON = { server: Server, code: Cpu, customer: User } as const;

export function Lead({ route }: { route: Route }) {
  const story = STORIES[route.state] ?? STORIES.sold;
  return <LeadView story={story} />;
}

function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, set] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => set(Math.round(e.contentRect.width)));
    ro.observe(el); return () => ro.disconnect();
  }, [ref]);
  return w;
}

const START_P = 0.05;
const TH = 168;
const PAD_L = 40, PAD_R = 24, PAD_T = 22, PAD_B = 22;

function LeadView({ story }: { story: Story }) {
  const scope = useRef<HTMLDivElement>(null);
  const tideRef = useRef<HTMLDivElement>(null);
  const tw = useWidth(tideRef);
  const series = useMemo(() => {
    let p = START_P;
    return story.lines.map((l) => { if (typeof l.p === 'number') p = l.p; return p; });
  }, [story]);
  const xs = useMemo(() => story.lines.map((_, i) => (tw ? PAD_L + (i / Math.max(1, story.lines.length - 1)) * (tw - PAD_L - PAD_R) : 0)), [tw, story]);
  const y = (p: number) => PAD_T + (1 - p) * (TH - PAD_T - PAD_B);
  const pts = series.map((p, i) => [xs[i], y(p)] as [number, number]);
  const pathD = tw ? d3line().curve(curveMonotoneX)(pts) ?? '' : '';
  const areaD = tw ? d3area().curve(curveMonotoneX).y0(y(0))(pts) ?? '' : '';
  const offerIdx = story.offerAt ? story.lines.findIndex((l) => l.id === story.offerAt) : -1;
  // the stopping rule: the offer line starts high and falls as the conversation goes on
  const thr = story.lines.map((_, i) => story.threshold + 0.08 - 0.16 * (i / Math.max(1, story.lines.length - 1)));
  const thrD = tw ? d3line().curve(curveMonotoneX)(thr.map((v, i) => [xs[i], y(v)] as [number, number])) ?? '' : '';
  // what moved readiness: every customer line, with the value before and after it
  const changes = useMemo(() => story.lines.map((l, i) => ({ l, i })).filter(({ l }) => l.by === 'customer' && typeof l.p === 'number')
    .map(({ l, i }) => ({ id: l.id, i, from: i > 0 ? series[i - 1] : START_P, to: series[i], quote: l.en ?? l.text })), [story, series]);
  // the readout above the chart, as it stood after each line
  const statusAt = series.map((p, i) => (offerIdx >= 0 && i >= offerIdx ? `Offer made at ${series[offerIdx].toFixed(2)}` : p >= thr[i] ? 'Above the offer line' : 'Below the offer line'));
  const last = series.length - 1;

  useScene(`lead/${story.key}`, scope, (tl) => {
    if (!tw) return;
    const q = gsap.utils.selector(scope);
    const list = q('.ld-list')[0] as HTMLElement;
    const viewport = q('.ld-feed')[0] as HTMLElement;
    const vh = viewport.clientHeight;
    const factsEl = q('.ld-facts')[0] as HTMLElement;
    if (factsEl) factsEl.dataset.overflow = factsEl.scrollHeight > factsEl.clientHeight + 2 ? '1' : '0';
    rise(tl, q('.ld-head > *'), 0);
    rise(tl, q('.ld-strip > *'), 0.1, { stagger: 0.06 });
    rise(tl, q('.ld-right-head'), 0.25);
    tl.fromTo(q('.ld-tide-thresh, .ld-tide-axis'), { autoAlpha: 0 }, { autoAlpha: 1, duration: D.medium }, 0.3);
    const clip = q('.ld-clip rect')[0];
    let t = 0.7;
    story.lines.forEach((l, i) => {
      const el = q(`.ld-line[data-id="${l.id}"]`)[0] as HTMLElement;
      const div = q(`.ld-divider[data-before="${l.id}"]`)[0];
      if (div) { tl.fromTo(div, { autoAlpha: 0 }, { autoAlpha: 1, duration: D.small }, t); t += 0.25; }
      if (l.ghost) {
        const g = q(`.ld-ghost[data-for="${l.id}"]`)[0];
        tl.fromTo(g, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: D.medium }, t);
        tl.fromTo(q(`.ld-ghost[data-for="${l.id}"] .typing i`), { opacity: 0.2 }, { opacity: 1, duration: 0.3, yoyo: true, repeat: 3, stagger: 0.1, ease: 'sine.inOut' }, t + 0.2);
        tl.to(g, { autoAlpha: 0, scale: 0.98, duration: D.small }, t + 1.35);
        t += 1.35;
      }
      // keep the newest line in view
      const bottom = el.offsetTop + el.offsetHeight + 24;
      const shift = Math.min(0, vh - bottom);
      tl.to(list, { y: shift, duration: 0.6, ease: 'move' }, t - 0.1);
      tl.fromTo(el, { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: D.medium, ease: 'out' }, t);
      if (l.ghost) {
        tl.fromTo(q(`.ld-line[data-id="${l.id}"] .ld-pred`), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, t + 0.45);
      }
      const stamps = q(`.ld-line[data-id="${l.id}"] .ld-stamp`);
      if (stamps.length) tl.fromTo(stamps, { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, stagger: 0.22, ease: 'out' }, t + 0.35);
      // tide follows the conversation
      if (clip) tl.to(clip, { attr: { width: xs[i] + 10 }, duration: 0.6, ease: 'soft' }, t);
      tl.to(q('.ld-tide-cursor'), { x: xs[i], duration: 0.6, ease: 'soft' }, t);
      tl.to(q(`.ld-tide-dot[data-i="${i}"]`), { autoAlpha: 1, duration: D.small }, t + 0.35);
      // the readout and the list of what moved it follow the conversation
      tl.set(q('.ld-now-v'), { textContent: series[i].toFixed(2) }, t + 0.35);
      tl.set(q('.ld-now-state'), { textContent: statusAt[i] }, t + 0.35);
      const chg = q(`.ld-chg[data-at="${l.id}"]`);
      if (chg.length) tl.fromTo(chg, { autoAlpha: 0, x: 8 }, { autoAlpha: 1, x: 0, duration: D.medium, ease: 'out' }, t + 0.35);
      if (i === offerIdx) {
        tl.fromTo(q('.ld-tide-coin'), { autoAlpha: 0 }, { autoAlpha: 1, duration: D.medium }, t + 0.4);
        tl.fromTo(q('.ld-tide-coin circle'), { attr: { r: 0 } }, { attr: { r: 11 }, duration: D.medium, ease: 'out' }, t + 0.4);
      }
      const facts = q(`.ld-fact[data-at="${l.id}"]`);
      if (facts.length) tl.fromTo(facts, { autoAlpha: 0, x: 10 }, { autoAlpha: 1, x: 0, duration: D.medium, stagger: 0.12 }, t + 0.25);
      tl.set(q('.ld-asof b'), { textContent: l.id }, t + 0.2);
      const flips = q(`.ld-chans [data-flip="${l.id}"]`);
      if (flips.length) tl.set(flips, { attr: { 'data-on': '0' } }, t + 0.5);
      const stage = q(`.ld-crm li[data-at="${l.id}"]`);
      if (stage.length) tl.set(stage, { attr: { 'data-done': '1' } }, t + 0.4);
      t += 0.85 + stamps.length * 0.22 + (l.text.length > 140 ? 0.35 : 0);
    });
    tl.fromTo(q('.ld-verdict'), { autoAlpha: 0, scale: 0.94 }, { autoAlpha: 1, scale: 1, duration: D.medium, ease: 'out' }, t);
  }, [tw, story]);

  const consentFlip = story.key === 'optout' ? 'o5' : undefined;
  const stages = stageList(story);

  return (
    <div className="ld" ref={scope}>
      <header className="ld-head">
        <div className="fs-title">
          <h1>{story.title}</h1>
        </div>
      </header>

      <div className="ld-body">
        <section className="ld-center">
          {/* who, on which channels, and how far along: one strip */}
          <div className="ld-strip panel">
            <div className="ld-who">
              <Monogram name={story.lead.name} size={34} tone="var(--by-customer)" />
              <span className="ld-who-text">
                <span className="ld-name">{story.lead.name}</span>
                <span className="ld-meta">{story.lead.meta} · {story.lead.tier}</span>
              </span>
            </div>
            <div className="ld-chans" aria-label="Consent per channel">
              {(['call', 'whatsapp', 'email'] as const).map((c) => {
                const Icon = CH_ICON[c];
                return (
                  <span key={c} className="ld-chan" data-on={story.lead.consent[c] ? '1' : '0'} data-flip={c === 'call' ? consentFlip : undefined} title={`${CH_NAME[c]}: consent`}>
                    <Icon size={15} aria-hidden />
                    <span className="ld-yes"><Check size={12} strokeWidth={3} aria-hidden /></span>
                    <span className="ld-no"><X size={12} strokeWidth={3} aria-hidden /></span>
                  </span>
                );
              })}
            </div>
            <ol className="ld-crm" aria-label="CRM stage">
              {stages.map((s) => <li key={s.name} data-at={s.at} data-done={s.at ? '0' : '1'}><span className="ld-crm-dot" />{s.name}</li>)}
            </ol>
          </div>

          <div className="ld-feed panel" data-clip-ok>
            <div className="ld-list">
              {story.lines.map((l, i) => {
                const prev = story.lines[i - 1];
                return (
                  <Fragment key={l.id}>
                    {prev && prev.ch !== l.ch && <Divider ch={l.ch} id={l.id} />}
                    {i === 0 && <Divider ch={l.ch} id={l.id} first />}
                    {l.ghost && <Ghost line={l} />}
                    <Bubble line={l} lens={story.lens} storyKey={story.key} />
                  </Fragment>
                );
              })}
            </div>
          </div>
          <div className="ld-tide panel">
            <div className="ld-tide-head">
              <span className="label">Readiness to buy</span>
              <span className="ld-now">
                <b className="ld-now-v mono">{series[last].toFixed(2)}</b>
                <span className="ld-now-state">{statusAt[last]}</span>
              </span>
            </div>
            <div className="ld-tide-body">
              <div className="ld-tide-plot" ref={tideRef}>
                {tw > 0 && (
                  <svg width={tw} height={TH} className="ld-tide-svg" aria-hidden>
                    <defs>
                      <clipPath id="tideClip" className="ld-clip"><rect x="0" y="0" width="0" height={TH} /></clipPath>
                    </defs>
                    {[0, 0.5, 1].map((v) => (
                      <g key={v} className="ld-tide-grid">
                        <line x1={PAD_L} x2={tw - PAD_R / 2} y1={y(v)} y2={y(v)} />
                        <text x={PAD_L - 10} y={y(v) + 4} textAnchor="end">{v === 0.5 ? '0.5' : String(v)}</text>
                      </g>
                    ))}
                    <path className="ld-tide-thresh" d={thrD} />
                    <text className="ld-tide-tlabel" x={xs[last]} y={y(thr[last]) - 8} textAnchor="end">offer line {thr[last].toFixed(2)}</text>
                    <g clipPath="url(#tideClip)">
                      <path d={areaD} className="ld-tide-area" />
                      <path d={pathD} className="ld-tide-line" />
                    </g>
                    {pts.map(([px, py], i) => (story.lines[i].by === 'customer' ? (
                      <g key={i} className="ld-tide-dot" data-i={i} style={{ transformOrigin: `${px}px ${py}px` }}>
                        <circle cx={px} cy={py} r={5} />
                        <text x={px} y={py < PAD_T + 20 ? py + 20 : py - 11} textAnchor="middle">{series[i].toFixed(2)}</text>
                      </g>
                    ) : null))}
                    {offerIdx >= 0 && (
                      <g className="ld-tide-coin" style={{ transformOrigin: `${xs[offerIdx]}px ${y(series[offerIdx])}px` }}>
                        <circle cx={xs[offerIdx]} cy={y(series[offerIdx])} r={11} />
                        <text x={xs[offerIdx]} y={y(series[offerIdx]) + 4} textAnchor="middle">$</text>
                      </g>
                    )}
                    <g className="ld-tide-cursor"><line x1={0} x2={0} y1={PAD_T - 8} y2={y(0)} /></g>
                  </svg>
                )}
              </div>
              <ol className="ld-chgs" aria-label="What moved readiness">
                <li className="ld-chgs-head label">What moved it</li>
                {changes.map((c) => {
                  const d = c.to - c.from;
                  return (
                    <li key={c.id} className="ld-chg" data-at={c.id}>
                      <span className={`ld-delta ${d > 0.005 ? 'up' : d < -0.005 ? 'down' : 'flat'}`}>{d > 0.005 ? '+' : d < -0.005 ? '−' : '±'}{Math.abs(d).toFixed(2)}</span>
                      <span className="ld-chg-to mono">→ {c.to.toFixed(2)}</span>
                      <span className="ld-chg-q">“{c.quote}”</span>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        </section>

        <aside className="ld-right panel">
          <div className="ld-right-head">
            <span className="label">Known at decision time</span>
          </div>
          <ul className="ld-facts" data-clip-ok>
            {story.facts.map((f, i) => (
              <li key={i} className="ld-fact" data-at={f.at} data-tone={f.tone ?? 'ok'}>
                <span className="ld-fact-k">{f.k}</span>
                <span className="ld-fact-v">{f.v}</span>
              </li>
            ))}
          </ul>
          <div className="ld-verdict" style={{ background: story.verdict.tone.replace(')', '-soft)') }}>
            <span className="dot" style={{ background: story.verdict.tone, width: 10, height: 10 }} />
            <div>
              <div className="ld-verdict-label" style={{ color: story.verdict.tone }}>{story.verdict.label}</div>
              <div className="faint ld-verdict-note">{story.verdict.note}</div>
              {['sold', 'mixed', 'human'].includes(story.key) && <button className="btn btn-secondary btn-sm ld-receipt" onClick={() => go('customer', story.key, 'receipt')}>Open the receipt</button>}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function stageList(story: Story) {
  const find = (kind: Stamp['kind']) => story.lines.find((l) => l.stamps?.some((s) => s.kind === kind))?.id;
  const first = story.lines[0].id;
  const out: { name: string; at?: string }[] = [{ name: 'New' }, { name: 'Contacted', at: first }];
  out.push({ name: 'Proposal sent', at: find('quote') });
  const order = story.lines.find((l) => l.stamps?.some((s) => s.kind === 'order'));
  const pending = order?.stamps?.find((s) => s.kind === 'order')?.detail?.includes('pending');
  out.push({ name: pending ? 'Pending approval' : 'Booked (set by server)', at: order?.id });
  return out.map((s) => ({ ...s, at: s.at ?? (s.name === 'New' ? undefined : 'never') }));
}

function Divider({ ch, id, first }: { ch: Line['ch']; id: string; first?: boolean }) {
  const Icon = CH_ICON[ch];
  return (
    <div className="ld-divider" data-before={first ? id : id}>
      <span className="ld-divider-line" />
      <span className="ld-divider-label"><Icon size={13} aria-hidden />{CH_NAME[ch]}{first ? '' : ' · same context'}</span>
      <span className="ld-divider-line" />
    </div>
  );
}

function Ghost({ line }: { line: Line }) {
  return (
    <div className="ld-ghost" data-for={line.id}>
      <span className="label">Predicted · “{line.ghost!.intent}”</span>
      <p>“{line.ghost!.en}” <span className="typing"><i /><i /><i /></span></p>
    </div>
  );
}

function Bubble({ line, lens, storyKey }: { line: Line; lens?: 'language'; storyKey: string }) {
  const lang = langOf(line.text);
  const turn = line.by === 'agent' && typeof line.turn === 'number' ? TURNS[line.turn] : null;
  const blocked = turn?.foresight.candidates.find((c) => c.blocked);
  const stopped = line.stamps?.some((s) => s.kind === 'consent');
  return (
    <div className={`ld-line ${line.by}`} data-id={line.id}>
      {blocked && (
        <div className="ld-blocked" title={blocked.blocked!.reason}>
          <span className="ld-blocked-tag"><X size={12} strokeWidth={3} aria-hidden /> blocked by code</span>
          <s>{blocked.gist ?? blocked.en}</s>
        </div>
      )}
      <div className="ld-bubble">
        {lens === 'language' && <span className={`ld-lang ${lang}`}>{lang}</span>}
        <p className="ld-text">{line.text}</p>
        {line.en && line.en !== line.text && <p className="ld-en">{line.en}</p>}
      </div>
      {line.ghost && (
        <span className={`ld-pred ${line.ghost.hit ? 'hit' : 'miss'}`}>
          {line.ghost.hit ? <><Check size={12} strokeWidth={3} aria-hidden /> predicted: “{line.ghost.intent}”</> : <><X size={12} strokeWidth={3} aria-hidden /> prediction missed</>}
        </span>
      )}
      {turn && <button className="why-btn" onClick={() => go('customer', storyKey, line.turn === 0 ? 'grow' : 'offer')}>Why this reply? <span className="why-n">{turn.foresight.n_futures} futures</span></button>}
      {stopped && <button className="why-btn" onClick={() => go('customer', storyKey, 'silent')}>Why silence?</button>}
      {line.stamps && (
        <div className="ld-stamps">
          {line.stamps.map((s) => {
            const Icon = BY_ICON[s.by];
            return (
              <span key={s.id} className={`ld-stamp by-${s.by}`}>
                <Icon size={12} aria-hidden />
                <b>{s.label}</b>
                <span className="mono">{s.id}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
