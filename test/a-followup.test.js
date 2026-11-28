'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { openStore } = require('../src/store');
const { sellerTurn, TURN_SCHEMA, buildPrompt } = require('../src/seller');
const { TURKISH_STYLE } = require('../src/seller/prompt');
const { INITIAL_PLAYBOOK, INITIAL_RULES } = require('../src/seller/playbook');
const { createLLM } = require('../src/llm');
const { createApiClient } = require('../src/api');
const { createFakeApiServer } = require('../src/fakeapi/server');
const { send, confirmOrder, requestQuote, changeStage, receiveMessage, recordSellerTurn, flushLeadTrail } = require('../src/gateway');
const modelTurn = patch => ({ reply_text: 'Hangi gün size uyar?', reply_text_en: 'Which day works for you?',
  last_customer_text_en: 'Can you send the programme?', client_intent: 'question', intent_detail: {}, readiness_0_100: 80,
  card_patch: {}, ask_to_buy: false, request_quote: null, next_action: { type: 'call', channel: 'call', in_days: 1 }, ...patch });
const incoming = { lead_id: 'L1', day: 1, channel: 'call', dir: 'in', text: 'Programı paylaşır mısınız?' };
const request = patch => ({ lead_id: 'L1', day: 1, channel: 'call', text: 'Merhaba', ...patch });
function setup(t, options = {}) {
  const mock = createFakeApiServer({ personaReply: async () => ({ text: 'Yeni yanıt' }), ...options });
  const calls = [];
  const api = createApiClient({ baseUrl: 'http://fake.local', fetchImpl: async (url, init) => {
    calls.push({ url: new URL(url), method: init.method, body: init.body && JSON.parse(init.body), key: init.headers['Idempotency-Key'] });
    return mock.fetchImpl(url, init);
  } });
  const store = openStore(); t.after(() => store.close()); store.upsertLead({ id: 'L1' });
  return { store, api, mock, calls };
}

test('verbatim conditional Turkish block and version-one default; custom adaptive playbook stays injectable', t => {
  const expected = readFileSync(join(__dirname, '../docs/turkish-style.md'), 'utf8').split('```text\n')[1].split('\n```')[0];
  assert.equal(TURKISH_STYLE, expected);
  assert.match(buildPrompt({}), /apply whenever the customer writes Turkish/);
  assert.ok(buildPrompt({}).includes(expected));
  assert.ok(buildPrompt({}).includes(INITIAL_PLAYBOOK.text));
  assert.equal(INITIAL_RULES.length, 23);
  assert.match(buildPrompt({ playbook: { version: 2, text: 'CUSTOM TACTIC' } }), /CUSTOM TACTIC/);
  assert.ok(!buildPrompt({ playbook: 'CUSTOM' }).includes(INITIAL_PLAYBOOK.text));
  const s = openStore(); t.after(() => s.close());
  assert.equal(s.getPlaybook().version, 1); assert.equal(s.getPlaybook().text, INITIAL_PLAYBOOK.text);
  s.savePlaybook({ version: 2, text: 'Revised', created_day: 2 });
  assert.equal(s.getPlaybook().version, 2);
});

test('English mirrors use one model call and never retain a suppressed reply', async () => {
  const ctx = { day: 1, channel: 'call', history: [incoming] };
  const llm = createLLM({ provider: 'fake', responses: [modelTurn()] });
  const out = await sellerTurn(ctx, llm);
  assert.equal(out.reply_text_en, 'Which day works for you?');
  assert.equal(out.last_customer_text_en, 'Can you send the programme?');
  assert.equal(llm.requests.length, 1);
  assert.ok(TURN_SCHEMA.required.includes('reply_text_en')); assert.ok(TURN_SCHEMA.required.includes('last_customer_text_en'));
  for (const patch of [{ reply_text: 'Price $99' }, { ask_to_buy: true, readiness_0_100: 1 }, { client_intent: 'later' }]) {
    const turnContext = patch.client_intent === 'later' ? { ...ctx, history: [{ ...incoming, text: 'Merhaba' }] } : ctx;
    const result = await sellerTurn(turnContext, createLLM({ provider: 'fake', responses: [modelTurn(patch)] }));
    assert.equal(result.reply_text, ''); assert.equal(result.reply_text_en, '');
    assert.equal(result.last_customer_text_en, 'Can you send the programme?');
  }
  const stopped = await sellerTurn({ ...ctx, stage: 'lost', history: [{ ...incoming, meta: { en: 'Cached translation' } }] }, llm);
  assert.equal(stopped.last_customer_text_en, 'Cached translation'); assert.equal(stopped.reply_text_en, '');
  assert.equal(llm.requests.length, 1);
  const empty = await sellerTurn({ day: 1, channel: 'call' }, createLLM({ provider: 'fake', responses: [modelTurn()] }));
  assert.equal(empty.last_customer_text_en, '');
});

test('GET lead round trips CRM fields, nulls, missing ids, and hides persona internals', async t => {
  const { api } = setup(t, { personas: [{ id: 'P1', public: { name: 'Synthetic' }, hidden: { secret: 'HIDDEN' } }] });
  const payload = { id: 'L1', persona_id: 'P1', status: 'offered', note: 'A note', current_offer: { id: 'Q1', price: 149, currency: 'USD' } };
  await api.upsertLead(payload);
  const stored = (await api.getLead('L1')).lead;
  for (const field of ['id', 'status', 'note', 'current_offer']) assert.deepEqual(stored[field], payload[field]);
  assert.ok(!JSON.stringify(stored).includes('HIDDEN'));
  await api.upsertLead({ id: 'L1', current_offer: null }); assert.equal((await api.getLead('L1')).lead.current_offer, null);
  await assert.rejects(api.getLead('absent'), e => e.status === 404);
  await assert.rejects(api.getLead(''), e => e.status === 400);
});

test('gateway mirrors target original inbound, never future reply, and preserve metadata', async t => {
  const { store, api } = setup(t); await api.upsertLead({ id: 'L1' });
  const older = store.addMessage({ ...incoming, meta: { custom: 'keep' } });
  store.addMessage({ ...incoming, text: 'A newer message' });
  const out = await send(store, request({ reply_text_en: 'Hello', last_customer_text_en: 'Can you send the programme?', last_customer_message_id: older }), api);
  assert.equal(out.ok, true); assert.equal(out.crm.ok, true);
  const messages = store.getMessages('L1');
  assert.equal(messages[0].meta.en, 'Can you send the programme?'); assert.equal(messages[0].meta.custom, 'keep');
  assert.equal(messages[1].meta.en, undefined);
  assert.equal(messages.findLast(m => m.dir === 'out').meta.en, 'Hello');
  assert.equal(messages.at(-1).meta.en, undefined);
  recordSellerTurn(store, { lead_id: 'L1', last_customer_message_id: messages.at(-1).id, turn: { last_customer_text_en: 'New response' } });
  assert.equal(store.lastInbound('L1').meta.en, 'New response');
});

test('every call, message, quote, order and stage snapshot is written then read through API', async t => {
  const { store, api, calls } = setup(t, { personaReply: async () => ({ text: 'evet' }) });
  await api.upsertLead({ id: 'L1' }); calls.length = 0;
  const quoted = await requestQuote(store, { lead_id: 'L1', day: 1, ticket: 'standard', group_size: 1 }, api);
  assert.equal(quoted.crm.ok, true);
  const q = quoted.quote;
  const sent = await send(store, request({ text: `Fiyat [[PRICE:${q.id}]]`, reply_text_en: `Price [[PRICE:${q.id}]]` }), api);
  assert.equal(sent.crm.ok, true);
  assert.match(store.getMessages('L1').find(m => m.dir === 'out').meta.en, /149 USD group total/);
  const order = await confirmOrder(store, { lead_id: 'L1', day: 1, quote_id: q.id }, api,
    createLLM({ provider: 'fake', responses: [{ yes: true }] }));
  assert.equal(order.ok, true); assert.equal(order.crm.ok, true);
  const rows = store.prepare('SELECT * FROM crm_outbox ORDER BY id').all();
  assert.deepEqual(rows.map(r => r.action), ['quote', 'message', 'stage_change', 'message', 'call_result', 'order', 'stage_change']);
  assert.ok(rows.every(r => r.verified === 1));
  const crmCalls = calls.filter(c => c.url.pathname === '/leads');
  assert.equal(crmCalls.length, rows.length * 2);
  for (let i = 0; i < rows.length; i++) {
    assert.equal(crmCalls[i * 2].method, 'POST'); assert.equal(crmCalls[i * 2 + 1].method, 'GET');
    assert.equal(crmCalls[i * 2 + 1].url.searchParams.get('id'), 'L1');
    assert.deepEqual(crmCalls[i * 2].body, JSON.parse(rows[i].payload));
  }
  const final = (await api.getLead('L1')).lead;
  assert.equal(final.status, 'ordered'); assert.equal(final.current_offer.id, q.id);
  assert.equal(store.logs('L1').filter(l => l.kind === 'violation').length, 0);
});

test('standalone stages and external inbound stops flush immediately', async t => {
  const { store, api } = setup(t);
  assert.equal((await changeStage(store, { lead_id: 'L1', stage: 'needs_known', day: 1, note: 'Discovery complete' }, api)).crm.ok, true);
  assert.equal((await api.getLead('L1')).lead.status, 'needs_known');
  await receiveMessage(store, { ...incoming, text: 'hayır', meta: { en: 'No' } }, api);
  assert.equal((await api.getLead('L1')).lead.status, 'lost');
  assert.equal(store.pendingCrm().length, 0);
});

test('CRM readback compares nested values and missing fields, logs violation, leaves retryable snapshot', async t => {
  for (const corrupt of [lead => ({ ...lead, status: 'lost' }), lead => ({ ...lead, note: undefined }),
    lead => ({ ...lead, current_offer: { ...lead.current_offer, price: 1 } })]) {
    const { store, api } = setup(t); await api.upsertLead({ id: 'L1' });
    const broken = { ...api, getLead: async id => ({ lead: corrupt((await api.getLead(id)).lead) }) };
    const result = await requestQuote(store, { lead_id: 'L1', day: 1, ticket: 'standard', group_size: 1 }, broken);
    assert.equal(result.ok, true); assert.equal(result.crm.reason, 'crm_readback_mismatch');
    assert.equal(store.pendingCrm().length, 1);
    assert.equal(store.logs('L1').find(l => l.kind === 'violation').detail.reason, 'crm_readback_mismatch');
    assert.equal((await flushLeadTrail(store, api)).ok, true);
  }
});

test('failed CRM read survives restart; recovery uses same key without repeating customer action', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gc-a4-')); t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'state.sqlite');
  const { api, calls } = setup(t); await api.upsertLead({ id: 'L1' });
  let s = openStore(file); t.after(() => s.close()); s.upsertLead({ id: 'L1' });
  const broken = { ...api, getLead: async () => { throw new Error('Read unavailable'); } };
  const sent = await send(s, request({ reply_text_en: 'Hello' }), broken);
  assert.equal(sent.ok, true); assert.equal(sent.crm.ok, false);
  const entry = s.pendingCrm()[0];
  const sends = calls.filter(c => c.url.pathname === '/simulations').length;
  s.close(); s = openStore(file);
  assert.equal(s.getPlaybook().version, 1);
  assert.equal((await flushLeadTrail(s, api)).ok, true);
  assert.equal(calls.filter(c => c.url.pathname === '/simulations').length, sends);
  assert.equal(calls.filter(c => c.key === entry.idem_key).length, 2);
  assert.equal(s.pendingCrm().length, 0);
});

test('rollback discards action snapshots and concurrent flushes serialize write/read pairs', async t => {
  const { store, api, calls } = setup(t);
  assert.throws(() => store.transaction(() => { store.setStage('L1', 'called', 1); throw new Error('rollback'); }));
  assert.equal(store.pendingCrm().length, 0); assert.equal(store.getLead('L1').stage, 'new');
  store.setStage('L1', 'called', 1); store.setStage('L1', 'needs_known', 1);
  const results = await Promise.all([flushLeadTrail(store, api), flushLeadTrail(store, api)]);
  assert.ok(results.every(r => r.ok)); assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'POST', 'GET']);
  assert.equal((await api.getLead('L1')).lead.status, 'needs_known');
});

test('all Turkish closing variants stay subject to the single-ask gate', async () => {
  for (const reply_text of ['Bu paketi almak ister misiniz?', 'Bilet alımına geçelim mi?', 'Bu paketle devam edelim mi?']) {
    const out = await sellerTurn({ day: 1, channel: 'call', asked_to_buy: true },
      createLLM({ provider: 'fake', responses: [modelTurn({ reply_text, ask_to_buy: false })] }));
    assert.equal(out.ask_to_buy, false); assert.equal(out.reply_text, ''); assert.equal(out.reply_text_en, '');
  }
});

test('WhatsApp and email messages both write English metadata and verified CRM snapshots', async t => {
  const { store, api } = setup(t); await api.upsertLead({ id: 'L1' });
  for (const channel of ['whatsapp', 'email']) {
    await receiveMessage(store, { ...incoming, channel }, api);
    store.saveCard('L1', { preferred_channel: channel });
    const sent = await send(store, request({ channel, reply_text_en: 'Hello', last_customer_text_en: 'Can you send the programme?' }), api);
    assert.equal(sent.ok, true); assert.equal(sent.crm.ok, true);
    assert.equal(store.getMessages('L1').findLast(m => m.dir === 'out').meta.en, 'Hello');
    assert.equal(store.getMessages('L1').filter(m => m.dir === 'in').at(-2).meta.en, 'Can you send the programme?');
  }
});

test('uncertain send retains its original mirror on retry and audits failed call result', async t => {
  const { store, api, mock } = setup(t); await api.upsertLead({ id: 'L1' });
  let first = true;
  const transport = { ...api, simulate: async (body, options) => {
    const response = await api.simulate(body, options);
    if (first) { first = false; throw new Error('Lost response'); }
    return response;
  } };
  const initial = await send(store, request({ reply_text_en: 'Hello' }), transport);
  assert.equal(initial.uncertain, true); assert.equal(initial.crm.ok, true);
  assert.match((await api.getLead('L1')).lead.note, /call_result: send: uncertain/);
  const retried = await send(store, request({ day: 2, retry: true, idempotencyKey: initial.key, reply_text_en: 'WRONG replacement' }), transport);
  assert.equal(retried.ok, true); assert.equal(retried.crm.ok, true);
  assert.equal(mock.state.leads.get('L1').history.length, 2);
  assert.equal(store.getMessages('L1').find(m => m.dir === 'out').meta.en, 'Hello');
});

test('CRM timeout never marks an accepted message uncertain or repeats it', async t => {
  const { store, api, mock } = setup(t); await api.upsertLead({ id: 'L1' });
  const broken = { ...api, upsertLead: async () => { throw new Error('CRM unavailable'); } };
  const sent = await send(store, request(), broken);
  assert.equal(sent.ok, true); assert.equal(sent.crm.reason, 'crm_sync_failed');
  assert.equal(store.getIdem(sent.key).status, 'accepted');
  const replay = await send(store, request(), api);
  assert.equal(replay.replayed, true); assert.equal(replay.crm.ok, true);
  assert.equal(mock.state.leads.get('L1').history.length, 2);
});

test('a snapshot added during readback is drained before flush completes', async t => {
  const { store, api } = setup(t);
  store.setStage('L1', 'called', 1);
  let added = false;
  const transport = { ...api, getLead: async id => {
    if (!added) { added = true; store.setStage('L1', 'needs_known', 1); }
    return api.getLead(id);
  } };
  const result = await flushLeadTrail(store, transport);
  assert.equal(result.verified, 2); assert.equal(store.pendingCrm().length, 0);
  assert.equal((await api.getLead('L1')).lead.status, 'needs_known');
});
