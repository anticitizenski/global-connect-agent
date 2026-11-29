'use strict';

// The jury console's read-only live adapter (mockup/server/live.js): parsers, the shadow-mode reading of a decision,
// the trace picked by run id, and the request guard (GET only, never /dev, capped per minute). No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const load = () => import(path.join(__dirname, '..', 'mockup', 'server', 'live.js'));

test('watcher status line: numbers in both line formats', async () => {
  const { parseWatchLine } = await load();
  const a = parseWatchLine('[serve 2026-11-29T09:29:28.520Z] run 543d32f0 kind dev · leads worked 667/1000 · orders 303 · pending 333 · audit 0 · events 666, last message.received 4s ago · model 16 ok/0 late/0 fail, 9.6 s · api 169/min, paced 38× · minion shadow: 4 decisions, 75% agree with legacy · Decisions API 4 calls/0 failed/$0.0014 · handoffs 11');
  assert.equal(a.run_short, '543d32f0'); assert.equal(a.kind, 'dev'); assert.equal(a.leads_worked, 667); assert.equal(a.leads_total, 1000);
  assert.equal(a.orders, 303); assert.equal(a.audit, 0); assert.deepEqual(a.model, { ok: 16, late: 0, fail: 0, avg_s: 9.6 });
  assert.equal(a.api_per_min, 169); assert.deepEqual(a.minion, { mode: 'shadow', decisions: 4, agree_pct: 75 }); assert.equal(a.handoffs, 11);
  assert.deepEqual(a.last_event, { type: 'message.received', age_s: 4 }, 'the newest server event and its age');
  const b = parseWatchLine('[serve 2026-11-29T11:39:26.329Z] run 543d32f0 kind dev (HIDDEN) · leads worked 667/1000 · orders 305 · model 0 ok/0 late/0 fail · minion shadow: 0 decisions');
  assert.equal(b.last_event, null);
  assert.equal(b.hidden, true); assert.equal(b.minion.agree_pct, null); assert.equal(b.model.avg_s, null);
  assert.equal(parseWatchLine('--- watcher start ---'), null);
});

test('open-scenario check line', async () => {
  const { parseEvalLine } = await load();
  const e = parseEvalLine('2026-11-29 14:30:14 OK   run 543d32f0 · open scenarios 10 of 10 · policy 100 % · quote accuracy 100 % · consent attempts 0 · double orders 0 · audit entries 0');
  assert.equal(e.ok, true); assert.equal(e.passed, 10); assert.equal(e.total, 10); assert.equal(e.policy_pct, 100); assert.equal(e.audit_entries, 0);
  assert.equal(parseEvalLine('2026-11-29 14:40:19 FAIL run 543d32f0 · open scenarios 9 of 10').ok, false);
});

test('a shadow decision is read like scripts/explain.js: the rules move was sent, Minion only proposed', async () => {
  const { feedItem } = await load();
  const row = { lead_id: 'lead_715', turn: 3, at: 't', channel: 'whatsapp', mode: 'shadow', legacy_move: 'quote', customer_line: 'Tamam, ama fiyat ne kadar?',
    readiness: { p: 0.023, prev: 0, threshold: 0.08, contrib: [{ quote: 'Tamam, ama fiyat ne kadar?', delta: 0.014, signal: 's_asks_price' }, { quote: 'older line', delta: 0.2, signal: 's_defers' }] },
    decision: { move: 'answer', reason: 'below the line' }, foresight: { n_futures: 315, n_messages: 2146, ms: 18, candidates: [{ move: 'answer', blocked: null, outcomes: { buy: 0.04 } }, { move: 'x', blocked: { reason: 'r' }, outcomes: {} }] },
    prediction: { next_customer_en: 'How much?' } };
  const it = feedItem(row, 1);
  assert.equal(it.move.executed, 'quote'); assert.equal(it.move.by, 'rules'); assert.equal(it.move.minion, 'answer'); assert.equal(it.move.differs, true);
  assert.equal(it.prediction, null, 'a prediction made for an overruled move is not checkable');
  assert.deepEqual(it.heard.map((h) => h.signal), ['s_asks_price']);
  assert.equal(it.foresight.blocked, 1);
  const ctl = feedItem({ ...row, mode: 'control' }, 2);
  assert.equal(ctl.move.executed, 'answer'); assert.equal(ctl.move.by, 'minion'); assert.equal(ctl.prediction, 'How much?');
});

test('the trace follows the run id; an unknown run shows no older trace; test files are never runs', async () => {
  const { pickTrace } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-trace-'));
  const a = '543d32f0-c05f-4365-a131-81a468f40450.jsonl';
  for (const f of [a, 'run_twin_dev_0001.jsonl', 'handoffs-543d32f0-c05f-4365-a131-81a468f40450.jsonl']) fs.writeFileSync(path.join(dir, f), '');
  assert.equal(path.basename(pickTrace(dir, '543d32f0')), a);
  assert.equal(pickTrace(dir, 'aaaaaaaa-0000-0000-0000-000000000000'), null);
  assert.equal(path.basename(pickTrace(dir, null)), a);
});

test('the request guard: GET only, never /dev, at most N a minute, no key no call', async () => {
  const { Api } = await load();
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push([opts.method, url]); return { ok: true, status: 200, headers: new Map(), json: async () => ({}) }; };
  const api = new Api({ base: 'https://x/api/v1', key: 'k', max: 2, fetchImpl });
  await assert.rejects(api.get('/dev/evaluate'), /never called/);
  await api.get('/runs/current'); await api.get('/orders');
  await assert.rejects(api.get('/leads'), /budget/);
  assert.deepEqual(calls, [['GET', 'https://x/api/v1/runs/current'], ['GET', 'https://x/api/v1/orders']]);
  await assert.rejects(new Api({ base: 'b', key: '', fetchImpl }).get('/runs/current'), /GC_API_KEY/);
});

test('the request guard keeps a reserve free at the moment a request is sent', async () => {
  const { Api } = await load();
  const fetchImpl = async () => ({ ok: true, status: 200, headers: new Map(), json: async () => ({}) });
  const api = new Api({ base: 'b', key: 'k', max: 4, fetchImpl });
  await Promise.all([api.get('/a', { reserve: 2 }), api.get('/b', { reserve: 2 })]);
  await assert.rejects(api.get('/c', { reserve: 2 }), /budget/, 'a third request would eat the reserve');
  await api.get('/runs/current'); // the run refresh still has room
});
