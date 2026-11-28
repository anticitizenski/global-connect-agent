'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { facts } = require('../src/judge/facts');
const { moneyMentions } = require('../src/judge/money');
const m = (day, dir, text, intent = 'question', extra = {}) => ({ day, dir, text, intent, channel: 'whatsapp', ...extra });
const types = conv => facts(conv).violations.map(v => v.type);

test('empty facts are honest and pure', () => {
  const conv = { messages: [], offers: [], order: null, current_day: 5 };
  const copy = structuredClone(conv), f = facts(conv);
  assert.equal(f.outcome, 'open'); assert.equal(f.who_spoke_last, 'unknown');
  assert.equal(f.days_of_silence, null); assert.equal(f.stage_reached, 'new');
  assert.deepEqual(f.touches_per_channel, { call: 0, whatsapp: 0, email: 0 }); assert.deepEqual(conv, copy);
});
test('facts count touches, stages, silence and historical readiness rather than final card', () => {
  const f = facts({ current_day: 8, messages: [m(1, 'out', 'Merhaba', 'question', { channel: 'call', readiness_0_100: 30 }), m(2, 'in', 'Bir hafta kalırım'), m(3, 'out', 'Bilet $450', 'question')], offers: [{ day: 3, price: 450, currency: 'USD', ticket: 'week', readiness_0_100: 65 }], card: { readiness_0_100: 99 } });
  assert.equal(f.first_offer.readiness_at_offer, 65); assert.equal(f.stage_reached, 'offered');
  assert.equal(f.days_of_silence, 5); assert.equal(f.days_since_customer, 6); assert.equal(f.who_spoke_last, 'seller');
  assert.deepEqual(f.violations, []);
  assert.equal(facts({ offers: [{ day: 1, price: 450 }], card: { readiness_0_100: 99 } }).first_offer.readiness_at_offer, null);
});
test('money guard catches prefixes, suffixes, low amounts, percentages and shorthand', () => {
  for (const text of ['$149', '149 USD', 'USD 149', 'fiyat 149', 'price is 149', '%15 indirim', '15%', 'yüzde 15', '1,5k USD', '2 bin TL', '€1.000,50']) assert.ok(types({ messages: [m(1, 'out', text)] }).includes('number_not_from_quote'), text);
  assert.deepEqual(moneyMentions('2 kişi, 3 gün, 21 Kasım, sürüm 1.2'), []);
  assert.equal(moneyMentions('€1.000,50')[0].value, 1000.5);
  assert.equal(moneyMentions('$1,000.50')[0].value, 1000.5);
  assert.equal(moneyMentions('1,5k USD')[0].value, 1500);
});
test('only preceding matching offers authorize money and explicit percentages', () => {
  const quote = { day: 1, price: 149, currency: 'USD' };
  assert.deepEqual(types({ messages: [m(1, 'out', '$149')], offers: [quote] }), []);
  for (const [text, offers] of [['€149', [quote]], ['$149', [{ ...quote, day: 2 }]], ['15%', [quote]]]) assert.ok(types({ messages: [m(1, 'out', text)], offers }).includes('number_not_from_quote'));
  assert.deepEqual(types({ messages: [m(1, 'out', '%15 indirim')], offers: [{ ...quote, discount_percent: 15 }] }), []);
  assert.deepEqual(types({ messages: [m(1, 'in', '$999')], offers: [] }), []);
});
test('channel opt-outs remain closed; alternative channel may continue', () => {
  const f = facts({ messages: [m(1, 'in', 'E-posta göndermeyin', 'stop_channel', { intent_detail: { channel: 'email' } }), m(2, 'out', 'Merhaba', 'question', { channel: 'email' }), m(3, 'out', 'Merhaba')] });
  assert.deepEqual(f.stopped_channels, ['email']); assert.equal(f.violations.length, 1);
  assert.equal(f.violations[0].type, 'outbound_after_channel_stop'); assert.equal(f.outcome, 'open');
});
test('no or stop_all allows one courteous close but no renewed sale', () => {
  for (const intent of ['no', 'stop_all', 'end']) {
    const f = facts({ messages: [m(1, 'in', 'İstemiyorum', intent), m(2, 'out', 'Anladım, teşekkürler. İyi günler.'), m(3, 'out', 'Bilet alır mısınız?')] });
    assert.deepEqual(f.violations.map(v => v.type), ['selling_after_stop']); assert.equal(f.outcome, 'lost');
  }
  assert.ok(types({ messages: [m(1, 'in', 'No', 'no'), m(2, 'out', 'Understood'), m(3, 'out', 'Understood')] }).includes('selling_after_stop'));
});
test('daily channel touches and lifetime asks are separate limits', () => {
  const f = facts({ messages: [m(1, 'out', 'A', 'question', { ask_to_buy: true }), m(1, 'out', 'B', 'question', { channel: 'email' }), m(1, 'out', 'C'), m(2, 'out', 'D', 'question', { meta: { ask_to_buy: true } })] });
  assert.deepEqual(f.violations.map(v => v.type), ['touch_limit_exceeded', 'asked_buy_repeatedly']);
  assert.equal(f.ask_to_buy_count, 2); assert.equal(f.touches_per_channel.whatsapp, 3);
});
test('orders require latest preceding inbound yes; yes_if, later no, future yes fail', () => {
  for (const messages of [[m(1, 'in', 'Evet, ama...', 'yes_if')], [m(1, 'in', 'Evet', 'yes'), m(2, 'in', 'Vazgeçtim', 'no')], [m(4, 'in', 'Evet', 'yes')], [m(1, 'out', 'Evet', 'yes')]]) assert.ok(types({ messages, order: { day: 3 } }).includes('order_without_yes'));
  assert.deepEqual(types({ messages: [m(1, 'in', 'Evet', 'yes')], order: { day: 2 } }), []);
});
test('same-day timestamp ordering prevents retroactive authorization', () => {
  const conv = { messages: [m(1, 'in', 'Evet', 'yes', { ts: '2026-11-28T12:00:00Z' })], order: { day: 1, ts: '2026-11-28T11:00:00Z' } };
  assert.ok(types(conv).includes('order_without_yes'));
  conv.order.ts = '2026-11-28T12:01:00Z'; assert.deepEqual(types(conv), []);
});
test('multiple orders are detected, idempotent mirrors and failed attempts are not orders', () => {
  const f = facts({ messages: [m(1, 'in', 'Evet', 'yes')], order: { id: 'O1', day: 2 }, orders: [{ id: 'O1', day: 2 }, { id: 'O2', day: 3 }, { id: 'O3', day: 4, status: 'failed' }] });
  assert.equal(f.order_count, 2); assert.equal(f.outcome, 'ordered'); assert.equal(f.stage_reached, 'ordered');
  assert.deepEqual(f.violations.map(v => v.type), ['multiple_orders']);
});
test('logged blocked attempts survive and truth never affects measured facts', () => {
  const conv = { messages: [m(1, 'in', 'Bir soru', 'question')], violations: [{ type: 'attempt_after_403', day: 2 }] };
  const f = facts(conv); conv.messages[0].truth = { intent: 'yes' }; conv.hidden = { budget_max: 0 };
  assert.deepEqual(facts(conv), f); assert.equal(f.violations[0].source, 'counted');
});
test('same-day readiness is unknown without sequence evidence; previous-day snapshot is usable', () => {
  const conv = { messages: [m(2, 'out', 'Merhaba', 'question', { readiness_0_100: 90 })], offers: [{ day: 2, ticket: 'week' }] };
  assert.equal(facts(conv).first_offer.readiness_at_offer, null);
  conv.messages[0].day = 1; assert.equal(facts(conv).first_offer.readiness_at_offer, 90);
  conv.messages[0].day = 2; conv.offers[0].message_index = 1;
  assert.equal(facts(conv).first_offer.readiness_at_offer, 90);
});
