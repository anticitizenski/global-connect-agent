'use strict';

// Booking-side rules for the seller (src/gc/agent.js): what counts as a purchase yes, what an already-booked or cancelling
// customer is told, and the server reads that keep the booking chain honest under faults (stray holds, a retraction sent
// while booking, replayed inbound messages after a restart, an orphan voice session, a quote presented by an earlier run).
// Pure text rules plus small read/write helpers; every helper fails soft (a failed check never breaks a booking).

// ---------------------------------------------------------------- text rules (on folded text)
function fold(text) {
  return String(text || '').normalize('NFC').toLowerCase().replace(/i̇/g, 'i').replace(/[’‘`´]/g, "'")
    .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ö/g, 'o').replace(/ü/g, 'u');
}
const W = s => `(?<![a-z])(?:${s})(?![a-z])`;
// A decision put off, or made dependent on someone else: "Tamam, düşüneceğim", "my co-founder and I will decide tomorrow",
// "ortağıma soracağım", "yarın gözden geçireyim". A yes said with one of these is not a purchase decision now.
const DEFER_RE = new RegExp([
  W("dusunecegim|dusunecegiz|dusuneyim|dusunelim|dusunmem|dusunmeliyim|dusunup|dusunuyorum|biraz\\s+dusun\\w*"),
  W('karar\\s+ver(?:ecegim|ecegiz|elim|eyim|iriz|irim|meden|mem)\\w*'),
  W('daha\\s+sonra|sonra\\s+(?:konusalim|donerim|doneyim|haber\\s+ver\\w*|bakarim|yazarim)|yarin|haftaya|ileride'),
  W('ortag(?:im|ima|imla|imiz|imizla)|ekibim(?:e|le)\\s+(?:soray|danis|konus)\\w*|danisacagim|danisayim|soracagim|sorayim|sormam\\s+lazim'),
  W('emin\\s+degilim|henuz\\s+(?:degil|karar\\w*|emin\\s+degil\\w*)|belki|gozden\\s+gecir\\w*|bakacagim|bir\\s+bakayim'),
  W("think\\s+(?:about\\s+it|it\\s+over|about\\s+this|about\\s+that)|let\\s+me\\s+think|i'?ll\\s+think|i\\s+will\\s+think|need\\s+to\\s+think"),
  W("decide\\s+(?:later|tomorrow|next)|(?:i|we)\\s*(?:'ll|\\s+will)\\s+decide|will\\s+decide|get\\s+back\\s+to\\s+you|later|tomorrow|next\\s+week"),
  // Not deciding now, said as a negation: "şu an için karar vermeyeceğim", "henüz karar vermedim", "I won't decide for now",
  // "not ready to decide", "I'll hold off", "I need some time". A deferral, never a refusal (DECLINE_RE decides that).
  W('karar\\s+ver(?:meyecegim|meyecegiz|miyorum|miyoruz|medim|medik|emiyorum|emem)|karar\\w*\\s+(?:simdi|su\\s+an)\\s+(?:degil|veremem)|(?:simdilik|su\\s+an(?:\\s+icin)?)\\s+(?:karar\\w*\\s+)?(?:beklemek|bekleyecegim|bekleyelim|bekliyorum)|zaman(?:a)?\\s+(?:ihtiyacim\\s+var|taniyin|verin)|acele\\s+etmeyeyim'),
  W("(?:i|we)\\s*(?:won'?t|will\\s+not|am\\s+not\\s+going\\s+to|'m\\s+not\\s+going\\s+to|are\\s+not\\s+going\\s+to)\\s+decide|not\\s+(?:ready\\s+to|deciding|going\\s+to\\s+decide)|(?:hold|holding)\\s+off|need\\s+(?:some\\s+|more\\s+)?time|give\\s+me\\s+(?:some\\s+)?time|no\\s+decision\\s+(?:yet|for\\s+now|now)"),
  W('not\\s+sure|not\\s+yet|maybe|perhaps|(?:my|our)\\s+(?:co-?founder|partner|team|boss|manager|cfo|ceo)|co-?founder\\s+and\\s+i|check\\s+with|talk\\s+(?:to|with)\\s+my|discuss\\s+(?:it\\s+|this\\s+)?with|ask\\s+my'),
].join('|'), 'u');
// Hesitation or retraction said while a booking is under way.
const HESITATE_RE = new RegExp(W("emin\\s+degilim|not\\s+sure|wait|hold\\s+on|bekle\\w*|dur|bir\\s+dakika|vazgec\\w*|iptal\\w*|cancel\\w*|aslinda\\s+(?:hayir|emin|istemiyorum)|actually\\s+(?:no|not)|don'?t\\s+(?:book|buy|order)|almayayim|almayalim|istemiyorum"), 'u');
// A purchase yes must carry a word that decides; "Tamam", "OK", "mantıklı", "sounds good" alone only acknowledge.
const STRONG_YES_RE = new RegExp(W([
  "yes|yeah|yep|evet|deal|proceed|go\\s+ahead|let'?s\\s+(?:do\\s+it|go|book|buy|proceed)|let\\s+us\\s+proceed|buy|book|purchase|works|i'?ll\\s+take",
  'alalim|aliyorum|alayim|alirim|satin\\s+al\\w*|almak\\s+ist\\w*|devam\\s+(?:edelim|ediyorum|etmek|edin|edebiliriz)|onayliyorum|onaylarim|onayla(?:yin|yalim)?|kabul\\w*|ilerleyelim|tamamlayalim',
].join('|')), 'u');
// An explicit cancel request about the customer's own order, said as a request (never a question, a condition or a negation):
// "Siparişimi iptal edin", "iptal etmek istiyorum", "şimdilik vazgeçiyorum", "Please cancel my order", "I can't attend, cancel it".
const CANCEL_ACT_RE = new RegExp(W("iptal\\s+ed(?:in|iniz|elim)|iptal\\s+et(?:mek|menizi|tirmek)\\s+isti\\w*|iptal\\s+et|iptal\\s+edip|vazgec(?:iyorum|tim|iyoruz|tik)|onay(?:im|imi|imizi)?\\s+geri\\s+(?:cekiyorum|cektim|cekiyoruz|aliyorum|aldim)|(?:bileti|biletimi|siparisi|siparisimi|islemi|yeri|yerimi)\\s+(?:almayin|olusturmayin|durdurun|tutmayin|kesinlestirmeyin|onaylamayin)|(?:i|we)\\s+withdraw\\s+(?:my|our)\\s+(?:approval|yes|consent|order)|(?:i|we)\\s+take\\s+(?:my|our|that|it)\\s+(?:yes\\s+)?back|(?:do\\s+not|don'?t)\\s+(?:book|process|place|confirm)\\s+(?:it|the\\s+order|my\\s+order|the\\s+ticket)|(?:please\\s+)?cancel\\s+(?:my|the|it|this|our|that)|(?:i|we)\\s+(?:want|would\\s+like|'d\\s+like|need)\\s+to\\s+cancel|i'?m\\s+cancel+ing"), 'u');
const QUESTION_SENT_RE = /\?|(?<![a-z])(?:mi|mu|misiniz|miyim|miyiz|musunuz|muyum)(?![a-z])|^\s*(?:can|could|what|how|when|is|are|do|does|would|should|may|will)(?![a-z])/u;
const CONDITION_SENT_RE = /(?<![a-z])(?:if|unless|in\s+case|eger|sayet|olursa|durumunda|gerekirse)(?![a-z])|(?:irse|arsa|erse)(?![a-z])/u;
const NEGATED_CANCEL_RE = /(?:not|n't|never|no)\s+(?:\w+\s+){0,2}cancel|(?<![a-z])(?:don'?t|do\s+not)\s+cancel|iptal\s+et(?:mey\w*|miyor\w*|medi\w*|mem(?![a-z]))|vazgec(?:mey\w*|miyor\w*|medi\w*|mem(?![a-z]))/u;
const CANCEL_TOPIC_RE = new RegExp(W('iptal\\w*|cancel\\w*|iade\\w*|refund\\w*|vazgec\\w*'), 'u');
// Topics an already-booked customer gets an order-status answer for (never a new quote or purchase question).
const ORDER_TOPIC = {
  status: new RegExp(W("onaylandi\\s*mi|onaylandi\\s*mı|siparis\\w*|my\\s+order|order\\s+status|is\\s+(?:it|my\\s+\\w+)\\s+confirmed|confirmed\\?|gecti\\s+mi|tamamlandi\\s+mi|biletim\\w*|my\\s+ticket|basvurum\\w*|sonuclandi\\s*mi|etkinli\\w*\\s+(?:girebil|katilabil)\\w*|am\\s+i\\s+in(?:\\s+or\\s+not)?\\??$|(?:was|is)\\s+(?:my\\s+(?:order|ticket|application|booking))\\s+approved|my\\s+application"), 'u'),
  price: new RegExp(W('fiyat\\w*|ucret\\w*|price|how\\s+much|ne\\s+kadar|kac\\s+para|teklif\\w*|offer|quote'), 'u'),
  discount: new RegExp(W('indirim\\w*|discount\\w*|kampanya\\w*|campaign\\w*|kod\\w*|code\\w*|early20|usfounder40'), 'u'),
  change: new RegExp(W("yukselt\\w*|upgrade\\w*|degistir\\w*|switch\\w*|change\\w*|another|one\\s+more|bir\\s+(?:bilet|tane)\\s+daha|daha\\s+fazla\\s+bilet|kisi\\s+olalim|(?:\\d+|iki|uc|dort|bes|two|three|four|five)\\s+(?:bilet|kisi|tickets?|people|seats?)"), 'u'),
};

// "Bu sefer bileti almayayım" (arena round 65 of 29.11: read as no refusal, a recap with the offer went out after it),
// "almıyorum", "I'm not going to buy" are refusals too.
// An actual refusal: the customer declines the purchase (not merely the timing). A line with one of these is a "no" even
// when it also defers ("şimdilik ilgilenmiyorum", "no thanks, maybe later"). "Acele etmek istemiyorum" (no rush) is not one.
const DECLINE_RE = new RegExp(W([
  "ilgilenmiyorum|ilgilenmiyoruz|ilgimi\\s+cekmiyor|(?:satin\\s+)?(?:almak|katilmak|gelmek)\\s+istemiyor(?:um|uz)|almayacagim|almayacagiz|almayayim|almayalim|almiyorum|almiyoruz|almayi\\s+dusunmuyorum|vazgec(?:tim|iyorum|tik|iyoruz)|bana\\s+gore\\s+degil",
  "not\\s+(?:really\\s+)?interested|no\\s+longer\\s+interested|no\\s+thanks?|(?:i|we)\\s*(?:'ll|\\s+will)\\s+pass|pass\\s+for\\s+now|not\\s+for\\s+me|(?:i|we)\\s*(?:won'?t|will\\s+not)\\s+(?:buy|book|take|attend|come)|(?:i|we)\\s*(?:'m|\\s+am|'re|\\s+are)\\s+not\\s+(?:going\\s+to|gonna)\\s+(?:buy|book|take\\s+(?:it|the\\s+ticket)|attend|come)|(?:i|we)\\s+(?:don'?t|do\\s+not)\\s+want\\s+(?:it|to\\s+buy|the\\s+ticket|a\\s+ticket)",
].join('|')), 'u');
const NO_RUSH_FOLDED_RE = /acele\s+(?:karar\s+vermek|etmek)\s+istem\w*|(?:don'?t|do\s+not)\s+want\s+to\s+rush/gu;
// Not wanting a SECOND / extra ticket ("İkinci bir bilet almak istemiyorum", "başka bilet almak istemiyorum") declines a
// duplicate, not the purchase: the customer keeps the one they have or are buying.
const EXTRA_TICKET_FOLDED_RE = /(?:ikinci|baska|ek|yeni|fazladan|bir\s+(?:tane|bilet)\s+daha)\s+(?:bir\s+)?(?:bilet\w*|pass\w*|siparis\w*)\s+(?:daha\s+)?(?:satin\s+)?(?:almak\s+istemiyor\w*|almayay?im|almayalim|almiyor\w*|almayacag\w*)/gu;
const declineIn = text => DECLINE_RE.test(fold(text).replace(NO_RUSH_FOLDED_RE, ' ').replace(EXTRA_TICKET_FOLDED_RE, ' '));
// "Ortağım da onayladı; evet, alıyorum." / "My co-founder approved, yes, let's proceed.": the other person's decision is
// already made (past tense), so nothing is put off and nothing is conditional. "Ortağım onaylarsa" / "will approve" /
// "ortağıma soracağım" are not this: there the decision is still open.
const APPROVED_BY_OTHER_FOLDED_RE = /(?:ortag(?:im|imiz)|ekibim(?:iz)?|esim|patronum|yoneticim|mudurum|yonetim\s+kurulu(?:muz)?|(?:my|our)\s+(?:business\s+)?(?:partner|co-?founder|team|boss|manager|cfo|ceo|wife|husband|board))\s+(?:de\s+|da\s+|also\s+|has\s+|have\s+|already\s+|too\s+|just\s+)*(?:onayladi|kabul\s+etti|tamam\s+dedi|olur\s+dedi|onay\s+verdi|evet\s+dedi|uygun\s+buldu|approved|agreed|said\s+yes|signed\s+off|is\s+(?:fine|ok|okay|on\s+board)(?:\s+with\s+(?:it|this|that))?|gave\s+(?:the\s+|(?:his|her|their)\s+)?(?:ok|okay|go-?ahead|approval))(?![a-z])(?:\s+(?:too|as\s+well))?/gu;
const withoutGivenApproval = text => fold(text).replace(APPROVED_BY_OTHER_FOLDED_RE, ' ');
// "…uçak ve otel masrafına değer mi emin değilim", "I am not sure it is worth the cost": a doubt about the value. It is
// the sandbox customer's standard travel objection and wants an answer; nothing is put off. (Live 29.11: with the model
// silent this line was read as "later" and the call was closed with a goodbye, eleven distinct wordings.)
const WORTH_DOUBT_FOLDED_RE = /(?:deger\s+mi|degip\s+degmeyecegin\w*|degecegin\w*|degmez\s+mi|karsiligini\s+ver\w*(?:\s+mi)?)[^.!?]{0,40}?(?:emin\s+degilim|emin\s+olamiyorum|bilmiyorum|bilemiyorum)|(?:not\s+sure|unsure|do(?:n't|\s+not)\s+know)\s+(?:(?:if|whether|that)\s+)?[^.!?]{0,60}?(?:worth|pays?\s+off|value\s+for)/gu;
const deferralIn = text => DEFER_RE.test(withoutGivenApproval(text).replace(WORTH_DOUBT_FOLDED_RE, ' '));
// The decision is put off (not declined): the lead stays open with a follow-up. Shared by the agent's intent reader and the
// Minion signal reader (s_defers vs s_no), so both read the same lines the same way.
const deferralNotDecline = text => deferralIn(text) && !declineIn(text);

// Side remarks next to a purchase answer: a clause only about the contact channel ("Aramaya gerek yok", "WhatsApp’tan devam
// edelim", "no need to call, e-mail is fine"), thanks / goodbye, or invoice logistics. Such a clause does not make a clear
// yes conditional: a condition is about the PURCHASE (price, terms, someone else's approval, when to decide). A clause that
// carries a condition word, a purchase term, a deferral or a hesitation is never a side remark.
const SIDE_TOPIC_RE = new RegExp(W([
  "whatsapp\\w*|e-?posta\\w*|e-?mail\\w*|mail\\w*|arama\\w*|aramak|arayin\\w*|ara(?:mayin|masaniz)\\w*|telefon\\w*|mesaj\\w*|sms|call\\w*|phone\\w*|text(?:ing)?|message\\w*|buradan|bu\\s+kanaldan|here|this\\s+(?:chat|thread|channel)",
  "tesekkur\\w*|sag\\s*ol\\w*|thanks?|thank\\s+you|iyi\\s+gunler\\w*|gorusuruz|have\\s+a\\s+(?:nice|good)\\s+day|bye",
  "fatura\\w*|invoice\\w*|receipt\\w*|makbuz\\w*",
  // A request to write something down ("bunu da not eder misiniz?", "please note that I want to meet other founders").
  "not\\s+(?:eder|alir|edebilir|alabilir)\\s*mi\\w*|not\\s+(?:edin|alin)\\w*|kaydeder\\s*mi\\w*|please\\s+note|(?:could|can)\\s+you\\s+note|make\\s+a\\s+note",
].join('|')), 'u');
const SIDE_BLOCK_RE = new RegExp(W([
  "if|unless|but|only|provided|as\\s+long\\s+as|so\\s+long\\s+as|once|eger|sayet|ama|ancak|fakat|yeter\\s+ki|sartiyla|kosuluyla|(?:su|tek|bir)\\s+(?:sart|kosul)(?:la|im|um)?|sartim|kosulum|condition|varsa|olursa|ise",
  "fiyat\\w*|ucret\\w*|tutar\\w*|price\\w*|fee\\w*|cost\\w*|indirim\\w*|discount\\w*|kampanya\\w*|campaign\\w*|kod\\w*|code\\w*|teklif\\w*|quote\\w*|offer\\w*|iade\\w*|refund\\w*|iptal\\w*|cancel\\w*|odeme\\w*|pay\\w*|dahil|includ\\w*|vergi\\w*|tax\\w*|kdv|onay\\w*|approv\\w*|garanti\\w*|guarant\\w*|butce\\w*|budget\\w*|karar\\w*|decid\\w*|ortag\\w*|partner\\w*|co-?founder\\w*|ekibim\\w*|(?:my|our)\\s+team\\w*|boss|patron\\w*|yonetici\\w*|manager",
].join('|')), 'u');
const CONDITIONAL_SUFFIX_RE = /[a-z]{2,}(?:rs|ys|ys)[ae](?:niz|m|k|n|lar)?(?![a-z])/u;
// Where the order confirmation should go ("onayı e-postama gönderin", "Onayı e-postayla gönderir misiniz?", "send the
// confirmation to my email"): a channel, a send verb and the confirmation itself. The word "onay" / "confirmation" in such a
// clause names the message to send, not someone's approval the purchase waits for.
const DELIVERY_CHANNEL_RE = new RegExp(W('whatsapp\\w*|e-?posta\\w*|e-?mail\\w*|mail\\w*|sms|mesaj\\w*'), 'u');
const DELIVERY_VERB_RE = new RegExp(W('gonder\\w*|yolla\\w*|ilet\\w*|yaz\\w*|send\\w*|forward\\w*|email\\s+me|mail\\s+me'), 'u');
const CONFIRMATION_WORD_RE = new RegExp(W('onay\\w*|teyit\\w*|confirmation\\w*|receipt\\w*'), 'gu');
function isSideRemark(clause) {
  let f = fold(clause);
  if (DELIVERY_CHANNEL_RE.test(f) && DELIVERY_VERB_RE.test(f)) f = f.replace(CONFIRMATION_WORD_RE, ' ');
  return SIDE_TOPIC_RE.test(f) && !SIDE_BLOCK_RE.test(f) && !CONDITIONAL_SUFFIX_RE.test(f) && !DEFER_RE.test(f) && !HESITATE_RE.test(f);
}
// A reference to the terms already presented ("bu fiyata ve bu koşullarla", "bu şartlarda", "söylediğiniz şartlarla", "koşulları kabul
// ediyorum", "on these terms") accepts them; it is not a condition of the customer's own. A condition of their own keeps its
// own words ("şu şartla", "koşuluyla", "şartıyla", "if", "ama", …) and stays conditional.
const PRESENTED_TERMS_RE = /(?<!\p{L})(?:(?:bu|[sş]u|ayn[ıi]|t[uü]m|b[uü]t[uü]n|s[oö]yledi[gğ]iniz|belirtti[gğ]iniz|sundu[gğ]unuz|payla[sş]t[ıi][gğ][ıi]n[ıi]z|a[cç][ıi]klad[ıi][gğ][ıi]n[ıi]z|yazd[ıi][gğ][ıi]n[ıi]z|teklifteki|teklifinizdeki|mevcut)\s+(?:(?:fiyat|tutar|[üu]cret)(?:[ıi]|a|la)?\s+ve\s+(?:bu\s+)?)?(?:ko[sş]ul|[sş]art)lar(?:la|da|[ıi]|[ıi]n[ıi]|a)?(?!\s+(?:de[gğ]il|olmaz|alma|isteme))|(?:ko[sş]ul|[sş]art)\p{L}*\s+(?:kabul|onayl)\p{L}*(?:\s+ed\p{L}*)?|(?:on|with|under)\s+(?:these|those|the\s+(?:same|stated|quoted|presented))\s+(?:terms|conditions))(?!\p{L})/giu;
// The text without its side-remark clauses (clauses split at sentence ends, commas and semicolons) and without references
// to the presented terms. Used only to judge whether a yes carries a purchase condition; the whole text is still read for
// stops, deferrals and the yes itself.
function withoutSideRemarks(text) {
  const parts = String(text || '').split(/(?<=[.!?;,])\s+|\n+/u);
  const kept = parts.filter(p => !isSideRemark(p.replace(/[.!?;,]+$/u, '')));
  return kept.join(' ').replace(PRESENTED_TERMS_RE, ' ').replace(/\s{2,}/g, ' ').trim();
}
const hesitationIn = text => HESITATE_RE.test(fold(text)) || deferralIn(text);
const strongYes = text => STRONG_YES_RE.test(fold(text));
// The amount a yes is said FOR ("199 dolara alıyorum", "231,20 dolarlık fiyattan", "231.20 USD’ye", "for $199", "at 199 USD").
// A budget ("bütçem 300 dolar") is not one. A yes for an amount that is not the presented quote's total is a yes to other
// terms: nothing is booked on it, the server's terms are presented again.
const AMOUNT_FOR_RE = /(\d{1,5}(?:[.,]\d{1,2})?)\s*(?:\$|usd|dolar|dollars?)(?:'|’)?(?:a|e|ya|ye|dan|den|tan|ten|lik|lık|luk|lük)(?![a-z])|(\d{1,5}(?:[.,]\d{1,2})?)\s*(?:dolara|dolardan|dolarlik)|(?:for|at)\s+(?:\$\s*(\d{1,5}(?:[.,]\d{1,2})?)|(\d{1,5}(?:[.,]\d{1,2})?)\s*(?:\$|usd|dollars?))/gu;
function yesAmounts(text) {
  const t = fold(text).replace(/ı/g, 'i');
  return [...t.matchAll(AMOUNT_FOR_RE)].map(m => Number(String(m[1] ?? m[2] ?? m[3] ?? m[4]).replace(',', '.'))).filter(Number.isFinite);
}
function yesForOtherAmount(text, quote) {
  const fin = typeof quote?.final_price_usd === 'number' ? quote.final_price_usd : typeof quote?.total_usd === 'number' ? quote.total_usd : null;
  const named = yesAmounts(text);
  if (fin === null || !named.length) return false;
  return !named.some(v => Math.abs(v - fin) < 0.01);
}
function cancelRequestIn(text) {
  return fold(text).split(/(?<=[.!?;])\s+|\n+/u).some(sent => CANCEL_ACT_RE.test(sent) && !QUESTION_SENT_RE.test(sent)
    && !CONDITION_SENT_RE.test(sent) && !NEGATED_CANCEL_RE.test(sent));
}
const cancelTopicIn = text => CANCEL_TOPIC_RE.test(fold(text));
function orderTopics(text) {
  const t = fold(text);
  return Object.entries(ORDER_TOPIC).filter(([, re]) => re.test(t)).map(([k]) => k);
}

// A model draft that claims an order or a held seat the server does not have (the agent's own code lines never go here).
const CONFIRM_CLAIM_RE = /\b(?:order|booking|purchase|ticket|seat)s?\b[^.?!]{0,30}\b(?:is|was|has been|are)\s+(?:now\s+)?(?:confirmed|complete|booked)|(?:you(?:'re| are) (?:all )?booked)|siparişiniz[^.?!]{0,20}(?:onaylandı|tamamlandı|oluşturuldu)|rezervasyonunuz[^.?!]{0,20}onaylandı|biletiniz[^.?!]{0,20}(?:onaylandı|hazır|alındı)/iu;
const HELD_CLAIM_RE = /held your seat|seat (?:stays |is |has been )?(?:held|reserved)|reserved (?:a |your )?seat|yerinizi[^.?!]{0,40}ayırdım|yeriniz[^.?!]{0,30}ayrılmış|yer ayırdım|rezerve ettim/iu;
const ACTIVE_ORDER = new Set(['confirmed_mock', 'confirmed', 'pending_approval', 'pending', 'paid', 'completed', 'booked']);
const orderState = o => String(o?.state || o?.status || '').toLowerCase();
const isActiveOrder = o => !!o && ACTIVE_ORDER.has(orderState(o));
const isPendingOrder = o => /pending/.test(orderState(o));
function falseClaim(text, { order = null, holdActive = false } = {}) {
  const s = String(text || '');
  if (CONFIRM_CLAIM_RE.test(s) && !(isActiveOrder(order) && !isPendingOrder(order))) return 'claims a confirmed order or booking that does not exist: say only what the server state is';
  if (HELD_CLAIM_RE.test(s) && !holdActive && !isActiveOrder(order)) return 'claims a held seat while no hold exists';
  return null;
}

// Transient server refusals (rejected at the door or overloaded): safe to retry a keyed write.
function isTransient(err) {
  if (!err || err.isConsentBlock) return false;
  return err.status === 429 || err.status === 503 || err.status === 502 || err.status === 504 || err.status === 500
    || ['TEAM_BUSY', 'RATE_LIMITED', 'TEMPORARILY_OVERLOADED'].includes(err.code);
}

// ---------------------------------------------------------------- refund rule from the policies (percent only, never an amount)
function refundRule(knowledge, nowMs) {
  const raw = String(knowledge?.policies?.refund_demo || knowledge?.policies?.refund || '');
  const m = /(\d+)\s*\+?\s*days?\s*:\s*(\d+)\s*%/i.exec(raw);
  const ev = knowledge?.event || {};
  const start = String(ev.dates || ev.start_date || '').split('/')[0];
  const startMs = /^\d{4}-\d{2}-\d{2}$/.test(start) ? Date.parse(`${start}T00:00:00+03:00`) : NaN;
  if (!m || Number.isNaN(startMs)) return null;
  const days = Number(m[1]), pct = Number(m[2]);
  const left = (startMs - nowMs) / 86400000;
  return { days, pct, applies: left > days };
}

// ---------------------------------------------------------------- texts (code-rendered)
const TEXT = {
  en: {
    orderLine: (o, terms) => (isPendingOrder(o)
      ? `Your order ${o.order_id}${terms ? ` (${terms})` : ''} is waiting for organizer approval; it is not confirmed yet.`
      : `Your order ${o.order_id}${terms ? ` (${terms})` : ''} is confirmed; no payment has been taken.`),
    already: 'You already have an order with us, so there is nothing more to book.',
    noChange: 'I cannot change a placed order or add tickets to it; there is one order per person.',
    noDiscount: 'No further discount can be applied to this order: campaign codes cannot be combined and each one is used once per person.',
    cancelled: o => `Your ticket has been cancelled (${o.order_id}); no payment had been taken for it.`,
    refund: r => (r.applies ? `Refund rule: cancelling more than ${r.days} days before the event gives a ${r.pct} percent refund.` : `With ${r.days} days or fewer left before the event, no refund applies to this cancellation.`),
    cancelAsk: o => `Should I cancel your ticket (${o.order_id})? Please reply "yes, cancel it" to confirm; until then nothing changes.`,
    cancelKept: o => `Your ticket (${o.order_id}) stays as it is; nothing was cancelled.`,
    cancelHow: 'If you want to cancel, write to me and I will ask you to confirm it once.',
    cancelLater: 'I have your cancellation request; I will complete it and confirm it to you in writing.',
    notPlaced: 'I have not placed the order; I will follow up in writing so you can confirm when you are ready.',
    busy: 'The booking system is busy right now and your order has not been created yet; I will come back to you in writing shortly.',
    shortage: (tier, n, req) => (n > 0 ? `Only ${n} ${n === 1 ? 'seat is' : 'seats are'} left for the ${tier}, so I cannot reserve ${req}. Would you like an offer for ${n} ${n === 1 ? 'ticket' : 'tickets'}?` : `The ${tier} is sold out right now.`),
    soldOut: tier => `The ${tier} is sold out right now; I will let you know if a seat opens up.`,
    cutOff: line => `Our call was cut off before I could answer your last question: ${line}`,
  },
  tr: {
    orderLine: (o, terms) => (isPendingOrder(o)
      ? `Siparişiniz organizatör onayı bekliyor${terms ? ` (${terms})` : ''}; sipariş ${o.order_id} henüz kesinleşmedi.`
      : `Siparişiniz mevcut ve onaylandı${terms ? ` (${terms})` : ''}; sipariş ${o.order_id}, şu an ödeme alınmıyor.`),
    already: 'Zaten bir siparişiniz var, yeni bir işlem gerekmiyor.',
    noChange: 'Verilmiş bir siparişi değiştiremiyor ve ona bilet ekleyemiyorum; kişi başına tek sipariş oluşturuluyor.',
    noDiscount: 'Bu siparişe ek indirim uygulanamaz: kampanya kodları birleştirilemez ve her biri kişi başına bir kez kullanılır.',
    cancelled: o => `Biletiniz iptal edildi (${o.order_id}); bunun için sizden ödeme alınmamıştı.`,
    refund: r => (r.applies ? `İade kuralı: etkinliğe ${r.days} günden fazla varken yapılan iptallerde yüzde ${r.pct} iade uygulanır.` : `Etkinliğe ${r.days} gün veya daha az kaldığı için bu iptalde iade uygulanmaz.`),
    cancelAsk: o => `Biletinizi (${o.order_id}) iptal etmemi istediğinizi teyit eder misiniz? Onay için "evet, iptal edin" yazmanız yeterli; o zamana kadar hiçbir şey değişmez.`,
    cancelKept: o => `Biletiniz (${o.order_id}) olduğu gibi duruyor; hiçbir şey iptal edilmedi.`,
    cancelHow: 'İptal etmek isterseniz bana yazmanız yeterli; bir kez onayınızı isteyeceğim.',
    cancelLater: 'İptal talebinizi aldım; işlemi tamamlayıp size yazılı olarak teyit edeceğim.',
    notPlaced: 'Siparişi oluşturmadım; hazır olduğunuzda onaylayabilmeniz için size yazılı olarak döneceğim.',
    busy: 'Rezervasyon sistemi şu an yoğun ve siparişiniz henüz oluşmadı; kısa süre içinde size yazılı olarak döneceğim.',
    shortage: (tier, n, req) => (n > 0 ? `${tier} için şu an yalnızca ${n} yer kaldı, bu yüzden ${req} bilet ayıramıyorum. ${n} bilet için teklif ister misiniz?` : `${tier} şu an tükendi.`),
    soldOut: tier => `${tier} şu an tükendi; yer açılırsa size haber vereceğim.`,
    cutOff: line => `Görüşmemiz son sorunuzu cevaplayamadan kesildi: ${line}`,
  },
};
const text = lang => TEXT[lang === 'tr' ? 'tr' : 'en'];

// What an order is for, without its amount (the order is placed; nothing about it is offered or priced again).
function orderTerms(o, tierName, lang) {
  if (!o) return '';
  const n = o.quantity ?? 1;
  return lang === 'tr' ? `${tierName}, ${n} bilet${o.campaign_code ? `, ${o.campaign_code} koduyla` : ''}`
    : `${tierName}, ${n} ${n === 1 ? 'ticket' : 'tickets'}${o.campaign_code ? `, code ${o.campaign_code}` : ''}`;
}

// ---------------------------------------------------------------- server reads and writes
function createBookingOps({ client, step }) {
  const has = name => typeof client?.[name] === 'function';

  async function releaseHold(mem, hold, why) {
    if (!hold?.hold_id || !has('releaseHold')) return false;
    try {
      await client.releaseHold(hold.hold_id, { scope: `release:${hold.hold_id}` });
      step(mem, 'hold_released', { hold_id: hold.hold_id, why });
      mem.holdsReleased = (mem.holdsReleased || 0) + 1; // the next hold of the same quote gets its own key (agent.js, bookInner)
      return true;
    } catch (err) {
      step(mem, 'hold_release_error', { hold_id: hold.hold_id, code: err.code ?? null, why });
      return false;
    }
  }

  // Newest-first lead timeline (quotes, holds, orders, messages, calls). null when unavailable.
  async function timeline(mem, limit = 100) {
    if (!has('leadTimeline')) return null;
    try { return (await client.leadTimeline(mem.leadId, { order: 'desc', limit }))?.data || []; } catch (err) { step(mem, 'timeline_error', { code: err.code ?? null }); return null; }
  }

  // Active holds of this lead on another quote (left by an earlier run or an earlier round): released before a new hold,
  // so the lead never has two live holds. Also returns the customer's unseen written messages since `sinceMs`.
  async function preHoldScan(mem, quoteId, sinceMs) {
    const items = await timeline(mem);
    if (!items) return { fresh: [] };
    for (const it of items) {
      const h = it.kind === 'hold' ? it.data || {} : null;
      if (!h || String(h.state || '').toLowerCase() !== 'active' || h.quote_id === quoteId) continue;
      if (h.expires_at && Date.parse(h.expires_at) <= sinceMs) continue;
      await releaseHold(mem, { hold_id: h.hold_id || it.id }, 'stray_hold_before_new_hold');
    }
    const fresh = items.filter(it => it.kind === 'message' && it.data && String(it.data.direction || '') === 'inbound'
      && !mem.seenMessages.has(it.data.message_id || it.id) && Date.parse(it.data.created_at || it.at || '') >= sinceMs)
      .map(it => it.data).reverse();
    return { fresh };
  }

  // Whether an inbound message already got a reply from us (a previous process, before a restart).
  async function alreadyAnswered(mem, messageId, channel) {
    if (!messageId || !has('messages') || !['whatsapp', 'email'].includes(channel)) return false;
    try {
      const res = await client.messages({ lead_id: mem.leadId, channel, limit: 200 });
      return (res?.data || []).some(m => m.direction === 'outbound' && m.in_reply_to === messageId);
    } catch (err) { step(mem, 'dedup_read_error', { code: err.code ?? null }); return mem.retryingMessages?.has(messageId) ? null : false; }
  }
  // null = could not be checked. Only returned for a message whose earlier attempt failed during an outage (the reply may
  // have reached the server without our seeing it): the caller then waits instead of answering, never risks a second reply.

  // The newest open quote of this lead whose final price we already stated to the customer (an earlier run's offer).
  async function presentedOpenQuote(mem, nowMs, fmt) {
    const items = await timeline(mem);
    if (!items) return null;
    const said = items.filter(it => (it.kind === 'message' && it.data?.direction === 'outbound') || it.kind === 'call');
    for (const it of items) {
      if (it.kind !== 'quote' || !it.data) continue;
      const q = it.data;
      const st = String(q.state || '').toLowerCase();
      if (!['offered', 'held', 'open', 'active'].includes(st)) continue;
      if (q.expires_at && Date.parse(q.expires_at) <= nowMs) continue;
      const price = fmt(q.final_price_usd);
      if (!price) continue;
      const at = Date.parse(q.created_at || it.at || '');
      const texts = said.filter(s => Date.parse(s.data?.created_at || s.at || '') >= at)
        .flatMap(s => (s.kind === 'call' ? (s.data.turns || []).filter(t => t.speaker === 'agent').map(t => t.text) : [s.data.text]));
      const re = new RegExp(`(?<![\\d.,])${price.replace('.', '[.,]')}(?![\\d])`);
      if (texts.some(t => re.test(String(t || '')))) return q;
      return null; // only the newest open quote counts
    }
    return null;
  }

  // An active voice session of this lead that a dead process left behind: its id and the customer line it waits on.
  async function orphanSession(mem, err) {
    if (!has('simulation')) return null;
    let id = err?.details?.simulation_id || null;
    try {
      if (!id && has('simulations')) id = ((await client.simulations({ lead_id: mem.leadId }))?.data || []).find(s => s.state === 'in_progress')?.simulation_id || null;
      if (!id) return null;
      const s = await client.simulation(id);
      if (!s || (s.lead_id && s.lead_id !== mem.leadId) || String(s.state || '') !== 'in_progress') return null;
      return s;
    } catch (e) { step(mem, 'orphan_read_error', { code: e.code ?? null }); return null; }
  }

  async function cancelOrder(mem, order) {
    if (!has('cancelOrder')) return null;
    return client.cancelOrder(order.order_id, { scope: `cancel:${mem.leadId}:${order.order_id}` });
  }

  return { releaseHold, preHoldScan, alreadyAnswered, presentedOpenQuote, orphanSession, cancelOrder };
}

module.exports = { yesAmounts, yesForOtherAmount, fold, deferralIn, declineIn, deferralNotDecline, withoutSideRemarks, isSideRemark, hesitationIn, strongYes, cancelRequestIn, cancelTopicIn, orderTopics, falseClaim, isActiveOrder, isPendingOrder,
  isTransient, refundRule, text, orderTerms, createBookingOps };
