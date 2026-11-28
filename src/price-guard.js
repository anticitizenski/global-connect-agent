'use strict';

// Adapted from the CRM's span-based money guard: Unicode word boundaries, currency
// adjacency, magnitude suffixes, then sentence-local price context. No domain text/data.
const NUM = /[-+−]?(?:\d{1,3}(?:[ \u00a0.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)/;
const CUR = /(?:\p{Sc}|(?<![\p{L}\p{N}])(?:USD|EUR|GBP|TRY|TL|RUB|CAD|AUD|AED|CHF|JPY|CNY|SEK|dollars?|dolar(?:ı)?|euros?|pounds?|lira(?:sı)?|avro|доллар\p{L}*|евро|лир(?:а|ы|у)?|рубл\p{L}*)(?![\p{L}\p{N}]))/;
const GAP = /[ \t*_~]{0,5}/;
const MONEY = new RegExp(`(${CUR.source})${GAP.source}(${NUM.source})|(${NUM.source})${GAP.source}(${CUR.source})`, 'giu');
const PERCENT = new RegExp(`(?:%|yüzde|percent)${GAP.source}(${NUM.source})|(${NUM.source})${GAP.source}(?:%|percent(?:age)?|per cent|процент\\p{L}*)(?!\\p{L})`, 'giu');
const VAGUE = new RegExp(`(?<![\\p{L}\\p{N}])(${NUM.source})\\s*(k|к|bin|thousand|grand|тыс\\.?|тысяч\\p{L}*|million|milyon|млн)(?![\\p{L}\\p{N}])`, 'giu');
const PRICE_WORD = /(?<!\p{L})(?:price[sd]?|pricing|cost\p{L}*|fees?|total|budget|pay|payment|discount\p{L}*|off|ticket\p{L}*|package\p{L}*|fiyat\p{L}*|ücret\p{L}*|tutar\p{L}*|toplam\p{L}*|indirim\p{L}*|bilet\p{L}*|paket\p{L}*|цена|цене|цену|стоимост\p{L}*|стоит|скидк\p{L}*|бюджет\p{L}*|оплат\p{L}*|билет\p{L}*)(?!\p{L})/iu;
const UNIT_AFTER = /^\s*(?:people|persons?|founders?|partners?|tickets?|days?|weeks?|hours?|minutes?|kişi|kişilik|gün|hafta|saat|человек|людей|день|дня|дней|недел\p{L}*|билет\p{L}*)(?!\p{L})/iu;
const UNIT_BEFORE = /(?<!\p{L})(?:day|week|gün|день|неделя)\s*$/iu;
const MARKER = /\[\[PRICE:([A-Za-z0-9_-]+)(?::(per_person|group_total))?\]\]/g;

function toNumber(raw) {
  let s = String(raw).replace(/[\s']/g, '').replace('−', '-');
  // Thousands groups versus decimal separators, including Turkish 1.500 and 1,2k.
  if (/^[-+]?\d{1,3}(?:[.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  else if (s.includes(',') && s.includes('.')) {
    const decimal = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    s = s.replace(decimal === ',' ? /\./g : /,/g, '').replace(',', '.');
  } else s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function currency(raw) {
  if (!raw) return null;
  if (raw === 'try') return null; // English verb; uppercase TRY is the currency code.
  const s = raw.toLowerCase();
  if (/^(?:\$|usd|dollar|dolar|доллар)/u.test(s)) return 'USD';
  if (/^(?:€|eur|avro|евро)/u.test(s)) return 'EUR';
  if (/^(?:£|gbp|pound)/u.test(s)) return 'GBP';
  if (/^(?:₺|try|tl|lira|лир)/u.test(s)) return 'TRY';
  if (/^(?:₽|rub|рубл)/u.test(s)) return 'RUB';
  return raw.toUpperCase();
}

function sentenceWindow(s, start, end, radius = 36) {
  const left = s.slice(Math.max(0, start - radius), start).split(/[!?;\n]|\.(?=\s|$)/).at(-1);
  const right = s.slice(end, end + radius).split(/[!?;\n]|\.(?=\s|$)/)[0];
  return `${left} ${right}`;
}

function findMoney(text) {
  const s = String(text || '').normalize('NFKC');
  const hits = [];
  const add = (m, value, kind, cur = null) => {
    const start = m.index, end = start + m[0].length;
    if (!hits.some(h => start < h.end && end > h.start)) hits.push({ start, end, raw: m[0], value, kind, currency: cur });
  };
  for (const m of s.matchAll(new RegExp(PERCENT))) add(m, toNumber(m[1] ?? m[2]), 'percent');
  for (const m of s.matchAll(new RegExp(VAGUE))) {
    const cur = new RegExp(`^${GAP.source}(${CUR.source})`, 'iu').exec(s.slice(m.index + m[0].length));
    add(m, toNumber(m[1]) * (/^(?:mil|млн)/iu.test(m[2]) ? 1e6 : 1e3), 'money', cur ? currency(cur[1]) : null);
  }
  for (const m of s.matchAll(new RegExp(MONEY))) {
    const cur = currency(m[1] ?? m[4]);
    if (cur) add(m, toNumber(m[2] ?? m[3]), 'money', cur);
  }
  const dateSpans = [...s.matchAll(/(?<!\d)(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\/\d{1,2}|\d{1,2}:\d{2})(?!\d)/g)]
    .map(m => [m.index, m.index + m[0].length]);
  const numbers = new RegExp(`(?<![\\p{L}\\p{N}])${NUM.source}(?![\\p{L}\\p{N}])`, 'gu');
  for (const m of s.matchAll(numbers)) {
    const end = m.index + m[0].length;
    if (hits.some(h => m.index < h.end && end > h.start)) continue;
    if (dateSpans.some(([a, b]) => m.index >= a && end <= b)) continue;
    if (UNIT_AFTER.test(s.slice(end)) || UNIT_BEFORE.test(s.slice(0, m.index))) continue;
    const context = sentenceWindow(s, m.index, end);
    const nearbyCurrency = [...context.matchAll(new RegExp(CUR.source, 'giu'))].some(c => currency(c[0]));
    if (PRICE_WORD.test(context) || nearbyCurrency) add(m, toNumber(m[0]), 'money');
  }
  // Fail closed on spelled-out monetary claims. Only rendered numeric quotes are authoritative.
  const words = /(?<!\p{L})(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|bir|iki|üç|dört|beş|altı|yedi|sekiz|dokuz|on|yirmi|otuz|kırk|elli|altmış|yetmiş|seksen|doksan|yüz|bin|один|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|пятнадцать|двадцать|сто|тысяч[аиу]?)(?!\p{L})/;
  const wordNumber = `${words.source}(?:[ -]+(?:(?:and|и|ve)[ -]+)?${words.source})*`;
  for (const m of s.matchAll(new RegExp(`${wordNumber}${GAP.source}${CUR.source}`, 'giu'))) add(m, null, 'money');
  for (const m of s.matchAll(new RegExp(`(?:%|yüzde)\\s*${wordNumber}|${wordNumber}\\s*(?:%|percent|per cent|процент\\p{L}*)(?!\\p{L})`, 'giu'))) add(m, null, 'percent');
  return hits.sort((a, b) => a.start - b.start);
}

function quoteList(quotes) {
  if (quotes instanceof Map) return [...quotes.values()];
  if (Array.isArray(quotes)) return quotes;
  if (!quotes) return [];
  return quotes.id || quotes.quote_id ? [quotes] : Object.values(quotes);
}

// Money is never derived here. Both fields must come from the quote service.
function priceField(q, unit, language = 'tr') {
  const raw = q.raw || q;
  const basis = raw.price_basis || q.price_basis || 'group_total';
  unit ||= basis;
  const value = unit === 'per_person' ? (raw.unit_price ?? q.unit_price ?? (basis === 'per_person' ? q.price : undefined))
    : (raw.total_price ?? q.total_price ?? (basis === 'group_total' ? q.price : undefined));
  if (!['per_person', 'group_total'].includes(unit) || !Number.isFinite(value) || value < 0 || !/^[A-Z]{3}$/.test(q.currency)) throw new Error('Invalid typed quote price');
  const size = q.group_size ?? raw.group_size ?? 1;
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('Invalid quote group size');
  const amount = `${value} ${q.currency}`;
  const labels = {
    tr: { per_person: `kişi başı ${amount}`, group_total: `${size} kişi için toplam ${amount}` },
    en: { per_person: `${amount} per person`, group_total: `${amount} group total (${size} people)` },
    ru: { per_person: `${amount} с человека`, group_total: `${amount} за группу из ${size} человек` },
  };
  return { value, unit, text: unit === 'group_total' && size === 1 ? amount : (labels[language] || labels.tr)[unit] };
}
const PER_PERSON = /per[ -]person|each|kişi başı|kişi başına|с человека|за человека/iu;
const GROUP_TOTAL = /group[ _-]total|for (?:the|your) (?:whole )?group|grup toplam|kişi için toplam|за группу/iu;
function unitContext(text, start, end) {
  const boundary = /[!?;\n]|\.(?=\s|$)|,\s+|\band\b|\bve\b|(?<!\p{L})и(?!\p{L})/iu;
  return `${text.slice(Math.max(0, start - 48), start).split(boundary).at(-1)} ${text.slice(end, end + 48).split(boundary)[0]}`;
}
function units(text) {
  return { person: PER_PERSON.test(text), group: GROUP_TOTAL.test(text) };
}
function renderPrices(text, quotes, language = 'tr') {
  const byId = new Map(quoteList(quotes).map(q => [String(q.id || q.quote_id), q]));
  const rendered = String(text || '').replace(MARKER, (_, id, unit, offset, source) => {
    const q = byId.get(id);
    if (!q) throw new Error(`Unknown price quote: ${id}`);
    const field = priceField(q, unit, language);
    const nearby = units(unitContext(source, offset, offset + _.length).replace(MARKER, ''));
    if (field.unit === 'group_total' && nearby.person || field.unit === 'per_person' && nearby.group) throw new Error('Price unit mismatch');
    return field.text;
  });
  if (/\[\[|\]\]|PRICE:/.test(rendered)) throw new Error('Invalid price marker');
  return rendered;
}

function guard(text, allowedQuotes = [], language = 'tr') {
  const quotes = quoteList(allowedQuotes);
  let rendered;
  try { rendered = renderPrices(text, quotes, language); }
  catch (error) { return { ok: false, reason: 'price_marker', blocked: error.message, text: '' }; }
  for (const hit of findMoney(rendered)) {
    const allowed = hit.value !== null && quotes.some(q => {
      const raw = q.raw || q;
      if (hit.kind === 'percent') return [q.discount_percent, raw.discount_percent].some(v => typeof v === 'number' && v === hit.value);
      const nearby = units(unitContext(rendered, hit.start, hit.end));
      // A bare quoted amount is still ambiguous; require its quote-supplied unit.
      const single = (q.group_size ?? raw.group_size ?? 1) === 1;
      if (nearby.person && nearby.group || !nearby.person && !nearby.group && !single) return false;
      try {
        const field = priceField(q, nearby.person ? 'per_person' : 'group_total');
        return field.value === hit.value && (!hit.currency || currency(q.currency) === hit.currency);
      } catch { return false; }
    });
    if (!allowed) return { ok: false, reason: 'unquoted_price', blocked: hit.raw, text: '' };
  }
  return { ok: true, text: rendered };
}

module.exports = { findMoney, guard, priceGuard: guard, renderPrices, toNumber, quoteList, priceField, MARKER };
