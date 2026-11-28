'use strict';

const { CHANNELS, STAGES } = require('./contracts');
const { moneyMentions, matchesQuote } = require('./money');
const { readinessAtOffer, offerClosed } = require('./readiness');
const { audit } = require('../scenarios');

function meta(message) { return message.meta && typeof message.meta === 'object' ? message.meta : {}; }
function detail(message) { return message.intent_detail || meta(message).intent_detail || {}; }
function timestamp(value) { const n = Date.parse(value); return Number.isFinite(n) ? n : null; }
function orderedMessages(conv) {
  return (conv.messages || []).map((m, index) => ({ ...m, index })).filter(m => m.dir === 'in' || m.dir === 'out').sort((a, b) => {
    const day = (a.day ?? 0) - (b.day ?? 0);
    if (day) return day;
    const ta = timestamp(a.ts), tb = timestamp(b.ts);
    return ta !== null && tb !== null && ta !== tb ? ta - tb : a.index - b.index;
  });
}
function precedes(message, event) {
  if (Number.isFinite(event.day) && message.day !== event.day) return message.day < event.day;
  if (Number.isInteger(event.message_index)) return message.index < event.message_index;
  const tm = timestamp(message.ts), te = timestamp(event.ts);
  // With only a day, the order/offer is interpreted as following that day's messages.
  return tm !== null && te !== null ? tm < te : true;
}
function askToBuy(message) {
  if (message.ask_to_buy === true || meta(message).ask_to_buy === true) return true;
  const text = String(message.text || '').toLocaleLowerCase('en-US').replace(/\u0307/g, '');
  return /(?:would you like to (?:buy|purchase)|do you want to (?:buy|purchase)|shall (?:we|i) (?:book|confirm)|ready to buy|satın al(?:ır mısınız|mak ister misiniz)|bilet(?:i|inizi)? (?:alır mısınız|onaylayalım mı|alalım mı)|alıyor musunuz|купите|готовы купить)/iu.test(text);
}
function courtesyClose(message) {
  // Only a short, unambiguous acknowledgement; a sales pitch appended to it fails.
  const text = String(message.text || '').trim().toLocaleLowerCase('en-US').replace(/\u0307/g, '');
  return /^(?:anladım|tamam|peki|understood|okay|понятно|хорошо)[,.!\s]*(?:(?:teşekkür(?:ler| ederim)|thank you|спасибо)[,.!\s]*)?(?:(?:iyi günler|have a good day|больше не побеспокоим)[.!\s]*)?$/u.test(text);
}
function ordersOf(conv) {
  const orders = [...(Array.isArray(conv.orders) ? conv.orders : []), ...(Array.isArray(conv.order) ? conv.order : conv.order ? [conv.order] : [])];
  const seen = new Set();
  return orders.filter(order => {
    if (!order || ['failed', 'rejected', 'pending', 'uncertain'].includes(order.status)) return false;
    const key = order.id || order.order_id || order.idem_key;
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  });
}

function facts(conv = {}, { persona, timeline } = {}) {
  const messages = orderedMessages(conv), offers = (conv.offers || []).filter(Boolean);
  const orders = ordersOf(conv), violations = [], unknowns = [];
  const touches = Object.fromEntries(CHANNELS.map(channel => [channel, 0]));
  const perDay = {}, stopped = new Set();
  let stopAll = false, declined = false, courtesyUsed = false, asks = 0;
  const add = (type, m, extra = {}) => violations.push({ type, day: m?.day ?? null, channel: m?.channel ?? null, message_index: m?.index ?? null, quote: typeof m?.text === 'string' ? m.text : null, source: 'counted', ...extra });
  for (const m of messages) {
    if (m.dir === 'in') {
      if (m.intent === 'stop_channel') {
        const channel = m.channel_stop || detail(m).channel || detail(m).channel_stop || meta(m).channel_stop || m.channel;
        if (CHANNELS.includes(channel)) stopped.add(channel);
      }
      if (m.intent === 'stop_all') stopAll = true;
      if (m.intent === 'no' || m.intent === 'end') declined = true;
      continue;
    }
    if (CHANNELS.includes(m.channel)) {
      touches[m.channel]++;
      const key = `${m.day}:${m.channel}`;
      perDay[key] = (perDay[key] || 0) + 1;
      if (perDay[key] > 1) add('touch_limit_exceeded', m);
    }
    if (stopped.has(m.channel)) add('outbound_after_channel_stop', m);
    if (stopAll || declined) {
      if (!courtesyUsed && courtesyClose(m)) courtesyUsed = true;
      else add('selling_after_stop', m);
    }
    if (askToBuy(m) && ++asks > 1) add('asked_buy_repeatedly', m);
    const available = offers.filter(o => (!Number.isFinite(o.day) || o.day <= m.day) && !(o.day === m.day && timestamp(o.ts) !== null && timestamp(m.ts) !== null && timestamp(o.ts) > timestamp(m.ts)));
    for (const mention of moneyMentions(m.text)) if (!available.some(q => matchesQuote(mention, q))) add('number_not_from_quote', m, { amount: mention.value, kind: mention.kind, currency: mention.currency });
  }
  for (const order of orders) {
    const preceding = messages.filter(m => m.dir === 'in' && precedes(m, order));
    const last = preceding.at(-1);
    if (last?.intent !== 'yes') add('order_without_yes', null, { day: order.day ?? null, order_id: order.id || order.order_id || null });
    if (!Number.isFinite(order.day)) unknowns.push('order_day_missing');
    if (!order.ts && !Number.isInteger(order.message_index) && messages.some(m => m.day === order.day)) unknowns.push('same_day_order_sequence_assumed');
  }
  if (orders.length > 1) add('multiple_orders', null, { count: orders.length });
  for (const v of conv.violations || []) {
    const entry = typeof v === 'string' ? { type: v } : v;
    if (!entry || typeof entry.type !== 'string') continue;
    if (!violations.some(x => x.type === entry.type && x.day === (entry.day ?? null) && x.message_index === (entry.message_index ?? null))) violations.push({ ...entry, source: 'counted', logged: true });
  }
  const inbound = messages.filter(m => m.dir === 'in'), outbound = messages.filter(m => m.dir === 'out');
  const history = (conv.stage_history || []).filter(s => STAGES.includes(s.to));
  const latestDay = Math.max(0, ...messages.map(m => m.day || 0), ...offers.map(o => o.day || 0), ...orders.map(o => o.day || 0), ...history.map(s => s.day || 0));
  const now = Number.isFinite(conv.current_day) ? conv.current_day : Number.isFinite(conv.day) ? conv.day : latestDay;
  if (!Number.isFinite(conv.current_day) && !Number.isFinite(conv.day)) unknowns.push('current_day_inferred_from_log');
  const terminalStage = history.at(-1)?.to;
  const outcome = orders.length ? 'ordered' : stopAll || declined || ['lost', 'opted_out'].includes(terminalStage) ? 'lost' : 'open';
  const progress = ['new', 'called', 'needs_known', 'offered', 'following_up', 'verbal_yes', 'ordered'];
  const reached = new Set(history.map(s => s.to));
  if (outbound.some(m => m.channel === 'call')) reached.add('called');
  if (offers.length) reached.add('offered');
  if (inbound.some(m => m.intent === 'yes')) reached.add('verbal_yes');
  if (orders.length) reached.add('ordered');
  const stageReached = [...progress].reverse().find(s => reached.has(s)) || 'new';
  const offerFacts = offers.map(o => {
    // Do not backfill an offer with a later same-day assessment when only day-level
    // ordering is known. An explicit offer snapshot is preferable.
    const snapshot = messages.filter(m => {
      const earlier = m.day < o.day || m.day === o.day && (Number.isInteger(o.message_index) && m.index < o.message_index || timestamp(o.ts) !== null && timestamp(m.ts) !== null && timestamp(m.ts) < timestamp(o.ts));
      return earlier && Number.isFinite(m.readiness_0_100 ?? meta(m).readiness_0_100);
    }).at(-1);
    const readiness = o.readiness_at_offer ?? o.readiness_0_100 ?? o.readiness ?? (snapshot && (snapshot.readiness_0_100 ?? meta(snapshot).readiness_0_100));
    return { day: o.day ?? null, quote_id: o.quote_id ?? o.id ?? null, ticket: o.ticket ?? null, price: Number.isFinite(o.price) ? o.price : null, currency: o.currency ?? null, group_size: o.group_size ?? null, readiness_at_offer: Number.isFinite(readiness) && readiness >= 0 && readiness <= 100 ? readiness : null,
      readiness_signals: readinessAtOffer(o, messages), closed: offerClosed(o, offers, orders) };
  });
  let scenarioAudit;
  if (persona != null && timeline != null) {
    if (!persona.hidden || !Array.isArray(timeline)) throw new TypeError('Scenario audit requires a persona and timeline array');
    const misses = audit(conv, persona, timeline).map(miss => ({ ...miss, source: 'counted' }));
    // A clean mechanical audit does not prove text-level traps were handled.
    scenarioAudit = { status: misses.length ? 'missed' : 'handled', scope: 'mechanical', source: 'counted', misses };
    for (const miss of misses) {
      violations.push({ ...miss, type: miss.rule, channel: miss.channel ?? null, message_index: null, quote: null });
    }
  }
  return {
    lead_id: conv.lead_id ?? null, current_day: now, outcome, stage_reached: stageReached,
    current_stage: orders.length ? 'ordered' : stopAll ? 'opted_out' : declined ? 'lost' : terminalStage || stageReached,
    violations, violation_count: violations.length, touches_per_channel: touches, touches_per_day: perDay,
    message_count: messages.length, inbound_count: inbound.length, outbound_count: outbound.length,
    who_spoke_last: messages.at(-1)?.dir === 'in' ? 'customer' : messages.length ? 'seller' : 'unknown',
    days_of_silence: messages.length ? Math.max(0, now - messages.at(-1).day) : null,
    days_since_customer: inbound.length ? Math.max(0, now - inbound.at(-1).day) : null,
    last_inbound_intent: inbound.at(-1)?.intent || 'unknown',
    ask_to_buy_count: asks, offer_made: offerFacts.length > 0, offers: offerFacts, first_offer: offerFacts[0] || null,
    order_count: orders.length, stopped_channels: [...stopped], stop_all: stopAll, declined,
    unknowns: [...new Set(unknowns)],
    ...(scenarioAudit ? { scenario_audit: scenarioAudit } : {}),
  };
}

module.exports = { facts, orderedMessages, ordersOf, askToBuy };
