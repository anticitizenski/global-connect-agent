'use strict';

const CURRENCIES = { '$': 'USD', '€': 'EUR', '£': 'GBP', '₺': 'TRY', usd: 'USD', eur: 'EUR', gbp: 'GBP', try: 'TRY', tl: 'TRY', dolar: 'USD', dollar: 'USD', dollars: 'USD', euro: 'EUR', lira: 'TRY' };
const UNIT = '(?:USD|EUR|GBP|TRY|TL|dollars?|dolar|euro|lira|[$€£₺])';

function parseAmount(raw) {
  let value = raw.replace(/[\s\u00a0\u202f]/g, '');
  const comma = value.lastIndexOf(','), dot = value.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? ',' : '.';
    value = value.split(decimal === ',' ? '.' : ',').join('').replace(decimal, '.');
  } else if (comma >= 0 || dot >= 0) {
    const separator = comma >= 0 ? ',' : '.';
    const parts = value.split(separator);
    value = parts.length > 1 && parts.slice(1).every(p => p.length === 3) ? parts.join('') : parts.join('.');
  }
  return Number(value);
}

// Lexical monetary signals, not inferred willingness to pay. Dates and group sizes
// without adjacent monetary context are intentionally not money.
function moneyMentions(text) {
  text = String(text || '');
  const results = [];
  const numbers = /\d+(?:[.,]\d+)*(?:[ \u00a0\u202f]\d{3})*(?:\s*(?:bin|k)\b)?/giu;
  for (const match of text.matchAll(numbers)) {
    const before = text.slice(Math.max(0, match.index - 45), match.index).toLocaleLowerCase('en-US').replace(/\u0307/g, '');
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 30).toLocaleLowerCase('en-US').replace(/\u0307/g, '');
    const prefix = before.match(new RegExp(`(${UNIT})\\s*$`, 'iu'));
    const suffix = after.match(new RegExp(`^\\s*(${UNIT})(?![\\p{L}])`, 'iu'));
    const percent = /%\s*$/.test(before) || /^\s*%/.test(after) || /(?:yüzde|percent)\s*$/iu.test(before) || /^\s*(?:percent|yüzde)\b/iu.test(after);
    const context = /(?:price|cost|fee|fiyat[ıi]?|ücret[ıi]?|tutar[ıi]?|bilet[ıi]?|ticket|paket|package)\s*(?:(?:is|of|:|=)\s*)?$/iu.test(before);
    if (!prefix && !suffix && !percent && !context) continue;
    const scale = /(?:bin|k)$/iu.test(match[0]) ? 1000 : 1;
    const value = parseAmount(match[0].replace(/\s*(?:bin|k)$/iu, '')) * scale;
    results.push({ value, currency: percent ? null : CURRENCIES[(prefix?.[1] || suffix?.[1] || '').toLowerCase()] || null, kind: percent ? 'percent' : 'money', text: match[0], index: match.index });
  }
  return results;
}

function matchesQuote(mention, quote) {
  if (mention.kind === 'percent') return ['discount_percent', 'discount_pct', 'percent'].some(k => Number.isFinite(quote[k]) && quote[k] === mention.value);
  return Number.isFinite(quote.price) && Math.abs(quote.price - mention.value) < 1e-8 && (!mention.currency || String(quote.currency).toUpperCase() === mention.currency);
}

module.exports = { moneyMentions, matchesQuote };
