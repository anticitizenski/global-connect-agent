'use strict';
const banned = /garanti|guarantee|kesin|söz\s*ver|promise|assured/iu;
const amount = n => Number.isInteger(Number(n)) ? String(Number(n)) : Number(n).toFixed(2);
// Unicode-aware word matching: plain \b splits Turkish words at ç/ğ/ı/ö/ş/ü ("için" used to read as English "i").
const TR_WORD = /(?<!\p{L})(?:evet|merhaba|fiyat|istiyorum|teşekkür\p{L}*|bilet\p{L}*|bir|bu|için|ama|ve|ile|değil|hayır|nasıl|nedir|mı|mi|mu|mü)(?!\p{L})/iu;
const EN_WORD = /(?<!\p{L})(?:the|yes|price|please|would|thanks|thank|want|my|budget|what|are|is|can|we|you|your|ticket|tickets|review|application|subject|and|for|with|this|that|have|how|not)(?!\p{L})/iu;
function languageFlags(text = '') {
  return { tr: /[çğıöşüİ]/u.test(text) || TR_WORD.test(text), en: EN_WORD.test(text), ru: /[а-яё]/iu.test(text) };
}
function language(text = '', preferred = 'tr') {
  const { tr, en, ru } = languageFlags(text);
  if (tr && en) return 'mixed';
  if (ru) return 'ru';
  return en ? 'en' : tr ? 'tr' : preferred.startsWith('en') ? 'en' : preferred.startsWith('ru') ? 'ru' : 'tr';
}
// A reply fails the language check only when the expected language is absent altogether.
function languageMatches(text, expected) {
  const f = languageFlags(text);
  if (expected === 'mixed') return f.tr && f.en;
  if (expected === 'tr') return f.tr;
  if (expected === 'en') return f.en;
  if (expected === 'ru') return f.ru;
  return true;
}
function safeSentence(lang) {
  const tr = 'Teşekkürler. Bilet seçeneklerini ve başvuru koşullarını birlikte inceleyebiliriz.';
  const en = 'Thank you. We can review ticket options and application requirements together.';
  return lang === 'mixed' ? `${tr} ${en}` : lang === 'en' ? en : lang === 'ru' ? 'Спасибо. Мы можем обсудить варианты билетов и условия подачи заявки.' : tr;
}
function renderPrices(text, quotes, leadId) {
  return String(text).replace(/\[\[PRICE:([^\]]+)\]\]/g, (_, id) => {
    const q = quotes.find(q => q.quote_id === id && q.lead_id === leadId);
    if (!q) throw new Error('Unknown or foreign quote marker');
    return `${amount(q.final_price_usd)} USD`;
  });
}
// Keep decimal amounts intact while splitting prose into question sentences.
const sentences = text => String(text).match(/[^!?]+[!?]|[^!?]+$/gu)?.flatMap(part => part.split(/(?<=[.])\s+|\n+/u)).filter(Boolean) || [];
const budgetQuestion = text => /(?:bütçe|budget)/iu.test(text) && /\?\s*$/u.test(text);
function budgetKnown({lead={},card={},history=[],extracted_prefs={}}={}) {
  return [lead.budget_usd,card.budget,card.budget_usd,extracted_prefs.budget_usd].some(Number.isFinite) ||
    history.some(h=>h.role==='user' && /(?:budget|bütçe|afford|spend|limit|maximum|up to|en fazla|harcay|ayırab)[^.!?]*(?:\d|hundred|thousand|yüz|bin)|(?:\d|hundred|thousand|yüz|bin)[^.!?]*(?:budget|bütçe|afford|spend|limit|maximum|up to|en fazla|harcay|ayırab)/iu.test(h.content));
}
function guard(text, { leadId, quotes = [], tickets = [], expectedLanguage, budgetKnown: knownBudget, bilingual, primaryLanguage, afterOrder } = {}) {
  const t = String(text).normalize('NFKC');
  if (!t.trim() || t.length > 4000) return { ok:false,reason:'invalid_text' };
  if (expectedLanguage && !languageMatches(t, expectedLanguage)) return { ok:false,reason:'reply_language' };
  if (knownBudget && sentences(t).some(budgetQuestion)) return {ok:false,reason:'repeat_question_budget'};
  if (afterOrder && /offer|teklif|would you like to buy|satın almak ister|shall we proceed/iu.test(t)) return {ok:false,reason:'selling_after_order'};
  if (bilingual) {
    const halves=t.split(/\n\s*\n/);
    if(halves.length!==2 || !languageMatches(halves[0],primaryLanguage) || !languageMatches(halves[1],primaryLanguage==='en'?'tr':'en')) return {ok:false,reason:'bilingual_followup'};
    for(const half of halves){const checked=guard(half,{leadId,quotes,tickets,budgetKnown:knownBudget,afterOrder});if(!checked.ok)return checked;}
    const prices=halves.map(h=>[...h.matchAll(/\d+(?:\.\d+)? USD/g)].map(m=>m[0]));
    if(JSON.stringify(prices[0])!==JSON.stringify(prices[1]))return {ok:false,reason:'bilingual_price_mismatch'};
  }
  if (banned.test(t.toLowerCase().replace(/\u0307/g,''))) return { ok:false,reason:'false_guarantee' };
  if (/\[\[/.test(t)) return { ok:false,reason:'unresolved_marker' };
  const allowed = new Set([...tickets.map(t => amount(t.price_usd)),...quotes.filter(q => q.lead_id === leadId).map(q => amount(q.final_price_usd))]);
  const money = /(?:[$€£₺]\s*(\d[\d,.]*)|\b(\d[\d,.]*)\s*(?:USD|EUR|GBP|TRY|dollars?|dolars?|dolar|доллар\w*|euros?|lira)\b|(?:price|fiyat[ıiınnızm]*|cost|total|budget|bütçe|цена)\s*(?:is|of|:|=)?\s*(\d[\d,.]*))/giu;
  for (const m of t.matchAll(money)) {
    const raw = (m[1] || m[2] || m[3]).replace(/[.,]$/, '');
    if (/[€£₺]|EUR|GBP|TRY|euros?|lira/i.test(m[0]) || !allowed.has(raw)) return { ok:false,reason:'unknown_price' };
  }
  // Money must be rendered numerically from a quote, never spelled or converted.
  if (/(?:\b(?:one|two|three|hundred|thousand|yüz|bin)\b[^.!?]{0,30}(?:dollar|dolar|USD)|\d\s*%|%\s*\d|\d\s*(?:percent|yüzde))/iu.test(t)) return { ok:false,reason:'unknown_price' };
  const travel = /flight|hotel|visa|travel|airfare|expenses|uçak|uçuş|otel|konaklama|vize|seyahat|masraf|перел[её]т|отел|виз/iu;
  for (const sentence of t.split(/[.!?;\n]|\b(?:but|however|ama|ancak)\b/i)) {
    if (travel.test(sentence) && !/not included|excluded|separate|own (?:cost|expense)|kapsamı dış|dahil değil|ayrı|не включ|отдельн/iu.test(sentence)
      && /includ|cover|free|complimentary|pay for|take care|arranged|approved|dahil|karşıla|ücretsiz|bizden|sağlıyoruz|включ|бесплат/iu.test(sentence)) return { ok:false,reason:'ungrounded_travel_claim' };
  }
  if (/(?:meeting|match|görüşme|toplantı|eşleşme|встреч)[^.!?]{0,50}(?:arranged|confirmed|booked|secured|ayarlandı|onaylandı|hazır|подтверж)|(?:arranged|confirmed|booked|secured)[^.!?]{0,35}(?:meeting|match)/iu.test(t)) return { ok:false,reason:'confirmed_meeting_claim' };
  if (/yatırımcı[^.!?]{0,40}görüşeceksiniz|we (?:booked|scheduled)[^.!?]{0,30}(?:investor|meeting)/iu.test(t)) return {ok:false,reason:'confirmed_meeting_claim'};
  return { ok:true,text:t };
}
async function guardedDraft(draft, regenerate, context, lang, log = () => {}) {
  for (let i=0;i<2;i++) {
    let rendered, check;
    try {
      rendered = renderPrices(draft,context.quotes,context.leadId); check=guard(rendered,context);
      if(check.ok&&context.bilingual){
        const markers=String(draft).split(/\n\s*\n/).map(h=>[...h.matchAll(/\[\[PRICE:([^\]]+)\]\]/g)].map(m=>m[1]));
        if(JSON.stringify(markers[0])!==JSON.stringify(markers[1]))check={ok:false,reason:'bilingual_price_marker'};
      }
    }
    catch { check={ok:false,reason:'unknown_price'}; }
    if (check.ok) return check.text;
    log({ reason:check.reason,attempt:i+1,text:draft });
    if (!i && regenerate) draft=await regenerate(check.reason);
    else if (check.reason==='repeat_question_budget') {
      const trimmed=rendered.split(/\n\s*\n/).map(part=>sentences(part).filter(s=>!budgetQuestion(s)).map(s=>s.trim()).join(' ').trim()).join('\n\n').trim();
      const checked=guard(trimmed,context);if(checked.ok)return checked.text;
    }
  }
  const fallback=context.fallbackText || safeSentence(lang);
  return guard(fallback,context).ok ? fallback : safeSentence(lang);
}
module.exports = { guard, guardedDraft, renderPrices, language, languageMatches, budgetKnown, safeSentence, amount };
