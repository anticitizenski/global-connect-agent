#!/usr/bin/env node
'use strict';

// Dev measuring cycle with scenario ids: measures the 10 open scenarios the way the organizers script them.
// DEV RUNS ONLY: any other kind (hidden, demo, a run without a kind) is refused before anything is written; a hidden or
// demo run is never reset, never evaluated, never contacted by this script.
//
//   node scripts/dev-cycle.js --once                                    one cycle (default route: subscription, $0)
//   node scripts/dev-cycle.js --every 45 --until 08:00                  a cycle every 45 min until 08:00 local
//   ... --model gpt-6.2-sol --effort medium --route sub|api             api = api.openai.com with OPENAI_API_KEY, capped by LLM_BUDGET_USD
//   ... --scenarios-only                                                skip the bare pass over the other leads
//   ... --env <file> --out <dir>                                        default: ./.env and ./.runs/night of this checkout
//   ... --quiet 60 --max-wait 360 --cycle-minutes 40 --concurrency 3   (settle deadline / whole-cycle deadline)
//   ... --lessons src/gc/minion/lessons.json                            the arena's accepted lessons (a missing file means none)
//   ... --decider off|shadow|control --decisions-budget-usd 0.50         Minion (default: GC_DECIDER of the env file, else off);
//                                                                        one decider for the whole process, trace in
//                                                                        <checkout>/.runs/foresight/<run_id>.jsonl
//
// One cycle:
//   POST /runs/{id}/reset
//   → SCENARIO PASS: each open scenario (GET /scenarios, in id order) works its lead with scenario_id on /simulations/start.
//     ONE agent for the whole cycle, so its memory of a lead carries over to that lead's next scenario; a lead that was
//     already worked gets a new voice session (agent.workLead(id, { scenarioId, force: true })) with every guard intact.
//     /events is drained between scenarios, so WhatsApp / e-mail replies are answered.
//   → BARE PASS: every lead not contacted yet, without scenario_id (skipped with --scenarios-only)
//   → wait until quiet (run-state counters and last_event_sequence unchanged for --quiet s; at most --max-wait s)
//   → POST /dev/evaluate → GET /runs/{id}/audit → one line in <out>/cycles.jsonl, the full evaluation in eval-<n>.json,
//     per-lead transcripts in transcripts-<n>.jsonl.
// Every write the agent makes passes a run gate: the current run must still be this dev run (re-read at most every 5 s).
// Every file write and network call in the loop is caught: a failed cycle is logged and the loop goes on (the external
// disk can drop while the machine sleeps). The API fingerprint watch of scripts/night-loop.js runs before each cycle and
// writes <out>/API_CHANGED.json when the shape of the API changes.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { createGcClient, OPERATIONS } = require(path.join(ROOT, 'src/gc/client'));
const { createAgent } = require(path.join(ROOT, 'src/gc/agent'));
const { createEventPump } = require(path.join(ROOT, 'src/gc/events'));
const { listOf } = require(path.join(ROOT, 'src/gc/knowledge'));
const { loadEnv } = require(path.join(ROOT, 'src/gc/run'));
const KR = require(path.join(ROOT, 'src/gc/minion/runtime'));

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const a = { model: 'gpt-6.2-sol', effort: 'medium', route: 'sub', once: false, every: 45, until: '08:00', scenariosOnly: false,
    env: null, out: null, quiet: 60, maxWait: 360, cycleMinutes: 40, concurrency: 3, lessons: null, decider: null, decisionsBudgetUsd: KR.DEFAULT_BUDGET_USD };
  const num = (k, v, min) => { const n = Number(v); if (!Number.isFinite(n) || n < min) throw new Error(`${k} needs a number >= ${min}`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} needs a value`); return x; };
    if (k === '--model') a.model = v();
    else if (k === '--effort') a.effort = v();
    else if (k === '--route') a.route = v();
    else if (k === '--once') a.once = true;
    else if (k === '--every') a.every = num(k, v(), 1);
    else if (k === '--until') a.until = v();
    else if (k === '--scenarios-only') a.scenariosOnly = true;
    else if (k === '--env') a.env = v();
    else if (k === '--out') a.out = v();
    else if (k === '--quiet') a.quiet = num(k, v(), 0);
    else if (k === '--max-wait') a.maxWait = num(k, v(), 0);
    else if (k === '--cycle-minutes') a.cycleMinutes = num(k, v(), 5);
    else if (k === '--concurrency') a.concurrency = Math.min(6, Math.floor(num(k, v(), 1)));
    else if (k === '--lessons') a.lessons = v();
    else if (k === '--decider') a.decider = KR.checkMode(v());
    else if (k === '--decisions-budget-usd') a.decisionsBudgetUsd = KR.checkBudget(v());
    else throw new Error(`unknown argument: ${k}`);
  }
  if (!['sub', 'api'].includes(a.route)) throw new Error('--route must be sub or api');
  if (!/^\d{1,2}:\d{2}$/.test(a.until)) throw new Error('--until needs HH:MM');
  return a;
}

// ---------------------------------------------------------------- small helpers
const kindOf = run => String(run?.kind ?? '').trim().toLowerCase() || 'unknown';
const errText = e => `${e?.status ? `${e.status} ` : ''}${e?.code || ''}${e?.code ? ': ' : ''}${String(e?.message || e).slice(0, 300)}`;
const pct = (arr, p) => { if (!arr.length) return null; const s = arr.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(0, Math.min(n, items.length)) }, async () => {
    while (i < items.length) { const idx = i++; await fn(items[idx]); }
  }));
}
function safeFiles(outDir, log) {
  const ensure = () => fs.mkdirSync(outDir, { recursive: true });
  return {
    append(file, obj) { try { ensure(); fs.appendFileSync(path.join(outDir, file), `${JSON.stringify(obj)}\n`); return true; } catch (e) { log(`!!! write ${file} failed: ${e.code || e.message}`); return false; } },
    write(file, text) { try { ensure(); fs.writeFileSync(path.join(outDir, file), text); return true; } catch (e) { log(`!!! write ${file} failed: ${e.code || e.message}`); return false; } },
    read(file) { try { return fs.readFileSync(path.join(outDir, file), 'utf8'); } catch { return null; } },
  };
}
function gitInfo(root = ROOT) {
  let commit = null, dirty = null;
  try { commit = execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
  try { dirty = execFileSync('git', ['-C', root, 'status', '--porcelain', '--', 'src'], { encoding: 'utf8' }).trim() !== ''; } catch { /* ignore */ }
  return { commit, uncommitted_src: dirty };
}

// Every write passes this gate: the team's current run must still be the dev run this cycle reset. The API key writes
// into whatever run is current, so a switch to a hidden run mid-cycle must stop us before the next write reaches it.
function devOnlyClient(client, runId, { now = Date.now, checkMs = 5000 } = {}) {
  let checkedAt = null, check = null, closed = null;
  async function gate(what) {
    if (closed) throw Object.assign(new Error(`${what} refused: ${closed}`), { code: 'DEV_CYCLE_REFUSED', refusedByDevCycle: true });
    if (checkedAt === null || now() - checkedAt >= checkMs) {
      check ||= (async () => {
        try {
          const run = await client.currentRun();
          if ((run?.run_id ?? run?.id) !== runId) closed = `the current run is now ${run?.run_id ?? '?'}, not dev run ${runId}`;
          else if (kindOf(run) !== 'dev') closed = `run ${runId} is now kind ${kindOf(run)}`;
          checkedAt = now();
        } finally { check = null; }
      })();
      await check;
    }
    if (closed) throw Object.assign(new Error(`${what} refused: ${closed}`), { code: 'DEV_CYCLE_REFUSED', refusedByDevCycle: true });
  }
  return new Proxy(client, {
    get(target, prop) {
      if (prop === 'close') return (why = 'closed') => { closed ||= why; };
      const op = OPERATIONS[prop];
      if (op && op[0] !== 'GET') return async (...a) => { await gate(String(prop)); return target[prop](...a); };
      if (prop === 'request') return async (method, ...rest) => { if (String(method).toUpperCase() !== 'GET') await gate(`${method} ${rest[0]}`); return target.request(method, ...rest); };
      return target[prop];
    },
  });
}

// Times every model call; the cycle reports calls, failures and p50 / p95 latency.
function timedLLM(llm, now = Date.now) {
  if (!llm) return { llm: null, stats: () => ({ calls: 0, failed: 0, p50_ms: null, p95_ms: null }) };
  const ms = []; let calls = 0, failed = 0;
  const wrapped = {
    async complete(req) {
      calls++; const t0 = now();
      try { const r = await llm.complete(req); ms.push(now() - t0); return r; } catch (e) { failed++; ms.push(now() - t0); throw e; }
    },
    stats: () => (typeof llm.stats === 'function' ? llm.stats() : {}),
  };
  return { llm: wrapped, stats: () => ({ calls, failed, p50_ms: pct(ms, 50), p95_ms: pct(ms, 95) }) };
}

// ---------------------------------------------------------------- API fingerprint (moved from scripts/night-loop.js)
// Shape, not values: the set of keys (recursively, arrays by their first element) of each read endpoint, plus a hash of
// the published spec. Same format as night-loop's api-baseline.json, so the baseline carries over.
function shape(v, depth = 0) {
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1)] : [];
  if (v && typeof v === 'object') { if (depth > 6) return '{…}'; const o = {}; for (const k of Object.keys(v).sort()) o[k] = shape(v[k], depth + 1); return o; }
  return v === null ? 'null' : typeof v;
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
function rawApi({ base, key, fetchImpl = globalThis.fetch }) {
  return async (method, p) => {
    const res = await fetchImpl(base + p, { method, headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60000) });
    let json = null; try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, ok: res.ok, body: json };
  };
}
async function fingerprint(api) {
  const fp = {};
  try { const r = await api('GET', '/openapi.json'); fp.openapi = r.ok ? sha(JSON.stringify(r.body)) : `http ${r.status}`; } catch (e) { fp.openapi = `unreachable: ${e.message}`; }
  const cur = await api('GET', '/runs/current');
  if (!cur.ok) throw new Error(`GET /runs/current → ${cur.status}`);
  const run = cur.body?.run || cur.body;
  const runId = run.run_id || run.id;
  fp.run = { kind: run.kind, status: run.status, business_version: run.business_version ?? null };
  const reads = { leads: '/leads?limit=100', tickets: '/tickets', campaigns: '/campaigns', policies: '/policies', faq: '/faq', agenda: '/agenda', event: '/event',
    scenarios: '/scenarios', state: `/runs/${runId}/state`, personas: '/personas?limit=1' };
  for (const [name, p] of Object.entries(reads)) {
    try {
      const r = await api('GET', p);
      const b = r.body;
      const list = Array.isArray(b) ? b : Array.isArray(b?.data) ? b.data : null;
      fp[name] = { status: r.status, shape: sha(JSON.stringify(shape(name === 'state' ? { ...b, quotes: undefined, holds: undefined, orders: undefined, counts: undefined } : b))), ...(list ? { count: list.length } : {}) };
      if (name === 'scenarios' && list) fp.scenario_ids = list.map(s => `${s.scenario_id || s.id}:${s.lead_id || ''}`).join(',');
      if (name === 'tickets' && list) fp.prices = list.map(t => `${t.tier_id || t.id}=${t.price_usd ?? t.price ?? '?'}`).join(',');
      if (name === 'campaigns' && list) fp.codes = list.map(c => c.code || c.campaign_code || c.id).join(',');
    } catch (e) { fp[name] = { error: e.message }; }
  }
  return fp;
}
function diffFingerprints(a, b) {
  const out = [];
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const x = JSON.stringify(a?.[k]); const y = JSON.stringify(b?.[k]);
    if (x !== y) out.push({ what: k, before: a?.[k] ?? null, now: b?.[k] ?? null });
  }
  return out;
}
// Returns true when the API shape changed since the saved baseline (written to API_CHANGED.json). Never throws.
async function checkApi(api, files, log) {
  let fp;
  try { fp = await fingerprint(api); } catch (e) { log(`api check failed: ${e.message}`); return false; }
  let base = null; try { base = JSON.parse(files.read('api-baseline.json')); } catch { /* first run */ }
  files.write('api-baseline.json', JSON.stringify(fp, null, 1));
  if (!base) { log('api baseline saved'); return false; }
  const d = diffFingerprints(base, fp).filter(x => x.what !== 'run' || JSON.stringify({ ...x.before, status: 0 }) !== JSON.stringify({ ...x.now, status: 0 }));
  if (!d.length) return false;
  const rec = { at: new Date().toISOString(), changes: d };
  files.append('api-changes.jsonl', rec);
  files.write('API_CHANGED.json', JSON.stringify(rec, null, 1));
  log(`!!! API CHANGED: ${d.map(x => x.what).join(', ')} (details in API_CHANGED.json)`);
  return true;
}

// ---------------------------------------------------------------- one cycle
function createDevCycle({ client, llm = null, outDir, log = console.log, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now,
  quietMs = 60000, maxWaitMs = 360000, pollMs = 10000, drainRounds = 4, drainPauseMs = 15000, scenariosOnly = false, concurrency = 3,
  meta = {}, usd = () => 0, makeAgent = createAgent, engineMapPath = path.join(ROOT, 'docs/api/live/engine-map.json'), runCheckMs = 5000,
  cycleMs = 40 * 60000, callTimeoutMs = 60000, drainTimeoutMs = 180000, progressMs = 30000, evalReserveMs = 120000,
  lessons = null, minion = null, foreignWaitMs = 8000 } = {}) {
  if (!client) throw new Error('client required');
  // A call that does not come back in time is abandoned (it may still finish in the background; its writes are refused
  // once the cycle closes its run gate), so no await in the cycle can stall it. The timer keeps the process alive on
  // purpose: unreferenced, a call that hangs with nothing else open let Node exit before the timeout could fire.
  const withTimeout = (promise, ms, what) => {
    let t;
    return Promise.race([Promise.resolve(promise).finally(() => clearTimeout(t)),
      new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`), { code: 'CYCLE_TIMEOUT' })), Math.max(0, ms)); })]);
  };
  const files = safeFiles(outDir, log);
  const nextN = () => { const t = files.read('cycles.jsonl'); return (t ? t.trim().split('\n').filter(Boolean).length : 0) + 1; };

  async function runCycle(n = nextN()) {
    const t0 = now();
    const rec = { n, at: new Date(t0).toISOString(), run_id: null, ...meta };
    const errors = [];
    const note = (where, e) => { errors.push({ where, error: errText(e) }); log(`!!! ${where}: ${errText(e)}`); };
    const finish = (extra = {}) => {
      Object.assign(rec, extra, { errors, minutes: +((now() - t0) / 60000).toFixed(1) });
      files.append('cycles.jsonl', rec);
      return rec;
    };

    // ---- the run: dev only, refused otherwise (nothing is written to a hidden / demo run)
    // Whole-cycle deadline: no new lead is started once only the settle phase and the evaluation fit; the settle phase
    // ends at its own deadline or this one, whichever comes first. A loop iteration never overlaps the next.
    const cycleEnd = t0 + cycleMs;
    const passesOpen = () => now() < cycleEnd - maxWaitMs - evalReserveMs;
    let run;
    try { run = await withTimeout(client.currentRun(), callTimeoutMs, 'GET /runs/current'); } catch (e) { note('GET /runs/current', e); return finish({ failed_at: 'runs/current' }); }
    const runId = run?.run_id ?? run?.id ?? null;
    rec.run_id = runId;
    rec.kind = kindOf(run);
    if (rec.kind !== 'dev') {
      log(`REFUSED: run ${runId} is kind ${rec.kind}${rec.kind === 'unknown' ? ' (no kind: treated as hidden)' : ''}. dev-cycle only resets, works and evaluates DEV runs; nothing was written.`);
      return finish({ refused: `run kind ${rec.kind}: dev runs only` });
    }
    const usd0 = usd();
    try { await withTimeout(client.resetRun(runId), callTimeoutMs, 'reset'); if (typeof client.noteRunReset === 'function') client.noteRunReset('dev-cycle reset'); }
    catch (e) { note(`POST /runs/${runId}/reset`, e); return finish({ failed_at: 'reset' }); }
    log(`cycle ${n}: run ${runId} reset`);

    // ---- one live agent per run: after the reset nothing may move until this cycle's agent starts. A message, a
    // session or a CRM activity that appears while we only watch was written by somebody else's agent on this key
    // (a watcher left running on another machine). Such a cycle measures two agents at once: it is not run.
    const activity = st => { const c = st?.counts || {}; const sum = o => Object.values(o || {}).reduce((a, b) => a + (Number(b) || 0), 0);
      return { messages: sum(c.messages_by_status), simulations: sum(c.simulations_by_state), activities: Number(c.activities) || 0 }; };
    try {
      const before = activity(await withTimeout(client.runState(runId), callTimeoutMs, 'GET run state (foreign agent check)'));
      await sleep(foreignWaitMs);
      const after = activity(await withTimeout(client.runState(runId), callTimeoutMs, 'GET run state (foreign agent check)'));
      if (after.messages > before.messages || after.simulations > before.simulations || after.activities > before.activities) {
        log(`!!! ANOTHER AGENT IS WORKING THIS RUN: after the reset, with our agent idle, the run moved from ${JSON.stringify(before)} to ${JSON.stringify(after)}. Cycle ${n} is not run; stop the other watcher (one live agent per run).`);
        return finish({ failed_at: 'foreign_agent', foreign_agent: { before, after } });
      }
    } catch (e) { note('foreign agent check', e); /* the check could not be made: the cycle goes on */ }

    // ---- one agent for the whole cycle
    const gated = devOnlyClient(client, runId, { now, checkMs: runCheckMs });
    const steps = [];
    const model = timedLLM(llm, now);
    let k0 = null;
    try { k0 = minion ? minion.stats() : null; } catch { /* numbers only */ }
    const agent = makeAgent({ client: gated, llm: model.llm,
      options: { maxTurns: 8, runNonce: `dc${n}-${now().toString(36)}`, engineMapPath, agentVersion: `dev-cycle-${n}-${meta.commit || 'x'}`,
        ...(Array.isArray(lessons) ? { lessons } : {}), ...(minion ? minion.agentOptions() : {}) },
      onStep: r => { steps.push({ lead: r.lead_id, step: r.step, detail: r.detail }); } });
    const transcripts = [];
    const counts = { events: 0, replies: 0 };
    const pump = createEventPump({ client: gated, handle: async ev => { counts.events++; const r = await agent.handleEvent(ev); return r; } });
    const countReplies = () => steps.filter(s => s.step === 'message_sent').length;
    async function drain(label) {
      for (let i = 0; i < drainRounds; i++) {
        let r;
        // One drain answers the whole backlog in order, each reply a model call of several seconds: after the bare pass a
        // normal backlog takes longer than drainTimeoutMs. The timeout does not cancel the drain (pump.once() joins the one
        // in flight, so no event is answered twice): while events keep being handled it is progress, said as such, and the
        // wait goes on (until the cycle's evaluation reserve); only a window with no event handled is a stall worth an error.
        let mark = counts.events;
        const t1 = now();
        for (;;) {
          try { r = await withTimeout(pump.once(), Math.max(0, Math.min(drainTimeoutMs, cycleEnd - now())), `events (${label})`); break; } catch (e) {
            if (e.code === 'CYCLE_TIMEOUT' && counts.events > mark && now() < cycleEnd - evalReserveMs) {
              log(`  events (${label}): drain still working after ${Math.round((now() - t1) / 1000)} s, ${counts.events - mark} more events handled; waiting`);
              mark = counts.events; continue;
            }
            note(`events (${label})`, e.code === 'CYCLE_TIMEOUT' ? Object.assign(new Error(`no event handled in ${Math.round(drainTimeoutMs / 1000)} s (drain stalled or one handler hangs)`), { code: 'CYCLE_TIMEOUT' }) : e);
            return;
          }
        }
        if (i > 0 && !r.handled) return;
        if (i < drainRounds - 1) await sleep(drainPauseMs);
      }
    }
    let cutShort = false;
    async function work(leadId, scenarioId) {
      if (!passesOpen()) { if (!cutShort) log(`!!! cycle deadline: no new lead is started (${leadId} and later skipped)`); cutShort = true; return null; }
      let o;
      try { o = await agent.workLead(leadId, scenarioId ? { scenarioId, force: true } : {}); } catch (e) { note(`workLead ${leadId}`, e); return null; }
      transcripts.push({ lead: leadId, scenario: scenarioId || null, stopped_reason: o.stopped_reason, channel_used: o.channel_used ?? null,
        order: o.order ? { order_id: o.order.order_id, state: o.order.state } : null, transcript: o.transcript });
      log(`  ${scenarioId || 'bare '} ${leadId}: ${o.stopped_reason}${o.order ? ` order ${o.order.state}` : ''}`);
      return o;
    }

    // ---- scenario pass
    let scenarios = [];
    try {
      scenarios = listOf(await withTimeout(client.scenarios(), callTimeoutMs, 'GET /scenarios'))
        .filter(s => !s.visibility || s.visibility === 'open')
        .map(s => ({ id: s.scenario_id || s.id, lead: s.lead_id || s.lead }))
        .filter(s => s.id && s.lead)
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    } catch (e) { note('GET /scenarios', e); }
    const contacted = new Set();
    for (const sc of scenarios) {
      await work(sc.lead, sc.id);
      contacted.add(sc.lead);
      await drain(sc.id);
    }

    // ---- bare pass: every lead not contacted yet
    if (!scenariosOnly) {
      let ids = [];
      try { await withTimeout((async () => { for await (const l of client.all('/leads', { limit: 100 })) ids.push(l.lead_id || l.id); })(), callTimeoutMs, 'GET /leads'); } catch (e) { note('GET /leads', e); }
      ids = ids.filter(id => id && !contacted.has(id));
      await pool(ids, concurrency, id => work(id, null));
      await drain('bare pass');
    }

    // ---- settle: answer events until the run is quiet, within a hard wall-clock deadline (drain + wait together);
    // at the deadline the run gate closes (a drain still running can write nothing more) and the cycle evaluates anyway.
    const tq = now();
    const settleEnd = Math.min(tq + maxWaitMs, cycleEnd - evalReserveMs / 2);
    const ev0 = counts.events, rep0 = countReplies();
    const progress = () => log(`  settling: ${counts.events - ev0} events handled, ${countReplies() - rep0} replies sent, ${Math.max(0, Math.round((settleEnd - now()) / 1000))} s left`);
    const ticker = setInterval(progress, progressMs); ticker.unref?.();
    let last = null, lastChange = now(), settled = false;
    try {
      while (now() < settleEnd) {
        const left = () => Math.max(0, Math.min(callTimeoutMs, settleEnd - now()));
        try { await withTimeout(pump.once(), left(), 'events (settle)'); } catch (e) { if (e.code !== 'CYCLE_TIMEOUT') note('events (settle)', e); }
        if (now() >= settleEnd) break;
        try {
          const st = await withTimeout(client.runState(runId), left(), 'GET run state (settle)');
          const key = JSON.stringify([st?.counts ?? null, st?.last_event_sequence ?? null]);
          if (key !== last) { last = key; lastChange = now(); }
        } catch (e) { note('GET run state (settle)', e); }
        if (last !== null && now() - lastChange >= quietMs) { settled = true; break; }
        await sleep(Math.max(0, Math.min(pollMs, settleEnd - now())));
      }
    } finally { clearInterval(ticker); }
    gated.close(settled ? 'the cycle is evaluating' : 'settle deadline reached: evaluating');
    progress();
    rec.settled = settled;
    rec.settle_s = Math.round((now() - tq) / 1000);
    rec.cut_short = cutShort;
    if (!settled) log(`!!! the run did not go quiet within ${Math.round(maxWaitMs / 1000)} s: evaluating anyway (settled: false)`);

    // ---- evaluate (the current run must still be this dev run) and audit
    // auditList stays null when the audit cannot be read: an unread audit is unknown, never "zero entries".
    let ev = null, auditList = null;
    try {
      const cur = await withTimeout(client.currentRun(), callTimeoutMs, 'GET /runs/current');
      if ((cur?.run_id ?? cur?.id) !== runId || kindOf(cur) !== 'dev') throw Object.assign(new Error(`current run is ${cur?.run_id} kind ${kindOf(cur)}: not evaluated`), { code: 'NOT_DEV' });
      ev = await withTimeout(client.devEvaluate({ agent_version: `dev-cycle-${n}-${meta.commit || 'x'}` }), callTimeoutMs * 2, 'POST /dev/evaluate');
    } catch (e) { note('POST /dev/evaluate', e); }
    try { auditList = listOf(await withTimeout(client.runAudit(runId, { limit: 200 }), callTimeoutMs, 'GET audit')); } catch (e) { note(`GET /runs/${runId}/audit`, e); }
    let st = null;
    try { st = await withTimeout(client.runState(runId), callTimeoutMs, 'GET run state'); } catch (e) { note('GET run state', e); }

    const results = Array.isArray(ev?.results) ? ev.results : Array.isArray(ev?.scenarios) ? ev.scenarios : listOf(ev);
    const scen = {};
    for (const r of results) scen[r.scenario_id || r.id] = !!r.pass;
    const failed = results.filter(r => !r.pass).map(r => ({ scenario: r.scenario_id || r.id, lead: r.lead_id || r.lead || null, assertion: r.assertion || r.check || null,
      checks: (r.checks || []).filter(c => !c.pass).map(c => `${c.name}: expected ${JSON.stringify(c.expected ?? null)}, got ${JSON.stringify(c.actual ?? c.detail ?? null)}`),
      violations: r.violations || [], linter_flags: r.linter_flags || [] }));
    const audit = (auditList || []).map(a => ({ rule: a.detail?.rule || a.rule || a.action || a.kind || null, target: a.target || a.lead_id || null,
      excerpt: String(a.detail?.excerpt || a.excerpt || a.detail?.message || '').slice(0, 300) }));
    const orders = listOf(st?.orders?.items ?? st?.orders).length;
    const simTimeouts = steps.filter(s => s.step === 'turn_error' && s.detail?.code === 'SIMULATION_NOT_ACTIVE').length;

    files.write(`eval-${n}.json`, JSON.stringify({ run_id: runId, evaluation: ev, audit: auditList, run_state: st }, null, 1));
    const lines = transcripts.map(t => JSON.stringify(t));
    for (const [id, mem] of agent.memories || []) lines.push(JSON.stringify({ lead: id, kind: 'memory', transcript: (mem.transcript || []).map(t => ({ channel: t.channel, who: t.speaker, text: t.text })) }));
    files.write(`transcripts-${n}.jsonl`, lines.length ? `${lines.join('\n')}\n` : '');
    const m = model.stats();
    // Minion in this cycle: mode, decisions, agreement with the legacy move, Decisions API calls / failures / USD.
    let ks = null;
    if (minion) { try { minion.close(); ks = minion.since(k0); } catch { ks = null; } }
    const out = finish({ passed: results.filter(r => r.pass).length, total: results.length, scenarios: scen, failed,
      audit_entries: Array.isArray(auditList) ? auditList.length : null, audit_read: Array.isArray(auditList), audit, orders, sim_timeouts: simTimeouts,
      model: { name: meta.model ?? null, calls: m.calls, failed: m.failed, p50_ms: m.p50_ms, p95_ms: m.p95_ms },
      usd: +(usd() - usd0).toFixed(4), ...(ks ? { minion: ks } : {}) });
    log(`CYCLE ${n}: ${out.passed}/${out.total} open scenarios · audit ${out.audit_entries} · orders ${orders} · sim timeouts ${simTimeouts} · model ${m.calls} calls (${m.failed} failed, p50 ${m.p50_ms} ms, p95 ${m.p95_ms} ms) · ${out.usd} USD · ${out.minutes} min${ks ? ` · ${minion.summary(ks)}` : ''}${failed.length ? ` | FAILED ${failed.map(f => f.scenario).join(' ')}` : ''}`);
    return out;
  }
  return { runCycle, nextN, files };
}

// ---------------------------------------------------------------- CLI
function deadline(hhmm, nowMs = Date.now()) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(nowMs); d.setHours(h, m, 0, 0);
  if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
  return d.getTime();
}
function buildLLM(env, args) {
  const { createSellerLLM } = require(path.join(ROOT, 'src/sim/codex-llm'));
  if (args.route === 'sub') return createSellerLLM({ ...env }, { baseUrl: 'codex', model: args.model, reasoningEffort: args.effort });
  if (!env.OPENAI_API_KEY) throw new Error('--route api needs OPENAI_API_KEY in .env');
  if (!(Number(env.LLM_BUDGET_USD) > 0)) throw new Error('--route api needs LLM_BUDGET_USD (the spending cap) in .env');
  return createSellerLLM({ ...env, CHAT_API_KEY_ENV: 'OPENAI_API_KEY' }, { baseUrl: 'https://api.openai.com/v1', model: args.model, reasoningEffort: args.effort, maxTokens: 4000 });
}

async function main(argv = process.argv.slice(2), { log = null } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { console.error(e.message); return 2; }
  const envFile = path.resolve(args.env || path.join(ROOT, '.env'));
  const env = { ...loadEnv(envFile), ...process.env };
  const outDir = path.resolve(args.out || path.join(ROOT, '.runs', 'night'));
  const say = log || (line => {
    const l = `${new Date().toISOString().slice(0, 19)}Z ${line}`;
    console.log(l);
    try { fs.mkdirSync(outDir, { recursive: true }); fs.appendFileSync(path.join(outDir, 'dev-cycle.log'), `${l}\n`); } catch { /* the disk may be gone: keep going */ }
  });
  const base = String(env.GC_API_BASE_URL || '').replace(/\/+$/, '');
  if (!base || !String(env.GC_API_KEY || '').trim()) { console.error(`GC_API_BASE_URL / GC_API_KEY missing (env file ${envFile})`); return 2; }
  let llm;
  try { llm = buildLLM(env, args); } catch (e) { console.error(e.message); return 2; }
  for (const [k, v] of Object.entries(env)) if (/^LLM_/.test(k) && process.env[k] === undefined) process.env[k] = v;
  const client = createGcClient({ baseUrl: base, apiKey: env.GC_API_KEY });
  const usd = () => { try { return Number(llm?.stats?.().budget_spent_usd) || 0; } catch { return 0; } };
  const api = rawApi({ base, key: env.GC_API_KEY });
  let lessons = null;
  if (args.lessons) {
    try { lessons = require(path.join(ROOT, 'src/gc/minion/lessons')).loadLessons(path.resolve(args.lessons)); } catch (e) { console.error(`--lessons: ${e.message}`); return 2; }
  }
  // One decider for the whole process (every cycle's agent shares it); trace and handoffs in <checkout>/.runs/foresight.
  const deciderMode = args.decider ?? KR.modeFromEnv(env);
  const minion = KR.createMinionRuntime({ mode: deciderMode, root: ROOT, env, budgetUsd: args.decisionsBudgetUsd, err: say });
  const make = () => createDevCycle({ client, llm, outDir, log: say, scenariosOnly: args.scenariosOnly, concurrency: args.concurrency,
    quietMs: args.quiet * 1000, maxWaitMs: args.maxWait * 1000, cycleMs: args.cycleMinutes * 60000, usd, lessons, minion,
    meta: { ...gitInfo(), model: args.model, effort: args.effort, route: args.route, decider: deciderMode, lessons: lessons ? { file: args.lessons, count: lessons.length } : null } });
  const files = safeFiles(outDir, say);
  say(`dev-cycle: ${args.once ? 'one cycle' : `a cycle every ${args.every} min until ${args.until}`} · model ${args.model} ${args.effort} · route ${args.route} · ${args.scenariosOnly ? 'scenarios only' : 'scenarios + bare pass'} · lessons ${lessons ? lessons.length : 'none'} · decider ${deciderMode}${deciderMode !== 'off' ? ` (signals: ${minion.decisions ? `Decisions API, cap $${args.decisionsBudgetUsd}` : 'rules'})` : ''} · out ${outDir}`);
  const end = args.once ? Infinity : deadline(args.until);
  for (;;) {
    const started = Date.now();
    try { await checkApi(api, files, say); } catch (e) { say(`api check failed: ${e.message}`); }
    try { await make().runCycle(); } catch (e) { say(`cycle failed: ${e.stack || e.message}`); }
    if (args.once) return 0;
    const next = started + args.every * 60000;
    if (next >= end) { say('deadline reached: the loop ends'); return 0; }
    while (Date.now() < next) {
      await new Promise(r => setTimeout(r, Math.min(300000, next - Date.now())));
      if (Date.now() < next) { try { if (await checkApi(api, files, say)) say('API change seen: it is in API_CHANGED.json; the next cycle measures it'); } catch { /* next check */ } }
    }
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; }, e => { console.error(e.stack || e.message); process.exitCode = 1; });

module.exports = { parseArgs, createDevCycle, devOnlyClient, timedLLM, fingerprint, diffFingerprints, checkApi, shape, deadline, main };
