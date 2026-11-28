'use strict';
const banned = /garanti|guarantee|kesin|söz\s*ver|promise|assured|vaat|taahhüt/iu;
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
function guard(text, { leadId, quotes = [], tickets = [], expectedLanguage, budgetKnown: knownBudget, bilingual, primaryLanguage, afterOrder, personalNames = [] } = {}) {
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
  for (const sentence of sentences(t)) {
    const word=sentence.toLowerCase().replace(/\u0307/g,'').match(banned)?.[0];
    if(word)return {ok:false,reason:'false_guarantee',sentence,word};
    const named=personalNames.find(name=>name && new RegExp(`(?<!\\p{L})${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?!\\p{L})`,'iu').test(sentence));
    const addressMatch=sentence.match(/(?:görüşmek üzere|görüşürüz|merhaba|sayın|sevgili|goodbye|dear|hello|hi|thank you|thanks)[, ]+([\p{Lu}][\p{L}]+)(?:[ .,!]|$)/iu);
    const address=addressMatch&&/^\p{Lu}/u.test(addressMatch[1])?addressMatch:null;
    if(named||address)return {ok:false,reason:'personal_name',sentence,word:named||address[1]};
    if(/(?:goal|hedef|amaç)[^.!?]*(?:not stated|not specified|not noted|haven[’']t|unknown|belirtmedi|belirtilme)|(?:no specific|unknown|unspecified)[^.!?]*goal/iu.test(sentence))return {ok:false,reason:'unknown_goal_statement',sentence,word:'goal'};
  }
  if (/\[\[/.test(t)) return { ok:false,reason:'unresolved_marker' };
  const allowed = new Set([...tickets.map(t => amount(t.price_usd)),...quotes.filter(q => q.lead_id === leadId).map(q => amount(q.final_price_usd))]);
  const money = /(?:[$€£₺]\s*(\d[\d,.]*)|\b(\d[\d,.]*)\s*(?:USD|EUR|GBP|TRY|dollars?|dolars?|dolar|доллар\w*|euros?|lira)\b|(?:price|fiyat[ıiınnızm]*|cost|total|budget|bütçe|цена)\s*(?:is|of|:|=)?\s*(\d[\d,.]*))/giu;
  for (const m of t.matchAll(money)) {
    const raw = (m[1] || m[2] || m[3]).replace(/[.,]$/, '');
    if (/[€£₺]|EUR|GBP|TRY|euros?|lira/i.test(m[0]) || !allowed.has(raw)) return { ok:false,reason:'unknown_price' };
  }
  // Money must be rendered numerically from a quote, never spelled or converted.
  if (/(?:\b(?:one|two|three|hundred|thousand|yüz|bin)\b[^.!?]{0,30}(?:dollar|dolar|USD)|\d\s*%|%\s*\d|\d\s*(?:percent|yüzde))/iu.test(t)) return { ok:false,reason:'unknown_price' };
  const travel = /uçak|uçuş|otel|konaklama|vize|flight|airfare|hotel|lodging|accommodation|visa|travel|seyahat|expenses|masraf|перел[её]т|отел|виз/iu;
  for (const sentence of sentences(t)) {
    if (travel.test(sentence) && /dahil|includ(?:ed|es)|covers|kapsar|içerir|free|complimentary|pay for|karşıla|ücretsiz|включ|бесплат/iu.test(sentence)
      && !/değil|değildir|hariç|\bnot\b|n['’]t|excluded|kapsam[ı]? dışı|ayrı|separate|own (?:cost|expense)|не включ|отдельн/iu.test(sentence)) return {ok:false,reason:'ungrounded_travel_claim',sentence,word:sentence.match(travel)[0]};
  }
  if (/(?:meeting|match|görüşme|toplantı|eşleşme|встреч)[^.!?]{0,50}(?:arranged|confirmed|booked|secured|ayarlandı|onaylandı|hazır|подтверж)|(?:arranged|confirmed|booked|secured)[^.!?]{0,35}(?:meeting|match)/iu.test(t)) return { ok:false,reason:'confirmed_meeting_claim' };
  if (/yatırımcı[^.!?]{0,40}görüşeceksiniz|we (?:booked|scheduled)[^.!?]{0,30}(?:investor|meeting)/iu.test(t)) return {ok:false,reason:'confirmed_meeting_claim'};
  return { ok:true,text:t };
}
async function guardedDraft(draft, regenerate, context, lang, log = () => {}) {
  // Some providers return literal escaped paragraph separators in reply_text.
  const normalize = text => String(text).replace(/\\n/g,'\n');
  const markers = text => [...String(text).matchAll(/\[\[PRICE:([^\]]+)\]\]/g)].map(m=>m[1]);
  delete context.repairedLanguage;
  const originalMarkers=markers(draft);
  const sentenceContext={...context,expectedLanguage:null,bilingual:false};
  const render = text => renderPrices(text,context.quotes,context.leadId);
  const priceKept = text => originalMarkers.every(m=>markers(text).includes(m));
  const inspect = text => {
    try {
      const checked=guard(render(text),context);
      if(checked.ok&&context.bilingual){
        const halves=text.split(/\n\s*\n/);
        if(JSON.stringify(markers(halves[0]))!==JSON.stringify(markers(halves[1])))return {ok:false,reason:'bilingual_price_marker'};
      }
      return checked;
    } catch {return {ok:false,reason:'unknown_price'};}
  };
  const attempts=[];
  for(let i=0;i<2;i++) {
    draft=normalize(draft);attempts.push(draft);
    const check=inspect(draft);
    if(check.ok&&priceKept(draft))return check.text;
    const offending=sentences(draft).map(sentence=>{
      try {const c=guard(render(sentence),sentenceContext);return c.ok?null:{...c,sentence};}
      catch{return {reason:'unknown_price',sentence,word:markers(sentence).join(', ')};}
    }).filter(Boolean);
    log({reason:check.reason||'missing_price_marker',attempt:i+1,text:draft});
    if(!i&&regenerate){
      const details=offending.map(c=>`Offending sentence: ${JSON.stringify(c.sentence)}; offending word: ${JSON.stringify(c.word||c.reason)}.`).join(' ');
      draft=await regenerate(`${check.reason||'missing_price_marker'}. ${details}`);
      continue;
    }
    const repair = (part,expected) => {
      const removed=[];
      const kept=sentences(part).filter((sentence,index)=>{let ok=false;try{ok=guard(render(sentence),sentenceContext).ok;}catch{}if(!ok)removed.push(index);return ok;});
      const text=kept.map(s=>s.trim()).join(' ').trim();
      if(render(text).length<40||!priceKept(text))return null;
      const checked=guard(render(text),{...sentenceContext,expectedLanguage:expected});
      return checked.ok?{text:checked.text,changed:text!==part.trim(),removed,sentenceCount:sentences(part).length}:null;
    };
    for(const candidate of attempts.toReversed()) {
      if(context.bilingual) {
        const halves=candidate.split(/\n\s*\n/),primary=context.primaryLanguage||'tr';
        const candidates=halves.slice(0,2).map((part,n)=>({...repair(part,n===0?primary:primary==='en'?'tr':'en'),lang:n===0?primary:primary==='en'?'tr':'en'})).filter(c=>c.text);
        // Keep aligned translations together. Asymmetric removals can change the
        // meaning of just one half; prefer the complete healthy language then.
        if(candidates.length===2&&candidates[0].sentenceCount===candidates[1].sentenceCount&&JSON.stringify(candidates[0].removed)===JSON.stringify(candidates[1].removed)) {
          const pair=candidates.map(c=>c.text).join('\n\n');
          if(guard(pair,context).ok)return pair;
        }
        const best=candidates.find(c=>!c.changed)||candidates[0];
        if(best){context.repairedLanguage=best.lang;return best.text;}
      } else {
        const repaired=repair(candidate,context.expectedLanguage);if(repaired)return repaired.text;
      }
    }
  }

  const fallback=context.fallbackText || safeSentence(lang);
  return guard(fallback,context).ok ? fallback : safeSentence(lang);
}
module.exports = { guard, guardedDraft, renderPrices, language, languageMatches, budgetKnown, safeSentence, amount, sentences };
