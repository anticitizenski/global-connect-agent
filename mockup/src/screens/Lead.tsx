import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Phone, MessageCircle, Mail, Check, X, Server, Cpu, User, GitBranch, Tag, ThumbsUp, Armchair, BadgeCheck, ClipboardList, Send, Ban } from 'lucide-react';
import { go, type Route } from '../lib/store';
import { gsap, D, rise } from '../lib/motion';
import { useScene } from '../lib/mock';
import { STORIES, langOf, type Story } from '../data/stories';
import { TURNS as SAMPLE_TURNS, type Line, type Stamp, type Turn } from '../data/story';
import { Monogram } from '../components/ui';
import { WhyPanel, WhySilence } from './WhyPanel';
import { readinessModel, fmtDelta, type RV } from './readiness/model';
import { sampleTurn } from '../data/sampleTurn';
import './lead.css';

const CH_ICON = { call: Phone, whatsapp: MessageCircle, email: Mail } as const;
const CH_NAME = { call: 'AI-to-AI call', whatsapp: 'WhatsApp', email: 'E-mail' } as const;
const BY_ICON = { server: Server, code: Cpu, customer: User } as const;
/** server events under a message: a small icon each; the name and the ID are in the tooltip */
const STAMP_ICON: Record<Stamp['kind'], typeof Tag> = { quote: Tag, approval: ThumbsUp, hold: Armchair, order: BadgeCheck, crm: ClipboardList, message: Send, consent: Ban };

/** what the side panel shows when the screen opens (old Futures / Compare / Reply / Offer / Silence addresses land here) */
export type Open = { turn: number; step: number } | { silence: true };

/** The conversation. "Why" on an agent reply opens the side panel (WhyPanel); "Why" on a stop opens the silence card. */
export function Lead({ route, open }: { route: Route; open?: Open }) {
  const story = STORIES[route.state] ?? STORIES.sold;
  return <LeadView story={story} open={open} />;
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

/**
 * The chat, read as steps. Readiness is tied to messages, not to time: every customer line that moves it opens a new
 * step (like a heading in a Notion page), and the messages of that step sit under it. The step heading says where
 * readiness went (0.12 → 0.46, +0.34) and where it stands against the offer line; it sticks to the top while its
 * messages scroll. Above the chat, an outline of the steps (click to jump; the step in view is marked) and one
 * number: readiness now. No chart.
 */
interface Step { k: number; start: number; end: number; first: Line }

/**
 * A step's category, in the colours of the Live run lanes: where the customer stood at the end of the step.
 * verified = the server confirmed the order · ready = above the offer line or the offer made · think = below the line ·
 * human = the order waits for the organizers' approval · stop = the customer closed a channel.
 */
type Tone = 'verified' | 'ready' | 'think' | 'human' | 'stop';
const TONE_LABEL: Record<Tone, string> = { verified: 'Sold · verified', ready: 'Ready for the offer', think: 'Thinking', human: 'Human gate', stop: 'Stop on a channel' };
function stepTone(rv: RV, st: Step, lines: Line[]): Tone {
  const ls = lines.slice(st.start, st.end);
  const stamps = ls.flatMap((l) => l.stamps ?? []);
  if (stamps.some((x) => x.kind === 'consent')) return 'stop';
  const order = stamps.find((x) => x.kind === 'order');
  if (order) return order.detail?.includes('pending') ? 'human' : 'verified';
  if (stamps.some((x) => x.kind === 'approval' && x.detail?.includes('pending'))) return 'human';
  const endI = st.end - 1;
  return (rv.offerIdx >= st.start && rv.offerIdx <= endI) || rv.series[endI] >= rv.thr[endI] ? 'ready' : 'think';
}

export function LeadView({ story, open }: { story: Story; open?: Open }) {
  const panel = true;
  const TURNS = story.turns ?? SAMPLE_TURNS;
  const scope = useRef<HTMLDivElement>(null);
  // TEST: which decision turn the side panel explains (null = panel closed, the facts show)
  // which agent reply the side panel explains (its line id); null = panel closed, the facts show
  const [why, setWhy] = useState<string | null>(open && 'turn' in open ? (story.lines.find((l) => l.by === 'agent' && l.turn === open.turn)?.id ?? null) : null);
  // "Why silence": a small card in the right column (replaces the old Silence page)
  const stopLine = story.lines.find((l) => l.stamps?.some((x) => x.kind === 'consent'));
  const [silence, setSilence] = useState<string | null>(open && 'silence' in open ? (stopLine?.en ?? stopLine?.text ?? '') : null);
  const whyLine = why === null ? -1 : story.lines.findIndex((l) => l.id === why);
  const sideOpen = silence !== null || whyLine >= 0;
  const answering = whyLine > 0 ? [...story.lines.slice(0, whyLine)].reverse().find((l) => l.by === 'customer') : undefined;
  const feedRef = useRef<HTMLDivElement>(null);
  const fw = useWidth(feedRef);
  const rv = useMemo(() => readinessModel(story), [story]);
  // the recorded decision for this reply, or a sample built from the story (labelled "sample" in the panel)
  const whyTurn = useMemo(() => (whyLine < 0 ? null : typeof story.lines[whyLine].turn === 'number' ? TURNS[story.lines[whyLine].turn!] : story.turns ? null : sampleTurn(rv, whyLine)), [whyLine, story, rv]);
  const whySample = whyLine >= 0 && typeof story.lines[whyLine].turn !== 'number';
  const steps = useMemo(() => {
    const out: Step[] = [];
    story.lines.forEach((l, i) => {
      if (i === 0 || rv.moved[i]) out.push({ k: out.length, start: i, end: i + 1, first: l });
      else out[out.length - 1].end = i + 1;
    });
    return out;
  }, [story, rv]);
  // a step's colour; once the order waits for approval or is confirmed, later steps keep that colour
  const tones = useMemo(() => {
    let prev: Tone | null = null;
    return steps.map((st) => {
      let t = stepTone(rv, st, story.lines);
      if ((prev === 'human' || prev === 'verified') && (t === 'ready' || t === 'think')) t = prev;
      prev = t;
      return t;
    });
  }, [steps, rv, story]);
  const [cur, setCur] = useState(steps.length - 1);

  // which step is in view: the last one whose heading has reached the top of the chat
  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    let raf = 0;
    const spy = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const secs = Array.from(feed.querySelectorAll<HTMLElement>('.ld-step'));
        const top = feed.scrollTop + 24;
        let k = 0;
        secs.forEach((el, i) => { if (el.offsetTop <= top) k = i; });
        if (feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 4) k = secs.length - 1;
        setCur(k);
      });
    };
    feed.addEventListener('scroll', spy, { passive: true });
    spy();
    return () => { feed.removeEventListener('scroll', spy); cancelAnimationFrame(raf); };
  }, [steps]);
  const jump = (k: number) => {
    const feed = feedRef.current, el = feed?.querySelector<HTMLElement>(`.ld-step[data-step="${k}"]`);
    if (feed && el) feed.scrollTo({ top: el.offsetTop - 8, behavior: 'smooth' });
  };

  useScene(`lead/${story.key}`, scope, (tl) => {
    if (!fw) return;
    const q = gsap.utils.selector(scope);
    const viewport = q('.ld-feed')[0] as HTMLElement;
    const vh = viewport.clientHeight;
    viewport.scrollTop = 0;
    const factsEl = q('.ld-facts')[0] as HTMLElement;
    if (factsEl) factsEl.dataset.overflow = factsEl.scrollHeight > factsEl.clientHeight + 2 ? '1' : '0';
    rise(tl, q('.ld-head > *'), 0);
    rise(tl, q('.ld-strip > *'), 0.1, { stagger: 0.06 });
    rise(tl, q('.ld-chat-bar > *'), 0.15, { stagger: 0.06 });
    rise(tl, q('.ld-right-head'), 0.25);
    let t = 0.7;
    story.lines.forEach((l, i) => {
      const el = q(`.ld-line[data-id="${l.id}"]`)[0] as HTMLElement;
      // a new step: its heading comes first
      const head = q(`.ld-step-head[data-at="${l.id}"]`)[0] as HTMLElement | undefined;
      if (head) { tl.fromTo(head, { autoAlpha: 0, y: 6 }, { autoAlpha: 1, y: 0, duration: D.medium, ease: 'out' }, t); t += 0.3; }
      const div = q(`.ld-divider[data-before="${l.id}"]`)[0];
      if (div) { tl.fromTo(div, { autoAlpha: 0 }, { autoAlpha: 1, duration: D.small }, t); t += 0.25; }
      if (l.ghost) {
        const g = q(`.ld-ghost[data-for="${l.id}"]`)[0];
        tl.fromTo(g, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: D.medium }, t);
        tl.fromTo(q(`.ld-ghost[data-for="${l.id}"] .typing i`), { opacity: 0.2 }, { opacity: 1, duration: 0.3, yoyo: true, repeat: 3, stagger: 0.1, ease: 'sine.inOut' }, t + 0.2);
        tl.to(g, { autoAlpha: 0, scale: 0.98, duration: D.small }, t + 1.35);
        t += 1.35;
      }
      // keep the newest line in view: the chat scrolls (and stays scrollable by hand afterwards)
      const bottom = el.offsetTop + el.offsetHeight + 24;
      tl.to(viewport, { scrollTop: Math.max(0, bottom - vh), duration: 0.6, ease: 'move' }, t - 0.1);
      tl.fromTo(el, { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: D.medium, ease: 'out' }, t);
      if (l.ghost) {
        tl.fromTo(q(`.ld-line[data-id="${l.id}"] .ld-pred`), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, t + 0.45);
      }
      const stamps = q(`.ld-line[data-id="${l.id}"] .ld-stamp`);
      if (stamps.length) tl.fromTo(stamps, { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, stagger: 0.22, ease: 'out' }, t + 0.35);
      // readiness marks that belong to this line (outline chips, offer marker) and the number above the chat
      const rvEls = q(`[data-rv-at="${l.id}"]`);
      if (rvEls.length) tl.fromTo(rvEls, { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: D.medium, stagger: 0.05, ease: 'out' }, t + 0.3);
      // set as text with call(): GSAP would read "1.00" as the number 1
      const nowEls = q('[data-rv-now]'), stateEls = q('[data-rv-state]');
      const v = rv.series[i].toFixed(2), st = rv.statusAt[i];
      tl.call(() => { nowEls.forEach((e: Element) => { e.textContent = v; }); stateEls.forEach((e: Element) => { e.textContent = st; }); }, [], t + 0.35);
      const facts = q(`.ld-fact[data-at="${l.id}"]`);
      if (facts.length) tl.fromTo(facts, { autoAlpha: 0, x: 10 }, { autoAlpha: 1, x: 0, duration: D.medium, stagger: 0.12 }, t + 0.25);
      const flips = q(`.ld-chans [data-flip="${l.id}"]`);
      if (flips.length) tl.set(flips, { attr: { 'data-on': '0' } }, t + 0.5);
      const stage = q(`.ld-crm li[data-at="${l.id}"]`);
      if (stage.length) tl.set(stage, { attr: { 'data-done': '1' } }, t + 0.4);
      t += 0.85 + stamps.length * 0.22 + (l.text.length > 140 ? 0.35 : 0);
    });
    tl.fromTo(q('.ld-verdict'), { autoAlpha: 0, scale: 0.94 }, { autoAlpha: 1, scale: 1, duration: D.medium, ease: 'out' }, t);
  }, [fw > 0, story]);

  const consentFlip = story.key === 'optout' ? 'o5' : undefined;
  const stages = stageList(story);
  const last = rv.series.length - 1;

  return (
    <div className={`ld is-panel${sideOpen ? ' has-side' : ''}`} ref={scope}>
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

          <div className="ld-chat panel">
            {/* readiness now, and the outline of the steps */}
            <div className="ld-chat-bar">
              <span className="ld-bar-label">Readiness by step</span>
              <ol className="ld-outline" aria-label="Steps">
                {steps.map((st) => {
                  const after = rv.series[st.end - 1];
                  const d = rv.series[st.start] - rv.before[st.start];
                  const offer = rv.offerIdx >= st.start && rv.offerIdx < st.end;
                  return (
                    <li key={st.k} data-rv-at={st.first.id}>
                      <button className={`ld-out tone-${tones[st.k]}${cur === st.k ? ' is-cur' : ''}${rv.moved[st.start] && d < -0.005 ? ' is-down' : ''}`} onClick={() => jump(st.k)} aria-current={cur === st.k ? 'step' : undefined}
                        title={`${TONE_LABEL[tones[st.k]]} · ${rv.moved[st.start] ? `${rv.before[st.start].toFixed(2)} → ${rv.series[st.start].toFixed(2)}` : 'opening'}`}>
                        <span className="ld-out-n">{st.k + 1}</span>
                        <span className="mono">{after.toFixed(2)}</span>
                        {offer && <span className="ld-coin-s" aria-label="offer made">$</span>}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>

            <div className="ld-feed" data-clip-ok ref={feedRef}>
              <div className="ld-list">
                {steps.map((st) => (
                  <section key={st.k} className="ld-step" data-step={st.k}>
                    <StepHead rv={rv} st={st} tone={tones[st.k]} />
                    {story.lines.slice(st.start, st.end).map((l, j) => {
                      const i = st.start + j;
                      const prev = story.lines[i - 1];
                      return (
                        <Fragment key={l.id}>
                          {prev && prev.ch !== l.ch && <Divider ch={l.ch} id={l.id} />}
                          {i === 0 && <Divider ch={l.ch} id={l.id} first />}
                          {l.ghost && <Ghost line={l} />}
                          <Bubble line={l} turns={TURNS} lens={story.lens} storyKey={story.key} onWhy={panel ? (id) => { setSilence(null); setWhy(id); } : undefined} onSilence={(q) => { setWhy(null); setSilence(q); }} />
                        </Fragment>
                      );
                    })}
                  </section>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* the facts stay mounted (their reveal already played); the side panel covers them while it is open */}
        <div className="ld-side">
        {silence !== null ? <WhySilence quote={silence} consent={{ ...story.lead.consent, call: false }} onClose={() => setSilence(null)} /> : panel && whyTurn ? <WhyPanel turn={whyTurn} sample={whySample} initialStep={open && 'turn' in open && story.lines[whyLine]?.turn === open.turn ? open.step : undefined} answering={answering?.en ?? answering?.text ?? ''} onClose={() => setWhy(null)} /> : null}
        <aside className={`ld-right panel${sideOpen ? ' is-hidden' : ''}`}>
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

/** a step heading: where readiness went on the customer line that opens the step, and where it stands now */
function StepHead({ rv, st, tone }: { rv: RV; st: Step; tone: Tone }) {
  const i = st.start;
  const moved = rv.moved[i];
  const from = rv.before[i], to = rv.series[i], d = to - from;
  const endI = st.end - 1;
  const offer = rv.offerIdx >= st.start && rv.offerIdx <= endI;
  const above = rv.series[endI] >= rv.thr[endI];
  const dir = !moved ? 'flat' : d > 0.005 ? 'up' : d < -0.005 ? 'down' : 'flat';
  return (
    <header className={`ld-step-head ${dir} tone-${tone}`} data-at={st.first.id} title={TONE_LABEL[tone]}>
      <span className="ld-step-n">{st.k + 1}</span>
      <span className="ld-step-main">
        {moved ? (
          <>
            <span className="ld-step-move mono">{from.toFixed(2)} → <b>{to.toFixed(2)}</b></span>
            <span className={`ld-step-delta ${dir}`}>{fmtDelta(d)}</span>
          </>
        ) : <span className="ld-step-move">Opening <b className="mono">{to.toFixed(2)}</b></span>}
      </span>
      <span className={`ld-step-line${offer ? ' offer' : above ? ' above' : ''}`} title={offer ? 'The one offer was made in this step' : `${above ? 'Above' : 'Below'} the offer line ${rv.thr[endI].toFixed(2)}`}>
        {offer ? <><span className="ld-coin-s" aria-hidden>$</span>offer</> : `${above ? '≥' : '<'} line ${rv.thr[endI].toFixed(2)}`}
      </span>
    </header>
  );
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

function Bubble({ line, turns: TURNS, lens, storyKey, addon, onWhy, onSilence }: { line: Line; turns: Turn[]; lens?: 'language'; storyKey: string; addon?: React.ReactNode; onWhy?: (lineId: string) => void; onSilence?: (quote: string) => void }) {
  const lang = langOf(line.text);
  const turn = line.by === 'agent' && typeof line.turn === 'number' ? TURNS[line.turn] : null;
  // a live story explains only replies with a recorded decision; the sample stories keep their sample turns
  const canWhy = line.by === 'agent' && !!onWhy && (!!turn || TURNS === SAMPLE_TURNS);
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
      {addon}
      {(line.ghost || turn || canWhy || stopped || line.stamps) && (
        <div className="ld-foot">
          {line.ghost && (
            <span className={`ld-pred ${line.ghost.hit ? 'hit' : 'miss'}`} title={line.ghost.hit ? `Predicted: “${line.ghost.intent}”` : 'The prediction missed'}>
              {line.ghost.hit ? <Check size={12} strokeWidth={3} aria-hidden /> : <X size={12} strokeWidth={3} aria-hidden />}{line.ghost.hit ? 'predicted' : 'missed'}
            </span>
          )}
          {(canWhy || turn) && (
            <button className="why-btn" title={turn ? `Why this reply · ${turn.foresight.n_futures} futures played` : 'Why this reply'} onClick={() => (onWhy ? onWhy(line.id) : go('customer', storyKey, line.turn === 0 ? 'grow' : 'offer'))}>
              <GitBranch size={13} aria-hidden />Why
            </button>
          )}
          {stopped && <button className="why-btn" title="Why silence" onClick={() => (onSilence ? onSilence(line.en ?? line.text) : go('customer', storyKey, 'silent'))}><GitBranch size={13} aria-hidden />Why</button>}
          {line.stamps?.map((s) => {
            const Icon = STAMP_ICON[s.kind];
            return (
              <span key={s.id} className={`ld-stamp by-${s.by}`} title={`${s.label} · ${s.id}`} aria-label={`${s.label} ${s.id}`}>
                <Icon size={13} aria-hidden />
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
