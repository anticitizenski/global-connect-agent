import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Phone, MessageCircle, Mail, Check, X, Server, Cpu, User } from 'lucide-react';
import { go, type Route } from '../lib/store';
import { gsap, D, rise } from '../lib/motion';
import { useScene } from '../lib/mock';
import { STORIES, langOf, type Story } from '../data/stories';
import { TURNS, type Line, type Stamp } from '../data/story';
import { Monogram } from '../components/ui';
import { Segmented } from '../components/Segmented';
import { readinessModel } from './readiness/model';
import type { Variant } from './readiness/types';
import { variantA } from './readiness/variant-a';
import { variantB } from './readiness/variant-b';
import { variantC } from './readiness/variant-c';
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

const VARIANTS: Record<Variant['key'], Variant> = { a: variantA, b: variantB, c: variantC };
const VARIANT_OPTS = (['a', 'b', 'c'] as const).map((k) => ({ value: k, label: `${k.toUpperCase()} · ${VARIANTS[k].label}` }));
/** which readiness variant to show: ?rv=a|b|c in the address, else the last one picked here */
function firstVariant(): Variant['key'] {
  const q = new URLSearchParams(location.search).get('rv');
  if (q === 'a' || q === 'b' || q === 'c') return q;
  try { const v = localStorage.getItem('ld-rv'); if (v === 'a' || v === 'b' || v === 'c') return v; } catch { /* no storage */ }
  return 'a';
}

function LeadView({ story }: { story: Story }) {
  const scope = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const fw = useWidth(feedRef);
  const [vk, setVk] = useState<Variant['key']>(firstVariant);
  const V = VARIANTS[vk];
  const rv = useMemo(() => readinessModel(story), [story]);
  const pick = (k: Variant['key']) => { setVk(k); try { localStorage.setItem('ld-rv', k); } catch { /* no storage */ } };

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
    rise(tl, q('.ld-right-head'), 0.25);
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
      // keep the newest line in view: the chat scrolls (and stays scrollable by hand afterwards)
      const bottom = el.offsetTop + el.offsetHeight + 24;
      tl.to(viewport, { scrollTop: Math.max(0, bottom - vh), duration: 0.6, ease: 'move' }, t - 0.1);
      tl.fromTo(el, { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: D.medium, ease: 'out' }, t);
      if (l.ghost) {
        tl.fromTo(q(`.ld-line[data-id="${l.id}"] .ld-pred`), { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, ease: 'out' }, t + 0.45);
      }
      const stamps = q(`.ld-line[data-id="${l.id}"] .ld-stamp`);
      if (stamps.length) tl.fromTo(stamps, { scale: 1.06, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.16, stagger: 0.22, ease: 'out' }, t + 0.35);
      // readiness, wherever the variant shows it (see readiness/types.ts)
      const rvEls = q(`[data-rv-at="${l.id}"]`);
      if (rvEls.length) tl.fromTo(rvEls, { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: D.medium, stagger: 0.05, ease: 'out' }, t + 0.3);
      tl.set(q('[data-rv-now]'), { textContent: rv.series[i].toFixed(2) }, t + 0.35);
      tl.set(q('[data-rv-state]'), { textContent: rv.statusAt[i] }, t + 0.35);
      const facts = q(`.ld-fact[data-at="${l.id}"]`);
      if (facts.length) tl.fromTo(facts, { autoAlpha: 0, x: 10 }, { autoAlpha: 1, x: 0, duration: D.medium, stagger: 0.12 }, t + 0.25);
      const flips = q(`.ld-chans [data-flip="${l.id}"]`);
      if (flips.length) tl.set(flips, { attr: { 'data-on': '0' } }, t + 0.5);
      const stage = q(`.ld-crm li[data-at="${l.id}"]`);
      if (stage.length) tl.set(stage, { attr: { 'data-done': '1' } }, t + 0.4);
      t += 0.85 + stamps.length * 0.22 + (l.text.length > 140 ? 0.35 : 0);
    });
    tl.fromTo(q('.ld-verdict'), { autoAlpha: 0, scale: 0.94 }, { autoAlpha: 1, scale: 1, duration: D.medium, ease: 'out' }, t);
  }, [fw, story, vk]);

  const consentFlip = story.key === 'optout' ? 'o5' : undefined;
  const stages = stageList(story);
  // with a gutter, every chat row is [gutter | content]
  const row = (key: string, i: number, kind: 'line' | 'pass', node: React.ReactNode) => (V.Gutter
    ? <div key={key} className="ld-row" style={{ gridTemplateColumns: `${V.gutterWidth ?? 56}px minmax(0, 1fr)` }}><div className="ld-gutter">{V.Gutter({ rv, i, kind })}</div><div className="ld-cell">{node}</div></div>
    : <Fragment key={key}>{node}</Fragment>);

  return (
    <div className="ld" ref={scope} data-rv={vk}>
      <header className="ld-head">
        <div className="fs-title">
          <h1>{story.title}</h1>
        </div>
        <Segmented label="Readiness layout" size="sm" options={VARIANT_OPTS} value={vk} onChange={pick} />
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
            {V.Head && <div className="ld-rv-head">{V.Head({ rv })}</div>}
          </div>

          <div className="ld-feed panel" data-clip-ok ref={feedRef}>
            <div className="ld-list">
              {story.lines.map((l, i) => {
                const prev = story.lines[i - 1];
                return (
                  <Fragment key={l.id}>
                    {prev && prev.ch !== l.ch && row(`d-${l.id}`, i, 'pass', <Divider ch={l.ch} id={l.id} />)}
                    {i === 0 && row(`d0-${l.id}`, i, 'pass', <Divider ch={l.ch} id={l.id} first />)}
                    {l.ghost && row(`g-${l.id}`, i, 'pass', <Ghost line={l} />)}
                    {row(`l-${l.id}`, i, 'line', <Bubble line={l} lens={story.lens} storyKey={story.key} addon={V.Addon ? V.Addon({ rv, i }) : null} />)}
                  </Fragment>
                );
              })}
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

function Bubble({ line, lens, storyKey, addon }: { line: Line; lens?: 'language'; storyKey: string; addon?: React.ReactNode }) {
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
      {addon}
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
