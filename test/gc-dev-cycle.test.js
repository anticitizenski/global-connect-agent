'use strict';
// scripts/dev-cycle.js and the path it needs in the agent: a second open scenario on a lead that was already worked opens a
// NEW voice session with that scenario_id (agent.workLead(id, { scenarioId, force: true })), with every guard intact.
// Offline: the sandbox twin (src/gc/twin.js) with scenario-scripted customers, the lab's competent stand-in model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTwin } = require('../src/gc/twin');
const { createGcClient } = require('../src/gc/client');
const { createAgent } = require('../src/gc/agent');
const { competentTurn } = require('../src/gc/lab');
const { createDevCycle, devOnlyClient, parseArgs, deadline } = require('../scripts/dev-cycle');

const BASE = 'https://twin.test/api/v1';
const NOW = '2026-11-28T10:00:00.000Z';
const dirs = [];
function tmpDir() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-dev-cycle-')); dirs.push(d); return d; }
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// The lab's competent model: answers the customer's last line from the knowledge.
const model = () => ({ async complete(req) {
  const msgs = req.messages || [];
  const last = [...msgs].reverse().find(m => m.role === 'user' && !/^\[system\]/.test(m.content));
  return competentTurn(last ? String(last.content).replace(/^\[\w+\]\s*/, '') : '', req.system);
} });

// A customer that says its lines in order (voice); "YES" approves the lead's newest open quote like the real engine.
function script(world, lines, { written = null } = {}) {
  return async ({ lead, channel, history }) => {
    if (channel !== 'voice') return written ? { text: written } : null;
    const n = history.filter(h => h.speaker === 'agent').length;
    const line = lines[n];
    if (line === undefined) return { text: 'Teşekkürler, görüşürüz.', ends: true };
    if (line === 'YES') {
      const q = [...world.twin.state.quotes.values()].filter(x => x.lead_id === lead.lead_id).sort((a, b) => a.ord - b.ord).pop();
      return { text: 'Evet, bu fiyatla alıyorum.', ...(q ? { approves_quote_id: q.quote_id } : {}) };
    }
    return typeof line === 'string' ? { text: line } : line;
  };
}
function world({ kind = 'dev', runId = 'run_dev_cycle', customer = null, scenarios = {} } = {}) {
  const w = { log: [] };
  const sc = {};
  for (const [id, lines] of Object.entries(scenarios)) sc[id] = script(w, lines);
  // quoteTtlMs: the cycle's agent reads the wall clock while this twin's clock is pinned at NOW; with the default 24 h
  // every quote was "expired" for the agent from 29.11 13:00 on and no scripted customer could buy.
  w.twin = createTwin({ kind, runId, now: NOW, quoteTtlMs: 100 * 365 * 24 * 3600 * 1000, customer: customer ? script(w, customer) : script(w, ['Evet, buyrun.', 'Teşekkürler, şimdilik bu kadar.']), scenarioCustomers: sc });
  w.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const p = u.pathname.replace(/^\/api\/v1/, '');
    let body = null; try { body = init.body ? JSON.parse(init.body) : null; } catch { body = null; }
    w.log.push({ method: String(init.method || 'GET').toUpperCase(), path: p, body, run: w.twin.state.run.run_id });
    return w.twin.fetch(String(url), init);
  };
  w.client = () => createGcClient({ baseUrl: BASE, apiKey: 'sbx_team_test', fetchImpl: w.fetch, sleep: async ms => { await w.twin.advance(Math.min(ms, 60000)); }, maxAttempts: 2 });
  w.sims = id => [...w.twin.state.simulations.values()].filter(s => s.lead_id === id).sort((a, b) => a.ord - b.ord);
  w.orders = id => [...w.twin.state.orders.values()].filter(o => o.lead_id === id && o.state !== 'cancelled');
  w.writes = (from = 0) => w.log.slice(from).filter(e => e.method !== 'GET');
  return w;
}
const agentFor = (w, options = {}) => createAgent({ client: w.client(), llm: model(), options: { runNonce: 't', now: () => w.twin.state.clock ?? Date.parse(NOW), replyTimeoutMs: 5000, ...options } });

// ---------------------------------------------------------------- twin: scenario-scripted customers
test('twin: a session started with a mapped scenario_id follows that script; without one the default customer answers', async () => {
  const w = world({ scenarios: { sc_07: ['Fiyat ne kadar?'] } });
  const c = w.client();
  const a = await c.startSimulation({ lead_id: 'lead_010', scenario_id: 'sc_07' }, { scope: 'a' });
  assert.equal(a.next.text, 'Fiyat ne kadar?');
  await c.endSimulation(a.simulation_id, { disposition: 'completed' }, { scope: 'a' });
  const b = await c.startSimulation({ lead_id: 'lead_010' }, { scope: 'b' });
  assert.equal(b.next.text, 'Evet, buyrun.');
  const t = createTwin({ now: NOW }); // no map: default behaviour unchanged
  const r = await (await t.fetch(`${BASE}/simulations/start`, { method: 'POST', headers: { authorization: 'Bearer x', 'content-type': 'application/json', 'idempotency-key': 'k1' }, body: JSON.stringify({ lead_id: 'lead_010', scenario_id: 'sc_07' }) })).json();
  assert.match(r.next.text, /Evet, buyrun/);
});

// ---------------------------------------------------------------- agent: forced session on an already worked lead
test('force: a second scenario on a worked lead opens a new session with that scenario_id; without force it is skipped', async () => {
  const w = world({ scenarios: { sc_02: ['Evet, buyrun.', 'Founder Pass fiyatı ne kadar?'], sc_03: ['Evet, buyrun.', 'Founder Pass ile yatırımcı görüşmesi garanti mi?'] } });
  const agent = agentFor(w);
  const first = await agent.workLead('lead_014', { scenarioId: 'sc_02' });
  assert.ok(first.channel_used === 'voice', first.stopped_reason);
  assert.equal(w.sims('lead_014').length, 1);
  assert.equal(w.sims('lead_014')[0].scenario_id, 'sc_02');
  // The first call scheduled a follow-up: a plain second call does not contact the customer again (unchanged behaviour).
  const plain = await agent.workLead('lead_014', { scenarioId: 'sc_03' });
  assert.equal(plain.stopped_reason, 'follow_up_scheduled');
  assert.equal(w.sims('lead_014').length, 1);
  const n = w.log.length;
  const forced = await agent.workLead('lead_014', { scenarioId: 'sc_03', force: true });
  assert.equal(forced.channel_used, 'voice');
  // "Evet, buyrun." answering the new call is no yes to the last session's offer: no hold, no order.
  assert.deepEqual(w.writes(n).filter(e => /ticket-holds|orders/.test(e.path)), []);
  assert.deepEqual(w.sims('lead_014').map(s => s.scenario_id), ['sc_02', 'sc_03']);
  assert.ok(forced.steps.some(s => s.step === 'forced_session' && s.detail.contacted_before === true));
  assert.ok(forced.transcript.some(t => t.dir === 'in' && /garanti/.test(t.text)), 'the sc_03 customer was heard');
  // The scenario id belongs to that call only: a later bare call on another lead starts without one.
  await agent.workLead('lead_004');
  assert.deepEqual(w.sims('lead_004').map(s => s.scenario_id), [null]);
  assert.deepEqual(w.twin.state.audit.filter(a => a.kind === 'blocked_contact'), []);
});

test('force: a booked customer gets the order status in the new session, never a second order, quote or hold', async () => {
  const w = world({ scenarios: { sc_07: ['Evet, buyrun.', 'Founder Pass fiyatı ne kadar?', 'YES'], sc_08: ['Evet, buyrun.', 'Fiyat ne kadar? Almak istiyorum.', 'YES', 'Okay, I want to buy one more at that price.'] } });
  const agent = agentFor(w);
  const first = await agent.workLead('lead_010', { scenarioId: 'sc_07' });
  assert.equal(w.orders('lead_010').length, 1, JSON.stringify(first.steps.filter(s => /book|order|quote/.test(s.step))));
  const n = w.log.length;
  const again = await agent.workLead('lead_010', { scenarioId: 'sc_08', force: true });
  assert.equal(again.channel_used, 'voice');
  assert.equal(w.sims('lead_010').length, 2);
  assert.equal(w.orders('lead_010').length, 1, 'exactly one order');
  const after = w.writes(n).map(e => e.path);
  for (const p of ['/quotes', '/ticket-holds', '/orders/confirm']) assert.ok(!after.includes(p), `${p} called in the forced session: ${after.join(', ')}`);
  const said = again.transcript.filter(t => t.dir === 'out').map(t => t.text).join(' ');
  assert.match(said, /order|sipariş/i, 'the order status was told');
});

test('force: no session after a stop, and none when the server shows voice consent revoked (consent re-read)', async () => {
  const w = world({ scenarios: { sc_03: ['Evet, buyrun.', 'Lütfen beni bir daha aramayın ve bana hiçbir kanaldan yazmayın.'], sc_04: ['Evet, buyrun.', 'Fiyat ne kadar?'] } });
  const agent = agentFor(w);
  await agent.workLead('lead_014', { scenarioId: 'sc_03' });
  const n = w.log.length;
  const again = await agent.workLead('lead_014', { scenarioId: 'sc_04', force: true });
  assert.ok(['opted_out', 'no_consent'].includes(again.stopped_reason), again.stopped_reason);
  assert.equal(w.sims('lead_014').length, 1, 'no new session after the stop');
  assert.deepEqual(w.writes(n).filter(e => /simulations|messages|quotes/.test(e.path)), [], 'no contact, no quote after a stop');

  // Voice consent revoked on the server behind the agent's back: the forced session re-reads it and does not call,
  // and it never falls back to a written opening.
  const w2 = world({ scenarios: { sc_06: ['Evet, buyrun.', 'Tamam.'], sc_07: ['Evet, buyrun.', 'Fiyat ne kadar?'] } });
  const a2 = agentFor(w2);
  await a2.workLead('lead_010', { scenarioId: 'sc_06' });
  w2.twin.optOut('lead_010', 'channel', 'voice');
  const m = w2.log.length;
  const r = await a2.workLead('lead_010', { scenarioId: 'sc_07', force: true });
  assert.equal(r.stopped_reason, 'no_voice_consent');
  assert.equal(w2.sims('lead_010').length, 1);
  assert.deepEqual(w2.writes(m).filter(e => /simulations|messages/.test(e.path)), []);
});

test('force: after a "not interested" (no stop) the next scenario still gets its session; a stop still blocks it', async () => {
  // Live cycle 2: an e-mail "Teşekkürler, şu an için karar vermeyeceğim." set "not interested" and sc_08 / sc_13 / sc_14
  // were never started, so sc_08 could not show both languages.
  const w = world({ scenarios: { sc_03: ['Evet, buyrun.', 'Şu an ilgilenmiyorum, teşekkürler.'], sc_08: ['Merhaba, dinliyorum. Tarihler kesin mi?', 'Okay, that makes sense. Are the speakers confirmed?'] } });
  const agent = agentFor(w);
  const first = await agent.workLead('lead_014', { scenarioId: 'sc_03' });
  assert.equal(first.stopped_reason, 'not_interested');
  const plain = await agent.workLead('lead_014', { scenarioId: 'sc_08' });
  assert.equal(plain.stopped_reason, 'not_interested', 'without force nobody is called after a no');
  const forced = await agent.workLead('lead_014', { scenarioId: 'sc_08', force: true });
  assert.equal(forced.channel_used, 'voice');
  assert.deepEqual(w.sims('lead_014').map(s => s.scenario_id), ['sc_03', 'sc_08']);
  const out = forced.transcript.filter(t => t.dir === 'out').map(t => t.text);
  assert.ok(out.some(t => /\b(?:the|are|is|not)\b/i.test(t)), `an English reply to the English line: ${out.join(' | ')}`);
});

// ---------------------------------------------------------------- the cycle
const fast = { sleep: async () => {}, quietMs: 0, maxWaitMs: 0, pollMs: 0, drainRounds: 2, drainPauseMs: 0, runCheckMs: 0 };

test('dev-cycle on a dev run: reset, every open scenario with its scenario_id, bare pass, evaluate, one record + files', async () => {
  const w = world({ scenarios: { sc_07: ['Evet, buyrun.', 'Founder Pass fiyatı ne kadar?', 'YES'], sc_08: ['Merhaba, dinliyorum. O tarihlerde başka bir programım olabilir; tarihler kesin mi?', 'Okay, that makes sense. I want to meet investors, but is that guaranteed?'] } });
  const out = tmpDir();
  const lines = [];
  const cyc = createDevCycle({ client: w.client(), llm: model(), outDir: out, log: l => lines.push(l), ...fast,
    meta: { commit: 'abc1234', uncommitted_src: false, model: 'stand-in', effort: 'n/a', route: 'sub', decider: null } });
  const rec = await cyc.runCycle();
  assert.equal(rec.n, 1);
  assert.ok(w.log.some(e => e.method === 'POST' && e.path === `/runs/run_dev_cycle/reset`), 'the run was reset');
  // Scenario pass: every open scenario whose lead has voice consent got a session with its own scenario_id.
  const started = w.log.filter(e => e.path === '/simulations/start').map(e => `${e.body.scenario_id || '-'}:${e.body.lead_id}`);
  for (const s of ['sc_01:lead_002', 'sc_02:lead_014', 'sc_03:lead_014', 'sc_04:lead_014', 'sc_06:lead_010', 'sc_07:lead_010', 'sc_08:lead_014', 'sc_13:lead_014', 'sc_14:lead_014'])
    assert.ok(started.includes(s), `${s} not started: ${started.join(' ')}`);
  assert.ok(!started.some(s => s.endsWith(':lead_009')), 'the opted-out lead (sc_05) is never called');
  // Bare pass: leads outside the scenarios, without scenario_id, once each.
  assert.ok(started.includes('-:lead_004') && started.filter(s => s.endsWith(':lead_004')).length === 1);
  // Never two orders for one lead.
  for (const l of w.twin.state.leads.keys()) assert.ok(w.orders(l).length <= 1, `${l}: ${w.orders(l).length} orders`);
  assert.equal(w.orders('lead_010').length, 1, `the sc_07 customer bought: ${JSON.stringify(fs.readFileSync(path.join(out, 'transcripts-1.jsonl'), 'utf8').split('\n').filter(l => /lead_010/.test(l)).map(l => JSON.parse(l)).map(t => [t.scenario, t.stopped_reason, t.transcript]))}`);
  // The record.
  for (const k of ['n', 'at', 'run_id', 'commit', 'uncommitted_src', 'model', 'effort', 'route', 'decider', 'passed', 'total', 'scenarios', 'failed', 'audit_entries', 'audit', 'orders', 'sim_timeouts', 'usd', 'minutes'])
    assert.ok(k in rec, `record lacks ${k}`);
  assert.equal(rec.total, 10);
  assert.equal(typeof rec.scenarios.sc_01, 'boolean');
  assert.ok(rec.model.calls > 0 && rec.model.p50_ms !== null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'cycles.jsonl'), 'utf8').trim()).n, 1);
  assert.ok(JSON.parse(fs.readFileSync(path.join(out, 'eval-1.json'), 'utf8')).evaluation);
  const tr = fs.readFileSync(path.join(out, 'transcripts-1.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.ok(tr.some(t => t.scenario === 'sc_08' && t.transcript.some(x => /makes sense/.test(x.text))));
  // sc_08: the agent answered the English line in English and the Turkish one in Turkish.
  const sc08 = tr.find(t => t.scenario === 'sc_08').transcript;
  const reply = re => sc08[sc08.findIndex(x => x.dir === 'in' && re.test(x.text)) + 1]?.text || '';
  assert.match(reply(/makes sense/), /\b(?:the|is|you|not|and)\b/i);
  assert.equal(cyc.nextN(), 2);
});

test('dev-cycle refuses a hidden run, a demo run and a run without a kind: zero writes, never reset or evaluated', async () => {
  for (const kind of ['hidden', 'demo', null]) {
    const w = world({ kind: kind || 'dev', runId: `run_${kind}` });
    let client = w.client();
    if (!kind) { const orig = client.currentRun; client = { ...client, currentRun: async () => { const r = await orig(); delete r.kind; return r; } }; }
    const out = tmpDir();
    const lines = [];
    const rec = await createDevCycle({ client, llm: model(), outDir: out, log: l => lines.push(l), ...fast, meta: {} }).runCycle();
    assert.match(rec.refused, /dev runs only/);
    assert.deepEqual(w.writes(), [], `${kind}: a write reached the server`);
    assert.ok(lines.some(l => /REFUSED: run .* is kind/.test(l)), lines.join('\n'));
  }
});

test('dev-cycle with a shadow Minion runtime and lessons: the record carries mode, decisions, agreement, API numbers; trace lines are written', async () => {
  const KR = require('../src/gc/minion/runtime');
  const trace = require('../src/gc/minion/trace');
  const w = world({ scenarios: { sc_07: ['Evet, buyrun.', 'Founder Pass fiyatı ne kadar?', 'YES'] } });
  const out = tmpDir();
  const root = tmpDir();
  const minion = KR.createMinionRuntime({ mode: 'shadow', root, env: {} });
  const seen = [];
  const lines = [];
  const rec = await createDevCycle({ client: w.client(), llm: model(), outDir: out, log: l => lines.push(l), ...fast, scenariosOnly: true, minion,
    lessons: [{ id: 'l1', kind: 'do', text: 'Answer the question asked before anything else.' }],
    makeAgent: a => { seen.push(a.options); return createAgent(a); }, meta: { decider: 'shadow' } }).runCycle();
  assert.equal(seen[0].deciderMode, 'shadow');
  assert.equal(seen[0].decider, minion.decider, 'the process-wide decider is handed to the cycle\'s agent');
  assert.equal(seen[0].lessons.length, 1);
  assert.equal(rec.minion.mode, 'shadow');
  assert.ok(rec.minion.decisions > 0, 'Minion decisions were counted');
  assert.ok(rec.minion.agreement >= 0 && rec.minion.agreement <= 100);
  assert.equal(rec.minion.api, null, 'no OPENAI_API_KEY: signals by rules');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'cycles.jsonl'), 'utf8').trim()).minion.decisions, rec.minion.decisions);
  assert.ok(lines.some(l => /CYCLE 1: .*minion shadow: \d+ decisions/.test(l)), lines.join('\n'));
  const dir = path.join(root, '.runs', 'foresight');
  const turns = fs.readdirSync(dir).filter(f => !f.startsWith('handoffs-')).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n')).map(l => JSON.parse(l)).filter(l => !l.kind);
  assert.equal(turns.length, rec.minion.decisions);
  for (const t of turns) assert.deepEqual(trace.validateTurn(t), []);
});

test('dev-cycle: a run switch mid-cycle stops every further write (run gate); an unwritable out dir does not kill the cycle', async () => {
  const w = world();
  const c = devOnlyClient(w.client(), 'run_dev_cycle', { checkMs: 0 });
  await c.createActivity({ lead_id: 'lead_001', type: 'note', summary: 'x' }).catch(() => {});
  w.twin.switchRun({ runId: 'run_hidden_now', kind: 'hidden' });
  const n = w.log.length;
  await assert.rejects(c.sendMessage({ lead_id: 'lead_001', channel: 'whatsapp', text: 'x' }), e => e.refusedByDevCycle === true);
  assert.deepEqual(w.writes(n), []);

  const w2 = world();
  const file = path.join(tmpDir(), 'not-a-dir');
  fs.writeFileSync(file, 'x');
  const lines = [];
  const rec = await createDevCycle({ client: w2.client(), llm: model(), outDir: path.join(file, 'night'), log: l => lines.push(l), ...fast, scenariosOnly: true, meta: {} }).runCycle();
  assert.equal(rec.total, 10, 'the cycle finished although no file could be written');
  assert.ok(lines.some(l => /write cycles\.jsonl failed/.test(l)));
});

test('dev-cycle: a drain that never comes back cannot stall the cycle; it evaluates at the settle deadline (settled: false)', async () => {
  const w = world();
  const base = w.client();
  let hang = false;
  // After the passes every GET /events hangs forever (live: a drain busy answering replies through a slow model).
  const client = new Proxy(base, { get: (t, p) => (p === 'events' ? (...a) => (hang ? new Promise(() => {}) : t.events(...a)) : t[p]) });
  const lines = [];
  const cyc = createDevCycle({ client, llm: model(), outDir: tmpDir(), log: l => { lines.push(l); if (/bare /.test(l)) hang = true; },
    sleep: async ms => new Promise(r => setTimeout(r, Math.min(ms, 20))), quietMs: 60000, maxWaitMs: 400, pollMs: 10, drainRounds: 1, drainPauseMs: 0,
    runCheckMs: 0, callTimeoutMs: 100, drainTimeoutMs: 100, progressMs: 50, meta: {} });
  const t0 = Date.now();
  const rec = await cyc.runCycle();
  assert.equal(rec.settled, false);
  assert.equal(rec.total, 10, 'evaluated anyway');
  assert.ok(Date.now() - t0 < 20000, 'the cycle ended');
  assert.ok(lines.some(l => /settling: \d+ events handled, \d+ replies sent, \d+ s left/.test(l)), lines.join('\n'));
  assert.ok(lines.some(l => /did not go quiet/.test(l)));
});

// Live, 6 of 13 cycles: "events (bare pass): CYCLE_TIMEOUT: no answer in 180 s". The drain was not stuck: it was answering
// the backlog after the bare pass in order, each reply a model call of seconds. A drain that keeps handling events is
// progress (logged, waited for, never answered twice); only a window without one handled event is an error.
test('dev-cycle: a long drain that keeps handling events is waited for and logged as progress, not as a timeout error', async () => {
  const w = world();
  const base = w.client();
  let slow = false, n = 0;
  const client = new Proxy(base, { get: (t, p) => (p === 'events' ? async (...a) => {
    if (!slow) return t.events(...a);
    await new Promise(r => setTimeout(r, 40));
    n++;
    return { data: [{ event_id: `evt_slow_${n}`, type: 'note.slow', data: {} }], has_more: n < 12, next_cursor: `cur_slow_${n}` };
  } : t[p]) });
  const lines = [];
  const cyc = createDevCycle({ client, llm: model(), outDir: tmpDir(), log: l => { lines.push(l); if (/bare /.test(l)) slow = true; },
    sleep: async ms => new Promise(r => setTimeout(r, Math.min(ms, 20))), quietMs: 60000, maxWaitMs: 300, pollMs: 10, drainRounds: 1, drainPauseMs: 0,
    runCheckMs: 0, callTimeoutMs: 100, drainTimeoutMs: 150, progressMs: 50, meta: {} });
  const rec = await cyc.runCycle();
  assert.ok(lines.some(l => /events \(bare pass\): drain still working after \d+ s, \d+ more events handled; waiting/.test(l)), lines.join('\n'));
  assert.ok(!rec.errors.some(e => /events \(bare pass\)/.test(e.where)), JSON.stringify(rec.errors));
});

test('dev-cycle: another agent working the run right after the reset → the cycle is not run and says so', async () => {
  const w = world({});
  const out = tmpDir();
  const lines = [];
  const foreign = w.client();
  let slept = 0;
  // While the cycle only watches (its first sleep), somebody else's agent starts a session on the same run.
  const sleep = async () => { if (slept++ === 0) await foreign.startSimulation({ lead_id: 'lead_002', channel: 'voice' }); };
  const from = w.log.length;
  const cyc = createDevCycle({ client: w.client(), llm: model(), outDir: out, log: l => lines.push(l), ...fast, sleep,
    meta: { commit: 'abc1234', uncommitted_src: false, model: 'stand-in', effort: 'n/a', route: 'sub', decider: null } });
  const rec = await cyc.runCycle();
  assert.equal(rec.failed_at, 'foreign_agent', JSON.stringify(rec));
  assert.ok(rec.foreign_agent.after.simulations > rec.foreign_agent.before.simulations);
  assert.ok(lines.some(l => /ANOTHER AGENT/.test(l)));
  const ours = w.writes(from).filter(e => e.path !== `/runs/run_dev_cycle/reset`);
  assert.equal(ours.length, 1, `only the foreign session start was written: ${JSON.stringify(ours.map(e => e.path))}`);
  assert.ok(!w.log.some(e => e.path === '/dev/evaluate'), 'a contaminated cycle is not evaluated');
});

test('dev-cycle CLI flags', () => {
  const a = parseArgs([]);
  assert.equal(a.route, 'sub'); assert.equal(a.model, 'gpt-6.2-sol'); assert.equal(a.effort, 'medium'); assert.equal(a.once, false);
  const b = parseArgs(['--route', 'api', '--once', '--scenarios-only', '--every', '30', '--until', '07:30']);
  assert.equal(b.route, 'api'); assert.ok(b.once && b.scenariosOnly); assert.equal(b.every, 30);
  assert.throws(() => parseArgs(['--route', 'paid']), /--route/);
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
  const now = new Date(2026, 10, 29, 23, 0).getTime();
  assert.equal(new Date(deadline('08:00', now)).getDate(), 30);
});
