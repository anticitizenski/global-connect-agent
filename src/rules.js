'use strict';

const CHANNELS = Object.freeze(['call', 'whatsapp', 'email']);
const INTENTS = Object.freeze(['yes', 'yes_if', 'no', 'stop_channel', 'stop_all', 'later_days', 'later', 'question', 'other', 'unknown']);
const STAGES = Object.freeze(['new', 'called', 'needs_known', 'offered', 'following_up', 'verbal_yes', 'ordered', 'paused', 'lost', 'opted_out']);
const STOP_VALVES = Object.freeze([
  { signal: 'no', action: 'stop_sales', stage: 'lost' },
  { signal: 'stop_channel', action: 'permanent_channel_optout' },
  { signal: 'stop_all', action: 'permanent_all_optout', stage: 'opted_out' },
  { signal: 'later_days', action: 'pause_requested_days' },
  { signal: 'http_403', action: 'permanent_channel_optout' },
  { signal: 'ordered', action: 'stop_sales', stage: 'ordered' },
  { signal: 'later', action: 'pause_two_days_then_one_gentle_followup' },
  { signal: 'touch_limit', action: 'wait_next_day' },
]);

function normalize(text) {
  return typeof text === 'string' ? text.normalize('NFKC').toLowerCase().replace(/i\u0307/g, 'i')
    .replace(/[’‘]/g, "'").trim().replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '').replace(/\s+/g, ' ') : '';
}
const GENERIC_STOP = new Set(['stop', 'unsubscribe', 'stop promotions', 'stop these messages', 'remove me', 'opt out',
  "don't contact me", 'do not contact me', "don't message me", 'do not message me', 'stop messaging me',
  'yazmayın', 'yazmayin', 'mesaj göndermeyin', 'mesaj gondermeyin', 'iletişim kurmayın', 'abonelikten çık',
  'не пишите', 'не пишите мне', 'отписаться', 'отписка', 'не присылайте сообщения']);
const ALL_STOP = new Set(['stop all', 'unsubscribe from all channels', "don't contact me anywhere", 'do not contact me anywhere',
  'hiçbir kanaldan yazmayın', 'her kanaldan iletişimi kesin', 'не пишите нигде', 'не связывайтесь со мной', 'не связывайтесь со мной больше']);
const CHANNEL_STOP = {
  whatsapp: ["don't text me on whatsapp", 'do not text me on whatsapp', "don't message me on whatsapp", 'stop messaging me on whatsapp',
    "whatsapp'tan yazmayın", 'whatsapptan yazmayın', "whatsapp'tan mesaj göndermeyin", 'whatsapp üzerinden yazmayın',
    'whatsapp kanalından iletişime devam etmeyin', 'не пишите в whatsapp', 'не пишите в ватсап', 'не пишите в вотсап'],
  email: ["don't email me", 'do not email me', "don't text me on email", "don't send me emails", 'do not send me emails', 'stop emailing me',
    'e-posta göndermeyin', 'e posta göndermeyin', 'eposta göndermeyin', 'email göndermeyin', 'mail göndermeyin',
    'e-posta kanalından iletişime devam etmeyin', 'не пишите на почту', 'не пишите мне на почту', 'не присылайте письма', 'не отправляйте письма'],
  call: ["don't call me", 'do not call me', 'stop calling me', 'aramayın', 'aramayin', 'beni aramayın', 'arama kanalından iletişime devam etmeyin', 'не звоните', 'не звоните мне'],
};
const FALSE_POSITIVES = Object.freeze([
  'When does the bus stop?', 'Please don’t stop sending me information', 'a non-stop flight to Istanbul',
  'We need to stop spending so much', 'How do I unsubscribe from another event?', 'stop worrying, I will come',
  'I said yes to a different event', 'He said "stop"', 'Lütfen yazmayı bırakmayın', 'Не переставайте писать',
]);

function detectOptOut(text, channel = 'whatsapp') {
  const s = normalize(text);
  if (ALL_STOP.has(s)) return { intent: 'stop_all' };
  // Whole phrases, never a substring match for bare "stop".
  const polite = s.replace(/^(?:please|lütfen|пожалуйста)[, ]+/, '').replace(/[, ]+(?:please|lütfen|пожалуйста)$/, '');
  for (const [target, phrases] of Object.entries(CHANNEL_STOP)) {
    if (phrases.includes(polite)) return { intent: 'stop_channel', channel: target };
  }
  // Compound requests are matched clause-by-clause, never by a bare stop substring.
  const clauses = polite.split(/[.!?;,]|\bbut\b|\bama\b/iu).map(normalize).filter(Boolean);
  for (const clause of clauses) {
    const clean = clause.replace(/^(?:please|lütfen|пожалуйста)[, ]+/, '');
    if (ALL_STOP.has(clean)) return { intent: 'stop_all' };
    for (const [target, phrases] of Object.entries(CHANNEL_STOP)) {
      if (phrases.includes(clean)) return { intent: 'stop_channel', channel: target };
    }
    if (/^(?:(?:beni )?(?:telefonla )?(?:tekrar )?aramayın|telefonla görüşmeyi tercih etmiyorum|i don't want phone calls|don't call again)$/u.test(clean)) return { intent: 'stop_channel', channel: 'call' };
  }
  if (GENERIC_STOP.has(polite)) return { intent: 'stop_channel', channel };
  return null;
}

function requestedChannel(text) {
  const clauses = normalize(text).split(/[.!?;,]/u);
  for (const clause of clauses) {
    if (/don't|do not|göndermeyin|yazmayın|не пиш|не отправ/u.test(clause)) continue;
    const channel = /whatsapp|ватсап|вотсап/u.test(clause) ? 'whatsapp' : /e-?mail|e-posta|почт/u.test(clause) ? 'email' : null;
    if (channel && /send|write|message|email|yaz|gönder|paylaş|напиш|пришл|отправ/u.test(clause)) return { preferred_channel: channel, permission_channel: channel };
  }
  return {};
}
function classifyIntent(text, channel = 'whatsapp') {
  const preferenceRequest = requestedChannel(text);
  const stop = detectOptOut(text, channel);
  if (stop) return { ...stop, ...preferenceRequest };
  const s = normalize(text);
  if (!s) return { intent: 'unknown' };
  if (/^(?:yes|evet|да)[, ]+(?:please )?(?:send|email|write|gönder|yolla|пришл|отправ)/u.test(s)) return { intent: 'other' };
  const affirmative = /^(?:yes|evet|да)(?=$|[\s,!.])/u;
  if (affirmative.test(s) && /(?:\bif\b|\bprovided\b|\bbut\b|\bunless\b|\bonly\b|as long as|\beğer\b|\bama\b|\bancak\b|varsa|olursa|şart|koşul|если|при условии)/u.test(s)) return { intent: 'yes_if', condition: text };
  if (!/[?？]$/.test(String(text).trim()) && /^(?:yes|yes please|yes, please|yes i want to buy|yes, i want to buy|yes let's do it|i confirm|evet|evet lütfen|evet, lütfen|evet satın alıyorum|evet, satın alıyorum|evet, satın almak istiyorum|evet satın almak istiyorum|evet, alıyorum|evet alıyorum|да|да, покупаю|да покупаю|да, пожалуйста|подтверждаю)$/u.test(s)) return { intent: 'yes' };
  if (/^(?:no|no thanks|no thank you|not interested|no, not interested|hayır|hayir|hayır teşekkürler|hayır, teşekkürler|ilgilenmiyorum|нет|нет спасибо|нет, спасибо|не интересно|не интересует)$/u.test(s)) return { intent: 'no' };
  const preferred = /whatsapp|ватсап|вотсап/u.test(s) ? 'whatsapp' : /e-?mail|e-posta|почт/u.test(s) ? 'email' : null;
  const contact = /(?:write|message|contact|call|email|send|yaz|ara|paylaş|gönder|напиш|пиш|позвон|свяж)/u.test(s);
  const preference = preferred && contact ? { preferred_channel: preferred, permission_channel: preferred } : {};
  if (contact && /next week|gelecek hafta|haftaya|на следующей неделе/u.test(s)) return { intent: 'later_days', days: 7, ...preference };
  const delay = /(?:in\s+(\d+)\s+days?|after\s+(\d+)\s+days?|(\d+)\s*gün\s+sonra|через\s+(\d+)\s+д(?:ень|ня|ней))/u.exec(s);
  if (delay && /(?:write|message|contact|call|later|yaz|ara|sonra|напиш|пиш|позвон|свяж|позже)/u.test(s)) {
    const days = Number(delay.slice(1).find(v => v !== undefined));
    if (Number.isSafeInteger(days) && days > 0) return { intent: 'later_days', days, ...preference };
  }
  if (/^(?:not now|maybe later|later|şimdi değil|simdi degil|daha sonra|не сейчас|позже|давайте позже)$/u.test(s)) return { intent: 'later' };
  if (preferred && contact) return { intent: 'other', ...preference };
  if (typeof text === 'string' && text.trim().endsWith('?')) return { intent: 'question' };
  return { intent: 'unknown' };
}

function pauseUntil(day, intent, detail = {}) {
  const data = typeof intent === 'string' ? { intent, ...detail } : intent || {};
  const kind = data.intent || data.client_intent;
  if (kind === 'later_days') {
    if (!Number.isSafeInteger(data.days) || data.days < 1) return day + 2;
    return day + data.days;
  }
  return kind === 'later' ? day + 2 : null;
}

function promiseFilter(text, context = '') {
  // Check each clause independently so a disclaimer cannot hide a later promise.
  const clauses = String(text || '').normalize('NFKC').split(/[.!?;\n]|\bbut\b|\bhowever\b|\bama\b|\bfakat\b|(?<!\p{L})но(?!\p{L})/iu);
  const promise = /(?<!\p{L})(?:guarantee\p{L}*|guaranty|promise\p{L}*|garanti\p{L}*|kesin\p{L}*|обеща\p{L}*|гарантир\p{L}*)(?!\p{L})/iu;
  const outcome = /(?<!\p{L})(?:investor\p{L}*|invest(?:ment|ments)|meeting\p{L}*|result\p{L}*|funding|yatırım\p{L}*|yatirim\p{L}*|görüşme\p{L}*|sonuç\p{L}*|инвестор\p{L}*|инвестиц\p{L}*|встреч\p{L}*|результат\p{L}*)(?!\p{L})/iu;
  for (const clause of clauses) {
    const semantic = /(?:investor\p{L}*\s+(?:intros?|introductions?|meetings?)\s+(?:are|will be)\s+yours|you(?:\s+will|'ll)\s+(?:meet|secure|receive|get)\b[^.!?]*(?:VCs?\b|investors?|funding|investment|meetings?)|знакомств\p{L}*\s+с\s+инвестор\p{L}*\s*[-—–]?\s*ваш\p{L}*|вы\s+(?:встретитесь|получите)[^.!?]*(?:инвестор|финансир))/iu;
    if (semantic.test(clause)) return { ok: false, reason: 'promise', blocked: clause.trim() };
    if (!promise.test(clause) || !(outcome.test(clause) || outcome.test(context))) continue;
    const safe = clause.replace(/(?:(?:cannot|can't|can’t|do not|don't|don’t|never|no|not)\s+(?:a\s+)?(?:guarantee\p{L}*|promise\p{L}*)|(?:garanti(?:si)?\s+(?:edemeyiz|etmiyoruz|edilmez|veremeyiz|veremiyoruz|vermiyoruz|değil|yok))|(?:kesin\s+değil)|(?:не\s+(?:обеща\p{L}*|гарантир\p{L}*)))/giu, '');
    if (promise.test(safe)) return { ok: false, reason: 'promise', blocked: clause.trim() };
  }
  return { ok: true };
}

function stopValve(ctx) {
  if (ctx.order || ctx.stage === 'ordered' || ctx.card?.verdict === 'ordered') return 'ordered';
  if (['lost', 'opted_out'].includes(ctx.stage)) return ctx.stage;
  if ((ctx.paused_until_day ?? ctx.card?.paused_until_day ?? 0) > ctx.day) return 'paused';
  if (ctx.opted_out || ctx.channel_opted_out || ctx.opted_out_channels?.includes(ctx.channel)) return 'channel_opted_out';
  const intent = ctx.client_intent || ctx.intent;
  if (['no', 'stop_all', 'later', 'later_days'].includes(intent)) return intent;
  if (intent === 'stop_channel' && (!ctx.intent_detail?.channel || ctx.intent_detail.channel === ctx.channel)) return 'stop_channel';
  if (ctx.touch_limit_reached) return 'touch_limit';
  return null;
}

module.exports = { CHANNELS, INTENTS, STAGES, STOP_VALVES, FALSE_POSITIVES, CHANNEL_STOP,
  normalize, detectOptOut, isOptOut: (text, channel) => !!detectOptOut(text, channel), classifyIntent, detectIntent: classifyIntent,
  pauseUntil, promiseFilter, stopValve };
