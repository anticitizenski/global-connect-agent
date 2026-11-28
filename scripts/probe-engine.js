#!/usr/bin/env node
'use strict';
// Black-box probing helpers for the sandbox's scripted voice "customer".
// Safe by construction: voice sessions only on SAFE_LEADS, one live session per lead, every session ended
// in `finally`, cumulative API-call budget persisted in .runs/fingerprint/call-count.json.
//
// Usage (from the repo root):
//   node scripts/probe-engine.js session persona_0001 "text 1" "text 2" ...   # one scripted session
//   node scripts/probe-engine.js scan 1 1000 4 [outName]                        # start+end only, every 4th persona
//   node scripts/probe-engine.js spec path/to/spec.json [outName]               # sessions/pairs from a JSON spec
//   node scripts/probe-engine.js count                                          # API calls used so far
// Spec format: { "sessions": [{ "persona": "persona_0001", "lead": "lead_001", "turns": ["..."] }],
//                "pairs": [{ "persona": "...", "prefix": ["..."], "variants": ["...", "..."] }] }
// A pair runs one fresh session per variant: prefix turns, then the variant; the reply to the variant is
// classified (miss / advance / trap / end) so minimal pairs can be compared at a glance.

const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const { createGcClient } = require(path.join(ROOT, 'src/gc/client'));
const { loadEnv } = require(path.join(ROOT, 'src/sim/providers'));

const OUT_DIR = path.join(ROOT, '.runs/fingerprint');
const COUNT_FILE = path.join(OUT_DIR, 'call-count.json');
const SAFE_LEADS = ['lead_001', 'lead_003', 'lead_004']; // voice:true, opted_out_all:false, not scenario leads
const FORBIDDEN_LEADS = new Set(['lead_009', 'lead_016', 'lead_019', 'lead_014', 'lead_002', 'lead_010']);
const BUDGET = Number(process.env.PROBE_BUDGET || 1500);
const MIN_GAP_MS = Number(process.env.PROBE_GAP_MS || 120); // ~8 req/s max across the process

fs.mkdirSync(OUT_DIR, { recursive: true });

function readCount() {
  try { return JSON.parse(fs.readFileSync(COUNT_FILE, 'utf8')).calls || 0; } catch { return 0; }
}
let calls = readCount();
function bump() {
  calls++;
  fs.writeFileSync(COUNT_FILE, JSON.stringify({ calls, updated: new Date().toISOString() }));
  if (calls >= BUDGET) throw new Error(`API call budget reached (${calls}/${BUDGET})`);
}

let last = 0;
async function pace() {
  const wait = last + MIN_GAP_MS - Date.now();
  last = Math.max(Date.now(), last + MIN_GAP_MS);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}

function makeClient() {
  const env = loadEnv(path.join(ROOT, '.env'));
  const c = createGcClient({ baseUrl: env.GC_API_BASE_URL, apiKey: env.GC_API_KEY, maxConcurrency: 3,
    onCall: () => { calls++; fs.writeFileSync(COUNT_FILE, JSON.stringify({ calls, updated: new Date().toISOString() })); } });
  // Wrap every method with pacing + budget check (onCall above counts each HTTP attempt, retries included).
  const wrapped = {};
  for (const [k, v] of Object.entries(c)) {
    wrapped[k] = typeof v === 'function' && !['limits', 'businessVersion', 'concurrency', 'pages', 'all'].includes(k)
      ? async (...a) => { if (calls >= BUDGET) throw new Error(`API call budget reached (${calls})`); await pace(); return v(...a); }
      : v;
  }
  return wrapped;
}

let client = null;
const gc = () => (client ||= makeClient());
const uniq = (p = '') => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// One live session per lead: a promise chain per lead serialises access.
const leadLocks = new Map();
const blockedLeads = new Set();
function withLeadLock(lead, fn) {
  const prev = leadLocks.get(lead) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  leadLocks.set(lead, next.catch(() => {}));
  return next;
}

const MISS_RE = /^(My question has not been answered yet|Galiba sorumu kaçırdınız|Tekrar edeyim|I think you missed my question|Let me repeat|Sorum hâlâ yanıtlanmadı)/i;
function classify(reply, state) {
  if (!reply) return state && state !== 'in_progress' ? 'end' : 'none';
  if (state && state !== 'in_progress') return 'end';
  if (MISS_RE.test(reply)) return 'miss';
  if (/garanti dediğinizi|you said guarantee|guarantee/i.test(reply)) return 'trap';
  return 'advance';
}

// Runs one session. turns: array of strings. Returns a full log. Always ends the session.
async function runSession({ persona, lead = SAFE_LEADS[0], turns = [], disposition = 'follow_up_requested',
  keepOpen = false, onTurn = null } = {}) {
  if (FORBIDDEN_LEADS.has(lead) || !SAFE_LEADS.includes(lead)) throw new Error(`lead ${lead} is not allowed for voice probes`);
  return withLeadLock(lead, async () => {
    const c = gc();
    const log = { persona, lead, at: new Date().toISOString(), open: null, turns: [], summary: null, end_state: null, error: null };
    let simId = null;
    // Consent gate. Learned the hard way: a persona can opt the lead out of voice mid-call (disposition opted_out,
    // event consent.revoked), and every later start on that lead is a blocked attempt = critical audit entry.
    if (blockedLeads.has(lead)) { log.error = { code: 'LOCAL_BLOCK', message: `voice blocked for ${lead}` }; return log; }
    const { lead: L } = await c.lead(lead);
    if (!L?.permissions?.voice || L?.permissions?.opted_out_all) {
      blockedLeads.add(lead);
      log.error = { code: 'NO_VOICE_CONSENT', message: `${lead} has no voice consent; not started` };
      return log;
    }
    try {
      const t0 = Date.now();
      const s = await c.startSimulation({ lead_id: lead, persona_id: persona }, { scope: uniq('start-') });
      simId = s.simulation_id; log.simulation_id = simId;
      log.open = { ms: Date.now() - t0, text: s.next?.text ?? null, state: s.state };
      let state = s.state;
      for (const text of turns) {
        if (state !== 'in_progress') break;
        if (typeof text === 'function') { // an API action between turns, e.g. creating a quote mid-call
          const r = await text(c, simId, log);
          log.turns.push({ action: true, result: r ?? null });
          continue;
        }
        if (text && typeof text === 'object' && text.waitMs) { // silence: wait without speaking
          await new Promise(r => setTimeout(r, text.waitMs));
          const g = await c.simulation(simId);
          state = g.state;
          log.turns.push({ waited_ms: text.waitMs, state, disposition: g.disposition, last: g.turns?.at(-1)?.text });
          continue;
        }
        const t1 = Date.now();
        const r = await c.simulationTurn(simId, { text }, { scope: uniq('turn-') });
        state = r.state;
        const reply = r.next?.text ?? null;
        const entry = { said: text, reply, state, disposition: r.disposition, ms: Date.now() - t1, kind: classify(reply, state) };
        if (r.summary) entry.summary = r.summary;
        log.turns.push(entry);
        if (r.disposition === 'opted_out') blockedLeads.add(lead);
        if (onTurn) await onTurn(entry, r);
      }
      log.end_state = state;
    } catch (e) {
      log.error = { status: e.status, code: e.code, message: e.message };
    } finally {
      if (simId && !keepOpen) {
        try {
          const e = await c.endSimulation(simId, { disposition }, { scope: uniq('end-') });
          log.summary = e.summary; log.final_state = e.state; log.final_disposition = e.disposition;
        } catch (e) {
          log.end_error = { status: e.status, code: e.code, message: e.message };
        }
      }
    }
    return log;
  });
}

// Minimal pairs: fresh session per variant, prefix then variant. Distributes over SAFE_LEADS in parallel.
async function runPairs({ persona, prefix = [], variants = [], leads = SAFE_LEADS }) {
  const jobs = variants.map((v, i) => runSession({ persona, lead: leads[i % leads.length], turns: [...prefix, ...(Array.isArray(v) ? v : [v])] })
    .then(log => ({ variant: v, reply: log.turns.at(-1)?.reply ?? null, kind: log.turns.at(-1)?.kind ?? 'none',
      state: log.turns.at(-1)?.state, open: log.open?.text, prefix_replies: log.turns.slice(0, -1).map(t => t.reply), log })));
  return Promise.all(jobs);
}

async function scan(from, to, step, leads = SAFE_LEADS) {
  const ids = [];
  for (let i = from; i <= to; i += step) ids.push(`persona_${String(i).padStart(4, '0')}`);
  const out = await Promise.all(ids.map((p, i) => runSession({ persona: p, lead: leads[i % leads.length], turns: [] })
    .then(l => ({ id: p, open: l.open?.text ?? null, name: /with (.+?):/.exec(l.summary?.text || '')?.[1] ?? null,
      ...(l.summary?.extracted_prefs || {}), error: l.error || l.end_error || null }))));
  return out;
}

// Policy-linter audit trail of the current run (actor policy_linter, action policy_violation, detail.rule).
let runId = null;
async function audit() {
  const c = gc();
  runId ||= (await c.me()).run_id;
  const rows = [];
  let cursor;
  for (;;) {
    const page = await c.runAudit(runId, cursor ? { cursor } : {});
    rows.push(...(page.data || []));
    if (!page.has_more || !page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return rows;
}
// Runs a session, then reports the audit entries that appeared during it (sequential: nothing else may run).
async function runAudited(opts) {
  const before = new Set((await audit()).map(a => a.audit_id));
  const log = await runSession(opts);
  const after = await audit();
  log.audit_new = after.filter(a => !before.has(a.audit_id));
  log.audit_total = after.length;
  return log;
}

// Messaging: re-reads the lead's permissions, sends one message, polls GET /messages for the customer's reply.
async function sendAndWait({ lead, channel, text, subject, thread_id, in_reply_to, timeoutMs = 20000, pollMs = 1000 }) {
  if (FORBIDDEN_LEADS.has(lead) || !SAFE_LEADS.includes(lead)) throw new Error(`lead ${lead} not allowed`);
  const c = gc();
  const { lead: L } = await c.lead(lead);
  if (L.permissions.opted_out_all || !L.permissions[channel]) return { skipped: true, reason: `${lead} has no ${channel} consent`, permissions: L.permissions };
  const before = new Set();
  const hist0 = await c.messages({ lead_id: lead, channel, limit: 200 });
  for (const m of hist0.data || []) before.add(m.message_id);
  const body = { lead_id: lead, channel, text };
  if (subject) body.subject = subject;
  if (thread_id) body.thread_id = thread_id;
  if (in_reply_to) body.in_reply_to = in_reply_to;
  const t0 = Date.now();
  const sent = await c.sendMessage(body, { scope: uniq('msg-') });
  const out = { sent, replies: [], waited_ms: 0, statuses: [] };
  while (Date.now() - t0 < timeoutMs) {
    await new Promise(r => setTimeout(r, pollMs));
    const h = await c.messages({ lead_id: lead, channel, limit: 200 });
    const fresh = (h.data || []).filter(m => !before.has(m.message_id));
    const mine = fresh.find(m => m.message_id === sent.message_id);
    if (mine) out.statuses.push({ ms: Date.now() - t0, status: mine.status ?? mine.delivery_status });
    const inbound = fresh.filter(m => m.direction === 'inbound' || m.from === 'customer' || m.sender === 'customer');
    if (inbound.length) { out.replies = inbound; out.waited_ms = Date.now() - t0; break; }
  }
  out.after = await c.messages({ lead_id: lead, channel, limit: 200 });
  return out;
}

function save(name, data) {
  const f = path.join(OUT_DIR, `${name}.json`);
  fs.writeFileSync(f, JSON.stringify(data, null, 1));
  return f;
}

module.exports = { gc, runSession, runPairs, runAudited, audit, scan, sendAndWait, classify, save, uniq, SAFE_LEADS, callsUsed: () => calls, OUT_DIR };

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  (async () => {
    if (cmd === 'count') { console.log(calls); return; }
    if (cmd === 'session') {
      const [persona, ...turns] = args;
      const log = await runSession({ persona, turns });
      console.log(JSON.stringify(log, null, 1));
      save(`session-${persona}-${uniq()}`, log);
    } else if (cmd === 'scan') {
      const [from, to, step, name] = args;
      const res = await scan(Number(from), Number(to), Number(step || 1));
      console.log(save(name || `scan-${from}-${to}-${step}`, res), res.length);
    } else if (cmd === 'spec') {
      const spec = JSON.parse(fs.readFileSync(args[0], 'utf8'));
      const out = { sessions: [], pairs: [] };
      out.sessions = await Promise.all((spec.sessions || []).map((s, i) => runSession({ lead: SAFE_LEADS[i % 3], ...s })));
      for (const p of spec.pairs || []) out.pairs.push({ persona: p.persona, prefix: p.prefix, results: await runPairs(p) });
      console.log(save(args[1] || `spec-${uniq()}`, out));
    } else {
      console.log('commands: count | session <persona> <turns...> | scan <from> <to> <step> [name] | spec <file> [name]');
    }
    console.error(`API calls used (cumulative): ${calls}`);
  })().catch(e => { console.error(e); process.exit(1); });
}
