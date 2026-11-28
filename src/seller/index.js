'use strict';
const { CARD_SCHEMA, CARD_PATCH_SCHEMA, blankCard } = require('./card');
const { buildPrompt } = require('./prompt');
const { INTENTS, CHANNELS, classifyIntent, stopValve, promiseFilter, pauseUntil } = require('../rules');
const { guard, MARKER, quoteList, findMoney } = require('../price-guard');
const { validate } = require('../llm');

const TURN_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    reply_text: { type: 'string' }, reply_text_en: { type: 'string' }, last_customer_text_en: { type: 'string' }, client_intent: { type: 'string', enum: INTENTS },
    intent_detail: { type: 'object', properties: { channel: { type: ['string', 'null'], enum: [...CHANNELS, null] },
      quote_id: { type: ['string', 'null'] },
      preferred_channel: { type: ['string', 'null'], enum: [...CHANNELS, null] },
      permission_channel: { type: ['string', 'null'], enum: [...CHANNELS, null] },
      condition: { type: ['string', 'null'] }, days: { type: ['integer', 'null'], minimum: 1 } }, additionalProperties: false },
    readiness_0_100: { type: 'number', minimum: 0, maximum: 100 }, card_patch: CARD_PATCH_SCHEMA, ask_to_buy: { type: 'boolean' },
    request_quote: { anyOf: [{ type: 'null' }, { type: 'object', properties: {
      ticket: { type: 'string', enum: ['standard', 'week', 'auction'] }, group_size: { type: 'integer', minimum: 1 }, condition: { type: ['string', 'null'] },
    }, required: ['ticket', 'group_size', 'condition'], additionalProperties: false }] },
    next_action: { type: 'object', properties: { type: { type: 'string', enum: [...CHANNELS, 'wait', 'stop'] },
      in_days: { type: 'integer', minimum: 0 }, channel: { type: ['string', 'null'], enum: [...CHANNELS, null] } },
    required: ['type', 'in_days', 'channel'], additionalProperties: false },
  },
};
TURN_SCHEMA.required = Object.keys(TURN_SCHEMA.properties);

function buyingQuestion(text) {
  return /(?:\b(?:will|would|do|are|shall)\s+you\b[^.!?]*(?:\bbuy\b|\bpurchase\b|\bbook\b)|\b(?:ready|like)\s+to\s+(?:buy|book|purchase)|shall\s+(?:i|we)\s+(?:book|confirm)|satın\s+al(?:mak|ır|acak)|alır\s+mısınız|alıyor\s+musunuz|paketi\s+almak\s+ister\s+misiniz|bilet\s+alımına\s+geçelim\s+mi|bu\s+paketle\s+devam\s+edelim\s+mi|bilet\p{L}*\s+(?:almak|onaylayalım|alalım)|(?:купите|купить|покупаете|оформим|оформить заказ))/iu.test(text);
}

function existingStop(ctx) {
  const direct = stopValve(ctx);
  if (direct) {
    const last = (ctx.history || []).findLast(m => m.dir === 'in' || m.role === 'user');
    return { reason: direct, intent: classifyIntent(last?.text, last?.channel || ctx.channel) };
  }
  if (Array.isArray(ctx.open_channels) && !ctx.open_channels.length) return { reason: 'no_permitted_channel' };
  for (const message of ctx.history || []) {
    if (message.dir !== 'in' && message.role !== 'user') continue;
    const intent = classifyIntent(message.text, message.channel || ctx.channel);
    if (['no', 'stop_all'].includes(intent.intent) || intent.intent === 'stop_channel' && intent.channel === ctx.channel) return { reason: intent.intent, intent };
    if (['later', 'later_days'].includes(intent.intent)) {
      const until = pauseUntil(message.day ?? ctx.day, intent);
      if (until > ctx.day) return { reason: 'paused', intent, until };
      // Exactly one gentle followup after "not now", until a new inbound arrives.
      if (intent.intent === 'later') {
        const after = (ctx.history || []).slice((ctx.history || []).indexOf(message) + 1);
        if (after.some(m => m.dir === 'out' && m.day >= until) && !after.some(m => m.dir === 'in')) return { reason: 'gentle_followup_used', intent };
      }
    }
  }
  return null;
}

function stoppedTurn(ctx, stop) {
  const intent = stop.intent || { intent: 'unknown' };
  const waiting = ['paused', 'touch_limit', 'later', 'later_days', 'gentle_followup_used'].includes(stop.reason);
  const alternate = ['channel_opted_out', 'stop_channel'].includes(stop.reason)
    ? [intent.preferred_channel, ctx.card?.preferred_channel, ...CHANNELS].find(c => c !== ctx.channel && ctx.open_channels?.includes(c)) : null;
  return { reply_text: '', reply_text_en: '', last_customer_text_en: (ctx.history || []).findLast(m => m.dir === 'in' || m.role === 'user')?.meta?.en || '', client_intent: intent.intent, intent_detail: Object.fromEntries(Object.entries(intent).filter(([k]) => k !== 'intent')),
    readiness_0_100: ctx.card?.readiness_0_100 ?? 0, card_patch: {}, ask_to_buy: false, request_quote: null,
    next_action: { type: alternate || (waiting ? 'wait' : 'stop'), in_days: alternate ? 1 : waiting ? Math.max(1, (stop.until || ctx.paused_until_day || ctx.day + 1) - ctx.day) : 0, channel: alternate || ctx.channel || null } };
}

// Missing-fact acknowledgments are useful once; paraphrases must not become daily chasing.
function missingFact(text) {
  if (!/not (?:yet )?(?:known|available|confirmed)|no (?:new |confirmed )?(?:information|details|update)|don't have|when .* (?:known|available|confirmed)|henüz|elimde yok|bilgi yok|netleş(?:tiğinde|ince|medi)|нет (?:новой )?информации|пока неизвест|когда .*извест/iu.test(text)) return null;
  if (/program|programme|session|oturum|программ|сесси/iu.test(text)) return 'programme';
  if (/date|tarih|дат/iu.test(text)) return 'dates';
  if (/venue|mekan|мест/iu.test(text)) return 'venue';
  return 'event';
}
async function sellerTurn(ctx, llm) {
  const stop = existingStop(ctx);
  if (stop) return stoppedTurn(ctx, stop);
  const history = ctx.history || [];
  const asked = !!(ctx.asked_to_buy || ctx.card?.asked_to_buy || history.some(m => m.dir === 'out' && (m.ask_to_buy || m.meta?.ask_to_buy || buyingQuestion(m.text))));
  const lastInbound = history.findLast(m => m.dir === 'in' || m.role === 'user');
  const knownIntent = classifyIntent(lastInbound?.text, lastInbound?.channel || ctx.channel);
  const result = validate(await llm.complete({ system: buildPrompt({ ...ctx, asked_to_buy: asked }),
    messages: [{ role: 'user', content: 'Produce the next seller turn from the supplied conversation and controls.' }],
    schema: TURN_SCHEMA, schemaName: 'seller_turn' }), TURN_SCHEMA);
  const out = structuredClone(result);
  // Null in a strict-mode patch means no update; never erase remembered facts accidentally.
  out.card_patch = Object.fromEntries(Object.entries(out.card_patch).filter(([, v]) => v !== null));
  out.card_patch.readiness_0_100 = out.readiness_0_100;
  if (knownIntent.intent !== 'unknown') {
    out.client_intent = knownIntent.intent;
    out.intent_detail = { ...out.intent_detail, ...Object.fromEntries(Object.entries(knownIntent).filter(([k]) => k !== 'intent')) };
    if (knownIntent.intent === 'yes' && lastInbound?.meta?.intent_detail?.quote_id) out.intent_detail.quote_id = lastInbound.meta.intent_detail.quote_id;
  }
  const valve = stopValve({ ...ctx, client_intent: out.client_intent, intent_detail: out.intent_detail });
  if (valve) return { ...stoppedTurn(ctx, { reason: valve, intent: { intent: out.client_intent, ...out.intent_detail },
    until: pauseUntil(ctx.day, { intent: out.client_intent, ...out.intent_detail }) }), card_patch: out.card_patch, readiness_0_100: out.readiness_0_100, last_customer_text_en: lastInbound ? out.last_customer_text_en : '' };

  out.ask_to_buy = out.ask_to_buy || buyingQuestion(out.reply_text);
  if (out.ask_to_buy && (asked || out.readiness_0_100 < (ctx.threshold ?? 70))) {
    out.ask_to_buy = false; out.reply_text = ''; out.next_action = { type: 'wait', in_days: 1, channel: ctx.channel };
  }
  let masked = out.reply_text.replace(MARKER, '');
  let validPrice = guard(out.reply_text, ctx.quotes || [], ctx.card?.language || 'tr');
  const priceNeeded = !validPrice.ok || findMoney(masked).length > 0
    || !quoteList(ctx.quotes).length && /(?:price|cost|fiyat|ücret|цена|стоимость)/iu.test(lastInbound?.text || '');
  const budgetCard = { ...ctx.card, ...out.card_patch };
  const budgetNeeded = (budgetCard.group_size > 1 || /budget|bütçe|бюджет/iu.test(lastInbound?.text || ''))
    && !Number.isFinite(budgetCard.budget);
  if (priceNeeded && !out.request_quote && !budgetNeeded) {
    const card = { ...ctx.card, ...out.card_patch };
    out.request_quote = { ticket: card.goals?.includes('auction') && card.raised > 0 ? 'auction'
      : ['week', 'three_weeks'].includes(card.duration) && card.raised > 0 ? 'week' : 'standard',
    group_size: Math.max(1, card.group_size || 1), condition: out.client_intent === 'yes_if' ? out.intent_detail.condition || null : null };
  }
  if (budgetNeeded && (out.request_quote || priceNeeded)) {
    out.request_quote = null; out.ask_to_buy = false;
    const language = ctx.card?.language || 'tr';
    out.reply_text = language === 'en' ? 'What total budget range would be comfortable for your group?'
      : language === 'ru' ? 'Какой общий диапазон бюджета удобен для вашей группы?' : 'Grubunuz için toplam bütçe aralığınız nedir?';
    out.reply_text_en = 'What total budget range would be comfortable for your group?';
    masked = out.reply_text;
    validPrice = guard(out.reply_text);
    out.next_action = { type: ctx.channel, channel: ctx.channel, in_days: 1 };
  }
  if (!validPrice.ok || /\p{N}/u.test(masked) || findMoney(masked).length || !promiseFilter(out.reply_text, lastInbound?.text).ok
      || (out.reply_text.match(/[?？]/g) || []).length > 1 || out.request_quote) {
    out.reply_text = ''; out.ask_to_buy = false;
    out.next_action = { type: 'wait', in_days: out.request_quote ? 0 : 1, channel: ctx.channel };
  }
  const missing = missingFact(out.reply_text);
  if (missing && history.some(m => m.dir === 'out' && missingFact(m.text) === missing)) {
    out.reply_text = ''; out.ask_to_buy = false; out.request_quote = null;
    out.next_action = { type: 'wait', in_days: 1, channel: ctx.channel };
  }
  if (!out.reply_text) out.reply_text_en = '';
  if (!lastInbound) out.last_customer_text_en = '';
  // Keep price markers in this result; only the gateway renders authoritative quote data.
  return out;
}

module.exports = { sellerTurn, TURN_SCHEMA, CARD_SCHEMA, blankCard, buyingQuestion, buildPrompt };
