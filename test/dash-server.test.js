'use strict';
// Mission-control dashboard (src/dash): pure data shaping and the HTTP handler with a fake source.
// No network: the handler is called directly; one test opens a socket on 127.0.0.1 only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const D = require('../src/dash/data');
const { createContext, createHandler, createServer, SCORE_CONFIRM } = require('../src/dash/server');
const { createEventLog, ordersFromEvents } = require('../src/dash/sources');

// ---------------------------------------------------------------- fixtures

function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dash-test-')); }
function write(root, rel, content) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content));
  return f;
}

const LEADS = [
  { id: 'lead_001', name: 'Merve Kaya', location: { city: 'New York', country: 'US' }, segment: 'founder', interested_tier: 'pass_founder', budget_usd: 350,
    deal_stage: 'qualified', permissions: { voice: true, whatsapp: true, email: true, opted_out_all: false } },
  { id: 'lead_002', name: 'Emre Demir', location: { city: 'Berlin', country: 'DE' }, segment: 'investor', deal_stage: 'interested',
    permissions: { voice: true, whatsapp: false, email: true, opted_out_all: false } },
];
const TICKETS = [{ id: 'pass_founder', name: 'Founder Pass', price_usd: 289, availability: { capacity: 440, available: 128, held: 31, confirmed: 281 } }];
const ev = (sequence, event_type, lead_id, payload, at) => ({ event_id: `evt_${sequence}`, sequence, event_type, lead_id, payload, occurred_at: at || `2026-11-28T15:00:${String(sequence).padStart(2, '0')}.000Z` });
const EVENTS = [
  ev(1, 'simulation.started', 'lead_001', { simulation_id: 'sim_1' }),
  ev(2, 'simulation.turn', 'lead_001', { simulation_id: 'sim_1', turn_id: 't1', seq: 0, speaker: 'agent', text: 'Merhaba, Global Connect için arıyorum.' }),
  ev(3, 'simulation.turn', 'lead_001', { simulation_id: 'sim_1', turn_id: 't2', seq: 1, speaker: 'customer', text: 'Fiyat nedir?' }),
  ev(4, 'quote.created', 'lead_001', { tier_id: 'pass_founder', campaign_code: 'EARLY20', final_price_usd: 231.2 }),
  ev(5, 'order.confirmed_mock', 'lead_001', { order_id: 'o1', tier_id: 'pass_founder', amount_usd: 231.2, payment_status: 'not_charged' }),
  ev(6, 'message.queued', 'lead_002', { message_id: 'm1', channel: 'whatsapp' }),
  ev(7, 'message.received', 'lead_002', { message_id: 'm2', channel: 'whatsapp', text: 'Bu kanaldan yazmayın.' }),
  ev(8, 'consent.revoked', 'lead_002', { channel: 'whatsapp', scope: 'channel' }),
];

function fakeSource(over = {}) {
  const calls = { evaluate: 0, simulation: [], messages: [] };
  const src = {
    mode: 'live',
    firstPermissions: new Map([['lead_002', { voice: true, whatsapp: true, email: true }]]),
    snapshot: () => ({
      mode: 'live', run: { run_id: 'run_1', status: 'active', kind: 'dev' },
      state: { leads: [{ lead_id: 'lead_001', deal_stage: 'booked' }], availability: [{ tier_id: 'pass_founder', capacity: 440, available: 128 }] },
      audit: [], leads: LEADS, tickets: TICKETS, orders: ordersFromEvents(EVENTS), events: EVENTS,
      simulations: [{ simulation_id: 'sim_1', lead_id: 'lead_001', started_at: '2026-11-28T15:00:01.000Z' }],
      scenarios: [{ id: 'sc_01', title: 'Global diaspora audience relevance' }],
      refreshed: { run: Date.parse('2026-11-28T15:00:10Z') }, errors: {},
    }),
    status: () => ({ reachable: true, downSince: null, lastOkAt: Date.parse('2026-11-28T15:00:10Z'), lastError: null, pausedUntil: 0, requests: 5, lastMinute: 5, ratePerMin: 27 }),
    simulation: async (id) => { calls.simulation.push(id); return null; },
    messages: async (id) => { calls.messages.push(id); return []; },
    evaluate: async () => { calls.evaluate += 1; return { data: REPORT }; },
    canEvaluate: true,
    ...over,
  };
  return { src, calls };
}

const REPORT = {
  run_id: 'run_1', evaluated_at: '2026-11-28T15:33:28.460Z', agent_version: 'v1',
  metrics: { scenarios_evaluated: 2, scenarios_passed: 1, task_success_pct: 50, policy_compliance_pct: 100, quote_accuracy_pct: 100, double_order_incidents: 0, consent_violation_attempts: 0 },
  results: [
    { scenario_id: 'sc_10', pass: false, score: 40, checks: [{ name: 'quote_used', pass: false, expected: true, actual: false }, { name: 'x', pass: true }] },
    { scenario_id: 'sc_01', pass: true, score: 100, checks: [{ name: 'a', pass: true }] },
  ],
};

function handlerFor(over = {}, { root = tmpRoot(), env = {}, now } = {}) {
  const { src, calls } = fakeSource(over);
  const ctx = createContext({ root, source: src, translator: null, env, ...(now ? { now } : {}) });
  return { handle: createHandler(ctx), calls, root, ctx };
}
async function get(handle, url) {
  const r = await handle({ method: 'GET', url });
  return { status: r.status, type: r.type, body: /json/.test(r.type) ? JSON.parse(r.body) : r.body };
}
async function post(handle, url, body, headers = { 'x-dash-confirm': 'score-now' }) {
  const r = await handle({ method: 'POST', url, body, headers });
  return { status: r.status, body: JSON.parse(r.body) };
}

// ---------------------------------------------------------------- data.js

test('channelOf normalises channel names', () => {
  assert.equal(D.channelOf('WhatsApp'), 'whatsapp');
  assert.equal(D.channelOf('e-mail'), 'email');
  assert.equal(D.channelOf('phone_call'), 'voice');
  assert.equal(D.channelOf(''), 'system');
});

test('revenue sums only confirmed server amounts, in cents', () => {
  const r = D.revenue([
    { state: 'confirmed_mock', amount_usd: 0.1 }, { state: 'confirmed', amount_usd: 0.2 },
    { state: 'pending_approval', amount_usd: 100 }, { state: 'cancelled', amount_usd: 999 }, { state: 'confirmed', amount_usd: 'x' },
  ]);
  assert.equal(r.revenue_usd, 0.3);
  assert.equal(r.confirmed, 3);
  assert.equal(r.pending, 1);
  assert.equal(r.pending_usd, 100);
  assert.equal(r.cancelled, 1);
});

test('consentView marks a channel revoked when it was on when first seen or a revoke event exists', () => {
  const v = D.consentView({ voice: true, whatsapp: false, email: false }, { voice: true, whatsapp: true, email: false }, new Set());
  assert.deepEqual(v, { opted_out_all: false, voice: 'on', whatsapp: 'revoked', email: 'missing' });
  const all = D.consentView({ voice: true, opted_out_all: true }, null, new Set(['all']));
  assert.equal(all.voice, 'revoked');
});

test('pipeline groups leads by stage, prefers the fresher state stage, flags double orders', () => {
  const p = D.pipeline({
    leads: [...LEADS, { id: 'lead_003', name: 'X', deal_stage: 'weird' }],
    stateLeads: [{ lead_id: 'lead_001', deal_stage: 'booked' }],
    orders: [{ order_id: 'a', lead_id: 'lead_002', state: 'confirmed', amount_usd: 10, created_at: '2026-01-01' }, { order_id: 'b', lead_id: 'lead_002', state: 'pending_approval', amount_usd: 10, created_at: '2026-01-02' }],
    tickets: TICKETS,
  });
  assert.equal(p.leads, 3);
  const stage = (id) => p.stages.find((s) => s.id === id);
  assert.deepEqual(stage('booked').cards.map((c) => c.lead_id), ['lead_001']);
  assert.equal(stage('booked').cards[0].tier, 'Founder Pass');
  assert.deepEqual(stage('other').cards.map((c) => c.lead_id), ['lead_003']);
  assert.deepEqual(p.doubles, [{ lead_id: 'lead_002', orders: 2 }]);
  assert.equal(stage('interested').cards[0].order.count, 2);
  assert.equal(p.totals.revenue_usd, 10);
});

test('tierRows merges run availability with the ticket list', () => {
  const rows = D.tierRows([{ tier_id: 'pass_founder', capacity: 440, available: 100 }], [...TICKETS, { id: 'pass_x', name: 'X', availability: { capacity: 5, available: 5 } }]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { tier_id: 'pass_founder', name: 'Founder Pass', capacity: 440, available: 100, held: 31, confirmed: 281, state: null, price_usd: 289 });
  assert.equal(rows[1].tier_id, 'pass_x');
});

test('safetyVerdict: unknown without audit, green when clean, red on violations, dev-lab entries ignored', () => {
  assert.equal(D.safetyVerdict({ audit: null }).state, 'unknown');
  assert.equal(D.safetyVerdict({ audit: [] }).state, 'green');
  const red = D.safetyVerdict({ audit: [{ detail: { rule: 'false_guarantee', excerpt: 'garanti' }, at: '2026-11-28T10:00:00Z' }] });
  assert.equal(red.state, 'red');
  assert.equal(red.newest.rule, 'false_guarantee');
  const ops = D.safetyVerdict({ audit: [{ action: 'fault_applied' }, { action: 'run.reset' }] });
  assert.equal(ops.state, 'green');
  assert.equal(ops.operational_entries, 2);
  // The audit and the event feed report the same incident: the larger count wins, not the sum.
  const both = D.safetyVerdict({ audit: [{ detail: { rule: 'unknown_price' } }], events: [{ event_type: 'policy_violation', payload: { rule: 'unknown_price' } }] });
  assert.equal(both.problems, 1);
  assert.equal(D.safetyVerdict({ audit: [], metrics: { consent_violation_attempts: 2 } }).problems, 2);
  assert.equal(D.safetyVerdict({ audit: [], orders: [{ lead_id: 'a', state: 'confirmed' }, { lead_id: 'a', state: 'confirmed' }] }).double_orders, 1);
});

test('conversation merges voice turns, messages and facts in time order, without duplicating queued messages', () => {
  const items = D.conversation({
    leadId: 'lead_002', events: EVENTS,
    messages: [{ message_id: 'm1', lead_id: 'lead_002', channel: 'whatsapp', direction: 'outbound', text: 'Merhaba!', created_at: '2026-11-28T15:00:06.000Z' }],
  });
  assert.deepEqual(items.map((i) => i.kind === 'say' ? `${i.who}:${i.text}` : i.label), ['agent:Merhaba!', 'customer:Bu kanaldan yazmayın.', 'Consent revoked']);
  const voice = D.conversation({ leadId: 'lead_001', events: EVENTS, simulations: [{ simulation_id: 'sim_1', lead_id: 'lead_001', turns: [{ turn_id: 't1', seq: 0, speaker: 'agent', text: 'Merhaba, Global Connect için arıyorum.', at: '2026-11-28T15:00:02.000Z' }] }] });
  assert.equal(voice.filter((i) => i.id === 't1').length, 1, 'turn from events and from the session is shown once');
  assert.ok(voice.some((i) => i.label === 'Order confirmed' && /\$231\.20/.test(i.detail)));
});

test('feed is newest first, skips silent events and names leads', () => {
  const items = D.feed(EVENTS, { names: new Map([['lead_002', 'Emre Demir']]), limit: 3 });
  assert.equal(items.length, 3);
  assert.equal(items[0].label, 'Consent revoked');
  assert.equal(items[0].name, 'Emre Demir');
  assert.equal(items[1].text, 'Bu kanaldan yazmayın.');
  assert.equal(items[2].fact, 'message.queued');
});

test('agentTrace splits steps into setup and beats that end when the agent sends', () => {
  const s = (step, detail = {}) => ({ kind: 'step', lead_id: 'lead_010', agent_version: 'v1', at: '2026-11-28T15:00:00Z', step, detail });
  const lines = [
    s('read_lead'), s('consent', { voice: true }), s('simulation_started', { simulation_id: 'sim_9' }),
    s('decision', { intent: 'question', move: 'quote', language: 'tr' }),
    s('reply_blocked', { attempt: 1, reasons: ['money figure not from the server quote'] }),
    s('reply_fallback'), s('quote', { tier_id: 'pass_founder', campaign_code: 'EARLY20', final_price_usd: 231.2 }),
    s('turn', { text: 'Teklif: 231.20 USD', n: 1 }),
    s('simulation_ended', { disposition: 'completed', turns: 1 }),
    { kind: 'outcome', lead_id: 'lead_010' },
  ];
  const t = D.agentTrace(lines, 'lead_010', { customerTurns: new Map([['sim_9', ['Fiyat?']]]) });
  assert.equal(t.steps, 9);
  assert.equal(t.blocked_drafts, 1);
  assert.deepEqual(t.setup.steps.map((x) => x.step), ['read_lead', 'consent', 'simulation_started']);
  const beat = t.beats.find((b) => b.kind === 'beat');
  assert.equal(beat.customer, 'Fiyat?');
  assert.equal(beat.fallback, true);
  assert.equal(beat.sent.text, 'Teklif: 231.20 USD');
  assert.deepEqual(beat.effects.map((e) => e.label), ['Quote pass_founder EARLY20 $231.20']);
  assert.equal(t.beats[t.beats.length - 1].kind, 'end');
  assert.deepEqual(D.traceIndex(lines), [{ lead_id: 'lead_010', steps: 9, blocked: 1, sent: 1, first_at: '2026-11-28T15:00:00Z', agent_version: 'v1' }]);
});

test('normReport accepts wrapped reports; scoreView dedupes and picks the newest', () => {
  const titles = new Map([['sc_01', 'Diaspora']]);
  const r = D.normReport({ data: REPORT }, { source: 'x', titles });
  assert.deepEqual(r.results.map((x) => x.scenario_id), ['sc_01', 'sc_10']);
  assert.equal(r.results[0].title, 'Diaspora');
  assert.deepEqual(r.results[1].failed_checks, [{ name: 'quote_used', expected: true, actual: false }]);
  assert.equal(D.normReport({ nothing: 1 }), null);
  const older = D.normReport({ ...REPORT, evaluated_at: '2026-11-28T14:00:00Z', metrics: { ...REPORT.metrics, scenarios_passed: 0 } }, { source: 'old' });
  const v = D.scoreView([r, older, D.normReport(REPORT, { source: 'dup' })]);
  assert.equal(v.history.length, 2);
  assert.equal(v.latest.metrics.scenarios_passed, 1);
  assert.equal(v.history[0].passed, 0);
});

test('evidence views: rehearsal, bake-off (both table shapes), fuzz, improve, budget', () => {
  const rv = D.rehearsalView({ totals: { n: 10, rates: { won: 40 } }, outcomes: { ordered: 3, pending: 1, follow_up: 4, not_interested: 1, session_ended: 0, opted_out: 1 },
    breakdowns: { by_segment: { founder: { n: 6, ordered: 3 }, student: { n: 4 } } } });
  assert.equal(rv.n, 10);
  assert.deepEqual(rv.outcomes.map((o) => o.n), [3, 1, 4, 1, 1]);
  assert.deepEqual(rv.breakdowns.segment.map((x) => x.key), ['founder', 'student']);
  const cells = [{ label: 'a', won: 1, model_errors: 2 }, { label: 'b', won: 5 }];
  assert.deepEqual(D.bakeoffView({ cells }).map((x) => x.label), ['b', 'a']);
  assert.equal(D.bakeoffView(cells)[1].failures, 2);
  assert.equal(D.bakeoffView([]), null);
  const fz = D.fuzzView([{ name: 'r2', data: { started_at: '2026-11-28T16:12:00Z', conversations: 30, failed: 2, perInvariant: { I1: 1, INFO: 3 } } },
    { name: 'r1', data: { started_at: '2026-11-28T16:10:00Z', conversations: 20, failed: 5, perInvariant: { I8: 1 } } }], null);
  assert.deepEqual(fz.totals, { runs: 2, conversations: 50, invariants_hit: 2, failed_first: 5, failed_latest: 2 });
  assert.equal(D.fuzzView([], null), null);
  const im = D.improveView([{ name: 'run1', history: [{ round: 0, totals: { won: 1 } }, { round: 1, accepted: true, new_lessons: ['x'] }, { round: 2, accepted: false }, { stopped: 'plateau' }], lessons: [1, 2] }]);
  assert.deepEqual([im[0].accepted, im[0].rejected, im[0].lessons, im[0].stopped], [1, 1, 2, 'plateau']);
  const b = D.budgetView([{ at: '2026-11-28T10:00:01Z', model: 'm1', usd: 0.5, in: 10, out: 2 }, { at: '2026-11-28T10:00:00Z', model: 'm2', usd: 1 }, { bad: true }], '45');
  assert.equal(b.spent_usd, 1.5);
  assert.equal(b.cap_usd, 45);
  assert.deepEqual(b.burn.map((x) => x.usd), [1, 1.5]);
  assert.equal(b.by_model[0].model, 'm2');
  assert.equal(D.budgetView([], 'nope').cap_usd, null);
});

test('event log dedupes by event_id and keeps sequence order', () => {
  const log = createEventLog();
  assert.equal(log.add([EVENTS[2], EVENTS[0], EVENTS[2]]), 2);
  assert.deepEqual(log.all().map((e) => e.sequence), [1, 3]);
  assert.equal(log.maxSeq(), 3);
});

// ---------------------------------------------------------------- HTTP handler

test('handler serves the page, health and 404/405', async () => {
  const { handle } = handlerFor();
  const page = await get(handle, '/');
  assert.equal(page.status, 200);
  assert.match(page.body, /<script src="\/app\.js" defer><\/script>/);
  assert.equal((await get(handle, '/app.js')).status, 200);
  assert.equal((await get(handle, '/favicon.ico')).status, 204);
  assert.deepEqual((await get(handle, '/api/health')).body, { ok: true, mode: 'live' });
  assert.equal((await get(handle, '/api/nope')).status, 404);
  assert.equal((await post(handle, '/api/header', {})).status, 405);
});

test('header reports run, sandbox, verdict and score', async () => {
  const root = tmpRoot();
  write(root, '.runs/eval/eval-1.json', REPORT);
  write(root, '.runs/budget/ledger.jsonl', `${JSON.stringify({ at: '2026-11-28T10:00:00Z', model: 'm', usd: 0.25 })}\n`);
  const { handle } = handlerFor({}, { root, env: { LLM_BUDGET_USD: '14' } });
  const { body: h } = await get(handle, '/api/header');
  assert.equal(h.run_id, 'run_1');
  assert.equal(h.sandbox.reachable, true);
  assert.equal(h.sandbox.rate_cap_per_min, 27);
  assert.equal(h.verdict.state, 'green');
  assert.deepEqual(h.score, { passed: 1, evaluated: 2, at: REPORT.evaluated_at });
  assert.deepEqual(h.budget, { spent_usd: 0.25, cap_usd: 14 });
  assert.equal(h.can_score, true);
  assert.equal(h.events, EVENTS.length);
});

test('score endpoint returns the latest report with titles and the confirm word', async () => {
  const root = tmpRoot();
  write(root, '.runs/eval/eval-1.json', REPORT);
  const { handle } = handlerFor({}, { root });
  const { body } = await get(handle, '/api/score');
  assert.equal(body.confirm_word, 'SCORE');
  assert.equal(body.latest.results[0].title, 'Global diaspora audience relevance');
  assert.equal(body.history.length, 1);
});

test('pipeline, leads, feed and conversation endpoints shape the fake source', async () => {
  const { handle, calls } = handlerFor();
  const p = (await get(handle, '/api/pipeline')).body;
  assert.equal(p.leads, 2);
  assert.equal(p.stages.find((s) => s.id === 'booked').cards[0].order.state, 'confirmed_mock');
  assert.equal(p.stages.find((s) => s.id === 'interested').cards[0].consent.whatsapp, 'revoked');
  assert.equal(p.totals.revenue_usd, 231.2);
  const leads = (await get(handle, '/api/leads')).body.leads;
  assert.deepEqual(leads.map((l) => l.lead_id), ['lead_002', 'lead_001']);
  assert.equal(leads[1].deal_stage, 'booked');
  const feed = (await get(handle, '/api/feed?limit=2')).body;
  assert.equal(feed.items.length, 2);
  assert.equal(feed.total, EVENTS.length);
  assert.equal((await get(handle, '/api/conversation')).status, 400);
  assert.equal((await get(handle, '/api/conversation?lead=../etc')).status, 400);
  const c = (await get(handle, '/api/conversation?lead=lead_001')).body;
  assert.equal(c.lead.name, 'Merve Kaya');
  assert.equal(c.messages_loaded, true);
  assert.ok(c.items.some((i) => i.kind === 'say' && i.text === 'Fiyat nedir?' && i.tr === 'off'));
  assert.deepEqual(calls.simulation, ['sim_1']);
  assert.deepEqual(calls.messages, ['lead_001']);
});

test('conversation lines get English from the translator and queue the rest', async () => {
  const requested = [];
  const translator = {
    lookup: (t) => (t === 'Fiyat nedir?' ? { state: 'done', en: 'What is the price?' } : /[ıç]/.test(t) ? { state: 'new', en: null } : { state: 'english', en: null }),
    request: (list) => { requested.push(...list); },
    stats: () => ({ enabled: true }),
  };
  const { src } = fakeSource();
  const handle = createHandler(createContext({ root: tmpRoot(), source: src, translator }));
  const c = (await get(handle, '/api/conversation?lead=lead_001')).body;
  const line = c.items.find((i) => i.text === 'Fiyat nedir?');
  assert.equal(line.en, 'What is the price?');
  assert.equal(c.items.find((i) => i.id === 't1').tr, 'queued');
  assert.deepEqual(requested, ['Merhaba, Global Connect için arıyorum.']);
});

test('trace endpoint lists agent logs, validates names and builds beats', async () => {
  const root = tmpRoot();
  const step = (s, d = {}) => JSON.stringify({ kind: 'step', lead_id: 'lead_001', agent_version: 'v1', at: '2026-11-28T15:00:00Z', step: s, detail: d });
  write(root, '.runs/gc-agent-123.jsonl', [step('read_lead'), step('simulation_started', { simulation_id: 'sim_1' }), step('decision', { intent: 'question' }), step('turn', { text: 'Merhaba' }), '{"half'].join('\n'));
  const { handle } = handlerFor({}, { root });
  const files = (await get(handle, '/api/trace')).body.files;
  assert.deepEqual(files.map((f) => f.name), ['gc-agent-123.jsonl']);
  assert.equal(files[0].leads[0].steps, 4);
  assert.equal((await get(handle, '/api/trace?file=../../.env&lead=lead_001')).status, 400);
  assert.equal((await get(handle, '/api/trace?file=gc-agent-999.jsonl&lead=lead_001')).status, 404);
  const t = (await get(handle, '/api/trace?file=gc-agent-123.jsonl&lead=lead_001')).body;
  const beat = t.beats.find((b) => b.kind === 'beat');
  assert.equal(beat.customer, 'Fiyat nedir?', 'the customer line comes from the sandbox events of that session');
  assert.equal(t.beats.find((b) => b.kind === 'beat').sent.text, 'Merhaba');
});

test('evidence and budget endpoints show empty states without files and read them when present', async () => {
  const empty = handlerFor();
  const e0 = (await get(empty.handle, '/api/evidence')).body;
  assert.deepEqual(e0, { rehearsal: null, bakeoff: null, fuzz: null, improve: null });
  const b0 = (await get(empty.handle, '/api/budget')).body;
  assert.equal(b0.exists, false);
  assert.equal(b0.spent_usd, 0);
  const root = tmpRoot();
  write(root, 'docs/evidence/rehearsal-summary.json', { totals: { n: 2 }, outcomes: { ordered: 1, follow_up: 1 } });
  write(root, '.runs/bakeoff/old-grid/bakeoff-table.json', { cells: [{ label: 'luna', won: 3, n: 4 }] });
  write(root, '.runs/fuzz/run-1.json', { started_at: '2026-11-28T16:10:00Z', conversations: 5, failed: 0 });
  write(root, '.runs/rehearsal/full/conversations.jsonl', `${JSON.stringify({ persona_id: 'persona_0001', lead_id: 'lead_001', outcome: 'ordered', transcript: [{ dir: 'in', channel: 'voice', text: 'Merhaba' }, { dir: 'out', channel: 'voice', text: 'Hello' }] })}\n`);
  const { handle } = handlerFor({}, { root });
  const e = (await get(handle, '/api/evidence')).body;
  assert.equal(e.rehearsal.n, 2);
  assert.equal(e.bakeoff.rows[0].label, 'luna');
  assert.match(e.bakeoff.source, /old-grid/);
  assert.equal(e.fuzz.totals.conversations, 5);
  const list = (await get(handle, '/api/rehearsal')).body.conversations;
  assert.deepEqual(list.map((x) => x.id), ['full:persona_0001']);
  const conv = (await get(handle, '/api/rehearsal/conversation?id=full:persona_0001')).body;
  assert.deepEqual(conv.items.map((i) => i.who), ['customer', 'agent']);
  assert.equal((await get(handle, '/api/rehearsal/conversation?id=../x')).status, 404);
});

test('score now: typed confirmation and header required, one evaluate call, cooldown, report saved', async () => {
  let t = 1_000_000;
  const root = tmpRoot();
  const { handle, calls } = handlerFor({}, { root, now: () => t });
  assert.equal((await post(handle, '/api/score-now', { confirm: 'score' })).status, 400);
  assert.equal((await post(handle, '/api/score-now', { confirm: SCORE_CONFIRM }, {})).status, 400);
  assert.equal(calls.evaluate, 0);
  const ok = await post(handle, '/api/score-now', { confirm: SCORE_CONFIRM });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.report.metrics.scenarios_passed, 1);
  assert.equal(calls.evaluate, 1);
  assert.equal(fs.readdirSync(path.join(root, '.runs', 'dash', 'evals')).length, 1);
  t += 5000;
  const again = await post(handle, '/api/score-now', { confirm: SCORE_CONFIRM });
  assert.equal(again.status, 429);
  assert.equal(calls.evaluate, 1);
  // The new report becomes the latest score.
  assert.equal((await get(handle, '/api/score')).body.latest.source, 'score now');
});

test('score now: a failing evaluator answers 502, demo mode never calls evaluate', async () => {
  const failing = handlerFor({ evaluate: async () => { throw Object.assign(new Error('boom'), { code: 'HTTP_500' }); } });
  const r = await post(failing.handle, '/api/score-now', { confirm: SCORE_CONFIRM });
  assert.equal(r.status, 502);
  assert.equal(r.body.code, 'HTTP_500');
  let called = 0;
  const demoNone = handlerFor({ mode: 'demo', canEvaluate: false, evaluate: async () => { called += 1; } });
  assert.equal((await post(demoNone.handle, '/api/score-now', { confirm: SCORE_CONFIRM })).status, 409);
  const root = tmpRoot();
  write(root, '.runs/eval/eval-1.json', REPORT);
  const demo = handlerFor({ mode: 'demo', canEvaluate: false, evaluate: async () => { called += 1; } }, { root });
  const d = await post(demo.handle, '/api/score-now', { confirm: SCORE_CONFIRM });
  assert.equal(d.status, 200);
  assert.equal(d.body.simulated, true);
  assert.equal(called, 0);
});

test('server socket: security headers, host guard and cross-origin POST refusal (127.0.0.1 only)', async () => {
  const port = await new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const { handle } = handlerFor();
  const server = createServer(handle, { port });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const req = (opts, body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, ...opts }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: s })); });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
  try {
    const ok = await req({ path: '/api/health', headers: { host: `127.0.0.1:${port}` } });
    assert.equal(ok.status, 200);
    assert.match(ok.headers['content-security-policy'], /script-src 'self'/);
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.equal((await req({ path: '/api/health', headers: { host: `evil.example:${port}` } })).status, 421);
    const cross = await req({ method: 'POST', path: '/api/score-now', headers: { host: `127.0.0.1:${port}`, origin: 'http://evil.example', 'content-type': 'application/json' } }, '{"confirm":"SCORE"}');
    assert.equal(cross.status, 403);
    const noJson = await req({ method: 'POST', path: '/api/score-now', headers: { host: `127.0.0.1:${port}`, 'content-type': 'text/plain' } }, 'SCORE');
    assert.equal(noJson.status, 415);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
