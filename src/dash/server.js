'use strict';
// Mission control for the live demo: node src/dash/server.js [--demo]
// Binds 127.0.0.1 only (port DASH_PORT, default 4800). Read-only towards the sandbox except the
// "Score now" button (POST /dev/evaluate behind a typed confirmation). See src/dash/sandbox.js.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const D = require('./data');
const { createFileCache, listFiles, listSubdirsWith, loadEnvFile } = require('./files');

const ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC = path.join(__dirname, 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};
const SCORE_CONFIRM = 'SCORE';

// Everything the handler needs; injectable for tests.
function createContext({ root = ROOT, source, translator, env = {}, now = Date.now, files = createFileCache() } = {}) {
  return { root, source, translator, env, now, files, scoreNow: { lastAt: 0, busy: false, last: null } };
}

// ---------------------------------------------------------------- local evidence readers

function evalReports(ctx, titles) {
  const { root, files } = ctx;
  const out = [];
  for (const f of listFiles(path.join(root, '.runs', 'eval'), /\.json$/)) out.push(D.normReport(files.json(f.file), { source: `.runs/eval/${f.name}`, mtimeMs: f.mtimeMs, titles }));
  for (const f of listFiles(path.join(root, '.runs', 'dash', 'evals'), /\.json$/)) out.push(D.normReport(files.json(f.file), { source: 'score now', mtimeMs: f.mtimeMs, titles }));
  for (const f of listFiles(path.join(root, 'docs', 'evidence'), /^open-scenarios.*\.json$/)) out.push(D.normReport(files.json(f.file), { source: `docs/evidence/${f.name}`, mtimeMs: f.mtimeMs, titles }));
  if (ctx.scoreNow.last) out.push(D.normReport(ctx.scoreNow.last, { source: 'score now', titles }));
  return out.filter(Boolean);
}

function scenarioTitles(snap, ctx) {
  let list = D.arr(snap.scenarios);
  if (!list.length) list = D.arr(ctx.files.json(path.join(ctx.root, 'docs', 'api', 'live', 'scenarios.json')));
  return new Map(list.map((s) => [s.id, s.title]));
}

function budgetCap(ctx) {
  const v = ctx.env.LLM_BUDGET_USD;
  return v !== undefined && v !== '' ? Number(v) : null;
}

function budget(ctx) {
  const file = ctx.env.LLM_BUDGET_FILE ? path.resolve(ctx.root, ctx.env.LLM_BUDGET_FILE) : path.join(ctx.root, '.runs', 'budget', 'ledger.jsonl');
  const exists = Boolean(ctx.files.stat(file));
  return { exists, ...D.budgetView(ctx.files.jsonl(file), budgetCap(ctx)) };
}

function agentLogs(ctx) {
  return listFiles(path.join(ctx.root, '.runs'), /^gc-agent-.*\.jsonl$/);
}

function rehearsalFiles(ctx) {
  return listSubdirsWith(path.join(ctx.root, '.runs', 'rehearsal'), 'conversations.jsonl');
}

function evidence(ctx) {
  const { root, files } = ctx;
  let summary = files.json(path.join(root, 'docs', 'evidence', 'rehearsal-summary.json'));
  let summarySource = 'docs/evidence/rehearsal-summary.json';
  if (!summary) {
    const s = listSubdirsWith(path.join(root, '.runs', 'rehearsal'), 'summary.json')[0];
    if (s) { summary = files.json(s.file); summarySource = `.runs/rehearsal/${s.name}/summary.json`; }
  }
  // The runner writes .runs/bakeoff/bakeoff-table.json; older grids were moved to .runs/bakeoff/<name>/.
  const bakeCandidates = [path.join(root, '.runs', 'bakeoff', 'bakeoff-table.json'),
    ...listSubdirsWith(path.join(root, '.runs', 'bakeoff'), 'bakeoff-table.json').map((d) => d.file),
    path.join(root, '.runs', 'snapshots', 'bakeoff', '.runs', 'bakeoff', 'bakeoff-table.json')];
  let bake = null; let bakeSource = null;
  for (const f of bakeCandidates) { const j = files.json(f); if (D.bakeoffView(j)) { bake = j; bakeSource = path.relative(root, f); break; } }
  const bakeMd = files.text(path.join(root, 'docs', 'evidence', 'model-bakeoff.md'));
  const fuzzRuns = listFiles(path.join(root, '.runs', 'fuzz'), /^run-.*\.json$/).slice(0, 20).map((f) => ({ name: f.name, data: files.json(f.file) }));
  const fuzzMd = files.text(path.join(root, 'docs', 'evidence', 'fuzz-report.md'));
  const improveDirs = listSubdirsWith(path.join(root, '.runs', 'improve'), 'history.json').map((d) => ({
    name: d.name, history: files.json(d.file), lessons: files.json(path.join(d.dir, 'lessons.json')),
  }));
  return {
    rehearsal: summary ? { source: summarySource, ...D.rehearsalView(summary) } : null,
    bakeoff: bake ? { source: bakeSource, rows: D.bakeoffView(bake), report: bakeMd ? 'docs/evidence/model-bakeoff.md' : null } : null,
    fuzz: D.fuzzView(fuzzRuns, fuzzMd),
    improve: D.improveView(improveDirs),
  };
}

// ---------------------------------------------------------------- shaping with translation

function withEnglish(ctx, items, { request = 60 } = {}) {
  const t = ctx.translator;
  if (!t) return items.map((it) => (it.kind === 'say' ? { ...it, tr: 'off' } : it));
  const want = [];
  const out = items.map((it) => {
    if (it.kind !== 'say') return it;
    const r = t.lookup(it.text);
    if (r.state === 'new') want.push(it.text);
    return { ...it, tr: r.state === 'new' ? 'queued' : r.state, en: r.en || null };
  });
  if (want.length) t.request(want.slice(-request));
  return out;
}

function leadNames(snap) {
  return new Map(D.arr(snap.leads).map((l) => [l.id || l.lead_id, l.name]));
}

function header(ctx) {
  const snap = ctx.source.snapshot();
  const titles = scenarioTitles(snap, ctx);
  const score = D.scoreView(evalReports(ctx, titles));
  const metrics = score.latest ? score.latest.metrics : null;
  const verdict = D.safetyVerdict({ audit: snap.audit, metrics, orders: snap.orders, events: snap.events });
  const st = ctx.source.status();
  const times = Object.values(snap.refreshed || {}).filter(Boolean);
  const b = budget(ctx);
  return {
    mode: snap.mode, now: new Date(ctx.now()).toISOString(),
    run_id: snap.run ? snap.run.run_id || snap.run.id || null : null,
    run_status: snap.run ? snap.run.status || null : null,
    run_kind: snap.run ? snap.run.kind || null : null,
    sandbox: { reachable: st.reachable, offline: Boolean(st.offline), down_since: st.downSince ? new Date(st.downSince).toISOString() : null,
      last_ok_at: st.lastOkAt ? new Date(st.lastOkAt).toISOString() : null, last_error: st.lastError || null,
      paused_until: st.pausedUntil && st.pausedUntil > ctx.now() ? new Date(st.pausedUntil).toISOString() : null, requests: st.requests ?? null,
      last_minute: st.lastMinute ?? null, rate_cap_per_min: st.ratePerMin ?? null },
    refreshed_at: times.length ? new Date(Math.max(...times)).toISOString() : null,
    stale: Object.keys(snap.errors || {}),
    verdict: { ...verdict, metrics_at: score.latest ? score.latest.at : null, audit_known: snap.audit !== null && snap.audit !== undefined },
    score: score.latest ? { passed: score.latest.metrics.scenarios_passed, evaluated: score.latest.metrics.scenarios_evaluated, at: score.latest.at } : null,
    budget: { spent_usd: b.spent_usd, cap_usd: b.cap_usd },
    translation: ctx.translator ? ctx.translator.stats() : { enabled: false },
    events: D.arr(snap.events).length,
    can_score: Boolean(ctx.source.canEvaluate),
  };
}

function pipelineView(ctx) {
  const snap = ctx.source.snapshot();
  const st = snap.state || {};
  return D.pipeline({
    leads: snap.leads, stateLeads: st.leads, orders: snap.orders, availability: st.availability, tickets: snap.tickets,
    firstPermissions: ctx.source.firstPermissions, revoked: D.revokedByLead(snap.events), lastActivity: D.lastActivityByLead(snap.events),
  });
}

function leadsList(ctx) {
  const snap = ctx.source.snapshot();
  const last = D.lastActivityByLead(snap.events);
  const counts = new Map();
  for (const e of D.arr(snap.events)) if (e.lead_id && (e.event_type === 'simulation.turn' || e.event_type === 'message.received')) counts.set(e.lead_id, (counts.get(e.lead_id) || 0) + 1);
  const st = new Map(D.arr(snap.state && snap.state.leads).map((l) => [l.lead_id, l]));
  return D.arr(snap.leads).map((l) => {
    const n = D.normLead(l);
    return { lead_id: n.lead_id, name: n.name, city: n.city, country: n.country, segment: n.segment,
      deal_stage: (st.get(n.lead_id) || {}).deal_stage || n.deal_stage, last_activity: last.get(n.lead_id) || null, lines: counts.get(n.lead_id) || 0 };
  }).sort((a, b) => (Date.parse(b.last_activity || 0) || 0) - (Date.parse(a.last_activity || 0) || 0) || a.lead_id.localeCompare(b.lead_id));
}

async function conversationView(ctx, leadId) {
  const snap = ctx.source.snapshot();
  const sims = D.arr(snap.simulations).filter((s) => s.lead_id === leadId)
    .sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0)).slice(0, 3);
  const evSims = new Set(D.arr(snap.events).filter((e) => e.lead_id === leadId && e.payload && e.payload.simulation_id).map((e) => e.payload.simulation_id));
  const details = [];
  for (const s of sims) {
    const d = await ctx.source.simulation(s.simulation_id);
    if (d) details.push({ lead_id: leadId, ...d });
  }
  if (ctx.source.mode === 'demo') for (const id of evSims) { const d = await ctx.source.simulation(id); if (d) details.push(d); }
  const messages = await ctx.source.messages(leadId);
  const items = D.conversation({ leadId, events: snap.events, simulations: details, messages: messages || [] });
  const lead = D.normLead(D.arr(snap.leads).find((l) => (l.id || l.lead_id) === leadId)) || { lead_id: leadId, name: leadId };
  return { lead, items: withEnglish(ctx, items.slice(-300)), messages_loaded: messages !== null, simulations: sims.length || evSims.size };
}

function rehearsalList(ctx) {
  const out = [];
  for (const f of rehearsalFiles(ctx)) {
    for (const r of ctx.files.jsonl(f.file)) {
      if (!r || !r.persona_id) continue;
      out.push({ id: `${f.name}:${r.persona_id}`, set: f.name, persona_id: r.persona_id, lead_id: r.lead_id || null, segment: r.segment || null,
        outcome: r.outcome || null, opening_type: r.opening_type || null, turns: D.arr(r.transcript).length, blocked: D.arr(r.blocked_drafts).length });
    }
  }
  return out;
}

function rehearsalConversation(ctx, id) {
  const m = /^([\w.-]+):(persona_\d+)$/.exec(String(id || ''));
  if (!m) return null;
  const f = rehearsalFiles(ctx).find((x) => x.name === m[1]);
  if (!f) return null;
  const r = ctx.files.jsonl(f.file).find((x) => x && x.persona_id === m[2]);
  if (!r) return null;
  const items = D.arr(r.transcript).map((t, i) => ({ id: `${id}:${i}`, kind: 'say', channel: D.channelOf(t.channel), who: t.dir === 'in' ? 'customer' : 'agent', text: String(t.text || ''), at: null }));
  return {
    id, persona_id: r.persona_id, lead_id: r.lead_id, segment: r.segment, market: r.market || null, outcome: r.outcome, stopped_reason: r.stopped_reason || null,
    quote: r.quote || null, order_state: r.order_state || null, objections: D.arr(r.objections),
    blocked_drafts: D.arr(r.blocked_drafts).map((b) => ({ reasons: D.arr(b.reasons || (b.reason ? [b.reason] : [])).map(String), draft: b.draft ? String(b.draft) : null })),
    items: withEnglish(ctx, items),
  };
}

function traceFiles(ctx) {
  return agentLogs(ctx).map((f) => ({ name: f.name, mtime: new Date(f.mtimeMs).toISOString(), leads: D.traceIndex(ctx.files.jsonl(f.file)) }));
}

async function traceView(ctx, name, leadId) {
  const f = agentLogs(ctx).find((x) => x.name === name);
  if (!f) return null;
  const lines = ctx.files.jsonl(f.file);
  const snap = ctx.source.snapshot();
  const simIds = [...new Set(lines.filter((l) => l.kind === 'step' && l.lead_id === leadId && l.step === 'simulation_started' && l.detail).map((l) => l.detail.simulation_id))];
  const customerTurns = new Map();
  for (const e of D.arr(snap.events)) {
    const p = e.payload || {};
    if (e.event_type === 'simulation.turn' && p.speaker === 'customer' && simIds.includes(p.simulation_id)) {
      if (!customerTurns.has(p.simulation_id)) customerTurns.set(p.simulation_id, []);
      customerTurns.get(p.simulation_id).push({ seq: p.seq, text: p.text });
    }
  }
  for (const id of simIds.slice(0, 4)) {
    if (customerTurns.has(id)) continue;
    const s = await ctx.source.simulation(id);
    if (s && D.arr(s.turns).length) customerTurns.set(id, D.arr(s.turns).filter((t) => t.speaker === 'customer').map((t) => ({ seq: t.seq, text: t.text })));
  }
  const ordered = new Map([...customerTurns].map(([k, v]) => [k, v.sort((a, b) => (a.seq || 0) - (b.seq || 0)).map((x) => x.text)]));
  const trace = D.agentTrace(lines, leadId, { customerTurns: ordered });
  // English for the customer lines and the sent replies and drafts.
  const texts = [];
  for (const b of trace.beats) {
    if (b.customer) texts.push(b.customer);
    if (b.sent && b.sent.text) texts.push(b.sent.text);
    for (const x of b.blocked || []) if (x.draft) texts.push(x.draft);
  }
  const en = {};
  if (ctx.translator) {
    const want = [];
    for (const t of texts) { const r = ctx.translator.lookup(t); if (r.en) en[t] = r.en; else if (r.state === 'new') want.push(t); }
    if (want.length) ctx.translator.request(want.slice(-60));
  }
  const outcome = lines.filter((l) => l.kind === 'outcome' && l.lead_id === leadId).pop() || null;
  return { file: name, ...trace, english: en, outcome: outcome ? { channel_used: outcome.channel_used || null, stopped_reason: outcome.stopped_reason || null } : null };
}

// ---------------------------------------------------------------- score now (the one write-shaped call)

async function scoreNow(ctx, body, headers) {
  if (!body || body.confirm !== SCORE_CONFIRM) return [400, { error: `Type ${SCORE_CONFIRM} to confirm.` }];
  if (!headers || headers['x-dash-confirm'] !== 'score-now') return [400, { error: 'missing confirmation header' }];
  if (!ctx.source.canEvaluate) {
    // Demo mode: nothing leaves the machine; replay the newest saved report so the flow can be shown.
    const latest = D.scoreView(evalReports(ctx, scenarioTitles(ctx.source.snapshot(), ctx))).latest;
    if (!latest) return [409, { error: 'Demo mode: no saved report to replay. Start the server without --demo to score the live run.' }];
    return [200, { ok: true, simulated: true, note: `Demo mode: nothing was sent. Showing the saved report from ${latest.source}.`, report: latest }];
  }
  if (ctx.scoreNow.busy) return [409, { error: 'A scoring request is already running.' }];
  const wait = ctx.scoreNow.lastAt + 20000 - ctx.now();
  if (wait > 0) return [429, { error: `Scored a moment ago. Try again in ${Math.ceil(wait / 1000)} s.` }];
  ctx.scoreNow.busy = true; ctx.scoreNow.lastAt = ctx.now();
  try {
    const report = await ctx.source.evaluate({});
    const r = report && report.results ? report : report && report.data && report.data.results ? report.data : report;
    ctx.scoreNow.last = r;
    try {
      const dir = path.join(ctx.root, '.runs', 'dash', 'evals');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `eval-${ctx.now()}.json`), JSON.stringify(r, null, 1));
    } catch { /* kept in memory */ }
    const titles = scenarioTitles(ctx.source.snapshot(), ctx);
    return [200, { ok: true, report: D.normReport(r, { source: 'score now', titles }) }];
  } catch (err) {
    return [502, { error: `Scoring failed: ${String(err.message || err).slice(0, 200)}`, code: err.code || null }];
  } finally { ctx.scoreNow.busy = false; }
}

// ---------------------------------------------------------------- handler (pure: no sockets)

function json(status, obj) { return { status, type: 'application/json; charset=utf-8', body: JSON.stringify(obj) }; }

function createHandler(ctx) {
  return async function handle({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
    const u = new URL(url, 'http://127.0.0.1');
    const p = u.pathname;
    const q = (k) => u.searchParams.get(k);
    try {
      if (method === 'GET' && STATIC[p]) {
        const [file, type] = STATIC[p];
        return { status: 200, type, body: fs.readFileSync(path.join(PUBLIC, file), 'utf8') };
      }
      if (method === 'GET' && p === '/favicon.ico') return { status: 204, type: 'image/x-icon', body: '' };
      if (method === 'POST' && p === '/api/score-now') {
        const [status, obj] = await scoreNow(ctx, body, headers);
        return json(status, obj);
      }
      if (method !== 'GET') return json(405, { error: 'method not allowed' });
      switch (p) {
        case '/api/health': return json(200, { ok: true, mode: ctx.source.mode });
        case '/api/header': return json(200, header(ctx));
        case '/api/score': {
          const snap = ctx.source.snapshot();
          const titles = scenarioTitles(snap, ctx);
          return json(200, { ...D.scoreView(evalReports(ctx, titles)), can_score: Boolean(ctx.source.canEvaluate), confirm_word: SCORE_CONFIRM });
        }
        case '/api/pipeline': return json(200, pipelineView(ctx));
        case '/api/feed': {
          const snap = ctx.source.snapshot();
          const limit = Math.min(150, Math.max(1, Number(q('limit')) || 60));
          const items = D.feed(snap.events, { names: leadNames(snap), limit });
          return json(200, { items: withEnglish(ctx, items, { request: 20 }), total: D.arr(snap.events).length });
        }
        case '/api/leads': return json(200, { leads: leadsList(ctx) });
        case '/api/conversation': {
          const id = q('lead');
          if (!id || !/^[\w-]{1,64}$/.test(id)) return json(400, { error: 'lead required' });
          return json(200, await conversationView(ctx, id));
        }
        case '/api/rehearsal': return json(200, { conversations: rehearsalList(ctx) });
        case '/api/rehearsal/conversation': {
          const c = rehearsalConversation(ctx, q('id'));
          return c ? json(200, c) : json(404, { error: 'conversation not found' });
        }
        case '/api/trace': {
          const file = q('file'); const lead = q('lead');
          if (!file || !lead) return json(200, { files: traceFiles(ctx) });
          if (!/^gc-agent-[\w.-]+\.jsonl$/.test(file) || !/^[\w-]{1,64}$/.test(lead)) return json(400, { error: 'bad file or lead' });
          const t = await traceView(ctx, file, lead);
          return t ? json(200, t) : json(404, { error: 'log not found' });
        }
        case '/api/evidence': return json(200, evidence(ctx));
        case '/api/budget': return json(200, budget(ctx));
        default: return json(404, { error: 'not found' });
      }
    } catch (err) {
      return json(500, { error: String(err && err.message || err).slice(0, 200) });
    }
  };
}

// ---------------------------------------------------------------- process wiring

function buildEnv(root) {
  return { ...loadEnvFile(path.join(root, '.env')), ...process.env };
}

function createServer(handle, { port }) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  return http.createServer((req, res) => {
    const send = (r) => {
      res.writeHead(r.status, { 'content-type': r.type, ...SECURITY_HEADERS });
      res.end(r.body);
    };
    // DNS-rebinding and cross-site guard: only our own origin may talk to us.
    if (!allowedHosts.has(String(req.headers.host || ''))) return send(json(421, { error: 'unexpected host' }));
    if (req.method !== 'GET' && req.headers.origin && !allowedHosts.has(String(req.headers.origin).replace(/^https?:\/\//, ''))) return send(json(403, { error: 'cross-origin request refused' }));
    if (req.method === 'POST') {
      if (!/^application\/json/.test(String(req.headers['content-type'] || ''))) return send(json(415, { error: 'JSON required' }));
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', async () => {
        let body = null;
        try { body = JSON.parse(raw || '{}'); } catch { return send(json(400, { error: 'bad JSON' })); }
        send(await handle({ method: 'POST', url: req.url, headers: req.headers, body }));
      });
      return undefined;
    }
    handle({ method: req.method, url: req.url, headers: req.headers }).then(send, () => send(json(500, { error: 'internal error' })));
    return undefined;
  });
}

function main(argv = process.argv.slice(2)) {
  const demo = argv.includes('--demo');
  const root = ROOT;
  const env = buildEnv(root);
  const port = Number(env.DASH_PORT) || 4800;
  const { createSandbox, DEFAULT_BASE_URL } = require('./sandbox');
  const { createLiveSource, createDemoSource } = require('./sources');
  const { createTranslator, defaultLlmFactory } = require('./translate');
  let source;
  if (demo) source = createDemoSource({ root });
  else {
    if (!env.GC_API_KEY) console.warn('[dash] GC_API_KEY is empty: the sandbox will answer 401. Use --demo for fixtures.');
    const sandbox = createSandbox({ baseUrl: env.GC_API_BASE_URL || DEFAULT_BASE_URL, apiKey: env.GC_API_KEY || '' });
    source = createLiveSource({ sandbox, log: (m) => console.log(`[dash] ${m}`) });
  }
  const translateOn = String(env.DASH_TRANSLATE || 'on').toLowerCase() !== 'off';
  const translator = createTranslator({ llmFactory: defaultLlmFactory(env, root), file: path.join(root, '.runs', 'dash', 'translations.json'),
    enabled: translateOn, cap: 300 });
  const ctx = createContext({ root, source, translator, env });
  const server = createServer(createHandler(ctx), { port });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[dash] mission control on http://127.0.0.1:${port}  mode=${demo ? 'demo (fixtures only)' : 'live (GET only)'}  translation=${translateOn ? 'on' : 'off'}`);
  });
  source.start();
  const stop = () => { source.stop(); server.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return server;
}

if (require.main === module) main();

module.exports = { createContext, createHandler, createServer, main, SCORE_CONFIRM, header, pipelineView, evidence, budget };
