// Live trace from the backend (mockup/CONTRACT.md), read through the dev server's read-only /__runs bridge.
// Converts Minion turns into the shape the Foresight screen draws. Falls back to the sample when nothing is there.
import type { Turn, Candidate, Outcome, Move } from './story';

interface RawPersona { id: string; label: string; weight: number; outcome: string; path?: { by: string; text: string; text_en?: string }[] }
interface RawCandidate { id: string; text: string; text_en?: string; blocked: null | { reason: string }; score: number; outcomes: Record<string, number>; personas?: RawPersona[] }
interface RawTurn {
  v: number; kind?: string; run_id: string; lead_id: string; turn: number; at?: string; channel: 'call' | 'whatsapp' | 'email'; mode?: 'shadow' | 'control'; legacy_move?: string;
  readiness: { p: number; prev: number; threshold: number; contrib: { msg_id?: string; quote: string; quote_en?: string; delta: number; signal: string }[] };
  offer: { tokens_left: number; fired: boolean; quote_id: string | null };
  decision: { move: string; chosen: string; reason: string };
  foresight: { engine: string; n_futures: number; n_distinct?: number; n_messages: number; ms: number; horizon?: number; candidates: RawCandidate[] };
  prediction?: { next_customer: string; next_customer_en?: string; actual_msg_id: string | null; hit: boolean | null };
  customer_line?: string; customer_line_en?: string; lead_name?: string;
}
interface RawOutcome { kind: 'outcome'; lead_id: string; turn: number; hit: boolean; actual_label?: string }

const OUT: Outcome[] = ['buy', 'think', 'leave', 'opt_out', 'violation'];
const asOutcome = (o: string): Outcome => (OUT.includes(o as Outcome) ? (o as Outcome) : 'think');
const MOVES: Move[] = ['discover', 'answer', 'quote', 'ask_to_buy', 'follow_up', 'end'];
const asMove = (m: string): Move => (MOVES.includes(m as Move) ? (m as Move) : 'answer');

// Minion candidates are moves, described in brackets (Turkish or English): map them to a move and an English label.
const MOVE_TEXT: [RegExp, Move, string][] = [
  [/yanıtlar|answers your question/i, 'answer', 'Answer the question or objection'],
  [/satın almak isteyip|asks whether you want to buy/i, 'ask_to_buy', 'Present the terms and ask to buy'],
  [/fiyatı söyler|states the price/i, 'quote', 'State the price from the server quote'],
  [/yazılı gönderir|in writing/i, 'follow_up', 'Send the details in writing, follow up later'],
  [/kapatır|closes the conversation|ends the/i, 'end', 'Close the conversation politely'],
];
const moveOf = (text: string): [Move, string] | null => { const m = MOVE_TEXT.find(([re]) => re.test(text)); return m ? [m[1], m[2]] : null; };

export type LiveTurn = Turn & { customer?: { text: string; en: string }; leadName?: string; hit?: boolean | null };
export interface LiveTrace { file: string; files: string[]; turns: LiveTurn[]; raw: RawTurn[]; hits: { n: number; ok: number } }

export async function loadLiveTrace(): Promise<LiveTrace | null> {
  try {
    const list = (await (await fetch('/__runs/foresight')).json()) as { name: string }[];
    const files = list.filter((f) => f.name.endsWith('.jsonl') && !/^(handoffs|rewind)-/.test(f.name)).map((f) => f.name);
    if (!files.length) return null;
    // newest file that holds a real "hold, then offer above the line" moment; else the newest file with any turns
    let best: LiveTrace | null = null;
    for (const name of files) {
      const t = await readTrace(name, files);
      if (!t) continue;
      if (!best) best = t;
      if (hasCrossing(t.turns)) return t;
    }
    return best;
  } catch {
    return null;
  }
}

export function hasCrossing(turns: Turn[]) {
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i - 1], b = turns[i];
    if (a.lead_id === b.lead_id && b.decision.move === 'ask_to_buy' && a.readiness.p < a.readiness.threshold && b.readiness.p >= b.readiness.threshold) return true;
  }
  return false;
}

async function readTrace(name: string, files: string[]): Promise<LiveTrace | null> {
  try {
    const { text } = (await (await fetch(`/__runs/foresight/${name}`)).json()) as { text: string };
    const rows = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    let raw = rows.filter((r: RawTurn) => r.kind !== 'outcome' && r.foresight) as RawTurn[];
    // once Minion decides (mode: control), show only those turns: earlier shadow rows were a test phase
    if (raw.some((r) => r.mode === 'control')) raw = raw.filter((r) => r.mode === 'control');
    const outcomes = rows.filter((r: RawOutcome) => r.kind === 'outcome') as RawOutcome[];
    if (!raw.length) return null;
    const hitOf = new Map(outcomes.map((o) => [`${o.lead_id}#${o.turn}`, o.hit]));
    return {
      file: name, files, raw,
      turns: raw.map((r) => ({ ...toTurn(r), customer: r.customer_line ? { text: r.customer_line, en: r.customer_line_en ?? r.customer_line } : undefined, leadName: r.lead_name, hit: hitOf.get(`${r.lead_id}#${r.turn}`) ?? null })),
      hits: { n: outcomes.length, ok: outcomes.filter((o) => o.hit).length },
    };
  } catch {
    return null;
  }
}

const pretty = (l: string) => { const t = l.replace(/[-_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

export function toTurn(r: RawTurn): Turn {
  const cands: Candidate[] = r.foresight.candidates.slice(0, 4).map((c) => ({
    id: c.id,
    move: (c as { move?: string }).move ? asMove((c as { move?: string }).move!) : moveOf(c.text)?.[0] ?? asMove(r.decision.chosen === c.id ? r.decision.move : 'answer'),
    text: c.text,
    en: c.text_en ?? moveOf(c.text)?.[1] ?? c.text,
    gist: moveOf(c.text)?.[1],
    blocked: c.blocked ? { reason: c.blocked.reason.replace(/_/g, ' '), rule: c.blocked.reason } : null,
    score: c.score,
    outcomes: OUT.reduce((m, k) => ({ ...m, [k]: c.outcomes[k] ?? 0 }), {} as Record<Outcome, number>),
    personas: (c.personas ?? []).slice(0, 6).map((p) => ({
      id: p.id, label: pretty(p.label), weight: p.weight, outcome: asOutcome(p.outcome),
      path: (p.path ?? []).map((x) => ({ by: x.by === 'agent' ? 'agent' as const : 'customer' as const, text: x.text_en ?? x.text })),
    })),
  }));
  return {
    turn: r.turn, lead_id: r.lead_id, channel: r.channel, mode: r.mode ?? 'control',
    readiness: { p: r.readiness.p, prev: r.readiness.prev, threshold: r.readiness.threshold, contrib: r.readiness.contrib.slice(-3).map((c) => ({ quote: c.quote, en: c.quote_en ?? c.quote, delta: c.delta, signal: c.signal })) },
    offer: r.offer,
    decision: { move: asMove(r.decision.move), chosen: r.decision.chosen, reason: r.decision.reason },
    legacy_move: r.legacy_move ? asMove(r.legacy_move) : undefined,
    foresight: { engine: 'local_twin', n_futures: r.foresight.n_futures, n_distinct: r.foresight.n_distinct ?? 0, n_messages: r.foresight.n_messages, ms: r.foresight.ms, horizon: r.foresight.horizon ?? 3, candidates: cands },
    prediction: { next: r.prediction?.next_customer ?? '', en: r.prediction?.next_customer_en ?? r.prediction?.next_customer ?? '', intent: '' },
  };
}
