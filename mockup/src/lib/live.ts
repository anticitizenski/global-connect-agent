// The live link: polls the read-only adapter (server/live.js, mounted at /api/live by vite.config.ts or served by
// `node server/live.js --static dist`). While it answers, the console shows the running agent; when it does not, the
// console falls back to the sample data and says so on screen.
import { useSyncExternalStore } from 'react';

export type Move = 'discover' | 'answer' | 'quote' | 'ask_to_buy' | 'follow_up' | 'end';
export type Lane = 'sold' | 'think' | 'human' | 'closed' | 'untouched';

export const MOVE_LABEL: Record<string, string> = { discover: 'Ask a question', answer: 'Answer', quote: 'Name the price', ask_to_buy: 'Ask for the sale', follow_up: 'Follow up in writing', end: 'Close' };
export const moveLabel = (m: string | null | undefined) => (m ? MOVE_LABEL[m] ?? m : '—');

export interface FeedItem {
  seq: number; at: string; lead_id: string; lead_name: string | null; channel: 'call' | 'whatsapp' | 'email'; turn: number; mode: 'shadow' | 'control';
  customer_line: string | null; customer_line_en: string | null;
  heard: { signal: string; label: string; delta: number }[];
  readiness: { p: number | null; prev: number | null; threshold: number | null };
  foresight: { n_futures: number | null; n_messages: number | null; ms: number | null; candidates: { move: string; buy: number | null }[]; blocked: number };
  move: { executed: string; by: 'rules' | 'minion'; minion: string | null; rules: string | null; differs: boolean };
  reason: string | null; prediction: string | null; outcome: { label: string | null; hit: boolean | null } | null;
}

export interface LiveStatus {
  now: string;
  run: { run_id: string | null; kind: string | null; status: string | null };
  watcher: null | { at: string | null; run_short: string | null; kind: string | null; hidden: boolean; idle: boolean; leads_worked: number | null; leads_total: number | null; orders: number | null; pending: number | null; audit: number | null;
    model: { ok: number; late: number; fail: number; avg_s: number | null } | null; api_per_min: number | null; minion: { mode: string; decisions: number; agree_pct: number | null } | null; handoffs: number | null;
    last_event?: { type: string; age_s: number } | null;
    line: string | null; started: string | null; age_s: number | null; process_alive: boolean | null; fresh: boolean };
  scenarios: null | { at_local: string; status: string; ok: boolean; passed: number | null; total: number | null; policy_pct: number | null; quote_accuracy_pct: number | null; consent_attempts: number | null; double_orders: number | null; audit_entries: number | null; file_age_s: number };
  server: { error: string | null; fetched_at: string | null; age_s?: number; from_snapshot?: boolean; orders?: number; confirmed_orders?: number; confirmed_revenue_usd?: number; leads?: number; audit_entries?: number | null; audit_more?: boolean | null;
    stages?: Record<string, number>; orders_by_tier?: Record<string, number>; orders_by_segment?: Record<string, number>; leads_by_segment?: Record<string, number>;
    seats?: { tier_id: string; price_usd: number | null; available: number; capacity: number; state: string }[] };
  trace: { file: string | null; decisions: number; shadow: number; control: number; last_at: string | null; last_min?: number; last_10_min?: number; agree: { n: number; same: number; recent_n: number; recent_same: number }; predictions: { n: number; hit: number } };
  handoffs: { count: number; by_kind: Record<string, number>; last_at: string | null };
  api: { used_last_min: number; max_per_min: number };
}

export interface BoardLead {
  id: string; name: string; segment: string | null; tier: string | null; market: string | null; stage: string | null; lane: Lane; handoff: boolean;
  consent: { voice: boolean; whatsapp: boolean; email: boolean; opted_out_all: boolean } | null;
  order: { id: string; amount: number; state: string; tier: string; at: string } | null;
  readiness: { p: number | null; prev: number | null; threshold: number | null; at: string; turn: number; mode: string; move: string; minion: string | null } | null;
  last_at: string | null;
}
export interface Board { fetched_at: string | null; counts: Partial<Record<Lane, number>>; leads: BoardLead[] }

export interface RawDecision {
  lead_id: string; lead_name?: string; turn: number; at: string; channel: 'call' | 'whatsapp' | 'email'; mode?: 'shadow' | 'control'; legacy_move?: string;
  customer_line?: string; customer_line_en?: string;
  readiness: { p: number; prev: number; threshold: number; contrib: { msg_id?: string; quote: string; quote_en?: string; delta: number; signal: string }[] };
  offer: { tokens_left: number; fired: boolean; quote_id: string | null };
  decision: { move: string; chosen: string; reason: string };
  foresight: { engine: string; n_futures: number; n_messages: number; ms: number; candidates: { id: string; move?: string; text: string; text_en?: string; blocked: null | { reason: string }; score: number; outcomes: Record<string, number>; personas?: { id: string; label: string; weight: number; outcome: string; path?: { by: string; text: string; text_en?: string }[] }[] }[] };
  prediction?: { next_customer: string; next_customer_en?: string };
}
export interface LeadDetail {
  lead: BoardLead | null;
  decisions: RawDecision[];
  outcomes: { turn: number; label: string | null; hit: boolean | null; msg_id: string | null }[];
  handoffs: { at: string; kind: string; channel: string; customer_quote: string; what_agent_did: string; crm_activity_id: string | null }[];
  messages: { id: string; at: string; channel: 'whatsapp' | 'email'; by: 'agent' | 'customer'; text: string; subject: string | null; status: string | null }[] | null;
  calls: { id: string; started_at: string; disposition: string | null; turns: { id: string; at: string; by: 'agent' | 'customer'; text: string }[] }[] | null;
  note: string | null;
}

interface State { up: boolean | null; status: LiveStatus | null; feed: FeedItem[]; board: Board | null; error: string | null; at: number }
let state: State = { up: null, status: null, feed: [], board: null, error: null, at: 0 };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };

async function getJson<T>(url: string, ms = 8000): Promise<T> {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json() as Promise<T>;
}

let started = false;
/** Start polling once (Shell calls it). status 5 s, feed 3 s, board 30 s. Once live data has arrived the screen
 *  stays live: a slow or failed answer keeps the last data (the badge shows its age), it never flips to the sample.
 *  Only a console that never reached the live data falls back to the sample. */
export function startLive() {
  if (started || typeof window === 'undefined') return;
  started = true;
  let failures = 0; // one slow answer does not flip a live screen to the sample
  const status = async () => {
    try { const s = await getJson<LiveStatus>('/api/live/status', 15000); failures = 0; set({ up: true, status: s, error: null, at: Date.now() }); }
    catch (e) {
      failures++;
      if (state.status) set({ error: String((e as Error).message ?? e) }); // keep showing the last live data
      else if (failures >= 2) set({ up: false, error: String((e as Error).message ?? e) });
    }
  };
  const feed = async () => {
    if (state.up === false && !state.status) return;
    try { const f = await getJson<{ seq: number; items: FeedItem[] }>('/api/live/feed?limit=25'); if (f.items.length !== state.feed.length || f.items[0]?.seq !== state.feed[0]?.seq || JSON.stringify(f.items[0]?.outcome) !== JSON.stringify(state.feed[0]?.outcome)) set({ feed: f.items }); }
    catch { /* status decides up/down */ }
  };
  const board = async () => {
    if (state.up === false && !state.status) return;
    try { set({ board: await getJson<Board>('/api/live/board', 15000) }); } catch { /* keep the last board */ }
  };
  status().then(() => { feed(); board(); });
  window.setInterval(status, 5000);
  window.setInterval(feed, 3000);
  window.setInterval(board, 30000);
}

export function useLive(): State {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
}

/** the live customer opened last (the Customer button returns to them) */
let lastLead: string | null = null;
export const getLastLead = () => lastLead;
export const setLastLead = (id: string) => { lastLead = id; };

export async function fetchLead(id: string): Promise<LeadDetail> {
  return getJson<LeadDetail>(`/api/live/lead/${encodeURIComponent(id)}`, 30000);
}

// ---------- small formatters ----------
export const fmtUsd = (v: number | null | undefined) => (typeof v === 'number' ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
export const fmtInt = (v: number | null | undefined) => (typeof v === 'number' ? v.toLocaleString('en-US') : '—');
export const fmtP = (v: number | null | undefined) => (typeof v === 'number' ? v.toFixed(2) : '—');
/** "14:07" in Istanbul time (UTC+3), from an ISO time */
export const hhmm = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(+d) ? '—' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Europe/Istanbul' });
};
export const ago = (iso: string | null | undefined, now = Date.now()) => {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

import { useData } from './store';
/** What the screens show: the running agent while the adapter answers and Live is chosen, otherwise the sample. */
export function useMode(): 'live' | 'sample' {
  const d = useData();
  const l = useLive();
  // live only when the adapter can actually read a run (on a machine without a working key it answers with run_id null)
  return d.mode === 'live' && l.up === true && !!l.status?.run?.run_id ? 'live' : 'sample';
}
