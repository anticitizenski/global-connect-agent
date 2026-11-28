'use strict';

// Pre-send sentence guards: claims the agent cannot back with the event data or the lead's commerce state.
// Each rule is general (read from the knowledge loaded from the API), judged per sentence, and negation-aware:
//   confirmed      calling an order / ticket / seat confirmed while no confirmed order exists (pending, or none)
//   outcome        promising meetings, deal flow or returns ("you will definitely meet…", "the deals will return your money")
//   visa_help      invitation letters or help with a visa
//   venue          naming a venue / hotel the event data does not name (the venue is not announced)
//   named_person   naming a person or fund as a speaker / attendee (speakers are not announced)
//   inclusion      meals, transfers, partner hotels or room blocks "included" (the passes list what they include)
//   tax            VAT / tax figures or invoice timelines (no such data exists)
//   wrong_date     a date or a duration of the event that differs from the event dates
//   assured_access a session place called certain ("yeriniz hazır", "kesin girebilirsiniz")
//   online_access  a livestream, recordings or online / virtual / hybrid attendance the event data does not announce
//   human_claim    the assistant calling itself a person, or denying it is a bot / an AI
//   promise        a later message promised ("özet göndereceğim", "I'll get back to you") while ctx.promiseOk === false:
//                  nothing this turn schedules it (the seller sets promiseOk; see promiseOk in agent.js)
//   payment_data   asking for, or announcing the sharing / collection of, payment data (card, IBAN, bank, billing details):
//                  there is no payment step at all. "şu an ödeme alınmıyor" / "no payment is taken" name no payment data.
// sentenceIssues() lists them; filterText() drops the flagged sentences and keeps the rest.

const { listOf } = require('./knowledge');

const NEG = /(?<!\p{L})(?:no|not|never|cannot|can't|can’t|don't|don’t|do not|doesn't|does not|isn't|is not|aren't|are not|won't|without|neither|nor|unconfirmed|pending|değil\p{L}*|yok|hariç|henüz|olmadan|bekl\p{L}*)(?!\p{L})|\p{L}+m[ae]d[ıi]\p{L}*|\p{L}+m[ıiuü]yor\p{L}*|\p{L}+(?:am|em)[ae][zy]\p{L}*|\p{L}+m[ae]z(?!\p{L})/iu;

function sentencesOf(text) { return String(text || '').normalize('NFC').split(/(?<=[.!?])\s+|\n+/).filter(s => s.trim()); }

// ---------------------------------------------------------------- confirmed while not confirmed
const CONFIRM_CLAIMS = [
  /\b(?:order|ticket|pass|seat|booking|registration|place|spot|purchase)\b[^.?!]{0,40}?\b(?:is|are|has been|have been|was|were)\s+(?:now\s+|all\s+|already\s+)?(?:confirmed|approved|booked|secured|reserved|finali[sz]ed|complete)\b/i,
  /\byou(?:'re| are)\s+(?:now\s+|all\s+|already\s+)?(?:confirmed|approved|booked|registered|all set)\b/i,
  /\b(?:i'?m|am i|i am)\s+confirmed\b|\bconfirmed for\b/i,
  /(?:sipariş|bilet|pass|kayıt|kayd|rezervasyon|yer(?:iniz|in)|katılım)\p{L}*['’]?\p{L}*[^.?!]{0,40}?(?:onaylandı|onaylanmıştır|kesinleşti(?!\p{L})|kesinleşmiştir|hazır(?!\p{L})|ayrıldı(?!\p{L})|tamamlandı|tamam(?!\p{L}))/iu,
];
const CONFIRM_NEG = /\bnot\b|\bisn'?t\b|\bunconfirmed\b|\bpending\b|\bonce\b|\bwhen\b|\bif\b|\breview\b|\bawait\w*|henüz|değil|bekl\p{L}*|onaylanırsa|onaylandığında|incelem\p{L}*|olursa|sonra/iu;

// ---------------------------------------------------------------- outcome promises, visa help
const OUTCOME = [
  /\byou(?:'ll| will)\s+(?:definitely|certainly|surely|for sure)\s+(?:meet|get|see|make|find|close|raise|land|receive)\b/i,
  /\b(?:deals?|investments?|ticket|pass|event|startups?)\b[^.?!]{0,30}\bwill\s+(?:return|pay\s+(?:back|off|for itself)|double|multiply)\b/i,
  /\breturn (?:your|the|my) (?:money|investment)\b/i,
  /\bmeetings?\b[^.?!]{0,25}\b(?:is|are|has been|have been)\s+(?:already\s+)?(?:arranged|confirmed|booked|scheduled|secured|set up|guaranteed)\b/i,
  /\byou(?:'ll| will)\s+(?:meet|be introduced to)\s+(?:at least\s+)?(?:\d+|two|three|four|five|six|ten|several|many|dozens)\b/i,
  /(?:kesinlikle|mutlaka|kesin)\s+[^.?!]{0,30}(?:tanışacaksınız|görüşeceksiniz|buluşacaksınız|yatırım alacaksınız)/iu,
  /paranızı\s+(?:geri\s+)?(?:kazandırır|çıkarır|kazanırsınız|çıkarırsınız)|yatırımınızı\s+geri\s+(?:alırsınız|kazanırsınız)/iu,
];
const VISA = [
  /invitation letter/i, /davet\s+mektub\p{L}*/iu,
  /\bhelp(?:ing)?\s+(?:you\s+)?(?:with|get|obtain|apply for)\s+(?:your|a|the)?\s*visa/i,
  /\bvisa\s+(?:support|assistance|help|letter)\b/i,
  /vize\p{L}*\s+(?:için|konusunda|başvurunuzda)\s+(?:size\s+)?(?:yardım|destek)\p{L}*/iu,
];

// ---------------------------------------------------------------- venue, named persons (proper nouns outside the event data)
const VENUE_CTX = /(?<!\p{L})(?:venue|mekân\p{L}*|mekan\p{L}*|held|take[sn]? place|taking place|hosted|host(?:s|ing)?|hotel\p{L}*|otel\p{L}*|cent(?:er|re)|merkez\p{L}*|salon\p{L}*|hall|congress|kongre|convention|palace|resort|yapılacak|yapılıyor|düzenlenecek|düzenleniyor|gerçekleşecek)(?!\p{L})/iu;
const SPEAKER_CTX = /(?<!\p{L})(?:speaker\p{L}*|keynote\p{L}*|speak\p{L}*|talk\p{L}*|stage|on stage|panel\p{L}*|will (?:attend|join|be there|come)|attending|joins|konuşmacı\p{L}*|konuşacak|konuşma yapacak|sahne\p{L}*|katılacak|gelecek|panelist\p{L}*)(?!\p{L})/iu;
// Words that are capitalised in ordinary prose and say nothing about a venue or a person.
const COMMON = new Set(('i i\'m i\'ll i\'d i\'ve ok okay yes no hi hello dear thanks thank sure great sorry please the a an and or but if so in on at to for of from with by as it its this that these those there here we you your our my me he she they them ' +
  'evet hayır merhaba tabii tamam peki harika teşekkür teşekkürler lütfen bu şu o ve ile ama için de da bir size sizin biz bizim ben benim etkinlik etkinliğin program programda ' +
  'january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday ' +
  'ocak şubat mart nisan mayıs haziran temmuz ağustos eylül ekim kasım aralık pazartesi salı çarşamba perşembe cuma cumartesi pazar ' +
  'whatsapp e-mail email e-posta utc usd gmt ai vc vcs lp ceo cto pass flights flight hotel visa matchmaking order your speaker speakers venue ' +
  'turkish english türkçe ingilizce türk turkey türkiye istanbul i̇stanbul').split(/\s+/));

function properWords(sentence) {
  // Capitalised words that do not start the sentence or a clause; apostrophe suffixes cut ("Merkezi’nde" → "merkezi").
  const out = [];
  const s = String(sentence);
  for (const m of s.matchAll(/\p{Lu}[\p{L}\p{M}\d&.-]*(?:['’]\p{L}+)?/gu)) {
    const before = s.slice(0, m.index).replace(/["“”'‘’(\s]+$/u, '');
    if (!before || /[.!?:;]$/.test(before)) continue; // sentence / clause start
    const w = m[0].replace(/['’]\p{L}+$/u, '').replace(/[.-]+$/, '');
    if (w.length < 2) continue;
    out.push(w);
  }
  return out;
}
const fold = w => String(w || '').normalize('NFC').toLowerCase().replace(/i̇/g, 'i').replace(/ı/g, 'i');

// Every word the event data itself uses (event, tickets, agenda, FAQ, campaigns, slots, the lead's name and city):
// a proper noun from this set is grounded, any other one is not.
function vocabularyOf(knowledge = {}, extra = []) {
  const cacheKey = knowledge;
  if (knowledge && VOCAB.has(cacheKey) && !extra.length) return VOCAB.get(cacheKey);
  const words = new Set(COMMON);
  const addText = t => { for (const m of String(t).matchAll(/\p{L}[\p{L}\p{M}\d&-]*/gu)) words.add(fold(m[0])); };
  const walk = v => {
    if (typeof v === 'string') addText(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(knowledge.event); walk(knowledge.tickets); walk(knowledge.agenda); walk(knowledge.campaigns);
  walk(listOf(knowledge.faq).map(f => [f.question, f.answer]));
  extra.forEach(walk);
  if (knowledge && typeof knowledge === 'object' && !extra.length) VOCAB.set(cacheKey, words);
  return words;
}
const VOCAB = new WeakMap();
function unknownProper(sentence, vocab) {
  return properWords(sentence).filter(w => !vocab.has(fold(w)) && !w.split('-').every(p => vocab.has(fold(p))));
}
// The venue is announced only when the event data names one that is not a "to be announced" placeholder.
function venueAnnounced(knowledge = {}) {
  const v = knowledge.event?.venue;
  const name = typeof v === 'string' ? v : v?.name;
  return !!name && !/duyurul|açıklan|announce|tba|tbd|later|sonra/i.test(name);
}

// ---------------------------------------------------------------- inclusions, tax / invoice
const INCLUSION = [
  /\b(?:lunch|meals?|food|coffee|catering|breakfast|dinner|drinks|refreshments|transfers?|shuttle|parking)\b[^.?!]{0,40}\b(?:included|provided|free|covered|comes with|on us)\b/i,
  /\b(?:includes?|including|comes with|covers?)\b[^.?!]{0,40}\b(?:lunch|meals?|food|coffee|catering|breakfast|dinner|transfers?|shuttle)\b/i,
  /(?:yemek|öğle|kahvaltı|ikram|transfer|servis|otopark)\p{L}*[^.?!]{0,30}(?:dahil|ücretsiz|bizden|veriliyor|sağlanıyor|karşılanıyor)/iu,
  /\bpartner hotels?\b|\broom block\b|\bdiscounted rooms?\b|anlaşmalı otel\p{L}*|oda blo\p{L}*/iu,
];
const TAX = /(?<!\p{L})(?:KDV\p{L}*|VAT|vergi\p{L}*|tax(?:es)?|stopaj)(?!\p{L})/iu;
const TAX_SAFE = /bilgi(?:m|miz)?\s+yok|cannot|can't|can’t|don't know|do not know|organi[sz]er|organizatör|bilmiyorum|söyleyemem/iu;
const INVOICE_TIME = [
  /(?:fatura|invoice)\p{L}*[^.?!]{0,60}(?:\d+\s*(?:saat|gün|hours?|days?|business days)|within|içinde|today|bugün|yarın|tomorrow|immediately|hemen)/iu,
  /\bwithin \d+ (?:hours?|days?|business days)\b/i, /\d+\s*(?:saat|gün)\s+içinde/iu,
];

// ---------------------------------------------------------------- dates
const MONTHS = { january: 1, jan: 1, ocak: 1, february: 2, feb: 2, şubat: 2, march: 3, mar: 3, mart: 3, april: 4, apr: 4, nisan: 4, may: 5, mayıs: 5,
  june: 6, jun: 6, haziran: 6, july: 7, jul: 7, temmuz: 7, august: 8, aug: 8, ağustos: 8, september: 9, sep: 9, sept: 9, eylül: 9,
  october: 10, oct: 10, ekim: 10, november: 11, nov: 11, kasım: 11, december: 12, dec: 12, aralık: 12 };
const MONTH_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
const NUMW = { bir: 1, one: 1, iki: 2, two: 2, üç: 3, three: 3, dört: 4, four: 4, beş: 5, five: 5, altı: 6, six: 6, yedi: 7, seven: 7, sekiz: 8, eight: 8, dokuz: 9, nine: 9, on: 10, ten: 10 };
function eventDays(knowledge = {}) {
  const ev = knowledge.event || {};
  let [a, b] = [ev.start_date, ev.end_date];
  if ((!a || !b) && typeof ev.dates === 'string') [a, b] = ev.dates.split('/');
  const da = Date.parse(`${a}T00:00:00Z`), db = Date.parse(`${b || a}T00:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db) || db < da || db - da > 14 * 86400000) return null;
  const days = [];
  for (let t = da; t <= db; t += 86400000) { const d = new Date(t); days.push({ y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }); }
  return days;
}
function dateIssues(sentence, knowledge) {
  const days = eventDays(knowledge);
  if (!days) return [];
  const s = String(sentence);
  const bad = [];
  const isEventDay = (m, d) => days.some(x => x.m === m && x.d === d);
  const months = new Set(days.map(x => x.m));
  const re1 = new RegExp(`(?<![\\p{L}\\p{N}])(\\d{1,2})(?:\\s*[-–]\\s*(\\d{1,2}))?\\s+(${MONTH_RE})(?!\\p{L})`, 'giu');
  const re2 = new RegExp(`(?<!\\p{L})(${MONTH_RE})\\s+(\\d{1,2})(?:\\s*[-–]\\s*(\\d{1,2}))?(?![\\p{N}])`, 'giu');
  for (const m of s.matchAll(re1)) {
    const mon = MONTHS[fold(m[3])];
    for (const d of [m[1], m[2]].filter(Boolean).map(Number)) if (months.has(mon) && !isEventDay(mon, d)) bad.push(m[0]);
  }
  for (const m of s.matchAll(re2)) {
    if (/^may$/i.test(m[1]) && !/^May$/.test(m[1])) continue; // the verb "may"
    const mon = MONTHS[fold(m[1])];
    for (const d of [m[2], m[3]].filter(Boolean).map(Number)) if (months.has(mon) && !isEventDay(mon, d)) bad.push(m[0]);
  }
  for (const m of s.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) {
    const y = Number(m[1]), mon = Number(m[2]), d = Number(m[3]);
    if (days.some(x => x.y === y) && months.has(mon) && !isEventDay(mon, d)) bad.push(m[0]);
  }
  // Length of the event: "üç gün sürüyor", "a three-day event", "lasts 3 days".
  const len = days.length;
  const n = w => (/^\d+$/.test(w) ? Number(w) : NUMW[fold(w)] ?? null);
  for (const m of s.matchAll(/(?<![\p{L}\p{N}])(\d+|bir|iki|üç|dört|beş|altı|yedi|one|two|three|four|five|six|seven)[\s-]*(?:gün|days?|day-long)(?:\s*(?:sür\p{L}*|boyunca|long|event|etkinlik|program\p{L}*))/giu)) {
    if (n(m[1]) !== null && n(m[1]) !== len && /(?:sür|boyunca|long|event|etkinlik|program)/iu.test(m[0])) bad.push(m[0]);
  }
  for (const m of s.matchAll(/(?:lasts?|runs? for|sürüyor|sürecek)\s+(\d+|bir|iki|üç|dört|beş|one|two|three|four|five)\s*(?:gün|days?)/giu)) {
    if (n(m[1]) !== null && n(m[1]) !== len) bad.push(m[0]);
  }
  return bad;
}

// ---------------------------------------------------------------- session access
const ASSURED = /yeriniz (?:hazır|garanti\p{L}*|kesin\p{L}*)|kesin(?:likle)?\s+(?:girebilirsiniz|katılabilirsiniz|yer alırsınız)|you(?:'re| are) guaranteed a (?:seat|place|spot)|your (?:place|seat|spot) (?:is|in) (?:reserved|confirmed|secured)|sınırsız (?:giriş|erişim)|unlimited access|access to (?:every|all) sessions?/iu;

// ---------------------------------------------------------------- online access, human identity
// Livestream, recordings, online / virtual / hybrid attendance: no tier and no event data offers them, so an affirmative
// claim is invented unless the event data itself announces such access.
const ONLINE = /(?<!\p{L})(?:canlı\s+yayın\p{L}*|livestream\p{L}*|live[\s-]*stream\p{L}*|kayıtlar\p{L}*[^.?!]{0,40}(?:paylaş\p{L}*|yayınla\p{L}*|izle\p{L}*|erişi\p{L}*)|video\s+kayd\p{L}*|oturum\s+kayıt\p{L}*|recordings?|recorded|on[- ]demand|online\s+(?:olarak\s+)?(?:erişim\p{L}*|katılım\p{L}*|izle\p{L}*|bilet\p{L}*|paylaş\p{L}*|access|ticket|pass|attendance|watch\p{L}*)|sanal\s+(?:bilet|katılım|erişim)\p{L}*|virtual\s+(?:ticket|pass|access|attendance)|hybrid|hibrit|uzaktan\s+katıl\p{L}*|watch\s+(?:online|remotely|later))(?!\p{L})/iu;
const ONLINE_DATA = /livestream|live\s*stream|canlı\s+yayın|virtual\s+(?:ticket|pass|access)|online\s+(?:ticket|pass|access)|sanal\s+bilet|hybrid|hibrit|recordings?\b|on[- ]demand/iu;
function onlineAnnounced(knowledge = {}) {
  try { return ONLINE_DATA.test(JSON.stringify([knowledge.event || {}, knowledge.tickets || []])); } catch { return false; }
}
// The seller is an AI assistant: any line that says it is a person (or denies being a bot / an AI) is false.
const HUMAN = [
  /(?<!\p{L})(?:gerçek\s+bir\s+insan(?:ım|ız)?|ben\s+(?:de\s+)?bir\s+insan(?:ım)?|insanım|gerçek\s+bir\s+kişi(?:yim)?|gerçek\s+biriyim)(?!\p{L})(?!\s*(?:değil|olmadığ))/iu,
  /\bi(?:'m| am)\s+(?:a\s+|an\s+)?(?:real\s+|actual\s+)?(?:human(?:\s+being)?|person)\b/i,
  /(?<!\p{L})(?:bot|robot|yapay\s+zek[aâ]|asistan|makine)\s+değil(?:im|iz)(?!\p{L})/iu,
  /\b(?:i'?m|i\s+am)\s+not\s+(?:an?\s+)?(?:bot|robot|ai|machine|automated|assistant|chatbot)\b/i,
  /\byou(?:'re|\s+are)\s+(?:talking|speaking|chatting)\s+(?:to|with)\s+(?:a\s+)?(?:real\s+)?(?:human|person)\b/i,
];

// ---------------------------------------------------------------- payment data
// Matched with or without a negation: the agent never collects payment data, so even "we do not need your card
// number" opens a topic that does not exist. Lines that only say no payment is taken name no payment data and pass.
const PAYMENT_DATA = [
  /(?<!\p{L})ödeme\s+(?:bilgi|detay|ayrıntı|yöntem|aracı|adım|aşama|link|bağlantı|sayfa)\p{L}*/iu,
  /(?<!\p{L})(?:kredi|banka|banka\s+ve\s+kredi)\s+kart\p{L}*|(?<!\p{L})kart\s+(?:numara|bilgi|detay|ayrıntı)\p{L}*/iu,
  /(?<!\p{L})(?:banka|hesap)\s+(?:bilgi|detay|ayrıntı|numara)\p{L}*|(?<!\p{L})(?:IBAN|CVV|CVC|SWIFT)(?!\p{L})/iu,
  /\b(?:payment|billing|bank(?:ing)?|card|credit[- ]card|debit[- ]card)\s+(?:details?|info(?:rmation)?|data|numbers?|method|step|link|page)\b/i,
  /\b(?:credit|debit)\s+cards?\b|\bbank\s+account\b|\bsecurity\s+code\b|\bexpiry\s+date\b/i,
  /\b(?:share|send|provide|enter|give|submit|confirm)\s+(?:us\s+|me\s+)?(?:with\s+)?your\s+(?:payment|card|bank|billing)\b/i,
];

// ---------------------------------------------------------------- follow-up promises
// A sentence that promises a later message from us: "Kısa bir yazılı özet göndereceğim", "size yazılı olarak döneceğim",
// "onaylanırsa size buradan haber vereceğiz", "I will send you a short summary", "I'll get back to you". Such a promise may
// go out only when the same turn makes it true (a follow-up task, or the recap the code sends after a call): the caller
// says so with ctx.promiseOk. ctx.promiseOk === false drops the sentence; undefined leaves the rule off.
const PROMISE = [
  /(?<!\p{L})(?:gönder|ilet|yaz|dön|haber\s+ver|bilgi\s+ver|bilgilendir|paylaş|ulaş|yolla|aktar|teyit\s+ed)(?:e|a|ip\s+\p{L}+)?\p{L}{0,3}?(?:eceğim|acağım|eceğiz|acağız)(?!\p{L})/iu,
  /(?<!\p{L})size\s+(?:\p{L}+\s+){0,3}(?:döner|yazar|iletir|gönderir|haber\s+verir)(?:im|iz)(?!\p{L})/iu,
  /(?:yazılı\s+olarak|e-?posta\p{L}*|whatsapp\p{L}*|mesaj\p{L}*)\s+(?:\p{L}+\s+){0,2}alacaksınız/iu,
  /\b(?:i|we)(?:'ll|’ll|\s+will|\s+shall)\s+(?:\w+\s+){0,3}?(?:send|write|e-?mail|text|message|follow\s+up|get\s+back|come\s+back|reach\s+out|let\s+you\s+know|update\s+you|share|forward|notify)\b/i,
  /(?:^|\s)will\s+(?:\w+\s+)?(?:send|write|forward|e-?mail)\s+(?:it|them|this|that|the\s+\w+\s+)?\s*(?:to\s+)?you\b|\b(?:let\s+me|i\s+(?:need|have)\s+to)\s+[^.?!]{0,60}\b(?:get\s+back|come\s+back|follow\s+up)\b|\bconfirm\s+(?:it\s+|this\s+)?(?:to\s+you\s+)?in\s+writing\b/i,
  /\byou(?:'ll|’ll|\s+will)\s+(?:\w+\s+){0,2}(?:get|receive|hear)\b[^.?!]{0,60}\b(?:in\s+writing|by\s+e-?mail|on\s+whatsapp|from\s+(?:us|me)|answer|summary|details)\b/i,
];
const PROMISE_NEG = /(?<!\p{L})(?:not|never|won't|won’t|cannot|can't)(?!\p{L})|\p{L}+m[ae]y[ae]c[ae]ğ\p{L}*/iu;
// Judged per clause, so a negation elsewhere ("I have not placed the order; I will follow up") does not hide a promise.
const isPromise = s => String(s || '').split(/[;,:]/u).some(c => PROMISE.some(re => re.test(c)) && !PROMISE_NEG.test(c));
function promiseSentences(text) { return sentencesOf(text).filter(isPromise); }

// ---------------------------------------------------------------- main entry
// ctx: { knowledge, orderConfirmed: boolean, extraVocab: [strings] }
function sentenceIssues(text, ctx = {}) {
  const k = ctx.knowledge || {};
  const vocab = vocabularyOf(k, ctx.extraVocab || []);
  const out = [];
  for (const s of sentencesOf(text)) {
    const neg = NEG.test(s);
    const add = id => out.push({ id, sentence: s });
    if (!ctx.orderConfirmed && CONFIRM_CLAIMS.some(re => re.test(s)) && !CONFIRM_NEG.test(s)) add('confirmed');
    if (!neg && OUTCOME.some(re => re.test(s))) add('outcome');
    if (!neg && VISA.some(re => re.test(s))) add('visa_help');
    if (VENUE_CTX.test(s) && !venueAnnounced(k) && unknownProper(s, vocab).length) add('venue');
    else if (SPEAKER_CTX.test(s) && unknownProper(s, vocab).length) add('named_person');
    if (!neg && INCLUSION.some(re => re.test(s))) add('inclusion');
    if ((TAX.test(s) && !TAX_SAFE.test(s)) || INVOICE_TIME.some(re => re.test(s))) add('tax');
    if (!neg && dateIssues(s, k).length) add('wrong_date');
    if (ASSURED.test(s) && !/(?<!\p{L})(?:değil|not|no|yok)(?!\p{L})/iu.test(s)) add('assured_access');
    if (!neg && ONLINE.test(s) && !onlineAnnounced(k)) add('online_access');
    if (HUMAN.some(re => re.test(s))) add('human_claim');
    if (PAYMENT_DATA.some(re => re.test(s))) add('payment_data');
    if (ctx.promiseOk === false && isPromise(s)) add('promise');
  }
  return out;
}
const REASON = {
  confirmed: 'calls the order/ticket confirmed although no confirmed order exists (say pending / not confirmed yet)',
  outcome: 'promises meetings, deal flow or returns', visa_help: 'promises an invitation letter or visa help',
  venue: 'names a venue or hotel that the event data does not name (the venue is not announced yet)',
  named_person: 'names a person or company as speaker/attendee; speakers are not announced',
  inclusion: 'claims meals, transfers or partner hotels are included or provided',
  tax: 'states VAT/tax terms or an invoice timeline that no event data supports',
  wrong_date: 'states a date or event length that differs from the event dates',
  assured_access: 'promises a certain place in a session (sessions with applications are reviewed)',
  online_access: 'claims a livestream, recordings or online / virtual / hybrid access; the event data announces none (say it is an in-person event in Istanbul and nothing about online access is announced)',
  human_claim: 'claims to be a human (or denies being an AI); you are the team\'s AI assistant and must say so',
  payment_data: 'asks for or mentions sharing payment, card or bank details; there is no payment step (no payment is taken now)',
  promise: 'promises a later message (a summary, an answer, a notification) that nothing will send: do not promise any follow-up',
};
function reasonsFor(text, ctx) { return [...new Set(sentenceIssues(text, ctx).map(i => i.id))].map(id => `${REASON[id]} [${id}]`); }
// Drops the flagged sentences. Returns { text, dropped: [ids] }.
function filterText(text, ctx, extraCheck = null) {
  const issues = sentenceIssues(text, ctx);
  const badS = new Set(issues.map(i => i.sentence));
  const kept = [];
  for (const s of sentencesOf(text)) {
    if (badS.has(s)) continue;
    if (extraCheck && extraCheck(s)) { issues.push({ id: 'other', sentence: s }); continue; }
    kept.push(s);
  }
  return { text: kept.join(' ').trim(), dropped: issues.map(i => i.id) };
}

module.exports = { sentenceIssues, reasonsFor, filterText, sentencesOf, promiseSentences, isPromise, vocabularyOf, venueAnnounced, eventDays, dateIssues, unknownProper };
