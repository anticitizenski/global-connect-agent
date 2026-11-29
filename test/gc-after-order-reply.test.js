'use strict';
// Two reply findings after the order (fuzz on the final code and last night's arena triage):
// 1. "Is there a cheaper price for me?" after the order got only "Your order … is waiting for organizer approval" — no
//    price, no word about a discount (seeds 1249902398, 1249904055, 1249905520). Rule: a price / discount question after
//    the order gets the order's own total (this lead's quote figure) and the no-further-discount line.
// 2. Asked about the order again and again, the anti-repeat helper `unusedLine` combined two used variants into one
//    message and said the order-status sentence twice ("<status> <already> <status>"). Rule: no sentence twice in a message.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C } = require('../src/gc/lab');
const G = require('../src/gc/guard');

const WA = { id: 'lead_ao1', like: 'lead_014', segment: 'founder', language: 'en-US', country: 'DE', consent: { voice: false, whatsapp: true, email: false } };
const replyTo = (r, re, nth = 0) => { const idx = r.transcript.map((t, i) => (t.who === 'customer' && re.test(t.text) ? i : -1)).filter(i => i >= 0)[nth]; return r.transcript[idx + 1]; };
const YES = 'That price works. Yes, I would like to buy it, let us proceed.';

test('a cheaper-price question after the order: the order total from the server quote and the no-further-discount line', async () => {
  const r = await runScenario({ name: 'cheaper after order', lead: WA,
    customer: { whatsapp: ['How much is the Founder Pass?', C.yes(YES), 'Is there a cheaper price for me?', C.bye()] } });
  const reply = replyTo(r, /cheaper price/);
  assert.match(reply.text, /Your order total: 231\.20 USD\./, reply.text);
  assert.match(reply.text, /No further discount/, reply.text);
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});

test('an order question with no price in it gets no amount line', async () => {
  const r = await runScenario({ name: 'status after order', lead: WA,
    customer: { whatsapp: ['How much is the Founder Pass?', C.yes(YES), 'Is my order confirmed?', C.bye()] } });
  assert.doesNotMatch(replyTo(r, /order confirmed\?/).text, /order total/);
});

test('the order asked about many times: no message says one sentence twice', async () => {
  const asks = ['Is my order confirmed?', 'What is my order status?', 'Is my ticket confirmed?', 'My order status?', 'Is my order confirmed?', 'Order status?'];
  const r = await runScenario({ name: 'status many times', lead: WA,
    customer: { whatsapp: ['How much is the Founder Pass?', C.yes(YES), ...asks, C.bye()] } });
  for (const t of r.transcript.filter(x => x.who === 'agent' && x.text)) {
    const s = G.sentencesOf(t.text).map(x => x.trim());
    assert.equal(new Set(s).size, s.length, `a sentence twice in one message: ${t.text}`);
  }
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});
