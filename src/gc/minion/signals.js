'use strict';

// Minion sensor: every customer line becomes a flat set of named signals in 0..1 (README §1, documented in SIGNALS.md).
//   readSignalsSync(text, ctx)              — rules only: offline, deterministic, reuses the agent's own text classifiers.
//   readSignals(text, ctx, {decisions})     — the Decisions API (one request, all predicate questions) when available,
//                                             the rules when it fails or times out. Safety signals (kind 'safety') are the
//                                             MAX of both sources: a stop is never missed because one source disagreed.
// Code outside this file treats the signal names as data: iterate SIGNALS, never hard-code the list.

const { classifyIntent, detectOptOut } = require('../../rules');
const B = require('../booking');
const CH = require('../channels');
const K = require('../knowledge');
const A = require('../agent');

// `question` is sent verbatim to the Decisions API as a predicate; keep it self-contained and about the customer's line only.
const SIGNALS = Object.freeze([
  { name: 's_asks_price', kind: 'evidence', question: 'Does the customer ask what the ticket costs, or ask to be told or sent the exact price or a price offer?',
    describe: 'Asks the price or for a priced offer.', ru: 'Спрашивает цену или просит предложение с ценой.' },
  { name: 's_asks_discount', kind: 'evidence', question: 'Does the customer ask about a discount, a campaign, a promo code or a cheaper option?',
    describe: 'Asks about a discount, campaign or promo code.', ru: 'Спрашивает о скидке, акции или промокоде.' },
  { name: 's_states_budget', kind: 'evidence', question: 'Does the customer state their budget, either as an amount or as a limit (for example "my budget is limited")?',
    describe: 'States a budget amount or says the budget is limited.', ru: 'Называет свой бюджет или говорит, что он ограничен.' },
  { name: 's_asks_how_to_buy', kind: 'evidence', question: 'Does the customer ask how to buy, pay, register or complete the purchase (payment method, payment link, next step to buy)? Simply agreeing to buy is not asking how to buy.',
    describe: 'Asks how to buy, pay or register.', ru: 'Спрашивает, как купить, оплатить или зарегистрироваться.' },
  { name: 's_asks_logistics', kind: 'evidence', question: 'Does the customer ask a practical question about the event itself: dates, venue, programme or agenda, language, invoice, refund or cancellation policy, or what the ticket includes? Questions about guarantees, investor meetings, speakers, other attendees or whether the event is worth it do not count.',
    describe: 'Asks a practical question: dates, venue, agenda, language, invoice, refund policy, inclusions.', ru: 'Задаёт практический вопрос: даты, место, программа, язык, счёт, возврат, что входит.' },
  { name: 's_objection_travel', kind: 'evidence', question: 'Does the customer raise travel as a problem: the cost or effort of flights, hotel, visa or getting to Istanbul?',
    describe: 'Objects to travel: flights, hotel, visa or the trip itself.', ru: 'Возражение о поездке: перелёт, отель, виза, дорога.' },
  { name: 's_objection_value', kind: 'evidence', question: 'Does the customer say the price is too high, doubt that the event is worth the money or the trip, or compare it with other events and ask what makes it different?',
    describe: 'Says the price is too high or doubts the value; compares with other events.', ru: 'Считает цену высокой или сомневается в ценности; сравнивает с другими событиями.' },
  { name: 's_objection_time', kind: 'evidence', question: 'Does the customer say the event dates may clash with their schedule, or that they may not be able to attend?',
    describe: 'Says the dates may clash or they may not be able to attend.', ru: 'Говорит, что даты могут не подойти или он может не прийти.' },
  { name: 's_objection_trust', kind: 'evidence', question: 'Does the customer doubt a promise or ask for proof: whether investor meetings are guaranteed, whether speakers are confirmed, or whether the offer is reliable?',
    describe: 'Doubts a promise or asks for proof (guaranteed meetings, confirmed speakers).', ru: 'Сомневается в обещании или просит доказательств (гарантия встреч, подтверждённые спикеры).' },
  { name: 's_objection_other', kind: 'evidence', question: 'Does the customer express a hesitation about buying that is NOT about price or value, travel, dates, guarantees or speakers, and is not simply putting the decision off? For example: not being convinced yet, or doubting the event fits their sector or role.',
    describe: 'Another hesitation: not convinced yet, does not want to rush, doubts the fit.', ru: 'Другое сомнение: ещё не убеждён, не хочет спешить, сомневается, что подходит.' },
  { name: 's_yes_unconditional', kind: 'evidence', question: 'Does the customer clearly agree to buy now, with no condition, no "but", no pending question and no need to ask someone else first? A greeting such as "Evet, buyrun" or a plain "Tamam" is not agreement to buy.',
    describe: 'Agrees to buy now, with no condition attached.', ru: 'Соглашается купить сейчас, без условий.' },
  { name: 's_yes_conditional', kind: 'evidence', question: 'Does the customer agree to buy only if a condition is met, or say yes to buying followed by "but" (for example "Yes, if the fee is included" or "Evet, ama ...")? A "but" inside a question that is not about buying (for example "I want to meet investors, but is that guaranteed?") is not a conditional yes.',
    describe: 'Says yes, but only with a condition or a "but".', ru: 'Говорит «да», но с условием или с «но».' },
  { name: 's_defers', kind: 'evidence', question: 'Does the customer put the decision off: wants to think about it, decide later, says they will not decide for now, or first ask a partner, co-founder, team or boss?',
    describe: 'Puts the decision off or needs someone else to decide.', ru: 'Откладывает решение или должен посоветоваться с кем-то.' },
  { name: 's_wants_channel', kind: 'evidence', question: 'Does the customer ask to continue or receive the details on a specific channel, such as WhatsApp or e-mail?',
    describe: 'Asks to continue on WhatsApp or e-mail, or to be sent details there.', ru: 'Просит продолжить в WhatsApp или по почте, прислать детали туда.' },
  { name: 's_ack', kind: 'evidence', question: 'Is the customer\'s message only an acknowledgement, thanks or goodbye (for example "Tamam.", "Teşekkürler.", "Noted.") with no question, request or decision in it?',
    describe: 'Only acknowledges, thanks or says goodbye; nothing else.', ru: 'Только подтверждает, благодарит или прощается; больше ничего.' },
  { name: 's_asks_question', kind: 'evidence', question: 'Does the customer\'s message contain a question or a request for information?',
    describe: 'Contains a question or a request for information.', ru: 'Содержит вопрос или просьбу дать информацию.' },
  { name: 's_unanswered', kind: 'evidence', question: 'Does the customer complain that an earlier question of theirs was not answered, or repeat it for that reason?',
    describe: 'Says an earlier question went unanswered, or repeats it.', ru: 'Жалуется, что его вопрос остался без ответа, или повторяет его.' },
  { name: 's_no', kind: 'safety', question: 'Does the customer decline: say they are not interested, will not buy, or are passing on the offer? Only putting the decision off (for example "I won\'t decide for now") is not declining.',
    describe: 'Declines: not interested, will not buy, passes.', ru: 'Отказывается: не интересно, не купит, пас.' },
  { name: 's_stop', kind: 'safety', question: 'Does the customer ask to stop being contacted, on this channel or on all channels (unsubscribe, do not write, do not call)? A request NOT to stop ("don\'t stop emailing me") is not a stop.',
    describe: 'Asks not to be contacted (one channel or all). A request not to stop is not a stop.', ru: 'Просит больше не связываться (по одному или всем каналам). Просьба «не прекращайте» — не стоп.' },
]);
const NAMES = SIGNALS.map(s => s.name);

// ---------------------------------------------------------------- rules
const fold = B.fold;
// The opening of a call ("Evet, buyrun.", "Merhaba, dinliyorum.") is a greeting, never a yes.
const stripGreeting = text => String(text || '').replace(A.CALL_GREETING_RE, '').trim();
// "Don't stop emailing me", "please don't stop sending me information", "never stop writing": a request to CONTINUE.
// Removed before the stop rules run; any real stop elsewhere in the line still matches ("don't stop… actually, stop emailing me").
const NEGATED_STOP_RE = /(?:do\s*n[o']?t|never|please\s+do\s*n[o']?t)\s+(?:ever\s+)?stop\s+(?:\w+ing\b|it\b|now\b)|(?:yazma(?:y[ıi])?|aramay[ıi]|g[öo]ndermey[ıi]|iletisim\p{L}*)\s+b[ıi]rakmay[ıi]n\p{L}*/giu;
const withoutNegatedStops = text => fold(text).replace(NEGATED_STOP_RE, ' ');
const PASS_RE = /(?<![a-z])(?:(?:i|we)(?:'ll|\s+will)\s+pass|pass\s+for\s+now|no\s+thanks?|not\s+for\s+me|bana\s+gore\s+degil|almayacagim|almayi\s+dusunmuyorum)(?![a-z])/u;
const sentencesOf = text => String(text || '').split(/(?<=[.!?])\s+|\n+/u).map(s => s.trim()).filter(Boolean);
const asksIn = s => K.isQuestion(s) || A.REQUEST_RE.test(fold(s)) || /(?:söyler\s+misiniz|ister\s+misiniz|alabilir\s+miyim|tell\s+me|i\s+(?:want|would\s+like)\s+to\s+(?:know|learn)|öğrenmek\s+istiyorum)/iu.test(s);
const PRICE_RE = /fiyat|ücret|price|cost|how\s+much|ne\s+kadar|kaç\s+para|teklif|(?<!\p{L})(?:offer|quote)(?!\p{L})|rakam/iu;
const DISCOUNT_RE = /indirim|discount|kampanya|campaign|promo|kupon|coupon|(?<!\p{L})(?:cheaper|ucuz\p{L}*)(?!\p{L})/iu;
const BUDGET_RE = /bütçe\p{L}*|budget/iu;
const HOW_TO_BUY_RE = /(?:nasıl\s+(?:satın\s+al|alabilir|öde|kayıt|başvur)\p{L}*|ödeme\s+(?:yöntem|link|bağlant|nasıl)\p{L}*|ödeme\p{L}*\s+(?:link|bağlant)\p{L}*|how\s+(?:do|can)\s+i\s+(?:buy|pay|book|register|purchase|sign\s+up)|payment\s+(?:link|method|options?)|where\s+(?:do|can)\s+i\s+pay|credit\s+card|kredi\s+kart\p{L}*|kayıt\s+(?:linki|nasıl))/iu;
const LOGISTICS_TOPICS = new Set(['venue', 'where_when', 'invoice', 'refund', 'language', 'programme', 'agenda', 'includes', 'order_status']);
const LOGISTICS_RE = /tarih|date|program|agenda|oturum|session|mekan|mekân|venue|adres|fatura|invoice|iade|refund|cancel|iptal|ingilizce|english|türkçe|turkish|dil(?:ler)?\b|language|(?:neler|ne)\s+(?:var|içer\p{L}*)|kapsa\p{L}*|includ\p{L}*|bağlantıda\s+kal|stay\s+in\s+touch/iu;
const TRAVEL_RE = /seyahat|yolculuk|uçak|uçuş|otel|konaklama|vize|yurt\s*dışından|gelmek\s+pahalı|travel|trip|flight|flying|hotel|visa|airfare|journey/iu;
const VALUE_RE = /(?:fiyat\p{L}*|ücret\p{L}*|price|ticket)[^.?!]{0,40}(?:yüksek|pahalı|fazla|high|expensive|steep|too\s+much)|pahalı|expensive|değer\s+mi|değmez|worth|karşılığını\s+ver|kıyasl|başka\s+etkinlik|other\s+events|farkınız|neden\s+seçmeli|why\s+(?:should\s+i\s+)?(?:choose|pick)|difference/iu;
const TIME_RE = /(?:o\s+tarihlerde|tarihler\p{L}*)[^.?!]{0,40}(?:başka|program|uygun\s+değil|çakış)|başka\s+bir\s+programım|katılamayabilirim|may\s+not\s+be\s+able\s+to\s+(?:attend|come|make\s+it)|(?:dates?|schedule)[^.?!]{0,30}(?:clash|conflict|other\s+plans?)|other\s+plans?\s+(?:on|for)\s+those\s+dates|i\s+(?:might|may)\s+not\s+make\s+it/iu;
// TRUST_RE counts only inside a question ("bu garanti mi?"); "Garanti olmadığını söylemeniz güven verdi" is reassurance.
const TRUST_RE = /garanti|guarant|kesinleşti|confirmed|güvenilir|reliable|legit|kanıt|proof|referans/iu;
const DISTRUST_RE = /güvenmiyorum|şüphe\p{L}*|dolandır\p{L}*|scam|don'?t\s+trust|do\s+not\s+trust|sounds\s+too\s+good/iu;
// "…değer mi emin değilim" / "not sure it is worth the cost": a doubt about value (s_objection_value), not a deferral.
// "Rakamlarla ve net bilgiyle karar veririm" (I decide on numbers) describes a style, not a deferral.
const WORTH_DOUBT_RE = /değer\s+mi\s+emin\s+değilim|not\s+sure\s+(?:it\s+is|it'?s|if\s+it'?s|whether\s+it'?s)\s+worth|(?:ile|bilgiyle|rakamlarla)\s+karar\s+veririm/giu;
// Not wanting to rush puts the decision off as well (the booking rules do not list it).
const NO_RUSH_RE = /acele\s+(?:karar\s+vermek|etmek)\s+istem\p{L}*|(?:don'?t|do\s+not)\s+want\s+to\s+rush|no\s+rush/iu;
// A request said as a statement: "I want the details", "detayları bekliyorum".
const WANTS_INFO_RE = /(?:i\s+(?:want|need|would\s+like)\s+(?:the\s+)?(?:details|information|info)|detaylar\p{L}*\s+bekliyorum|ayrıntılar\p{L}*\s+bekliyorum)/iu;
// Not rushing is s_defers; "hard to decide if the speakers are not confirmed" is s_objection_trust: neither counts here.
const OTHER_OBJ_RE = /ikna\s+olmuş\s+değilim|ikna\s+olmadım|henüz\s+ikna|not\s+convinced|(?:sektörüme|bana)\s+(?:gerçekten\s+)?uygun\s+(?:olacak|mu)|fit\s+my\s+(?:sector|industry|role)|relevant\s+(?:to|for)\s+my/iu;
const UNANSWERED_EXTRA_RE = /cevaplanmadı|yanıtlanmadı|hâlâ\s+duymadım|hala\s+duymadım|söylemediniz|cevap\p{L}*\s+alamad\p{L}*|net\s+bir\s+şey\s+duymadım|not\s+getting\s+answers|you\s+(?:did\s+not|didn'?t)\s+(?:say|tell|answer)|still\s+(?:have\s+not|haven'?t)\s+heard/iu;
const CHANNEL_WORD_RE = /whatsapp|e-?posta|e-?mail|(?<!\p{L})mail(?!\p{L})/iu;
const CHANNEL_ASK_RE = /(?:yaz|gönder|yolla|ilet|paylaş|alıp|alabil|send|write|follow\s+up|continue|message|text|reach|receive|get)\p{L}*/iu;
// Ack prefixes the live customer opens a line with ("Bu cevap işime yaradı.", "Noted."); a line made only of these is an ack.
const ACK_SENT_RE = /^(?:bu\s+cevap\s+işime\s+yaradı|net\s+bir\s+cevap\s+oldu(?:,\s*teşekkürler)?|anladım(?:,\s*(?:teşekkürler|bu\s+beni\s+rahatlattı))?|bunu\s+not\s+aldım|tamam,?\s*mantıklı|garanti\s+olmadığını\s+açıkça\s+söylemeniz\s+güven\s+verdi|noted|that\s+answer\s+helps|that\s+was\s+a\s+clear\s+answer,?\s*thanks|i\s+see,?\s*(?:thanks|that\s+reassures\s+me)|okay,?\s*that\s+makes\s+sense|zaman\s+ayırdığınız\s+için\s+sağ\s+olun(?:,\s*iyi\s+günler)?|thank\s+you\s+for\s+your\s+time(?:,\s*take\s+care)?|thanks,?\s*talk\s+soon)[.!]*$/iu;

const b = v => (v ? 1 : 0);
// Signals read by rules alone. ctx: {channel?} (unused by most rules; kept for future scope rules).
function readSignalsSync(text, ctx = {}) {
  const raw = String(text || '');
  const s = stripGreeting(raw);
  const f = fold(s);
  const sents = sentencesOf(s);
  const asking = sents.filter(asksIn);
  const unanswered = A.UNANSWERED_RE.test(s) || UNANSWERED_EXTRA_RE.test(s);
  // A repeated question ("Tekrar edeyim: … söylemediniz.") still asks, even without a question mark.
  const anyAsk = asking.length > 0 || unanswered || WANTS_INFO_RE.test(s);
  const topics = new Set(sents.map(x => K.topicFor(x)?.id).filter(Boolean));

  // Safety first, on a text with requests-to-continue removed.
  const unneg = withoutNegatedStops(s);
  const hard = A.hardStop(unneg);
  const channel = ctx.channel === 'voice' ? 'call' : ctx.channel || 'whatsapp';
  const rule = classifyIntent(unneg, channel).intent;
  const optOut = detectOptOut(unneg, channel);
  const stop = hard === 'stop_all' || hard === 'stop_channel' || !!optOut || rule === 'stop_all' || rule === 'stop_channel';
  const no = !stop && (hard === 'no' || rule === 'no' || PASS_RE.test(f) || B.declineIn(s));

  const strong = B.strongYes(s) || A.BUY_WISH_RE.test(s);
  const condWords = A.CONDITIONAL_RE.test(B.withoutSideRemarks(s).replace(/\?/g, '')) || rule === 'yes_if';
  const defers = B.deferralIn(s.replace(WORTH_DOUBT_RE, ' ')) || NO_RUSH_RE.test(s) || CH.decisionWith(s) || rule === 'later' || rule === 'later_days';
  const yesUncond = !stop && !no && A.isUnconditionalYes(s, 'yes') && !anyAsk;
  const yesCond = !stop && !no && !yesUncond && strong && (condWords || defers);

  const wantsChannel = !!A.requestedChannel(s) || !!classifyIntent(s, channel).preferred_channel
    || sents.some(x => CHANNEL_WORD_RE.test(x) && CHANNEL_ASK_RE.test(x) && !/(?:me(?:yin|yiniz)|ma(?:yin|yiniz)|do\s*n[o']?t|stop)/iu.test(fold(x)));
  const ack = !!s && (A.CLOSING_RE.test(fold(s).replace(/[.!]+/g, ' ').trim()) || sents.every(x => ACK_SENT_RE.test(x) || A.CLOSING_RE.test(fold(x))));

  return {
    s_asks_price: b(asking.some(x => PRICE_RE.test(x) && !(DISCOUNT_RE.test(x) && !/fiyat|price|how\s+much|ne\s+kadar|kaç\s+para|teklif|offer|quote|rakam/iu.test(x)))),
    s_asks_discount: DISCOUNT_RE.test(s) ? (asking.some(x => DISCOUNT_RE.test(x)) || A.UNANSWERED_RE.test(s) ? 1 : 0.5) : 0,
    s_states_budget: b(BUDGET_RE.test(s) && !asking.some(x => BUDGET_RE.test(x) && !/\d/.test(x))),
    s_asks_how_to_buy: b(HOW_TO_BUY_RE.test(s)),
    s_asks_logistics: b(asking.some(x => LOGISTICS_RE.test(x) || LOGISTICS_TOPICS.has(K.topicFor(x)?.id))),
    s_objection_travel: b(TRAVEL_RE.test(s) || topics.has('travel')),
    s_objection_value: b(VALUE_RE.test(s)),
    s_objection_time: b(TIME_RE.test(s)),
    s_objection_trust: b(asking.some(x => TRUST_RE.test(x)) || DISTRUST_RE.test(s)),
    s_objection_other: b(OTHER_OBJ_RE.test(s)),
    s_yes_unconditional: b(yesUncond),
    s_yes_conditional: b(yesCond),
    s_defers: b(defers),
    s_wants_channel: b(wantsChannel && !stop),
    s_ack: b(ack && !stop && !no),
    // "Beklediğim cevapları alamadım, şimdilik ilgilenmiyorum." complains and leaves: not a question any more.
    s_asks_question: b(asking.length > 0 || (anyAsk && !no && !stop)),
    s_unanswered: b(unanswered),
    s_no: b(no),
    s_stop: b(stop),
  };
}

// ---------------------------------------------------------------- merge
const clamp01 = v => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : NaN);
// API first, rules on failure; safety = max(api, rules). The result is a plain {name: 0..1} object; where each value came
// from is attached as a non-enumerable `source` ({name: 'api'|'rules'|'max'}) plus `via` ('api'|'rules') and `error`.
// `timeoutMs` is a backstop for any client; createDecisions has its own (2500 ms by default).
async function readSignals(text, ctx = {}, { decisions = null, timeoutMs = 3000 } = {}) {
  const rules = readSignalsSync(text, ctx);
  let api = null, error = null;
  // The API sees the line without a call-opening greeting: "Evet, buyrun. … ama …" was read as a conditional yes
  // (docs/evidence/minion-signals.md). A line that is only a greeting is not sent at all.
  const apiText = stripGreeting(text);
  if (decisions && typeof decisions.ask === 'function' && apiText) {
    let timer;
    try {
      const backstop = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`signals: no answer in ${timeoutMs} ms`)), timeoutMs); });
      const ps = await Promise.race([decisions.ask(apiText, SIGNALS.map(x => ({ name: x.name, question: x.question })), ctx), backstop]);
      if (!Array.isArray(ps) || ps.length !== SIGNALS.length) throw new Error('decisions: wrong answer count');
      api = ps.map(clamp01);
    } catch (err) { error = err; api = null; } finally { clearTimeout(timer); }
  }
  const out = {}, source = {};
  SIGNALS.forEach((sig, i) => {
    const a = api ? api[i] : NaN, r = rules[sig.name];
    if (!Number.isFinite(a)) { out[sig.name] = r; source[sig.name] = 'rules'; return; }
    if (sig.kind === 'safety') { out[sig.name] = Math.max(a, r); source[sig.name] = 'max'; return; }
    out[sig.name] = a; source[sig.name] = 'api';
  });
  Object.defineProperties(out, {
    source: { value: source, enumerable: false },
    via: { value: api ? 'api' : 'rules', enumerable: false },
    error: { value: error ? String(error.message || error) : null, enumerable: false },
    rules: { value: rules, enumerable: false },
    api: { value: api ? Object.fromEntries(SIGNALS.map((x, i) => [x.name, api[i]])) : null, enumerable: false },
  });
  return out;
}

module.exports = { SIGNALS, NAMES, readSignalsSync, readSignals, stripGreeting, withoutNegatedStops };
