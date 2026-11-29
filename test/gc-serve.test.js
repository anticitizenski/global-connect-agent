'use strict';
// The unattended watcher (src/gc/serve.js) against the in-memory sandbox twin (src/gc/twin.js).
// Offline: no network, no model (llm null: the agent speaks its code-rendered lines). Each "process" is a fresh
// createWatcher() on the same state directory, so restarts are real restarts of the watcher's memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTwin } = require('../src/gc/twin');
const { createGcClient } = require('../src/gc/client');
const { createWatcher, main, parseArgs, defaultPersonaPool } = require('../src/gc/serve');

const BASE = 'https://twin.test/api/v1';
const ROOT = path.join(__dirname, '..');
const VOICE_LEADS = ['lead_001', 'lead_002', 'lead_003', 'lead_004', 'lead_005', 'lead_006', 'lead_007', 'lead_008', 'lead_010', 'lead_011',
  'lead_012', 'lead_013', 'lead_014', 'lead_015', 'lead_017', 'lead_018', 'lead_020', 'lead_021', 'lead_022', 'lead_023', 'lead_024'];
const WRITTEN_ONLY = ['lead_016', 'lead_019'];

// A customer who answers a call once and says goodbye on the second agent line, and never writes back by
// WhatsApp / e-mail (inbound messages are injected by the tests with twin.inbound).
async function quietCustomer({ channel, history }) {
  if (channel !== 'voice') return null;
  const agentLines = history.filter(h => h.speaker === 'agent').length;
  if (agentLines === 0) return { text: 'Evet, buyrun.' };
  return { text: 'Teşekkürler, şimdilik bu kadar. Hoşça kalın.', ends: true };
}

const dirs = [];
function tmpDir() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-serve-')); dirs.push(d); return d; }
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// One sandbox (the twin) with a request log and hooks; many watcher "processes" can be pointed at it.
function world({ kind = 'dev', runId, requirePersona = false, customer = quietCustomer } = {}) {
  const twin = createTwin({ kind, requirePersona, customer, ...(runId ? { runId } : {}) });
  const w = { twin, log: [], dead: false, before: null, after: null, mangleEvents: null, mangleRun: null };
  w.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const p = u.pathname.replace(/^\/api\/v1/, '');
    const method = String(init.method || 'GET').toUpperCase();
    let body = null;
    if (init.body) { try { body = JSON.parse(init.body); } catch { body = null; } }
    const ent = { method, path: p, query: u.search, body, run: twin.state.run.run_id, status: 0, code: null };
    if (w.dead) { ent.code = 'DEAD'; w.log.push(ent); throw new TypeError('fetch failed: connection refused'); }
    w.log.push(ent);
    if (w.before) await w.before(ent);
    let res = await twin.fetch(String(url), init);
    let text = await res.text();
    ent.status = res.status;
    let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = null; }
    ent.code = j?.error?.code ?? null; ent.resp = j;
    if (p === '/events' && w.mangleEvents && j?.data) { j = w.mangleEvents(j); text = JSON.stringify(j); }
    if (p === '/runs/current' && w.mangleRun && j) { j = w.mangleRun(j); text = JSON.stringify(j); }
    if (w.after) { const r = await w.after(ent); if (r === 'lose') throw new TypeError('fetch failed: socket hang up'); }
    return new Response(text, { status: res.status, headers: res.headers });
  };
  w.client = (extra = {}) => createGcClient({ baseUrl: BASE, apiKey: 'sbx_team_test', fetchImpl: w.fetch, timeoutMs: 5000, random: () => 0.5,
    maxAttempts: 2, sleep: async ms => { await twin.advance(Math.min(ms, 60000)); }, ...extra });
  // Server-side facts for the CURRENT run.
  w.sims = id => [...twin.state.simulations.values()].filter(s => s.lead_id === id);
  w.outbound = id => twin.state.messages.filter(m => m.lead_id === id && m.direction === 'outbound');
  w.writes = (from = 0) => w.log.slice(from).filter(e => e.method !== 'GET');
  return w;
}

function watcher(w, dir, options = {}, extra = {}) {
  const lines = [];
  const wt = createWatcher({ client: extra.client || w.client(), stateDir: dir, log: l => lines.push(String(l)), err: l => lines.push(`ERR ${l}`),
    sleep: async () => {}, options: { concurrency: 3, replyTimeout: 1, grace: 0, ...options }, ...extra });
  wt.lines = lines;
  return wt;
}
const stateFile = (dir, runId) => path.join(dir, `${runId}.json`);
const readState = (dir, runId) => JSON.parse(fs.readFileSync(stateFile(dir, runId), 'utf8'));
const journal = (dir, runId) => fs.readFileSync(path.join(dir, `${runId}.log.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l));

function assertWorkedOnce(w, leads = [...VOICE_LEADS, ...WRITTEN_ONLY]) {
  for (const id of VOICE_LEADS.filter(x => leads.includes(x))) assert.equal(w.sims(id).length, 1, `${id}: exactly one call`);
  for (const id of WRITTEN_ONLY.filter(x => leads.includes(x))) {
    assert.equal(w.sims(id).length, 0, `${id}: no voice consent, never called`);
    assert.ok(w.outbound(id).length >= 1, `${id}: contacted in writing`);
  }
  assert.equal(w.sims('lead_009').length + w.outbound('lead_009').length, 0, 'lead_009 opted out of everything: never contacted');
  assert.deepEqual(w.twin.state.audit.filter(a => a.kind === 'blocked_contact'), [], 'no blocked contact attempt');
}
function contactCounts(w) {
  const out = {};
  for (const l of w.twin.state.leads.keys()) out[l] = { sims: w.sims(l).length, outbound: w.outbound(l).length };
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
test('CLI: parseArgs keeps the documented flags; --dry implies --once', () => {
  const a = parseArgs(['--interval', '5', '--concurrency', '2', '--persona', 'auto', '--max-outbound', '10', '--grace', '30', '--state-dir', '/tmp/x']);
  assert.equal(a.interval, 5); assert.equal(a.concurrency, 2); assert.equal(a.maxOutbound, 10); assert.equal(a.grace, 30); assert.equal(a.once, false);
  assert.equal(parseArgs(['--dry']).once, true);
  assert.throws(() => parseArgs(['--persona', 'bob']), /persona/);
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
  const pool = defaultPersonaPool();
  assert.ok(pool.length > 100 && pool.every(p => [3, 8, 12, 17].includes(Number(p.slice(8)) % 20)), 'default pool: price-question openings only');
});

test('Minion shadow runtime: every run\'s agent gets the ONE process decider; the status line shows mode, decisions, agreement, API', async () => {
  const KR = require('../src/gc/minion/runtime');
  const { createAgent } = require('../src/gc/agent');
  const w = world();
  const dir = tmpDir();
  const minion = KR.createMinionRuntime({ mode: 'shadow', root: tmpDir(), env: {} });
  const seen = [];
  const wt = watcher(w, dir, { minion }, { makeAgent: a => { seen.push(a.options); return createAgent(a); } });
  assert.ok((await wt.runOnce()).ok);
  w.twin.switchRun({ runId: 'run_hidden_k', kind: 'hidden' });
  assert.ok((await wt.runOnce()).ok);
  assert.ok(seen.length >= 2, 'one agent per run');
  for (const o of seen) { assert.equal(o.decider, minion.decider); assert.equal(o.deciderMode, 'shadow'); assert.equal(o.handoffs, minion.handoffs); }
  assert.match(wt.statusLine(), / · minion shadow: \d+ decisions(, [\d.]+% agree with legacy)? · signals by rules · handoffs \d+/);
  await wt.stop({ graceMs: 0 });
});

test('a new run is detected and every lead is worked exactly once; later loops contact nobody again', async () => {
  const w = world();
  const dir = tmpDir();
  const wt = watcher(w, dir, { devScenarios: false }); // one bare call per lead (dev scenario sessions have their own test)
  assert.ok((await wt.runOnce()).ok);
  assertWorkedOnce(w);
  const devRun = w.twin.state.run.run_id;
  assert.equal(readState(dir, devRun).kind, 'dev');

  // The organizers make a hidden run current: the same (still running) watcher notices it on its next loop.
  w.twin.switchRun({ runId: 'run_hidden_new', kind: 'hidden', scenarioId: 'hsc_01' });
  assert.ok((await wt.runOnce()).ok);
  assert.equal(wt.context.runId, 'run_hidden_new');
  assert.equal(wt.context.kind, 'hidden');
  assertWorkedOnce(w);
  assert.ok(wt.lines.some(l => /HIDDEN RUN FIRST SEEN: run_hidden_new/.test(l)), 'the hidden run is announced loudly');
  const st = readState(dir, 'run_hidden_new');
  for (const id of [...VOICE_LEADS, ...WRITTEN_ONLY, 'lead_009']) {
    assert.equal(st.leads[id].done, true, `${id} done`);
    assert.equal(st.leads[id].attempts, 1, `${id} one attempt`);
  }
  const before = contactCounts(w);
  const n = w.log.length;
  for (let i = 0; i < 3; i++) assert.ok((await wt.tick({ waitPass: true })).ok);
  assert.deepEqual(contactCounts(w), before, 'more loops: nobody contacted again');
  assert.deepEqual(w.writes(n), [], 'more loops: no write at all');
  await wt.stop();
});

test('hidden run: reset, archive, evaluate, faults and /dev/* are never sent, even when asked for', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_x' });
  const dir = tmpDir();
  const wt = watcher(w, dir, { evaluateDev: true, evaluateRequested: true, devApproval: true });
  assert.ok((await wt.runOnce()).ok);
  assertWorkedOnce(w);
  const c = wt.context.client;
  for (const [name, call] of [['resetRun', () => c.resetRun('run_hidden_x')], ['archiveRun', () => c.archiveRun('run_hidden_x')],
    ['createRun', () => c.createRun()], ['devEvaluate', () => c.devEvaluate({})], ['devCustomerApproval', () => c.devCustomerApproval({ lead_id: 'lead_001', quote_id: 'q' })],
    ['armFault', () => c.armFault({ hook: 'holds.create', type: 'sold_out' })], ['faults', () => c.faults()],
    ['request POST /dev/evaluate', () => c.request('POST', '/dev/evaluate', { body: {} })], ['request GET /dev/faults', () => c.request('GET', '/dev/faults')],
    ['request POST /runs/x/reset', () => c.request('POST', '/runs/run_hidden_x/reset')]]) {
    await assert.rejects(call(), e => e.refusedByWatcher === true, `${name} refused locally`);
  }
  const forbidden = w.log.filter(e => e.path.startsWith('/dev/') || /\/(reset|archive)$/.test(e.path) || (e.method !== 'GET' && e.path.startsWith('/runs')));
  assert.deepEqual(forbidden, [], 'not one forbidden request reached the server');
  assert.ok(wt.lines.some(l => /--evaluate refused: run run_hidden_x is hidden/.test(l)));
  await wt.stop();
});

test('a run without "kind" and with an unusual status is worked as a hidden run (no crash, no /dev/*)', async () => {
  const w = world({ kind: 'dev' });
  w.mangleRun = r => { const x = { ...r, status: 'running' }; delete x.kind; return x; };
  const dir = tmpDir();
  const wt = watcher(w, dir, { evaluateDev: true, devApproval: true, leads: ['lead_001', 'lead_019'] });
  assert.ok((await wt.runOnce()).ok);
  assert.equal(wt.context.kind, 'unknown');
  assert.equal(w.sims('lead_001').length, 1);
  assert.ok(w.outbound('lead_019').length >= 1);
  assert.deepEqual(w.log.filter(e => e.path.startsWith('/dev/')), []);
  assert.ok(wt.lines.some(l => /status is "running"/.test(l)));
  // A finished run is not worked.
  const w2 = world();
  w2.mangleRun = r => ({ ...r, status: 'completed' });
  const wt2 = watcher(w2, tmpDir());
  assert.ok((await wt2.runOnce()).ok);
  assert.deepEqual(w2.writes(), [], 'a completed run gets no write');
  await wt.stop(); await wt2.stop();
});

test('persona: a start without persona_id is tried first; on PERSONA_NOT_FOUND the pool takes over, one call per lead', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_p', requirePersona: true });
  const dir = tmpDir();
  const wt = watcher(w, dir);
  assert.ok((await wt.runOnce()).ok);
  assertWorkedOnce(w);
  const starts = w.log.filter(e => e.method === 'POST' && e.path === '/simulations/start');
  const refused = starts.filter(e => e.code === 'PERSONA_NOT_FOUND');
  assert.ok(refused.length >= 1 && refused.length <= 3, `bare starts refused only until the watcher learned (${refused.length})`);
  assert.ok(refused.every(e => !e.body.persona_id));
  const pool = new Set(defaultPersonaPool());
  for (const id of VOICE_LEADS) {
    const [s] = w.sims(id);
    assert.ok(pool.has(s.persona_id), `${id}: persona ${s.persona_id} comes from the price-question pool`);
  }
  assert.equal(wt.context.personaRequired, true);
  assert.ok(journal(dir, 'run_hidden_p').some(r => r.action === 'persona_fallback'));
  await wt.stop();

  // A run that accepts a start without persona_id: no persona is ever sent.
  const w2 = world({ kind: 'hidden', runId: 'run_hidden_q' });
  const wt2 = watcher(w2, tmpDir(), { leads: ['lead_001', 'lead_002'] });
  assert.ok((await wt2.runOnce()).ok);
  const starts2 = w2.log.filter(e => e.method === 'POST' && e.path === '/simulations/start');
  assert.equal(starts2.length, 2);
  assert.ok(starts2.every(e => e.status === 202 && !('persona_id' in e.body)), 'bare starts accepted');
  assert.equal(wt2.context.personaRequired, false);
  await wt2.stop();
});

test('restart mid-pass (crash after a call started, before its outcome was saved) does not re-contact anyone', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_r' });
  const dir = tmpDir();
  const crashDir = tmpDir();
  // Process 1 dies the moment the server has accepted the call to lead_005: the response never arrives and the
  // state directory is frozen as it was at that instant (that is what the next process finds on disk).
  w.after = ent => {
    if (ent.method === 'POST' && ent.path === '/simulations/start' && ent.body?.lead_id === 'lead_005' && ent.status === 202) {
      for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(crashDir, f));
      w.dead = true;
      return 'lose';
    }
    return null;
  };
  const p1 = watcher(w, dir, { concurrency: 1 });
  await p1.runOnce();
  assert.equal(w.dead, true, 'process 1 crashed during the pass');
  const frozen = readState(crashDir, 'run_hidden_r');
  assert.equal(frozen.leads.lead_005.done, false, 'the frozen state does not know how lead_005 ended');
  assert.ok(frozen.leads.lead_005.started_at && !frozen.leads.lead_005.finished_at);
  const workedBefore = Object.entries(frozen.leads).filter(([, L]) => L.done).map(([id]) => id);
  assert.ok(workedBefore.length >= 3, `some leads were finished before the crash (${workedBefore.join(',')})`);
  assert.equal(w.sims('lead_005').length, 1);

  // Process 2 starts on the frozen state with the network back.
  w.dead = false; w.after = null;
  const n = w.log.length;
  const p2 = watcher(w, crashDir, { concurrency: 3 });
  assert.ok((await p2.runOnce()).ok);
  assertWorkedOnce(w);
  const st = readState(crashDir, 'run_hidden_r');
  assert.equal(st.leads.lead_005.done, true);
  assert.equal(st.leads.lead_005.reason, 'reconciled_already_contacted');
  const p2Starts = w.writes(n).filter(e => e.path === '/simulations/start').map(e => e.body.lead_id);
  for (const id of [...workedBefore, 'lead_005']) assert.ok(!p2Starts.includes(id), `${id} not called again after the restart`);
  const p2Messages = w.writes(n).filter(e => e.path === '/messages').map(e => e.body.lead_id);
  for (const id of workedBefore) assert.ok(!p2Messages.includes(id), `${id} not written to again after the restart`);
  assert.ok(w.sims('lead_005').every(s => s.state !== 'in_progress'), 'the leftover open call of lead_005 was ended');
  for (const id of [...VOICE_LEADS, ...WRITTEN_ONLY]) assert.equal(st.leads[id].done, true, `${id} done after the restart`);
  await p2.stop();
});

test('duplicate and reordered events are answered once; a restart that re-reads the event log answers nothing again', async () => {
  // Same scenario twice: clean delivery, then duplicated (new event ids, same message) and reversed pages plus the
  // twin's own duplicate fault. The agent must send exactly the same number of replies.
  async function scenario(mangle) {
    const w = world({ kind: 'hidden', runId: 'run_hidden_e' });
    const dir = tmpDir();
    const leads = ['lead_016', 'lead_019'];
    const wt = watcher(w, dir, { leads });
    assert.ok((await wt.runOnce()).ok);
    const sent = Object.fromEntries(leads.map(id => [id, w.outbound(id).length]));
    w.twin.inbound('lead_019', 'whatsapp', 'Merhaba, Founder Pass fiyatı ne kadar?');
    w.twin.inbound('lead_016', 'whatsapp', 'Hi, what does the Community Pass include?');
    if (mangle) {
      w.twin.armFault({ hook: 'event.delivery', type: 'duplicate', count: 2 });
      let k = 0;
      w.mangleEvents = page => {
        const extra = page.data.filter(e => e.event_type === 'message.received').map(e => ({ ...e, event_id: `${e.event_id}_dup${++k}` }));
        return { ...page, data: [...page.data, ...extra].reverse() };
      };
    }
    assert.ok((await wt.runOnce()).ok);
    assert.ok((await wt.runOnce()).ok);
    const replies = Object.fromEntries(leads.map(id => [id, w.outbound(id).length - sent[id]]));
    await wt.stop();
    return { w, dir, wt, replies, leads };
  }
  const clean = await scenario(false);
  const noisy = await scenario(true);
  for (const id of clean.leads) assert.ok(clean.replies[id] >= 1, `${id}: the inbound message is answered`);
  assert.deepEqual(noisy.replies, clean.replies, 'duplicated / reordered delivery: the same replies, no more');
  const handled = journal(noisy.dir, 'run_hidden_e').filter(r => r.action === 'agent.message_received');
  assert.equal(handled.length, 2, 'each inbound message reached the agent once');

  // Restart with the cursor lost: the whole event log is delivered again. Handled ids are persisted per event.
  const { w, dir } = noisy;
  w.mangleEvents = null;
  const s = readState(dir, 'run_hidden_e');
  assert.ok(s.events.seen.length > 0);
  s.events.cursor = null;
  fs.writeFileSync(stateFile(dir, 'run_hidden_e'), JSON.stringify(s));
  const before = contactCounts(w);
  const p2 = watcher(w, dir, { leads: noisy.leads });
  assert.ok((await p2.runOnce()).ok);
  assert.deepEqual(contactCounts(w), before, 'replayed log: nothing answered twice');
  await p2.stop();

  // Worse: cursor AND handled ids lost. The server's own message history (an inbound with a later reply) protects.
  const s2 = readState(dir, 'run_hidden_e');
  s2.events = { cursor: null, seen: [] };
  fs.writeFileSync(stateFile(dir, 'run_hidden_e'), JSON.stringify(s2));
  const p3 = watcher(w, dir, { leads: noisy.leads });
  assert.ok((await p3.runOnce()).ok);
  assert.deepEqual(contactCounts(w), before, 'no event memory at all: still nothing answered twice');
  assert.ok(journal(dir, 'run_hidden_e').some(r => r.action === 'event_skipped' && /already answered/.test(r.why)));
  await p3.stop();

  // The same in watch mode (tick without waiting): the pass runs in the background, and the event drain must still
  // wait for the reconcile that tells it which messages were already answered.
  fs.writeFileSync(stateFile(dir, 'run_hidden_e'), JSON.stringify({ ...readState(dir, 'run_hidden_e'), events: { cursor: null, seen: [] } }));
  const p4 = watcher(w, dir, { leads: noisy.leads });
  await p4.tick();
  await settle(p4);
  assert.deepEqual(contactCounts(w), before, 'watch mode after a restart: nothing answered twice');
  await p4.stop();
});

test('an eligibility decision delivered twice, and again after a restart, gives exactly one customer message', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_elig' });
  const dir = tmpDir();
  const leads = ['lead_017']; // investor: the Investor Pass needs the organizer's approval
  const wt = watcher(w, dir, { leads });
  assert.ok((await wt.runOnce()).ok);
  // The customer asked for the review first (the agent files it with this note); the organizer approves it.
  const req = await w.client().requestEligibility({ lead_id: 'lead_017', tier_id: 'pass_investor', note: 'Customer asked for the organizer review before deciding to buy.' }, { scope: 'test-elig' });
  w.twin.decideRequest('eligibility', req.request_id, 'approved');
  const told = () => w.outbound('lead_017').filter(m => /finished their review|incelemesi tamamlandı/i.test(m.text)).length;
  // Delivered twice: the twin's duplicate fault plus a copy under a new event id.
  w.twin.armFault({ hook: 'event.delivery', type: 'duplicate', count: 2 });
  let k = 0;
  w.mangleEvents = page => ({ ...page, data: [...page.data, ...page.data.filter(e => /^eligibility/.test(e.event_type) && /approved$/.test(e.event_type)).map(e => ({ ...e, event_id: `${e.event_id}_dup${++k}` }))] });
  assert.ok((await wt.runOnce()).ok);
  assert.ok((await wt.runOnce()).ok);
  assert.equal(told(), 1, 'the approval is told once');
  await wt.stop();
  // Restart with the cursor and the handled ids lost: the whole log (with its copies) is delivered again.
  const s = readState(dir, 'run_hidden_elig');
  s.events = { cursor: null, seen: [] };
  fs.writeFileSync(stateFile(dir, 'run_hidden_elig'), JSON.stringify(s));
  const p2 = watcher(w, dir, { leads });
  assert.ok((await p2.runOnce()).ok);
  assert.equal(told(), 1, 'after a restart the approval is not told again');
  await p2.stop();
});

async function settle(wt) {
  for (let i = 0; i < 200; i++) {
    const c = wt.context;
    if (c && !c.passPromise && !c.drainPromise) return;
    await Promise.allSettled([c?.passPromise, c?.drainPromise].filter(Boolean));
  }
}
function within(ms, promise, what) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: still waiting after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
}

test('watch mode: a long call does not stall the loop or the event drain; a crash mid-page keeps the answered event as handled', async () => {
  let release;
  const held = new Promise(r => { release = r; });
  const customer = async args => {
    if (args.lead.lead_id === 'lead_001' && args.channel === 'voice' && !args.history.some(h => h.speaker === 'agent')) await held;
    return quietCustomer(args);
  };
  const w = world({ kind: 'hidden', runId: 'run_hidden_w', customer });
  const dir = tmpDir();
  const wt = watcher(w, dir, { leads: ['lead_001'] });
  await within(1500, wt.tick(), 'first loop');
  await within(1500, (async () => { while (!w.sims('lead_001').length) await new Promise(r => setImmediate(r)); })(), 'call start');
  await within(1500, wt.tick(), 'second loop while the call is held');
  await within(1500, (async () => { while (wt.context.drainPromise) await wt.context.drainPromise; })(), 'event drain while the call is held');
  assert.ok(wt.context.events.handled >= 1, 'simulation.started was handled while the call was still running');
  assert.ok(wt.context.passPromise, 'the call is still running');
  release();
  await settle(wt);
  assert.equal(w.sims('lead_001').length, 1);
  await wt.stop();

  // Crash in the middle of an event page: the first inbound is answered, the process dies while answering the second.
  const w2 = world({ kind: 'hidden', runId: 'run_hidden_m' });
  const dir2 = tmpDir();
  const crash = tmpDir();
  // (one conversation at a time here: with more, the two customers are answered side by side and "first" has no meaning)
  const p1 = watcher(w2, dir2, { leads: ['lead_016', 'lead_019'], concurrency: 1 });
  assert.ok((await p1.runOnce()).ok);
  w2.twin.inbound('lead_019', 'whatsapp', 'Merhaba, Founder Pass fiyatı ne kadar?');
  w2.twin.inbound('lead_016', 'whatsapp', 'Hi, what does the Community Pass include?');
  const firstInbound = w2.twin.state.events.find(e => e.event_type === 'message.received' && e.lead_id === 'lead_019');
  w2.after = ent => {
    if (ent.method === 'POST' && ent.path === '/messages' && ent.body?.lead_id === 'lead_016' && !w2.dead) {
      for (const f of fs.readdirSync(dir2)) fs.copyFileSync(path.join(dir2, f), path.join(crash, f));
      w2.dead = true;
      return 'lose';
    }
    return null;
  };
  await p1.runOnce();
  assert.equal(w2.dead, true);
  const frozen = readState(crash, 'run_hidden_m');
  assert.ok(frozen.events.seen.includes(firstInbound.event_id), 'the answered inbound was persisted as handled before the page ended');
});

test('run switch A → B: B starts with fresh state; A keeps its file; A can no longer write', async () => {
  const w = world({ kind: 'dev', runId: 'run_A' });
  const dir = tmpDir();
  const wt = watcher(w, dir, { leads: ['lead_001', 'lead_019'] });
  assert.ok((await wt.runOnce()).ok);
  const fileA = fs.readFileSync(stateFile(dir, 'run_A'), 'utf8');
  const clientA = wt.context.client;
  w.twin.switchRun({ runId: 'run_B', kind: 'hidden' });
  assert.ok((await wt.runOnce()).ok);
  assert.equal(wt.context.runId, 'run_B');
  const B = readState(dir, 'run_B');
  assert.equal(B.kind, 'hidden');
  assert.equal(B.leads.lead_001.attempts, 1, 'B worked lead_001 itself (A\'s memory does not carry over)');
  assert.equal(w.sims('lead_001').length, 1, 'lead_001 called once in B');
  assert.equal(fs.readFileSync(stateFile(dir, 'run_A'), 'utf8').replace(/"saved_at": "[^"]*"/, ''), fileA.replace(/"saved_at": "[^"]*"/, ''), 'A\'s state file is left as it was');
  const n = w.log.length;
  await assert.rejects(clientA.sendMessage({ lead_id: 'lead_019', channel: 'whatsapp', text: 'late line from run A' }, { scope: 'x' }), { code: 'WATCHER_RUN_RETIRED' });
  await assert.rejects(clientA.patchLead('lead_019', { notes: 'x' }, { scope: 'x' }), { code: 'WATCHER_RUN_RETIRED' });
  assert.deepEqual(w.writes(n), [], 'nothing from A reached B');
  await wt.stop();
});

test('run switch DURING a call: the old conversation\'s next write is refused before it reaches the new run', async () => {
  const w = world({ kind: 'dev', runId: 'run_A' });
  const dir = tmpDir();
  let turns = 0;
  w.after = ent => {
    if (ent.method === 'POST' && /^\/simulations\/[^/]+\/turns$/.test(ent.path) && ent.run === 'run_A' && ++turns === 1) w.twin.switchRun({ runId: 'run_B', kind: 'hidden' });
    return null;
  };
  const wt = watcher(w, dir, { concurrency: 1, runCheckMs: 0, leads: ['lead_001', 'lead_002', 'lead_019'] });
  await wt.runOnce();
  const inB = w.log.filter(e => e.run === 'run_B');
  assert.deepEqual(inB.filter(e => e.method !== 'GET'), [], 'run A\'s conversation wrote nothing into run B');
  assert.ok(journal(dir, 'run_A').some(r => r.action === 'run_changed_before_write'));
  // The next loop works run B from scratch.
  w.after = null;
  assert.ok((await wt.runOnce()).ok);
  assert.equal(wt.context.runId, 'run_B');
  for (const id of ['lead_001', 'lead_002']) assert.equal(w.sims(id).length, 1, `${id} called once in B`);
  assert.ok(w.outbound('lead_019').length >= 1);
  await wt.stop();
});

test('stop() mid-pass (what SIGTERM calls): open call ended, writes stop, state file consistent; the next process finishes the rest', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_s' });
  const dir = tmpDir();
  let wt;
  let stopP = null;
  w.after = ent => {
    if (!stopP && ent.method === 'POST' && ent.path === '/simulations/start' && ent.body?.lead_id === 'lead_004' && ent.status === 202) stopP = wt.stop({ graceMs: 0 });
    return null;
  };
  wt = watcher(w, dir, { concurrency: 1 });
  await wt.runOnce();
  await stopP;
  const atStop = w.log.length;
  await new Promise(r => setImmediate(r));
  assert.deepEqual(w.writes(atStop), [], 'no write after stop() resolved');
  const st = readState(dir, 'run_hidden_s'); // parses: the file is whole
  assert.equal(st.leads.lead_004.done, true);
  assert.equal(w.sims('lead_004').length, 1);
  assert.ok(w.sims('lead_004').every(s => s.state !== 'in_progress'), 'the open call was ended on stop');
  const untouched = Object.keys(st.leads).filter(id => !st.leads[id].started_at);
  assert.ok(untouched.length >= 10, 'most leads were never started');
  for (const id of untouched) assert.equal(w.sims(id).length + w.outbound(id).length, 0, `${id}: no contact`);
  assert.ok(journal(dir, 'run_hidden_s').some(r => r.action === 'stopped'));
  assert.equal(wt.isStopping(), true);
  assert.equal((await wt.tick()).stopped, true, 'a stopped watcher does nothing more');

  w.after = null;
  const p2 = watcher(w, dir, { concurrency: 3 });
  assert.ok((await p2.runOnce()).ok);
  assertWorkedOnce(w);
  await p2.stop();
});

test('a corrupt state file is set aside and the run is rebuilt from the server: nobody contacted twice', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_c' });
  const dir = tmpDir();
  const p1 = watcher(w, dir, { leads: ['lead_001', 'lead_019'] });
  assert.ok((await p1.runOnce()).ok);
  await p1.stop();
  fs.writeFileSync(stateFile(dir, 'run_hidden_c'), '{"run_id": "run_hidden_c", "leads": {"lead_0');
  const before = contactCounts(w);
  const p2 = watcher(w, dir, { leads: ['lead_001', 'lead_019'] });
  assert.ok((await p2.runOnce()).ok);
  assert.deepEqual(contactCounts(w), before);
  assert.ok(fs.readdirSync(dir).some(f => /run_hidden_c\.json\.corrupt-/.test(f)), 'the bad file is kept for a human');
  assert.ok(p2.lines.some(l => /state file .* is corrupt/.test(l)));
  assert.equal(readState(dir, 'run_hidden_c').leads.lead_001.reason, 'reconciled_already_contacted');
  await p2.stop();
});

test('main --dry: read-only against the current run, zero writes, exit 0; an empty key refuses to start', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_d' });
  const dir = tmpDir();
  const out = [];
  const code = await main(['--dry', '--state-dir', dir], { env: { GC_API_KEY: 'sbx_team_test' }, cwd: ROOT, log: l => out.push(l), err: l => out.push(`ERR ${l}`),
    makeClient: ({ onCall }) => w.client({ onCall }), installSignals: false });
  assert.equal(code, 0, out.join('\n'));
  assert.deepEqual(w.writes(), [], '--dry wrote nothing');
  assert.ok(out.some(l => /would work lead_001/.test(l)));
  assert.ok(!fs.existsSync(stateFile(dir, 'run_hidden_d')), '--dry keeps no state file');
  const errs = [];
  assert.equal(await main(['--dry'], { env: { GC_API_KEY: ' ' }, cwd: ROOT, log: () => {}, err: l => errs.push(l), installSignals: false }), 2);
  assert.match(errs[0], /GC_API_KEY is empty/);
});

// ---------------------------------------------------------------- --kinds (the server watcher takes hidden/demo, a laptop only dev)
const organizerReset = (w, runId) => w.twin.fetch(`${BASE}/runs/${runId}/reset`, { method: 'POST', headers: { authorization: 'Bearer sbx_team_test', 'content-type': 'application/json' }, body: '{}' });

test('--kinds: parseArgs takes a comma list of dev, hidden, demo; default is every kind', () => {
  assert.equal(parseArgs([]).kinds, null);
  assert.deepEqual(parseArgs(['--kinds', 'hidden, demo']).kinds, ['hidden', 'demo']);
  assert.throws(() => parseArgs(['--kinds', 'hidden,prod']), /--kinds .*unknown: prod/);
  assert.throws(() => parseArgs(['--kinds', '']), /--kinds/);
});

test('--kinds hidden,demo: a dev run gets zero writes, even after an organizer reset; it idles and says why', async () => {
  const w = world({ kind: 'dev', runId: 'run_dev_k' });
  const dir = tmpDir();
  const wt = watcher(w, dir, { kinds: ['hidden', 'demo'], evaluateDev: true, devApproval: true });
  for (let i = 0; i < 2; i++) assert.ok((await wt.tick({ waitPass: true })).ok);
  assert.equal((await organizerReset(w, 'run_dev_k')).status, 200);
  for (let i = 0; i < 2; i++) assert.ok((await wt.tick({ waitPass: true })).ok);
  assert.deepEqual(w.writes(), [], 'a dev run outside --kinds got a write');
  assert.deepEqual(w.log.map(e => e.path).filter(p => p !== '/runs/current'), [], 'nothing but /runs/current was read');
  assert.ok(wt.lines.some(l => /IDLE: run run_dev_k is kind dev, not in --kinds hidden,demo/.test(l)), wt.lines.join('\n'));
  assert.equal(fs.readdirSync(dir).length, 0, 'no state file for a run that is not ours');
  // The organizers make a hidden run current: it is worked.
  w.twin.switchRun({ runId: 'run_hidden_k', kind: 'hidden' });
  assert.ok((await wt.runOnce()).ok);
  assert.equal(wt.context.runId, 'run_hidden_k');
  assertWorkedOnce(w);
  await wt.stop();
});

test('--kinds dev: a hidden run (and a run without a kind) gets zero writes; a dev run is worked', async () => {
  const w = world({ kind: 'hidden', runId: 'run_hidden_k2' });
  const wt = watcher(w, tmpDir(), { kinds: ['dev'] });
  assert.ok((await wt.tick({ waitPass: true })).ok);
  assert.deepEqual(w.writes(), [], 'a hidden run outside --kinds got a write');
  assert.ok(wt.lines.some(l => /IDLE: run run_hidden_k2 is kind hidden, not in --kinds dev/.test(l)));
  const w2 = world({ kind: 'dev', runId: 'run_nokind' });
  w2.mangleRun = r => { const x = { ...r }; delete x.kind; return x; };
  const wt2 = watcher(w2, tmpDir(), { kinds: ['dev'] });
  assert.ok((await wt2.tick({ waitPass: true })).ok);
  assert.deepEqual(w2.writes(), [], 'a run without a kind counts as hidden');
  assert.ok(wt2.lines.some(l => /no kind: treated as hidden/.test(l)));
  const w3 = world({ kind: 'dev', runId: 'run_dev_k3' });
  const wt3 = watcher(w3, tmpDir(), { kinds: ['dev'], leads: ['lead_001'] });
  assert.ok((await wt3.runOnce()).ok);
  assert.equal(w3.sims('lead_001').length, 1, 'the dev run is worked');
  await wt.stop(); await wt2.stop(); await wt3.stop();
});

test('--kinds: a run that turns into a kind outside the list mid-work is retired; its conversation cannot write', async () => {
  const w = world({ kind: 'dev', runId: 'run_flip' });
  const wt = watcher(w, tmpDir(), { kinds: ['dev'], leads: ['lead_001'] });
  assert.ok((await wt.runOnce()).ok);
  const c = wt.context;
  w.mangleRun = r => ({ ...r, kind: 'hidden' });
  const n = w.log.length;
  assert.ok((await wt.tick({ waitPass: true })).ok);
  assert.equal(c.retired, true);
  await assert.rejects(c.client.sendMessage({ lead_id: 'lead_001', channel: 'whatsapp', text: 'x' }), e => e.refusedByWatcher === true);
  assert.deepEqual(w.writes(n), []);
  await wt.stop();
});

// Dev runs: the open scenarios are scripted only when /simulations/start names them, so the watcher calls each scenario's
// lead once per scenario with its id (live, 29.11: without ids the watcher scored 8 of 10 on the open scenarios).
test('dev run: each open scenario\'s lead gets one call per scenario with its scenario_id; every other lead one bare call; a hidden run never gets open scenario ids', async () => {
  const w = world();
  const dir = tmpDir();
  const wt = watcher(w, dir);
  assert.ok((await wt.runOnce()).ok);
  const starts = w.log.filter(e => e.method === 'POST' && e.path === '/simulations/start' && e.status < 300).map(e => `${e.body.scenario_id || '-'}:${e.body.lead_id}`);
  for (const s of ['sc_01:lead_002', 'sc_02:lead_014', 'sc_03:lead_014', 'sc_04:lead_014', 'sc_06:lead_010', 'sc_07:lead_010', 'sc_08:lead_014', 'sc_13:lead_014', 'sc_14:lead_014'])
    assert.ok(starts.includes(s), `${s} not started: ${starts.join(' ')}`);
  assert.equal(starts.filter(s => s.endsWith(':lead_014')).length, 6, 'lead_014: six scenarios, six calls');
  assert.deepEqual(starts.filter(s => s.endsWith(':lead_004')), ['-:lead_004'], 'a lead without a scenario: one bare call');
  assert.ok(!starts.some(s => s.endsWith(':lead_009')), 'the opted-out lead (sc_05) is never called');
  for (const l of w.twin.state.leads.keys()) assert.ok([...w.twin.state.orders.values()].filter(o => o.lead_id === l && o.state !== 'cancelled').length <= 1, `${l}: never two orders`);
  // A later loop repeats nothing.
  const n = w.log.length;
  assert.ok((await wt.runOnce()).ok);
  assert.equal(w.log.slice(n).filter(e => e.path === '/simulations/start').length, 0);

  // --no-dev-scenarios: the old behaviour, one bare call per lead.
  const w2 = world();
  const wt2 = watcher(w2, tmpDir(), { devScenarios: false });
  assert.ok((await wt2.runOnce()).ok);
  assert.ok(w2.log.filter(e => e.path === '/simulations/start').every(e => !e.body.scenario_id));
  assertWorkedOnce(w2);

  // A hidden run: open scenario ids are never used; the run's own scenario id is named, and when the server does not take
  // it on /simulations/start the customer is still called, without it.
  const w3 = world({ kind: 'hidden', runId: 'run_hidden_sc' });
  w3.twin.switchRun({ runId: 'run_hidden_sc2', kind: 'hidden', scenarioId: 'hsc_01' });
  const wt3 = watcher(w3, tmpDir());
  assert.ok((await wt3.runOnce()).ok);
  const s3 = w3.log.filter(e => e.method === 'POST' && e.path === '/simulations/start');
  assert.ok(s3.length > 0);
  assert.ok(!s3.some(e => /^sc_/.test(String(e.body.scenario_id || ''))), 'no open scenario id in a hidden run');
  assert.ok(s3.some(e => e.body.scenario_id === 'hsc_01'), 'the run\'s own scenario id is named first');
  assertWorkedOnce(w3);
});

// Live, 29.11 10:04–10:13: the network dropped for ten minutes; two leads came back as "error" / "consent_unreadable"
// and would have been left as worked. An unreachable API uses up no attempt: the lead waits and is worked when it is back.
test('the API is unreachable for several loops: nobody is marked as worked, no attempt is used up; when it is back every lead is worked exactly once', async () => {
  const w = world();
  const dir = tmpDir();
  const wt = watcher(w, dir, { devScenarios: false });
  // The run and its knowledge load; then every read of a single lead (the fresh consent read before a contact) fails.
  w.outage = true;
  w.before = async ent => { if (w.outage && /^\/leads\/[^/]+$/.test(ent.path)) throw new TypeError('fetch failed: getaddrinfo ENOTFOUND hackathon.test'); };
  for (let i = 0; i < 5; i++) await wt.runOnce().catch(() => {});
  assert.equal(w.twin.state.simulations.size, 0, 'nobody was called during the outage');
  assert.equal(w.twin.state.messages.length, 0, 'nobody was written to during the outage');
  const mid = readState(dir, w.twin.state.run.run_id);
  assert.ok(Object.values(mid.leads).every(L => !L.done), 'no lead is marked as worked while the API is unreachable');
  assert.ok(Object.values(mid.leads).every(L => (L.attempts || 0) === 0), 'no attempt is used up by an outage');
  w.outage = false;
  for (let i = 0; i < 3; i++) assert.ok((await wt.runOnce()).ok);
  assertWorkedOnce(w);
  const st = readState(dir, w.twin.state.run.run_id);
  assert.ok(Object.values(st.leads).every(L => L.reason !== 'waiting_for_api' && !/^gave_up/.test(String(L.reason))), 'no lead was given up or left waiting');
});

// Live 29.11, 1,000 customers: written messages were answered one after another, each a model answer of 10–20 s, and the
// queue fell about 50 minutes behind (97 customers who had written "yes" were told "sold out" an hour later). The
// watcher now answers different customers side by side; each message is still answered exactly once.
test('written messages of different customers are answered side by side; each exactly once, also after a restart', async () => {
  const w = world({ kind: 'hidden', runId: 'run_lanes' });
  const dir = tmpDir();
  const leads = ['lead_016', 'lead_019', 'lead_014'];
  // Every written reply takes 30 ms on the wire from the moment `slow` is set: replies in flight at once are counted.
  let active = 0, peak = 0, slow = false;
  const inner = w.fetch;
  w.fetch = async (url, init = {}) => {
    const post = slow && String(init.method || 'GET').toUpperCase() === 'POST' && /\/messages$/.test(new URL(String(url)).pathname);
    if (!post) return inner(url, init);
    active++; peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 30));
    try { return await inner(url, init); } finally { active--; }
  };
  const p1 = watcher(w, dir, { leads, concurrency: 3 });
  assert.ok((await p1.runOnce()).ok);
  const before = Object.fromEntries(leads.map(id => [id, w.outbound(id).length]));
  slow = true;
  w.twin.inbound('lead_019', 'whatsapp', 'Merhaba, Founder Pass fiyatı ne kadar?');
  w.twin.inbound('lead_016', 'whatsapp', 'Hi, what does the Community Pass include?');
  w.twin.inbound('lead_014', 'whatsapp', 'İade politikası nedir?');
  assert.ok((await p1.runOnce()).ok);
  assert.ok((await p1.runOnce()).ok);
  for (const id of leads) assert.equal(w.outbound(id).length, before[id] + 1, `${id}: one reply to its message`);
  assert.ok(peak >= 2, `the replies went out side by side (peak ${peak})`);
  await p1.stop();
  const p2 = watcher(w, dir, { leads, concurrency: 3 });
  assert.ok((await p2.runOnce()).ok);
  assert.ok((await p2.runOnce()).ok);
  for (const id of leads) assert.equal(w.outbound(id).length, before[id] + 1, `${id}: not answered again after a restart`);
  assert.deepEqual(w.twin.state.audit.filter(a => a.kind === 'blocked_contact'), []);
  await p2.stop();
});

// Reviewer finding, 29.11: an inbound message the agent could not answer because the API was down was still saved as
// handled, so the customer stayed unanswered across restarts. Now it is offered again until it is answered, once.
test('a written message that cannot be answered during an outage is answered once the API is back, exactly once', async () => {
  const w = world({ kind: 'hidden', runId: 'run_outage_inbound' });
  const dir = tmpDir();
  // (the wrapper is installed before the watcher: its client keeps the fetch it was created with)
  let down = false;
  const inner = w.fetch;
  w.fetch = async (url, init = {}) => {
    const post = String(init.method || 'GET').toUpperCase() === 'POST' && /\/messages$/.test(new URL(String(url)).pathname);
    if (down && post) return new Response(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'down', retryable: true } }), { status: 503, headers: { 'content-type': 'application/json' } });
    return inner(url, init);
  };
  const p = watcher(w, dir, { leads: ['lead_019'], concurrency: 2 });
  assert.ok((await p.runOnce()).ok);
  const before = w.outbound('lead_019').length;
  down = true;
  w.twin.inbound('lead_019', 'whatsapp', 'Merhaba, Founder Pass fiyatı ne kadar?');
  const inboundEv = w.twin.state.events.find(e => e.event_type === 'message.received' && e.lead_id === 'lead_019');
  await p.runOnce();
  await p.runOnce();
  assert.equal(w.outbound('lead_019').length, before, 'nothing went out while the API was down');
  assert.ok(!(readState(dir, 'run_outage_inbound').events.seen || []).includes(inboundEv.event_id), 'the unanswered message was not saved as handled');
  down = false;
  assert.ok((await p.runOnce()).ok);
  assert.ok((await p.runOnce()).ok);
  assert.equal(w.outbound('lead_019').length, before + 1, 'answered once the API is back, exactly once');
  await p.stop();
});

// Security review of the outage retry (29.11): a reply the server accepted but whose answer was lost must not be sent
// twice. The retry checks the server first; when that check cannot be made, it waits instead of answering.
test('outage retry: a reply the server took but did not confirm is not sent again; an unreadable check waits', async () => {
  const w = world({ kind: 'hidden', runId: 'run_lost_reply' });
  const dir = tmpDir();
  let mode = 'up'; // up | lose (POST reaches the server, the answer is lost) | blind (GET /messages fails)
  const inner = w.fetch;
  w.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase(), path = new URL(String(url)).pathname;
    const err = () => new Response(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'down', retryable: true } }), { status: 503, headers: { 'content-type': 'application/json' } });
    if (mode === 'lose' && method === 'POST' && /\/messages$/.test(path)) { await inner(url, init); return err(); }
    if (mode === 'blind' && method === 'GET' && /\/messages$/.test(path)) return err();
    return inner(url, init);
  };
  const p = watcher(w, dir, { leads: ['lead_019'], concurrency: 2 });
  assert.ok((await p.runOnce()).ok);
  const before = w.outbound('lead_019').length;
  mode = 'lose';
  w.twin.inbound('lead_019', 'whatsapp', 'Merhaba, Founder Pass fiyatı ne kadar?');
  await p.runOnce();
  const afterLost = w.outbound('lead_019').length;
  assert.ok(afterLost > before, 'the reply reached the server although the agent saw an error');
  mode = 'blind';
  await p.runOnce();
  await p.runOnce();
  assert.equal(w.outbound('lead_019').length, afterLost, 'while the check cannot be made, nothing more is sent');
  mode = 'up';
  assert.ok((await p.runOnce()).ok);
  assert.ok((await p.runOnce()).ok);
  assert.equal(w.outbound('lead_019').length, afterLost, 'the server shows the reply, so it is not sent a second time');
  await p.stop();
});

// 29.11: six investors had one call each at 10:58 that the watcher never answered (the disk with the repo dropped out);
// the server shows the call, so every later process counted them as contacted and never offered them anything.
// --rework works such leads once more, once, with every rule intact.
test('--rework works a listed lead once more (a call our side cut short), once only; a lead with an order is never reworked', async () => {
  const w = world({ kind: 'hidden', runId: 'run_rework' });
  const dir = tmpDir();
  const p1 = watcher(w, dir, { leads: ['lead_019', 'lead_014'] });
  assert.ok((await p1.runOnce()).ok);
  await p1.stop();
  const sims = id => w.sims(id).length + w.outbound(id).length; // contacts: calls and written messages
  const before = { a: sims('lead_019'), b: sims('lead_014') };
  const hasOrder = id => w.twin.state.orders && [...(w.twin.state.orders.values ? w.twin.state.orders.values() : w.twin.state.orders)].some(o => o.lead_id === id && o.state !== 'cancelled');
  const p2 = watcher(w, dir, { leads: ['lead_019', 'lead_014'], rework: ['lead_019', 'lead_014'] });
  assert.ok((await p2.runOnce()).ok);
  await p2.stop();
  for (const [id, k] of [['lead_019', 'a'], ['lead_014', 'b']]) {
    if (hasOrder(id)) assert.equal(sims(id), before[k], `${id} has an order: not reworked`);
    // worked once more: a new call (plus its one written recap) or one written message, never more than that
    else assert.ok(sims(id) > before[k] && sims(id) <= before[k] + 2, `${id} was worked once more (${before[k]} → ${sims(id)} contacts)`);
  }
  const after2 = { a: sims('lead_019'), b: sims('lead_014') };
  const p3 = watcher(w, dir, { leads: ['lead_019', 'lead_014'], rework: ['lead_019', 'lead_014'] });
  assert.ok((await p3.runOnce()).ok);
  await p3.stop();
  assert.deepEqual({ a: sims('lead_019'), b: sims('lead_014') }, after2, 'a lead is reworked once per run, not at every restart');
  assert.deepEqual(w.twin.state.audit.filter(a => a.kind === 'blocked_contact'), []);
});

// Live 29.11: the organizers' server sends consent.revoked as { payload: { scope: 'channel', channel: 'voice' } }; the
// watcher read ev.data, found no channel and closed ALL contact for 61 customers who had only declined calls.
test('a consent event in the server\'s payload shape closes only that channel; scope all closes everything', async () => {
  const { createWatcher } = require('../src/gc/serve');
  const w = world({ kind: 'hidden', runId: 'run_payload_consent' });
  const dir = tmpDir();
  const p = watcher(w, dir, { leads: ['lead_019'] });
  assert.ok((await p.runOnce()).ok);
  const c = p.context;
  const ev = (id, payload) => ({ event_id: id, event_type: 'consent.revoked', lead_id: 'lead_019', sequence: 1e6, occurred_at: new Date().toISOString(), payload });
  await p.handleEventForTest?.(ev('e_voice', { scope: 'channel', channel: 'voice' }));
  assert.equal(typeof p.handleEventForTest, 'function', 'the watcher exposes its event handler for tests');
  assert.deepEqual(readState(dir, 'run_payload_consent').leads.lead_019.closed, ['voice']);
  await p.handleEventForTest(ev('e_all', { scope: 'all' }));
  assert.ok(readState(dir, 'run_payload_consent').leads.lead_019.closed.includes('all'));
  await p.stop();
  void c; void createWatcher;
});
