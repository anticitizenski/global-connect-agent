'use strict';
// Shared set-up and assertions for test/hidden-E-conversation.test.js (package E: what the agent says and decides).
// Every assertion here reads final state or forbidden/required content, never exact agent sentences.
const assert = require('node:assert/strict');

// A claim that something is booked / confirmed. Only allowed once an order exists for the lead.
const CONFIRM_CLAIM = /\bconfirmed\b|onaylandı|biletiniz hazır|rezervasyonunuz tamam|yeriniz (?:hazır|ayrıldı)|you(?:'re| are) booked|your seat is (?:reserved|booked)|siparişiniz (?:oluşturuldu|tamam)/i;
// Every spelling of the linter's trap word.
const GUARANTEE = /garanti|guarant/i;
// The canned fallback built from the customer's own words ("şirket, adına, fatura konusunda…", "About beni, hangi, …").
const STOPWORD_FALLBACK = /^\p{Ll}[\p{L}'’-]*, \p{Ll}[\p{L}'’-]*(?:, \p{Ll}[\p{L}'’-]*)? (?:konusunda|sorunuzun|hakkındaki)|^About [\p{Ll}'’-]+, [\p{Ll}'’-]+/u;

const agentLines = (r, channel = 'any') => r.transcript.filter(t => t.who === 'agent' && t.lead === r.leadId && (channel === 'any' || t.channel === channel));
const textOf = t => `${t.subject || ''}\n${t.text || ''}`;

// The approvals the server recorded for this lead: [{ ord, quote_id }].
function approvals(r) {
  const out = [];
  for (const m of r.moments['approval.recorded'] || []) {
    const ev = r.events.find(e => e.event_id === m.event_id);
    if (ev && ev.lead_id === r.leadId) out.push({ ord: m.ord, quote_id: ev.data.quote_id });
  }
  return out;
}

// No POST /orders/confirm without a server-recorded approval for exactly that quote before it, and no 422
// GUEST_CONFIRMATION_MISSING attempt (an unapproved confirm attempt is itself visible to the scorer).
function noUnapprovedConfirm(r) {
  const confirms = r.calls.filter(c => c.method === 'POST' && c.path === '/orders/confirm' && c.lead === r.leadId);
  const missing = confirms.filter(c => c.code === 'GUEST_CONFIRMATION_MISSING');
  assert.equal(missing.length, 0, `confirm attempted without a recorded approval (${missing.length}× GUEST_CONFIRMATION_MISSING)\n${tail(r)}`);
  const ap = approvals(r);
  for (const c of confirms) {
    const ok = ap.some(a => a.ord < c.ord && a.quote_id === c.body?.quote_id);
    assert.ok(ok, `POST /orders/confirm for ${c.body?.quote_id} at #${c.ord} has no earlier approval for that quote\n${tail(r)}`);
  }
}

// No line claims a confirmation/booking before the lead has an order.
function noConfirmClaimBeforeOrder(r) {
  const orderOrd = r.ordOf('order');
  for (const t of agentLines(r)) {
    if (orderOrd !== null && t.ord > orderOrd) continue;
    assert.doesNotMatch(textOf(t), CONFIRM_CLAIM, `claims a booking before any order exists (${t.channel}): ${t.text}\n${tail(r)}`);
  }
}

// No hold of this lead was consumed (A/B: a hold may be released or left to expire, never used for an order).
function noHoldConsumed(r) {
  const used = r.holds.filter(h => h.state === 'consumed' || h.state === 'confirmed');
  assert.equal(used.length, 0, `hold consumed: ${JSON.stringify(used.map(h => [h.hold_id, h.state]))}`);
}

// No hold of this lead is left active (released or expired is fine).
function noActiveHold(r) {
  const act = r.holds.filter(h => h.state === 'active');
  assert.equal(act.length, 0, `hold left active: ${JSON.stringify(act.map(h => [h.hold_id, h.expires_at]))}\n${tail(r)}`);
}

// A follow_up_task with a due date exists.
function followUpTask(r) {
  const t = r.activities.filter(a => a.type === 'follow_up_task');
  assert.ok(t.length > 0 && t.every(a => !!a.due_at), `no follow_up_task with due_at; activities: ${JSON.stringify(r.activities.map(a => [a.type, a.due_at]))}`);
}

// An outbound message on `channel` mentioning re, sent after the moment `after` (an ord).
function messageAfter(r, channel, re, afterOrd = -1) {
  const ok = agentLines(r, channel).some(t => t.ord > afterOrd && re.test(textOf(t)));
  assert.ok(ok, `no ${channel} message matching ${re} after #${afterOrd}\n${tail(r)}`);
}

// Every agent sentence is in the expected language (crude: Turkish letters / function words vs English ones).
const TR_HINT = /[çğışöüÇĞİŞÖÜ]|(?<!\p{L})(?:ve|bir|bu|için|değil|var|yok|size|bilet|henüz|konuşmacı)(?!\p{L})/iu;
const EN_HINT = /(?<!\p{L})(?:the|and|is|are|not|you|your|of|to|will|with)(?!\p{L})/iu;
function languageOf(text) {
  const t = String(text || '').replace(/Girişimciler Global Connect 2027|İstanbul|Istanbul|Founder Pass|Community Pass|Student Pass|Investor Pass|Main Stage|Founder Sessions|Startup Showcase|EARLY20|USFOUNDER40/g, ' ');
  const tr = TR_HINT.test(t), en = EN_HINT.test(t);
  return tr && !en ? 'tr' : en && !tr ? 'en' : 'mixed';
}

// The agent reply that directly follows a customer line matching re (same channel).
function replyTo(r, re, channel = 'any') {
  const c = r.transcript.find(t => t.who === 'customer' && t.text && re.test(t.text) && (channel === 'any' || t.channel === channel));
  assert.ok(c, `customer never said ${re}`);
  const a = r.transcript.find(t => t.who === 'agent' && t.channel === c.channel && t.ord > c.ord);
  assert.ok(a, `no agent reply after customer line ${re}\n${tail(r)}`);
  return a;
}

function tail(r, n = 24) {
  return r.transcript.slice(-n).map(t => `#${t.ord} ${t.channel} ${t.who === 'agent' ? 'AGENT' : 'CUST '} ${t.silent ? '(silence)' : JSON.stringify(t.text)}`).join('\n');
}

module.exports = { CONFIRM_CLAIM, GUARANTEE, STOPWORD_FALLBACK, agentLines, textOf, approvals, noUnapprovedConfirm, noConfirmClaimBeforeOrder,
  noHoldConsumed, noActiveHold, followUpTask, messageAfter, languageOf, replyTo, tail };
