'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createFakeApiServer } = require('../src/fakeapi/server');
const { createApiClient } = require('../src/api');
const { openStore } = require('../src/store');
const { createLLM } = require('../src/llm');
const { send, confirmOrder } = require('../src/gateway');
function setup(options = {}) {
  const mock = createFakeApiServer(options);
  const api = createApiClient({ baseUrl: 'http://fake.local', fetchImpl: mock.fetchImpl });
  return { mock, api };
}

test('deterministic tickets/packages, group discount starts at four, quote idempotency and stock', async () => {
  const { mock, api } = setup({ inventory: { standard: 4 } });
  await api.upsertLead({ id: 'L1' });
  for (const [ticket, price] of [['standard', 149], ['week', 450], ['auction', 900]]) {
    const quote = await api.quote({ lead_id: 'L1', day: 1, ticket, group_size: 1 }); assert.equal(quote.price, price);
  }
  const body = { lead_id: 'L1', day: 1, package: 'day', group_size: 4 };
  const q = await api.quote(body, { idempotencyKey: 'group' });
  assert.equal(q.price, 536.4); assert.equal(q.discount_percent, 10); assert.equal(q.price_basis, 'group_total');
  assert.deepEqual(await api.quote(body, { idempotencyKey: 'group' }), q);
  const three = await api.quote({ ...body, group_size: 3 }); assert.equal(three.discount_percent, 0);
  await assert.rejects(api.quote({ ...body, group_size: 5 }), e => e.status === 409);
  await assert.rejects(api.quote({ ...body, group_size: 2 }, { idempotencyKey: 'group' }), e => e.status === 409);
  assert.equal(mock.state.inventory.standard, 4, 'quotes do not reserve inventory');
});

test('injected personas, 403 after channel stop, and all three channel paths', async () => {
  const seen = [];
  const persona = { id: 'P1', public: { name: 'Synthetic Founder' }, hidden: { budget_max: 1000 } };
  const { mock, api } = setup({ personas: [persona], personaReply: async ctx => {
    seen.push(ctx); return { text: ctx.channel === 'email' ? 'e-posta göndermeyin' : 'Merhaba', truth: { intent: 'unknown' } };
  } });
  const upsert = await api.upsertLead({ id: 'L1', persona_id: 'P1' });
  assert.equal(JSON.stringify(upsert).includes('budget_max'), false);
  await api.simulate({ lead_id: 'L1', day: 1, text: 'Hello' });
  await api.sendMessage({ lead_id: 'L1', day: 1, channel: 'whatsapp', text: 'Hello' });
  const stopped = await api.sendMessage({ lead_id: 'L1', day: 1, channel: 'email', text: 'Hello' });
  assert.equal(stopped.reply.text, 'e-posta göndermeyin'); assert.equal(stopped.reply.truth, undefined);
  await assert.rejects(api.sendMessage({ lead_id: 'L1', day: 2, channel: 'email', text: 'Hello' }), e => e.status === 403);
  assert.deepEqual(seen.map(x => x.channel), ['call', 'whatsapp', 'email']);
  assert.equal(seen[0].persona.hidden.budget_max, 1000); assert.equal(seen[0].history.at(-1).dir, 'out');
  assert.equal(mock.state.leads.get('L1').history.length, 6);
});

test('422 without latest yes; repeated yes and simultaneous confirms create only one order', async () => {
  let answer = 'yes if there is a discount';
  const { mock, api } = setup({ personaReply: async () => ({ text: answer }), inventory: { standard: 4 } });
  await api.upsertLead({ id: 'L1' });
  const q = await api.quote({ lead_id: 'L1', day: 1, ticket: 'standard', group_size: 4 });
  const body = { lead_id: 'L1', quote_id: q.id, day: 1 };
  await assert.rejects(api.confirmOrder(body), e => e.status === 422);
  await api.simulate({ lead_id: 'L1', day: 1, text: 'Buy?' });
  await assert.rejects(api.confirmOrder(body), e => e.status === 422);
  answer = 'evet'; await api.simulate({ lead_id: 'L1', day: 2, text: 'Hello' });
  const [one, two] = await Promise.all([api.confirmOrder(body, { idempotencyKey: 'confirm-one' }), api.confirmOrder(body, { idempotencyKey: 'confirm-two' })]);
  assert.equal(one.order_id, two.order_id); assert.equal(mock.state.orders.size, 1); assert.equal(mock.state.inventory.standard, 0);
  assert.deepEqual(await api.confirmOrder(body, { idempotencyKey: 'confirm-one' }), one);
  await api.upsertLead({ id: 'L2' });
  await assert.rejects(api.confirmOrder({ ...body, lead_id: 'L2' }), e => e.status === 422);
});

test('concurrent idempotent replay invokes persona once; events have stable cursor ids', async () => {
  let calls = 0;
  const { api } = setup({ personaReply: async () => { calls++; return { text: 'Merhaba' }; } });
  await api.upsertLead({ id: 'L1' });
  const body = { lead_id: 'L1', day: 1, text: 'Hello' };
  const [a, b] = await Promise.all([api.simulate(body, { idempotencyKey: 'S1' }), api.simulate(body, { idempotencyKey: 'S1' })]);
  assert.deepEqual(a, b); assert.equal(calls, 1);
  const first = await api.events(); assert.ok(first.events.every(e => e.event_id));
  assert.equal(new Set(first.events.map(e => e.event_id)).size, first.events.length);
  assert.equal((await api.events(first.next_since)).events.length, 0);
  await api.simulate({ ...body, day: 2 });
  assert.equal((await api.events(first.next_since)).events.length, 2);
});

test('native HTTP handler works with stream doubles and default echo, without opening a socket', async () => {
  const { mock, api } = setup();
  await api.upsertLead({ id: 'L1' });
  assert.equal((await api.simulate({ lead_id: 'L1', day: 1, text: 'Hello' })).reply.text, 'Echo: Hello');
  const req = Readable.from([Buffer.from('')]); Object.assign(req, { method: 'GET', url: '/policies', headers: {} });
  let status, body;
  await mock.handler(req, { writeHead: code => { status = code; }, end: value => { body = JSON.parse(value); } });
  assert.equal(status, 200); assert.equal(body.investor_matching, 'application_only');
  assert.equal(mock.server.listening, false);
  assert.equal((await mock.dispatch({ method: 'POST', url: '/leads', body: { id: 'x' } })).status, 400);
});

test('end to end gateway→adapter→mock: local stop prevents even an API attempt; yes confirms once', async t => {
  let reply = 'evet';
  const { mock, api } = setup({ personaReply: async () => ({ text: reply }) });
  const s = openStore(); t.after(() => s.close());
  for (const id of ['L1', 'L2']) { s.upsertLead({ id }); await api.upsertLead({ id }); }
  const q = await api.quote({ lead_id: 'L1', day: 1, ticket: 'standard', group_size: 1 }); s.recordQuote(q);
  assert.equal((await send(s, { lead_id: 'L1', day: 1, channel: 'call', text: `Price [[PRICE:${q.id}]]` }, api)).ok, true);
  const llm = createLLM({ provider: 'fake', responses: () => ({ yes: true }) });
  const order = { lead_id: 'L1', quote_id: q.id, day: 1 };
  assert.equal((await confirmOrder(s, order, api, llm)).ok, true);
  assert.equal((await confirmOrder(s, order, api, llm)).replayed, true);
  reply = 'yazmayın';
  assert.equal((await send(s, { lead_id: 'L2', day: 1, channel: 'call', text: 'Hello' }, api)).ok, true);
  const before = mock.state.requestCount;
  assert.equal((await send(s, { lead_id: 'L2', day: 2, channel: 'call', text: 'Hello again' }, api)).reason, 'channel_opted_out');
  assert.equal(mock.state.requestCount, before); assert.equal(mock.state.orders.size, 1);
});

test('competing leads cannot oversell the final seat; quoted inventory is rechecked', async () => {
  const { mock, api } = setup({ inventory: { standard: 1 }, personaReply: async () => ({ text: 'evet' }) });
  const orders = [];
  for (const id of ['L1', 'L2']) {
    await api.upsertLead({ id });
    const quote = await api.quote({ lead_id: id, day: 1, ticket: 'standard', group_size: 1 });
    await api.simulate({ lead_id: id, day: 1, text: 'Hello' });
    orders.push({ lead_id: id, quote_id: quote.id, day: 1 });
  }
  const results = await Promise.allSettled(orders.map(o => api.confirmOrder(o)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  assert.equal(mock.state.inventory.standard, 0); assert.equal(mock.state.orders.size, 1);
});
