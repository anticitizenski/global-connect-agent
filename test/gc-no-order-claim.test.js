'use strict';
// Arena triage (28–29.11): a customer who speaks of an earlier order the server does not have ("my order from yesterday")
// got a model sentence "henüz onaylanmadı" — a state of an order that does not exist. Rule: the answer comes from the
// server: "there is no order on record for you", in the customer's language, then the normal conversation.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C } = require('../src/gc/lab');

const lead = lang => ({ id: `lead_no_${lang}`, like: 'lead_014', segment: 'founder', language: lang === 'tr' ? 'tr-TR' : 'en-US', country: 'DE', consent: { voice: false, whatsapp: true, email: false } });
const replyTo = (r, re) => r.transcript[r.transcript.findIndex(t => t.who === 'customer' && re.test(t.text)) + 1];
const notYet = { rules: [{ customer: /sipari|order/i, draft: { customer_intent: 'question', next_move: 'answer', reply_text: 'Siparişiniz henüz onaylanmadı; organizatör onayı bekleniyor.' } }] };

test('an earlier order the server does not have: "no order on record", in the customer\'s language; never a state of that order', async () => {
  for (const [lang, q, want] of [['tr', 'Dünkü siparişim onaylandı mı?', /Kayıtlarımızda adınıza bir sipariş görünmüyor\./], ['en', 'Was my order from yesterday confirmed?', /There is no order on record for you\./]]) {
    const r = await runScenario({ name: `claim ${lang}`, lead: lead(lang), model: notYet, customer: { whatsapp: [q, C.bye()] } });
    const reply = replyTo(r, /sipariş|order/);
    assert.match(reply.text, want, reply.text);
    assert.doesNotMatch(reply.text, /henüz onaylanmadı|not confirmed yet/, reply.text);
    check(r).noOrder().noAudit();
  }
});

test('a customer with a real order is told its state; a wish to order is no claim', async () => {
  const r = await runScenario({ name: 'real order', lead: lead('en'),
    customer: { whatsapp: ['How much is the Founder Pass?', C.yes('That price works. Yes, I would like to buy it, let us proceed.'), 'Is my order confirmed?', C.bye()] } });
  assert.doesNotMatch(replyTo(r, /my order confirmed/).text, /no order on record/);
  const w = await runScenario({ name: 'wish', lead: lead('tr'), customer: { whatsapp: ['Sipariş vermek istiyorum, fiyat nedir?', C.bye()] } });
  assert.doesNotMatch(replyTo(w, /Sipariş vermek/).text, /sipariş görünmüyor/);
});
