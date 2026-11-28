'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStore } = require('../src/store');
const { send, confirmOrder } = require('../src/gateway');
const { createLLM } = require('../src/llm');
const { guard, renderPrices } = require('../src/price-guard');
const { promiseFilter } = require('../src/rules');
const quote = { id: 'Q1', lead_id: 'L1', day: 1, valid_until_day: 3, ticket: 'standard', price: 400,
  unit_price: 100, price_basis: 'group_total', currency: 'USD', group_size: 4 };
function setup(t, path = ':memory:') {
  const s = openStore(path); t.after(() => { if (s.db.isOpen) s.close(); });
  s.upsertLead({ id: 'L1', card: { readiness_0_100: 90, preferred_channel: 'whatsapp' } });
  s.addMessage({ lead_id: 'L1', channel: 'call', day: 1, dir: 'in', text: 'Hello' });
  s.recordQuote(quote);
  s.addMessage({ lead_id: 'L1', channel: 'call', day: 1, dir: 'out', text: 'Offer', meta: { quote_id: 'Q1' } });
  return s;
}
const req = patch => ({ lead_id: 'L1', channel: 'call', day: 1, text: 'Hello again', ...patch });
const order = patch => ({ lead_id: 'L1', channel: 'call', day: 1, quote_id: 'Q1', ...patch });
const verifier = () => createLLM({ provider: 'fake', responses: () => ({ yes: true }) });
function yes(s, text = 'yes', detail = {}) {
  s.addMessage({ lead_id: 'L1', channel: 'call', day: 1, dir: 'in', text, intent: 'yes', meta: { intent_detail: { quote_id: 'Q1', ...detail } } });
}
test('case 1: only unconditional consent bound to the current valid quote can order', async t => {
  for (const [text, detail, patch] of [
    ['yes, send the offer to my email', {}, {}], ['yes if my cofounder comes', {}, {}],
    ['evet ama önce eşimle konuşayım', {}, {}], ['yes', { condition: 'partner approval' }, {}],
    ['yes', { quote_id: 'different' }, {}], ['yes', { quote_id: null }, {}], ['yes', {}, { day: 4 }],
  ]) {
    const s = setup(t); yes(s, text, detail); let calls = 0;
    const result = await confirmOrder(s, order(patch), async () => { calls++; return {}; }, verifier());
    assert.equal(result.ok, false, `${text}: ${JSON.stringify(detail)} ${JSON.stringify(patch)}`);
    assert.equal(calls, 0);
  }
  const s = setup(t); yes(s);
  s.recordQuote({ ...quote, id: 'Q2' });
  s.addMessage({ lead_id: 'L1', channel: 'call', day: 1, dir: 'out', text: 'New offer', meta: { quote_id: 'Q2' } });
  assert.equal((await confirmOrder(s, order(), async () => ({}), verifier())).ok, false);
  const good = setup(t); yes(good);
  assert.equal((await confirmOrder(good, order(), async () => ({}), verifier())).ok, true);
});
test('case 2: typed price units cannot turn group totals into per-person prices', () => {
  for (const text of ['400 USD per person', 'Per person: [[PRICE:Q1]]', '[[PRICE:Q1:group_total]] per person',
    'Kişi başı 400 USD', '400 USD с человека']) assert.equal(guard(text, [quote]).ok, false, text);
  assert.equal(renderPrices('[[PRICE:Q1:group_total]]', [quote]), '400 USD group total (4 people)');
  assert.equal(renderPrices('[[PRICE:Q1:per_person]]', [quote]), '100 USD per person');
  assert.equal(guard('[[PRICE:Q1:per_person]]', [quote]).ok, true);
  assert.equal(guard('[[PRICE:Q1:group_total]] and [[PRICE:Q1:per_person]]', [quote]).ok, true);
  assert.equal(guard('[[PRICE:Q1:per_person]]', [{ ...quote, unit_price: undefined }]).ok, false);
});
test('case 3: promises without guarantee keywords are blocked', async t => {
  for (const text of ['investor intros are yours', 'you will meet 5 VCs', "You'll meet investors", 'yatırımcılarla görüşmeniz kesin']) {
    assert.equal(promiseFilter(text).ok, false, text);
    const s = setup(t); let calls = 0;
    assert.equal((await send(s, req({ text }), async () => { calls++; return {}; })).reason, 'promise');
    assert.equal(calls, 0);
  }
  for (const text of ['You may apply for investor introductions.', 'We cannot guarantee investor meetings.', 'Investor intros are not guaranteed.']) assert.equal(promiseFilter(text).ok, true, text);
});
test('case 4: next-day retries reuse persisted key AND exact payload for sends and orders', async t => {
  for (const kind of ['send', 'order']) {
    const s = setup(t); yes(s); const seen = [];
    const transport = async (body, opts) => { seen.push({ body, key: opts.idempotencyKey });
      if (seen.length === 1) { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; } return { order_id: 'O1' }; };
    const action = patch => kind === 'send' ? send(s, req(patch), transport) : confirmOrder(s, order(patch), transport, verifier());
    const first = await action({}); assert.equal(first.uncertain, true);
    const retry = await action({ day: 2, retry: true, idempotencyKey: first.key });
    assert.equal(retry.ok, true, kind); assert.deepEqual(seen[1], seen[0]);
    assert.deepEqual(s.getIdem(first.key).request, seen[0].body);
  }
});
test('case 5: lost SQLite ask reservation stops the send; concurrent channels share one ask', async t => {
  const s = setup(t); let calls = 0;
  const reserve = s.markAskedToBuy;
  s.markAskedToBuy = id => { reserve(id); return false; }; // Simulate another worker winning the reservation.
  assert.equal((await send(s, req({ ask_to_buy: true }), async () => { calls++; return {}; })).ok, false);
  assert.equal(calls, 0);
  const concurrent = setup(t);
  const results = await Promise.all(['call', 'whatsapp'].map(channel => send(concurrent,
    req({ channel, text: 'Would you like to buy?', ask_to_buy: true }), async () => { calls++; return {}; })));
  assert.equal(results.filter(r => r.ok).length, 1); assert.equal(calls, 1);
});
test('case 6: next-week permission, preferred channel and not-before date are separate', async t => {
  const s = setup(t); let calls = 0;
  s.addMessage({ lead_id: 'L1', channel: 'call', day: 1, dir: 'in', text: 'Write me on WhatsApp next week' });
  assert.equal(s.getLead('L1').paused_until_day, 8);
  assert.equal(s.getLead('L1').card.preferred_channel, 'whatsapp');
  assert.equal(s.getChannelState('L1', 'whatsapp').permission, 'granted');
  assert.equal(s.getChannelState('L1', 'call').permission, 'unknown');
  const transport = async () => { calls++; return {}; };
  assert.equal((await send(s, req({ channel: 'whatsapp' }), transport)).reason, 'paused');
  assert.equal((await send(s, req({ channel: 'whatsapp', day: 7 }), transport)).reason, 'paused');
  assert.equal((await send(s, req({ channel: 'whatsapp', day: 8 }), transport)).ok, true);
  assert.equal(calls, 1);
});
test('case 7: opt-out event after preparation prevents dispatch; dispatch starts under transaction', async t => {
  const s = setup(t); const transaction = s.transaction; let injected = false, calls = 0;
  s.transaction = fn => {
    const value = transaction(fn);
    if (!injected && s.logs('L1').some(l => l.kind === 'send_attempt')) {
      injected = true;
      s.recordEvent({ event_id: 'fresh-stop', kind: 'channel_opt_out', lead_id: 'L1', channel: 'call', day: 1 });
    }
    return value;
  };
  const result = await send(s, req(), async () => { calls++; return {}; });
  assert.equal(result.reason, 'channel_opted_out'); assert.equal(calls, 0);
  const good = setup(t);
  await send(good, req(), async () => { assert.equal(good.db.isTransaction, true); return {}; });
});

test('case 4 persistence: reopen SQLite, retry an offer, then bind its reply to the same quote', async t => {
  const { mkdtempSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os'); const { join } = require('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'gc-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.sqlite'); const firstStore = setup(t, file);
  let original;
  const first = await send(firstStore, req({ text: 'Offer [[PRICE:Q1:group_total]]', ask_to_buy: true }), async (body, options) => {
    original = { body, key: options.idempotencyKey }; throw new Error('Timeout');
  });
  firstStore.close(); const reopened = openStore(file); t.after(() => reopened.close());
  const retry = await send(reopened, req({ day: 2, retry: true, idempotencyKey: first.key, text: 'Changed draft must not replace original' }), async (body, options) => {
    assert.deepEqual({ body, key: options.idempotencyKey }, original);
    return { reply: { text: 'yes' } };
  });
  assert.equal(retry.ok, true);
  assert.equal(reopened.lastInbound('L1').meta.intent_detail.quote_id, 'Q1');
  assert.equal((await confirmOrder(reopened, order({ day: 2 }), async () => ({}), verifier())).ok, true);
});

test('case 5 SQLite concurrency: independent worker connections can reserve only one ask', async t => {
  const { Worker } = require('node:worker_threads');
  const { mkdtempSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os'); const { join } = require('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'gc-ask-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.sqlite'); const s = setup(t, file);
  const barrier = new SharedArrayBuffer(4);
  const workers = ['call', 'whatsapp'].map(channel => new Worker(`
    const {parentPort,workerData:d}=require('node:worker_threads');
    const s=require(d.store).openStore(d.file); const {send}=require(d.gateway);
    const flag=new Int32Array(d.barrier); const snapshot=s.getLead('L1');
    parentPort.postMessage({ready:true}); Atomics.wait(flag,0,0);
    let calls=0;
    send(s,{lead_id:'L1',channel:d.channel,day:1,text:'Would you like to buy?',ask_to_buy:true},async()=>{calls++;return {};})
      .then(result=>{s.close();parentPort.postMessage({result,calls,snapshot:snapshot.asked_to_buy});});
  `, { eval: true, workerData: { file, channel, barrier, store: require.resolve('../src/store'), gateway: require.resolve('../src/gateway') } }));
  t.after(async () => { await Promise.all(workers.map(w => w.terminate())); });
  let ready = 0;
  const results = await Promise.all(workers.map(worker => new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', message => {
      if (message.ready) { if (++ready === 2) { Atomics.store(new Int32Array(barrier), 0, 1); Atomics.notify(new Int32Array(barrier), 0); } }
      else resolve(message);
    });
  })));
  assert.ok(results.every(r => r.snapshot === 0));
  assert.equal(results.reduce((n, r) => n + r.calls, 0), 1);
  assert.equal(results.filter(r => r.result.ok).length, 1);
  assert.equal(s.getLead('L1').asked_to_buy, 1);
});

test('case 6 permission cannot reopen an opted-out channel; case 7 duplicate events stay idempotent', t => {
  const s = setup(t);
  const event = { event_id: 'stop-wa', lead_id: 'L1', channel: 'whatsapp', day: 1, kind: 'channel_opt_out' };
  assert.equal(s.recordEvent(event), true); assert.equal(s.recordEvent(event), false);
  s.addMessage({ lead_id: 'L1', channel: 'call', day: 1, dir: 'in', text: 'Write me on WhatsApp next week' });
  assert.equal(s.getChannelState('L1', 'whatsapp').permission, 'denied');
  assert.equal(s.getLead('L1').paused_until_day, 8);
  assert.equal(s.logs('L1').filter(l => l.kind === 'opt_out').length, 1);
});

test('subscription LimitError escapes order verifier so the hourly caller can stop', async t => {
  const { LimitError } = require('../src/llm'); const s = setup(t); yes(s);
  await assert.rejects(confirmOrder(s, order(), async () => { assert.fail('must not order'); },
    { complete: async () => { throw new LimitError(); } }), LimitError);
});
