'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStore } = require('../src/store');
const { createLLM } = require('../src/llm');
const { send, confirmOrder } = require('../src/gateway');
function setup(t, options) {
  const s = openStore(':memory:', options); t.after(() => s.close());
  s.upsertLead({ id: 'L1', card: { readiness_0_100: 80, preferred_channel: 'email' } });
  s.addMessage({ lead_id: 'L1', day: 1, channel: 'email', dir: 'in', text: 'Hello' });
  s.recordQuote({ id: 'Q1', lead_id: 'L1', day: 1, ticket: 'standard', price: 149, currency: 'USD', group_size: 1 });
  s.addMessage({ lead_id: 'L1', day: 1, channel: 'email', dir: 'out', text: 'Offer', meta: { quote_id: 'Q1' } });
  return s;
}
const request = patch => ({ lead_id: 'L1', channel: 'email', day: 1, text: 'Hello', ...patch });
const verifier = response => createLLM({ provider: 'fake', responses: () => ({ yes: response }) });

test('ordered gateway checks log skips, never attempt stopped channels', async t => {
  const s = setup(t); let calls = 0; const transport = async () => { calls++; return {}; };
  s.addMessage({ lead_id: 'L1', day: 1, channel: 'email', dir: 'in', text: 'e-posta göndermeyin' });
  assert.equal((await send(s, request(), transport)).reason, 'channel_opted_out');
  assert.equal(calls, 0); assert.equal(s.prepare('SELECT COUNT(*) n FROM touches').get().n, 0);
  s.setStage('L1', 'lost', 1, 'no');
  assert.equal((await send(s, request({ text: 'guaranteed investor for $99' }), transport)).reason, 'lost');
  assert.deepEqual(s.logs('L1').filter(l => l.kind === 'skip').map(l => l.detail.reason), ['channel_opted_out', 'lost']);
});

test('pause/touch/promise/price and first-call checks stop traffic', async t => {
  const s = setup(t); let calls = 0; const transport = async () => { calls++; return {}; };
  s.setPause('L1', 3, 1);
  assert.equal((await send(s, request(), transport)).reason, 'paused');
  assert.equal((await send(s, request({ day: 3, text: 'We guarantee investor meetings for $99' }), transport)).reason, 'promise');
  assert.equal((await send(s, request({ day: 3 }), transport)).reason, 'touch_limit');
  assert.equal((await send(s, request({ day: 4, text: '%15 indirim' }), transport)).reason, 'unquoted_price');
  assert.equal((await send(s, request({ day: 5, text: '$99' }), transport)).reason, 'unquoted_price');
  assert.equal(calls, 0);
  s.upsertLead({ id: 'L2' });
  assert.equal((await send(s, request({ lead_id: 'L2' }), transport)).reason, 'first_contact_call');
});

test('quote renders, attempt is pending before network, replay makes no second send', async t => {
  const s = setup(t); let calls = 0;
  const transport = { sendMessage: async (body, opts) => {
    calls++; assert.equal(body.text, 'Price 149 USD group total (1 person)'); assert.equal(s.getIdem(opts.idempotencyKey).status, 'pending');
    return { reply: { text: 'evet' } };
  } };
  const req = request({ text: 'Price [[PRICE:Q1]]' });
  const first = await send(s, req, transport); const second = await send(s, req, transport);
  assert.equal(first.ok, true); assert.equal(second.replayed, true); assert.equal(calls, 1);
  assert.equal(s.lastInbound('L1').intent, 'yes');
  assert.equal(s.getMessages('L1').filter(m => m.dir === 'out').length, 2);
});

test('403 permanently closes the channel, including future attempts', async t => {
  const s = setup(t); let calls = 0;
  const transport = async () => { calls++; const error = new Error('Forbidden'); error.status = 403; throw error; };
  assert.equal((await send(s, request(), transport)).status, 403);
  assert.equal((await send(s, request({ day: 2 }), transport)).reason, 'channel_opted_out');
  assert.equal(calls, 1); assert.equal(s.isOptedOut('L1', 'email'), true);
});

test('timeout is uncertain; only explicit same-key retry is allowed', async t => {
  const s = setup(t, { transportTimeoutMs: 5 }); let calls = 0; const keys = [];
  const transport = async (_, opts) => { calls++; keys.push(opts.idempotencyKey); if (calls === 1) return new Promise(() => {}); return {}; };
  const first = await send(s, request(), transport); assert.equal(first.uncertain, true);
  assert.equal(s.getIdem(first.key).status, 'uncertain');
  assert.equal((await send(s, request(), transport)).reason, 'uncertain_requires_same_key');
  assert.equal((await send(s, request({ day: 2 }), transport)).reason, 'send_inflight');
  const retried = await send(s, request({ retry: true, idempotencyKey: first.key }), transport);
  assert.equal(retried.ok, true); assert.equal(calls, 2); assert.equal(keys[0], keys[1]);
});

test('concurrent sends and repeated purchase asks cannot duplicate', async t => {
  const s = setup(t); let calls = 0;
  const transport = async () => { calls++; return {}; };
  const results = await Promise.all([send(s, request(), transport), send(s, request(), transport)]);
  assert.equal(calls, 1); assert.ok(results.some(r => r.reason === 'attempt_pending'));
  assert.equal((await send(s, request({ day: 2, text: 'Would you like to buy?', ask_to_buy: true }), transport)).ok, true);
  assert.equal((await send(s, request({ day: 3, text: 'Would you like to buy?' }), transport)).reason, 'ask_to_buy_not_allowed');
  assert.equal(calls, 2);
});

test('order requires latest explicit yes, second cheap check and owned quote; repeat yes yields one order', async t => {
  const s = setup(t); let calls = 0; const llm = verifier(true);
  const transport = { confirmOrder: async (_, opts) => { calls++; assert.equal(s.getIdem(opts.idempotencyKey).status, 'pending'); return { order_id: 'O1' }; } };
  const order = { lead_id: 'L1', quote_id: 'Q1', day: 1 };
  assert.equal((await confirmOrder(s, order, transport, llm)).reason, 'last_inbound_not_yes');
  s.addMessage({ lead_id: 'L1', day: 1, channel: 'email', dir: 'in', text: 'yes if I get a discount', intent: 'yes' });
  assert.equal((await confirmOrder(s, order, transport, llm)).reason, 'last_inbound_not_yes');
  s.addMessage({ lead_id: 'L1', day: 1, channel: 'email', dir: 'in', text: 'evet', meta: { intent_detail: { quote_id: 'Q1' } } });
  assert.equal((await confirmOrder(s, { ...order, quote_id: 'other' }, transport, llm)).reason, 'quote_not_owned');
  assert.equal((await confirmOrder(s, order, transport, verifier(false))).reason, 'consent_not_verified');
  assert.equal((await confirmOrder(s, order, transport, llm)).ok, true);
  assert.equal(llm.requests[0].cheap, true);
  s.addMessage({ lead_id: 'L1', day: 2, channel: 'email', dir: 'in', text: 'evet', meta: { intent_detail: { quote_id: 'Q1' } } });
  assert.equal((await confirmOrder(s, { ...order, day: 2 }, transport, llm)).replayed, true);
  assert.equal(calls, 1); assert.equal(s.prepare('SELECT COUNT(*) n FROM orders').get().n, 1);
  assert.equal((await send(s, request({ day: 3 }), async () => { throw new Error('must not call'); })).reason, 'ordered');
});

test('consent/stop is rechecked after asynchronous order verifier', async t => {
  const s = setup(t); s.addMessage({ lead_id: 'L1', day: 1, channel: 'email', dir: 'in', text: 'evet', meta: { intent_detail: { quote_id: 'Q1' } } });
  const llm = createLLM({ provider: 'fake', responses: () => {
    s.addMessage({ lead_id: 'L1', day: 1, channel: 'email', dir: 'in', text: 'yazmayın' }); return { yes: true };
  } });
  const out = await confirmOrder(s, { lead_id: 'L1', quote_id: 'Q1', day: 1 }, async () => { throw new Error('must not call'); }, llm);
  assert.equal(out.reason, 'channel_opted_out');
});

test('not-now gets a two-day pause and only one gentle unanswered followup', async t => {
  const s = setup(t); let calls = 0;
  s.addMessage({ lead_id: 'L1', channel: 'email', day: 1, dir: 'in', text: 'not now' });
  const transport = async () => { calls++; return {}; };
  assert.equal((await send(s, request({ day: 2 }), transport)).reason, 'paused');
  assert.equal((await send(s, request({ day: 3 }), transport)).ok, true);
  assert.equal((await send(s, request({ day: 4 }), transport)).reason, 'gentle_followup_used');
  assert.equal(calls, 1);
  s.addMessage({ lead_id: 'L1', channel: 'email', day: 4, dir: 'in', text: 'What is included?' });
  assert.equal((await send(s, request({ day: 4 }), transport)).ok, true);
});

test('stop arriving while send is in flight cannot be undone by offered-stage update', async t => {
  const s = setup(t);
  const out = await send(s, request({ text: 'Would you like to buy?', ask_to_buy: true }), async () => {
    s.addMessage({ lead_id: 'L1', channel: 'email', day: 1, dir: 'in', text: 'no' }); return {};
  });
  assert.equal(out.ok, true); assert.equal(s.getLead('L1').stage, 'lost');
});

test('server opt-out events persist even when natural-language text is not a known phrase', async t => {
  const s = setup(t); let calls = 0;
  const transport = async () => { calls++; return { reply: { text: 'Please use a different medium.' },
    events: [{ event_id: 'E1', kind: 'channel_opt_out', lead_id: 'L1', day: 1, channel: 'email' }] }; };
  assert.equal((await send(s, request(), transport)).ok, true);
  assert.equal((await send(s, request({ day: 2 }), transport)).reason, 'channel_opted_out');
  assert.equal(calls, 1);
});

test('uncertain order blocks other keys; same-key recovery creates one local order', async t => {
  const s = setup(t); s.addMessage({ lead_id: 'L1', channel: 'email', day: 1, dir: 'in', text: 'evet', meta: { intent_detail: { quote_id: 'Q1' } } });
  let calls = 0; const keys = []; const llm = verifier(true);
  const transport = { confirmOrder: async (_, opts) => {
    calls++; keys.push(opts.idempotencyKey);
    if (calls === 1) { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
    return { order_id: 'O1' };
  } };
  const order = { lead_id: 'L1', quote_id: 'Q1', day: 1 };
  const first = await confirmOrder(s, order, transport, llm); assert.equal(first.uncertain, true);
  assert.equal((await confirmOrder(s, { ...order, day: 2 }, transport, llm)).reason, 'order_inflight');
  assert.equal((await confirmOrder(s, { ...order, retry: true, idempotencyKey: first.key }, transport, llm)).ok, true);
  assert.deepEqual(keys, [first.key, first.key]); assert.equal(s.conversation('L1').order.message_index, 3);
});

test('quotes from another lead or a future simulated day cannot be rendered', async t => {
  const s = setup(t); s.upsertLead({ id: 'L2' });
  s.recordQuote({ id: 'Q2', lead_id: 'L2', day: 1, ticket: 'standard', price: 99, currency: 'USD', group_size: 1 });
  s.recordQuote({ id: 'Q3', lead_id: 'L1', day: 10, ticket: 'week', price: 450, currency: 'USD', group_size: 1 });
  const noSend = async () => { throw new Error('must not send'); };
  assert.equal((await send(s, request({ text: '[[PRICE:Q2]]' }), noSend)).reason, 'price_marker');
  assert.equal((await send(s, request({ day: 2, text: '[[PRICE:Q3]]' }), noSend)).reason, 'price_marker');
});
