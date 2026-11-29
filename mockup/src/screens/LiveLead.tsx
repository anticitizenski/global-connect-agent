// One live customer: the real conversation (WhatsApp / e-mail from GET /messages, calls from GET /simulations),
// each customer line carrying the readiness the agent computed after it (decision trace), each agent reply
// carrying its decision ("Why" opens the side panel with the futures Minion played). Drawn by Max's LeadView.
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchLead, setLastLead, moveLabel, fmtUsd, fmtP, hhmm, type LeadDetail, type RawDecision } from '../lib/live';
import { go } from '../lib/store';
import { ArrowLeft } from 'lucide-react';
import { currentTimeline } from '../lib/mock';
import { toTurn } from '../data/live';
import type { Line, Stamp, Turn, Ch } from '../data/story';
import type { Story, Fact } from '../data/stories';
import { LeadView } from './Lead';
import './liverun.css';

const TIER: Record<string, string> = { pass_founder: 'Founder Pass', pass_community: 'Community Pass', pass_investor: 'Investor Pass', pass_student: 'Student Pass' };
const VERDICT: Record<string, { label: string; tone: string; note: string }> = {
  sold: { label: 'Sold · verified', tone: 'var(--sold)', note: 'Order confirmed by the organizers’ server' },
  think: { label: 'In conversation', tone: 'var(--think)', note: 'No order yet' },
  human: { label: 'Human gate', tone: 'var(--human)', note: 'A person decides: task filed in the CRM' },
  closed: { label: 'Declined · stopped', tone: 'var(--color-danger)', note: 'No more selling to this customer' },
  untouched: { label: 'Not contacted', tone: 'var(--untouched)', note: 'Not reached yet, or no consent' },
};
const norm = (s: string | null | undefined) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Server messages + call transcripts (or, without them, the trace's own lines) → the Story LeadView draws. */
export function buildStory(d: LeadDetail): Story | null {
  const b = d.lead;
  const decisions = [...d.decisions].sort((x, y) => String(x.at).localeCompare(String(y.at)));
  const turns: Turn[] = decisions.map((r) => toTurn(r as never));
  type L = Line & { at: string };
  let lines: L[] = [];
  const msgs = d.messages ?? [];
  const calls = d.calls ?? [];
  if (msgs.length || calls.length) {
    for (const m of msgs) lines.push({ id: m.id, at: m.at, ch: m.channel, by: m.by, text: m.text || m.subject || '' });
    for (const c of calls) for (const t of c.turns) lines.push({ id: t.id, at: t.at, ch: 'call', by: t.by, text: t.text });
    lines.sort((x, y) => String(x.at).localeCompare(String(y.at)) || (x.by === 'customer' ? -1 : 1));
  } else {
    // no server history (request budget): the trace alone, the agent's reply shown as the move it made
    decisions.forEach((r, i) => {
      if (r.customer_line) lines.push({ id: `c${i}`, at: r.at, ch: r.channel, by: 'customer', text: r.customer_line, en: r.customer_line_en });
      const ex = r.mode === 'control' ? r.decision.move : r.legacy_move ?? r.decision.move;
      lines.push({ id: `a${i}`, at: r.at, ch: r.channel, by: 'agent', text: `[${moveLabel(ex)}]`, en: r.mode === 'control' ? 'chosen by Minion' : 'chosen by the hand-written rules · the reply text is on the organizers’ server' });
    });
  }
  if (!lines.length) return null;

  // each decision → the customer line it answered (same text, at or before the decision) and the agent reply after it
  const used = new Set<number>();
  decisions.forEach((r, k) => {
    const want = norm(r.customer_line);
    let ci = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (l.by !== 'customer' || used.has(i) || String(l.at) > String(r.at)) continue;
      if (!want || norm(l.text) === want || (r.readiness?.contrib ?? []).some((c) => c.msg_id === l.id)) { ci = i; break; }
    }
    if (ci < 0) return;
    used.add(ci);
    lines[ci].p = r.readiness?.p;
    lines[ci].thr = r.readiness?.threshold;
    if (r.customer_line_en && norm(r.customer_line_en) !== norm(lines[ci].text)) lines[ci].en = r.customer_line_en;
    const ai = lines.findIndex((l, i) => i > ci && l.by === 'agent' && l.ch === lines[ci].ch);
    if (ai >= 0 && lines[ai].turn === undefined) lines[ai].turn = k;
  });

  // server ids as stamps: the first quote each decision saw, the order, CRM tasks for a person
  const stampAfter = (at: string | null | undefined, s: Stamp) => {
    if (!at) return;
    const i = lines.findIndex((l) => l.by === 'agent' && String(l.at) >= String(at));
    const j = i >= 0 ? i : lines.length - 1;
    (lines[j].stamps ??= []).push(s);
  };
  const seenQuote = new Set<string>();
  for (const r of decisions) {
    const q = r.offer?.quote_id;
    if (q && !seenQuote.has(q)) { seenQuote.add(q); stampAfter(r.at, { kind: 'quote', id: q, by: 'server', label: 'Server quote', detail: 'GET /quotes' }); }
  }
  for (const h of d.handoffs) stampAfter(h.at, { kind: 'crm', id: h.crm_activity_id ?? `handoff-${h.at}`, by: 'code', label: `CRM task for a person · ${h.kind.replace(/_/g, ' ')}` });
  if (b?.order) stampAfter(b.order.at, { kind: 'order', id: b.order.id, by: 'server', label: `Order ${b.order.state.replace(/_/g, ' ')}`, detail: `${fmtUsd(b.order.amount)} USD${/pending/.test(b.order.state) ? ' · pending' : ''}` });

  // where the one offer was made: the reply to the first decision whose sent move asked for the sale (else named the price)
  const sent = (r: RawDecision) => (r.mode === 'control' ? r.decision.move : r.legacy_move ?? r.decision.move);
  const offerK = decisions.findIndex((r) => sent(r) === 'ask_to_buy');
  const k2 = offerK >= 0 ? offerK : decisions.findIndex((r) => sent(r) === 'quote');
  const offerAt = k2 >= 0 ? lines.find((l) => l.turn === k2)?.id : undefined;

  const last = decisions.at(-1);
  const lastLine = lines.at(-1)!.id;
  const lineOf = (r: RawDecision | undefined) => (r ? lines.find((l) => l.turn === decisions.indexOf(r))?.id ?? lastLine : lastLine);
  const facts: Fact[] = [];
  const chans = [...new Set(lines.map((l) => l.ch))] as Ch[];
  facts.push({ at: lines[0].id, k: 'Channels', v: chans.map((c) => (c === 'call' ? 'AI-to-AI call' : c === 'whatsapp' ? 'WhatsApp' : 'E-mail')).join(' · ') });
  if (b?.stage) facts.push({ at: lastLine, k: 'CRM stage', v: b.stage.replace(/_/g, ' '), tone: 'server' });
  if (last) {
    facts.push({ at: lineOf(last), k: 'Readiness', v: `${fmtP(last.readiness?.p)} · offer line ${fmtP(last.readiness?.threshold)}`, tone: (last.readiness?.p ?? 0) >= (last.readiness?.threshold ?? 1) ? 'ok' : 'open' });
    const shadow = last.mode !== 'control';
    facts.push({ at: lineOf(last), k: 'Last move', v: `${moveLabel(sent(last))} · ${shadow ? 'rules' : 'Minion'}`, tone: 'ok' });
    if (shadow && last.legacy_move && last.legacy_move !== last.decision.move) facts.push({ at: lineOf(last), k: 'Minion would', v: `${moveLabel(last.decision.move)} (shadow, not sent)`, tone: 'open' });
    const q = [...decisions].reverse().find((r) => r.offer?.quote_id)?.offer.quote_id;
    if (q) facts.push({ at: lineOf(last), k: 'Quote', v: q, tone: 'server' });
  }
  if (b?.order) facts.push({ at: lastLine, k: 'Order', v: `${b.order.id} · ${fmtUsd(b.order.amount)} USD`, tone: 'server' });
  for (const h of d.handoffs.slice(-2)) facts.push({ at: lastLine, k: 'Handoff', v: `${h.kind.replace(/_/g, ' ')} · ${hhmm(h.at)}`, tone: 'warn' });
  const hits = d.outcomes.filter((o) => typeof o.hit === 'boolean');
  if (hits.length) facts.push({ at: lastLine, k: 'Predictions', v: `${hits.filter((o) => o.hit).length} of ${hits.length} came true`, tone: 'ok' });
  if (d.note) facts.push({ at: lastLine, k: 'Note', v: d.note, tone: 'warn' });

  const lane = b?.lane ?? 'think';
  const first = decisions[0];
  return {
    key: b?.id ?? decisions[0]?.lead_id ?? 'lead',
    lead: {
      id: b?.id ?? first?.lead_id ?? '', name: b?.name ?? first?.lead_name ?? first?.lead_id ?? 'Customer',
      meta: [b?.segment ? b.segment[0].toUpperCase() + b.segment.slice(1) : null, b?.market].filter(Boolean).join(' · '),
      tier: TIER[b?.tier ?? ''] ?? '—',
      consent: { call: !!b?.consent?.voice && !b.consent.opted_out_all, whatsapp: !!b?.consent?.whatsapp && !b.consent.opted_out_all, email: !!b?.consent?.email && !b.consent.opted_out_all },
    },
    title: `${b?.name ?? first?.lead_name ?? 'Customer'} · ${decisions.length} decision${decisions.length === 1 ? '' : 's'} · ${lines.length} messages`,
    verdict: VERDICT[lane] ?? VERDICT.think,
    lines,
    facts,
    threshold: last?.readiness?.threshold ?? 0.5,
    startP: first?.readiness?.prev ?? 0,
    offerAt,
    turns,
  };
}

export function LiveLead({ id }: { id: string }) {
  const [d, setD] = useState<LeadDetail | null>(null);
  const seen = useRef(''); // the last answer: a refresh that brings nothing new does not redraw (or replay) the chat
  useEffect(() => { setLastLead(id); }, [id]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let t = 0;
    // the server history may be held back by the request limit: then ask again in 10 s, otherwise every 30 s
    const load = () => fetchLead(id).then((x) => {
      if (!alive) return;
      const sig = JSON.stringify([x.decisions.length, x.outcomes.length, x.messages, x.calls?.map((c) => c.turns.length), x.handoffs.length, x.lead?.lane, x.lead?.order?.id, x.note]);
      if (sig !== seen.current) { seen.current = sig; setD(x); }
      setErr(null);
      t = window.setTimeout(load, x.messages === null && x.note ? 10000 : 30000);
    }, (e) => { if (alive) { setErr(String(e?.message ?? e)); t = window.setTimeout(load, 10000); } });
    load();
    return () => { alive = false; window.clearTimeout(t); };
  }, [id]);
  const story = useMemo(() => (d ? buildStory(d) : null), [d]);
  // a live conversation can be long: play it three times faster than the sample stories
  useEffect(() => {
    if (!story) return;
    const t = window.setTimeout(() => currentTimeline()?.timeScale(3), 60);
    return () => window.clearTimeout(t);
  }, [story?.key, story?.lines.length]);
  if (err && !d) return <div className="ld-empty faint" style={{ padding: 32 }}><BackToBoard />Could not read {id}: {err}</div>;
  if (!d) return <div className="ld-empty faint" style={{ padding: 32 }}><BackToBoard />Reading {id} from the organizers’ server and the decision trace…</div>;
  if (!story && d.messages === null && d.note) return <div className="ld-empty faint" style={{ padding: 32 }}><BackToBoard />{/closed/.test(d.note) ? <>The organizers have closed the API, so {d.lead?.name ?? id}’s messages cannot be read now.</> : <>Reading {d.lead?.name ?? id}’s conversation from the organizers’ server… (it opens in a few seconds)</>}</div>;
  if (!story) return <div className="ld-empty faint" style={{ padding: 32 }}><BackToBoard />{d.lead?.name ?? id} has not been contacted on this run{d.lead?.lane === 'untouched' ? ': the pass they want is sold out, or there is no consent' : ''}.</div>;
  return <><BackToBoard /><LeadView key={`${story.key}-${story.lines.length}`} story={story} /></>;
}

/** the way back to every customer (the board), always in the same place */
export function BackToBoard() {
  return <button className="btn btn-secondary btn-sm lr-back" onClick={() => go('run', 'running')}><ArrowLeft size={14} aria-hidden />All customers</button>;
}
