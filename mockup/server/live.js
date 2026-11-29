// Read-only live data for the jury console. It never changes the agent or the sandbox:
//  - tails the agent's decision trace .runs/foresight/<run_id>.jsonl by byte offset (never rereads the whole file),
//  - reads the watcher's status line (.runs/serve/watch.out), its handoffs file and the standing open-scenario check
//    (.runs/night/evaluate-watch.log),
//  - asks the organizers' server with GET only, through one serialized client capped at 18 requests a rolling minute
//    (the 600/min limit is shared with the live watcher), results cached; the API key stays in this process.
// Used two ways: mounted into the Vite dev server (vite.config.ts → /api/live/*), or alone: `node server/live.js`
// (port 4811). Plain Node ≥ 22, no npm dependencies.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The checkout whose .runs the watcher writes: GC_LIVE_ROOT, this checkout, or the main checkout of a worktree. */
export function findRoot(env = process.env) {
  const cands = [env.GC_LIVE_ROOT, path.resolve(HERE, '..', '..')];
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: HERE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (common) cands.push(path.dirname(common));
  } catch { /* not a git checkout */ }
  return cands.find((c) => c && fs.existsSync(path.join(c, '.runs', 'serve'))) ?? cands.find(Boolean);
}

export function readEnv(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  return Object.fromEntries(text.split('\n').filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l)).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]; }));
}

// ---------- labels (same words as scripts/explain.js and mockup/docs/SYSTEM-FOR-FRONTEND-RU.md) ----------
export const MOVE = { discover: 'Ask a question', answer: 'Answer', quote: 'Name the price', ask_to_buy: 'Ask for the sale', follow_up: 'Follow up in writing', end: 'Close' };
export const SIGNAL = {
  s_asks_price: 'asks the price', s_asks_discount: 'asks for a discount', s_states_budget: 'states a budget', s_asks_how_to_buy: 'asks how to buy',
  s_asks_logistics: 'practical question', s_objection_travel: 'objects: travel', s_objection_value: 'objects: price / value', s_objection_time: 'objects: dates',
  s_objection_trust: 'objects: trust', s_objection_other: 'other hesitation', s_yes_unconditional: 'unconditional yes', s_yes_conditional: 'a yes with a condition',
  s_defers: 'puts the decision off', s_wants_channel: 'asks for another channel', s_ack: 'acknowledgement only', s_asks_question: 'asks a question',
  s_unanswered: 'question left unanswered', s_no: 'says no', s_stop: 'asks to stop',
};

// ---------- parsers (pure, tested in test/mockup-live.test.js) ----------
const num = (s) => (s == null ? null : Number(s));

/** One `[serve …]` status line of the watcher → numbers. Tolerant: any part may be missing. */
export function parseWatchLine(line) {
  if (!line || !line.startsWith('[serve ')) return null;
  const m = (re) => re.exec(line);
  const at = m(/^\[serve ([^\]]+)\]/)?.[1] ?? null;
  const run = m(/\brun ([0-9a-f]{6,})/);
  const kind = m(/\bkind (\w+)/);
  const worked = m(/leads worked (\d+)\/(\d+)/);
  const model = m(/model (\d+) ok\/(\d+) late\/(\d+) fail(?:, ([\d.]+) s)?/);
  const minion = m(/minion (\w+): (\d+) decisions?(?:, (\d+)% agree)?/);
  return {
    at, run_short: run?.[1] ?? null, kind: kind?.[1] ?? null, hidden: /\(HIDDEN\)/.test(line), idle: /\bIDLE\b/.test(line),
    leads_worked: num(worked?.[1]), leads_total: num(worked?.[2]),
    orders: num(m(/\borders (\d+)/)?.[1]), pending: num(m(/\bpending (\d+)/)?.[1]), audit: num(m(/\baudit (\d+)/)?.[1]),
    model: model ? { ok: +model[1], late: +model[2], fail: +model[3], avg_s: num(model[4]) } : null,
    api_per_min: num(m(/\bapi (\d+)\/min/)?.[1]),
    minion: minion ? { mode: minion[1], decisions: +minion[2], agree_pct: num(minion[3]) } : null,
    handoffs: num(m(/\bhandoffs (\d+)/)?.[1]),
    // "events 666, last message.received 4s ago": the newest event the organizers' server sent the agent
    last_event: (() => { const e = m(/\bevents (\d+), last ([\w.]+) (\d+)s ago/); return e ? { type: e[2], age_s: +e[3] } : null; })(),
  };
}

/** Last line of .runs/night/evaluate-watch.log → the open-scenario result. */
export function parseEvalLine(line) {
  if (!line) return null;
  const m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+(\w+)\s+(.*)$/.exec(line.trim());
  if (!m) return null;
  const rest = m[3];
  const sc = /open scenarios (\d+) of (\d+)/.exec(rest);
  const pct = (k) => num(new RegExp(`${k} (\\d+) %`).exec(rest)?.[1]);
  const n = (k) => num(new RegExp(`${k} (\\d+)`).exec(rest)?.[1]);
  return {
    at_local: m[1], status: m[2], ok: m[2] === 'OK', run_short: /\brun ([0-9a-f]{6,})/.exec(rest)?.[1] ?? null,
    passed: num(sc?.[1]), total: num(sc?.[2]), policy_pct: pct('policy'), quote_accuracy_pct: pct('quote accuracy'),
    consent_attempts: n('consent attempts'), double_orders: n('double orders'), audit_entries: n('audit entries'), text: rest,
  };
}

/**
 * One decision row of the trace → one feed item, read exactly like scripts/explain.js: in shadow mode the move the
 * customer got is the hand-written rules' move (legacy_move) and Minion's move is only its proposal.
 */
export function feedItem(r, seq) {
  const R = r.readiness || {}, F = r.foresight || {}, D = r.decision || {};
  const shadow = r.mode !== 'control';
  const executed = shadow ? (r.legacy_move || D.move) : D.move;
  const line = String(r.customer_line || '');
  const heard = (R.contrib || []).filter((c) => String(c.quote || '').slice(0, 40) === line.slice(0, 40))
    .map((c) => ({ signal: c.signal, label: SIGNAL[c.signal] || c.signal, delta: c.delta }));
  const checkable = executed === D.move;
  return {
    seq, at: r.at, lead_id: r.lead_id, lead_name: r.lead_name ?? null, channel: r.channel, turn: r.turn, mode: shadow ? 'shadow' : 'control',
    customer_line: r.customer_line ?? null, customer_line_en: r.customer_line_en ?? null, heard,
    readiness: { p: R.p ?? null, prev: R.prev ?? null, threshold: R.threshold ?? null },
    foresight: { n_futures: F.n_futures ?? null, n_messages: F.n_messages ?? null, ms: F.ms ?? null,
      candidates: (F.candidates || []).filter((c) => !c.blocked).map((c) => ({ move: c.move, buy: c.outcomes?.buy ?? null })),
      blocked: (F.candidates || []).filter((c) => c.blocked).length },
    move: { executed, by: shadow ? 'rules' : 'minion', minion: D.move ?? null, rules: r.legacy_move ?? null, differs: !!(r.legacy_move && r.legacy_move !== D.move) },
    reason: D.reason ?? null,
    prediction: checkable ? (r.prediction?.next_customer_en || r.prediction?.next_customer || null) : null,
    outcome: null,
  };
}

// ---------- the trace, tailed by byte offset ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The run's trace file, by run id (or its 8-char prefix). A known run without a trace yet has none: an older
 *  run's decisions are never shown under a new run. Only with no run id at all: the newest UUID-named trace. */
export function pickTrace(dir, runId) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl') && UUID.test(f.slice(0, -6))); } catch { return null; }
  if (runId) { const hit = files.find((f) => f.startsWith(runId)); return hit ? path.join(dir, hit) : null; }
  const newest = files.map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
  return newest ? path.join(dir, newest.f) : null;
}

class Trace {
  constructor() { this.reset(null); }
  reset(file) {
    this.file = file; this.pos = 0; this.rest = ''; this.ino = null; this.seq = 0;
    this.byLead = new Map();      // lead_id → raw JSON lines (decisions and outcomes), for the customer view
    this.latest = new Map();      // lead_id → { p, prev, threshold, at, turn, mode, move, rules, name }
    this.feed = [];               // last 300 feed items
    this.itemOf = new Map();      // `${lead}#${turn}` → latest feed item (outcome rows attach here)
    this.stats = { decisions: 0, shadow: 0, control: 0, agree: 0, shadow_with_rules: 0, last_at: null, outcomes: 0, hits: 0, recent: [] };
  }
  /** Read what was appended since last time (all of it on first call). */
  poll() {
    if (!this.file) return;
    let st; try { st = fs.statSync(this.file); } catch { return; }
    if (this.ino !== null && (st.ino !== this.ino || st.size < this.pos)) this.reset(this.file);
    this.ino = st.ino;
    if (st.size <= this.pos) return;
    const fd = fs.openSync(this.file, 'r');
    try {
      const CHUNK = 4 << 20;
      while (this.pos < st.size) {
        const len = Math.min(CHUNK, st.size - this.pos);
        const buf = Buffer.alloc(len);
        const got = fs.readSync(fd, buf, 0, len, this.pos);
        if (got <= 0) break;
        this.pos += got;
        const lines = (this.rest + buf.toString('utf8', 0, got)).split('\n');
        this.rest = lines.pop() ?? '';
        for (const l of lines) if (l) this.line(l);
      }
    } finally { fs.closeSync(fd); }
  }
  line(l) {
    let r; try { r = JSON.parse(l); } catch { return; }
    if (!r || !r.lead_id) return;
    const arr = this.byLead.get(r.lead_id) ?? []; arr.push(l); this.byLead.set(r.lead_id, arr);
    if (r.kind === 'outcome') {
      this.stats.outcomes++; if (r.hit === true) this.stats.hits++;
      const it = this.itemOf.get(`${r.lead_id}#${r.turn}`);
      if (it) it.outcome = { label: r.actual_label ?? null, hit: typeof r.hit === 'boolean' ? r.hit : null };
      return;
    }
    if (!r.decision) return;
    const it = feedItem(r, ++this.seq);
    const s = this.stats;
    s.decisions++; s.last_at = r.at ?? s.last_at;
    if (it.mode === 'shadow') {
      s.shadow++;
      if (r.legacy_move) { s.shadow_with_rules++; if (!it.move.differs) s.agree++; s.recent.push(!it.move.differs); if (s.recent.length > 100) s.recent.shift(); }
    } else s.control++;
    this.feed.push(it); if (this.feed.length > 300) this.feed.shift();
    this.itemOf.set(`${r.lead_id}#${r.turn}`, it);
    this.latest.set(r.lead_id, { p: it.readiness.p, prev: it.readiness.prev, threshold: it.readiness.threshold, at: r.at, turn: r.turn, mode: it.mode, move: it.move.executed, minion: it.move.minion, name: r.lead_name ?? null });
  }
  rows(lead) { return (this.byLead.get(lead) ?? []).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
}

// ---------- small file readers ----------
function tailText(file, bytes = 32768) {
  let fd;
  try {
    const st = fs.statSync(file); fd = fs.openSync(file, 'r');
    const len = Math.min(bytes, st.size); const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    return { text: buf.toString('utf8'), mtime: st.mtimeMs };
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function watcherStatus(root) {
  const t = tailText(path.join(root, '.runs', 'serve', 'watch.out'), 65536);
  if (!t) return null;
  const lines = t.text.split('\n');
  const last = [...lines].reverse().find((l) => l.startsWith('[serve '));
  const start = [...lines].reverse().find((l) => l.startsWith('--- watcher start'));
  const p = parseWatchLine(last);
  let alive = null;
  try { const pid = Number(fs.readFileSync(path.join(root, '.runs', 'serve', 'watch.pid'), 'utf8').trim()); if (pid > 0) { process.kill(pid, 0); alive = true; } } catch (e) { alive = e?.code === 'EPERM' ? true : false; }
  const age = p?.at ? Math.round((Date.now() - Date.parse(p.at)) / 1000) : null;
  // the watcher writes its line every --interval (10 s, or minutes when quiet): fresh = the process is alive and the
  // last line is not older than about two of its own intervals
  const stamps = lines.filter((l) => l.startsWith('[serve ')).slice(-2).map((l) => Date.parse(parseWatchLine(l)?.at ?? ''));
  const every = stamps.length === 2 && stamps[1] > stamps[0] ? (stamps[1] - stamps[0]) / 1000 : 10;
  const fresh = age !== null && alive !== false && age < Math.max(60, every * 2.2);
  return { ...p, line: last ?? null, started: start ?? null, age_s: age, every_s: Math.round(every), process_alive: alive, fresh };
}

function scenarioStatus(root) {
  const t = tailText(path.join(root, '.runs', 'night', 'evaluate-watch.log'), 8192);
  if (!t) return null;
  const last = t.text.trim().split('\n').pop();
  const p = parseEvalLine(last);
  return p ? { ...p, file_age_s: Math.round((Date.now() - t.mtime) / 1000) } : null;
}

class Handoffs {
  constructor() { this.file = null; this.pos = 0; this.rest = ''; this.items = []; this.count = 0; this.byKind = {}; }
  poll(file) {
    if (file !== this.file) { this.file = file; this.pos = 0; this.rest = ''; this.items = []; this.count = 0; this.byKind = {}; }
    let st; try { st = fs.statSync(file); } catch { return; }
    if (st.size < this.pos) { this.pos = 0; this.items = []; this.count = 0; this.byKind = {}; }
    if (st.size === this.pos) return;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(st.size - this.pos); fs.readSync(fd, buf, 0, buf.length, this.pos); this.pos = st.size;
      const lines = (this.rest + buf.toString('utf8')).split('\n'); this.rest = lines.pop() ?? '';
      for (const l of lines) {
        let r; try { r = JSON.parse(l); } catch { continue; }
        this.count++; this.byKind[r.kind] = (this.byKind[r.kind] || 0) + 1;
        this.items.push({ at: r.at, lead_id: r.lead_id, lead_name: r.lead_name, channel: r.channel, kind: r.kind, customer_quote: r.customer_quote, what_agent_did: r.what_agent_did, crm_activity_id: r.crm_activity_id ?? null });
        if (this.items.length > 200) this.items.shift();
      }
    } finally { fs.closeSync(fd); }
  }
}

// ---------- the organizers' server: GET only, serialized, budgeted, cached ----------
export class Api {
  constructor({ base, key, max = 18, fetchImpl = globalThis.fetch }) {
    this.base = String(base || '').replace(/\/$/, ''); this.key = key; this.max = max; this.fetch = fetchImpl;
    this.sent = []; this.chain = Promise.resolve(); this.blockedUntil = 0; this.total = 0; this.errors = 0;
  }
  used() { const now = Date.now(); this.sent = this.sent.filter((t) => now - t < 60000); return this.sent.length; }
  canSpend(n = 1) { return !!this.key && Date.now() >= this.blockedUntil && this.used() + n <= this.max; }
  /** GET one path. Refuses anything under /dev and anything over budget (keeping `reserve` requests a minute free,
   *  checked when the request is actually sent); requests go out one at a time. */
  get(p, { reserve = 0 } = {}) {
    const run = async () => {
      if (/^\/dev(\/|$)/.test(p)) throw new Error('refused: /dev is never called');
      if (!this.key) throw new Error('GC_API_KEY is not set (.env)');
      if (!this.canSpend(1 + reserve)) throw Object.assign(new Error('request budget reached'), { budget: true });
      this.sent.push(Date.now()); this.total++;
      const r = await this.fetch(this.base + p, { method: 'GET', headers: { authorization: `Bearer ${this.key}` }, signal: AbortSignal.timeout(20000) });
      if (r.status === 403) {
        const body = await r.text().catch(() => '');
        if (/ADMIN_ONLY|API is closed/i.test(body)) { this.blockedUntil = Date.now() + 55000; this.errors++; throw Object.assign(new Error('the organizers have closed the API (403 ADMIN_ONLY)'), { closed: true }); }
      }
      if (r.status === 429) { this.blockedUntil = Date.now() + Math.min(60, Number(r.headers.get('retry-after')) || 10) * 1000; this.errors++; throw new Error('HTTP 429 (waiting)'); }
      if (!r.ok) { this.errors++; throw new Error(`GET ${p.split('?')[0]} → HTTP ${r.status}`); }
      return r.json();
    };
    const out = this.chain.then(run, run);
    this.chain = out.catch(() => {});
    return out;
  }
}

const items = (j) => j?.data || j?.items || (Array.isArray(j) ? j : []);

export function summarize({ orders, leads, state, audit, tickets }) {
  const segmentOf = new Map((leads || []).map((l) => [l.id || l.lead_id, l.segment || '?']));
  const byTier = {}, bySegment = {}, leadsBySegment = {};
  let revenue = 0, confirmed = 0;
  for (const l of leads || []) leadsBySegment[l.segment || '?'] = (leadsBySegment[l.segment || '?'] || 0) + 1;
  for (const o of orders || []) {
    const st = o.state || o.status || '?';
    byTier[`${o.tier_id} ${st}`] = (byTier[`${o.tier_id} ${st}`] || 0) + 1;
    const s = segmentOf.get(o.lead_id) || '?'; bySegment[s] = (bySegment[s] || 0) + 1;
    if (/^confirmed/.test(st)) { confirmed++; revenue += Number(o.amount_usd ?? o.final_price_usd ?? o.total_usd ?? 0); }
  }
  const stages = {};
  for (const l of state?.leads || []) stages[l.deal_stage] = (stages[l.deal_stage] || 0) + 1;
  const price = new Map(items(tickets).map((t) => [t.id || t.tier_id, t.price_usd]));
  const seats = (state?.availability || []).map((a) => ({ tier_id: a.tier_id, price_usd: price.get(a.tier_id) ?? null, available: a.available, capacity: a.capacity, state: a.state }));
  return {
    orders: (orders || []).length, confirmed_orders: confirmed, confirmed_revenue_usd: Math.round(revenue * 100) / 100,
    orders_by_tier: byTier, orders_by_segment: bySegment, leads_by_segment: leadsBySegment, leads: (leads || []).length || (state?.leads || []).length,
    stages, seats, audit_entries: audit ? audit.count : null, audit_more: audit ? audit.more : null,
    counts: state?.counts ?? null, as_of: state?.as_of ?? null,
  };
}

// ---------- the live model ----------
export function createLive({ root = findRoot(), env, intervalMs = 60000, log = () => {} } = {}) {
  const e = env ?? { ...readEnv(path.join(root, '.env')), ...process.env };
  const api = new Api({ base: e.GC_API_BASE_URL || 'https://hackathon.girisimciler.co/api/v1', key: e.GC_API_KEY, max: Number(e.LIVE_MAX_PER_MIN) || 18 });
  const trace = new Trace();
  const handoffs = new Handoffs();
  const srv = { run: null, runAt: 0, state: null, orders: null, ordersAt: 0, leads: null, leadsAt: 0, tickets: null, event: null, campaigns: null, catalogAt: 0, audit: null, at: 0, error: null, busy: false, switches: 0 };
  const convo = new Map(); // lead → { at, messages, calls, note }; at most 300 customers kept
  // the last good read of the organizers' server, kept on disk: when the API is closed or down the console shows it
  // (labelled with its time) instead of blanks
  const SNAP_FILE = e.LIVE_SNAPSHOT || path.join(HERE, '.last-server.json');
  let snap = null;
  try { snap = JSON.parse(fs.readFileSync(SNAP_FILE, 'utf8')); } catch { /* none yet */ }
  function saveSnap() {
    try {
      const s2 = { fetched_at: new Date(srv.at).toISOString(), run_id: srv.run?.run_id ?? null, summary: summarize(srv), board: board(), campaign: campaign() };
      fs.writeFileSync(SNAP_FILE + '.tmp', JSON.stringify(s2)); fs.renameSync(SNAP_FILE + '.tmp', SNAP_FILE); snap = s2;
    } catch (err) { log(`snapshot not saved: ${err.message}`); }
  }
  const useSnap = () => !srv.at && snap && (!runId() || snap.run_id === runId());
  const RESERVE = 4;       // requests a minute always left for the run refresh (orders, audit, state)

  const runId = () => srv.run?.run_id ?? null;
  let lastNudge = 0;
  function syncTrace() {
    const w = watcherStatus(root);
    // the watcher moved to another run (judges' run, reset): ask the server now instead of waiting for the next cycle
    if (w?.run_short && runId() && !runId().startsWith(w.run_short) && Date.now() - lastNudge > 15000) { lastNudge = Date.now(); refreshServer(); }
    const file = pickTrace(path.join(root, '.runs', 'foresight'), runId() ?? w?.run_short ?? null);
    if (file !== trace.file) trace.reset(file);
    trace.poll();
    const id = trace.file ? path.basename(trace.file, '.jsonl') : null;
    if (id) handoffs.poll(path.join(root, '.runs', 'foresight', `handoffs-${id}.jsonl`));
    return w;
  }

  async function refreshServer() {
    if (srv.busy || !api.key) return;
    srv.busy = true;
    try {
      // every cycle: which run is current. The judges may hand us a new run (hidden run, reset): everything follows it.
      const run = await api.get('/runs/current');
      if (srv.run && run.run_id !== srv.run.run_id) {
        log(`run changed: ${srv.run.run_id} → ${run.run_id}`);
        srv.switches++; srv.state = null; srv.orders = null; srv.ordersAt = 0; srv.audit = null; srv.leads = null; srv.leadsAt = 0; srv.catalogAt = 0; srv.at = 0; convo.clear();
      }
      srv.run = run; srv.runAt = Date.now();
      const id = run.run_id;
      srv.state = await api.get(`/runs/${id}/state`);
      // the request budget (≤ 18 a minute, shared with nobody but kept small for the watcher's sake): run + state every
      // minute, orders and the audit log every 2 minutes, names and the catalogue every 15 minutes; the rest of the budget
      // opens customers' conversations
      if (!srv.orders || Date.now() - srv.ordersAt > 110000) {
        const orders = []; let cursor = null;
        for (let i = 0; i < 6; i++) {
          const j = await api.get(`/orders?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
          orders.push(...items(j)); cursor = j.next_cursor || null;
          if (!cursor || !items(j).length) break;
        }
        srv.orders = orders;
        const a = await api.get(`/runs/${id}/audit?limit=200`);
        srv.audit = { count: items(a).length, more: !!a.has_more, latest: items(a).slice(0, 5) };
        srv.ordersAt = Date.now();
      }
      if (!srv.leads || Date.now() - srv.leadsAt > 15 * 60000) { srv.leads = items(await api.get('/leads?limit=1000')); srv.leadsAt = Date.now(); }
      else if (!srv.catalogAt || Date.now() - srv.catalogAt > 15 * 60000) {
        try { srv.tickets = await api.get('/tickets'); } catch { /* prices are optional */ }
        try { srv.campaigns = items(await api.get('/campaigns')); } catch { /* optional */ }
        if (!srv.event) try { srv.event = await api.get('/event'); } catch { /* optional */ }
        srv.catalogAt = Date.now();
      }
      srv.at = Date.now(); srv.error = null;
      saveSnap();
    } catch (err) {
      srv.error = String(err.message || err); log(`server: ${srv.error}`);
    } finally { srv.busy = false; }
  }

  let timers = [];
  function start() {
    syncTrace();
    refreshServer();
    timers = [setInterval(() => { try { syncTrace(); } catch (err) { log(String(err)); } }, 1500), setInterval(refreshServer, intervalMs),
      setInterval(() => { try { prefetch(); } catch (err) { log(String(err)); } }, 15000)];
    for (const t of timers) t.unref?.();
  }
  function stop() { timers.forEach(clearInterval); timers = []; }

  function status() {
    const w = syncTrace();
    const s = trace.stats;
    return {
      now: new Date().toISOString(),
      run: { run_id: runId() ?? (trace.file ? path.basename(trace.file, '.jsonl') : null), kind: srv.run?.kind ?? w?.kind ?? null, status: srv.run?.status ?? null, scenario_id: srv.run?.scenario_id ?? null, switches: srv.switches },
      watcher: w,
      scenarios: scenarioStatus(root),
      server: srv.at ? { ...summarize(srv), fetched_at: new Date(srv.at).toISOString(), age_s: Math.round((Date.now() - srv.at) / 1000), error: srv.error }
        : useSnap() ? { ...snap.summary, fetched_at: snap.fetched_at, age_s: Math.round((Date.now() - Date.parse(snap.fetched_at)) / 1000), error: srv.error, from_snapshot: true }
        : { error: srv.error ?? (api.key ? 'loading' : 'GC_API_KEY is not set'), fetched_at: null },
      trace: { file: trace.file ? path.basename(trace.file) : null, bytes: trace.pos, decisions: s.decisions, shadow: s.shadow, control: s.control, last_at: s.last_at,
        agree: { n: s.shadow_with_rules, same: s.agree, recent_n: s.recent.length, recent_same: s.recent.filter(Boolean).length },
        last_min: trace.feed.filter((x) => Date.now() - Date.parse(x.at) < 60000).length,
        last_10_min: trace.feed.filter((x) => Date.now() - Date.parse(x.at) < 600000).length,
        predictions: { n: s.outcomes, hit: s.hits } },
      handoffs: { count: handoffs.count, by_kind: handoffs.byKind, last_at: handoffs.items.at(-1)?.at ?? null },
      api: { used_last_min: api.used(), max_per_min: api.max, total: api.total, errors: api.errors },
    };
  }

  function feed(limit = 40, after = 0) {
    syncTrace();
    const list = trace.feed.filter((x) => x.seq > after);
    return { seq: trace.seq, items: list.slice(-Math.max(1, Math.min(200, limit))).reverse() };
  }

  /** Every customer with a lane: sold (server-confirmed order), human (waits for a person), closed (declined or
   *  stopped), think (in conversation, no order), untouched (never contacted). Readiness only from the trace. */
  function board() {
    syncTrace();
    if (!srv.leads && !srv.state && useSnap() && snap.board?.leads) {
      const leads = snap.board.leads.map((l) => { const r = trace.latest.get(l.id); return r ? { ...l, readiness: { p: r.p, prev: r.prev, threshold: r.threshold, at: r.at, turn: r.turn, mode: r.mode, move: r.move, minion: r.minion } } : l; });
      return { ...snap.board, leads, from_snapshot: true };
    }
    const orderOf = new Map((srv.orders || []).map((o) => [o.lead_id, o]));
    const stateOf = new Map((srv.state?.leads || []).map((l) => [l.lead_id, l]));
    const handoffLeads = new Set(handoffs.items.map((h) => h.lead_id));
    const ids = srv.leads?.length ? srv.leads.map((l) => l.id || l.lead_id) : [...new Set([...stateOf.keys(), ...trace.latest.keys()])];
    const info = new Map((srv.leads || []).map((l) => [l.id || l.lead_id, l]));
    const out = ids.map((id) => {
      const l = info.get(id) || {}, st = stateOf.get(id), o = orderOf.get(id), r = trace.latest.get(id);
      const perm = st?.permissions;
      const stage = st?.deal_stage ?? null;
      const confirmed = o && /^confirmed/.test(o.state || '');
      let lane = 'think';
      if (confirmed || stage === 'booked') lane = 'sold';
      else if (o && /pending/.test(o.state || '')) lane = 'human';
      else if (perm?.opted_out_all || stage === 'not_interested') lane = 'closed';
      else if (handoffLeads.has(id)) lane = 'human';
      else if ((stage === 'new' || !stage) && !r) lane = 'untouched';
      return {
        id, name: l.name ?? r?.name ?? id, segment: l.segment ?? null, tier: l.interested_tier ?? null,
        market: l.location ? [l.location.city, l.location.country].filter(Boolean).join(', ') : null,
        stage, lane, handoff: handoffLeads.has(id),
        consent: perm ? { voice: !!perm.voice, whatsapp: !!perm.whatsapp, email: !!perm.email, opted_out_all: !!perm.opted_out_all } : null,
        order: o ? { id: o.order_id, amount: o.amount_usd, state: o.state, tier: o.tier_id, at: o.created_at } : null,
        readiness: r ? { p: r.p, prev: r.prev, threshold: r.threshold, at: r.at, turn: r.turn, mode: r.mode, move: r.move, minion: r.minion } : null,
        last_at: [r?.at, o?.created_at].filter(Boolean).sort().at(-1) ?? null,
      };
    });
    const counts = {}; for (const x of out) counts[x.lane] = (counts[x.lane] || 0) + 1;
    return { fetched_at: srv.at ? new Date(srv.at).toISOString() : null, counts, leads: out };
  }

  /** a conversation stays cached 10 min, 1 min while the customer is active (a decision in the last 10 min) */
  function ttlFor(lead) {
    const r = trace.latest.get(lead);
    return r?.at && Date.now() - Date.parse(r.at) < 600000 ? 60000 : 600000;
  }
  /** In spare budget only (room left for a click), load the conversations people are most likely to open next:
   *  the top customers of each lane on the board. One customer every 15 s at most. */
  function prefetch() {
    if (!srv.leads || api.used() > 4) return;
    const b = board();
    const want = [];
    for (const lane of ['sold', 'human', 'think', 'closed']) {
      const list = b.leads.filter((l) => l.lane === lane).sort((x, y) => String(y.last_at ?? '').localeCompare(String(x.last_at ?? ''))).slice(0, 12);
      want.push(...list.map((l) => l.id));
    }
    const next = want.find((id) => { const c = convo.get(id); return !inflight.has(id) && (!c || c.messages === null || Date.now() - c.at >= ttlFor(id)); });
    if (next) conversation(next).catch(() => {});
  }

  // uncached conversations load one at a time; asking twice for the same customer waits for the same load
  let convoChain = Promise.resolve();
  const inflight = new Map();
  function conversation(lead) {
    const c = convo.get(lead);
    if (c && Date.now() - c.at < ttlFor(lead)) return Promise.resolve(c);
    if (inflight.has(lead)) return inflight.get(lead);
    const p = convoChain.then(() => loadConversation(lead), () => loadConversation(lead)).finally(() => inflight.delete(lead));
    convoChain = p.catch(() => {});
    inflight.set(lead, p);
    return p;
  }
  async function loadConversation(lead) {
    const c = convo.get(lead);
    if (c && Date.now() - c.at < ttlFor(lead)) return c;
    const next = { at: Date.now(), messages: c?.messages ?? null, calls: c?.calls ?? null, note: null };
    try {
      if (!api.canSpend(2 + RESERVE)) throw Object.assign(new Error('request budget reached'), { budget: true });
      next.messages = items(await api.get(`/messages?lead_id=${encodeURIComponent(lead)}&limit=200`, { reserve: RESERVE })).map((m) => ({
        id: m.message_id, at: m.created_at, channel: m.channel, by: m.direction === 'outbound' ? 'agent' : 'customer', text: m.text ?? '', subject: m.subject ?? null, status: m.status ?? null,
      }));
      const sims = items(await api.get(`/simulations?lead_id=${encodeURIComponent(lead)}&limit=50`, { reserve: RESERVE })).sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
      const calls = [];
      for (const s of sims.slice(0, 4)) {
        if (!api.canSpend(1 + RESERVE)) { next.note = 'some calls not loaded: request budget reached'; break; }
        const full = await api.get(`/simulations/${encodeURIComponent(s.simulation_id)}`, { reserve: RESERVE });
        calls.push({ id: s.simulation_id, started_at: s.started_at, disposition: s.disposition ?? null,
          turns: (full.turns || []).map((t) => ({ id: t.turn_id, at: t.at, by: t.speaker === 'customer' ? 'customer' : 'agent', text: t.text ?? '' })) });
      }
      next.calls = calls;
      if (next.note) next.at = Date.now() - ttlFor(lead) + 15000; // calls left out by the limit: try again in 15 s
    } catch (err) {
      next.note = err.closed || /closed/.test(String(srv.error)) ? 'the organizers have closed the API: showing the agent’s own decision log' : err.budget ? 'request budget reached: showing the decision trace only, retry in a minute' : String(err.message || err);
      next.at = Date.now() - ttlFor(lead) + 10000; // a failed load is retried after 10 s, not kept
    }
    convo.delete(lead); convo.set(lead, next);
    while (convo.size > 300) convo.delete(convo.keys().next().value);
    return next;
  }

  /** a customer of this run (server list, state or trace); anything else is not asked for */
  function knownLead(id) {
    return (srv.leads || []).some((l) => (l.id || l.lead_id) === id) || (srv.state?.leads || []).some((l) => l.lead_id === id) || trace.latest.has(id) || trace.byLead.has(id);
  }

  async function lead(id) {
    syncTrace();
    if (!knownLead(id)) return null;
    const rows = trace.rows(id);
    const b = board().leads.find((x) => x.id === id) ?? null;
    const c = await conversation(id);
    return {
      lead: b,
      decisions: rows.filter((r) => r.decision),
      outcomes: rows.filter((r) => r.kind === 'outcome').map((r) => ({ turn: r.turn, label: r.actual_label ?? null, hit: r.hit ?? null, msg_id: r.actual_msg_id ?? null })),
      handoffs: handoffs.items.filter((h) => h.lead_id === id),
      messages: c.messages, calls: c.calls, note: c.note,
    };
  }

  /** The event, its passes with live seats and the discount codes, as the organizers' API gives them. */
  function campaign() {
    if (!srv.event && useSnap() && snap.campaign?.event) return { ...snap.campaign, from_snapshot: true };
    const ev = srv.event;
    const avail = new Map((srv.state?.availability || []).map((a) => [a.tier_id, a]));
    return {
      fetched_at: srv.leadsAt ? new Date(srv.leadsAt).toISOString() : null,
      event: ev ? { id: ev.id, name: ev.name, organizer: ev.organizer ?? null, tagline: ev.tagline ?? null, start_date: ev.start_date ?? null, end_date: ev.end_date ?? null, location: ev.location ?? null, currency: ev.pricing_currency ?? 'USD' } : null,
      tiers: items(srv.tickets).map((t) => { const a = avail.get(t.id) ?? t.availability ?? {}; return { id: t.id, name: t.name, price_usd: t.price_usd, requires_approval: !!t.requires_approval, capacity: a.capacity ?? null, available: a.available ?? null, state: a.state ?? null }; }),
      campaigns: (srv.campaigns || []).filter((c) => c.active !== false).map((c) => ({ code: c.code, name: c.name, type: c.discount_type, value: c.value, tiers: c.eligible_tiers ?? [], countries: c.eligible_residence_countries ?? [] })),
    };
  }

  function handoffList(limit = 50) { syncTrace(); return { count: handoffs.count, by_kind: handoffs.byKind, items: handoffs.items.slice(-limit).reverse() }; }

  /** Connect/Express-style handler for /api/live/*; anything else goes to next(). GET only. */
  async function handle(req, res, next) {
    // gzip when the client takes it: the public copy goes through an SSH tunnel on a thin uplink (≈7× smaller)
    const gz = /\bgzip\b/.test(String(req.headers?.['accept-encoding'] ?? ''));
    const send = (code, body) => {
      if (res.headersSent) return res.end();
      res.statusCode = code; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.setHeader('vary', 'accept-encoding');
      const buf = Buffer.from(JSON.stringify(body));
      if (gz && buf.length > 1024) { res.setHeader('content-encoding', 'gzip'); return res.end(zlib.gzipSync(buf, { level: 6 })); }
      res.end(buf);
    };
    let url;
    try { url = new URL(req.url ?? '/', 'http://x'); } catch { return send(400, { error: 'bad url' }); }
    if (!url.pathname.startsWith('/api/live/')) { try { return next ? next() : send(404, { error: 'not found' }); } catch { return send(500, { error: 'server error' }); } }
    if (req.method !== 'GET') return send(405, { error: 'read-only' });
    // the console reads its own origin; a page on another site gets nothing (and spends no request budget)
    if (req.headers?.['sec-fetch-site'] === 'cross-site') return send(403, { error: 'same-origin only' });
    try {
      const p = url.pathname.slice('/api/live/'.length);
      if (p === 'health') return send(200, { ok: true, root_ok: fs.existsSync(path.join(root, '.runs', 'serve')), trace: !!trace.file });
      if (p === 'status') return send(200, status());
      if (p === 'feed') return send(200, feed(Number(url.searchParams.get('limit')) || 40, Number(url.searchParams.get('after')) || 0));
      if (p === 'board') return send(200, board());
      if (p === 'handoffs') return send(200, handoffList(Number(url.searchParams.get('limit')) || 50));
      if (p === 'campaign') return send(200, campaign());
      const m = /^lead\/(lead_[\w-]+)$/.exec(p);
      if (m) { const d = await lead(m[1]); return d ? send(200, d) : send(404, { error: 'no such customer on this run' }); }
      return send(404, { error: 'unknown endpoint' });
    } catch (err) { return send(500, { error: String(err?.message || err) }); }
  }

  return { root, start, stop, status, feed, board, lead, campaign, handle, api, trace };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };
/** Built site files (npm run build → dist/), GET only; unknown paths get index.html (hash routes). */
export function staticHandler(dir) {
  const base = path.resolve(dir);
  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
    let rel;
    try { rel = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname); } catch { res.statusCode = 400; return res.end(); }
    let file = path.resolve(base, '.' + rel);
    if (!file.startsWith(base + path.sep) && file !== base) { res.statusCode = 403; return res.end(); }
    try { if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(base, 'index.html'); } catch { file = path.join(base, 'index.html'); }
    res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    res.setHeader('cache-control', /\/assets\//.test(rel) ? 'public, max-age=31536000, immutable' : 'no-cache');
    const text = /\.(html|js|css|svg|json)$/.test(file) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    if (text) { res.setHeader('content-encoding', 'gzip'); res.setHeader('vary', 'accept-encoding'); }
    const src = fs.createReadStream(file).on('error', () => { res.statusCode = 404; res.end(); });
    (text ? src.pipe(zlib.createGzip()) : src).pipe(res);
  };
}

// standalone: node server/live.js [--port 4811] [--static dist]   (/api/live/* and, with --static, the built site)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const live = createLive({ log: (m) => console.log(`[live ${new Date().toISOString().slice(11, 19)}] ${m}`) });
  live.start();
  // the public site must not die on one bad request: log and keep serving
  process.on('uncaughtException', (e) => console.error(`[live] ${e?.stack ?? e}`));
  process.on('unhandledRejection', (e) => console.error(`[live] ${e?.stack ?? e}`));
  const port = Number(arg('--port') || process.env.LIVE_PORT) || 4811;
  const site = arg('--static') ? staticHandler(path.resolve(arg('--static'))) : null;
  // answer only for this machine and the public name (no DNS rebinding); LIVE_HOSTS adds names, comma-separated
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, ...String(process.env.LIVE_HOSTS ?? 'muztahtasi.muzdolabi.com').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
  http.createServer((req, res) => {
    if (!hosts.has(String(req.headers.host ?? '').toLowerCase())) { res.statusCode = 421; return res.end(); }
    Promise.resolve(live.handle(req, res, site ? () => site(req, res) : undefined)).catch(() => { if (!res.headersSent) res.statusCode = 500; res.end(); });
  })
    .listen(port, '127.0.0.1', () => console.log(`live data (read-only) on http://127.0.0.1:${port}/api/live/status${site ? ' · site from ' + arg('--static') : ''} · reading ${live.root}/.runs`));
}
