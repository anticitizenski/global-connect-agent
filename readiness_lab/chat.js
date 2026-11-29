/* Chat agent: you play the customer, the built agent answers. The same decision engine as the simulation (readiness
 * score, certainty bound, optimal stopping, negotiation branches, guards); free text is understood with transparent
 * keyword rules in Russian, Turkish and English. After every message the agent thinks three times:
 * what I understood → what it changes → what I do now and why. Finished chats feed the experience memory (RLX).
 * Offline: no LLM, no network. Browser global RLC, Node require. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.RLC = factory(root.RL);
})(typeof self !== 'undefined' ? self : this, function (RL) {
'use strict';
const RLP = RL.RLP, OBJ = RLP.OBJ;
const pc = x => Math.round(x * 100) + '%';

/* ---------------- what the agent says (RU / EN / TR) ---------------- */
const Q = {
  role: ['Чем вы сейчас занимаетесь: свой стартап, инвестиции, работа в экосистеме или учёба?', 'What do you do now: your own startup, investing, ecosystem work or studies?', 'Şu an hangi roldesiniz: kurucu, yatırımcı, ekosistem ya da öğrenci?'],
  dates: ['Сможете быть в Стамбуле 15–16 мая 2027?', 'Could you be in Istanbul on 15–16 May 2027?', '15–16 Mayıs’ta İstanbul’da olabilir misiniz?'],
  budget: ['Какой бюджет на такое событие вы для себя закладываете?', 'What budget do you usually set for an event like this?', 'Böyle bir etkinlik için nasıl bir bütçe düşünüyorsunuz?'],
  timing: ['Когда вы обычно решаете про такие поездки: сразу, за пару недель или в последний момент?', 'When do you usually decide on trips like this: right away, a few weeks ahead or last minute?', 'Bu tür kararları genelde ne zaman verirsiniz?'],
  team: ['Поедете один или с командой? Сколько человек?', 'Coming alone or with your team? How many people?', 'Ekibinizden kaç kişi gelmek ister?'],
  authority: ['Решение принимаете сами или вместе с партнёром?', 'Do you decide yourself or together with a partner?', 'Kararı tek başınıza mı veriyorsunuz?'],
  motive: ['Что для вас главное в таком событии?', 'What matters most to you at an event like this?', 'Etkinlikten en çok ne bekliyorsunuz?'],
};
const ANS = {
  international_travel_cost: ['Перелёт и отель в билет не входят. Билет даёт Main Stage, Founder Sessions и зоны нетворкинга на два дня.', 'Flights and hotel are not included. The ticket covers Main Stage, Founder Sessions and networking areas for two days.'],
  speakers_unconfirmed: ['Список спикеров ещё не объявлен, но темы программы уже известны.', 'The speaker list is not announced yet; the programme themes are set.'],
  discount_eligibility: ['На Founder Pass действует код EARLY20: минус 20%.', 'The EARLY20 code gives 20% off the Founder Pass.'],
  wants_refund_policy: ['Если до события больше 30 дней, возвращаем 80%. Позже возврата нет.', 'More than 30 days before the event we refund 80%; later there is no refund.'],
  investor_access_not_guaranteed: ['Matchmaking — это заявка: пары подбирает организатор, встречу обещать не могу.', 'Matchmaking is an application: the organizer makes the matches, I cannot promise a meeting.'],
  schedule_conflict: ['Даты окончательные: 15–16 мая 2027, Стамбул.', 'The dates are final: 15–16 May 2027, Istanbul.'],
  wants_email_details: ['Пришлю подробности на почту.', 'I will send the details by email.'],
  networking_relevance: ['Темы: AI и технологии, кросс-бордер, Startup Showcase. Могу подсказать сессии под вашу отрасль.', 'Themes: AI and technology, cross-border, Startup Showcase. I can suggest sessions for your field.'],
  language_preference: ['Программа идёт на турецком и английском.', 'The programme runs in Turkish and English.'],
  need_company_invoice: ['Заказ можно оформить на компанию.', 'The order can be issued to your company.'],
  ticket_price: ['Цену назову только из официального предложения: давайте подберу правильный билет.', 'I will quote only the official price: let me find the right ticket first.'],
  agenda_uncertainty: ['Главные темы: Founder & Investor Networking, AI, Cross-Border, Startup Showcase.', 'Main themes: Founder & Investor Networking, AI, Cross-Border, Startup Showcase.'],
  limited_time: ['Коротко: 15–16 мая, Стамбул, билет под вашу роль.', 'Briefly: 15–16 May, Istanbul, a ticket for your role.'],
  follow_up_after_whatsapp: ['Хорошо, продолжим в WhatsApp.', 'Sure, let us continue on WhatsApp.'],
};
const NURT = {
  investors: ['Подача на matchmaking открыта: оставьте профиль, пары подбирает организатор.', 'Matchmaking applications are open: leave your profile, the organizer makes the matches.'],
  networking: ['Половина участников — турецкие фаундеры из США и Европы, нетворкинг-зоны открыты оба дня.', 'Half of the attendees are Turkish founders from the US and Europe; networking areas are open both days.'],
  learning: ['Темы программы: AI и технологии, выход на зарубежные рынки.', 'Programme themes: AI and technology, cross-border growth.'],
  homecoming: ['15–16 мая — пятница и суббота: удобно совместить с выходными у семьи.', '15–16 May is Friday and Saturday: easy to combine with a family weekend.'],
  showcase: ['На Startup Showcase можно показать свой продукт.', 'You can show your product at the Startup Showcase.'],
  hiring: ['На событии будет много людей из экосистемы — удобно искать в команду.', 'Many ecosystem people attend — a good place to hire.'],
  generic: ['Коротко о событии: 15–16 мая 2027, Стамбул; Main Stage, Founder Sessions, Startup Showcase.', 'In short: 15–16 May 2027, Istanbul; Main Stage, Founder Sessions, Startup Showcase.'],
};
const L = (arr, lang) => lang === 'en' ? arr[1] : lang === 'tr' && arr[2] ? arr[2] : arr[0];
function T(lang, key, v) {
  v = v || {};
  const ru = {
    greet: 'Здравствуйте! Я из команды Global Connect 2027 — встреча турецких фаундеров и инвесторов в Стамбуле, 15–16 мая.',
    offer: `Предлагаю ${v.name}: ${v.unit} $${v.qty > 1 ? ` × ${v.qty} = ${v.total} $` : ''}${v.campaign ? ` (с кодом ${v.campaign})` : ''}. Если подходит, держу место 15 минут и оформляю. Оформляем?`,
    counter: `Могу так: ${v.name} с ${v.campaign} — ${v.unit} $${v.qty > 1 ? ` × ${v.qty} = ${v.total} $` : ''}. Оформляем?`,
    firm: `Это официальная цена: ${v.unit} $. В неё входят Founder Sessions, Startup Showcase и заявка на matchmaking.`,
    group: `Для команды: ${v.name} ${v.unit} $ × ${v.qty} = ${v.total} $. Оформляем на всех?`,
    partner: `Отправлю короткую сводку для партнёра: ${v.name}, ${v.unit} $, 15–16 мая, Стамбул; перелёт и отель не входят. Вернусь к вам послезавтра.`,
    think: `Конечно, без спешки. Напомню в день ${v.day}.`,
    reminder: `Напоминаю: предложение в силе — ${v.name}, ${v.unit} $${v.qty > 1 ? ` × ${v.qty}` : ''}. Решение за вами.`,
    won: `Отлично! Место удержано, заказ ${v.id} ${v.approval ? 'отправлен на проверку статуса' : 'подтверждён'}: ${v.total} $.`,
    lost: 'Понял, спасибо за честный ответ. Больше не беспокою с продажей.',
    optout: 'Понял, больше не пишу и не звоню. Хорошего дня!',
    soldout: 'Этот билет закончился: перепроверил остаток.', closed: 'Разговор завершён. Начните новый, чтобы попробовать ещё раз.',
    noConsent: 'Вы просили не писать: я не отвечаю на продажу.', ack: 'Понял.',
  };
  const en = {
    greet: 'Hi! I am with Global Connect 2027 — a gathering of Turkish founders and investors in Istanbul, 15–16 May.',
    offer: `I can offer ${v.name}: $${v.unit}${v.qty > 1 ? ` × ${v.qty} = $${v.total}` : ''}${v.campaign ? ` (code ${v.campaign})` : ''}. If it works, I hold the seat for 15 minutes and place the order. Shall I?`,
    counter: `Here is what I can do: ${v.name} with ${v.campaign} — $${v.unit}${v.qty > 1 ? ` × ${v.qty} = $${v.total}` : ''}. Shall I place it?`,
    firm: `This is the official price: $${v.unit}. It includes Founder Sessions, Startup Showcase and the matchmaking application.`,
    group: `For the team: ${v.name} $${v.unit} × ${v.qty} = $${v.total}. Shall I book everyone?`,
    partner: `I will send a short summary for your partner: ${v.name}, $${v.unit}, 15–16 May, Istanbul; flights and hotel not included. I will check back in two days.`,
    think: `Of course, no rush. I will remind you on day ${v.day}.`,
    reminder: `A reminder: the offer stands — ${v.name}, $${v.unit}${v.qty > 1 ? ` × ${v.qty}` : ''}. Your call.`,
    won: `Great! Seat held, order ${v.id} ${v.approval ? 'sent for status approval' : 'confirmed'}: $${v.total}.`,
    lost: 'Understood, thank you for the honest answer. I will not push.',
    optout: 'Understood, I will not contact you again. Have a good day!',
    soldout: 'This ticket is sold out: I re-checked the stock.', closed: 'The conversation is over. Start a new one to try again.',
    noConsent: 'You asked me not to write: no sales messages.', ack: 'Got it.',
  };
  return (lang === 'en' ? en : ru)[key];
}

/* ---------------- understanding free text (transparent rules) ---------------- */
function detectLang(s) { if (/[а-яё]/i.test(s)) return 'ru'; if (/[ğşıİ]|\b(merhaba|evet|hayır|bilet|fiyat|teşekkür|tamam|indirim|kişi)\b/i.test(s)) return 'tr'; return 'en'; }
const RX = {
  optout: /(не пиши|не звони|отпиш|хватит пис|больше не (пиш|звон)|отстаньте|unsubscribe|stop (text|call|messag|writ)|don'?t (contact|message|call|write)|iletişime geçmeyin|yazmayın|aramayın)/,
  no: /(^|\s)(нет|неа|не интересно|не интересует|не надо|не буду|не будем|давайте не|давай не|откажусь|не подходит|не актуально|hayır|istemiyorum|ilgilenmiyorum|no thanks|not interested|no,? thank|^no\b|\bnah\b|not for me)/,
  yes: /(беру|покупаю|оформля|давайте|давай|согласен|согласна|по рукам|го\b|^\s*да\s*[.!]*\s*$|^\s*да[,!.]|\bevet\b|alalım|alıyorum|tamam,? alalım|^\s*yes\b|i'?ll take|let'?s do it|\bdeal\b|book it|sounds good,? let)/,
  think: /(подумаю|надо подумать|подумать|не сейчас|позже|вернусь|düşüneceğim|düşünmem lazım|\bsonra\b|later|let me think|think about it|not now)/,
  partner: /((партн|сооснов|кофаунд|жен|муж|руковод|начальн|ortağ|patron|partner|co-?founder|boss|manager|wife|husband).{0,25}(спрош|посовет|обсуд|соглас|sor|danış|ask|check|discuss))|((спрош|посовет|обсуд|sor|danış|ask|check|discuss).{0,25}(партн|сооснов|кофаунд|жен|муж|руковод|ortağ|partner|co-?founder|boss|manager|wife|husband))/,
  cheaper: /(скидк|дешевле|подешевле|дорого|дороговато|дорогова|не потяну|многовато|indirim|pahalı|ucuz|yüksek|discount|cheaper|expensive|too much|lower (the )?price)/,
  cheap: /(интересно|звучит (хорошо|интересно|круто)|круто|прикольно|класс|kulağa hoş|ilginç|güzel|sounds (good|great|interesting)|\bcool\b|\bnice\b|interesting)/,
  resolvedOk: /(понятно|ясно|спасибо|убедил|это помогл|логично|хорошо,? понял|ок,? понял|işime yaradı|anladım|teşekkür|that helps|makes sense|got it|thanks|fair enough)/,
};
const ROLE = [['founder', /(фаундер|основател|сооснователь|свой стартап|мой стартап|стартап|kurucu|girişim|founder|my startup|ceo)/], ['investor', /(инвест|ангел|фонд|венчур|\bvc\b|yatırımcı|melek|investor|angel|\bfund\b|\blp\b)/], ['student', /(студент|учусь|магистр|бакалавр|phd|аспирант|öğrenci|student|university)/], ['operator', /(акселератор|корпорац|консульт|экосистем|комьюнити|hızlandırıcı|ekosistem|accelerator|corporate|consultant|community|operator)/]];
const MOT = [['investors', /(инвестор|деньги поднять|привлечь|раунд|yatırımcı|investor|fundrais|raise)/], ['networking', /(нетворк|знакомств|связи|networking|tanış|connections|meet people)/], ['learning', /(учить|узнать|знани|тренд|öğren|learn|trends)/], ['homecoming', /(семь|родн|домой|маму|ailem|family|home)/], ['showcase', /(показать|продукт|демо|стенд|göster|showcase|demo|present)/], ['hiring', /(найм|нанять|людей в команду|ищу (людей|разработ)|işe al|hiring|hire)/]];
const OBJR = [
  ['international_travel_cost', /((дорог|стоит|цена|pahalı|expensive|cost).{0,25}(перел|лететь|самол|билет на самол|отел|жить|дорог[аи] в|uçak|otel|flight|hotel|travel))|((перел|лететь|самол|отел|uçak|otel|flight|hotel|travel).{0,25}(дорог|pahalı|expensive|cost|стоит))/],
  ['speakers_unconfirmed', /(спикер|кто выступ|konuşmacı|speaker)/],
  ['discount_eligibility', /(есть ли скидк|скидк[аи]? (есть|будет)|какие скидки|indirim var|kampanya|any discount|is there a discount|promo)/],
  ['wants_refund_policy', /(возврат|вернуть деньги|не смогу приехать|iade|refund|cancel)/],
  ['investor_access_not_guaranteed', /(гарант|точно (будет|встреч)|обещаете|kesin mi|garanti|guarantee|promise)/],
  ['schedule_conflict', /(даты (точн|окончат)|другие планы|может быть занят|совпадает с|tarihler kesin|schedule|conflict)/],
  ['wants_email_details', /(на почту|по почте|по email|e-?mail|e-posta|mail ile)/],
  ['networking_relevance', /(моей (отрасл|сфер|нише)|подходит ли (нетворк|мне)|sektörüme|relevant for my)/],
  ['language_preference', /(по-английски|на английском|английск|ingilizce|in english|english ok)/],
  ['need_company_invoice', /(счёт на компан|счет на компан|инвойс|на юрлицо|fatura|invoice)/],
  ['ticket_price', /(билет дорог|дорого|дороговато|pahalı|too expensive|price is high|expensive)/],
  ['agenda_uncertainty', /(программ|расписан|что будет|agenda|program|schedule of)/],
  ['limited_time', /(мало времени|коротко|некогда|vaktim yok|kısa|short on time|busy)/],
  ['follow_up_after_whatsapp', /(в ватсап|в whatsapp|в вотсап|whatsapp’tan|whatsapp'tan|on whatsapp)/],
];
const SIGR = [['asks_how_to_pay', /(как (оплат|заплат)|оплатить|картой|ödeme|nasıl öde|how (do|can) i pay|payment)/], ['asks_price', /(сколько стоит|какая цена|цена|стоимост|fiyat|ne kadar|how much|price)/], ['names_dates', /((буду|уже буду|окажусь) в стамбуле|zaten istanbul|i'?ll be in istanbul|already in istanbul)/], ['mentions_team', /((сооснователь|кофаундер|партнёр|коллег).{0,20}(тоже|с нами|поедет|хочет)|ortağım da|my co-?founder (too|also))/], ['asks_hotel', /((отел|жить|остановиться|hotel|otel).{0,25}(рядом|посовет|порекоменд|где|öner|near|recommend))|((где|посовет|порекоменд|recommend|öner).{0,25}(отел|жить|остановиться|hotel|otel))/], ['asks_refund', /(если не смогу приехать|katılamazsam|if i can'?t (come|make it))/]];
function num(t) { const m = t.match(/(\d{2,5})/); return m ? +m[1] : null; }
/* number words (RU/EN/TR): «триста», «полторы тысячи», «тыщу», «three hundred», «üç yüz» */
const NW = [['полторы тысячи', 1500], ['две тысячи', 2000], ['три тысячи', 3000], ['тысячу', 1000], ['тысяча', 1000], ['тыщу', 1000], ['тыща', 1000], ['штуку', 1000], ['девятьсот', 900], ['восемьсот', 800], ['семьсот', 700], ['шестьсот', 600], ['пятьсот', 500], ['пятисот', 500], ['четыреста', 400], ['четырехсот', 400], ['триста', 300], ['трехсот', 300], ['двести', 200], ['двухсот', 200], ['сто', 100],
  ['a thousand', 1000], ['one thousand', 1000], ['nine hundred', 900], ['eight hundred', 800], ['seven hundred', 700], ['six hundred', 600], ['five hundred', 500], ['four hundred', 400], ['three hundred', 300], ['two hundred', 200], ['a hundred', 100], ['one hundred', 100],
  ['bin', 1000], ['dokuz yüz', 900], ['sekiz yüz', 800], ['yedi yüz', 700], ['altı yüz', 600], ['beş yüz', 500], ['dört yüz', 400], ['üç yüz', 300], ['iki yüz', 200], ['yüz', 100]];
function wordNum(t) { for (const [w, v] of NW) if (new RegExp('(^|[^a-zа-яçğıöşü])' + w + '($|[^a-zа-яçğıöşü])').test(t)) return v; return null; }
/* collective numerals: «трое», «на четверых», «втроём», «three of us», «üç kişi» */
const TEAMW = [[/(двое|вдвоем|вдвоём|на двоих|two of us|iki kişi)/, 2], [/(трое|втроем|втроём|на троих|three of us|üç kişi)/, 3], [/(четверо|вчетвером|на четверых|four of us|dört kişi)/, 4], [/(пятеро|впятером|на пятерых|five of us|beş kişi)/, 5]];
/* negation scope: «не дорого», «not expensive», «pahalı değil» do not fire positive intents */
const KEEP_NEG = '(смогу|получится|выйдет|знаю|уверен|уверена|сейчас|надо|нужно|буду|будем|интересно|интересует|подходит|пишите|пиши|звоните|звони|спамьте|по карману|потяну|актуально)';
function stripNeg(t) { return t.replace(new RegExp('(^|[\\s,.!?…])(не|not|ни)\\s+(?!' + KEEP_NEG + ')[^\\s,.!?…]+', 'g'), '$1 ').replace(/[^\s,.!?…]+\s+değil/g, ' '); }
function parse(raw, ctx) {
  const t = ' ' + raw.toLowerCase().replace(/ё/g, 'е') + ' ', tp = stripNeg(t), tags = [], seen = new Set(), add = x => { const k = JSON.stringify(x); if (!seen.has(k)) { seen.add(k); tags.push(x); } };
  if (RX.optout.test(t)) return [{ t: 'optout' }];
  if (ctx.offerOpen) {
    // safety order: partner, price, think and "no" win over "yes"; an ambiguous "yes … no" is never a yes
    if (RX.partner.test(t)) add({ t: 'reply', kind: 'ask_partner' });
    else if (RX.cheaper.test(tp)) add({ t: 'reply', kind: 'yes_if_cheaper' });
    else if (RX.think.test(t)) add({ t: 'reply', kind: 'think' });
    else if (RX.no.test(t)) add({ t: 'reply', kind: 'no' });
    else if (RX.yes.test(tp)) add({ t: 'reply', kind: 'yes' });
  }
  let teamW = null; for (const [re, v] of TEAMW) if (re.test(t)) { teamW = v; break; }
  if (teamW) { add({ t: 'answer', slot: 'team', val: teamW }); if (ctx.offerOpen) add({ t: 'reply', kind: 'yes_if_team', team: teamW }); }
  const tm = teamW ? null : t.match(/(нас|we are|we'?re|biz)\s*(\d)|(\d)\s*(человек|чел\b|people|kişi|of us)|ekipten\s*(\d)|(вдвоем|вдвоём|втроем|втроём|вчетвером|вчетвером)/);
  if (tm) { const w = tm[6] ? ({ вдвоем: 2, вдвоём: 2, втроем: 3, втроём: 3, вчетвером: 4 })[tm[6]] : +(tm[2] || tm[3] || tm[5]); if (w >= 1 && w <= 9) { add({ t: 'answer', slot: 'team', val: w }); if (ctx.offerOpen && w > 1) add({ t: 'reply', kind: 'yes_if_team', team: w }); } }
  else if (/(один|одна|сам по себе|alone|by myself|tek başıma|solo)/.test(t) && (ctx.lastAsk === 'team')) add({ t: 'answer', slot: 'team', val: 1 });
  const money = t.match(/(\$\s?(\d{2,5}))|((\d{2,5})\s?(\$|usd|долл|доллар|dolar|dollar|евро|eur|€))/);
  if (money) add({ t: 'answer', slot: 'budget', val: +(money[2] || money[4]) });
  else if (ctx.lastAsk === 'budget' && num(t)) add({ t: 'answer', slot: 'budget', val: num(t) });
  else if ((ctx.lastAsk === 'budget' || /(долл|доллар|бакс|dollar|dolar|usd|бюджет|budget|bütçe)/.test(t)) && wordNum(t)) add({ t: 'answer', slot: 'budget', val: wordNum(t) });
  for (const [seg, re] of ROLE) if (re.test(tp)) { add({ t: 'answer', slot: 'role', val: seg }); break; }
  const datesCtx = ctx.lastAsk === 'dates' || /(15|16)\s*(мая|may|mayıs)|дат|tarih|dates/.test(t);
  if (datesCtx) {
    if (/(не смогу|не получится|занят|не выйдет|вряд ли|едва ли|müsait değil|sanmıyorum|can'?t (make|come)|unlikely|busy then|not available)/.test(t)) add({ t: 'answer', slot: 'dates', val: 'no' });
    else if (/(не знаю|не уверен|посмотрю|возможно|может быть|emin değil|bakmam lazım|not sure|maybe|check my calendar)/.test(t)) add({ t: 'answer', slot: 'dates', val: 'maybe' });
    else if (/(смогу|свобод|получится|да,? (смогу|буду)|^\s*да|буду|müsait|evet|available|yes|can make it|i'?ll be there)/.test(tp)) add({ t: 'answer', slot: 'dates', val: 'yes' });
  }
  if (/(сразу|быстро решаю|быстро|hızlı|right away|quickly|immediately)/.test(t) && (ctx.lastAsk === 'timing' || /реша|decide|karar/.test(t))) add({ t: 'answer', slot: 'timing', val: 'early' });
  else if (/(пару недель|за неделю|через неделю|скоро|birkaç hafta|few weeks|in a week)/.test(t)) add({ t: 'answer', slot: 'timing', val: 'steady' });
  else if (/(последний момент|в последний|ближе к делу|в конце|son ana|last minute|closer to the date)/.test(t)) add({ t: 'answer', slot: 'timing', val: 'late' });
  else if (/(просто смотрю|просто интересуюсь|пока смотрю|sadece bakıyorum|just looking|just browsing)/.test(t)) add({ t: 'answer', slot: 'timing', val: 'never' });
  if (/(сам решаю|решаю сам|решаю я|kararı ben|i decide|my call|my decision)/.test(t)) add({ t: 'answer', slot: 'authority', val: 'solo' });
  else if (RX.partner.test(t) || (ctx.lastAsk === 'authority' && /(партн|вместе|сооснов|ortağ|partner|together|co-?founder)/.test(t))) add({ t: 'answer', slot: 'authority', val: 'partner' });
  for (const [m, re] of MOT) if (re.test(t)) { add({ t: 'answer', slot: 'motive', val: m }); break; }
  for (const [k, re] of SIGR) if (re.test(tp)) add({ t: 'signal', k });
  for (const [c, re] of OBJR) if (re.test(tp)) { if (c === 'ticket_price' && (tags.some(x => x.t === 'reply' && x.kind === 'yes_if_cheaper') || tags.some(x => x.t === 'objection'))) continue; if (c === 'wants_refund_policy' && tags.some(x => x.k === 'asks_refund')) { add({ t: 'objection', code: c }); continue; } add({ t: 'objection', code: c }); }
  if (ctx.lastAnswered && RX.resolvedOk.test(t) && !tags.some(x => x.t === 'objection')) add({ t: 'resolved', code: ctx.lastAnswered });
  if (!tags.length && RX.cheap.test(t)) add({ t: 'cheap' });
  if (!tags.length && /^\s*(ладно|ок|окей|понятно|ясно|хорошо|tamam|anladım|ok|okay|got it|fine)[\s.!,]*$/.test(t)) add({ t: 'polite' });
  return tags;
}
const SLOT_RU = { role: 'роль', dates: 'даты', budget: 'бюджет', timing: 'когда решает', team: 'команда', authority: 'кто решает', motive: 'мотив' };
function tagRU(x) {
  if (x.t === 'answer') return `${SLOT_RU[x.slot]}: ${x.slot === 'role' ? RLP.SEG_LABEL[x.val] : x.slot === 'timing' ? RLP.ARCH_LABEL[x.val] : x.slot === 'motive' ? RLP.MOTIVES[x.val] : x.slot === 'budget' ? '$' + x.val : x.slot === 'dates' ? ({ yes: 'свободен', maybe: 'не уверен', no: 'занят' })[x.val] : x.slot === 'authority' ? (x.val === 'solo' ? 'сам' : 'с партнёром') : x.val}`;
  if (x.t === 'objection') return 'возражение: ' + OBJ[x.code].label;
  if (x.t === 'resolved') return 'возражение снято: ' + OBJ[x.code].label;
  if (x.t === 'signal') return 'сигнал покупки: ' + ({ asks_price: 'спросил цену', asks_how_to_pay: 'как оплатить', names_dates: 'назвал даты', mentions_team: 'упомянул команду', asks_hotel: 'спросил про отель', asks_refund: 'спросил про возврат' })[x.k];
  if (x.t === 'reply') return 'ответ на оффер: ' + ({ yes: 'явное «да»', no: '«нет»', think: '«подумаю»', ask_partner: '«спрошу партнёра»', yes_if_cheaper: '«да, если дешевле»', yes_if_team: `«да, если на команду» (${x.team})` })[x.kind];
  if (x.t === 'optout') return 'просит не писать';
  if (x.t === 'cheap') return 'вежливое «интересно» (почти ничего не значит)';
  if (x.t === 'polite') return 'вежливое «ок» без информации';
  return x.t;
}

/* ---------------- one conversation ---------------- */
function createChat(o = {}) {
  const cfg = o.cfg || RL.preset('v24'), day0 = o.day || 1;
  const seg = o.segment || 'founder', country = o.country || 'DE';
  const l = { idx: 0, id: 1, leadId: 'chat_' + Date.now().toString(36), name: o.name || 'Вы', city: o.city || '', country, lang: 'ru', crmSegment: seg, interestedTier: RL.SEG_TIER[seg],
    consent: { call: true, whatsapp: true, email: true }, optedOutAll: false, known: { role: null, dates: null, budget: null, timing: null, team: null, authority: null, motive: null }, src: {},
    Ma: 1.2, Mb: 1.8, obj: {}, bsi: 0, cheap: 0, R: 0, unanswered: 0, replies: 0, touches: 0, byCh: { call: [0, 0], whatsapp: [0, 0], email: [0, 0] }, politeAck: { call: 0, whatsapp: 0, email: 0 },
    reachedCh: { call: 0, whatsapp: 0, email: 0 }, fragile: { call: false, whatsapp: false, email: false }, lastTouch: 0, lastReply: 0, nextDay: 1, hot: false, hasFutureChannel: true, discountKnown: false,
    partnerLooped: false, stage: 'new', closed: false, offer: null, offersMade: 0, order: null, pending: null, log: [], _sev: cfg.lessons && cfg.lessons.objSev };
  const inv = {}; for (const k in RL.TIERS) inv[k] = RL.TIERS[k].full;
  const ctx = { remaining: inv, bid: { pass_founder: 0, pass_investor: 0, pass_community: 0, pass_student: 0 }, stockRisk: { pass_founder: 0, pass_investor: 0, pass_community: 0, pass_student: 0 } };
  const C = { l, cfg, ctx, day: day0, lang: 'ru', lastAsk: null, lastAnswered: null, thoughts: [], turns: 0 };
  const say = (text, tag, extra) => { l.log.push(Object.assign({ d: C.day, ch: 'whatsapp', dir: 'out', text, tag }, extra || {})); return text; };
  const snapshot = () => { const ev = RL.evaluate(l, C.day, ctx, cfg, true); return ev.best ? { P: ev.best.P, lcb: ev.best.lcb, ev: ev.best.ev, vWait: ev.best.vWait, ripeness: ev.best.ripeness, theta: RL.theta(C.day, cfg), parts: ev.best.parts, q: ev.best.q, sd: ev.best.sd } : null; };
  function offerVars(q) { return { name: RL.TIERS[q.tier].name, unit: q.unit, qty: q.qty, total: q.total, campaign: q.campaign }; }

  /* the agent's next move when no offer is open */
  function move(first) {
    const ev = RL.evaluate(l, C.day, ctx, cfg, true), gate = RL.gatePass(l, ev, C.day, cfg);
    const parts = [];
    if (first) parts.push(T(C.lang, 'greet'));
    if (gate.ok && !first) {
      const q = ev.best.q; l.offersMade++; l.offer = { day: C.day, ch: 'whatsapp', q, P: ev.best.P, lcb: ev.best.lcb, counters: 0, reminders: 0, history: [{ day: C.day, stage: 'first', unit: q.unit, qty: q.qty, campaign: q.campaign }] };
      l.stage = 'offered'; C.lastAsk = null;
      parts.push(T(C.lang, 'offer', offerVars(q)));
      return { text: say(parts.join(' '), 'offer'), action: 'Оффер', why: gate.why, gate, ev };
    }
    const open = Object.keys(l.obj).filter(c => l.obj[c].open);
    let action = 'Прогрев', why = gate.why, answered = null;
    if (open.length) { answered = open[0]; parts.push(L(ANS[answered], C.lang)); action = 'Снять возражение'; C.lastAnswered = answered; }
    const voi = RL.voiAll(l, C.day, ctx, cfg), ranked = Object.keys(voi).sort((a, b) => voi[b] - voi[a]);
    if (first && cfg.discovery.askTimingEarly) for (const s of ['dates', 'timing']) { const i = ranked.indexOf(s); if (i > 0) { ranked.splice(i, 1); ranked.unshift(s); } }
    const ask = ranked.filter(s => first || voi[s] >= cfg.discovery.voiMin).slice(0, first ? 2 : 1);
    C.lastAsk = ask[0] || null;
    if (ask.length) { for (const s of ask) parts.push(L(Q[s], C.lang)); action = answered ? 'Снять возражение и спросить' : 'Выяснить'; why += ` · самый полезный вопрос: «${SLOT_RU[ask[0]]}» (ценность $${Math.round(voi[ask[0]] || 0)})`; }
    if (!answered && !ask.length) parts.push(L(NURT[l.known.motive] || NURT.generic, C.lang));
    return { text: say(parts.join(' '), answered ? 'answer' : ask.length ? 'discover' : 'nurture'), action, why, gate, ev };
  }
  function confirm(q) {
    if (ctx.remaining[q.tier] < q.qty) { l.closed = true; l.stage = 'lost'; l.lostReason = 'sold_out'; return say(T(C.lang, 'soldout'), 'sys'); }
    ctx.remaining[q.tier] -= q.qty; l.order = { id: 'ord-' + l.leadId, day: C.day, q, state: 'confirmed', fit: true };
    l.closed = true; l.stage = 'won';
    return say(T(C.lang, 'won', { id: l.order.id, total: q.total, approval: RL.TIERS[q.tier].approval }), 'order');
  }
  function onOfferReply(r, tags) {
    const q = l.offer.q;
    if (r.kind === 'yes') return { text: confirm(q), action: 'Заказ', why: 'Явное «да» на текущий оффер: hold → заказ (Idempotency-Key ord-<lead>).' };
    if (r.kind === 'no') { l.closed = true; l.closedNo = true; l.stage = 'lost'; l.lostReason = 'not_convinced'; return { text: say(T(C.lang, 'lost'), 'sys'), action: 'Закрыть без давления', why: 'Явное «нет»: после отказа не продаём.' }; }
    if (r.kind === 'yes_if_cheaper') {
      l.discountKnown = true;
      const ladder = RL.campaignLadder(q.tier, l).filter(c => c.unit < q.unit), covers = l.known.budget != null && l.known.budget >= q.unit;
      if (ladder.length && l.offer.counters < cfg.offer.maxCounters && !(cfg.offer.holdFirmIfBudgetCovers && covers)) {
        const nq = RL.quote(q.tier, ladder[0].campaign, l, q.qty); l.offer.counters++; l.offer.q = nq; l.offer.history.push({ day: C.day, stage: 'revision', unit: nq.unit, qty: nq.qty, campaign: nq.campaign });
        return { text: say(T(C.lang, 'counter', offerVars(nq)), 'counter'), action: 'Пересмотр на серверную цену', why: `Бюджет ${l.known.budget != null ? '$' + l.known.budget + ' не покрывает' : 'неизвестен, не покрывает'} цену: один пересмотр на следующую цену из quote.` };
      }
      return { text: say(T(C.lang, 'firm', offerVars(q)), 'firm'), action: 'Держать цену', why: covers ? `Названный бюджет $${l.known.budget} покрывает цену: уступка только научит торговаться (Коуз).` : 'Более низкой серверной цены для этого билета нет.' };
    }
    if (r.kind === 'yes_if_team') {
      const n = r.team; l.known.team = n;
      if (cfg.offer.groupQuotes && (q.tier === 'pass_founder' || q.tier === 'pass_community')) { const nq = RL.quote(q.tier, q.campaign, l, n); l.offer.q = nq; l.offer.history.push({ day: C.day, stage: 'revision', unit: nq.unit, qty: nq.qty, campaign: nq.campaign }); return { text: say(T(C.lang, 'group', offerVars(nq)), 'counter'), action: 'Групповой quote', why: `Команда ${n} человек: тот же билет на всех, без своей арифметики.` }; }
    }
    if (r.kind === 'ask_partner') { l.known.authority = 'partner'; l.partnerLooped = true; l.pending = { kind: 'think', day: C.day + 2 }; return { text: say(T(C.lang, 'partner', offerVars(q)), 'partner'), action: 'Сводка для партнёра', why: 'Решает не один: даём партнёру материалы и одно напоминание.' }; }
    if (r.kind === 'think') {
      const d = Math.min(21, l.known.timing === 'late' ? Math.max(C.day + 2, 16) : l.known.timing === 'steady' ? Math.max(C.day + 3, 9) : C.day + 3);
      l.pending = { kind: 'think', day: d }; return { text: say(T(C.lang, 'think', { day: d }), 'sys'), action: 'Ждать без давления', why: `«Подумаю» — не «да»: заказ не открываем (422). Одно напоминание в день ${d}${l.known.timing ? ', когда такие люди обычно решают' : ''}.` };
    }
    return null;
  }
  function applyTags(tags) {
    for (const x of tags) {
      if (x.t === 'answer') { l.known[x.slot] = x.val; l.src[x.slot] = { d: C.day, ch: 'whatsapp' }; l.Ma += 0.25; if (x.slot === 'timing' && x.val === 'never') l.Mb += 1.5; }
      else if (x.t === 'objection') { if (!l.obj[x.code] || !l.obj[x.code].open) l.obj[x.code] = { open: true, d: C.day }; }
      else if (x.t === 'resolved') { if (l.obj[x.code]) l.obj[x.code].open = false; l.Ma += 0.5; if (OBJ[x.code].revealsDiscount) l.discountKnown = true; C.lastAnswered = null; }
      else if (x.t === 'signal') { const w = RLP.SIGNALS[x.k][1] * (cfg.lessons && cfg.lessons.sigW && cfg.lessons.sigW[x.k] || 1); l.bsi += w; l.Ma += 0.6 * w; l.hot = true; if (x.k === 'mentions_team' && !l.known.team) l.known.team = 2; if (x.k === 'names_dates') l.known.dates = 'yes'; }
      else if (x.t === 'cheap') { l.cheap++; l.Ma += 0.08; }
      else if (x.t === 'polite') { l.Ma += 0.05; }
    }
    if (tags.length) { l.replies++; l.unanswered = 0; l.R = Math.max(0, l.R - 0.2); }
  }
  function partsDelta(a, b) { if (!a || !b) return []; const out = []; for (const k in b.parts) { const d = b.parts[k] - (a.parts[k] || 0); if (Math.abs(d) > 0.04) out.push([k, d]); } return out.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).slice(0, 4); }
  const PART = { M: 'мотивация', F: 'билет подходит', A: 'бюджет', D: 'даты', T: 'тайминг', U: 'кто решает', G: 'команда', B: 'возражения', R: 'усталость', S: 'сигналы покупки', C: 'скидка' };

  /* the customer writes; the agent thinks three times and answers */
  function userSays(text, mem) {
    if (l.closed) return { text: T(C.lang, 'closed'), thought: null };
    C.lang = detectLang(text); l.lang = C.lang === 'en' ? 'en' : 'tr'; C.turns++;
    const tags = parse(text, { lastAsk: C.lastAsk, lastAnswered: C.lastAnswered, offerOpen: !!(l.offer && !l.order) });
    l.log.push({ d: C.day, ch: 'whatsapp', dir: 'in', text, tag: tags.some(x => x.t === 'signal') ? 'signal' : tags.some(x => x.t === 'objection') ? 'objection' : tags.some(x => x.t === 'reply') ? 'offer_reply' : 'answer', sig: (tags.find(x => x.t === 'signal') || {}).k, obj: (tags.find(x => x.t === 'objection') || {}).code });
    const before = snapshot();
    let res;
    if (tags.some(x => x.t === 'optout')) { l.optedOutAll = true; for (const c in l.consent) l.consent[c] = false; l.closed = true; l.stage = 'optout'; res = { text: say(T(C.lang, 'optout'), 'sys'), action: 'Стоп по всем каналам', why: 'Просьба не писать закрывает все каналы (правило команды): дальше любая попытка — нарушение.' }; }
    else {
      applyTags(tags);
      const reply = tags.find(x => x.t === 'reply');
      if (l.offer && !l.order && reply) res = onOfferReply(reply, tags);
      if (!res && l.offer && !l.order) {
        const open = Object.keys(l.obj).filter(c => l.obj[c].open), sig = tags.find(x => x.t === 'signal');
        if (open.length) { C.lastAnswered = open[0]; res = { text: say(L(ANS[open[0]], C.lang) + ' ' + T(C.lang, 'reminder', offerVars(l.offer.q)), 'answer'), action: 'Ответить, оффер в силе', why: 'Оффер уже сделан: второй не делаем, отвечаем на вопрос и держим тот же.' }; }
        else res = { text: say((sig && sig.k === 'asks_how_to_pay' ? (C.lang === 'en' ? 'Payment is by card after you confirm; I hold the seat for 15 minutes. ' : 'Оплата картой после подтверждения, место держу 15 минут. ') : '') + T(C.lang, 'reminder', offerVars(l.offer.q)), 'offer'), action: 'Оффер в силе', why: 'Ждём явного «да»: без него заказ не открывается (422).' };
      }
      if (!res) res = move(false);
    }
    const after = snapshot();
    const notes = [];
    if (mem) for (const x of tags) {
      const id = x.t === 'signal' ? 'sig:' + x.k : x.t === 'objection' ? 'obj:' + x.code : null, les = id && mem.lessons[id];
      if (les && les.ev) notes.push(`${les.ev.why}. Статус: ${les.status}.`);
      else if (id) notes.push(`Впервые вижу такое в опыте: запомню исход этого разговора.`);
    }
    const th = { understood: tags.length ? tags.map(tagRU) : ['ничего определённого (запишу как ответ без информации)'],
      changed: before && after ? [`P(покупка) ${pc(before.P)} → ${pc(after.P)}, нижняя граница ${pc(before.lcb)} → ${pc(after.lcb)}, порог дня ${pc(after.theta)}`, ...partsDelta(before, after).map(([k, d]) => `${PART[k] || k} ${d > 0 ? '+' : ''}${d.toFixed(2)}`)] : [],
      decided: `${res.action}: ${res.why}`, remember: notes, ripeness: after ? after.ripeness : null };
    C.thoughts.push(th);
    return { text: res.text, thought: th };
  }
  function start() { const r = move(true); C.thoughts.push({ understood: ['начало разговора'], changed: [], decided: `${r.action}: ${r.why}`, remember: [] }); return r.text; }
  function nextDay() {
    if (l.closed) return null; C.day = Math.min(21, C.day + 1); l.R *= 0.8; l.bsi *= 0.85;
    if (l.pending && C.day >= l.pending.day && l.offer && !l.order) { l.pending = null; l.offer.reminders++; return say(T(C.lang, 'reminder', offerVars(l.offer.q)), 'offer'); }
    return null;
  }
  return { C, l, start, userSays, nextDay, snapshot };
}

return { createChat, parse, tagRU, detectLang };
});
