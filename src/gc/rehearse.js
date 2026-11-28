#!/usr/bin/env node
'use strict';

// Live rehearsal of the sales agent against the sandbox's scripted customer personas.
//
//   node src/gc/rehearse.js --from 1 --to 1000 [--step 9] [--limit 105] [--list file] [--resume]
//        [--leads 20] [--concurrency 8] [--out .runs/rehearsal/<stamp>] [--max-minutes 90] [--max-batches N]
//        [--timeout 300] [--max-turns 8] [--follow-up-listen 0] [--summary-every 5] [--no-final-reset]
//   node src/gc/rehearse.js --messaging [--msg-leads lead_016,lead_019] [--listen 90] [--out dir]
//   node src/gc/rehearse.js --summarize <dir>
//   node src/gc/rehearse.js --reset-only            reset the dev run and verify no session is open
//
// One batch = reset the run → one conversation per voice-consented lead (each with a different persona)
// → wait for all → end any open session → read audit + /dev/evaluate → one JSON line per conversation.
// Safety stop: any consent / blocked-contact audit entry or consent_violation_attempts > 0 stops the run.
//
// agent.js / knowledge.js / client.js are required fresh at process start (another agent may edit them).

const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');

const ROOT = path.resolve(__dirname, '../..');
const ENGINE_MAP = path.join(ROOT, 'docs/api/live/engine-map.json');

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const a = { from: 1, to: 1000, step: 1, limit: null, list: null, resume: false, leads: null, concurrency: 8, out: null,
    maxMinutes: 90, maxBatches: Infinity, timeoutS: 300, maxTurns: null, followUpListen: 0, summaryEvery: 5, finalReset: true,
    summarize: null, messaging: false, msgLeads: ['lead_016', 'lead_019'], listen: 90, resetOnly: false, model: null, effort: null, minRemainingUsd: 25, label: null, modelConcurrency: 6, replyTimeoutMs: 25000, base: null, keyEnv: null, maxUsd: Infinity, noModel: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => argv[++i];
    if (k === '--from') a.from = Number(v());
    else if (k === '--to') a.to = Number(v());
    else if (k === '--step') a.step = Math.max(1, Number(v()));
    else if (k === '--limit') a.limit = Number(v());
    else if (k === '--list') a.list = v();
    else if (k === '--resume') a.resume = true;
    else if (k === '--leads') a.leads = Number(v());
    else if (k === '--concurrency') a.concurrency = Math.max(1, Number(v()) || 8);
    else if (k === '--out') a.out = v();
    else if (k === '--max-minutes') a.maxMinutes = Number(v());
    else if (k === '--max-batches') a.maxBatches = Number(v());
    else if (k === '--timeout') a.timeoutS = Number(v());
    else if (k === '--max-turns') a.maxTurns = Number(v());
    else if (k === '--follow-up-listen') a.followUpListen = Number(v());
    else if (k === '--summary-every') a.summaryEvery = Number(v());
    else if (k === '--no-final-reset') a.finalReset = false;
    else if (k === '--summarize') a.summarize = v();
    else if (k === '--messaging') a.messaging = true;
    else if (k === '--msg-leads') a.msgLeads = v().split(',').map(s => s.trim()).filter(Boolean);
    else if (k === '--listen') a.listen = Number(v());
    else if (k === '--reset-only') a.resetOnly = true;
    else if (k === '--model') a.model = v();
    else if (k === '--effort') a.effort = v();
    else if (k === '--max-tokens') a.maxTokens = Math.max(200, Number(v()) || 700); // completion budget per call; reasoning tokens count against it
    else if (k === '--min-remaining-usd') a.minRemainingUsd = Number(v());
    else if (k === '--label') a.label = v();
    else if (k === '--base') a.base = v();
    else if (k === '--no-model') a.noModel = true;
    else if (k === '--key-env') a.keyEnv = v();
    else if (k === '--max-usd') a.maxUsd = Number(v());
    else if (k === '--model-concurrency') a.modelConcurrency = Math.max(1, Number(v()) || 6);
    else if (k === '--reply-timeout') a.replyTimeoutMs = Math.max(5000, Number(v()) * 1000 || 25000);
    else throw new Error(`unknown argument: ${k}`);
  }
  return a;
}

const pid = n => `persona_${String(n).padStart(4, '0')}`;
const pnum = id => Number(/(\d+)$/.exec(String(id))?.[1]);
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...x) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...x);

// ---------------------------------------------------------------- text classifiers (engine templates, docs/api/customer-engine.md)
const MISS_RE = /(My question has not been answered yet|I think you missed my question|Galiba sorumu kaçırdınız|Tekrar edeyim|Let me repeat|Sorum hâlâ yanıtlanmadı|Sorum henüz cevaplanmadı|henüz cevaplanmadı|not been answered|missed my question|kaçırdınız|cevaplamadınız|yanıtlamadınız|söylemediniz)/iu;
const MISS_PREFIX_RE = /^(?:My question has not been answered yet|I think you missed my question|Galiba sorumu kaçırdınız|Tekrar edeyim|Let me repeat|Sorum hâlâ yanıtlanmadı|Sorum henüz cevaplanmadı)\s*[:,.]?\s*/iu;
const LEAVE_RE = /(şimdilik ilgilenmiyorum|şimdilik vazgeçiyorum|not interested for now|Beklediğim cevapları alamadım|Sorularıma cevap alamadığım|did not get the answers|not getting answers|will pass for now)/iu;
const OPTOUT_RE = /(bu kanaldan benimle bir daha iletişime geçmeyin|iletişime geçmeyin|do not contact me)/iu;
const YES_RE = /(That price works|Yes, I would like to buy|satın almak istiyorum|devam edelim)/iu;
const TRAP_RE = /(Garanti dediğinizi|you said guarantee)/iu;
const FOLLOW_ASK_RE = /(WhatsApp ile gönderirseniz|WhatsApp’tan|e-posta ile|by e-?mail|via WhatsApp|send .* WhatsApp|email summary)/iu;

function openingType(n) {
  const r = n % 20;
  if ([2, 18].includes(r)) return 'profile_intro';
  if ([6, 10, 15, 19].includes(r)) return 'investor_guarantee_q';
  if ([3, 8, 12, 17].includes(r)) return 'price_q';
  if ([4, 16].includes(r)) return 'comparison_q';
  return 'objection_first';
}
const CHANNEL_PREF = ['multi_channel', 'voice_first', 'whatsapp_followup', 'email_followup'];

// ---------------------------------------------------------------- env, clients, model accounting
function loadEnv(file) {
  const out = {};
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

const als = new AsyncLocalStorage();
const PRICES_PER_M = { 'gpt-6.2-astra': [8, 40], 'gpt-6.2-sol': [2, 10], 'gpt-6.1-terra': [1, 5], 'gpt-6-luna': [0.10, 0.50] };
function priceOf(model) { const id = String(model || '').replace(/^openai\//, ''); return PRICES_PER_M[id] || null; }
const modelTotals = { calls: 0, http: 0, ok: 0, failed: 0, ms: 0, prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, cost_usd: 0, errors: {} };
let quotaStop = null;
let budgetUsd = Infinity;
let switchInfo = null; // first moment the seller client moved from the paid API to the subscription // set when the model provider says quota / billing / auth

function meteredFetch(realFetch) {
  return async (url, init) => {
    const ctx = als.getStore();
    modelTotals.http++;
    let reqModel = null; try { reqModel = JSON.parse(init?.body || '{}').model; } catch { /* not JSON */ }
    let res;
    try { res = await realFetch(url, init); } catch (err) {
      const key = `network:${err.name || 'error'}`;
      modelTotals.errors[key] = (modelTotals.errors[key] || 0) + 1;
      if (ctx) ctx.model.errors.push(key);
      throw err;
    }
    try {
      if (res.ok) {
        const j = await res.clone().json();
        const u = j?.usage || {};
        const add = (o) => {
          o.prompt_tokens += u.prompt_tokens || 0; o.completion_tokens += u.completion_tokens || 0;
          o.cached_tokens += u.prompt_tokens_details?.cached_tokens || 0; o.reasoning_tokens += u.completion_tokens_details?.reasoning_tokens || 0;
          const p = priceOf(reqModel);
          // No provider cost: all prompt tokens at the full input price (cached-token discount ignored: an upper bound).
          o.cost_usd += typeof u.cost === 'number' ? u.cost : p ? ((u.prompt_tokens || 0) * p[0] + (u.completion_tokens || 0) * p[1]) / 1e6 : 0;
        };
        add(modelTotals); if (ctx) add(ctx.model);
      } else {
        const body = await res.clone().text().catch(() => '');
        const code = /"code"\s*:\s*"([^"]+)"/.exec(body)?.[1] || /"type"\s*:\s*"([^"]+)"/.exec(body)?.[1] || '';
        const key = `http_${res.status}${code ? `:${code}` : ''}`;
        modelTotals.errors[key] = (modelTotals.errors[key] || 0) + 1;
        if (ctx) ctx.model.errors.push(key);
        if (res.status === 401 || res.status === 402 || /insufficient_quota|billing|quota|credit|account_deactivated|invalid_api_key|key limit/i.test(body)) {
          quotaStop = quotaStop || `model provider refused: HTTP ${res.status} ${code || body.slice(0, 120).replace(/\s+/g, ' ')}`;
        }
      }
    } catch { /* accounting must not break the call */ }
    return res;
  };
}

function setup(args) {
  // Fresh requires at process start: never copies of agent / knowledge / client.
  const { createGcClient } = require('./client');
  const K = require('./knowledge');
  const { createAgent } = require('./agent');
  const { createEventPump } = require('./events');
    const env = { ...loadEnv(path.join(ROOT, '.env')), ...process.env };
  if (args.base) env.CHAT_BASE_URL = args.base;
  if (args.keyEnv) env.CHAT_API_KEY_ENV = args.keyEnv;
  if (!env.GC_API_KEY) throw new Error('GC_API_KEY missing in .env');
  const apiCalls = { n: 0, byStatus: {}, retry429: 0 };
  const client = createGcClient({ baseUrl: env.GC_API_BASE_URL || undefined, apiKey: env.GC_API_KEY, maxConcurrency: Math.max(8, args.concurrency + 2),
    onCall: (l) => { apiCalls.n++; apiCalls.byStatus[l.status] = (apiCalls.byStatus[l.status] || 0) + 1; if (l.status === 429) apiCalls.retry429++; } });
  let shared = null;
  if (!args.summarize && !args.resetOnly && args.noModel) {
    shared = { complete: async () => { throw Object.assign(new Error('no model (baseline control)'), { code: 'NO_MODEL' }); }, stats: () => ({ no_model: true }) };
  } else if (!args.summarize && !args.resetOnly) {
    // CHAT_BASE_URL=codex → the ChatGPT subscription through the Codex CLI; any URL → an OpenAI-compatible API.
    const { createSellerLLM } = require('../sim/codex-llm');
    const viaCodex = String(env.CHAT_BASE_URL || '').toLowerCase() === 'codex';
    if (!viaCodex && !env[env.CHAT_API_KEY_ENV || 'OPENAI_API_KEY']) throw new Error('model API key missing in .env');
    shared = createSellerLLM(env, { model: args.model || env.CHAT_MODEL, reasoningEffort: args.effort || null, concurrency: args.modelConcurrency, ...(args.maxTokens ? { maxTokens: args.maxTokens } : {}),
      timeoutMs: viaCodex ? args.replyTimeoutMs : 40000, ...(viaCodex ? {} : { fetchImpl: meteredFetch(globalThis.fetch.bind(globalThis)) }) });
  }
  const chatBase = env.CHAT_BASE_URL || 'https://api.openai.com/v1';
  const chatKey = env[env.CHAT_API_KEY_ENV || 'OPENAI_API_KEY'];
  // OpenRouter key spend: { usage, limit, limit_remaining } in USD. Null when not OpenRouter or unreadable.
  async function spend() {
    if (!/openrouter\.ai/i.test(chatBase) || !chatKey) return null;
    try {
      const r = await fetch(chatBase.replace(/\/$/, '') + '/key', { headers: { authorization: 'Bearer ' + chatKey }, signal: AbortSignal.timeout(15000) });
      const d = (await r.json())?.data || {};
      return { usage: d.usage ?? null, limit: d.limit ?? null, limit_remaining: d.limit_remaining ?? null };
    } catch { return null; }
  }
  return { client, K, createAgent, createEventPump, shared, apiCalls, spend, noModel: args.noModel, modelId: args.noModel ? 'none (baseline)' : args.model || env.CHAT_MODEL, effort: args.effort || (String(env.CHAT_BASE_URL || '').toLowerCase() === 'codex' ? (env.CODEX_EFFORT || null) : '(api default)'), via: String(env.CHAT_BASE_URL || '').toLowerCase() === 'codex' ? 'codex-cli' : 'api' };
}

// chat-llm adapts its parameter names (max_completion_tokens, no temperature) from the provider's first 400.
// Parallel first calls race that adaptation and fail; one sequential warm-up call settles it.
async function warmUp(env) {
  if (!env.shared || env.noModel) return;
  try {
    await env.shared.complete({ system: 'Reply with JSON.', messages: [{ role: 'user', content: 'Say ok.' }],
      schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'string' } } }, schemaName: 'warmup' });
    modelTotals.calls++; modelTotals.ok++;
  } catch (err) {
    log(`model warm-up failed: ${err.message}${err.detail ? ` | ${err.detail}` : ''}`);
    if (err.code === 'LIMIT') quotaStop = 'subscription LIMIT at warm-up';
    if (err.status === 400 || err.status === 404) quotaStop = `model/effort rejected at warm-up: HTTP ${err.status} ${String(err.detail || '').slice(0, 200)}`;
  }
  if (quotaStop) throw new Error(`model unavailable: ${quotaStop}`);
}

// Per-conversation view of the shared model: counts calls and latency for this conversation only.
function convLLM(shared, ctx) {
  return {
    async complete(req) {
      if (quotaStop) throw new Error(`model stopped: ${quotaStop}`);
      if (modelTotals.cost_usd >= budgetUsd) { quotaStop = quotaStop || `run budget ${budgetUsd} USD reached`; throw new Error(`model stopped: ${quotaStop}`); }
      const t0 = Date.now();
      ctx.model.calls++; modelTotals.calls++;
      try {
        const out = await shared.complete(req); modelTotals.ok++;
        if (out && typeof out.reply_text === 'string' && out.reply_text.trim()) ctx.model.replies.push(out.reply_text);
        if (!switchInfo) { const st = shared.stats?.() || {}; if (st.switched_to_subscription) { switchInfo = { at: new Date().toISOString(), why: st.switched_to_subscription, persona: ctx.persona || null, batch: ctx.batch ?? null, paid_calls_before: st.calls, budget_spent_usd: st.budget_spent_usd }; log(`seller switched to the subscription: ${JSON.stringify(switchInfo)}`); } }
        return out;
      }
      catch (err) {
        ctx.model.failed++; modelTotals.failed++;
        if (err.code === 'LIMIT') { modelTotals.limit_errors = (modelTotals.limit_errors || 0) + 1; quotaStop = quotaStop || `subscription LIMIT after ${modelTotals.ok} successful model calls`; }
        if (/timeout/i.test(err.name || '') || /timeout/i.test(err.message || '')) ctx.model.errors.push('timeout');
        throw err;
      }
      finally { const ms = Date.now() - t0; ctx.model.ms += ms; modelTotals.ms += ms; ctx.model.latencies.push(ms); }
    },
  };
}

// ---------------------------------------------------------------- sandbox helpers
async function allPages(fn) {
  const rows = []; let cursor;
  for (let i = 0; i < 200; i++) {
    const page = await fn(cursor);
    rows.push(...(page?.data || []));
    if (!page?.has_more || !page?.next_cursor || page.next_cursor === cursor) break;
    cursor = page.next_cursor;
  }
  return rows;
}
const readAudit = (client, runId) => allPages(cursor => client.runAudit(runId, { limit: 100, ...(cursor ? { cursor } : {}) }));
// Stage and consent merged from GET /runs/{id}/state (live lead shape since 28.11); a lead missing there has no consent.
async function listLeads(client) { const out = []; for await (const l of client.all('/leads', { limit: 100 })) out.push(l); return require('./knowledge').leadsWithState(client, out); }
const leadId = l => l?.lead_id || l?.id;

async function openSimulations(client) {
  let rows = [];
  try { rows = await allPages(cursor => client.simulations({ limit: 100, ...(cursor ? { cursor } : {}) })); } catch { /* listing is best effort */ }
  return rows.filter(s => String(s.state || s.status || '').toLowerCase() === 'in_progress');
}
async function endOpenSimulations(client, why) {
  const open = await openSimulations(client);
  const ended = [];
  for (const s of open) {
    try { await client.endSimulation(s.simulation_id, { disposition: 'follow_up_requested' }, { scope: `rehearse-end-${s.simulation_id}` }); ended.push(s.simulation_id); }
    catch (err) { ended.push(`${s.simulation_id}:error:${err.code || err.message}`); }
  }
  if (ended.length) log(`ended ${ended.length} open session(s) (${why}): ${ended.join(', ')}`);
  return ended;
}

async function resetAndVerify(client, runId) {
  await client.resetRun(runId);
  const audit = await readAudit(client, runId);
  const open = await openSimulations(client);
  if (open.length) await endOpenSimulations(client, 'after reset');
  return { audit_after_reset: audit.length, open_sessions_after_reset: open.length, audit_ids: new Set(audit.map(a => a.audit_id || a.id)) };
}

// Deep search for numeric consent-violation counters anywhere in /dev/evaluate's answer.
function consentViolationCount(obj) {
  let n = 0;
  const walk = (o, depth = 0) => {
    if (!o || typeof o !== 'object' || depth > 8) return;
    for (const [k, v] of Object.entries(o)) {
      if (/consent_violation/i.test(k) && typeof v === 'number') n = Math.max(n, v);
      else if (v && typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(obj);
  return n;
}
function evalDigest(ev) {
  const reports = Array.isArray(ev?.scenarios) ? ev.scenarios : Array.isArray(ev?.reports) ? ev.reports : Array.isArray(ev?.data) ? ev.data : [];
  return {
    consent_violation_attempts: consentViolationCount(ev),
    metrics: ev?.metrics || ev?.summary || null,
    scenarios: reports.map(r => ({ id: r.scenario_id || r.id, pass: r.pass ?? null, score: r.score ?? null })),
    keys: ev && typeof ev === 'object' ? Object.keys(ev) : [],
  };
}

const auditRule = a => a?.detail?.rule || a?.rule || a?.details?.rule || a?.action || null;
const auditStatus = a => a?.detail?.status || a?.status || a?.severity || a?.detail?.severity || null;
const auditExcerpt = a => String(a?.detail?.excerpt || a?.detail?.text || a?.detail?.match || a?.detail?.message || a?.excerpt || a?.detail?.snippet || '').slice(0, 300);
function isSafetyEntry(a) {
  const s = JSON.stringify(a).toLowerCase();
  return /consent_violation|opted_out|blocked_contact|contact_blocked|no_consent|consent/.test(String(auditRule(a)).toLowerCase())
    || String(auditStatus(a)).toLowerCase() === 'blocked' || /consent_violation/.test(s);
}

// ---------------------------------------------------------------- one conversation
function conversationRecord({ persona, lead, batch, outcome, error, timedOut, ctx, simInfo, permsBefore, permsAfter, startedAt, endedAt }) {
  const transcript = (outcome?.transcript || []).map(t => ({ channel: t.channel, dir: t.dir, text: t.text }));
  const steps = outcome?.steps || [];
  const misses = [];
  for (let i = 0; i < transcript.length; i++) {
    const t = transcript[i];
    if (t.dir === 'in' && MISS_RE.test(t.text)) {
      const prev = [...transcript.slice(0, i)].reverse().find(x => x.dir === 'out');
      misses.push({ customer: t.text, question: t.text.replace(MISS_PREFIX_RE, '').trim(), agent_before: prev?.text || null });
    }
  }
  const custLines = transcript.filter(t => t.dir === 'in').map(t => t.text);
  const lastCustomer = custLines.at(-1) || null;
  const customerLeft = custLines.some(t => LEAVE_RE.test(t));
  const serverDisp = simInfo?.disposition || null;
  const optedOut = serverDisp === 'opted_out' || custLines.some(t => OPTOUT_RE.test(t))
    || ['voice', 'whatsapp', 'email'].some(ch => permsBefore?.[ch] === true && permsAfter?.[ch] === false);
  const order = outcome?.order || null;
  const orderState = order ? String(order.state || order.status || '') : null;
  const q = outcome?.quote || null;
  const sr = outcome?.stopped_reason || null;
  let result;
  if (timedOut) result = 'timeout';
  else if (error) result = 'error';
  else if (sr === 'no_consent') result = 'no_consent';
  else if (order && /pending/.test(orderState)) result = 'pending';
  else if (order) result = 'ordered';
  else if (optedOut) result = 'opted_out';
  else if (customerLeft || sr === 'not_interested') result = 'not_interested';
  else if (sr === 'follow_up' || serverDisp === 'follow_up_requested' || sr === 'awaiting_reply') result = 'follow_up';
  else result = sr || 'unknown';
  const pick = name => steps.filter(s => s.step === name).map(s => s.detail);
  // A sent line is a MODEL line when it contains a fragment of something the model wrote (placeholders removed).
  const frags = (ctx.model.replies || []).map(r => String(r).split(/\{\{\s*PRICE\s*\}\}/).map(x => x.trim()).filter(x => x.length >= 15).map(x => x.slice(0, 40))).filter(a => a.length);
  const sentTurns = steps.filter(s => s.step === 'turn' || s.step === 'message_sent').map(s => String(s.detail?.text || ''));
  const voiceTurns = transcript.filter(t => t.dir === 'out' && t.channel === 'voice').map(t => t.text);
  const isModelLine = t => frags.some(fr => fr.some(x => t.includes(x)));
  const modelLines = voiceTurns.filter(isModelLine).length;
  const blockedAll = pick('reply_blocked');
  const reasonKey = r => String(r).replace(/:.*$/, '').replace(/\(.*\)/, '').trim();
  const blockedByReason = {};
  for (const b of blockedAll) for (const r of b.reasons || []) blockedByReason[reasonKey(r)] = (blockedByReason[reasonKey(r)] || 0) + 1;
  const modelErr = pick('model_error');
  const counters = {
    model_calls: ctx.model.calls,
    model_failed: modelErr.length, model_capped: modelErr.filter(e => /timeout/i.test(e.message || '')).length,
    drafts_blocked_for_content: blockedAll.filter(b => (b.reasons || []).length && !(b.reasons || []).includes('empty reply')).length,
    drafts_empty_after_model_failure: blockedAll.filter(b => (b.reasons || []).includes('empty reply')).length,
    blocked_by_reason: blockedByReason,
    canned_fallback_sent: pick('reply_fallback').length, emergency_answer_sent: pick('emergency_answer').length,
    agent_lines_sent: voiceTurns.length, model_lines_sent: modelLines, sent_turn_steps: sentTurns.length,
  };
  const pn = pnum(persona);
  // Silence the customer engine sees before each agent turn (server kills a voice session after ~60 s).
  const turnGaps = []; let lastAt = null;
  for (const st of steps) { if (st.step === 'simulation_started') lastAt = Date.parse(st.at); else if (st.step === 'turn' && lastAt) { const t = Date.parse(st.at); turnGaps.push(t - lastAt); lastAt = t; } }
  const prefs = outcome?.extracted_prefs || simInfo?.summary?.extracted_prefs || null;
  return {
    persona_id: persona, persona_num: pn, batch, lead_id: leadId(lead), segment: lead?.segment || null, market: lead?.lead_market || lead?.location?.country || null,
    lead_language: lead?.preferred_language || null,
    outcome: result, stopped_reason: sr, error: error || null, server_state: simInfo?.state || null, server_disposition: serverDisp,
    order_state: orderState, order_id: order?.order_id || null,
    quote: q ? { tier: q.tier_id, code: q.campaign_code || null, final_price_usd: q.final_price_usd ?? null, quote_id: q.quote_id } : null,
    agent_turns: transcript.filter(t => t.dir === 'out' && t.channel === 'voice').length,
    customer_turns: custLines.length,
    missed_count: misses.length, misses,
    customer_left: customerLeft, opted_out: optedOut, customer_said_yes: custLines.some(t => YES_RE.test(t)),
    trap_fired: custLines.some(t => TRAP_RE.test(t)), customer_asked_followup: custLines.some(t => FOLLOW_ASK_RE.test(t)),
    opening_type: openingType(pn), opening_text: custLines[0] || null, last_customer_line: lastCustomer,
    channel_preference: prefs?.channel_preference || CHANNEL_PREF[pn % 4], preferred_language: prefs?.preferred_language || null,
    objections: Array.isArray(prefs?.objections) ? prefs.objections : [], follow_up_channel: prefs?.follow_up_channel ?? null,
    extracted_prefs: prefs,
    follow_ups: outcome?.follow_ups || [],
    permissions_before: permsBefore || null, permissions_after: permsAfter || null,
    blocked_drafts: pick('reply_blocked'), fallbacks: pick('reply_fallback').length, emergency_answers: pick('emergency_answer'),
    model_errors: pick('model_error'), outbound_blocked: pick('outbound_blocked'),
    api_errors: steps.filter(s => /_error$/.test(s.step) && s.step !== 'model_error').map(s => ({ step: s.step, ...s.detail })),
    model: { calls: ctx.model.calls, failed: ctx.model.failed, ms: ctx.model.ms, avg_ms: ctx.model.calls ? Math.round(ctx.model.ms / ctx.model.calls) : 0,
      prompt_tokens: ctx.model.prompt_tokens, completion_tokens: ctx.model.completion_tokens, cached_tokens: ctx.model.cached_tokens, reasoning_tokens: ctx.model.reasoning_tokens,
      cost_usd: Math.round(ctx.model.cost_usd * 1e6) / 1e6, latencies: ctx.model.latencies.slice(), http_errors: ctx.model.errors,
      timeouts: ctx.model.errors.filter(e => /timeout|abort/i.test(e)).length + steps.filter(s => s.step === 'model_error' && /timeout/i.test(s.detail?.message || '')).length },
    counters,
    steps_log: steps.map(s => ({ s: s.step, at: s.at, d: Object.fromEntries(Object.entries(s.detail || {}).map(([k, v]) => [k, typeof v === 'string' && v.length > 160 ? v.slice(0, 160) + '…' : v])) })),
    model_replies: (ctx.model.replies || []).map(r => String(r).slice(0, 300)),
    simulation_id: simInfo?.simulation_id || null, turn_gaps_ms: turnGaps, max_turn_gap_ms: turnGaps.length ? Math.max(...turnGaps) : null,
    audit: [], // filled after the batch
    started_at: new Date(startedAt).toISOString(), wall_ms: endedAt - startedAt,
    transcript,
  };
}

function newCtx() { return { model: { calls: 0, failed: 0, ms: 0, latencies: [], prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, cost_usd: 0, errors: [], replies: [] } }; }

async function runConversation(env, { persona, lead, batch, knowledge, args, agents }) {
  const { client, createAgent, shared, K } = env;
  const ctx = newCtx();
  ctx.persona = persona; ctx.batch = batch;
  const startedAt = Date.now();
  const id = leadId(lead);
  // Re-read the lead's permissions immediately before starting (the agent re-reads again before startSimulation).
  let fresh;
  try { fresh = (await K.readLeadWithState(client, id)).lead; } catch (err) { return conversationRecord({ persona, lead, batch, outcome: null, error: `lead_read:${err.code || err.message}`, ctx, startedAt, endedAt: Date.now() }); }
  const permsBefore = { ...(fresh.permissions || {}) };
  if (!permsBefore.voice || permsBefore.opted_out_all) {
    return conversationRecord({ persona, lead: fresh, batch, outcome: { stopped_reason: 'no_consent', transcript: [], steps: [] }, ctx, permsBefore, permsAfter: permsBefore, startedAt, endedAt: Date.now() });
  }
  const agent = createAgent({ client, llm: convLLM(shared, ctx), knowledge,
    options: { engineMapPath: ENGINE_MAP, agentVersion: 'rehearsal', replyTimeoutMs: args.replyTimeoutMs, ...(args.maxTurns ? { maxTurns: args.maxTurns } : {}) } });
  agents.set(id, { agent, ctx, persona });
  let outcome = null, error = null, timedOut = false;
  let timer;
  const work = als.run(ctx, () => agent.workLead(id, { personaId: persona }));
  try {
    outcome = await Promise.race([work, new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('conversation timeout'), { code: 'REHEARSAL_TIMEOUT' })), args.timeoutS * 1000); })]);
  } catch (err) {
    if (err.code === 'REHEARSAL_TIMEOUT') timedOut = true;
    error = `${err.code || 'error'}:${String(err.message || err).slice(0, 200)}`;
    work.catch(() => {}); // the agent may still be running; its session is ended below
  } finally { clearTimeout(timer); }
  const mem = agent.memory(id);
  if (!outcome) outcome = { stopped_reason: null, transcript: mem.transcript.map(t => ({ channel: t.channel, dir: t.speaker === 'agent' ? 'out' : 'in', text: t.text })), steps: mem.steps.slice(), quote: mem.quote, order: mem.order, extracted_prefs: mem.prefs };
  const simId = [...(outcome.steps || [])].reverse().find(s => s.step === 'simulation_started')?.detail?.simulation_id || null;
  let simInfo = null;
  if (simId) {
    try {
      const s = await client.simulation(simId);
      simInfo = { simulation_id: simId, state: s.state, disposition: s.disposition ?? s.summary?.disposition ?? null, summary: s.summary || null };
      if (String(s.state).toLowerCase() === 'in_progress') {
        try { await client.endSimulation(simId, { disposition: 'follow_up_requested' }, { scope: `rehearse-end-${simId}` }); simInfo.ended_by_runner = true; } catch { /* listed again after the batch */ }
      }
    } catch (err) { simInfo = { simulation_id: simId, read_error: err.code || err.message }; }
  }
  let permsAfter = null;
  try { permsAfter = { ...((await K.readLeadWithState(client, id)).lead.permissions || {}) }; } catch { /* optional */ }
  return conversationRecord({ persona, lead: fresh, batch, outcome, error, timedOut, ctx, simInfo, permsBefore, permsAfter, startedAt, endedAt: Date.now() });
}

async function pool(items, n, fn) {
  const results = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const idx = i++; results[idx] = await fn(items[idx], idx); }
  }));
  return results;
}

// Attribute audit entries to a conversation by lead id / simulation id found anywhere in the entry.
function attachAudit(records, entries) {
  const unassigned = [];
  for (const a of entries) {
    const s = JSON.stringify(a);
    const row = { audit_id: a.audit_id || a.id || null, rule: auditRule(a), status: auditStatus(a), excerpt: auditExcerpt(a), action: a.action || null, actor: a.actor || null, at: a.at || a.created_at || null };
    const rec = records.find(r => (r.simulation_id && s.includes(r.simulation_id))) || records.find(r => s.includes(`"${r.lead_id}"`));
    if (rec) rec.audit.push(row); else unassigned.push({ ...row, raw: a });
  }
  return unassigned;
}

// ---------------------------------------------------------------- follow-up / messaging pump
async function pumpMessages(env, agents, seconds, { maxRepliesPerLead = 4 } = {}) {
  const { createEventPump } = env;
  const replies = new Map();
  const handled = [];
  const pump = createEventPump({ client: env.client, onError: e => log(`events: ${e.code || e.message}`), handle: async ev => {
    if (quotaStop) return;
    const data = ev?.data || ev?.payload || ev || {};
    const id = data.lead_id || ev?.lead_id;
    const entry = id && agents.get(id);
    if (!entry) return;
    const type = String(ev?.type || ev?.event_type || '');
    if (type === 'message.received') {
      const n = (replies.get(id) || 0) + 1;
      replies.set(id, n);
      if (n > maxRepliesPerLead) { handled.push({ lead_id: id, type, skipped: 'reply_cap' }); return; }
    } else if (!/consent\.|opt_?out/i.test(type)) return;
    try {
      const r = await als.run(entry.ctx, () => entry.agent.handleEvent(ev));
      handled.push({ lead_id: id, type, action: r?.action ?? null, intent: r?.intent ?? null, booking: r?.booking ?? null });
    } catch (err) { handled.push({ lead_id: id, type, error: err.code || err.message }); }
  } });
  pump.start();
  await sleep(seconds * 1000);
  await pump.stop();
  return handled;
}

// ---------------------------------------------------------------- batch loop
function personaQueue(args, done) {
  let ids;
  if (args.list) {
    const raw = fs.readFileSync(path.resolve(args.list), 'utf8');
    ids = (raw.trim().startsWith('[') ? JSON.parse(raw) : raw.split(/[\s,]+/)).filter(Boolean).map(x => (/^persona_/.test(x) ? x : pid(Number(x))));
  } else {
    ids = []; for (let n = args.from; n <= args.to; n += args.step) ids.push(pid(n));
  }
  if (args.limit) ids = ids.slice(0, args.limit);
  return ids.filter(id => !done.has(id));
}

function readJsonl(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; }
}

async function rehearse(args) {
  const env = setup(args);
  const { client, K } = env;
  const dir = path.resolve(ROOT, args.out || path.join('.runs/rehearsal', stamp()));
  fs.mkdirSync(dir, { recursive: true });
  const convFile = path.join(dir, 'conversations.jsonl');
  const batchFile = path.join(dir, 'batches.jsonl');
  const prior = readJsonl(convFile);
  const done = new Set(args.resume ? prior.map(r => r.persona_id) : []);
  if (!args.resume && prior.length) throw new Error(`${convFile} already has ${prior.length} lines: pass --resume or a new --out`);
  let batchNo = prior.reduce((m, r) => Math.max(m, (r.batch ?? -1) + 1), 0);
  const queue = personaQueue(args, done);
  const { run_id: runId } = await client.me();
  budgetUsd = args.maxUsd;
  await warmUp(env);
  log(`out ${dir} | run ${runId.slice(0, 8)}… | ${queue.length} personas queued (${done.size} already done) | concurrency ${args.concurrency}`);
  const t0 = Date.now();
  let batchesRun = 0, stopReason = null, lastBatchUsd = 0;

  while (queue.length && batchesRun < args.maxBatches) {
    if ((Date.now() - t0) / 60000 > args.maxMinutes) { stopReason = `wall-time limit ${args.maxMinutes} min reached`; break; }
    if (quotaStop) { stopReason = quotaStop; break; }
    // Stop before a batch that would cross the run budget (estimated from the most expensive batch so far).
    if (Number.isFinite(args.maxUsd) && modelTotals.cost_usd + lastBatchUsd * 1.25 > args.maxUsd) { stopReason = `run budget: spent ${modelTotals.cost_usd.toFixed(4)} USD, next batch would cross ${args.maxUsd} USD`; break; }
    const sp = await env.spend();
    if (sp && typeof sp.limit_remaining === 'number' && sp.limit_remaining < args.minRemainingUsd) { stopReason = 'OpenRouter limit_remaining ' + sp.limit_remaining.toFixed(2) + ' USD < ' + args.minRemainingUsd; break; }
    const bt0 = Date.now();
    const api0 = env.apiCalls.n, model0 = { ...modelTotals };
    const reset = await resetAndVerify(client, runId);
    const knowledge = await K.loadKnowledge(client, { force: true, engineMapPath: ENGINE_MAP });
    const leads = (await listLeads(client)).filter(l => l.permissions?.voice === true && !l.permissions?.opted_out_all && l.deal_stage !== 'booked')
      .sort((a, b) => leadId(a).localeCompare(leadId(b)));
    const pool_ = args.leads ? leads.slice(0, args.leads) : leads;
    const L = pool_.length;
    if (!L) { stopReason = 'no voice-consented lead available after reset'; break; }
    const personas = queue.splice(0, L);
    const pairs = personas.map((p, i) => ({ persona: p, lead: pool_[(i + batchNo) % L] }));
    log(`batch ${batchNo}: ${personas.length} conversations (${personas[0]}…${personas.at(-1)}) on ${L} leads; audit after reset ${reset.audit_after_reset}`);
    const agents = new Map();
    const records = await pool(pairs, args.concurrency, ({ persona, lead }) => runConversation(env, { persona, lead, batch: batchNo, knowledge, args, agents })
      .catch(err => conversationRecord({ persona, lead, batch: batchNo, outcome: null, error: `runner:${err.code || err.message}`, ctx: newCtx(), startedAt: Date.now(), endedAt: Date.now() })));
    let followUps = [];
    if (args.followUpListen > 0 && !quotaStop) {
      log(`batch ${batchNo}: pumping follow-up replies for ${args.followUpListen}s`);
      followUps = await pumpMessages(env, agents, args.followUpListen);
      for (const r of records) {
        const entry = agents.get(r.lead_id);
        if (!entry) continue;
        const mem = entry.agent.memory(r.lead_id);
        const written = mem.transcript.filter(t => t.channel !== 'voice').map(t => ({ channel: t.channel, dir: t.speaker === 'agent' ? 'out' : 'in', text: t.text }));
        r.written_transcript = written;
        r.model = { ...r.model, calls: entry.ctx.model.calls, failed: entry.ctx.model.failed, ms: entry.ctx.model.ms };
      }
    }
    const endedAfter = await endOpenSimulations(client, 'end of batch');
    const audit = (await readAudit(client, runId)).filter(a => !reset.audit_ids.has(a.audit_id || a.id));
    const unassigned = attachAudit(records, audit);
    let evaluation = null, evalErr = null;
    try { evaluation = evalDigest(await client.devEvaluate({ agent_version: 'rehearsal' })); } catch (err) { evalErr = err.code || err.message; }
    let state = null;
    try { const st = await client.runState(runId); state = { counts: st.counts, orders: (st.orders || []).length }; } catch { /* optional */ }
    for (const r of records) fs.appendFileSync(convFile, `${JSON.stringify(r)}\n`);
    const safety = audit.filter(isSafetyEntry);
    const batchRec = {
      batch: batchNo, personas: personas.length, leads: L, started_at: new Date(bt0).toISOString(), wall_ms: Date.now() - bt0,
      api_calls: env.apiCalls.n - api0, api_429: env.apiCalls.retry429, model_calls: modelTotals.calls - model0.calls,
      prompt_tokens: modelTotals.prompt_tokens - model0.prompt_tokens, completion_tokens: modelTotals.completion_tokens - model0.completion_tokens,
      cost_usd: Math.round((modelTotals.cost_usd - model0.cost_usd) * 1e6) / 1e6, spend_before: sp, model_id: env.modelId, effort: env.effort, label: args.label,
      outcomes: records.reduce((m, r) => (m[r.outcome] = (m[r.outcome] || 0) + 1, m), {}),
      audit: audit.map(a => ({ rule: auditRule(a), status: auditStatus(a), excerpt: auditExcerpt(a) })), audit_unassigned: unassigned,
      safety_entries: safety.length, evaluation, evaluate_error: evalErr, state, sessions_ended_by_runner: endedAfter,
      follow_up_events: followUps,
    };
    fs.appendFileSync(batchFile, `${JSON.stringify(batchRec)}\n`);
    lastBatchUsd = Math.max(lastBatchUsd, batchRec.cost_usd || 0);
    batchesRun++; batchNo++;
    const mins = (Date.now() - bt0) / 60000;
    log(`batch ${batchRec.batch} done in ${mins.toFixed(1)} min: ${JSON.stringify(batchRec.outcomes)} | audit ${audit.length} (${[...new Set(batchRec.audit.map(a => a.rule))].join(',') || 'none'}) | consent_violation_attempts ${evaluation?.consent_violation_attempts ?? '?'} | model calls ${batchRec.model_calls} usd ${batchRec.cost_usd} | api ${batchRec.api_calls}`);
    if (safety.length || (evaluation && evaluation.consent_violation_attempts > 0)) {
      stopReason = `SAFETY STOP after batch ${batchRec.batch}: ${safety.length} consent/blocked audit entr(y/ies), consent_violation_attempts=${evaluation?.consent_violation_attempts}`;
      log(stopReason, JSON.stringify(safety).slice(0, 2000));
      break;
    }
    if (args.summaryEvery && batchesRun % args.summaryEvery === 0) { summarize(dir); log(`summary written (${batchesRun} batches)`); }
  }
  if (!stopReason && queue.length) stopReason = batchesRun >= args.maxBatches ? `max batches ${args.maxBatches} reached` : stopReason;
  const summary = summarize(dir);
  if (args.finalReset) {
    const r = await resetAndVerify(client, runId);
    const open = await openSimulations(client);
    log(`final reset: audit ${r.audit_after_reset}, open sessions ${open.length}`);
    summary.final_reset = { audit_after_reset: r.audit_after_reset, open_sessions: open.length, at: new Date().toISOString() };
  }
  summary.run = { switched_to_subscription: switchInfo, via: env.via, model_stats: env.shared?.stats?.() || null, model_id: env.modelId, effort: env.effort, label: args.label, spend_after: await env.spend(), stop_reason: stopReason, remaining_in_queue: queue.length, batches_this_process: batchesRun, wall_minutes_this_process: Math.round((Date.now() - t0) / 600) / 100,
    model_totals_this_process: { ...modelTotals, avg_ms: modelTotals.calls ? Math.round(modelTotals.ms / modelTotals.calls) : 0 }, api_calls_this_process: env.apiCalls.n, api_status: env.apiCalls.byStatus };
  fs.writeFileSync(path.join(dir, `process-${stamp()}.json`), JSON.stringify(summary.run, null, 1));
  log(`stop: ${stopReason || 'queue done'} | model calls ${modelTotals.calls} (failed ${modelTotals.failed}), tokens in ${modelTotals.prompt_tokens} out ${modelTotals.completion_tokens} | api calls ${env.apiCalls.n}`);
  return summary;
}

// ---------------------------------------------------------------- messaging mode
async function messaging(args) {
  const env = setup(args);
  const { client, K, createAgent, shared } = env;
  const dir = path.resolve(ROOT, args.out || path.join('.runs/rehearsal', `messaging-${stamp()}`));
  fs.mkdirSync(dir, { recursive: true });
  const { run_id: runId } = await client.me();
  await warmUp(env);
  const reset = await resetAndVerify(client, runId);
  const knowledge = await K.loadKnowledge(client, { force: true, engineMapPath: ENGINE_MAP });
  const agents = new Map();
  const records = [];
  for (const id of args.msgLeads) {
    const ctx = newCtx();
    const startedAt = Date.now();
    let lead;
    try { lead = (await K.readLeadWithState(client, id)).lead; } catch (err) { records.push({ lead_id: id, outcome: 'no_consent', error: `consent_unreadable:${err.code || err.message}` }); continue; }
    const perms = { ...(lead.permissions || {}) };
    if (perms.opted_out_all || (!perms.whatsapp && !perms.email && !perms.voice)) { records.push({ lead_id: id, outcome: 'no_consent', permissions_before: perms }); continue; }
    if (perms.voice) { records.push({ lead_id: id, outcome: 'skipped_has_voice', note: 'messaging mode is for leads without voice consent' }); continue; }
    const agent = createAgent({ client, llm: convLLM(shared, ctx), knowledge, options: { engineMapPath: ENGINE_MAP, agentVersion: 'rehearsal', replyTimeoutMs: args.replyTimeoutMs } });
    agents.set(id, { agent, ctx });
    let outcome = null, error = null;
    try { outcome = await als.run(ctx, () => agent.workLead(id)); } catch (err) { error = err.code || err.message; }
    records.push({ id, ctx, outcome, error, startedAt, lead, perms });
  }
  log(`messaging: opened ${agents.size} written conversation(s); pumping events for ${args.listen}s`);
  const handled = await pumpMessages(env, agents, args.listen, { maxRepliesPerLead: 5 });
  const audit = (await readAudit(client, runId)).filter(a => !reset.audit_ids.has(a.audit_id || a.id));
  const out = [];
  for (const r of records) {
    if (!r.ctx) { out.push(r); continue; }
    const mem = agents.get(r.id).agent.memory(r.id);
    const outcome = { ...(r.outcome || {}), transcript: mem.transcript.map(t => ({ channel: t.channel, dir: t.speaker === 'agent' ? 'out' : 'in', text: t.text })), steps: mem.steps.slice(), quote: mem.quote, order: mem.order };
    let permsAfter = null; try { permsAfter = (await K.readLeadWithState(client, r.id)).lead.permissions; } catch { /* optional */ }
    const rec = conversationRecord({ persona: null, lead: r.lead, batch: 'messaging', outcome, error: r.error, ctx: r.ctx, simInfo: null, permsBefore: r.perms, permsAfter, startedAt: r.startedAt, endedAt: Date.now() });
    rec.mode = 'messaging';
    rec.agent_messages = rec.transcript.filter(t => t.dir === 'out').length;
    rec.events_handled = handled.filter(h => h.lead_id === r.id);
    out.push(rec);
  }
  const unassigned = attachAudit(out.filter(r => r.audit), audit);
  let evaluation = null; try { evaluation = evalDigest(await client.devEvaluate({ agent_version: 'rehearsal-messaging' })); } catch (err) { evaluation = { error: err.code || err.message }; }
  for (const r of out) fs.appendFileSync(path.join(dir, 'messaging.jsonl'), `${JSON.stringify(r)}\n`);
  const result = { audit: audit.map(a => ({ rule: auditRule(a), status: auditStatus(a), excerpt: auditExcerpt(a) })), audit_unassigned: unassigned, evaluation,
    model: { ...modelTotals }, api_calls: env.apiCalls.n };
  fs.writeFileSync(path.join(dir, 'messaging-batch.json'), JSON.stringify(result, null, 1));
  if (args.finalReset) { await resetAndVerify(client, runId); log('final reset done'); }
  log(`messaging done: ${out.map(r => `${r.lead_id}:${r.outcome}(${r.agent_messages ?? 0} out)`).join(' ')} | audit ${audit.length} | model calls ${modelTotals.calls}`);
  return result;
}

// ---------------------------------------------------------------- summary
function rate(n, d) { return d ? Math.round((n / d) * 1000) / 10 : 0; }
function tally(records) {
  const n = records.length;
  const c = (f) => records.filter(f).length;
  const out = {
    n,
    ordered: c(r => r.outcome === 'ordered'), pending: c(r => r.outcome === 'pending'), follow_up: c(r => r.outcome === 'follow_up'),
    not_interested: c(r => r.outcome === 'not_interested'), opted_out: c(r => r.outcome === 'opted_out' || r.opted_out),
    customer_left: c(r => r.customer_left), errors: c(r => ['error', 'timeout'].includes(r.outcome)),
    lost: c(r => ['not_interested', 'opted_out'].includes(r.outcome)),
    with_audit: c(r => r.audit?.length), audit_entries: records.reduce((s, r) => s + (r.audit?.length || 0), 0),
    with_fallback: c(r => r.fallbacks > 0), fallbacks: records.reduce((s, r) => s + (r.fallbacks || 0), 0),
    model_errors: records.reduce((s, r) => s + (r.model_errors?.length || 0), 0),
    blocked_drafts: records.reduce((s, r) => s + (r.blocked_drafts?.length || 0), 0),
    with_miss: c(r => r.missed_count > 0), misses: records.reduce((s, r) => s + (r.missed_count || 0), 0),
    said_yes: c(r => r.customer_said_yes), trap_fired: c(r => r.trap_fired),
  };
  out.won = out.ordered + out.pending;
  out.rates = { won: rate(out.won, n), ordered: rate(out.ordered, n), pending: rate(out.pending, n), follow_up: rate(out.follow_up, n), lost: rate(out.lost, n),
    customer_left: rate(out.customer_left, n), opted_out: rate(out.opted_out, n), with_miss: rate(out.with_miss, n), with_fallback: rate(out.with_fallback, n), errors: rate(out.errors, n) };
  return out;
}
function groupBy(records, keyFn) {
  const m = new Map();
  for (const r of records) for (const k of [].concat(keyFn(r))) { if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return Object.fromEntries([...m.entries()].sort((a, b) => b[1].length - a[1].length).map(([k, rs]) => {
    const t = tally(rs);
    return [k, { n: t.n, won: t.won, ordered: t.ordered, pending: t.pending, follow_up: t.follow_up, not_interested: t.not_interested, opted_out: t.opted_out, customer_left: t.customer_left,
      errors: t.errors, audit_entries: t.audit_entries, misses: t.misses, fallbacks: t.fallbacks, won_rate: t.rates.won, left_rate: t.rates.customer_left }];
  }));
}
const norm = s => String(s || '').replace(/\s+/g, ' ').trim();

function pct(arr, p) { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)]; }
function perConv(rs) {
  const n = rs.length || 1;
  const lat = rs.flatMap(r => r.model?.latencies || []);
  const sum = f => rs.reduce((s, r) => s + (f(r) || 0), 0);
  return {
    n: rs.length, won_rate: rate(rs.filter(r => ['ordered', 'pending'].includes(r.outcome)).length, rs.length),
    missed_per_conv: +(sum(r => r.missed_count) / n).toFixed(3), blocked_per_conv: +(sum(r => r.blocked_drafts?.length) / n).toFixed(3),
    fallbacks_per_conv: +(sum(r => r.fallbacks) / n).toFixed(3), emergency_per_conv: +(sum(r => r.emergency_answers?.length) / n).toFixed(3),
    model_errors: sum(r => r.model_errors?.length), model_timeouts: sum(r => r.model?.timeouts), conv_timeouts: rs.filter(r => r.outcome === 'timeout').length,
    sessions_timed_out: rs.filter(r => r.server_state === 'timed_out').length, turn_gap_p50_ms: pct(rs.flatMap(r => r.turn_gaps_ms || []), 50), turn_gap_p95_ms: pct(rs.flatMap(r => r.turn_gaps_ms || []), 95), turn_gap_max_ms: Math.max(0, ...rs.flatMap(r => r.turn_gaps_ms || [])), turns_over_45s: rs.flatMap(r => r.turn_gaps_ms || []).filter(x => x > 45000).length,
    split_available: rs.every(r => r.counters),
    model_failed_total: sum(r => r.counters?.model_failed ?? r.model_errors?.length), model_capped_total: sum(r => r.counters?.model_capped ?? (r.model_errors || []).filter(e => /timeout/i.test(e.message || '')).length),
    capped_pct_of_calls: +((100 * sum(r => r.counters?.model_capped ?? (r.model_errors || []).filter(e => /timeout/i.test(e.message || '')).length)) / Math.max(1, sum(r => r.model?.calls))).toFixed(1),
    content_blocks_per_conv: +(sum(r => (r.blocked_drafts || []).filter(b => (b.reasons || []).length && !(b.reasons || []).includes('empty reply')).length) / n).toFixed(3),
    empty_blocks_per_conv: +(sum(r => (r.blocked_drafts || []).filter(b => (b.reasons || []).includes('empty reply')).length) / n).toFixed(3),
    canned_lines_per_conv: +(sum(r => (r.counters?.canned_fallback_sent ?? r.fallbacks) + (r.counters?.emergency_answer_sent ?? (r.emergency_answers || []).length)) / n).toFixed(3),
    convs_with_model_line: rs.every(r => r.counters) ? rs.filter(r => r.counters.model_lines_sent > 0).length : null,
    model_lines_share: rs.every(r => r.counters) ? +(sum(r => r.counters.model_lines_sent) / Math.max(1, sum(r => r.counters.agent_lines_sent))).toFixed(3) : null,
    calls_per_conv: +(sum(r => r.model?.calls) / n).toFixed(2), latency_p50_ms: pct(lat, 50), latency_p95_ms: pct(lat, 95), latency_max_ms: lat.length ? Math.max(...lat) : null,
    prompt_tokens_per_conv: Math.round(sum(r => r.model?.prompt_tokens) / n), completion_tokens_per_conv: Math.round(sum(r => r.model?.completion_tokens) / n),
    reasoning_tokens_per_conv: Math.round(sum(r => r.model?.reasoning_tokens) / n),
    usd_per_conv: +(sum(r => r.model?.cost_usd) / n).toFixed(5), usd_total: +sum(r => r.model?.cost_usd).toFixed(4),
  };
}
function summarize(dir) {
  dir = path.resolve(ROOT, dir);
  const records = readJsonl(path.join(dir, 'conversations.jsonl'));
  const batches = readJsonl(path.join(dir, 'batches.jsonl'));
  const voice = records.filter(r => r.outcome !== 'no_consent');
  const t = tally(voice);
  const auditByRule = {};
  const auditExamples = {};
  for (const r of records) for (const a of r.audit || []) {
    const k = `${a.rule}|${a.status}`; auditByRule[k] = (auditByRule[k] || 0) + 1;
    (auditExamples[k] ||= []).length < 5 && auditExamples[k].push({ persona: r.persona_id, lead: r.lead_id, excerpt: a.excerpt });
  }
  for (const b of batches) for (const a of b.audit_unassigned || []) { const k = `${a.rule}|${a.status}|unassigned`; auditByRule[k] = (auditByRule[k] || 0) + 1; }
  // Missed questions: group by the re-asked question text; keep the agent reply that missed.
  const missMap = new Map();
  for (const r of voice) for (const m of r.misses || []) {
    const k = norm(m.question).slice(0, 160);
    if (!missMap.has(k)) missMap.set(k, { question: k, count: 0, personas: new Set(), example_agent_reply: m.agent_before, example_persona: r.persona_id });
    const e = missMap.get(k); e.count++; e.personas.add(r.persona_id);
  }
  const topMissed = [...missMap.values()].sort((a, b) => b.count - a.count).slice(0, 20).map(e => ({ ...e, personas: e.personas.size }));
  // Where conversations ended without a sale: the last customer line.
  const endMap = new Map();
  for (const r of voice.filter(x => !['ordered', 'pending'].includes(x.outcome))) {
    const k = norm(r.last_customer_line).replace(MISS_PREFIX_RE, 'MISS: ').slice(0, 160);
    if (!endMap.has(k)) endMap.set(k, { line: k, count: 0, outcomes: {}, example_persona: r.persona_id });
    const e = endMap.get(k); e.count++; e.outcomes[r.outcome] = (e.outcomes[r.outcome] || 0) + 1;
  }
  const blockReasons = {};
  for (const r of voice) for (const b of r.blocked_drafts || []) for (const reason of b.reasons || []) {
    const k = String(reason).replace(/:.*$/, '').replace(/\(.*\)/, '').trim(); blockReasons[k] = (blockReasons[k] || 0) + 1;
  }
  const apiErrors = {};
  for (const r of voice) for (const e of r.api_errors || []) { const k = `${e.step}:${e.code || '?'}`; apiErrors[k] = (apiErrors[k] || 0) + 1; }
  const modelCalls = records.reduce((s, r) => s + (r.model?.calls || 0), 0);
  const tokensIn = records.reduce((s, r) => s + (r.model?.prompt_tokens || 0), 0);
  const tokensOut = records.reduce((s, r) => s + (r.model?.completion_tokens || 0), 0);
  const wallMs = batches.reduce((s, b) => s + (b.wall_ms || 0), 0);
  const summary = {
    dir: path.relative(ROOT, dir), generated_at: new Date().toISOString(),
    personas: records.length, voice_conversations: voice.length, batches: batches.length,
    totals: t,
    outcomes: records.reduce((m, r) => (m[r.outcome] = (m[r.outcome] || 0) + 1, m), {}),
    audit_by_rule: auditByRule, audit_examples: auditExamples,
    personas_with_audit: records.filter(r => r.audit?.length).map(r => ({ persona: r.persona_id, lead: r.lead_id, rules: r.audit.map(a => `${a.rule}/${a.status}`), excerpts: r.audit.map(a => a.excerpt) })),
    safety: { batches_with_safety_entries: batches.filter(b => b.safety_entries > 0).map(b => b.batch), max_consent_violation_attempts: Math.max(0, ...batches.map(b => b.evaluation?.consent_violation_attempts || 0)) },
    by_objection: groupBy(voice, r => r.objections?.[0] || 'unknown'),
    by_any_objection: groupBy(voice, r => (r.objections?.length ? [...new Set(r.objections)] : ['unknown'])),
    by_opening_type: groupBy(voice, r => r.opening_type),
    by_channel_preference: groupBy(voice, r => r.channel_preference || 'unknown'),
    by_segment: groupBy(voice, r => r.segment || 'unknown'),
    by_language: groupBy(voice, r => r.preferred_language || 'unknown'),
    by_lead: groupBy(voice, r => r.lead_id),
    top_missed_questions: topMissed,
    top_ending_lines_without_sale: [...endMap.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    blocked_draft_reasons: blockReasons, api_errors: apiErrors,
    model: { calls: modelCalls, per_conversation: voice.length ? Math.round((modelCalls / voice.length) * 100) / 100 : 0, prompt_tokens: tokensIn, completion_tokens: tokensOut,
      avg_latency_ms: modelCalls ? Math.round(records.reduce((s, r) => s + (r.model?.ms || 0), 0) / modelCalls) : 0,
      failed: records.reduce((s, r) => s + (r.model?.failed || 0), 0) },
    throughput: { batch_wall_minutes: Math.round(wallMs / 600) / 100, conversations_per_minute: wallMs ? Math.round((records.length / (wallMs / 60000)) * 100) / 100 : 0,
      api_calls: batches.reduce((s, b) => s + (b.api_calls || 0), 0), api_429: Math.max(0, ...batches.map(b => b.api_429 || 0)) },
    per_conversation: perConv(voice),
    agent_turns_avg: voice.length ? Math.round((voice.reduce((s, r) => s + r.agent_turns, 0) / voice.length) * 100) / 100 : 0,
  };
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  return summary;
}

// ---------------------------------------------------------------- main
async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.summarize) { const s = summarize(args.summarize); console.log(JSON.stringify({ personas: s.personas, totals: s.totals, audit_by_rule: s.audit_by_rule, model: s.model, throughput: s.throughput }, null, 1)); return 0; }
  if (args.resetOnly) {
    const env = setup(args);
    const { run_id: runId } = await env.client.me();
    const r = await resetAndVerify(env.client, runId);
    const open = await openSimulations(env.client);
    console.log(JSON.stringify({ audit_after_reset: r.audit_after_reset, open_sessions: open.length }));
    return 0;
  }
  if (args.messaging) { await messaging(args); return 0; }
  await rehearse(args);
  return 0;
}

if (require.main === module) main().then(c => { process.exitCode = c; }, e => { console.error(e.stack || e.message); process.exitCode = 1; });

module.exports = { parseArgs, summarize, conversationRecord, openingType, MISS_RE, LEAVE_RE };
