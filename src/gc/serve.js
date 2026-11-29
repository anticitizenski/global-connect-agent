#!/usr/bin/env node
'use strict';

// Long-running watcher: keeps the sales agent working the team's ACTIVE run with nobody at the keyboard.
// Runbook: docs/RUNBOOK.md. Only ONE watcher may run for the team at any time (two would double-contact leads).
//
//   node src/gc/serve.js --dry                      read-only: what it would do on the active run, then exit
//   node src/gc/serve.js                            watch forever (default: 10 s loop, 3 leads at a time)
//   node src/gc/serve.js --once                     one pass over the active run, drain events once, exit
//   ... --interval 10 --concurrency 3 --leads lead_001,lead_002 --max-minutes 600
//   ... --persona auto|none|persona_0003 --persona-pool persona_0003,persona_0008
//   ... --model gpt-x --effort low --base codex --key-env OPENAI_API_KEY --max-tokens 700 --reply-timeout 20
//   ... --max-outbound 6 --max-turns 8 --evaluate-dev (dev runs only) --dev-approval (dev runs only)
//   ... --kinds hidden,demo                         work only runs of these kinds (dev, hidden, demo; default all);
//                                                   any other run is left alone: no lead read, no write, idle status
//   ... --lessons src/gc/minion/lessons.json   (the arena's accepted lessons; a missing file means none)
//   ... --decider off|shadow|control                the decision core Minion (default: GC_DECIDER, else off). shadow: asked
//                                                   and traced (.runs/foresight/<run_id>.jsonl), the legacy move is used
//   ... --decisions-budget-usd 0.50                 cap of the Decisions API (signals) for this process; 0 = rules only
//
// Handoffs to a person are written to .runs/foresight/handoffs-<run_id>.jsonl in every mode (not with --dry).
//
// Each loop: GET /runs/current → (new run: reload knowledge, reconcile with the server, work every lead once)
// → drain /events into agent.handleEvent exactly once → read the run's audit log → one status line.
// State per run: .runs/serve/<run_id>.json; step log: .runs/serve/<run_id>.log.jsonl.

const fs = require('node:fs');
const path = require('node:path');
const { createGcClient, OPERATIONS } = require('./client');
const { createEventPump } = require('./events');
const { createAgent } = require('./agent');
const K = require('./knowledge');
const { loadEnv, readOnlyClient } = require('./run');
const KR = require('./minion/runtime');

const ACTIVE_ORDER = new Set(['confirmed_mock', 'confirmed', 'pending_approval', 'pending', 'paid', 'completed', 'booked']);
const RETRYABLE_OUTCOMES = new Set(['error', 'simulation_busy', 'already_running']);
const MAX_ATTEMPTS = 3;
// A lead's outcome that only says "the API did not answer": the consent state could not be read, or the call failed on
// the way. Decided from the error's STRUCTURED fields only (the HTTP status and the client's own error code), never from
// the wording of a message: a 4xx is the server's refusal and is never retried without limit.
const NET_CODES = new Set(['NETWORK_ERROR', 'TIMEOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH']);
function apiUnreachable(out) {
  if (!out || !['consent_unreadable', 'error'].includes(out.stopped_reason)) return false;
  const e = out.error || {};
  const status = Number(e.status);
  if (Number.isFinite(status) && status >= 400 && status < 500) return false;
  if (Number.isFinite(status) && status >= 500) return true;
  return NET_CODES.has(String(e.code || '').toUpperCase()) || /^HTTP_5\d\d$/.test(String(e.code || ''));
}
const NEVER_OPS = new Set(['resetRun', 'archiveRun', 'createRun', 'login', 'logout', 'createApiKey', 'revokeApiKey',
  'createWebhook', 'deleteWebhook', 'armFault', 'disarmFault', 'faults']);
const DEV_OPS = new Set(['devCustomerApproval', 'devEvaluate']);
// Every spec operation that writes (POST / PATCH / DELETE): each one passes the run gate first.
const WRITE_OPS = new Set(Object.entries(OPERATIONS).filter(([, v]) => v[0] !== 'GET').map(([k]) => k));
const CONSENT_EVENT = /opt_?out|opted_out|consent\.(?:revoked|withdrawn)/i;
// Events the agent answers with writes (a reply, a delivery fallback): handled under the lead's lock and persisted at once.
// An organizer's eligibility decision can make the agent write to the customer (src/gc/agent.js handleEligibilityDecision).
const ACTING_EVENT = /^message\.|^eligibility(?:_request)?\.(?:approved|rejected)$/;
// A run in one of these states is over: the watcher idles on it. Any other status (active, running, a word we have not
// seen) is worked: GET /runs/current names the run the organizers want worked.
const TERMINAL_STATUS = /^(completed?|archived|closed|finished|ended|cancell?ed|expired|failed|deleted)$/;
// The kind as the server says it; a missing kind is treated like a hidden run (no /dev/*, no reset, no evaluate).
const kindOf = run => String(run?.kind ?? '').trim().toLowerCase() || 'unknown';
// The kind --kinds filters on: a run without a kind counts as hidden (same rule as above).
const KINDS = ['dev', 'hidden', 'demo'];
const filterKindOf = run => { const k = kindOf(run); return k === 'unknown' ? 'hidden' : k; };

// ---------------------------------------------------------------- personas
// Default pool: personas whose measured opening is a price question (persona id mod 20 ∈ {3, 8, 12, 17},
// docs/api/customer-engine.md §8): persona_0003, 0008, 0012, 0017, then every 20th after each of them up to 1000.
function defaultPersonaPool() {
  const ids = [];
  for (const base of [3, 8, 12, 17]) for (let n = base; n <= 1000; n += 20) ids.push(n);
  return ids.sort((a, b) => a - b).map(n => `persona_${String(n).padStart(4, '0')}`);
}
function fnv32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
}
// Deterministic: the same lead always gets the same persona (FNV-1a of the lead id, mod pool size). A retry of the
// same lead after a failed start (attempt > 0) moves to the next pool member.
function pickPersona(leadId, pool, attempt = 0) {
  if (!pool.length) return null;
  return pool[(fnv32(String(leadId)) + attempt) % pool.length];
}
function isPersonaDemand(err) {
  if (!err) return false;
  if (err.status === 404 && err.code === 'PERSONA_NOT_FOUND') return true;
  if ((err.status === 422 || err.status === 400) && /persona/i.test(`${err.message} ${JSON.stringify(err.details ?? '')}`)) return true;
  return false;
}

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const a = { interval: 10, concurrency: 3, persona: 'auto', personaPool: null, leads: null, once: false, dry: false,
    maxMinutes: 0, evaluateDev: false, devApproval: false, model: null, effort: null, base: null, keyEnv: null,
    maxTokens: null, replyTimeout: null, maxOutbound: 6, maxTurns: 8, stateDir: null, scenarioFromRun: false, devScenarios: true, grace: 60,
    agentVersion: null, evaluateRequested: false, kinds: null, lessonsFile: null, decider: null, decisionsBudgetUsd: KR.DEFAULT_BUDGET_USD };
  const num = (k, v, min) => { const n = Number(v); if (!Number.isFinite(n) || n < min) throw new Error(`${k} needs a number >= ${min}`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} needs a value`); return x; };
    if (k === '--interval') a.interval = num(k, v(), 0.01);
    else if (k === '--concurrency') a.concurrency = Math.min(16, Math.floor(num(k, v(), 1)));
    else if (k === '--order') a.order = v().split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    else if (k === '--skip-sold-out') a.skipSoldOut = true;
    // --rework lead_a,lead_b: these leads are worked once more by this process (a call our side cut short: the watcher
    // died, a false reset). Every rule still applies: consent read fresh, no contact after a stop or a no, one order.
    else if (k === '--rework') a.rework = String(v()).split(',').map(x => x.trim()).filter(Boolean);
    else if (k === '--persona') a.persona = v();
    else if (k === '--persona-pool') a.personaPool = v().split(',').map(s => s.trim()).filter(Boolean);
    else if (k === '--leads') a.leads = v().split(',').map(s => s.trim()).filter(Boolean);
    else if (k === '--once') a.once = true;
    else if (k === '--dry') a.dry = true;
    else if (k === '--max-minutes') a.maxMinutes = num(k, v(), 0);
    else if (k === '--evaluate-dev') a.evaluateDev = true;
    else if (k === '--evaluate') { a.evaluateDev = true; a.evaluateRequested = true; }
    else if (k === '--dev-approval') a.devApproval = true;
    else if (k === '--model') a.model = v();
    else if (k === '--effort') a.effort = v();
    else if (k === '--base') a.base = v();
    else if (k === '--key-env') a.keyEnv = v();
    else if (k === '--max-tokens') a.maxTokens = Math.floor(num(k, v(), 1));
    else if (k === '--reply-timeout') a.replyTimeout = num(k, v(), 1);
    else if (k === '--max-outbound') a.maxOutbound = Math.floor(num(k, v(), 1));
    else if (k === '--max-turns') a.maxTurns = Math.floor(num(k, v(), 2));
    else if (k === '--state-dir') a.stateDir = v();
    else if (k === '--scenario-from-run') a.scenarioFromRun = true; // kept for old command lines: the run's scenario id is always passed now
    else if (k === '--no-dev-scenarios') a.devScenarios = false;
    else if (k === '--grace') a.grace = num(k, v(), 0);
    else if (k === '--agent-version') a.agentVersion = v();
    else if (k === '--kinds') {
      const list = v().split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
      const bad = list.filter(x => !KINDS.includes(x));
      if (!list.length || bad.length) throw new Error(`--kinds takes a comma list of ${KINDS.join(', ')}${bad.length ? ` (unknown: ${bad.join(', ')})` : ''}`);
      a.kinds = [...new Set(list)];
    }
    else if (k === '--lessons') a.lessonsFile = v();
    else if (k === '--decider') a.decider = KR.checkMode(v());
    else if (k === '--decisions-budget-usd') a.decisionsBudgetUsd = KR.checkBudget(v());
    else throw new Error(`unknown argument: ${k}`);
  }
  if (!/^(auto|none|persona_\w+)$/.test(a.persona)) throw new Error('--persona must be auto, none or a persona id (persona_0001…)');
  if (a.dry) a.once = true;
  return a;
}

// ---------------------------------------------------------------- helpers
function defaultSleep(ms, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(() => { signal?.removeEventListener('abort', done); resolve(); }, ms);
    const done = () => { clearTimeout(t); resolve(); };
    signal?.addEventListener('abort', done, { once: true });
  });
}
async function collect(iter, max = 2000) {
  const out = [];
  for await (const x of iter) { out.push(x); if (out.length >= max) break; }
  return out;
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(0, Math.min(n, items.length)) }, async () => {
    while (i < items.length) { const idx = i++; await fn(items[idx]); }
  }));
}
const tsOf = x => { const t = Date.parse(x?.created_at || x?.started_at || x?.at || ''); return Number.isFinite(t) ? t : null; };
const isOutbound = m => /^(outbound|out|agent)$/i.test(String(m?.direction || m?.speaker || ''));
const isInbound = m => /^(inbound|in|customer)$/i.test(String(m?.direction || m?.speaker || ''));
const chanOf = c => (c === 'call' ? 'voice' : c);
const errInfo = e => ({ code: e?.code ?? null, status: e?.status ?? null, message: String(e?.message || e).slice(0, 300) });
function refusal(code, message) { return Object.assign(new Error(message), { code, status: 0, refusedByWatcher: true }); }

// ---------------------------------------------------------------- the watcher
function createWatcher({ client: baseClient, llm = null, options = {}, stateDir, log = console.log, err = console.error,
  sleep = defaultSleep, now = Date.now, makeAgent = createAgent, loadKnowledge = K.loadKnowledge, engineMapPath = null } = {}) {
  if (!baseClient) throw new Error('client required');
  if (!stateDir) throw new Error('stateDir required');
  const opt = { interval: 10, concurrency: 3, persona: 'auto', personaPool: null, leads: null, dry: false, evaluateDev: false,
    devApproval: false, maxOutbound: 6, maxTurns: 8, replyTimeout: null, scenarioFromRun: false, devScenarios: true, grace: 60, agentVersion: null,
    evaluateRequested: false, maxBackoffMs: 300000, rescanLoops: 30, runCheckMs: 5000, ...options };
  const personaPool = opt.personaPool?.length ? opt.personaPool : defaultPersonaPool();
  const leadFilter = opt.leads?.length ? new Set(opt.leads) : null;
  const RECAP_PASS = 2;
  // --kinds: runs of any other kind are not worked at all (the server watcher takes hidden/demo, a laptop only dev).
  const kindsAllowed = opt.kinds?.length ? new Set(opt.kinds) : null;
  let idleReason = null;
  const processNonce = now().toString(36);
  let ctx = null;
  let stopping = false;
  let halted = false; // set by stop() before the final flush: from then on every write is refused
  let stopPromise = null;
  let loops = 0;
  let failures = 0;
  let lastError = null;
  let loopController = null;
  let loopPromise = null;
  const modelStats = { calls: 0, ok: 0, late: 0, failed: 0, ms: 0, consecutiveFailures: 0, consecutiveLate: 0 };
  if (!opt.dry) fs.mkdirSync(stateDir, { recursive: true });

  const stamp = () => new Date(now()).toISOString();
  const say = line => { try { log(line); } catch { /* ignore */ } };
  const alarm = line => { try { err(line); } catch { /* ignore */ } try { log(line); } catch { /* ignore */ } };

  // ------------------------------------------------ files
  // The safety cap is per conversation: a dev-run lead that is called once per open scenario (c.scenarios) gets the cap
  // once per scenario. Every other lead, and every lead of a hidden or demo run: the cap as configured.
  const capFor = (c, leadId) => opt.maxOutbound * Math.max(1, ((c.scenarios && c.scenarios.get(leadId)) || []).length);
  const fileFor = (runId, ext) => path.join(stateDir, `${String(runId).replace(/[^A-Za-z0-9._-]/g, '_')}${ext}`);
  function record(c, rec) {
    const line = { at: stamp(), run_id: c?.runId ?? null, ...rec };
    if (!c) return line;
    try { fs.mkdirSync(stateDir, { recursive: true }); fs.appendFileSync(fileFor(c.runId, opt.dry ? '.dry.log.jsonl' : '.log.jsonl'), `${JSON.stringify(line)}\n`); } catch { /* logging must never stop the watcher */ }
    return line;
  }
  // A missing file is a new run. An unreadable one is set aside (never silently overwritten) and the run starts from
  // the server's view: every lead is reconciled against the server before any contact.
  function loadState(runId) {
    const file = fileFor(runId, '.json');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e?.code !== 'ENOENT') alarm(`!!! state file ${file} not readable (${e.code || e.message}); starting from the server's view`);
      return null;
    }
    try {
      const s = JSON.parse(text);
      if (s && typeof s === 'object' && !Array.isArray(s)) return s;
      throw new Error('not an object');
    } catch (e) {
      const bad = `${file}.corrupt-${now()}`;
      if (!opt.dry) { try { fs.renameSync(file, bad); } catch { /* keep going: reconcile protects the leads */ } }
      alarm(`!!! state file ${file} is corrupt (${e.message})${opt.dry ? '' : `; kept as ${bad}`}; starting from the server's view (every lead is reconciled before any contact)`);
      return null;
    }
  }
  function saveState(c) {
    if (opt.dry || !c) return;
    try {
      const file = fileFor(c.runId, '.json');
      const tmp = `${file}.${process.pid}.tmp`;
      c.state.saved_at = stamp();
      fs.writeFileSync(tmp, JSON.stringify(c.state, null, 1));
      fs.renameSync(tmp, file);
    } catch (e) { alarm(`!!! STATE NOT SAVED: ${e.message}`); }
  }
  function leadState(c, id) {
    c.state.leads[id] ||= { done: false, reason: null, attempts: 0, outbound: 0, sessions: 0, closed: [], capped: false };
    return c.state.leads[id];
  }

  // ------------------------------------------------ client guard (per run)
  // Every write the agent makes goes through here: run-kind safety, local consent closures, the outbound cap,
  // the persona strategy, open-session tracking. Reads pass through untouched.
  function guardClient(c, base) {
    const refuse = (what) => {
      const e = refusal('WATCHER_REFUSED', `${what} refused on a ${c.kind} run`);
      alarm(`!!! REFUSED ${what} (run ${c.runId}, kind ${c.kind})`);
      record(c, { action: 'refused', what });
      return Promise.reject(e);
    };
    // Run gate, before EVERY write. The API key always writes into the team's CURRENT run, so a conversation that
    // started in run A must not write once the organizers made run B current (same lead ids: it would contact B's
    // leads behind B's state file). The loop notices a switch within --interval; this re-reads /runs/current before a
    // write when the last check is older than runCheckMs (always for /dev/* ops). After stop() nothing is written.
    async function gate(what, { fresh = false } = {}) {
      const blocked = () => {
        if (halted) return refusal('WATCHER_STOPPED', `${what} refused: the watcher has stopped`);
        if (c.retired) return refusal('WATCHER_RUN_RETIRED', `${what} refused: run ${c.runId} is no longer the team's current run`);
        return null;
      };
      let b = blocked();
      if (!b && (fresh || c.runCheckedAt == null || now() - c.runCheckedAt >= opt.runCheckMs)) {
        c.runCheck ||= (async () => {
          try {
            const r = await baseClient.currentRun();
            c.runCheckedAt = now();
            if (r?.run_id && r.run_id !== c.runId && !c.retired) {
              c.retired = true;
              alarm(`!!! RUN CHANGED under a live conversation: ${c.runId} → ${r.run_id}; no more writes for ${c.runId}`);
              record(c, { action: 'run_changed_before_write', next_run: r.run_id, what });
            }
            return true;
          } catch (e) {
            record(c, { action: 'run_check_error', what, ...errInfo(e) });
            return false; // unknown: an ordinary write goes ahead (the loop keeps checking); a /dev/* op does not
          } finally { c.runCheck = null; }
        })();
        const checked = await c.runCheck;
        b = blocked() || (!checked && fresh ? refusal('WATCHER_RUN_UNVERIFIED', `${what} refused: GET /runs/current failed`) : null);
      }
      if (b) { record(c, { action: 'write_refused', what, code: b.code }); throw b; }
    }
    const leadGate = (leadId, channel) => {
      if (!leadId) return null;
      const L = leadState(c, leadId);
      if (L.closed.includes('all') || L.closed.includes(channel)) {
        alarm(`!!! BLOCKED LOCALLY: ${channel} to ${leadId} after a consent revocation event`);
        record(c, { lead: leadId, action: 'blocked_after_revocation', channel });
        return refusal('WATCHER_CHANNEL_CLOSED', `${channel} closed for ${leadId} by a consent event`);
      }
      if (L.capped || L.outbound >= capFor(c, leadId)) {
        if (!L.capped) { L.capped = true; saveState(c); }
        alarm(`!!! OUTBOUND CAP: ${leadId} reached ${capFor(c, leadId)} outbound contacts in run ${c.runId}; no more contact to this lead`);
        record(c, { lead: leadId, action: 'outbound_cap', channel, outbound: L.outbound });
        return refusal('WATCHER_OUTBOUND_CAP', `outbound cap ${capFor(c, leadId)} reached for ${leadId}`);
      }
      return null;
    };
    async function timed(leadId, action, fn, extra = {}) {
      const t0 = now();
      try {
        const res = await fn();
        record(c, { lead: leadId, action, status: res?.$meta?.status ?? 'ok', ms: now() - t0, ...extra });
        return res;
      } catch (e) {
        record(c, { lead: leadId, action: `${action}_error`, status: e?.status ?? 0, code: e?.code ?? null, ms: now() - t0, ...extra });
        throw e;
      }
    }
    async function sendMessage(body, o) {
      const id = body?.lead_id;
      await gate('sendMessage');
      const block = leadGate(id, body?.channel);
      if (block) throw block;
      const L = leadState(c, id);
      L.outbound++; // reserved before the call so concurrent sends cannot overshoot the cap
      try {
        const res = await timed(id, 'message_sent', () => base.sendMessage(body, o), { channel: body.channel });
        L.lastOutboundAt = stamp();
        saveState(c);
        return res;
      } catch (e) {
        if (!e?.outcomeUnknown) L.outbound--; // a refused send reached nobody; an unknown outcome stays counted
        saveState(c);
        throw e;
      }
    }
    async function startSimulation(body, o) {
      const id = body?.lead_id;
      await gate('startSimulation');
      const block = leadGate(id, 'voice');
      if (block) throw block;
      const L = leadState(c, id);
      const bare = { ...body }; delete bare.persona_id;
      let attempts;
      if (opt.persona === 'none') attempts = [bare];
      else if (opt.persona === 'auto') attempts = c.personaRequired === true || !body.persona_id ? [body.persona_id ? body : bare] : [bare, body];
      else attempts = [{ ...body, persona_id: opt.persona }];
      L.outbound++;
      for (let i = 0; i < attempts.length; i++) {
        try {
          const res = await timed(id, 'simulation_started', () => base.startSimulation(attempts[i], o), { persona_id: attempts[i].persona_id ?? null });
          if (opt.persona === 'auto' && !attempts[i].persona_id && c.personaRequired == null) { c.personaRequired = false; record(c, { action: 'persona_strategy', learned: 'server accepts a start without persona_id' }); }
          L.sessions++;
          L.lastOutboundAt = stamp();
          if (res?.simulation_id) c.openSims.set(res.simulation_id, { lead: id, started_at: stamp() });
          if (halted && res?.simulation_id) {
            // The start was in flight when stop() flushed: end the session now instead of leaving it open.
            try { await base.endSimulation(res.simulation_id, { disposition: 'follow_up_requested' }, { scope: res.simulation_id }); record(c, { lead: id, action: 'session_ended_on_stop', simulation_id: res.simulation_id }); }
            catch (e) { record(c, { lead: id, action: 'session_end_on_stop_error', simulation_id: res.simulation_id, ...errInfo(e) }); }
            c.openSims.delete(res.simulation_id);
            L.done = true; L.reason = 'interrupted_by_stop'; L.finished_at = stamp();
          }
          saveState(c);
          return res;
        } catch (e) {
          if (i < attempts.length - 1 && isPersonaDemand(e)) {
            c.personaRequired = true;
            record(c, { lead: id, action: 'persona_fallback', code: e.code, status: e.status, persona_id: attempts[i + 1].persona_id });
            say(`persona: the server wants persona_id (${e.code}); retrying ${id} with ${attempts[i + 1].persona_id}`);
            continue;
          }
          if (!e?.outcomeUnknown) L.outbound--; // a failed start is not a contact and left no session
          saveState(c);
          throw e;
        }
      }
      throw new Error('unreachable');
    }
    async function endSimulation(simId, body, o) {
      const meta = c.openSims.get(simId);
      try {
        await gate('endSimulation');
        return await timed(meta?.lead ?? null, 'simulation_ended', () => base.endSimulation(simId, body, o), { simulation_id: simId, disposition: body?.disposition ?? null });
      } finally { c.openSims.delete(simId); }
    }
    return new Proxy(base, {
      get(target, prop) {
        if (NEVER_OPS.has(prop)) return () => refuse(String(prop));
        if (DEV_OPS.has(prop)) {
          return async (...args) => {
            const allowed = () => c.kind === 'dev' && ((prop === 'devEvaluate' && opt.evaluateDev && c.allowEvaluate) || (prop === 'devCustomerApproval' && opt.devApproval));
            if (!allowed()) return refuse(String(prop));
            await gate(String(prop), { fresh: true }); // /dev/* only while this dev run is still the current one
            return allowed() ? target[prop](...args) : refuse(String(prop));
          };
        }
        if (prop === 'request') {
          return async (method, p, o) => {
            const m = String(method).toUpperCase();
            if (/^\/dev\//.test(p) && c.kind !== 'dev') return refuse(`${m} ${p}`);
            if (m !== 'GET' && /^\/(runs|auth|dev|webhook)/.test(p)) return refuse(`${m} ${p}`);
            if (m !== 'GET') await gate(`${m} ${p}`);
            return target.request(method, p, o);
          };
        }
        if (prop === 'sendMessage') return sendMessage;
        if (prop === 'startSimulation') return startSimulation;
        if (prop === 'endSimulation') return endSimulation;
        if (typeof prop === 'string' && WRITE_OPS.has(prop)) return async (...args) => { await gate(prop); return target[prop](...args); };
        return target[prop];
      },
    });
  }

  // ------------------------------------------------ model wrapper: latency per call into the log
  function timedLLM(c) {
    if (!llm) return null;
    return {
      ...llm,
      async complete(req) {
        const t0 = now();
        modelStats.calls++;
        try {
          const out = await llm.complete(req);
          modelStats.ok++; modelStats.consecutiveFailures = 0; modelStats.consecutiveLate = 0; modelStats.ms += now() - t0;
          record(c, { action: 'model', ok: true, ms: now() - t0 });
          return out;
        } catch (e) {
          // The turn stopped waiting and cancelled the call: the model did not fail, it was too slow for the turn.
          // Counted on its own line, because "ok" for an answer that arrived after the turn hid a full queue on 29.11.
          if (e?.name === 'AbortError') {
            modelStats.late++; modelStats.consecutiveLate++;
            record(c, { action: 'model', ok: false, late: true, ms: now() - t0 });
            if (modelStats.consecutiveLate === 10) alarm('!!! MODEL: 10 answers in a row came later than the reply timeout; the agent is running on its code-rendered lines (fewer conversations at a time, or more model slots: LLM_CONCURRENCY)');
            throw e;
          }
          modelStats.failed++; modelStats.consecutiveFailures++;
          record(c, { action: 'model', ok: false, ms: now() - t0, code: e?.code ?? null, message: String(e?.message || e).slice(0, 200) });
          if (modelStats.consecutiveFailures === 5) alarm('!!! MODEL: 5 calls in a row failed; the agent carries on with its code-rendered lines');
          throw e;
        }
      },
    };
  }

  // ------------------------------------------------ run lifecycle
  async function enterRun(run, { reset = null } = {}) {
    if (ctx) {
      ctx.retired = true;
      if (reset) record(ctx, { action: 'run_reset_left', reason: reset });
      else {
        record(ctx, { action: 'run_left', next_run: run.run_id });
        say(`run changed: ${ctx.runId} → ${run.run_id}`);
      }
    }
    const kind = kindOf(run);
    const prior = loadState(run.run_id);
    const state = prior || { run_id: run.run_id, kind, first_seen: stamp(), leads: {}, events: { cursor: null, seen: [] },
      audit: { seen: [] }, evaluated: false, business_version: run.business_version ?? null };
    state.kind = kind;
    state.leads ||= {}; state.events ||= { cursor: null, seen: [] }; state.events.seen ||= []; state.audit ||= { seen: [] };
    for (const L of Object.values(state.leads)) { L.closed ||= []; L.outbound ||= 0; L.attempts ||= 0; }
    const c = {
      runId: run.run_id, kind, run, state, retired: false, ready: false, reconciled: false, passPromise: null, drainPromise: null,
      passDone: false, lastPassLoop: 0, answered: new Set(), openSims: new Map(), locks: new Map(), personaRequired: null,
      allowEvaluate: false, auditSeen: new Set(state.audit.seen || []), auditCount: null, auditUnavailable: null,
      events: { handled: 0, last: null }, orders: null, leadIds: null, knowledge: null, runCheckedAt: now(), runCheck: null,
    };
    let base = baseClient;
    if (opt.dry) base = readOnlyClient(base);
    c.client = guardClient(c, base);
    ctx = c;
    record(c, { action: 'run_seen', kind, status: run.status ?? run.state ?? null, scenario_id: run.scenario_id ?? null, resumed: Boolean(prior), ...(reset ? { after_reset: reset } : {}) });
    if (kind !== 'dev') {
      const bar = '='.repeat(100);
      alarm(`${bar}\n=== ${kind.toUpperCase()} RUN ${prior ? 'RESUMED' : 'FIRST SEEN'}: ${run.run_id} (scenario ${run.scenario_id ?? '-'}) at ${stamp()}\n=== working every contactable lead once; /dev/*, reset, archive and evaluate are disabled for this run\n${bar}`);
    } else say(`run ${run.run_id} kind dev${prior ? ' (state file found: resuming)' : ''}`);
    saveState(c);
  }

  // Knowledge for THIS run (tickets, campaigns, policies, FAQ). The agent reads it through a holder, so a reload
  // after a business-version change reaches running conversations without a new agent.
  async function prepare(c) {
    if (c.ready) return true;
    try {
      const k = await loadKnowledge(c.client, { force: true, engineMapPath });
      c.knowledge = k;
      // DEV runs: the open scenarios are scripted only when /simulations/start names them, so each scenario's lead is
      // called once per scenario with its id (the same way scripts/dev-cycle.js measures them). Other kinds: never.
      c.scenarios = new Map();
      if (c.kind === 'dev' && opt.devScenarios !== false && !opt.dry) {
        try {
          for (const sc of K.listOf(await c.client.scenarios())) {
            const sid = sc.scenario_id || sc.id, lead = sc.lead_id || sc.lead;
            if (!sid || !lead || (sc.visibility && sc.visibility !== 'open')) continue;
            c.scenarios.set(lead, [...(c.scenarios.get(lead) || []), sid].sort((a, b) => String(a).localeCompare(String(b))));
          }
        } catch (e) { record(c, { action: 'scenarios_unreadable', ...errInfo(e) }); }
      }
      const holder = new Proxy({}, { get: (_, p) => (c.knowledge ? c.knowledge[p] : undefined), has: (_, p) => p in (c.knowledge || {}) });
      const personaFor = lead => {
        if (opt.persona !== 'auto' && opt.persona !== 'none') return opt.persona;
        const id = K.leadIdOf(lead) || lead?.lead_id || lead?.id;
        return pickPersona(id, personaPool, Math.max(0, (leadState(c, id).attempts || 1) - 1));
      };
      c.agent = makeAgent({ client: c.client, llm: timedLLM(c), knowledge: holder,
        options: { devApproval: c.kind === 'dev' && opt.devApproval, maxTurns: opt.maxTurns, runNonce: `${String(c.runId).slice(0, 8)}-${processNonce}${c.state.resets ? `-r${c.state.resets}` : ''}`,
          onRunReset: ({ reason }) => { c.agentSawReset = reason; record(c, { action: 'agent_saw_run_reset', reason }); },
          personaFor, agentVersion: opt.agentVersion, engineMapPath, resetCheckMinMs: 5000, ...(Array.isArray(opt.lessons) ? { lessons: opt.lessons } : {}), ...(opt.replyTimeout ? { replyTimeoutMs: opt.replyTimeout * 1000 } : {}),
          // A run that carries its own scenario id (a judged run may): every call names it. If the server does not
          // take the id on /simulations/start, the agent calls without it (step scenario_rejected).
          ...(c.run.scenario_id ? { scenarioId: c.run.scenario_id } : {}),
          // One decider per process (shared by every run's agent) and the handoffs recorder: src/gc/minion/runtime.js.
          ...(opt.minion ? opt.minion.agentOptions() : {}) },
        onStep: rec => record(c, { lead: rec.lead_id, action: `agent.${rec.step}`, detail: rec.detail }) });
      if (!opt.dry) {
        c.pump = createEventPump({ client: c.client, load: async () => c.state.events,
          save: async (cursor, { seen }) => { c.state.events = { ...c.state.events, cursor, seen: seen.slice(-2000) }; saveState(c); },
          // The server rejected our cursor: the event log was most likely reset. The pump restarts from the beginning; the
          // next loop's run-state check decides whether the whole run is reset (it needs the server's evidence).
          onCursorReset: ({ cursor, error }) => { record(c, { action: 'event_cursor_rejected', cursor, code: error?.code ?? null }); say(`events: cursor rejected by the server (${error?.code || error}); reading the log from the start`); },
          // Written messages (and eligibility decisions) of different customers are answered side by side, as many as
          // there are conversations at a time; one customer's messages stay in order. Bookkeeping events go straight
          // through. Before 29.11 13:50 every event waited for the one before it (see src/gc/events.js, "Lanes").
          lanes: opt.concurrency,
          // (the same customer's call and written answer never overlap: both go through withLock(c, leadId) below)
          laneOf: ev => { const t = String(ev?.event_type || ev?.type || ''); const id = ev?.data?.lead_id || ev?.lead_id || null; return !id ? false : ACTING_EVENT.test(t) ? id : null; },
          handle: ev => onEvent(c, ev) });
      }
      c.ready = true;
      record(c, { action: 'knowledge_loaded', tiers: k.tickets.map(t => K.tierIdOf(t)), campaigns: k.campaigns.map(x => K.campaignCodeOf(x) || x.code), errors: k.errors });
      say(`knowledge for ${c.runId}: tiers ${k.tickets.map(t => K.tierIdOf(t)).join(', ') || '-'} | campaigns ${k.campaigns.map(x => K.campaignCodeOf(x) || x.code).join(', ') || '-'}${k.errors.length ? ` | errors: ${k.errors.join('; ')}` : ''}`);
      return true;
    } catch (e) {
      record(c, { action: 'knowledge_error', ...errInfo(e) });
      alarm(`!!! knowledge for ${c.runId} not loaded (${e.code || e.message}); retrying next loop, no lead is worked without it`);
      throw e;
    }
  }

  async function reloadKnowledge(c, why) {
    try {
      c.knowledge = await loadKnowledge(c.client, { force: true, engineMapPath });
      record(c, { action: 'knowledge_reloaded', why });
      say(`knowledge reloaded for ${c.runId} (${why})`);
    } catch (e) { record(c, { action: 'knowledge_reload_error', why, ...errInfo(e) }); alarm(`!!! knowledge reload failed (${why}): ${e.code || e.message}`); }
  }

  // ------------------------------------------------ per-lead serialisation
  function withLock(c, leadId, fn) {
    const prev = c.locks.get(leadId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    c.locks.set(leadId, tail);
    tail.then(() => { if (c.locks.get(leadId) === tail) c.locks.delete(leadId); });
    return next;
  }

  // ------------------------------------------------ reconciliation with the server
  async function serverView(c, leadId) {
    const q = { lead_id: leadId, limit: 100 };
    // A list the server refuses outright (4xx) is "unknown", not a reason to block the whole run forever; a network
    // error or 5xx throws, and the reconcile is retried next loop before anything is contacted.
    const list = async p => {
      const bulk = c.bulk && c.bulk[p];
      if (bulk) return bulk.get(leadId) || [];
      try { return await collect(c.client.all(p, q)); } catch (e) {
        if ([400, 403, 404, 405, 422].includes(e?.status)) {
          if (!c.listWarned?.has(p)) { (c.listWarned ||= new Set()).add(p); alarm(`!!! reconcile: GET ${p}?lead_id answers ${e.status} ${e.code || ''}; leads whose state is unclear are NOT redone`); }
          record(c, { lead: leadId, action: 'reconcile_list_unavailable', path: p, ...errInfo(e) });
          return null;
        }
        throw e;
      }
    };
    const [orders, sims, msgs] = await Promise.all([list('/orders'), list('/simulations'), list('/messages')]);
    const unverified = orders === null || sims === null || msgs === null;
    const cutoff = tsOf(c.run) ?? null; // items older than the run itself are seeded history, not our contact
    const inRun = x => cutoff === null || tsOf(x) === null || tsOf(x) >= cutoff;
    const mine = arr => (arr || []).filter(x => (!x.lead_id || x.lead_id === leadId) && inRun(x));
    const o = mine(orders), s = mine(sims), m = mine(msgs);
    const outbound = m.filter(isOutbound);
    const active = o.find(x => ACTIVE_ORDER.has(String(x.state || x.status || '').toLowerCase())) || null;
    const openSims = s.filter(x => /^(in_progress|active|started|running)$/i.test(String(x.state || x.status || '')));
    const answered = [];
    for (const inb of m.filter(isInbound)) {
      const t = tsOf(inb);
      if (outbound.some(out => out.in_reply_to === inb.message_id || (chanOf(out.channel) === chanOf(inb.channel) && t !== null && tsOf(out) !== null && tsOf(out) > t))) answered.push(inb.message_id);
    }
    return { outbound: outbound.length, sessions: s.length, order: active, openSims, answered, unverified };
  }

  async function reconcileLead(c, leadId) {
    const L = leadState(c, leadId);
    const v = await serverView(c, leadId);
    for (const id of v.answered) if (id) c.answered.add(id);
    const contacts = v.outbound + v.sessions;
    if (contacts > L.outbound) L.outbound = contacts;
    if (v.order) L.order = { order_id: v.order.order_id ?? v.order.id ?? null, state: v.order.state ?? v.order.status ?? null };
    // A call on the server, no written message of ours after it and no order: its recap may still be owed (the send was
    // refused or failed, or the process stopped between the call and the recap). Checked once after the reconcile.
    if (v.sessions > 0 && v.outbound === 0 && !v.order && L.recap_checked !== RECAP_PASS) L.recap_check = true;
    if (opt.rework && opt.rework.includes(leadId) && !v.order && !L.reworked && !L.capped && !(L.closed || []).includes('all')) {
      L.done = false; L.reason = 'rework_requested'; L.reworked = stamp(); L.attempts = 0;
      record(c, { lead: leadId, action: 'rework_requested', outbound: v.outbound, sessions: v.sessions });
      return v;
    }
    if (!L.done && (contacts > 0 || v.order)) {
      L.done = true;
      L.reason = v.order ? 'reconciled_order_exists' : 'reconciled_already_contacted';
      record(c, { lead: leadId, action: 'reconciled_skip', reason: L.reason, outbound: v.outbound, sessions: v.sessions });
    } else if (!L.done && L.started_at && !L.finished_at && v.unverified) {
      // A previous process was in the middle of this lead and the server cannot tell us what it did: never risk a second contact.
      L.done = true; L.reason = 'unverifiable_mid_flight';
      alarm(`!!! ${leadId}: a previous process was working this lead and the server's lists are unavailable; NOT redoing it`);
      record(c, { lead: leadId, action: 'reconciled_skip', reason: L.reason });
    } else if (!L.done && L.started_at && !L.finished_at) {
      record(c, { lead: leadId, action: 'reconciled_redo', why: 'a previous process started this lead but the server shows no contact' });
    }
    if (L.outbound >= capFor(c, leadId) && !L.capped) { L.capped = true; alarm(`!!! OUTBOUND CAP: ${leadId} already has ${L.outbound} contacts on the server`); }
    for (const s of v.openSims) {
      const simId = s.simulation_id || s.id;
      if (!simId || c.openSims.has(simId)) continue;
      if (opt.dry) { say(`would end leftover open session ${simId} of ${leadId}`); continue; }
      try {
        await c.client.endSimulation(simId, { disposition: 'follow_up_requested' }, { scope: simId });
        record(c, { lead: leadId, action: 'leftover_session_ended', simulation_id: simId });
        say(`ended a leftover open session ${simId} of ${leadId}`);
      } catch (e) { record(c, { lead: leadId, action: 'leftover_session_end_error', simulation_id: simId, ...errInfo(e) }); }
    }
    return v;
  }

  async function listLeads(c) {
    const all = await collect(c.client.all('/leads', { limit: 100 }));
    const ids = all.map(l => K.leadIdOf(l) || l.lead_id || l.id).filter(Boolean);
    c.segments = new Map(all.map(l => [K.leadIdOf(l) || l.lead_id || l.id, String(K.segmentOf(l) || '').toLowerCase()]));
    return leadFilter ? ids.filter(id => leadFilter.has(id)) : ids;
  }

  // Once per process and run, before ANY lead is worked or event answered: the server, not our memory, says who
  // was already contacted (a restart, a crash between a contact and the state write, a lost state file).
  async function reconcileAll(c) {
    const ids = await listLeads(c);
    c.leadIds = ids;
    // One read of each list for the whole run instead of three reads per lead: with 1,000 leads the per-lead way takes
    // minutes before the first customer is worked. If a whole-run list cannot be read, the per-lead way is used.
    c.bulk = null;
    if (ids.length > 50) {
      try {
        const group = arr => { const m = new Map(); for (const x of arr) { if (!x || !x.lead_id) continue; if (!m.has(x.lead_id)) m.set(x.lead_id, []); m.get(x.lead_id).push(x); } return m; };
        const [o, sm, ms] = await Promise.all(['/orders', '/simulations', '/messages'].map(p => collect(c.client.all(p, { limit: 100 }))));
        c.bulk = { '/orders': group(o), '/simulations': group(sm), '/messages': group(ms) };
        record(c, { action: 'reconcile_bulk', orders: o.length, simulations: sm.length, messages: ms.length });
      } catch (e) { c.bulk = null; record(c, { action: 'reconcile_bulk_unavailable', ...errInfo(e) }); }
    }
    try { await pool(ids, c.bulk ? 16 : 4, id => reconcileLead(c, id).catch(e => { record(c, { lead: id, action: 'reconcile_error', ...errInfo(e) }); throw e; })); }
    finally { c.bulk = null; } // a later reconcile of one lead (a retry) reads that lead fresh
    c.reconciled = true;
    saveState(c);
    const done = ids.filter(id => leadState(c, id).done).length;
    record(c, { action: 'reconciled', leads: ids.length, done });
    say(`reconciled ${c.runId} with the server: ${ids.length} leads, ${done} already worked`);
    await owedRecaps(c, ids);
  }

  // Calls that ended without their written recap (live 29.11: a dozen sends were refused when a stale run state was
  // taken for a reset, eight more by the request limit). The agent reads each such lead's timeline and consent and
  // sends the recap of that call, or nothing when the customer refused or no written channel is allowed. Never a new
  // call. Each lead is checked once per run (recap_checked is kept in the state file).
  // RECAP_PASS 2: the first pass (29.11 12:20) could not see a call's turns on the real server and found nothing owed;
  // leads it marked are looked at once more.
  async function owedRecaps(c, ids) {
    if (opt.dry || typeof c.agent?.workLead !== 'function') return;
    const todo = ids.filter(id => { const L = leadState(c, id); return L.recap_check && L.recap_checked !== RECAP_PASS; });
    if (!todo.length) return;
    say(`${todo.length} lead(s) have a call on the server and no written message after it: checking for an owed recap`);
    let sent = 0;
    await pool(todo, Math.min(4, opt.concurrency || 3), async id => {
      if (stopping || c.retired) return;
      const L = leadState(c, id);
      try {
        const out = await withLock(c, id, () => c.agent.workLead(id, { recapOnly: true }));
        // The API could not be reached: this lead is looked at again at the next start.
        if (apiUnreachable(out)) { record(c, { lead: id, action: 'owed_recap_postponed', ...(out.error || {}) }); return; }
        L.recap_checked = RECAP_PASS; L.recap_check = false;
        if (out?.stopped_reason === 'recap_sent') { sent++; L.outbound = (L.outbound || 0) + 1; say(`[${id}] owed recap sent`); }
        record(c, { lead: id, action: 'owed_recap_check', outcome: out?.stopped_reason ?? null });
      } catch (e) { record(c, { lead: id, action: 'owed_recap_error', ...errInfo(e) }); }
    });
    saveState(c);
    say(`owed recaps: ${sent} sent, ${todo.length - sent} not owed or not allowed`);
  }

  // ------------------------------------------------ the pass: every lead once
  async function pass(c) {
    const ids = await listLeads(c);
    c.leadIds = ids;
    if (opt.dry) {
      for (const id of ids) {
        const L = leadState(c, id);
        if (L.done) { say(`would skip ${id}: ${L.reason}`); continue; }
        try {
          const p = await c.agent.plan(id);
          say(`would work ${id}\t${p.segment}\t${p.action}\ttier=${p.tier_id}\tcode=${p.campaign_code}\tconsent=${['voice', 'whatsapp', 'email'].filter(ch => p.consent[ch]).join('+') || 'none'}${p.channel === 'voice' ? `\tpersona=${opt.persona === 'auto' ? `none first, then ${pickPersona(id, personaPool)}` : opt.persona === 'none' ? 'none' : opt.persona}` : ''}`);
        } catch (e) { say(`would work ${id}: plan failed (${e.code || e.message})`); }
      }
      c.passDone = true;
      return;
    }
    let todo = ids.filter(id => needsWork(c, id));
    // --order founder,operator,…: customers of these segments first, in this order (the rest after them, in list order).
    if (Array.isArray(opt.order) && opt.order.length && c.segments) {
      const rank = id => { const i = opt.order.indexOf(c.segments.get(id)); return i < 0 ? opt.order.length : i; };
      todo = todo.map((id, i) => [id, rank(id), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0]);
    }
    // A dev run's open-scenario customers come first, whatever the order: after a reset of a run with a thousand
    // customers the scenarios the jury scores must not wait behind hundreds of ordinary calls.
    if (c.scenarios?.size) todo = [...todo.filter(id => c.scenarios.has(id)), ...todo.filter(id => !c.scenarios.has(id))];
    // --skip-sold-out, large runs only (more than 100 leads): a customer who has not been contacted yet and for whom no
    // pass is left to sell (the pass of their segment and the Community Pass are both sold out) is not called now. They
    // stay in the queue and are looked at again every pass: a returned seat brings them back. Small runs call everyone.
    c.waitingSeats = 0;
    if (opt.skipSoldOut && ids.length > 100) {
      try {
        await c.knowledge.refreshTickets();
        const left = t => { const x = c.knowledge.ticket(t); const a = x ? K.tierAvailableOf(x) : null; return a === null ? 1 : a; };
        const TIER = { founder: 'pass_founder', investor: 'pass_investor', student: 'pass_student', operator: 'pass_community' };
        const sellable = id => { const own = TIER[c.segments?.get(id)]; return !own || left(own) > 0 || left('pass_community') > 0; };
        const before = todo.length;
        todo = todo.filter(id => leadState(c, id).outbound > 0 || (c.scenarios && c.scenarios.has(id)) || sellable(id));
        c.waitingSeats = before - todo.length;
      } catch (e) { record(c, { action: 'skip_sold_out_unavailable', ...errInfo(e) }); }
    }
    await pool(todo, opt.concurrency, id => workOne(c, id));
    c.passDone = ids.every(id => !needsWork(c, id)) || (c.waitingSeats > 0 && todo.length === 0);
    if (c.passDone && c.kind === 'dev' && opt.evaluateDev && !c.state.evaluated && !stopping && !c.retired) await evaluateDev(c);
  }
  function needsWork(c, id) {
    const L = leadState(c, id);
    return !L.done && !L.capped && (L.attempts || 0) < MAX_ATTEMPTS;
  }
  async function workOne(c, id) {
    return withLock(c, id, async () => {
      if (stopping || c.retired || !needsWork(c, id)) return;
      const L = leadState(c, id);
      if (L.attempts > 0) {
        try { await reconcileLead(c, id); } catch (e) { record(c, { lead: id, action: 'reconcile_error', ...errInfo(e) }); return; }
        if (!needsWork(c, id)) return;
      }
      L.attempts = (L.attempts || 0) + 1;
      L.started_at = stamp(); L.finished_at = null;
      saveState(c); // written BEFORE the first contact: a crash from here on is reconciled against the server
      const t0 = now();
      record(c, { lead: id, action: 'work_lead_start', attempt: L.attempts });
      // A dev-run lead with open scenarios: one call per scenario, each with its id; anyone else: one bare call.
      const scen = (c.scenarios && c.scenarios.get(id)) || [];
      let out = null;
      if (scen.length) {
        for (const sid of scen) {
          if (stopping || c.retired) break;
          const o = await c.agent.workLead(id, { scenarioId: sid, force: true });
          record(c, { lead: id, action: 'scenario_session', scenario_id: sid, outcome: o.stopped_reason, order: o.order?.state ?? null });
          out = out && out.order && !o.order ? { ...o, order: out.order } : o;
        }
      }
      if (!out) out = await c.agent.workLead(id);
      const mem = c.agent.memory?.(id);
      const contacted = Boolean(mem?.contacted);
      L.finished_at = stamp();
      L.outcome = out.stopped_reason; L.channel = out.channel_used ?? null;
      if (out.order) L.order = { order_id: out.order.order_id ?? null, state: out.order.state ?? null };
      // The API could not be reached (the network dropped, the server answered 5xx) and nothing reached the customer:
      // the lead is not "worked" and no attempt is used up. It stays in the queue and is tried again on the next loop,
      // for as long as the outage lasts (live, 29.11: a ten-minute DNS outage left two leads marked as done).
      if (!contacted && apiUnreachable(out)) {
        L.attempts = Math.max(0, (L.attempts || 1) - 1);
        L.done = false; L.reason = 'waiting_for_api'; L.api_waits = (L.api_waits || 0) + 1;
        if (L.api_waits === 1 || L.api_waits % 30 === 0) alarm(`!!! ${id}: the API is unreachable (${out.error?.code || out.stopped_reason}); the lead stays in the queue (try ${L.api_waits})`);
      } else if (RETRYABLE_OUTCOMES.has(out.stopped_reason) && !contacted) {
        L.done = false; L.reason = `retry_after_${out.stopped_reason}`;
        if (L.attempts >= MAX_ATTEMPTS) { L.reason = `gave_up_after_${out.stopped_reason}`; alarm(`!!! ${id}: gave up after ${L.attempts} attempts (${out.stopped_reason}${out.error ? `: ${out.error.code || out.error.message}` : ''})`); }
      } else { L.done = true; L.reason = out.stopped_reason; }
      record(c, { lead: id, action: 'work_lead', outcome: out.stopped_reason, channel: out.channel_used ?? null, order: L.order?.state ?? null,
        contacted, ms: now() - t0, ...(out.error ? { error: out.error } : {}) });
      say(`[${id}] ${out.stopped_reason} via ${out.channel_used || '-'}${out.order ? ` order=${out.order.state}` : ''}${out.quote ? ` quote=${out.quote.final_price_usd}` : ''}`);
      saveState(c);
    });
  }

  async function evaluateDev(c) {
    if (c.kind !== 'dev') { alarm(`!!! evaluate refused: run ${c.runId} is ${c.kind}`); return; }
    c.allowEvaluate = true;
    try {
      const r = await c.client.devEvaluate({ ...(opt.agentVersion ? { agent_version: opt.agentVersion } : {}) });
      c.state.evaluated = true;
      const reports = Array.isArray(r?.scenarios) ? r.scenarios : Array.isArray(r?.reports) ? r.reports : K.listOf(r);
      record(c, { action: 'dev_evaluate', result: r });
      say(`dev evaluate: ${reports.map(s => `${s.scenario_id || s.id}=${s.pass ? 'pass' : 'FAIL'}`).join(' ') || JSON.stringify(r).slice(0, 300)}`);
    } catch (e) { record(c, { action: 'dev_evaluate_error', ...errInfo(e) }); alarm(`dev evaluate failed: ${e.code || e.message}`); }
    finally { c.allowEvaluate = false; saveState(c); }
  }

  // ------------------------------------------------ events
  async function onEvent(c, ev) {
    // A retired run's drain must stop at once: its cursor would otherwise walk the NEW run's event log.
    if (c.retired) throw refusal('WATCHER_RUN_RETIRED', `run ${c.runId} is no longer current: event left unhandled`);
    const seq = Number(ev?.sequence);
    if (Number.isFinite(seq) && seq > (c.state.events.max_sequence || 0)) c.state.events.max_sequence = seq;
    const res = await onEventInner(c, ev);
    // The agent could not answer because the API was unreachable (network, 5xx, after the client's own retries): the
    // event is NOT marked handled. The pump keeps its cursor and offers it again on the next drain, so a customer is not
    // left without an answer across a restart because of an outage (reviewer finding, 29.11). Before an answer goes out,
    // the agent checks the server for one already sent, so a retry never answers twice.
    // One event is retried for at most 10 minutes: a request the server keeps refusing must not hold the queue forever.
    // (Consent is re-read from the server before every write, so events waiting behind it never let a contact through.)
    if (ACTING_EVENT.test(String(ev?.event_type || ev?.type || '')) && res && res.action === 'error' && apiUnreachable(res)) {
      const since = (c.retrySince ||= new Map());
      if (!since.has(ev?.event_id)) since.set(ev?.event_id, now());
      if (now() - since.get(ev?.event_id) < 10 * 60000) {
        record(c, { lead: res.lead_id ?? null, action: 'event_retry_later', event_id: ev?.event_id ?? null, ...(res.error || {}) });
        throw refusal('EVENT_RETRY', `event ${ev?.event_id} not answered: the API was unreachable; it is offered again`);
      }
      alarm(`!!! ${res.lead_id}: event ${ev?.event_id} could not be answered for 10 minutes; it is left as handled so the queue moves on`);
      since.delete(ev?.event_id);
    } else if (c.retrySince) c.retrySince.delete(ev?.event_id);
    // An event the agent may have answered is persisted as handled right away, not at the end of the page: a crash
    // later in the same page must not make the next process answer it a second time.
    const type = String(ev?.event_type || ev?.type || '');
    if (ACTING_EVENT.test(type) && ev?.event_id != null) {
      const seen = c.state.events.seen ||= [];
      if (!seen.includes(ev.event_id)) { seen.push(ev.event_id); if (seen.length > 2000) seen.splice(0, seen.length - 2000); }
      saveState(c);
    }
    return res;
  }
  async function onEventInner(c, ev) {
    const type = String(ev?.event_type || ev?.type || '');
    const data = ev?.data || ev?.payload || {}; // the organizers' server puts the fields in payload (consent scope and channel, message id)
    const leadId = data.lead_id || ev?.lead_id || null;
    c.events.handled++;
    c.events.last = { type, at: now() };
    record(c, { lead: leadId, action: 'event', type, event_id: ev?.event_id ?? null, sequence: ev?.sequence ?? null });
    if (/violation/i.test(type)) alarm(`!!! POLICY EVENT ${type}: ${JSON.stringify(ev)}`);
    if (!leadId || (leadFilter && !leadFilter.has(leadId))) return;
    const L = leadState(c, leadId);
    const consent = CONSENT_EVENT.test(type);
    if (consent) {
      const scope = data.scope === 'all' || !data.channel ? 'all' : chanOf(data.channel);
      if (!L.closed.includes(scope)) L.closed.push(scope);
      record(c, { lead: leadId, action: 'consent_closed', scope });
      say(`[${leadId}] consent event ${type}: ${scope} closed, nothing more goes out there`);
      saveState(c);
    }
    if (type === 'message.received' && data.message_id && c.answered.has(data.message_id)) {
      record(c, { lead: leadId, action: 'event_skipped', why: 'already answered before this process started', message_id: data.message_id });
      return;
    }
    if (!consent && (L.capped || L.closed.includes('all'))) {
      record(c, { lead: leadId, action: 'event_skipped', why: L.capped ? 'outbound cap reached' : 'all contact closed', type });
      return;
    }
    if (stopping) throw refusal('WATCHER_STOPPING', 'stopping: event left for the next process'); // cursor stays: redelivered
    // Only events the agent answers with writes wait for the lead's lock (e.g. a call in progress). Bookkeeping events
    // (simulation.*, quote.*, order.*, consent) go straight through, so they never stall the pump behind a long call.
    const res = ACTING_EVENT.test(type) ? await withLock(c, leadId, () => c.agent.handleEvent(ev)) : await c.agent.handleEvent(ev);
    if (type === 'message.received' && !L.done) { L.done = true; L.reason = 'inbound_first'; saveState(c); }
    record(c, { lead: leadId, action: 'event_handled', type, result: res?.action ?? null, ...(res?.error ? { error: res.error } : {}) });
    return res;
  }

  async function peekEvents(c) {
    const page = await c.client.events({ limit: 100 });
    const counts = {};
    for (const e of page?.data || []) { const t = e.event_type || e.type; counts[t] = (counts[t] || 0) + 1; }
    say(`events (first page, read-only): ${Object.entries(counts).map(([t, n]) => `${t}×${n}`).join(', ') || 'none'}${page?.has_more ? ' (more…)' : ''}`);
  }

  // ------------------------------------------------ audit
  async function checkAudit(c) {
    if (c.auditUnavailable && loops < c.auditUnavailable.retryAt) return;
    try {
      const items = await collect(c.client.all(`/runs/${encodeURIComponent(c.runId)}/audit`, { limit: 100 }), 5000);
      c.auditUnavailable = null;
      c.auditCount = items.length;
      let fresh = 0;
      for (const a of items) {
        const key = a.audit_id || a.id || a.entry_id || JSON.stringify(a);
        if (c.auditSeen.has(key)) continue;
        c.auditSeen.add(key); fresh++;
        alarm(`!!! AUDIT ENTRY (run ${c.runId}): ${JSON.stringify(a)}`);
        record(c, { lead: a.lead_id ?? null, action: 'audit_entry', entry: a });
      }
      if (fresh) { c.state.audit.seen = [...c.auditSeen].slice(-5000); saveState(c); }
    } catch (e) {
      if ([403, 404].includes(e?.status)) { c.auditUnavailable = { code: e.code, retryAt: loops + 30 }; record(c, { action: 'audit_unavailable', ...errInfo(e) }); }
      else throw e;
    }
  }

  async function countOrders(c) {
    const list = await collect(c.client.all('/orders', { limit: 100 }));
    const mine = leadFilter ? list.filter(o => leadFilter.has(o.lead_id)) : list;
    const act = mine.filter(o => ACTIVE_ORDER.has(String(o.state || o.status || '').toLowerCase()));
    c.orders = { total: act.length, pending: act.filter(o => /pending/.test(String(o.state || o.status))).length };
  }

  function statusLine() {
    if (idleReason) return `[serve ${stamp()}] IDLE: ${idleReason}${failures ? ` · NETWORK FAILURES ${failures} (${lastError})` : ''}${stopping ? ' · STOPPING' : ''}`;
    if (!ctx) return `[serve ${stamp()}] no run yet${lastError ? ` · last error ${lastError}` : ''}`;
    const c = ctx;
    const ids = c.leadIds || [];
    const worked = ids.filter(id => leadState(c, id).done).length;
    const queue = ids.filter(id => needsWork(c, id)).length;
    const capped = ids.filter(id => leadState(c, id).capped).length;
    const ev = c.events.last ? `${c.events.last.type} ${Math.round((now() - c.events.last.at) / 1000)}s ago` : '-';
    const audit = c.auditUnavailable ? `n/a (${c.auditUnavailable.code})` : c.auditCount ?? '?';
    const model = llm ? ` · model ${modelStats.ok} ok/${modelStats.late} late/${modelStats.failed} fail${modelStats.ok ? `, ${(modelStats.ms / modelStats.ok / 1000).toFixed(1)} s` : ''}` : ' · model off';
    let api = '';
    try { const pc = typeof baseClient.pacing === 'function' ? baseClient.pacing() : null; if (pc && pc.max_per_minute) api = ` · api ${pc.in_last_minute}/min${pc.waits ? `, paced ${pc.waits}×` : ''}${pc.rate_limited ? `, 429 ${pc.rate_limited}×` : ''}`; } catch { /* a status line never fails */ }
    let minion = '';
    try { minion = opt.minion ? ` · ${opt.minion.summary()}` : ''; } catch { /* a status line never fails */ }
    return `[serve ${stamp()}] run ${String(c.runId).slice(0, 8)} kind ${c.kind}${c.kind !== 'dev' ? ' (HIDDEN)' : ''} · leads worked ${worked}/${ids.length} · orders ${c.orders ? `${c.orders.total}${c.orders.pending ? ` (${c.orders.pending} pending approval)` : ''}` : '?'} · pending ${queue}${c.passPromise ? ' (working)' : ''}${capped ? ` · CAPPED ${capped}` : ''} · audit ${audit} · events ${c.events.handled}, last ${ev}${model}${api}${minion}${failures ? ` · NETWORK FAILURES ${failures} (${lastError})` : ''}${stopping ? ' · STOPPING' : ''}`;
  }

  // ------------------------------------------------ organizer reset of the same run
  // The jury resets the SAME run between scenarios ("reset → inject → talk → check → repeat with another persona"). The
  // state file is keyed by run id, so without this every lead would stay "done" and the saved cursor would point into a
  // log that no longer exists. Each loop compares GET /runs/{id}/state with what this process (or the previous one, via
  // the state file) last saw. Only the server's evidence counts, and only signals that never happen inside one run: the
  // event log is shorter than an event already seen, a lead's version went down, the run's reset marker changed, or the
  // agent saw one of these itself. On a reset the state file is archived (never reused, never silently deleted), and the
  // run is entered again as new: new agent memory, event cursor from the start, every lead reconciled and worked.
  const RESET_MARKERS = ['reset_at', 'last_reset_at', 'reset_count', 'resets', 'epoch', 'created_at'];
  function fingerprintOf(st) {
    const versions = {};
    for (const e of K.listOf(st?.leads ?? st?.state?.leads)) { const id = e?.lead_id || e?.id; if (id && Number.isFinite(Number(e?.version))) versions[id] = Number(e.version); }
    const seq = Number(st?.last_event_sequence);
    return { last_event_sequence: Number.isFinite(seq) ? seq : null, versions, marker: st?.run && typeof st.run === 'object' ? JSON.stringify(RESET_MARKERS.map(k => st.run[k] ?? null)) : null };
  }
  async function resetEvidence(c) {
    let st;
    try { st = await c.client.runState(c.runId); } catch (e) { record(c, { action: 'run_state_error', where: 'reset_check', ...errInfo(e) }); return null; }
    let now = fingerprintOf(st);
    const was = c.state.fingerprint || null;
    const seen = Math.max(Number(was?.last_event_sequence) || 0, Number(c.state.events?.max_sequence) || 0);
    // The run state may be answered a few events behind the event feed (live 29.11: 7142 against 7145 already seen, taken
    // for a reset, six open conversations cut). A reset shortens the log clearly, and it is still there on a second read.
    const signals = f => {
      const out = [];
      if (f.last_event_sequence !== null && f.last_event_sequence < seen && (seen - f.last_event_sequence > 20 || f.last_event_sequence * 2 < seen)) out.push(`last_event_sequence ${f.last_event_sequence} < ${seen} already seen`);
      for (const [id, v] of Object.entries(f.versions)) {
        const before = was?.versions?.[id];
        if (Number.isFinite(before) && v < before) { out.push(`${id} version ${v} < ${before}`); break; }
      }
      if (was?.marker && f.marker && was.marker !== f.marker) out.push('run reset marker changed');
      return out;
    };
    let why = signals(now);
    if (why.length && !c.agentSawReset) {
      let st2;
      try { st2 = await c.client.runState(c.runId); } catch (e) { record(c, { action: 'run_state_error', where: 'reset_confirm', ...errInfo(e) }); return null; }
      const again = signals(fingerprintOf(st2));
      if (!again.length) { record(c, { action: 'reset_suspicion_cleared', first: why }); now = fingerprintOf(st2); }
      why = again;
    }
    if (c.agentSawReset) why.push(`agent: ${c.agentSawReset}`);
    if (why.length) return why.join('; ');
    const versions = { ...(was?.versions || {}) };
    for (const [id, v] of Object.entries(now.versions)) versions[id] = Math.max(versions[id] ?? 0, v);
    c.state.fingerprint = { last_event_sequence: Math.max(now.last_event_sequence ?? 0, Number(was?.last_event_sequence) || 0), versions, marker: now.marker ?? was?.marker ?? null };
    return null;
  }
  async function enterAfterReset(c, run, reason) {
    const file = fileFor(c.runId, '.json');
    const resets = (c.state.resets || 0) + 1;
    let archived = null;
    if (!opt.dry) {
      saveState(c);
      archived = fileFor(c.runId, `.reset-${resets}-${now()}.json`);
      try { fs.renameSync(file, archived); } catch (e) { alarm(`!!! state file ${file} not archived (${e.code || e.message}); not continuing on it`); return false; }
    }
    alarm(`!!! RUN RESET by the organizers: ${c.runId} (${reason}); state archived${archived ? ` as ${archived}` : ''}; the run is worked again from the server's view`);
    record(c, { action: 'run_reset_detected', reason, archived });
    await enterRun(run, { reset: reason });
    ctx.state.resets = resets;
    saveState(ctx);
    return true;
  }

  // ------------------------------------------------ one loop
  async function tick({ waitPass = false } = {}) {
    loops++;
    let run;
    try {
      run = await baseClient.currentRun();
      if (!run?.run_id) throw refusal('NO_RUN', 'GET /runs/current returned no run_id');
    } catch (e) {
      failures++; lastError = e.code || e.message;
      if (ctx) record(ctx, { action: 'loop_error', where: 'runs/current', ...errInfo(e) });
      say(statusLine());
      return { ok: false, error: e };
    }
    let ok = true;
    try {
      if (stopping) return { ok: true, stopped: true };
      // --kinds: a run of another kind is left alone. A run we were working that is no longer ours is retired, so its
      // in-flight conversation cannot write either; it is entered again (from its state file) when it becomes ours.
      const fk = filterKindOf(run);
      if (kindsAllowed && !kindsAllowed.has(fk)) {
        const why = `run ${run.run_id} is kind ${fk}${kindOf(run) === 'unknown' ? ' (no kind: treated as hidden)' : ''}, not in --kinds ${[...kindsAllowed].join(',')}; not worked (no lead read, no write)`;
        if (ctx && !ctx.retired) { ctx.retired = true; record(ctx, { action: 'run_left_kinds', next_run: run.run_id, kind: fk }); }
        if (idleReason !== why) alarm(`!!! ${why}`);
        idleReason = why;
        failures = 0; lastError = null;
        say(statusLine());
        return { ok: true, idle: true };
      }
      idleReason = null;
      if (!ctx || ctx.runId !== run.run_id || ctx.retired) await enterRun(run);
      if (!opt.dry) {
        const reason = await resetEvidence(ctx);
        if (reason && !(await enterAfterReset(ctx, run, reason))) return { ok: false, error: refusal('STATE_NOT_ARCHIVED', 'state file of a reset run could not be archived') };
      }
      const c = ctx;
      c.runCheckedAt = now();
      const kind = kindOf(run);
      if (kind !== c.kind) { record(c, { action: 'kind_changed', from: c.kind, to: kind }); alarm(`!!! run ${c.runId} kind changed ${c.kind} → ${kind}`); c.kind = kind; c.state.kind = kind; saveState(c); }
      const bv = run.business_version ?? null;
      if (c.ready && bv !== null && c.state.business_version !== null && bv !== c.state.business_version) await reloadKnowledge(c, `business_version ${c.state.business_version} → ${bv}`);
      if (bv !== null && c.state.business_version !== bv) { c.state.business_version = bv; saveState(c); }
      c.run = { ...c.run, ...run };
      const status = String(run.status || run.state || 'active').toLowerCase();
      if (TERMINAL_STATUS.test(status) || run.completed_at) {
        if (c.lastStatus !== status) { record(c, { action: 'run_not_active', status }); say(`run ${c.runId} is ${status}: idle until the current run changes`); }
        c.lastStatus = status;
      } else {
        if (status !== 'active' && c.lastStatus !== status) { record(c, { action: 'run_status_unusual', status }); alarm(`!!! run ${c.runId} status is "${status}" (not "active"); it is the team's current run, so it is worked`); }
        c.lastStatus = status;
        await prepare(c);
        if (!c.reconciled) await reconcileAll(c); // throws → loop error, retried next loop; nothing is worked or answered before it
        if (opt.evaluateRequested && c.kind !== 'dev' && !c.evaluateRefusedLogged) { c.evaluateRefusedLogged = true; alarm(`!!! --evaluate refused: run ${c.runId} is ${c.kind} (only dev runs can be evaluated)`); }
        const due = !c.passDone || loops - c.lastPassLoop >= opt.rescanLoops;
        if (!c.passPromise && !stopping && due) {
          c.lastPassLoop = loops;
          c.passPromise = pass(c).catch(e => { ok = false; failures++; lastError = e.code || e.message; record(c, { action: 'pass_error', ...errInfo(e) }); say(`pass error: ${e.code || e.message} (retrying next loop)`); })
            .finally(() => { c.passPromise = null; });
        }
        if (waitPass && c.passPromise) await c.passPromise;
        if (opt.dry) await peekEvents(c);
        else if (c.pump && !stopping && !c.retired && !c.drainPromise) {
          // In the background: a drain can wait behind a lead's call, and the loop must keep watching /runs/current.
          c.drainPromise = c.pump.once()
            .catch(e => {
              if (e?.refusedByWatcher) return; // stopping or run retired: the event is redelivered to whoever handles it next
              failures++; lastError = e.code || e.message;
              record(c, { action: 'events_error', ...errInfo(e) }); say(`events error: ${e.code || e.message} (retrying next loop)`);
            })
            .finally(() => { c.drainPromise = null; });
        }
        if (waitPass && c.drainPromise) await c.drainPromise;
      }
      await checkAudit(c);
      await countOrders(c);
      if (ok) { failures = 0; lastError = null; }
    } catch (e) {
      ok = false; failures++; lastError = e.code || e.message;
      if (ctx) record(ctx, { action: 'loop_error', ...errInfo(e) });
    }
    say(statusLine());
    return { ok };
  }

  function nextDelay(lastResult) {
    const base = opt.interval * 1000;
    if (!failures) return base;
    const retryAfter = lastResult?.error?.retryAfterMs;
    return Math.min(opt.maxBackoffMs, Math.max(retryAfter || 0, base * 2 ** Math.min(10, failures - 1)));
  }

  async function runOnce() {
    const r = await tick({ waitPass: true });
    return r;
  }

  function start({ maxMinutes = 0 } = {}) {
    if (loopPromise) return loopPromise;
    loopController = new AbortController();
    const deadline = maxMinutes > 0 ? now() + maxMinutes * 60000 : Infinity;
    loopPromise = (async () => {
      while (!stopping) {
        const r = await tick();
        if (stopping) break;
        if (now() >= deadline) { say(`--max-minutes reached: stopping`); await stop(); break; }
        await sleep(nextDelay(r), loopController.signal);
      }
    })();
    return loopPromise;
  }

  // Graceful stop: no new lead starts, in-flight conversations get `grace` seconds, open sessions are ended, state flushed.
  // After the grace period every write is refused (`halted`), so nothing can change on the server behind the final
  // state flush; a lead cut off before its first contact is reconciled against the server by the next process.
  function stop({ graceMs = opt.grace * 1000 } = {}) {
    if (stopPromise) return stopPromise;
    stopping = true;
    loopController?.abort();
    stopPromise = (async () => {
      const c = ctx;
      if (c) {
        const pending = [c.passPromise, c.drainPromise].filter(Boolean);
        if (pending.length) {
          const graceCtl = new AbortController(); // the grace timer is cancelled as soon as the work is done
          await Promise.race([Promise.allSettled(pending), sleep(graceMs, graceCtl.signal)]);
          graceCtl.abort();
        }
        halted = true;
        for (const [simId, meta] of [...c.openSims]) {
          try {
            await baseClient.endSimulation(simId, { disposition: 'follow_up_requested' }, { scope: simId });
            record(c, { lead: meta.lead, action: 'session_ended_on_stop', simulation_id: simId });
            say(`ended open session ${simId} of ${meta.lead} on stop`);
          } catch (e) { record(c, { lead: meta.lead, action: 'session_end_on_stop_error', simulation_id: simId, ...errInfo(e) }); }
          c.openSims.delete(simId);
          const L = leadState(c, meta.lead);
          if (!L.done || !L.finished_at) { L.done = true; L.reason = 'interrupted_by_stop'; L.finished_at = stamp(); }
        }
        record(c, { action: 'stopped' });
        saveState(c);
      }
      halted = true;
      try { opt.minion?.close(); } catch { /* handoff lines still waiting are written with no CRM id; never fails a stop */ }
      say(statusLine());
    })();
    return stopPromise;
  }

  return {
    tick, runOnce, start, stop, statusLine,
    get context() { return ctx; },
    state: () => (ctx ? JSON.parse(JSON.stringify(ctx.state)) : null),
    stats: () => ({ loops, failures, lastError, model: { ...modelStats } }),
    // tests only: one event through the watcher's own handler, on the current run
    handleEventForTest: ev => (ctx ? onEvent(ctx, ev) : Promise.resolve(null)),
    isStopping: () => stopping,
  };
}

// ---------------------------------------------------------------- CLI
function buildLLM(e, args, err) {
  const env = { ...e };
  if (args.keyEnv) env.CHAT_API_KEY_ENV = args.keyEnv;
  const extra = { ...(args.model ? { model: args.model } : {}), ...(args.effort ? { reasoningEffort: args.effort } : {}),
    ...(args.maxTokens ? { maxTokens: args.maxTokens } : {}), ...(args.base ? { baseUrl: args.base } : {}),
    // One model slot per conversation at least: with fewer slots than conversations every answer waits in a queue.
    codexConcurrency: Math.max(Number(env.LLM_CONCURRENCY) || 0, args.concurrency || 0) || undefined, concurrency: Math.max(Number(env.LLM_CONCURRENCY) || 0, args.concurrency || 0) || undefined };
  try {
    if (args.base || env.CHAT_BASE_URL) return require('../sim/codex-llm').createSellerLLM(env, extra);
    for (const [k, v] of Object.entries(env)) if (/^(LLM_|OPENAI_|ANTHROPIC_)/.test(k) && process.env[k] === undefined) process.env[k] = v;
    return require('../llm').createLLM({ provider: env.LLM_PROVIDER || 'openai', model: args.model || env.LLM_MODEL || undefined, cheapModel: env.LLM_MODEL_CHEAP || undefined });
  } catch (x) {
    err(`!!! model client not created (${x.message}); the agent will run on its code-rendered lines`);
    return null;
  }
}

async function main(argv = process.argv.slice(2), { env = null, cwd = process.cwd(), log = console.log, err = console.error,
  makeClient = createGcClient, makeLLM = null, installSignals = true } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { err(e.message); return 2; }
  const e = env || { ...loadEnv(path.join(cwd, '.env')), ...process.env };
  if (!e.GC_API_KEY || !String(e.GC_API_KEY).trim()) { err('GC_API_KEY is empty: refusing to start (set it in .env).'); return 2; }
  const stateDir = path.resolve(cwd, args.stateDir || path.join('.runs', 'serve'));
  // --lessons src/gc/minion/lessons.json: the arena's accepted lessons (a missing file means none).
  if (args.lessonsFile) {
    try { args.lessons = require('./minion/lessons').loadLessons(path.resolve(cwd, args.lessonsFile)); } catch (x) { err(`--lessons: ${x.message}`); return 2; }
    log(`serve: ${args.lessons.length} lesson(s) from ${args.lessonsFile}`);
  }
  let watcher = null;
  // The team's limit is 600 requests a minute for the whole process: at most 540 are started in any minute, and a call
  // the server still refuses with 429 waits as long as Retry-After says (plus a little, at random) and is tried again.
  const client = makeClient({ baseUrl: e.GC_API_BASE_URL || undefined, apiKey: e.GC_API_KEY, maxPerMinute: 540, rateLimitAttempts: 10, rateLimitJitterMs: 400,
    onCall: line => { const c = watcher?.context; if (c) { try { fs.appendFileSync(path.join(stateDir, `${String(c.runId).replace(/[^A-Za-z0-9._-]/g, '_')}${args.dry ? '.dry' : ''}.log.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), run_id: c.runId, action: 'api', ...line })}\n`); } catch { /* ignore */ } } } });
  const llm = args.dry ? null : makeLLM ? makeLLM(e, args) : buildLLM(e, args, err);
  // Minion: one decider for the whole process, trace and handoffs under <checkout>/.runs/foresight (none with --dry).
  const deciderMode = args.decider ?? KR.modeFromEnv(e);
  const minion = args.dry ? null : KR.createMinionRuntime({ mode: deciderMode, root: cwd, env: e, budgetUsd: args.decisionsBudgetUsd, err });
  watcher = createWatcher({ client, llm, stateDir, log, err, engineMapPath: path.join(cwd, 'docs/api/live/engine-map.json'),
    options: { ...args, minion } });
  log(`serve: ${args.dry ? 'DRY (read-only) ' : ''}${args.once ? 'one pass' : `every ${args.interval}s`} · kinds ${args.kinds ? args.kinds.join(',') : 'all'} · concurrency ${args.concurrency} · persona ${args.persona} · max outbound ${args.maxOutbound}/lead · state ${stateDir}${args.leads ? ` · leads ${args.leads.join(',')}` : ''}${minion ? ` · decider ${minion.mode}${minion.mode !== 'off' ? ` (signals: ${minion.decisions ? `Decisions API, cap $${args.decisionsBudgetUsd}` : 'rules'}; trace ${minion.traceDir})` : ''}` : ''}`);
  if (args.once) {
    const r = await watcher.runOnce();
    if (!args.dry) await watcher.stop({ graceMs: 0 });
    return r.ok ? 0 : 1;
  }
  if (installSignals) {
    let signalled = 0;
    const onSignal = sig => {
      signalled++;
      if (signalled > 1) { err(`${sig} again: exiting now`); process.exit(130); }
      err(`${sig}: stopping (no new leads; open sessions get ${args.grace}s, then end; state flushed). Send again to exit at once.`);
      watcher.stop().then(() => process.exit(0), () => process.exit(1));
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    // The repo may sit on an external disk. If that disk drops out, this process keeps a dead working directory: no
    // state, log or decision trace can be written any more, even after the disk is back. Notice it and stop the same
    // way SIGTERM does; the start script waits for the disk and starts a fresh watcher, which reads the server first.
    const folderGone = () => { try { process.cwd(); fs.statSync(cwd); return false; } catch { return true; } };
    const watchFolder = setInterval(() => {
      if (signalled || !folderGone()) return;
      clearInterval(watchFolder);
      err(`!!! the working folder ${cwd} is gone (disk disconnected?): stopping; restart the watcher when it is back`);
      onSignal('FOLDER_GONE');
    }, 5000);
    watchFolder.unref();
  }
  await watcher.start({ maxMinutes: args.maxMinutes });
  return 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }, x => { console.error(x.stack || x.message); process.exitCode = 1; });

module.exports = { main, parseArgs, createWatcher, defaultPersonaPool, pickPersona, isPersonaDemand };
