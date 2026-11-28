'use strict';
// Kairos in the runtime: ONE decider per process for serve.js, scripts/dev-cycle.js and run.js (README §5).
//
//   const k = createKairosRuntime({ mode, root, env, budgetUsd });   mode: off | shadow | control
//   createAgent({ options: { ...k.agentOptions() } })                  decider + deciderMode + handoffs recorder
//   k.summary()  → one status fragment;  k.stats() / k.since(mark) → numbers for cycles.jsonl;  k.close() at exit
//
// Trace: <root>/.runs/foresight/<run_id>.jsonl (trace.js). Handoffs: <root>/.runs/foresight/handoffs-<run_id>.jsonl.
// Signals: the Decisions API (decisions.js) when OPENAI_API_KEY is set and the budget is above 0, with its own cap
// (default 0.50 USD per process, metered into the shared ledger) and a 2,500 ms timeout; on any failure the rule reader
// (signals.js). The agent's hook bounds every decision at its own timeout (1,500 ms) and keeps the legacy move on any
// error, so nothing here can break or hold up a turn beyond that.

const path = require('node:path');
const { performance } = require('node:perf_hooks');

const MODES = ['off', 'shadow', 'control'];
const DEFAULT_BUDGET_USD = 0.5;
const DEFAULT_TIMEOUT_MS = 2500;

// --decider <value>: an explicit value must be one of MODES; the default is GC_DECIDER, else off (an unknown GC_DECIDER
// is off, as in the agent).
function checkMode(v) {
  const m = String(v ?? '').trim().toLowerCase();
  if (!MODES.includes(m)) throw new Error(`--decider takes ${MODES.join(' | ')} (got "${v}")`);
  return m;
}
function modeFromEnv(env = process.env) {
  const m = String(env.GC_DECIDER ?? 'off').trim().toLowerCase();
  return MODES.includes(m) ? m : 'off';
}
function checkBudget(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error('--decisions-budget-usd needs a number >= 0');
  return n;
}

const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);

// Counts what the decider does without changing it: decisions made by the model (a trace record came back), agreement
// with the legacy move, decide() time. `runId` overrides the run id of every ctx (the smoke script).
function instrument(inner, { runId = null, now = () => performance.now() } = {}) {
  const st = { calls: 0, decisions: 0, agree: 0, legacy_only: 0, errors: 0, ms: 0, ms_max: 0 };
  const withRun = ctx => (runId ? { ...ctx, runId } : ctx);
  return {
    mode: inner.mode,
    async decide(ctx = {}) {
      st.calls++;
      const t0 = now();
      try {
        const r = await inner.decide(withRun(ctx));
        const ms = now() - t0;
        if (r && r.record) {
          st.decisions++; st.ms += ms; st.ms_max = Math.max(st.ms_max, ms);
          if (r.move === ctx.legacyMove) st.agree++;
        } else st.legacy_only++;
        return r;
      } catch (err) { st.errors++; throw err; }
    },
    observe(ctx = {}, x = {}) { return typeof inner.observe === 'function' ? inner.observe(withRun(ctx), x) : null; },
    stats: () => ({ ...st }),
    inner,
  };
}

function createKairosRuntime({ mode = 'off', root = process.cwd(), env = process.env, budgetUsd = DEFAULT_BUDGET_USD, timeoutMs = DEFAULT_TIMEOUT_MS,
  seed = 1, runId = null, traceDir = null, handoffs = true, makeDecisions = null, makeDecider = null, makeHandoffs = null, err = () => {} } = {}) {
  const m = MODES.includes(mode) ? mode : 'off';
  const dir = traceDir || path.join(root, '.runs', 'foresight');
  let decisions = null;
  let decider = null;
  let decisionsError = null;
  if (m !== 'off') {
    const key = String(env.OPENAI_API_KEY || '').trim();
    if (key && budgetUsd > 0) {
      try { decisions = (makeDecisions || require('./decisions').createDecisions)({ apiKey: key, budgetUsd, timeoutMs }); }
      catch (e) { decisionsError = String(e && e.message || e).slice(0, 200); err(`kairos: Decisions API client not created (${decisionsError}); signals from the rules`); }
    }
    try { decider = instrument((makeDecider || require('./decider').createDecider)({ mode: m, traceDir: dir, decisions, seed }), { runId }); }
    catch (e) { err(`kairos: decider not created (${String(e && e.message || e).slice(0, 200)}); the agent keeps its legacy moves`); decider = null; }
  }
  const recorder = handoffs ? (makeHandoffs || require('./handoffs').createHandoffs)({ dir, runId }) : null;

  function stats() {
    const d = decider ? decider.stats() : { calls: 0, decisions: 0, agree: 0, legacy_only: 0, errors: 0, ms: 0, ms_max: 0 };
    const a = decisions ? decisions.stats() : null;
    return {
      mode: m, decisions: d.decisions, agree: d.agree, agreement: pct(d.agree, d.decisions), legacy_only: d.legacy_only, errors: d.errors,
      avg_ms: d.decisions ? Math.round((d.ms / d.decisions) * 10) / 10 : null,
      api: a ? { calls: a.calls, failures: a.errors, timeouts: a.timeouts, usd: a.usd, budget_usd: a.budget_usd } : null,
      handoffs: recorder ? recorder.stats().written : 0,
    };
  }
  // Numbers since an earlier stats() (one dev cycle out of a process-long decider).
  function since(before) {
    const now = stats();
    if (!before) return now;
    const dd = now.decisions - before.decisions, ag = now.agree - before.agree;
    const api = now.api ? { calls: now.api.calls - (before.api?.calls || 0), failures: now.api.failures - (before.api?.failures || 0),
      timeouts: now.api.timeouts - (before.api?.timeouts || 0), usd: Number((now.api.usd - (before.api?.usd || 0)).toFixed(6)), budget_usd: now.api.budget_usd } : null;
    return { ...now, decisions: dd, agree: ag, agreement: pct(ag, dd), legacy_only: now.legacy_only - before.legacy_only, errors: now.errors - before.errors,
      api, handoffs: now.handoffs - before.handoffs, avg_ms: now.avg_ms };
  }
  function summary(s = stats()) {
    if (m === 'off') return `kairos off${s.handoffs ? ` · handoffs ${s.handoffs}` : ''}`;
    const api = s.api ? ` · Decisions API ${s.api.calls} calls/${s.api.failures} failed/$${s.api.usd.toFixed(4)}` : ' · signals by rules';
    return `kairos ${m}: ${s.decisions} decisions${s.agreement === null ? '' : `, ${s.agreement}% agree with legacy`}${s.errors ? `, ${s.errors} errors` : ''}${decider ? '' : ' (NO DECIDER)'}${api} · handoffs ${s.handoffs}`;
  }
  function agentOptions() {
    return { deciderMode: m, ...(decider ? { decider } : {}), ...(recorder ? { handoffs: recorder } : {}) };
  }
  return { mode: m, decider, decisions, handoffs: recorder, traceDir: dir, decisionsError, agentOptions, stats, since, summary,
    close: () => (recorder ? recorder.flushAll() : 0) };
}

module.exports = { createKairosRuntime, instrument, checkMode, modeFromEnv, checkBudget, MODES, DEFAULT_BUDGET_USD, DEFAULT_TIMEOUT_MS };
