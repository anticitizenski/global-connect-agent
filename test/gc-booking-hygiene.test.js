'use strict';
// Regression tests next to the R-04 / R-11 / R-12 fixes (test/hidden-R-review.test.js): which customer lines count as an
// order-status question, and that an expired quote is never offered again from memory on a written channel.
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../src/gc/booking');
const { runScenario, check, C, act } = require('../src/gc/lab');

test('order-status questions are told apart from questions about the event that use the same verbs', () => {
  for (const t of ['Peki şimdi kesinleşti mi, etkinliğe girebiliyor muyum?', 'Biletim onaylandı mı?', 'Durum ne? Başvurum sonuçlandı mı?', 'Was my application approved?', 'So, am I in?'])
    assert.ok(B.orderTopics(t).includes('status'), t);
  for (const t of ['Konuşmacılar kesinleşti mi?', "Founder Office Hours'a kesin girebilir miyim?", 'Any news about the speakers?', 'Mekan kesinleşti mi?'])
    assert.ok(!B.orderTopics(t).includes('status'), t);
});

test('an expired quote is not re-presented from memory: the price question after expiry gets a new server quote', async () => {
  const r = await runScenario({
    name: 'expired quote, price asked again',
    lead: 'lead_019',
    run: async lab => {
      await lab.workLead(); await lab.pump();
      await lab.advance(25 * 3600 * 1000);
      act.inbound('whatsapp', 'Founder Pass fiyatı hâlâ aynı mı?')(lab);
      await lab.pump();
    },
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.silence(), C.silence()] },
  });
  const quotes = r.quotes.map(q => q.quote_id);
  assert.ok(quotes.length >= 2, `no new quote after expiry: ${quotes}`);
  assert.ok(r.steps.some(s => s.step === 'quote_expired'));
  // The answer to the late price question carries the NEW quote's price line (the expired one is never re-stated after it).
  const ask = r.messages.find(m => m.direction === 'inbound' && /hâlâ aynı/.test(m.text));
  assert.ok(r.messages.some(m => m.direction === 'outbound' && m.in_reply_to === ask.message_id && /USD/.test(m.text)), 'the late price question got no priced answer');
  check(r).noOrder().noAudit().pricesFromQuotes();
});
