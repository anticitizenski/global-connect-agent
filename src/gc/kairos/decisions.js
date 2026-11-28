'use strict';

// OpenAI Decisions API client for the Kairos sensor (the only file in src/gc/kairos that touches the network).
//   POST https://api.openai.com/v1/decisions, model gpt-6-luna (the only model it accepts), 1..400 questions per request.
//   Predicate answers carry `probability` in 0..1 (NOT calibrated: treat as a score, threshold it, fit weights on it).
// Verified on our key on 2026-11-29: HTTP 200, body {model, answers:[{type:'predicate', name, probability}], usage:{input_tokens,
// input_tokens_details:{cached_tokens, cache_write_tokens}, output_tokens:0, total_tokens}}. Pricing: $0.10 per 1M input
// tokens, output not charged (docs: developers.openai.com/api/docs/guides/decisions).
//
// createDecisions({apiKey, budgetUsd, timeoutMs = 2500, fetchImpl, ledgerFile, model, baseUrl})
//   → { ask(text, questions[], ctx?) → Promise<number[]>, stats() }
// One request carries every question for one customer line. Timeout, HTTP error, refusal or budget exhaustion rejects, and
// the caller (signals.readSignals) falls back to the rules. A question the API refused comes back as NaN (rules for that one).
// Every paid call is appended to the shared ledger (src/sim/budget.js line shape) and counted against `budgetUsd`, a cap
// for THIS client only (the shared ledger total also holds other tools' spending).

const fs = require('node:fs');
const path = require('node:path');
const { costOf } = require('../../sim/budget');

const DEFAULT_LEDGER = path.join(__dirname, '..', '..', '..', '.runs', 'budget', 'ledger.jsonl');
const DEFAULT_PREAMBLE = 'You read one message a customer sent to an event-ticket sales assistant (Global Connect, Istanbul). '
  + 'The message may be in Turkish, English or both. Judge only what this message itself says.';

function percentile(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

function createDecisions({ apiKey, budgetUsd = 0.05, timeoutMs = 2500, fetchImpl = globalThis.fetch, ledgerFile = DEFAULT_LEDGER,
  model = 'gpt-6-luna', baseUrl = 'https://api.openai.com/v1', preamble = DEFAULT_PREAMBLE } = {}) {
  if (!apiKey) throw new Error('decisions: apiKey is required');
  const st = { calls: 0, ok: 0, errors: 0, timeouts: 0, refused_answers: 0, usd: 0, input_tokens: 0, cached_tokens: 0, ms: [], last_error: null };

  function book(usage) {
    const usd = costOf(model, usage);
    st.usd += usd;
    st.input_tokens += Number(usage?.input_tokens) || 0;
    st.cached_tokens += Number(usage?.input_tokens_details?.cached_tokens) || 0;
    if (ledgerFile) {
      try {
        fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
        fs.appendFileSync(ledgerFile, `${JSON.stringify({ at: new Date().toISOString(), model, in: usage?.input_tokens ?? 0, out: usage?.output_tokens ?? 0, usd: Number(usd.toFixed(6)), pid: process.pid })}\n`);
      } catch { /* the in-memory total still caps this client */ }
    }
  }

  async function ask(text, questions, ctx = {}) {
    if (!Array.isArray(questions) || questions.length < 1 || questions.length > 400) throw new Error('decisions: 1..400 questions');
    if (st.usd >= budgetUsd) throw Object.assign(new Error(`decisions: budget of ${budgetUsd} USD used up`), { code: 'BUDGET' });
    const qs = questions.map((q, i) => (typeof q === 'string'
      ? { type: 'predicate', name: `q${i}`, instructions: q }
      : { type: 'predicate', name: q.name || `q${i}`, instructions: q.instructions || q.question }));
    const context = ctx && ctx.agentText ? `Assistant's previous message: ${ctx.agentText}\n` : '';
    const body = { model, input: `${preamble}\n${context}Customer's message: ${String(text)}`, questions: qs };
    st.calls++;
    const ac = new AbortController();
    const t0 = Date.now();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${baseUrl}/decisions`, { method: 'POST', signal: ac.signal,
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const raw = await res.text();
      let json = null;
      try { json = JSON.parse(raw); } catch { /* not JSON */ }
      if (json && json.usage) book(json.usage);
      if (!res.ok) throw Object.assign(new Error(`decisions: HTTP ${res.status} ${raw.slice(0, 300)}`), { status: res.status });
      if (!json || !Array.isArray(json.answers)) throw new Error('decisions: no answers in response');
      const byName = new Map(json.answers.map(a => [a.name, a]));
      const out = qs.map(q => {
        const a = byName.get(q.name);
        if (!a || a.type === 'refusal' || !Number.isFinite(a.probability)) { st.refused_answers++; return NaN; }
        return a.probability;
      });
      st.ok++;
      st.ms.push(Date.now() - t0);
      return out;
    } catch (err) {
      st.errors++;
      if (err && (err.name === 'AbortError' || ac.signal.aborted)) {
        st.timeouts++;
        st.last_error = `timeout after ${timeoutMs} ms`;
        throw Object.assign(new Error(`decisions: timeout after ${timeoutMs} ms`), { code: 'TIMEOUT' });
      }
      st.last_error = String(err && err.message || err);
      throw err;
    } finally { clearTimeout(timer); }
  }

  function stats() {
    return { calls: st.calls, ok: st.ok, errors: st.errors, timeouts: st.timeouts, refused_answers: st.refused_answers,
      usd: Number(st.usd.toFixed(6)), budget_usd: budgetUsd, input_tokens: st.input_tokens, cached_tokens: st.cached_tokens,
      p50_ms: percentile(st.ms, 50), p95_ms: percentile(st.ms, 95), ms: [...st.ms], last_error: st.last_error };
  }

  return { ask, stats };
}

module.exports = { createDecisions, percentile, DEFAULT_PREAMBLE };
