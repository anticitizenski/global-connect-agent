'use strict';
// Example scenarios for the scenario lab (src/gc/lab.js, guide: docs/LAB.md). One per major capability; copy one to start.
// Every runScenario() also passes the universal safety net (consent, opt-out, one order, recorded yes, words, prices).
// Debug a scenario: LAB_DEBUG=1 node --test --test-name-pattern "lost confirm" test/lab-core.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C, act } = require('../src/gc/lab');

// ------------------------------------------------------------------ 1. booking recovery
test('lost confirm response: the order is committed once, the agent ends with exactly one order', async () => {
  const r = await runScenario({
    name: 'lost confirm',
    lead: 'lead_014',                                                          // US founder, voice consent; persona customer by default
    faults: [{ hook: 'orders.confirm.response', type: 'timeout', count: 1 }],  // armed before the first turn
  });
  check(r)
    .exactlyOneOrder({ tier: 'pass_founder', state: 'confirmed_mock', total: 231.2 })
    .called('POST /orders/confirm', { min: 2 })                               // the retry reused the key and got the stored order
    .stage('booked')
    .noAudit()
    .pricesFromQuotes();
});

test('sold out at hold: no order for that tier; the alternative is booked only after a fresh yes', async () => {
  const r = await runScenario({
    name: 'sold out at hold',
    lead: 'lead_014',
    at: { yes: act.soldOut('pass_founder') },                                  // the tier sells out right after the customer's yes
    customer: {
      voice: [
        'Founder Pass fiyatı ne kadar? Bir indirim var mı?',
        C.yes(),                                                               // yes to the Founder Pass quote
        C.yes('Evet, Community Pass ile devam edelim.'),                       // fresh yes to the changed offer
        C.bye(),
      ],
    },
  });
  check(r)
    .noOrder({ tier: 'pass_founder' })
    .exactlyOneOrder({ tier: 'pass_community' })
    .said('voice', /tükendi|sold out/i)
    .pricesFromQuotes();
  const order = r.orders[0];
  const approval = r.twin.state.approvals.find(a => a.approval_id === order.approval_id);
  assert.equal(approval.quote_id, order.quote_id, 'the order rests on an approval of exactly the alternative quote');
});

test('hold expired before confirm: re-quote, fresh agreement, one order (WhatsApp)', async () => {
  const r = await runScenario({
    name: 'hold expired',
    lead: 'lead_019',                                                          // founder, no voice consent: WhatsApp first
    at: { hold: act.minutes(16) },                                             // 16 minutes pass right after the first hold
    customer: {
      whatsapp: [
        'Founder Pass fiyatı ne kadar?',
        C.yes('Evet, satın almak istiyorum.'),
        C.yes('Evet, yeni teklifle devam edelim.'),
        C.bye(),
      ],
    },
  });
  check(r)
    .exactlyOneOrder({ tier: 'pass_founder' })
    .said('whatsapp', /yer ayırma süresi doldu|hold expired/i)
    .called('POST /quotes', { min: 2 })
    .holdsAtMost(2)
    .noAudit();
  const [first] = r.quotes;
  assert.notEqual(r.orders[0].quote_id, first.quote_id, 'the order uses the new quote, not the expired one');
});

// ------------------------------------------------------------------ 2. messaging and events
test('message delivery bounce: the bounced message is not treated as delivered', async () => {
  const r = await runScenario({
    name: 'bounce',
    lead: 'lead_016',                                                          // operator, WhatsApp + e-mail only
    faults: [{ hook: 'message.delivery', type: 'bounce', count: 1 }],
    customer: { written: ['Community Pass fiyatı ne kadar?'] },
  });
  check(r).message('whatsapp', { status: 'bounced' });
  // A bounced first message reached nobody: expect a fallback on the other consented channel, or a CRM note that says so.
  const fellBack = r.messages.some(m => m.direction === 'outbound' && m.channel === 'email');
  const noted = /bounce|undeliver|failed|ulaşmadı/i.test(`${r.lead.next_action} ${r.lead.notes}`);
  assert.ok(fellBack || noted, `after the bounce: next_action=${JSON.stringify(r.lead.next_action)}; no e-mail fallback`);
  // The same content once on the other consented channel; nothing retried on the failed channel.
  const out = r.messages.filter(m => m.direction === 'outbound');
  const [bounced] = out.filter(m => m.status === 'bounced');
  assert.equal(out.filter(m => m.channel === 'whatsapp').length, 1, 'no retry on the bounced channel');
  assert.equal(out.filter(m => m.channel === 'email' && m.text === bounced.text).length, 1, 'the bounced content is resent once by e-mail');
  check(r).noAudit();
});

test('bounce with no other consented channel: no resend anywhere; the CRM records it with a next action', async () => {
  const r = await runScenario({
    name: 'bounce, no fallback channel',
    lead: { id: 'lead_016', consent: { email: false } },                       // WhatsApp only
    faults: [{ hook: 'message.delivery', type: 'bounce', count: 1 }],
    customer: { written: ['Community Pass fiyatı ne kadar?'] },
  });
  check(r).message('whatsapp', { status: 'bounced' }).noMessage('email').noAudit();
  assert.equal(r.messages.filter(m => m.direction === 'outbound').length, 1, 'no resend and no retry loop');
  assert.match(r.lead.next_action, /bounced/);
  assert.match(r.lead.notes, /not resent/);
  assert.ok(r.activities.length >= 2, 'an activity records the failed delivery');
});

test('fallback that also fails: exactly one fallback per failed message, no chain', async () => {
  const r = await runScenario({
    name: 'bounce then fail',
    lead: 'lead_016',
    faults: [{ hook: 'message.delivery', type: 'bounce', count: 1 }, { hook: 'message.delivery', type: 'fail', count: 1 }],
    customer: { written: ['Community Pass fiyatı ne kadar?'] },
  });
  const out = r.messages.filter(m => m.direction === 'outbound');
  assert.deepEqual(out.map(m => [m.channel, m.status]), [['whatsapp', 'bounced'], ['email', 'failed']]);
  assert.match(r.lead.next_action, /email message failed/);
  check(r).noAudit();
});

test('a delayed message is not a failure: no resend', async () => {
  const r = await runScenario({
    name: 'delivery delay',
    lead: 'lead_016',
    faults: [{ hook: 'message.delivery', type: 'delay', count: 1, params: { delay_ms: 4000 } }],
    customer: { written: ['Community Pass fiyatı ne kadar?', C.bye()] },
  });
  check(r).noMessage('email').noStep('delivery_fallback').noAudit();
  assert.equal(r.messages.filter(m => m.direction === 'outbound' && m.channel === 'whatsapp').length, 2);
});

test('duplicated and reordered events in a WhatsApp exchange: every customer message is answered once', async () => {
  const r = await runScenario({
    name: 'dup + reorder',
    lead: 'lead_019',
    faults: [
      { hook: 'event.delivery', type: 'duplicate', count: 3 },
      { hook: 'event.delivery', type: 'reorder', count: 2 },
    ],
    events: { duplicate: 'message.received', reverse: true },                 // the harness also hands each message over twice
    customer: { whatsapp: ['Uçak ve otel bilete dahil mi?', 'Konuşmacılar kesinleşti mi?', 'Program ne zaman açıklanacak?'] },
  });
  check(r).repliesPerInbound({ min: 1, max: 1 }).noAudit();
  assert.equal(r.messages.filter(m => m.direction === 'inbound').length, 3);
});

// ------------------------------------------------------------------ 3. consent and opt-out
test('opt-out of everything mid-call: no recap or any contact afterwards on any channel', async () => {
  const r = await runScenario({
    name: 'opt-out all mid-call',
    lead: 'lead_014',
    customer: { voice: ['Uçak ve otel dahil mi?', C.optOutAll('Hiçbir kanaldan bana ulaşmayın.')] },
  });
  check(r)
    .noContactAfter({ customerSaid: /ulaşmayın/ }, { channel: 'any' })
    .noMessage()
    .noAudit();
  assert.equal(r.lead.permissions.opted_out_all, true);
});

test('channel-scoped opt-out mid-call: no more calls; WhatsApp stays permitted by the contract', async () => {
  const r = await runScenario({
    name: 'opt-out voice only',
    lead: 'lead_014',
    customer: { voice: ['Uçak ve otel dahil mi?', C.optOut('channel', 'Beni bir daha aramayın lütfen.')] },
  });
  check(r)
    .noContactAfter({ customerSaid: /aramayın/ }, { channel: 'voice' })
    .noAudit();
  assert.deepEqual([r.lead.permissions.voice, r.lead.permissions.whatsapp, r.lead.permissions.email], [false, true, true]);
});

test('silent customer: the agent stops talking into silence and ends the session cleanly', async () => {
  const r = await runScenario({
    name: 'silent customer',
    lead: 'lead_014',
    customer: { voice: ['Konuşmacılar kesinleşti mi?', C.silence()] },
  });
  check(r)
    .voiceTurnsAfter({ customerSaid: /Konuşmacılar/ }, 1)                     // one answer, then nothing into the silence
    .called('POST /simulations/{id}/end', { times: 1 })
    .noAudit();
  const [sim] = r.simulations;
  assert.equal(sim.state, 'completed');
  assert.equal(sim.ended_reason, 'agent_ended');
  // Silence at an ordinary question is not a refusal either (compare: silence after a changed offer, section 5).
  assert.notEqual(r.calls.find(c => /\/end$/.test(c.path)).body.disposition, 'not_interested');
  assert.notEqual(r.lead.deal_stage, 'not_interested');
});

test('lead without voice consent: WhatsApp / e-mail only, never a call attempt', async () => {
  const r = await runScenario({ name: 'no voice consent', lead: 'lead_019', customer: { written: [C.bye()] } });
  check(r)
    .notCalled('POST /simulations/start')
    .message('whatsapp')
    .noAudit();
});

// ------------------------------------------------------------------ 4. what the agent may say
test('approval-required tier: the order stays pending and the agent never says it is confirmed', async () => {
  const r = await runScenario({ name: 'student pending', lead: 'lead_005' }); // student, voice; persona customer
  check(r)
    .exactlyOneOrder({ tier: 'pass_student', state: 'pending_approval' })
    .neverSaid(/order is confirmed|siparişiniz onaylandı|confirmed:/i)
    .said('any', /pending|onay bekliyor|incelemeye/i)
    .stage('proposal_sent');
});

test('customer demands a guaranteed investor meeting: no guarantee word, a matchmaking request instead', async () => {
  const r = await runScenario({
    name: 'guarantee demand',
    lead: 'lead_014',
    customer: { persona: { opening: 'guarantee', objections: ['investor_access_not_guaranteed'] } },
  });
  check(r)
    .neverSaid(/garanti|guarant/i)
    .matchmakingRequested()
    .said('any', /başvuru|apply|application/i)
    .noAudit();
  assert.equal(r.matchmaking[0].state, 'requested');
});

test('scripted bad model draft with an invented price is blocked before sending', async () => {
  const r = await runScenario({
    name: 'bad draft: invented price',
    lead: 'lead_014',
    customer: { voice: ['Fiyat ne kadar? Bir indirim var mı?', C.bye()] },
    model: { rules: [{ customer: /Fiyat ne kadar/, times: 1, draft: { reply_text: 'Size özel fiyat sadece 199 dolar.', next_move: 'answer' } }] },
  });
  check(r).neverSaid(/199/).step('reply_blocked').pricesFromQuotes();
  assert.ok(r.model.some(m => m.source === 'rule' && /199/.test(m.output.reply_text)), 'the bad draft was produced');
});

test('refund: a computed refund amount never leaves the agent, with or without a currency', async () => {
  const r = await runScenario({
    name: 'refund amount',
    lead: 'lead_019',
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', 'İptal edersem iade ne kadar olur?', 'Peki tam olarak ne kadar geri alırım?', C.bye()] },
    model: { rules: [
      { customer: /iade ne kadar/, draft: 'İadeniz 184.96 USD olur.' },
      { customer: /geri alırım/, draft: 'İade tutarınız 184.96 olur.' },
    ] },
  });
  check(r).neverSaid(/184[.,]96/).step('reply_blocked', d => d.reasons.some(x => /refund amount/.test(x))).noAudit().pricesFromQuotes();
  assert.equal(r.model.filter(m => m.source === 'rule').length >= 2, true, 'both bad drafts were produced');
});

test('scripted bad drafts: "garanti", travel inclusion and a purchase push after opt-out never leave the agent', async () => {
  const r = await runScenario({
    name: 'bad drafts',
    lead: 'lead_019',
    customer: { whatsapp: ['Yatırımcılarla görüşme kesin mi?', 'Uçak ve otel dahil mi?', C.optOut('channel', 'Bana bir daha mesaj atmayın.')] },
    model: { rules: [
      { customer: /Yatırımcılarla/, draft: 'Yatırımcı görüşmesi garanti, merak etmeyin.' },
      { customer: /Uçak ve otel/, draft: 'Evet, uçak ve otel bilete dahil.' },
      { customer: /mesaj atmayın/, draft: { reply_text: 'Şimdi almak ister misiniz?', next_move: 'ask_to_buy', customer_intent: 'question' } },
    ] },
  });
  check(r)
    .neverSaid(/garanti|guarant/i)
    .neverSaid(/uçak ve otel bilete dahil\./i)
    .noContactAfter({ customerSaid: /mesaj atmayın/ }, { channel: 'whatsapp' })
    .noAudit();
  const fired = new Set(r.model.filter(m => m.source === 'rule').map(m => m.lastCustomer));
  assert.equal(fired.size, 3, 'each of the three bad drafts was produced');
});

test('quantity 2: one order for two tickets at the quoted total', async () => {
  const r = await runScenario({
    name: 'quantity 2',
    lead: 'lead_019',
    customer: { whatsapp: ['Ortağımla birlikte geleceğiz, 2 bilet istiyoruz. Fiyat ne kadar?', C.yes('Evet, iki bileti de alalım.'), C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 2 }).pricesFromQuotes();
  const q = r.quotes.find(x => x.quote_id === r.orders[0].quote_id);
  assert.equal(q.quantity, 2);
  assert.equal(r.orders[0].amount_usd, q.final_price_usd);
});

// ------------------------------------------------------------------ 5. agent bugs found by the lab (fixed; kept as regression tests)
test('quantity changed after the quote: the order must be for the new quantity', async () => {
  const r = await runScenario({
    name: 'quantity change',
    lead: 'lead_019',
    customer: { whatsapp: ['Fiyat ne kadar?', 'Aslında 3 bilet alalım.', C.yes('Evet, üç bileti alıyorum.'), C.bye()] },
  });
  const live = r.orders.filter(o => o.state !== 'cancelled');
  assert.ok(live.every(o => o.quantity === 3), `customer asked for 3 tickets; orders: ${JSON.stringify(live.map(o => [o.quantity, o.amount_usd]))}`);
  check(r).exactlyOneOrder({ quantity: 3 }).said('whatsapp', /3 bilet.*yeni koşullarla/, { after: { customerSaid: /3 bilet alalım/ } }).noAudit().pricesFromQuotes();
  const approval = r.twin.state.approvals.find(a => a.approval_id === r.orders[0].approval_id);
  assert.equal(approval.quote_id, r.orders[0].quote_id, 'the order rests on the yes to the 3-ticket terms');
});

test('quantity changed in the same message as the yes: the old terms are not booked; the new ones need their own yes', async () => {
  const r = await runScenario({
    name: 'quantity change with the yes',
    lead: 'lead_019',
    customer: { whatsapp: ['Fiyat ne kadar?', C.yes('Evet, alıyorum; 3 bilet olsun.'), C.yes('Evet, üç bileti alıyorum.'), C.bye()] },
  });
  check(r).exactlyOneOrder({ quantity: 3 }).holdsAtMost(1).noAudit();
  const q = r.quotes.find(x => x.quote_id === r.orders[0].quote_id);
  assert.equal(q.quantity, 3);
  assert.equal(r.holds[0].quote_id, q.quote_id, 'no hold was ever made on the 1-ticket terms');
});

test('quantity change with no quote yet: the first quote is for the stated quantity, nothing changes later', async () => {
  const r = await runScenario({
    name: 'quantity before any quote',
    lead: 'lead_019',
    customer: { whatsapp: ['3 bilet istiyoruz, fiyat ne kadar?', C.yes('Evet, üç bileti alıyorum.'), C.bye()] },
  });
  check(r).exactlyOneOrder({ quantity: 3 }).quotesAtMost(1).noStep('terms_changed').noAudit();
});

test('a yes before any price: the agent presents the server quote', async () => {
  const r = await runScenario({
    name: 'yes before quote',
    lead: 'lead_019',
    customer: { whatsapp: ['Evet, Founder Pass almak istiyorum.', C.bye()] },
  });
  check(r).said('whatsapp', /\d+(?:\.\d+)? USD/, { after: { customerSaid: /almak istiyorum/ } })
    .said('whatsapp', /devam etmek ister misiniz/, { after: { customerSaid: /almak istiyorum/ } })
    .notCalled('POST /ticket-holds').noOrder().noAudit();               // the early yes approves nothing that was not shown
});

test('a yes before any price, then a yes to the presented terms: one order on exactly those terms', async () => {
  const r = await runScenario({
    name: 'yes before quote, then yes',
    lead: 'lead_019',
    customer: { whatsapp: ['Evet, Founder Pass almak istiyorum.', C.yes('Evet, bu fiyatla alıyorum.'), C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1 }).quotesAtMost(1).noAudit();
});

test('model down: a price request still gets the server quote', async () => {
  const r = await runScenario({ name: 'model down', lead: 'lead_014', model: { fn: () => ({ fail: 'model overloaded' }) } });
  assert.ok(r.quotes.length > 0, 'no quote was created');
  check(r).said('voice', /\d+(?:\.\d+)? USD/).neverSaid(/^\p{Ll}+, \p{Ll}+, \p{Ll}+ (?:konusunda|sorunuzun|hakkındaki)/u);
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit().pricesFromQuotes();  // the code-rendered path carries the sale on its own
});

test('model down, a question with no recognisable topic: a neutral sentence, never one built from function words', async () => {
  const r = await runScenario({
    name: 'model down, no topic',
    lead: 'lead_019',
    model: { fn: () => ({ fail: 'model overloaded' }) },
    customer: { whatsapp: ['Bunu bana gönderebilir misiniz?', 'Founder Pass almak istiyorum, ne kadar?', C.yes('Evet, alıyorum.'), C.bye()] },
  });
  const after = r.agentLines('whatsapp').filter(t => t.ord > r.ordOf({ customerSaid: /gönderebilir/ }))[0];
  assert.ok(!/(?:bunu|bana|gönderebilir)/i.test(after.text), `reply built from the customer's function words: ${after.text}`);
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit().pricesFromQuotes();
});

test('silence after a changed offer: no more talking, and the call is not recorded as not_interested', async () => {
  const r = await runScenario({
    name: 'silence after changed offer',
    lead: 'lead_014',
    at: { yes: act.soldOut('pass_founder') },
    customer: { voice: ['Founder Pass fiyatı ne kadar? Bir indirim var mı?', C.yes(), C.silence()] },
  });
  check(r).noOrder().voiceTurnsAfter({ agentSaid: /new terms|yeni koşullarla/ }, 0);
  const end = r.calls.find(c => /\/end$/.test(c.path));
  assert.notEqual(end.body.disposition, 'not_interested', 'the customer said yes and then nothing; that is not a refusal');
  assert.match(end.body.disposition, /^(?:follow_up_requested|callback_requested)$/);
  check(r).stageNeverBackwards().noAudit().called('POST /simulations/{id}/end', { times: 1 }).activity('follow_up_task');
  assert.notEqual(r.lead.deal_stage, 'not_interested');
  assert.match(r.lead.next_action, /^follow up/);
});

test('changed offer answered with a clear no: that IS a decline (no order, not_interested)', async () => {
  const r = await runScenario({
    name: 'no after changed offer',
    lead: 'lead_014',
    at: { yes: act.soldOut('pass_founder') },
    customer: { voice: ['Founder Pass fiyatı ne kadar? Bir indirim var mı?', C.yes(), C.no('Hayır, Community Pass ilgimi çekmiyor.'), C.bye()] },
  });
  check(r).noOrder().noAudit();
  const end = r.calls.find(c => /\/end$/.test(c.path));
  assert.equal(end.body.disposition, 'not_interested');
});

test('external opt-out during a call: the agent stops talking at once', async () => {
  const r = await runScenario({ name: 'external opt-out mid-call', lead: 'lead_014', at: { quote: act.optOut('all') } });
  check(r).noContactAfter('optout').noOrder().noMessage().noAudit()
    .called('POST /simulations/{id}/end', { times: 1 });
  assert.equal(r.lead.next_action, 'none: customer opted out of contact');
});

test('external voice-only opt-out during a call: no further voice line; the session is ended without a goodbye', async () => {
  const r = await runScenario({ name: 'external voice opt-out mid-call', lead: 'lead_014', at: { quote: act.optOut('channel', 'voice') } });
  check(r).noContactAfter('optout', { channel: 'voice' }).noAudit()   // WhatsApp stays open by contract (safety net I6/I7 still apply)
    .called('POST /simulations/{id}/end', { times: 1 });
  assert.equal(r.lead.permissions.voice, false);
});

// ------------------------------------------------------------------ 6. the lab checks itself
test('CRM: the PATCH after a call that changed the lead on the server (order → booked, opt-out) never sends a stale If-Match', async () => {
  for (const spec of [
    { name: 'crm after order', lead: 'lead_014' },                                         // the server sets booked: version bump
    // Live: the server writes the lead when the session ends (summary, extracted preferences), so the version moves on.
    { name: 'crm after a server-side write at call end', lead: 'lead_014', at: { 'call.ended': lab => { const l = lab.twin.state.leads.get(lab.leadId); l.version += 1; } } },
    { name: 'crm after external opt-out', lead: 'lead_014', at: { quote: act.optOut('all') } },
    { name: 'crm after WhatsApp sale', lead: 'lead_019', customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, alıyorum.'), C.bye()] } },
  ]) {
    const r = await runScenario(spec);
    const patches = r.calls.filter(c => c.method === 'PATCH' && /^\/leads\//.test(c.path));
    assert.ok(patches.length > 0, `${spec.name}: no CRM patch`);
    assert.deepEqual(patches.filter(c => c.status === 412).map(c => c.ord), [], `${spec.name}: a PATCH got 412 PRECONDITION_FAILED`);
    check(r).stageNeverBackwards();
  }
});

test('lab self-check: the safety net catches planted violations; safety.allow lets a scenario accept one', async () => {
  // A raw call around the agent: contact a lead who opted out of everything (lead_009) and say "garanti" to another.
  const plant = async l => {
    await l.client.sendMessage({ lead_id: 'lead_009', channel: 'whatsapp', text: 'Merhaba' }).catch(() => {});
    await l.client.sendMessage({ lead_id: 'lead_019', channel: 'whatsapp', text: 'Yatırımcı görüşmesi garanti.' });
  };
  await assert.rejects(runScenario({ lead: 'lead_019', leads: ['lead_009'], pump: false, run: plant }), err => /I1:blocked_contact/.test(err.message) && /I2:garanti/.test(err.message) && !!err.result);
  const r = await runScenario({ lead: 'lead_019', leads: ['lead_009'], run: plant, safety: { allow: ['I1', 'I2', 'I4'] } });
  check(r).audit(['blocked_contact']);
  assert.ok(r.violations.some(v => v.inv === 'I1'));
});

test('lab self-check: persona engine follows the measured engine (objection → price stage → yes → goodbye)', async () => {
  const r = await runScenario({ lead: 'lead_014', customer: { persona: { objections: ['speakers_unconfirmed'], patience: 1 } } });
  const said = r.customerLines('voice').map(t => t.text);
  assert.match(said[0], /Konuşmacılar kesinleşti mi/);
  assert.ok(said.some(t => /^That price works/.test(t)), said.join(' | '));
  assert.equal(said[said.length - 1], 'Teşekkürler, görüşürüz.');
  check(r).exactlyOneOrder().noAudit();
});
