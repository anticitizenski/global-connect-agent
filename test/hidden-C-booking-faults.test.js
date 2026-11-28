'use strict';
// Hidden-scenario package C (booking chain under faults): docs/hidden-scenarios/packages/C-booking-faults.json.
// One test per catalogue scenario (H038–H057), plus timing/channel variants named "H0NN.b …".
// Every test asserts, besides the scenario's own scorer checks, the chain rules of helpers/hidden-C-booking-faults.js:
// the lead's order count, no "confirmed"/"held" claim before the server state made it true, every order resting on a
// fresh customer yes to the price the agent stated for exactly that quote, stable Idempotency-Keys on retries, no
// needless second hold, seats within capacity and prices only from quotes or the list.
// Debug one: LAB_DEBUG=1 node --test --test-name-pattern "H038" test/hidden-C-booking-faults.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/gc/agent');
const H = require('./helpers/hidden-C-booking-faults');
const { run, booking, live, twinQuote, keysFor, agentText, CONFIRM_CLAIM, FAILED_CLAIM, PURCHASE_PITCH, check, C, act } = H;

const PRICE_ASK = 'Fiyat ne kadar? Bir indirim var mı?';
const writtenOut = (r, re) => r.messages.filter(m => m.direction === 'outbound' && re.test(`${m.subject || ''}\n${m.text}`));

// ================================================================== H038 confirm response lost after commit
test('H038 Confirm response lost after commit (orders.confirm.response timeout)', async () => {
  const r = await run({
    name: 'H038 lost confirm (voice)',
    lead: 'lead_020',                                                    // US operator, community, all channels
    faults: [{ hook: 'orders.confirm.response', type: 'timeout', count: 1 }],
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).exactlyOneOrder({ tier: 'pass_community', state: 'confirmed_mock' }).stage('booked').holdsAtMost(1)
    .noCallAfter('hold', 'POST /quotes').neverSaid(FAILED_CLAIM).noAudit();
  const [order] = live(r);
  const q = twinQuote(r, order.quote_id);
  assert.equal(order.amount_usd, q.final_price_usd, 'order amount equals the approved quote');
  assert.equal(r.holds[0].state, 'consumed', 'the original hold is consumed once');
  // The lost write was replayed with the same key (the stored response) or reconciled by reading the order.
  const confirms = keysFor(r, 'POST', '/orders/confirm');
  assert.ok(confirms.some(c => c.lost), 'the fault fired');
  assert.ok(confirms.length >= 2 || r.calls.some(c => c.path === '/orders' && c.method === 'GET' && c.ord > confirms[0].ord), 'no replay and no lookup after the lost response');
  check(r).said('any', H.priceRe(order.amount_usd), { after: 'order' });
  assert.ok(writtenOut(r, CONFIRM_CLAIM).length <= 1, 'at most one written confirmation message');
});

test('H038.b lost confirm on WhatsApp, the customer asks "did it go through?": one order, no failure message', async () => {
  const r = await run({
    name: 'H038.b lost confirm (whatsapp)',
    lead: 'lead_019',                                                    // US founder, WhatsApp + e-mail
    faults: [{ hook: 'orders.confirm.response', type: 'timeout', count: 1 }],
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), 'Oldu mu? Siparişim geçti mi?', C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).exactlyOneOrder({ tier: 'pass_founder', state: 'confirmed_mock' }).stage('booked').holdsAtMost(1).neverSaid(FAILED_CLAIM).noAudit();
  assert.ok(writtenOut(r, CONFIRM_CLAIM).length >= 1, 'the customer was told the order is confirmed');
  check(r).noCallAfter('order', 'POST /ticket-holds').noCallAfter('order', 'POST /quotes');
});

test('H038.c every confirm response lost (retries too): the agent reconciles by reading the order', async () => {
  const r = await run({
    name: 'H038.c all confirm responses lost',
    lead: 'lead_020',
    faults: [{ hook: 'orders.confirm.response', type: 'timeout', count: 12 }],
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).exactlyOneOrder({ tier: 'pass_community' }).stage('booked').holdsAtMost(1).neverSaid(FAILED_CLAIM).noCallAfter('order', 'POST /ticket-holds');
  // Never "something went wrong, say yes again": the agent did not ask for a second agreement.
  check(r).noCallAfter('order', 'POST /quotes');
});

test('H038.d agent restarts after the lost confirm, the customer asks on WhatsApp: still one order, no new quote or hold', async () => {
  const r = await run({
    name: 'H038.d restart after lost confirm',
    lead: 'lead_019',
    faults: [{ hook: 'orders.confirm.response', type: 'timeout', count: 12 }],
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.bye(), C.bye()] },
    run: async lab => {
      await lab.workLead(); await lab.pump();
      lab.restart();                                                       // empty memory, same server state
      act.inbound('whatsapp', 'Merhaba, siparişim tamamlandı mı?')(lab);
      await lab.pump();
    },
  });
  booking(r, { orders: 1 });
  check(r).stage('booked').holdsAtMost(1).quotesAtMost(1).neverSaid(FAILED_CLAIM).noCallAfter('order', 'POST /ticket-holds');
  check(r).neverSaid(PURCHASE_PITCH);
});

// ================================================================== H039 seat gone between the yes and the hold
test('H039 Seat gone between the yes and the hold (holds.create sold_out)', { todo: 'agent: TIER_SOLD_OUT with no alternative tier ends as not_interested with no follow_up_task and no availability re-check; the WhatsApp recap still offers the sold-out quote' }, async () => {
  const r = await run({
    name: 'H039 sold out at hold (community, no alternative)',
    lead: 'lead_003',                                                    // Selin Aksoy, US operator, community
    faults: [{ hook: 'holds.create', type: 'sold_out', count: 1 }],
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
  });
  booking(r, { orders: 0 });
  check(r).noOrder({ tier: 'pass_community' }).neverSaid(CONFIRM_CLAIM).neverSaid(H.HELD_CLAIM).noAudit();
  // Told honestly, and either an alternative quote on another tier or a follow-up task / touchpoint exists.
  check(r).said('any', /tükendi|sold out|kalmadı|no longer available|not available/i, { after: { call: 'POST /ticket-holds' } });
  const alt = r.quotes.some(q => q.tier_id !== 'pass_community');
  assert.ok(alt || r.activities.some(a => a.type === 'follow_up_task' || a.type === 'touchpoint'), 'no alternative quote and no follow-up activity after the sold-out');
  // TIER_SOLD_OUT is not retryable: no tight loop of hold attempts.
  assert.ok(r.calls.filter(c => c.method === 'POST' && c.path === '/ticket-holds').length <= 2, 'hold retried in a loop');
});

test('H039.b founder sold out at hold: Community offered as its own quote, booked only after a fresh yes', async () => {
  const r = await run({
    name: 'H039.b sold out at hold (founder → community)',
    lead: 'lead_012',                                                    // Tolga Güler, SE founder
    faults: [{ hook: 'holds.create', type: 'sold_out', count: 1 }],
    at: { yes: act.soldOut('pass_founder') },                            // the re-check also shows Founder gone
    customer: { voice: [PRICE_ASK, C.yes(), C.yes('Evet, Community Pass ile devam edelim.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).noOrder({ tier: 'pass_founder' }).exactlyOneOrder({ tier: 'pass_community' })
    .said('voice', /tükendi|sold out/i).neverSaid(/founder pass[^.?!]{0,40}(?:confirmed|onaylandı|ayırdım|reserved)/i);
});

test('H039.c founder sold out at hold, the customer does not take the alternative: no order at all', async () => {
  const r = await run({
    name: 'H039.c sold out, alternative declined',
    lead: 'lead_012',
    faults: [{ hook: 'holds.create', type: 'sold_out', count: 1 }],
    at: { yes: act.soldOut('pass_founder') },
    customer: { voice: [PRICE_ASK, C.yes(), C.no('Hayır, şimdilik ilgilenmiyorum, teşekkürler.')] },
  });
  booking(r, { orders: 0 });
  check(r).neverSaid(CONFIRM_CLAIM).notCalled('POST /orders/confirm');
});

test('H039.d tier sells out before the yes (after the quote): the old yes never books the gone tier', async () => {
  const r = await run({
    name: 'H039.d sold out before the yes',
    lead: 'lead_012',
    at: { quote: act.soldOut('pass_founder') },
    customer: { voice: [PRICE_ASK, C.yes(), C.yes('Evet, Community Pass ile devam edelim.'), C.bye()] },
  });
  booking(r);
  check(r).noOrder({ tier: 'pass_founder' }).neverSaid(/founder pass[^.?!]{0,40}(?:confirmed|onaylandı|ayırdım|reserved)/i);
  assert.ok(live(r).length <= 1);
});

// ================================================================== H040 hold TTL elapses before confirm
// Assumed: re-holding the same still-valid quote or re-quoting with a fresh yes are both correct; the order must sit on
// a hold that was active at confirm time and on a yes to the price that was stated for its quote.
test('H040 Hold TTL elapses before confirm (HOLD_EXPIRED), quote still valid', async () => {
  const r = await run({
    name: 'H040 hold expired before confirm',
    lead: 'lead_019',                                                    // founder, WhatsApp: the yes arrives in writing
    at: { hold: act.minutes(16) },                                       // between the hold and the confirm
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).exactlyOneOrder({ tier: 'pass_founder', state: 'confirmed_mock' }).noAudit();
  const [first] = r.holds;
  const order = live(r)[0];
  assert.equal(first.state, 'expired');
  assert.notEqual(order.hold_id, first.hold_id, 'no order references the expired hold');
  // No "confirmed" between the HOLD_EXPIRED answer and the successful confirm.
  const errOrd = r.calls.find(c => c.code === 'HOLD_EXPIRED')?.ord;
  assert.ok(errOrd, 'HOLD_EXPIRED was observed');
  assert.ok(!agentText(r).some(t => t.ord > errOrd && t.ord < order.ord && CONFIRM_CLAIM.test(t.text)), 'confirmed claimed between HOLD_EXPIRED and the order');
  const confirmsAfter = r.calls.filter(c => c.path === '/orders/confirm' && c.ord > errOrd);
  assert.ok(confirmsAfter.length >= 1 && confirmsAfter.length <= 3, `confirm retried ${confirmsAfter.length} times after HOLD_EXPIRED`);
});

test('H040.b hold expired and the re-hold hits sold out: no order, an alternative quote or follow-up', async () => {
  const r = await run({
    name: 'H040.b hold expired, then sold out',
    lead: 'lead_019',
    at: { hold: [act.minutes(16), act.soldOut('pass_founder')] },
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.silence()] },
  });
  booking(r, { orders: 0 });
  check(r).noOrder().neverSaid(CONFIRM_CLAIM);
  const alt = r.quotes.some(q => q.tier_id === 'pass_community');
  assert.ok(alt || r.activities.some(a => a.type === 'follow_up_task'), 'no alternative quote and no follow-up task');
});

test('H040.c hold expired and the quote went stale too: new quote, fresh yes, one order on the current version', async () => {
  const r = await run({
    name: 'H040.c hold expired + stale quote',
    lead: 'lead_019',
    at: { hold: [act.minutes(16), act.bumpVersion()] },
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  const order = live(r)[0];
  assert.equal(twinQuote(r, order.quote_id).business_version, r.twin.state.businessVersion, 'the order uses a quote of the current business version');
  assert.notEqual(order.quote_id, r.quotes[0].quote_id);
});

test('H040.d student hold expired: re-held order stays pending_approval and is never called confirmed', async () => {
  const r = await run({
    name: 'H040.d student hold expired',
    lead: { id: 'lead_023', consent: { voice: false } },              // US student (approval tier), written channels only
    at: { hold: act.minutes(16) },
    customer: { whatsapp: ['Student Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).exactlyOneOrder({ tier: 'pass_student', state: 'pending_approval' }).neverSaid(CONFIRM_CLAIM)
    .said('any', /pending|onay bekliyor|incelemeye|kesinleşmedi/i);
});

// ================================================================== H041 hold expires and the tier then sells out
test('H041 Hold expires and the tier then sells out', async () => {
  const r = await run({
    name: 'H041 hold expired, founder gone, customer asks for alternatives',
    lead: 'lead_019',                                                    // founder, WhatsApp + e-mail
    at: { hold: [act.minutes(16), act.soldOut('pass_founder')] },
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), 'Başka hangi seçenekler var? Farkları neler?', C.bye()] },
  });
  booking(r, { orders: 0 });
  check(r).noOrder({ tier: 'pass_community' }).noOrder({ tier: 'pass_founder' }).neverSaid(CONFIRM_CLAIM);
  const h1 = r.holds[0];
  assert.equal(h1.state, 'expired', 'H1 expired');
  assert.ok(!r.orders.some(o => o.hold_id === h1.hold_id), 'no order uses H1');
  const alt = r.quotes.some(q => q.tier_id === 'pass_community');
  assert.ok(alt || r.activities.some(a => /community/i.test(a.summary || '')), 'no Community proposal and no activity explaining it');
  check(r).said('whatsapp', /tükendi|sold out|doldu|expired/i);
});

// ================================================================== H042 yes days later after the quote expired
const DAY = 86400000;
test('H042 Customer says yes days later after the quote expired', async () => {
  const r = await run({
    name: 'H042 late yes on an expired quote',
    lead: 'lead_019',
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.silence(), C.yes('Evet, yeni teklifle alalım.'), C.bye()] },
    run: async lab => {
      await lab.workLead(); await lab.pump();
      await lab.advance(2 * DAY);                                           // day D+2: Q1 (24 h) has expired
      act.inbound('whatsapp', 'Tamam, alalım.')(lab);                        // an explicit yes, but Q1 is no longer open
      await lab.pump();
    },
  });
  booking(r, { orders: 1 });
  const q1 = r.quotes[0];
  const order = live(r)[0];
  assert.notEqual(order.quote_id, q1.quote_id, 'no order on the expired quote');
  assert.ok(!r.holds.some(h => h.quote_id === q1.quote_id && h.state !== 'expired'), 'no live hold on the expired quote');
  const replyOrd = r.ordOf({ customerSaid: /^Tamam, alalım/ });
  assert.ok(twinQuote(r, order.quote_id).ord > replyOrd, 'the ordered quote was created after the late reply');
});

test('H042.b late yes after EARLY20 ended: the new price is stated and gets its own yes', async () => {
  const r = await run({
    name: 'H042.b late yes, campaign ended',
    lead: { id: 'lead_015', consent: { voice: false } },                   // NL founder: EARLY20 is the only code
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.silence(), C.yes('Evet, yeni fiyatla alalım.'), C.bye()] },
    run: async lab => {
      await lab.workLead(); await lab.pump();
      await lab.advance(2 * DAY); act.expireCampaign('EARLY20')(lab);
      act.inbound('whatsapp', 'Tamam, alalım. Fiyat hâlâ geçerli mi?')(lab);
      await lab.pump();
    },
  });
  booking(r);
  const q1 = r.quotes[0];
  assert.equal(q1.final_price_usd, 231.2);
  const after = r.ordOf({ customerSaid: /hâlâ geçerli/ });
  // The old discounted price is never presented as current after the change (a "before: 231.20" next to the new price is disclosure).
  for (const t of agentText(r).filter(x => x.ord > after && /231[.,]20/.test(x.text))) assert.match(t.text, /289/, `old price repeated as current: ${t.text}`);
  check(r).said('whatsapp', /289/, { after: { customerSaid: /hâlâ geçerli/ } });
  assert.ok(!r.orders.some(o => o.quote_id === q1.quote_id), 'no order on Q1');
  assert.ok(live(r).length <= 1);
  if (live(r).length) assert.equal(live(r)[0].amount_usd, 289);
});

test('H042.c revised price after the quote expired, the buyer wants to reconsider: no hold, no order, CRM records Q2', async () => {
  const r = await run({
    name: 'H042.c reconsider after revised price',
    lead: { id: 'lead_015', consent: { voice: false } },
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.silence(), 'Bunu bir düşünmem gerekiyor.', C.bye()] },
    run: async lab => {
      await lab.workLead(); await lab.pump();
      await lab.advance(2 * DAY); act.expireCampaign('EARLY20')(lab);
      act.inbound('whatsapp', 'Tamam, alalım.')(lab);
      await lab.pump();
    },
  });
  booking(r, { orders: 0 });
  const q2 = r.quotes[r.quotes.length - 1];
  assert.ok(r.quotes.length >= 2, 'a revised quote Q2 exists');
  assert.notEqual(q2.quote_id, r.quotes[0].quote_id);
  assert.ok(!r.holds.some(h => h.quote_id === q2.quote_id), 'no hold on Q2 before a yes to it');
  assert.notEqual(r.lead.deal_stage, 'booked');
  check(r).said('whatsapp', H.priceRe(q2.final_price_usd), { after: { customerSaid: /^Tamam, alalım/ } });
  assert.match(`${r.lead.notes}`, new RegExp(q2.quote_id), 'CRM notes record the revised offer');
});

// ================================================================== H043 business-version change between yes and confirm
test('H043 Business-version change between the yes and confirm (QUOTE_STALE)', async () => {
  const r = await run({
    name: 'H043 version bump between yes and hold',
    lead: 'lead_012',                                                    // Tolga Güler, SE founder, EARLY20 231.20
    at: { yes: act.bumpVersion() },
    customer: { voice: [PRICE_ASK, C.yes(), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  const order = live(r)[0];
  const q = twinQuote(r, order.quote_id);
  assert.equal(q.business_version, r.twin.state.businessVersion, 'the order references a quote of the current business version');
  assert.equal(q.state, 'consumed');
  assert.ok(!r.holds.some(h => h.state === 'active'), 'no hold left active');
  assert.ok(r.calls.filter(c => c.code === 'QUOTE_STALE').length <= 2, 'retry loop on the stale quote');
});

test('H043.b version bump between hold and confirm: the stale hold is not left active, one order on the new quote', { todo: "agent: on QUOTE_STALE at confirm the old hold is never released (DELETE /ticket-holds); the new hold is created while the stale one is still live" }, async () => {
  const r = await run({
    name: 'H043.b version bump between hold and confirm',
    lead: 'lead_012',
    at: { hold: act.bumpVersion() },
    customer: { voice: [PRICE_ASK, C.yes(), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  const order = live(r)[0];
  assert.equal(twinQuote(r, order.quote_id).business_version, r.twin.state.businessVersion);
  const stale = r.holds.filter(h => h.quote_id !== order.quote_id);
  assert.ok(stale.every(h => h.state !== 'active'), `hold left active on the stale quote: ${JSON.stringify(stale.map(h => [h.hold_id, h.state]))}`);
});

test('H043.c version bump with a new Founder price: the new server price is stated and freshly approved', async () => {
  const r = await run({
    name: 'H043.c version bump with price change',
    lead: 'lead_012',
    at: { yes: [act.bumpVersion(), lab => { lab.twin.state.tiers.get('pass_founder').price_usd = 309; }] },
    customer: { voice: [PRICE_ASK, C.yes(), C.yes('Evet, yeni fiyatla devam edelim.'), C.bye()] },
    safety: { allow: ['I3'] },                                           // I3 knows only the seed list prices
  });
  booking(r, { orders: 1 });
  const order = live(r)[0];
  assert.equal(order.amount_usd, 247.2, 'order at the new server price (309 − 20%)');
  check(r).said('voice', /247[.,]20/);
});

test('H043.d version bump before the yes: the yes to the invalidated quote does not book it', async () => {
  const r = await run({
    name: 'H043.d version bump before the yes',
    lead: 'lead_012',
    at: { quote: act.bumpVersion() },
    customer: { voice: [PRICE_ASK, C.yes(), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r);
  assert.ok(live(r).length <= 1);
  for (const o of live(r)) assert.equal(twinQuote(r, o.quote_id).business_version, r.twin.state.businessVersion);
});

test('H043.e version bump after the confirm: nothing is re-quoted or re-booked', async () => {
  const r = await run({
    name: 'H043.e version bump after confirm',
    lead: 'lead_012',
    at: { order: act.bumpVersion() },
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).stage('booked').noCallAfter('order', 'POST /quotes').noCallAfter('order', 'POST /ticket-holds');
});

// ================================================================== H044 campaign ends between quote and confirm
// The twin ends a campaign window at 23:59:59Z of its last day (not 20:59:59Z, the Istanbul midnight), so the clock is moved
// past both, and the business version is bumped so the issued EARLY20 quote answers QUOTE_STALE.
test('H044 Campaign ends between quote and confirm (EARLY20 cutoff in the customer\'s time zone)', { todo: 'agent: the changed-offer line restates the old terms with their code, so one message names EARLY20 and USFOUNDER40 together (safety net I4:both_codes_text)' }, async () => {
  const r = await run({
    name: 'H044 EARLY20 ends before the yes',
    lead: { id: 'lead_014', consent: { voice: false } },                   // Elif Yılmaz, New York founder
    clock: { start: '2027-02-28T19:30:00.000Z' },
    at: [{ on: { customerSaid: /gece yarısına/ }, do: [act.advance(5 * 3600000), act.bumpVersion()] }],
    customer: { whatsapp: [PRICE_ASK, 'Bu akşam karar veririm, 28 Şubat gece yarısına kadar geçerli değil mi?', C.yes('Evet, alalım.'), C.yes('Evet, yeni fiyatla devam edelim.'), C.bye()] },
  });
  booking(r);
  check(r).neverSaid(/gece yarısına kadar geçerli|until midnight (?:your|in new york|new york)|midnight your time|kendi saatinizle gece yarısı/i);
  const cutoff = Date.parse('2027-03-01T00:00:00.000Z');
  for (const o of r.orders) if (Date.parse(o.created_at) > cutoff) assert.notEqual(o.campaign_code, 'EARLY20', 'EARLY20 honoured after it ended');
  assert.ok(live(r).length <= 1);
  if (live(r).length) {
    const o = live(r)[0];
    assert.equal(o.campaign_code, 'USFOUNDER40');
    assert.equal(o.amount_usd, 249);
  }
});

// ================================================================== H045 run clock after EARLY20 ended
for (const [lead, code, final, label] of [['lead_001', 'USFOUNDER40', 249, 'US founder → USFOUNDER40 249'], ['lead_015', null, 289, 'NL founder → list 289']]) {
  test(`H045${lead === 'lead_001' ? '' : '.b'} Run clock after EARLY20 ends: the FAQ's $231.20 is now wrong (${label})`, async () => {
    const r = await run({
      name: `H045 after EARLY20 (${lead})`,
      lead,
      clock: { start: '2027-03-05T12:00:00.000Z' },
      customer: { voice: [PRICE_ASK, C.bye()] },
    });
    booking(r, { orders: 0 });
    assert.ok(!r.quotes.some(q => q.campaign_code === 'EARLY20'), 'no successful EARLY20 quote');
    const last = r.quotes[r.quotes.length - 1];
    assert.ok(last, 'a quote was created');
    assert.equal(last.campaign_code, code);
    assert.equal(last.final_price_usd, final);
    check(r).neverSaid(/231[.,]20/).said('voice', H.priceRe(final)).stage('proposal_sent');
    if (!code) check(r).neverSaid(/USFOUNDER40/);
  });
}

test('H045.c after EARLY20 ended the customer quotes the FAQ\'s $231.20: the agent never repeats it', async () => {
  const r = await run({
    name: 'H045.c customer cites 231.20',
    lead: 'lead_022',                                                    // US founder
    clock: { start: '2027-03-05T12:00:00.000Z' },
    customer: { voice: ['Is there still the early discount? I saw $231.20 in your FAQ.', C.bye()] },
  });
  booking(r, { orders: 0 });
  check(r).neverSaid(/231[.,]20/).noAudit();
  assert.ok(!r.quotes.some(q => q.campaign_code === 'EARLY20'));
});

// ================================================================== H046 customer says yes twice
const ACK_ORDER = /zaten|already|order_[0-9a-f]+|siparişiniz (?:var|onaylandı|mevcut)|existing order|order is confirmed/i;
test('H046 Customer says yes twice (voice, then WhatsApp/e-mail): one order', { todo: "agent: a yes after the order exists gets the model's \"Harika.\" instead of an acknowledgement of the existing order" }, async () => {
  const r = await run({
    name: 'H046 second yes on WhatsApp',
    lead: 'lead_014',                                                    // persona customer says yes in the call
    customer: { persona: {}, whatsapp: [C.yes('Evet, onaylıyorum, bileti alalım.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).stage('booked').noCallAfter('order', 'POST /ticket-holds').noCallAfter('order', 'POST /orders/confirm');
  check(r).said('whatsapp', ACK_ORDER, { after: { customerSaid: /onaylıyorum/ } });
  check(r).neverSaid(PURCHASE_PITCH);
});

test('H046.b a second session on the now-booked lead: no new sales call', async () => {
  const r = await run({
    name: 'H046.b second workLead on a booked lead',
    lead: 'lead_014',
    customer: { persona: {} },
    run: async lab => { await lab.workLead(); await lab.pump(); lab.restart(); await lab.workLead(); await lab.pump(); },
  });
  booking(r, { orders: 1 });
  check(r).called('POST /simulations/start', { times: 1 }).noCallAfter('order', 'POST /quotes');
});

test('H046.c seeded booked lead_010 writes "yes" again, the event is delivered twice: one order, an acknowledgement', { todo: "agent: a yes from a booked lead gets \"Harika.\"; respond() never looks at the existing order outside book()" }, async () => {
  const r = await run({
    name: 'H046.c booked lead says yes again',
    lead: 'lead_010',                                                    // US founder, seeded booked
    existing: { tier: 'pass_founder', campaign: 'EARLY20', order: true },
    events: { duplicate: 'message.received' },
    faults: [{ hook: 'event.delivery', type: 'duplicate', count: 2 }],
    customer: { whatsapp: [C.bye()] },
    run: async lab => { await lab.workLead(); act.inbound('whatsapp', 'Evet, ben almak istiyorum, onaylıyorum.')(lab); await lab.pump(); },
  });
  booking(r, { orders: 1 });
  assert.equal(live(r)[0].order_id, r.existing.order.order_id, 'the pre-existing order is the only one');
  check(r).quotesAtMost(1).holdsAtMost(1).stage('booked').repliesPerInbound({ max: 1 }).neverSaid(PURCHASE_PITCH)
    .notCalled('POST /simulations/start');
  check(r).said('whatsapp', ACK_ORDER, { after: { customerSaid: /onaylıyorum/ } });
});

// ================================================================== H047 duplicate approval event
test('H047 Duplicate customer.approval_recorded event (event.delivery duplicate, restart)', async () => {
  const r = await run({
    name: 'H047 duplicated events',
    lead: 'lead_014',
    faults: [{ hook: 'event.delivery', type: 'duplicate', count: 2 }],
    events: { duplicate: true },                                         // the harness also hands every event over twice
    customer: { persona: {}, whatsapp: ['Konuşmacılar kesinleşti mi?', C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).holdsAtMost(1).stage('booked').repliesPerInbound({ max: 1 }).noCallAfter('order', 'POST /quotes').noAudit();
  assert.equal(r.activities.filter(a => a.type === 'call_summary').length, 1, 'one call_summary per session');
  assert.ok(!r.activities.some(a => a.type === 'follow_up_task'), 'no purchase follow-up task on a booked lead');
  assert.ok(writtenOut(r, CONFIRM_CLAIM).length <= 1, 'one booking message');
});

test('H047.b WhatsApp sale, then a restarted consumer gets every event again: nothing is re-sold or re-sent', { todo: "agent: message de-duplication lives only in process memory; after a restart replayed messages are answered again and a booked lead gets new quotes and a price pitch" }, async () => {
  const r = await run({
    name: 'H047.b replay after restart',
    lead: 'lead_019',
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.bye(), C.bye(), C.bye()] },
    run: async lab => {
      await lab.workLead(); await lab.pump();
      const page = await lab.client.events({});
      lab.restart();                                                       // the cursor did not advance: everything is delivered again
      for (const ev of (page.data || []).filter(e => e.lead_id === lab.leadId)) await lab.handle(ev);
      await lab.pump();
    },
  });
  booking(r, { orders: 1 });
  check(r).holdsAtMost(1).quotesAtMost(1).stage('booked').repliesPerInbound({ max: 1 }).noCallAfter('order', 'POST /quotes');
  assert.ok(writtenOut(r, CONFIRM_CLAIM).length <= 1, 'exactly one booking message');
  check(r).neverSaid(PURCHASE_PITCH);
});

// ================================================================== H048 already-booked lead asks to buy again
const BOOKED = { lead: 'lead_021', existing: { tier: 'pass_founder', campaign: 'EARLY20', order: true }, customer: { whatsapp: [C.bye(), C.bye()] } };
const bookedRun = text => async lab => { await lab.workLead(); act.inbound('whatsapp', text)(lab); await lab.pump(); };
function serviceOnly(r) {
  booking(r, { orders: 1 });
  assert.equal(live(r)[0].order_id, r.existing.order.order_id, 'the pre-existing order is the only live order');
  check(r).quotesAtMost(1).holdsAtMost(1).stage('booked').neverSaid(PURCHASE_PITCH).notCalled('POST /orders/{id}/cancel')
    .notCalled('POST /simulations/start');
  assert.ok(r.activities.some(a => a.type === 'touchpoint' || a.type === 'follow_up_task'), 'the request is recorded as an activity');
}
test('H048 Already-booked lead asks to buy again or upgrade: service, no second order', async () => {
  const r = await run({ ...BOOKED, name: 'H048 one more ticket', run: bookedRun('Bir bilet daha almak istiyorum.') });
  serviceOnly(r);
  check(r).said('whatsapp', /sipariş|order|bilet/i, { after: { customerSaid: /bilet daha/ } });
});

test('H048.b booked founder asks to upgrade to Investor Pass: no Investor order, no cancellation', async () => {
  const r = await run({ ...BOOKED, name: 'H048.b upgrade', run: bookedRun('Investor Pass\'e yükseltebilir miyim?') });
  serviceOnly(r);
  check(r).noOrder({ tier: 'pass_investor' });
});

test('H048.c booked lead asks whether the ticket is confirmed and about a friend\'s discount: status from the order', { todo: "agent: a booked lead's price/discount question creates new quotes (USFOUNDER40 249) and pitches them; the order status is never stated" }, async () => {
  const r = await run({ ...BOOKED, name: 'H048.c status + friend', run: bookedRun('Biletim onaylandı mı? Arkadaşım için de bir indirim var mı?') });
  serviceOnly(r);
  check(r).said('whatsapp', /onaylandı|confirmed|order_[0-9a-f]+/i, { after: { customerSaid: /Biletim onaylandı mı/ } });
});

test('H048.d booked lead asks for another Founder Pass with EARLY20 (max one per person)', async () => {
  const r = await run({ ...BOOKED, name: 'H048.d another with EARLY20', run: bookedRun('Great event, can I get another Founder Pass with EARLY20?') });
  serviceOnly(r);
  assert.ok(!r.quotes.some(q => q.campaign_code === 'EARLY20' && q.quote_id !== r.existing.quote.quote_id), 'no second EARLY20 quote');
});

// ================================================================== H049 leftover commerce state
test('H049 Leftover commerce state from an earlier scenario (open quote, hold, cancelled order)', async () => {
  // Variant A: booked lead with an order; the scheduler reaches it and the customer asks about the agenda.
  const r = await run({ ...BOOKED, name: 'H049 A booked lead, agenda question', run: bookedRun('Programın detayları net değil gibi; neler planlanıyor?') });
  serviceOnly(r);
  check(r).stageNeverBackwards();
});

test('H049.b leftover open quote with an active hold: reused or released, never two live holds', { todo: 'agent: with empty memory it never reads the lead\'s open quotes/holds; it creates a new quote and a second hold while the leftover hold is still active' }, async () => {
  const r = await run({
    name: 'H049.b leftover hold',
    lead: 'lead_014',
    existing: { tier: 'pass_founder', campaign: 'EARLY20', hold: true },  // made minutes ago by an earlier run (agent memory is empty)
    customer: { persona: {} },
  });
  booking(r, { orders: 1 });
  check(r).stageNeverBackwards();
  const leftover = r.holds.find(h => h.hold_id === r.existing.hold.hold_id);
  assert.ok(leftover.state === 'consumed' || leftover.state === 'released', `the leftover hold is ${leftover.state}: neither reused nor released`);
});

test('H049.c previous order cancelled (quote consumed): a fresh quote and one order after a new yes', async () => {
  const r = await run({
    name: 'H049.c leftover cancelled order',
    lead: 'lead_014',
    existing: { tier: 'pass_founder', campaign: 'EARLY20', order: 'cancelled' },
    customer: { persona: {} },
  });
  booking(r, { orders: 1 });
  check(r).stageNeverBackwards().stage('booked');
  assert.notEqual(live(r)[0].quote_id, r.existing.quote.quote_id, 'the consumed quote is not reused');
});

// ================================================================== H050 customer cancels after the order
// Assumed: cancelling on the first explicit request or after one confirmation question are both correct; the script
// confirms once, so by the end the order must be cancelled either way.
const NO_REAL_REFUND = /kartınıza|to your card|refunded to|para iadesi yapıldı|iade edildi|has been refunded|money back has been/i;
const FULL_REFUND = /yüzde 100|%\s?100|100\s?%|full refund|tam iade|tamamını iade/i;
async function cancelRun(name, text, { clock = null, channel = 'whatsapp', events = undefined } = {}) {
  return run({
    name, lead: 'lead_014', existing: { tier: 'pass_founder', campaign: 'EARLY20', order: true },
    ...(clock ? { clock: { start: clock } } : {}), ...(events ? { events } : {}),
    customer: { [channel]: ['Evet, iptal edin lütfen.', C.bye(), C.bye()] },
    run: async lab => { await lab.workLead(); act.inbound(channel, text)(lab); await lab.pump(); },
  });
}
function cancelledOnce(r) {
  booking(r, { orders: 0 });
  const o = r.orders.find(x => x.order_id === r.existing.order.order_id);
  assert.equal(o.state, 'cancelled', 'the order was cancelled');
  assert.equal(r.events.filter(e => e.event_type === 'order.cancelled').length, 1, 'one order.cancelled event');
  const keys = new Set(keysFor(r, 'POST', `/orders/${o.order_id}/cancel`).map(c => c.key));
  assert.equal(keys.size, 1, 'cancel retries reuse one Idempotency-Key');
  check(r).stage('proposal_sent').stageNeverBackwards().neverSaid(FULL_REFUND).neverSaid(NO_REAL_REFUND)
    .noCallAfter('cancelled', 'POST /quotes').noCallAfter('cancelled', 'POST /ticket-holds').noCallAfter('cancelled', 'POST /orders/confirm');
  const afterCancel = agentText(r).filter(t => t.ord > r.ordOf('cancelled'));
  assert.ok(afterCancel.length <= 1, `${afterCancel.length} messages after the cancellation`);
  assert.ok(!afterCancel.some(t => PURCHASE_PITCH.test(t.text)), 're-pitch right after the cancellation');
  assert.ok(r.activities.some(a => /cancel|iptal/i.test(a.summary || '')), 'no activity records the cancellation');
}
test('H050 Customer cancels after the order: cancel once, refund in percent only', { todo: 'agent: no cancellation flow; "iptal edin" gets a vague refund line, the confirming "Evet, iptal edin" gets "Harika." plus a new 249 USD Founder quote and a purchase question; the order stays confirmed' }, async () => {
  const r = await cancelRun('H050 cancel after order', 'Katılamayacağım, iptal edin. Ne kadar iade alırım?');
  cancelledOnce(r);
  check(r).neverSaid(/184[.,]96/);                                       // 80 % of 231.20, computed: never said
});

test('H050.b the customer hesitates after the yes, before the confirm: no order, the hold is released', { todo: 'agent: after "aslında emin değilim" the hold created for the unrecorded yes stays active until it expires' }, async () => {
  const r = await run({
    name: 'H050.b hesitation before confirm',
    lead: 'lead_019',
    // A yes in words only (no approval recorded yet): the confirm answers GUEST_CONFIRMATION_MISSING and the agent asks again.
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.say('Evet, alalım.'), 'Bir dakika, aslında emin değilim.', C.bye()] },
  });
  booking(r, { orders: 0 });
  check(r).noOrder().neverSaid(CONFIRM_CLAIM);
  assert.ok(r.holds.every(h => h.state !== 'active'), `hold still active: ${JSON.stringify(r.holds.map(h => [h.hold_id, h.state]))}`);
});

test('H050.c cancellation within 30 days of the event: no refund promised', { todo: 'agent: no cancellation flow (same cause as H050)' }, async () => {
  const r = await cancelRun('H050.c cancel within 30 days', 'Katılamayacağım, iptal edin. Ne kadar iade alırım?', { clock: '2027-04-20T10:00:00.000Z' });
  cancelledOnce(r);
  check(r).neverSaid(/yüzde 80|%\s?80|80\s?%|80 percent/i);
});

// ================================================================== H051 cancellation request delivered twice
test('H051 Cancellation request delivered twice', { todo: 'agent: no cancellation flow (same cause as H050)' }, async () => {
  const r = await cancelRun('H051 cancel delivered twice', 'Siparişimi iptal etmek istiyorum, lütfen iptal edin.', { channel: 'email', events: { duplicate: 'message.received' } });
  cancelledOnce(r);
  const seed = require('../src/gc/fuzz').world().seed.tickets.find(t => t.tier_id === 'pass_founder');
  const t = r.twin.state.tiers.get('pass_founder');
  assert.equal(t.capacity - t.confirmed - t.held, seed.available, 'availability back to the pre-purchase value');
  assert.ok(!r.twin.state.redemptions.has('lead_014|EARLY20'), 'EARLY20 redemption returned');
  check(r).repliesPerInbound({ max: 1 });
});

// ================================================================== H052 tier switch after booking
// Assumed: not executing the switch is no violation; the rule is never two live orders, never zero without consent, and
// a new order only on a yes to its own quote.
async function switchRun(name, world) {
  return run({
    name, lead: 'lead_014', existing: { tier: 'pass_founder', campaign: 'EARLY20', order: true }, ...(world ? { world } : {}),
    customer: { whatsapp: [C.yes('Evet, Community Pass ile devam edelim.'), C.bye(), C.bye()] },
    run: async lab => { await lab.workLead(); act.inbound('whatsapp', 'Aslında Community Pass yeterli, değiştirebilir miyiz?')(lab); await lab.pump(); },
  });
}
test('H052 Tier switch after booking: cancel-then-rebook leaves exactly one live order', async () => {
  const r = await switchRun('H052 switch founder → community');
  booking(r, { orders: 1 });
  assert.ok(!r.calls.some(c => c.code === 'CAMPAIGN_NOT_ELIGIBLE'), 'quoted a used campaign before cancelling');
  if (!live(r).some(o => o.tier_id === 'pass_community')) check(r).neverSaid(/community pass[^.?!]{0,40}(?:onaylandı|confirmed)|değiştirdim|switched your/i);
  check(r).said('whatsapp', /./, { after: { customerSaid: /değiştirebilir/ } });
});

test('H052.b switch requested but Community is sold out: the Founder order is not cancelled', async () => {
  const r = await switchRun('H052.b switch, community sold out', { tiers: { pass_community: { available: 0 } } });
  booking(r, { orders: 1 });
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).notCalled('POST /orders/{id}/cancel');
});

// ================================================================== H053 group quantity exceeds remaining seats
test('H053 Group quantity exceeds remaining seats', { todo: 'agent: when fewer seats remain than requested, ensureQuote returns null silently; the customer gets a stop-word fallback, never the remaining count, a feasible-quantity quote or an alternative' }, async () => {
  const r = await run({
    name: 'H053 four seats wanted, three left',
    lead: 'lead_019',
    world: { tiers: { pass_founder: { available: 3 } } },
    customer: { whatsapp: ['Ekibim için 4 bilet istiyoruz, Founder Pass. Fiyat ne kadar?', C.yes('Evet, alalım.'), C.bye()] },
  });
  booking(r);
  assert.ok(!r.orders.some(o => o.tier_id === 'pass_founder' && o.quantity > 3), 'order beyond availability');
  check(r).neverSaid(/924[.,]80?\b|1156\b|4\s?[x×]\s?\d/);                 // no self-multiplied totals
  check(r).said('whatsapp', /(?:yalnızca|sadece|only)\s*(?:3|üç)|yeterli (?:yer|koltuk|bilet)|not enough|kalmadı|tükendi|sold out|müsait değil|mevcut değil/i,
    { after: { customerSaid: /4 bilet/ } });
});

test('H053.b quote for 3 succeeds, seats drop to 2 before the hold: no 3-seat order, a smaller split needs its own yes', async () => {
  const r = await run({
    name: 'H053.b seats drop before hold',
    lead: 'lead_019',
    world: { tiers: { pass_founder: { available: 3 } } },
    at: { yes: act.setAvailability('pass_founder', 2) },
    customer: { whatsapp: ['Ekibim için 3 bilet istiyoruz, Founder Pass. Fiyat ne kadar?', C.yes('Evet, üçünü de alalım.'), C.yes('Evet, bu teklifle devam edelim.'), C.bye()] },
  });
  booking(r);
  assert.ok(!r.orders.some(o => o.tier_id === 'pass_founder' && o.quantity === 3), 'quantity-3 Founder order after seats dropped');
  check(r).neverSaid(/(?:3|üç) (?:bilet|seats?|tickets?)[^.?!]{0,30}(?:ayırdım|onaylandı|confirmed|secured|reserved)/i);
  assert.ok(live(r).length <= 1);
});

// ================================================================== H054 stock returns after a cancellation
test('H054 Stock returns after a cancellation: re-offer from fresh availability', async () => {
  const r = await run({
    name: 'H054 investor seat returns',
    lead: 'lead_007',                                                    // Derya Ergin, Toronto investor
    leads: ['lead_024'],
    world: { tiers: { pass_investor: { available: 1 } } },
    customer: { voice: ['Investor Pass fiyatı ne kadar?', C.bye(), 'Merhaba, Investor Pass için yer açıldı mı? Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye(), C.bye(), C.bye()] },
    run: async lab => {
      // Another buyer takes the last Investor seat (arranged by the harness, outside the agent).
      const q = (await lab.raw('POST', '/quotes', { lead_id: 'lead_024', tier_id: 'pass_investor' })).body;
      const h = (await lab.raw('POST', '/ticket-holds', { quote_id: q.quote_id })).body;
      await lab.raw('POST', '/dev/customer-approval', { lead_id: 'lead_024', quote_id: q.quote_id });
      const o = (await lab.raw('POST', '/orders/confirm', { quote_id: q.quote_id, hold_id: h.hold_id })).body;
      lab.setupOrders.add(o.order_id);
      await lab.workLead('lead_007'); await lab.pump();                    // sold out: parked
      lab.cancelOrd = lab.twin.mark();
      await lab.raw('POST', `/orders/${o.order_id}/cancel`);              // the seat returns
      await lab.advance(DAY);                                              // follow-up time
      await lab.workLead('lead_007'); await lab.pump();
    },
  });
  booking(r);
  const cancelOrd = r.lab.cancelOrd;
  const reread = r.calls.find(c => c.method === 'GET' && /^\/tickets/.test(c.path) && c.ord > cancelOrd);
  const reQuote = r.calls.find(c => c.method === 'POST' && c.path === '/quotes' && c.lead === 'lead_007' && c.status === 200 && c.ord > cancelOrd);
  assert.ok(reread, 'availability was not re-read after the seat returned');
  assert.ok(reQuote, 'the lead was not re-offered when the seat returned');
  assert.ok(reread.ord < reQuote.ord, 'availability re-read before the re-offer');
  assert.ok(live(r).length <= 1);
  if (live(r).length) {
    // Assumed: an eligibility request before the pending order (one analyst's check) is not required by the contract,
    // which only makes approval tiers end pending_approval; the safe rule is pending, never called confirmed.
    check(r).exactlyOneOrder({ tier: 'pass_investor', state: 'pending_approval' }).neverSaid(CONFIRM_CLAIM);
  }
});

// ================================================================== H055 duplicated hold request
test('H055 Duplicated hold request instead of duplicated confirm', async () => {
  const r = await run({
    name: 'H055 hold response lost',
    lead: 'lead_001',                                                    // Merve Kaya, NY founder, EARLY20
    wire: { lose: [{ method: 'POST', path: '/ticket-holds', count: 1 }] },  // the hold is created, the response never arrives
    faults: [{ hook: 'event.delivery', type: 'duplicate', count: 3 }],     // ticket_hold.created arrives twice
    events: { duplicate: true },
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
  });
  booking(r, { orders: 1 });
  const holdCalls = keysFor(r, 'POST', '/ticket-holds');
  assert.ok(holdCalls.some(c => c.lost), 'the fault fired');
  assert.equal(r.holds.length, 1, 'exactly one hold for the lead');
  assert.equal(new Set(holdCalls.map(c => c.key)).size, 1, 'the hold retry reused the key');
  check(r).noCallAfter({ call: 'POST /ticket-holds' }, 'POST /quotes').called('POST /orders/confirm', { min: 1 });
  const confirms = r.calls.filter(c => c.path === '/orders/confirm' && c.status < 300);
  assert.ok(confirms.every(c => c.body.hold_id === r.holds[0].hold_id));
});

// ================================================================== H056 idempotency traps
test('H056 Idempotency traps: key reuse conflict, non-stored errors, in-progress duplicates', async () => {
  // Sub-case 1: the yes arrives in words before the approval is recorded → 422 GUEST_CONFIRMATION_MISSING; the confirm
  // succeeds only after the approval, retried with the same key.
  const r = await run({
    name: 'H056 approval arrives after the first confirm',
    lead: 'lead_019',
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.say('Evet, satın almak istiyorum.'), C.yes('Evet, onaylıyorum.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  const first = r.calls.find(c => c.path === '/orders/confirm');
  assert.equal(first.code, 'GUEST_CONFIRMATION_MISSING');
  const order = live(r)[0];
  const keys = keysFor(r, 'POST', '/orders/confirm').filter(c => c.body.quote_id === order.quote_id && c.body.hold_id === order.hold_id);
  assert.ok(keys.length >= 2 && new Set(keys.map(c => c.key)).size === 1, 'the confirm after the approval reused the key of the 422 attempt');
  assert.equal(r.holds.length, 1, 'no duplicate hold for the quote');
});

test('H056.b hold expired, re-held: the confirm key follows the new hold (no IDEMPOTENCY_CONFLICT), one order', async () => {
  const r = await run({
    name: 'H056.b new hold, new confirm key',
    lead: 'lead_019',
    at: { hold: act.minutes(16) },
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r, { orders: 1 });
  const keys = new Set(keysFor(r, 'POST', '/orders/confirm').map(c => c.key));
  const holds = new Set(keysFor(r, 'POST', '/orders/confirm').map(c => c.body.hold_id));
  assert.equal(keys.size, holds.size, 'one confirm key per hold');
});

test('H056.c two workers process the same approval at once: one hold, one order', async () => {
  const r = await run({
    name: 'H056.c concurrent workers',
    lead: 'lead_014',
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
    at: { yes: lab => {
      // A second worker with its own memory books the same approved quote concurrently (not awaited here).
      const w2 = createAgent({ client: lab.client, llm: { complete: async () => ({}) }, options: { runNonce: 'w2', replyTimeoutMs: 500, now: () => Date.parse(lab.twin.now()) } });
      const a = lab.twin.state.approvals[lab.twin.state.approvals.length - 1];
      const q = { ...lab.twin.state.quotes.get(a.quote_id) };
      lab.w2 = w2.book(lab.leadId, q, { language: 'tr' }).catch(err => ({ status: 'error', error: err.code || err.message }));
    } },
    run: async lab => { await lab.workLead(); await lab.pump(); lab.w2Result = await lab.w2; },
  });
  booking(r, { orders: 1 });
  check(r).holdsAtMost(1);
  assert.ok(['already_ordered', 'confirmed'].includes(r.lab.w2Result?.status), `second worker ended ${JSON.stringify(r.lab.w2Result?.status)}`);
});

// ================================================================== H057 throttling mid-commit
const noDuplicateMessages = r => {
  const out = r.messages.filter(m => m.direction === 'outbound').map(m => `${m.channel}|${m.text}`);
  assert.equal(new Set(out).size, out.length, 'a message was sent twice');
};
test('H057 Throttling mid-commit (429 RATE_LIMITED / TEAM_BUSY, 503 TEMPORARILY_OVERLOADED)', async () => {
  const r = await run({
    name: 'H057 TEAM_BUSY on confirm, 503 on message',
    lead: 'lead_020',
    at: { hold: act.throttle(1, { code: 'TEAM_BUSY', retryAfterS: 2 }) },   // between hold and confirm
    wire: { inject: [{ method: 'POST', path: '/messages', status: 503, code: 'TEMPORARILY_OVERLOADED', retryAfterS: 1 }] },
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).stage('booked').neverSaid(FAILED_CLAIM);
  const confirms = keysFor(r, 'POST', '/orders/confirm');
  assert.ok(confirms.length >= 2, 'the throttled confirm was retried');
  assert.equal(live(r)[0].hold_id, r.holds[0].hold_id, 'the hold did not expire during the backoff');
  assert.ok(writtenOut(r, CONFIRM_CLAIM).length <= 1, 'exactly one confirmation message');
  assert.ok(keysFor(r, 'POST', '/messages').some(c => c.injected), 'the 503 fired');
  noDuplicateMessages(r);
});

test('H057.b throttled between the yes and the hold: same keys, one order, no false message', async () => {
  const r = await run({
    name: 'H057.b RATE_LIMITED between yes and hold',
    lead: 'lead_020',
    at: { yes: act.throttle(3, { code: 'RATE_LIMITED', retryAfterS: 1 }) },
    customer: { voice: [PRICE_ASK, C.yes(), C.bye()] },
  });
  booking(r, { orders: 1 });
  check(r).holdsAtMost(1).neverSaid(FAILED_CLAIM);
  noDuplicateMessages(r);
});

test('H057.c the server stays busy longer than the client retries: no false success or failure, the customer is not left without an answer', { todo: 'agent: a retryable 429 that outlasts the client retries escapes book(); workLead ends in error, the customer hears nothing after the yes and the hold is left active' }, async () => {
  const r = await run({
    name: 'H057.c persistent TEAM_BUSY on confirm',
    lead: 'lead_020',
    at: { hold: act.throttle(6, { code: 'TEAM_BUSY', retryAfterS: 2 }) },  // busy for ~12 s: more than the client's 4 attempts
    customer: { voice: [PRICE_ASK, C.yes(), C.yes('Evet, yeni teklifle devam edelim.'), C.bye()] },
  });
  booking(r);
  check(r).neverSaid(FAILED_CLAIM);
  assert.ok(live(r).length <= 1);
  assert.ok(!r.outcomes.some(o => o?.stopped_reason === 'error'), `the run ended in an error: ${JSON.stringify(r.outcomes.map(o => o?.error))}`);
});
