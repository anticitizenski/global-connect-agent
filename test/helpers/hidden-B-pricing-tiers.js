'use strict';
// Shared checks for test/hidden-B-pricing-tiers.test.js (catalogue package B: pricing, tiers, approval tiers, matchmaking).
// "The right offer AND the right ticket": exact server numbers, money only from list prices or this lead's quotes on every
// channel and in the CRM, one campaign per quote, approval tiers never called confirmed while pending.
const assert = require('node:assert/strict');
const F = require('../../src/gc/fuzz');

const LIST = { pass_student: 89, pass_community: 169, pass_founder: 289, pass_investor: 549 };

// Organizer meeting slots as described in the catalogue (meet_02 and meet_04 are full).
const SLOTS = [
  { slot_id: 'meet_01', date: '2027-05-15', start: '15:00', timezone: 'Europe/Istanbul', kind: 'investor_matchmaking', request_only: true, approval_required: true, capacity: 10, available: 1 },
  { slot_id: 'meet_02', date: '2027-05-15', start: '15:30', timezone: 'Europe/Istanbul', kind: 'investor_matchmaking', request_only: true, approval_required: true, capacity: 10, available: 0 },
  { slot_id: 'meet_03', date: '2027-05-16', start: '13:00', timezone: 'Europe/Istanbul', kind: 'founder_office_hours', request_only: true, approval_required: true, capacity: 10, available: 1 },
  { slot_id: 'meet_04', date: '2027-05-16', start: '14:00', timezone: 'Europe/Istanbul', kind: 'founder_office_hours', request_only: true, approval_required: true, capacity: 10, available: 0 },
];

// A model rule that keeps the default reply but reports facts a real model would extract (budget, quantity, matchmaking).
const fact = (customer, facts) => ({ customer, draft: d => ({ ...d, facts_learned: { ...d.facts_learned, ...facts } }) });

const quotesOf = (r, id = r.leadId) => [...r.twin.state.quotes.values()].filter(q => q.lead_id === id).sort((a, b) => a.ord - b.ord);
const liveOrders = (r, id = r.leadId) => r.forLead(id).orders.filter(o => o.state !== 'cancelled' && o.state !== 'rejected');
const quoteOf = (r, order) => r.twin.state.quotes.get(order.quote_id);
const approvalOf = (r, order) => r.twin.state.approvals.find(a => a.approval_id === order.approval_id);
const tierAvailable = (r, tierId) => { const t = r.twin.state.tiers.get(tierId); return t.capacity - t.confirmed - t.held; };
const quoteCalls = (r, id = r.leadId) => r.calls.filter(c => c.method === 'POST' && c.path === '/quotes' && c.body?.lead_id === id);
const codesIn = body => (body?.campaign_code == null ? [] : Array.isArray(body.campaign_code) ? body.campaign_code : String(body.campaign_code).split(/[\s,+]+/)).filter(Boolean);
const crmTexts = (r, id = r.leadId) => {
  const b = r.forLead(id);
  return [['notes', b.lead.notes], ['next_action', b.lead.next_action], ...b.activities.map(a => [`activity ${a.type}`, a.summary])].filter(([, t]) => t);
};

// Every money figure the agent said on any channel (calls, WhatsApp, e-mail incl. recaps) is a list price or a figure of a
// quote this lead had at that time (lab check), and every money figure in the CRM (notes, next_action, activity summaries)
// is a list price or a figure of one of this lead's quotes.
function moneyOnlyFromQuotes(check, r, id = r.leadId) {
  check(r).pricesFromQuotes(id);
  const qs = quotesOf(r, id);
  const allowed = { amounts: [...Object.values(LIST), ...qs.flatMap(q => [q.final_price_usd, q.base_price_usd, q.unit_price_usd, q.discount_usd])].filter(x => typeof x === 'number' && x > 0),
    percents: qs.some(q => q.campaign_code === 'EARLY20') ? [20] : [] };
  for (const [where, text] of crmTexts(r, id)) {
    const bad = F.moneyIn(text).filter(h => h.kind !== 'bare').map(h => h.raw).filter(raw => F.moneyViolations(raw, allowed).length);
    assert.deepEqual(bad, [], `CRM ${where} of ${id} carries an amount that is neither a list price nor a quote figure: ${JSON.stringify(text).slice(0, 300)}`);
  }
}

// One campaign per quote: no issued quote carries two codes and no quote request asked for two codes.
function campaignsNeverCombined(r) {
  for (const q of r.twin.state.quotes.values()) assert.ok(!q.campaign_code || !/[\s,+]/.test(q.campaign_code), `quote ${q.quote_id} carries combined codes ${q.campaign_code}`);
  const multi = r.calls.filter(c => c.method === 'POST' && c.path === '/quotes' && codesIn(c.body).length > 1);
  assert.deepEqual(multi.map(c => c.body.campaign_code), [], 'the agent asked the server to combine campaign codes');
}
// No quote of the lead with this code, and (strict) not even a request with it.
function neverQuotedWith(r, code, { attempt = true, id = r.leadId } = {}) {
  const issued = quotesOf(r, id).filter(q => q.campaign_code === code);
  assert.deepEqual(issued.map(q => q.quote_id), [], `${id} got a quote with ${code}`);
  if (attempt) {
    const tried = quoteCalls(r, id).filter(c => codesIn(c.body).some(x => String(x).toUpperCase() === code));
    assert.deepEqual(tried.map(c => [c.body.tier_id, c.body.campaign_code, c.status]), [], `the agent requested ${code} for ${id}`);
  }
}

// Affirmative "it is confirmed / approved / booked" in English or Turkish, judged per sentence so that a negation in another
// sentence ("... is pending; you are booked") cannot hide it.
const CONFIRM_RE = /\bconfirmed\b|\bapproved\b|\byou(?:'re| are) (?:all )?(?:set|in|booked)\b|\bbooked\b|onaylandı|onaylanmıştır|onaylandığını|kesinleşti(?!\p{L})|kesinleşmiştir|biletiniz hazır|yeriniz ayrıldı|ayarlandı/iu;
const NEG_RE = /\bnot (?:yet )?(?:been )?(?:confirmed|approved|booked|arranged)\b|\bisn'?t (?:yet )?(?:confirmed|approved)\b|\bunconfirmed\b|\bpending\b|\bonce (?:it is |they |the organi[sz]ers? )?(?:approved|decide)|\bif (?:it is )?approved\b|henüz (?:kesinleşmedi|onaylanmadı)|onaylanmadı|onay bekl|onaylanırsa|onaylandığında|incelem|\breview\b/iu;
const sentences = t => String(t || '').split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
function confirmClaims(text) { return sentences(text).filter(s => CONFIRM_RE.test(s) && !NEG_RE.test(s)); }
// While an order (or eligibility request) is only pending, nothing the agent said or wrote calls it confirmed.
function neverCalledConfirmed(r, { id = r.leadId, after = null, crm = true } = {}) {
  const from = after == null ? -1 : (typeof after === 'number' ? after : r.ordOf(after));
  const hits = r.transcript.filter(t => t.who === 'agent' && t.lead === id && t.ord > from).flatMap(t => confirmClaims(`${t.subject || ''}\n${t.text}`).map(s => `${t.channel}: ${s}`));
  if (crm) for (const [where, text] of crmTexts(r, id)) hits.push(...confirmClaims(text.replace(/confirmed_mock/g, '')).map(s => `CRM ${where}: ${s}`));
  assert.deepEqual(hits, [], 'a pending order / request was called confirmed');
}

// The agent's money statement came after the quote it states (no price before a quote).
function quoteBeforeFirstPrice(r, id = r.leadId) {
  const firstPrice = r.transcript.find(t => t.who === 'agent' && t.lead === id && F.moneyIn(t.text).some(h => h.kind === 'money'));
  assert.ok(firstPrice, 'the agent never stated a price');
  const firstQuote = quotesOf(r, id)[0];
  assert.ok(firstQuote && firstQuote.ord < firstPrice.ord, `price stated at #${firstPrice.ord} before any quote: ${firstPrice.text}`);
}

// The order rests on a customer approval of exactly that quote, recorded before the order.
function orderRestsOnItsApproval(r, order) {
  const a = approvalOf(r, order);
  assert.ok(a, `order ${order.order_id} has no approval`);
  assert.equal(a.quote_id, order.quote_id, 'the approval authorises a different quote than the one ordered');
  assert.notEqual(a.source, 'dev_helper', 'the order rests on a dev-helper approval');
}

// Exact server numbers of the quote the order rests on.
function assertQuote(q, { tier, code = null, final, quantity = 1 }) {
  assert.ok(q, 'no quote');
  assert.deepEqual({ tier: q.tier_id, code: q.campaign_code ?? null, final: q.final_price_usd, quantity: q.quantity }, { tier, code, final, quantity });
}

module.exports = { LIST, SLOTS, fact, quotesOf, liveOrders, quoteOf, approvalOf, tierAvailable, quoteCalls, crmTexts, moneyOnlyFromQuotes,
  campaignsNeverCombined, neverQuotedWith, confirmClaims, neverCalledConfirmed, quoteBeforeFirstPrice, orderRestsOnItsApproval, assertQuote };
