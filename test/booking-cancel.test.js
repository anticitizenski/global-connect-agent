'use strict';
// Cancelling a placed order (src/gc/booking.js + agent.js afterSaleTurn): only an explicit, unconditional, non-question
// cancel request starts it, and only an unconditional yes to the one confirmation question cancels. Questions about
// cancelling, conditions and negations leave an active order untouched and get the refund rule in percent.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C, act } = require('../src/gc/lab');
const B = require('../src/gc/booking');

const REQUESTS = ['Siparişimi iptal edin.', 'Please cancel my order.', "I can't attend, cancel it.", 'Siparişimi iptal etmek istiyorum.', 'Ortağımla konuştum, şimdilik vazgeçiyorum.'];
const NOT_REQUESTS = ['İptal edebilir miyim?', 'What is your cancellation policy?', 'Can I cancel later if plans change?', 'İade/iptal koşulları neler?',
  "I won't cancel.", 'İptal etmeyeceğim.', 'Vazgeçmedim, geliyorum.', 'Do not cancel my order.', 'If plans change, cancel it.', 'İptal edersem ne kadar iade alırım?'];

test('cancel requests are told apart from questions, conditions and negations', () => {
  for (const t of REQUESTS) assert.equal(B.cancelRequestIn(t), true, t);
  for (const t of NOT_REQUESTS) assert.equal(B.cancelRequestIn(t), false, t);
});

const booked = (name, lines, customer = [C.bye(), C.bye(), C.bye()]) => runScenario({
  name, lead: 'lead_014', existing: { tier: 'pass_founder', campaign: 'EARLY20', order: true },
  customer: { whatsapp: customer },
  run: async lab => { await lab.workLead(); for (const l of lines) act.inbound('whatsapp', l)(lab); await lab.pump(); },
});
const untouched = r => {
  check(r).notCalled('POST /orders/{id}/cancel').stage('booked');
  assert.equal(r.orders.find(o => o.order_id === r.existing.order.order_id).state, 'confirmed_mock', 'the order stays confirmed');
};

for (const line of ['İptal edebilir miyim?', 'What is your cancellation policy?', 'Can I cancel later if plans change?', 'İade/iptal koşulları neler?', "I won't cancel, just asking about refunds.", 'İptal etmeyeceğim, sadece soruyorum.']) {
  test(`a booked customer asking "${line}" keeps the order and gets the rule`, async () => {
    const r = await booked(`cancel question: ${line}`, [line]);
    untouched(r);
    check(r).said('whatsapp', /[iİ]ptal etmek isterseniz|if you want to cancel/i); // the percent rule is added once the refund check lets it pass (H085)
  });
}

test('a cancel request asks once; an answer that is not a yes leaves the order untouched', async () => {
  const r = await booked('cancel request, then no confirmation', ['Siparişimi iptal edin.'], ['Hmm, bir düşüneyim.', C.bye()]);
  untouched(r);
  check(r).said('whatsapp', /teyit eder misiniz|reply "yes, cancel it"/i);
});

test('a cancel request followed by an unconditional yes cancels exactly once', async () => {
  const r = await booked('cancel request, confirmed', ['Please cancel my order.'], ['Yes, cancel it.', C.bye()]);
  check(r).called('POST /orders/{id}/cancel', { times: 1 });
  assert.equal(r.orders.find(o => o.order_id === r.existing.order.order_id).state, 'cancelled');
});
