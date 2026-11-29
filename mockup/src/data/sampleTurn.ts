// A SAMPLE decision ("Why this reply?") for an agent reply that has no recorded foresight trace in the mockup.
// Built only from what the story already holds: readiness before and after the customer's line, the offer line at that
// moment, whether this reply is the one offer / a follow-up, and the customer's next line. The futures, scores and
// customer kinds are illustrative in the same shape as TURNS in story.ts (mockup/CONTRACT.md); the live Minion trace
// replaces them when the backend is connected. The panel labels them "sample".
import type { Turn, Persona, Outcome, Move, Line, Candidate } from './story';
import type { RV } from '../screens/readiness/model';

const KINDS: [string, string, number][] = [
  ['h1', 'Investor-hunter', 0.24], ['h2', 'Price-sensitive', 0.22], ['h3', 'Skeptic', 0.18],
  ['h4', 'Time-poor', 0.14], ['h5', 'Partner decides', 0.12], ['h6', 'Eager', 0.1],
];
/** which kinds of customer turn to a yes first (Eager, Investor-hunter, Time-poor, …) */
const BUY_ORDER = [5, 0, 3, 1, 2, 4];

const clamp = (v: number, lo = 0.05, hi = 0.92) => Math.min(hi, Math.max(lo, v));
const r2 = (v: number) => Math.round(v * 100) / 100;
function seed(s: string) { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }

function personas(score: number, softNo: Outcome): Persona[] {
  const buys = Math.max(0, Math.min(6, Math.round(score * 6)));
  return KINDS.map(([id, label, weight], i) => {
    const rank = BUY_ORDER.indexOf(i);
    const outcome: Outcome = rank < buys ? 'buy' : rank === 5 ? softNo : 'think';
    return { id, label, weight, outcome, path: [] };
  });
}

function candidate(id: string, move: Move, text: string, score: number, softNo: Outcome): Candidate {
  const rest = 1 - score;
  return {
    id, move, text, en: text, gist: text, blocked: null, score: r2(score),
    outcomes: { buy: r2(score), think: r2(rest * 0.6), leave: r2(rest * 0.3), opt_out: r2(rest * 0.1), violation: 0 },
    personas: personas(score, softNo),
  };
}

const ALT_TEXT: Record<Move, string> = {
  ask_to_buy: 'Offer the pass now, at the server’s price.',
  answer: 'Answer the question first and keep the offer.',
  quote: 'Name the price from the server now.',
  follow_up: 'Send one summary later.',
  end: 'Close the conversation without a summary.',
  discover: 'Ask what matters most to them.',
};

export function sampleTurn(rv: RV, i: number): Turn {
  const lines = rv.lines;
  const line = lines[i];
  const s = seed(`${rv.story.key}:${line.id}`);
  const stamps = line.stamps ?? [];
  const isOffer = i === rv.offerIdx || stamps.some((x) => x.kind === 'quote');
  const isFollow = !isOffer && (line.ch !== 'call' || stamps.some((x) => x.kind === 'message' || x.kind === 'crm'));
  // the customer line this reply answers, and how readiness moved on it
  let k = -1;
  for (let j = i - 1; j >= 0; j--) if (lines[j].by === 'customer') { k = j; break; }
  const p = k >= 0 ? rv.series[k] : rv.series[i];
  const prev = k >= 0 ? rv.before[k] : rv.before[i];
  const thr = rv.thr[i];
  const above = p >= thr;

  const chosenMove: Move = isOffer ? 'ask_to_buy' : isFollow ? 'follow_up' : 'answer';
  const altMove: Move = chosenMove === 'ask_to_buy' ? 'answer' : chosenMove === 'answer' ? 'ask_to_buy' : 'end';
  const chosenScore = chosenMove === 'ask_to_buy' ? clamp(0.35 + 0.5 * p) : chosenMove === 'answer' ? clamp(0.22 + 0.4 * p) : clamp(0.18 + 0.3 * p);
  const altScore = clamp(chosenScore * (chosenMove === 'answer' ? 0.48 : 0.55), 0.03);
  const softNo: Outcome = rv.story.key === 'optout' ? 'opt_out' : 'leave';
  const chosen = candidate('s1', chosenMove, line.en ?? line.text, chosenScore, softNo);
  const alt = candidate('s2', altMove, ALT_TEXT[altMove], altScore, softNo);

  const cust = k >= 0 ? lines[k] : undefined;
  let next: Line | undefined;
  for (let j = i + 1; j < lines.length; j++) if (lines[j].by === 'customer') { next = lines[j]; break; }
  const reason = chosenMove === 'ask_to_buy'
    ? `Readiness ${p.toFixed(2)} reached the offer line ${thr.toFixed(2)}: make the one offer, at the server’s price.`
    : chosenMove === 'answer'
      ? `Readiness ${p.toFixed(2)} is ${above ? 'near' : 'below'} the offer line ${thr.toFixed(2)}: answer first, keep the offer for later.`
      : 'The conversation is closing: one summary on the channel the customer allows, nothing more.';
  const quote = stamps.find((x) => x.kind === 'quote');
  const nF = 240 + (s % 80);
  return {
    turn: i,
    lead_id: rv.story.lead.id,
    channel: line.ch,
    mode: 'shadow',
    readiness: {
      p: r2(p), prev: r2(prev), threshold: r2(thr),
      contrib: cust ? [{ quote: cust.text, en: cust.en ?? cust.text, delta: r2(p - prev), signal: 'customer line' }] : [],
    },
    offer: { tokens_left: isOffer ? 0 : 1, fired: isOffer, quote_id: quote?.id ?? null },
    decision: { move: chosenMove, chosen: 's1', reason },
    foresight: { engine: 'local_twin', n_futures: nF, n_distinct: 28 + (s % 24), n_messages: nF * 3, ms: 4 + (s % 4), horizon: 3, candidates: [chosen, alt] },
    prediction: next ? { next: next.text, en: next.en ?? next.text, intent: next.ghost?.intent ?? 'reply' } : { next: '', en: 'No reply expected on this channel.', intent: 'none' },
  };
}
