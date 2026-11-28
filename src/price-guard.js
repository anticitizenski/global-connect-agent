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
const MARKER = /\[\[PRICE:([A-Za-z0-9_-]+)\]\]/g;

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

function renderPrices(text, quotes) {
  const byId = new Map(quoteList(quotes).map(q => [String(q.id || q.quote_id), q]));
  const rendered = String(text || '').replace(MARKER, (_, id) => {
    const q = byId.get(id);
    if (!q || !Number.isFinite(q.price) || q.price < 0 || !/^[A-Z]{3}$/.test(q.currency)) throw new Error(`Unknown or invalid price quote: ${id}`);
    return `${q.price} ${q.currency}`;
  });
  if (/\[\[|\]\]|PRICE:/.test(rendered)) throw new Error('Invalid price marker');
  return rendered;
}

function guard(text, allowedQuotes = []) {
  const quotes = quoteList(allowedQuotes);
  let rendered;
  try { rendered = renderPrices(text, quotes); }
  catch (error) { return { ok: false, reason: 'price_marker', blocked: error.message, text: '' }; }
  for (const hit of findMoney(rendered)) {
    const allowed = hit.value !== null && quotes.some(q => {
      const raw = q.raw || q;
      if (hit.kind === 'percent') return [q.discount_percent, raw.discount_percent].some(v => typeof v === 'number' && v === hit.value);
      return [q.price, q.unit_price, q.total_price, raw.unit_price, raw.total_price].some(v => typeof v === 'number' && v === hit.value)
        && (!hit.currency || currency(q.currency) === hit.currency);
    });
    if (!allowed) return { ok: false, reason: 'unquoted_price', blocked: hit.raw, text: '' };
  }
  return { ok: true, text: rendered };
}

module.exports = { findMoney, guard, priceGuard: guard, renderPrices, toNumber, quoteList, MARKER };
