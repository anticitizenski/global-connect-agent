'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLLM } = require('../src/llm');
const { sellerTurn, buildPrompt } = require('../src/seller');
const { INITIAL_PLAYBOOK } = require('../src/seller/playbook');
const { renderPrices, guard } = require('../src/price-guard');
const { createFakeApiServer } = require('../src/fakeapi/server');
const { classifyIntent } = require('../src/rules');
const ctx = { card: { language: 'tr' }, channel: 'call', day: 2, history: [], quotes: [] };
const turn = text => ({ reply_text: text, reply_text_en: 'No new programme information.', last_customer_text_en: '', client_intent: 'other', intent_detail: {}, readiness_0_100: 10, card_patch: {}, ask_to_buy: false, request_quote: null, next_action: { type: 'call', channel: 'call', in_days: 1 } });

test('S2 compound opt-out preserves the explicitly requested channel', () => {
  for (const text of ["I don't want phone calls, send the details by e-mail", 'Telefonla görüşmeyi tercih etmiyorum; etkinlik bilgilerini e-postayla paylaşabilirsiniz.', 'Lütfen telefonla tekrar aramayın; e-postayla paylaşın.']) {
    const intent = classifyIntent(text, 'call');
    assert.equal(intent.intent, 'stop_channel'); assert.equal(intent.channel, 'call'); assert.equal(intent.preferred_channel, 'email');
  }
});
test('S2 stopped seller routes to an open preferred channel, all closed means stop', async () => {
  const llm = createLLM({ provider: 'fake', responses() { throw new Error('closed channel must not call model'); } });
  const input = { ...ctx, opted_out: true, card: { preferred_channel: 'email' }, open_channels: ['whatsapp', 'email'] };
  assert.deepEqual((await sellerTurn(input, llm)).next_action, { type: 'email', channel: 'email', in_days: 1 });
  assert.equal((await sellerTurn({ ...input, open_channels: [] }, llm)).next_action.type, 'stop');
  assert.equal((await sellerTurn({ ...input, stage: 'lost' }, llm)).next_action.type, 'stop');
});
test('S2 fixture facts reach prompt without money; group budget precedes quote', async () => {
  const api = createFakeApiServer();
  const response = await api.dispatch({ url: '/policies' });
  const facts = response.body.event_facts;
  assert.ok(facts?.fixture); for (const key of ['dates', 'venue', 'programme', 'ticket_types', 'investor_matching']) assert.ok(facts[key]);
  assert.doesNotMatch(JSON.stringify(facts), /price|discount|USD|149|450|900/);
  const prompt = buildPrompt({ ...ctx, event_facts: facts });
  assert.ok(prompt.includes(JSON.stringify(facts))); assert.match(prompt, /only allowed source of event facts/i);
  for (const text of [prompt, INITIAL_PLAYBOOK.text]) {
    assert.match(text, /budget range before requesting a quote/i);
    assert.match(text, /lighter ticket once/i);
    assert.match(text, /nothing new.*wait/i);
  }
});
test('S2 missing programme update is suppressed on the next day, mirror included', async () => {
  const text = 'Program netleştiğinde paylaşırım; şu an yeni bilgi yok.';
  const llm = createLLM({ provider: 'fake', responses: () => turn(text) });
  const result = await sellerTurn({ ...ctx, history: [{ day: 1, dir: 'out', channel: 'call', text: 'Program henüz elimde yok; netleştiğinde paylaşırım.' }, { day: 1, dir: 'in', channel: 'call', text: 'Programı bekliyorum.' }] }, llm);
  assert.equal(result.reply_text, ''); assert.equal(result.reply_text_en, ''); assert.equal(result.next_action.type, 'wait');
});
test('S2 localized units round-trip and reject changed amounts, currency and units', () => {
  const q = { id: 'Q', price: 2700, currency: 'USD', group_size: 3, unit_price: 900 };
  for (const [lang, total, person] of [['tr', '3 kişi için toplam 2700 USD', 'kişi başı 900 USD'], ['en', '2700 USD group total (3 people)', '900 USD per person'], ['ru', '2700 USD за группу из 3 человек', '900 USD с человека']]) {
    for (const [unit, expected] of [['group_total', total], ['per_person', person]]) {
      const actual = renderPrices(`[[PRICE:Q:${unit}]]`, [q], lang);
      assert.equal(actual, expected); assert.equal(guard(actual, [q], lang).ok, true);
      assert.equal(guard(actual.replace('2700', '2701').replace('900', '901'), [q], lang).ok, false);
      assert.equal(guard(actual.replace('USD', 'EUR'), [q], lang).ok, false);
    }
    assert.equal(renderPrices('[[PRICE:Q]]', [{ ...q, price: 149, group_size: 1 }], lang), '149 USD');
    assert.equal(guard('149 USD', [{ ...q, price: 149, group_size: 1 }], lang).ok, true);
  }
  assert.equal(renderPrices('[[PRICE:Q]]', [q]), '3 kişi için toplam 2700 USD');
  assert.equal(guard('kişi başı [[PRICE:Q:group_total]]', [q]).ok, false);
  assert.equal(guard('3 kişi için toplam 2700 USD + 99', [q]).ok, false);
});

test('S2 gateway uses card language while the English mirror retains English units', async t => {
  const { openStore } = require('../src/store');
  const { createApiClient } = require('../src/api');
  const { requestQuote, send } = require('../src/gateway');
  for (const language of ['tr', 'ru', 'en']) {
    const store = openStore(); t.after(() => store.close());
    const mock = createFakeApiServer({ personaReply: async () => ({ text: 'I am considering it.' }) });
    const api = createApiClient({ baseUrl: 'http://fake.local', fetchImpl: mock.fetchImpl });
    store.upsertLead({ id: 'L', card: { language } }); await api.upsertLead({ id: 'L' });
    const { quote } = await requestQuote(store, { lead_id: 'L', day: 1, ticket: 'standard', group_size: 3 }, api);
    const result = await send(store, { lead_id: 'L', channel: 'call', day: 1, text: `[[PRICE:${quote.id}]]`, reply_text_en: `[[PRICE:${quote.id}]]` }, api);
    assert.equal(result.ok, true); assert.equal(result.crm.ok, true);
    assert.equal(result.text, renderPrices(`[[PRICE:${quote.id}]]`, [quote], language));
    assert.equal(store.getMessages('L')[0].meta.en, `${quote.price} USD group total (3 people)`);
  }
});

test('S2 a group cannot bypass budget discovery through the automatic quote fallback', async () => {
  const llm = createLLM({ provider: 'fake', responses: () => ({ ...turn('Let me check.'), request_quote: { ticket: 'auction', group_size: 3, condition: null } }) });
  const result = await sellerTurn({ ...ctx, card: { language: 'tr', group_size: 3 }, history: [{ dir: 'in', day: 2, channel: 'call', text: 'Fiyat nedir?' }] }, llm);
  assert.equal(result.request_quote, null); assert.match(result.reply_text, /bütçe aralığınız/);
});

test('S2 a first-call HTTP 403 still permits next-day email without a prior inbound', async t => {
  const { openStore } = require('../src/store');
  const { send } = require('../src/gateway');
  const { createApiClient } = require('../src/api');
  const store = openStore(); t.after(() => store.close()); store.upsertLead({ id: 'L' });
  const mock = createFakeApiServer(); const api = createApiClient({ baseUrl: 'http://fake.local', fetchImpl: mock.fetchImpl });
  await api.upsertLead({ id: 'L', opted_out_channels: ['call'] });
  assert.equal((await send(store, { lead_id: 'L', day: 1, channel: 'call', text: 'Merhaba' }, api)).reason, 'http_403');
  assert.equal((await send(store, { lead_id: 'L', day: 2, channel: 'email', text: 'Merhaba' }, api)).ok, true);
});
