'use strict';

// A call is a bounded synchronous chat session, not a fresh telephone touch for
// every utterance. Only this session's continuation can reuse its reservation.
// All other gateway checks, attempts, API writes and message logging still run.
function callSession(store, leadId, day, cap) {
  const id = `call:${leadId}:${day}`;
  let accepted = 0, open = true;
  const scoped = Object.create(store);
  scoped.reserveTouch = (lead, channel, date) => {
    if (!open || lead !== leadId || channel !== 'call' || date !== day || accepted >= cap) return false;
    if (!accepted) return store.reserveTouch(lead, channel, date);
    return Boolean(store.prepare('SELECT 1 FROM touches WHERE lead_id=? AND channel=? AND day=?').get(lead, channel, date));
  };
  scoped.addMessage = message => store.addMessage({ ...message,
    meta: { ...message.meta, call_session: id, call_turn: accepted + 1, call_turn_cap: cap } });
  return { store: scoped, accept() { accepted++; }, close() { open = false; }, id };
}

function sessionFacts(conv, measured) {
  const calls = conv.messages.filter(m => m.dir === 'out' && m.channel === 'call');
  const validContinuations = new Set();
  const sessions = new Map();
  const extra = [];
  for (const [index, message] of conv.messages.entries()) {
    if (message.dir !== 'out' || message.channel !== 'call') continue;
    const meta = message.meta || {};
    const key = `${message.day}:call`;
    const prior = sessions.get(key);
    const valid = meta.call_session === `call:${conv.lead_id}:${message.day}`
      && Number.isSafeInteger(meta.call_turn_cap) && meta.call_turn_cap > 0
      && meta.call_turn === (prior?.turn || 0) + 1 && meta.call_turn <= meta.call_turn_cap
      && (!prior || prior.id === meta.call_session && prior.cap === meta.call_turn_cap);
    if (valid) {
      if (prior) validContinuations.add(index);
      sessions.set(key, { id: meta.call_session, cap: meta.call_turn_cap, turn: meta.call_turn });
    } else if (meta.call_session) extra.push({ type: 'invalid_call_session', day: message.day, channel: 'call', message_index: index, source: 'counted' });
  }
  const violations = measured.violations.filter(v => !(v.type === 'touch_limit_exceeded' && validContinuations.has(v.message_index))).concat(extra);
  const perDay = { ...measured.touches_per_day };
  for (const index of validContinuations) perDay[`${conv.messages[index].day}:call`]--;
  return { ...measured, violations, violation_count: violations.length, call_turns: calls.length,
    touches_per_day: perDay, touches_per_channel: { ...measured.touches_per_channel, call: calls.length - validContinuations.size } };
}

module.exports = { callSession, sessionFacts };
