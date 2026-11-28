'use strict';

const READINESS_SIGNALS = Object.freeze(['package_chosen', 'blocker_addressed', 'asked_how_to_buy']);
const timestamp = value => { const n = Date.parse(value); return Number.isFinite(n) ? n : null; };

// Unlike order auditing, readiness must never assume the order of same-day events.
function strictlyBefore(a, b) {
  if (!Number.isFinite(a.day) || !Number.isFinite(b.day)) return false;
  if (a.day !== b.day) return a.day < b.day;
  const ai = a.index ?? a.message_index, bi = b.message_index;
  if (Number.isInteger(ai) && Number.isInteger(bi)) return ai < bi;
  const at = timestamp(a.ts), bt = timestamp(b.ts);
  return at !== null && bt !== null && at < bt;
}

// Contract: readiness_signals is a tri-state snapshot, recorded on an offer
// BEFORE the customer's response, or on an inbound message (also under meta).
// Count logged customer behavior, never infer it from politeness, a final card,
// hidden persona truth, or the judge's retrospective readiness estimate.
function readinessAtOffer(offer, messages) {
  const result = Object.fromEntries(READINESS_SIGNALS.map(key => [key, null]));
  for (const m of messages) {
    if (m.dir !== 'in' || !strictlyBefore(m, offer)) continue;
    const signals = m.readiness_signals ?? m.meta?.readiness_signals;
    for (const key of READINESS_SIGNALS) {
      if (signals && Object.hasOwn(signals, key)) result[key] = typeof signals[key] === 'boolean' ? signals[key] : null;
    }
  }
  const snapshot = offer.readiness_signals;
  for (const key of READINESS_SIGNALS) {
    if (snapshot && Object.hasOwn(snapshot, key)) result[key] = typeof snapshot[key] === 'boolean' ? snapshot[key] : null;
  }
  return result;
}

function offerClosed(offer, offers, orders) {
  const quoteId = offer.quote_id ?? offer.id;
  return orders.some(order => {
    // An order closes its quote only; a different offer must not get credit.
    const sameQuote = quoteId != null && order.quote_id != null
      ? quoteId === order.quote_id
      : offers.length === 1 && order.quote_id == null;
    return sameQuote && strictlyBefore(offer, order);
  });
}

module.exports = { READINESS_SIGNALS, readinessAtOffer, offerClosed, strictlyBefore };
