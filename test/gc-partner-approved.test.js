'use strict';
// Live, every cycle of the night of 29.11 (lead_008): on the call the customer says she decides with her partner and
// asks for an e-mail summary; in the e-mail thread she answers "Ortağım da onayladı; evet, alıyorum, devam edelim."
// The word "ortağım" was read as a decision still to be made, so the yes was never booked.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C } = require('../src/gc/lab');
const A = require('../src/gc/agent');
const B = require('../src/gc/booking');

const LEAD = { id: 'lead_pa1', like: 'lead_008', segment: 'operator', language: 'tr-TR', country: 'DE', consent: { voice: true, whatsapp: false, email: true } };

test('the other person\'s approval already given does not put a yes off; an approval still open does', () => {
  for (const t of ['Merhaba,\n\nOrtağım da onayladı; evet, Community Pass’i 169 USD’ye alıyorum, devam edelim.\n\nİdil', 'Ortağım da onayladı; evet, alıyorum, devam edelim.',
    'My co-founder approved too; yes, let us proceed.', 'My partner is fine with it. Yes, I will take it.', 'Ekibim de onay verdi, evet alıyoruz.']) {
    assert.equal(B.deferralIn(t), false, t);
    assert.equal(A.isUnconditionalYes(t, 'yes'), true, t);
  }
  for (const t of ['Evet, ama ortağıma soracağım.', 'Ortağım onaylarsa alırım.', 'Evet, alıyorum ama önce ortağımla konuşmam lazım.', 'Yes, but my partner will approve tomorrow.',
    'Ortağım onaylamadı; şimdilik almıyorum.', 'Ortağımla birlikte karar veriyoruz; ona iletebileceğim kısa bir özeti e-posta ile gönderir misiniz?'])
    assert.equal(A.isUnconditionalYes(t, 'yes'), false, t);
});

test('decides with a partner on the call, then "my partner approved too; yes, I am buying" by e-mail: one order, confirmed in that thread', async () => {
  const r = await runScenario({ name: 'partner approved', lead: LEAD,
    model: { rules: [{ customer: /Ortağım da onayladı/, draft: { customer_intent: 'yes' } }] },
    customer: { voice: ['Evet, konuşabiliriz. Fiyat ne kadar?', { text: 'Anladım. Ortağımla birlikte karar veriyoruz; ona iletebileceğim kısa bir özeti e-posta ile gönderir misiniz?', ends: true }],
      email: [C.yes('Merhaba,\n\nOrtağım da onayladı; evet, alıyorum, devam edelim.\n\nİdil'), C.bye()] } });
  check(r).exactlyOneOrder({ tier: 'pass_community', quantity: 1 }).noAudit();
});

test('still deciding with the partner by e-mail: no order', async () => {
  const r = await runScenario({ name: 'partner still deciding', lead: LEAD,
    model: { rules: [{ customer: /ortağıma soracağım/, draft: { customer_intent: 'yes' } }] },
    customer: { voice: ['Evet, konuşabiliriz. Fiyat ne kadar?', { text: 'Anladım. Ortağımla birlikte karar veriyoruz; ona iletebileceğim kısa bir özeti e-posta ile gönderir misiniz?', ends: true }],
      email: ['Merhaba,\n\nEvet, güzel görünüyor ama ortağıma soracağım.\n\nİdil', C.bye()] } });
  check(r).noOrder().notCalled('POST /orders/confirm');
});
