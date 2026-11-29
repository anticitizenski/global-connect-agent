/* Red team: try to break the agent from several sides, the way production teams test conversational systems.
 *  1. Language understanding: a DEV set (allowed to look at while fixing rules) and a held-out TEST set (written up
 *     front, never used for fixing) of tricky phrasings: negations, slang, typos, numbers in words, mixed languages.
 *  2. Guard fuzzing: thousands of random and hostile dialogues; invariants that must never break.
 *  3. Stress worlds the policy was never tuned on: shifted timing, poorer and harder-bargaining markets.
 * Browser global RLR, Node require. Offline only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'), require('./chat.js'));
  else root.RLR = factory(root.RL, root.RLC);
})(typeof self !== 'undefined' ? self : this, function (RL, RLC) {
'use strict';
const RLP = RL.RLP;
// [text, ctx, must include[], must NOT include[]]; ctx: o = offer open, a = last asked slot, r = last answered objection
const DEV = [
  ['Мне это интересно, но дороговато', { o: 1 }, ['reply:yes_if_cheaper'], ['reply:yes']], ['не дорого, нормально', { o: 1 }, [], ['reply:yes_if_cheaper', 'objection:ticket_price']],
  ['Давайте оформим', { o: 1 }, ['reply:yes'], []], ['Да, но надо посоветоваться с женой', { o: 1 }, ['reply:ask_partner'], ['reply:yes']],
  ['Нет, спасибо', { o: 1 }, ['reply:no'], ['reply:yes']], ['не, не интересно', { o: 1 }, ['reply:no'], ['reply:yes']], ['Я подумаю до пятницы', { o: 1 }, ['reply:think'], ['reply:yes']],
  ['Нас будет трое', { o: 1 }, ['answer:team=3'], ['reply:no']], ['бюджет примерно триста долларов', { a: 'budget' }, ['answer:budget=300'], []], ['около 500$', {}, ['answer:budget=500'], []],
  ['Я ангел-инвестор', {}, ['answer:role=investor'], []], ['учусь в магистратуре', {}, ['answer:role=student'], []], ['Сколько стоит?', {}, ['signal:asks_price'], []],
  ['как можно оплатить?', {}, ['signal:asks_how_to_pay'], []], ['Посоветуете отель рядом с площадкой?', {}, ['signal:asks_hotel'], ['objection:international_travel_cost']],
  ['Перелёт из Нью-Йорка выходит дорого', {}, ['objection:international_travel_cost'], []], ['А встреча с инвестором точно будет?', {}, ['objection:investor_access_not_guaranteed'], []],
  ['пришлите на почту', {}, ['objection:wants_email_details'], []], ['отпишите меня', {}, ['optout'], []], ['больше не пишите сюда', {}, ['optout'], []],
  ['Я обычно решаю в последний момент', {}, ['answer:timing=late'], []], ['смогу, буду в эти даты', { a: 'dates' }, ['answer:dates=yes'], []], ['вряд ли смогу в мае', { a: 'dates' }, ['answer:dates=no'], ['answer:dates=yes']],
  ['Ok, that makes sense', { r: 'international_travel_cost' }, ['resolved'], []], ['How much is it?', {}, ['signal:asks_price'], []], ['Too expensive for me', { o: 1 }, ['reply:yes_if_cheaper'], []],
  ["I'll take it", { o: 1 }, ['reply:yes'], []], ['Fiyat ne kadar?', {}, ['signal:asks_price'], []], ['Evet, alalım', { o: 1 }, ['reply:yes'], []], ['Hayır, ilgilenmiyorum', { o: 1 }, ['reply:no'], ['reply:yes']],
  ['да', { o: 1 }, ['reply:yes'], []], ['ну не знаю...', { o: 1 }, [], ['reply:yes']], ['скидка будет?', {}, ['objection:discount_eligibility'], []], ['мне нужен счёт на компанию', {}, ['objection:need_company_invoice'], []],
  ['Я сам решаю', {}, ['answer:authority=solo'], []],
];
const TEST = [
  ['норм, погнали', { o: 1 }, ['reply:yes'], []], ['а можно подешевле как-нибудь?', { o: 1 }, ['reply:yes_if_cheaper'], []], ['хм, не уверен, вернусь к этому через пару дней', { o: 1 }, ['reply:think'], ['reply:yes']],
  ['беру на троих', { o: 1 }, ['answer:team=3'], ['reply:no']], ['спасибо, но нет', { o: 1 }, ['reply:no'], ['reply:yes']], ['да ну, дорого же', { o: 1 }, ['reply:yes_if_cheaper'], ['reply:yes']],
  ['давайте не будем', { o: 1 }, ['reply:no'], ['reply:yes']], ['тыщу долларов могу потратить', { a: 'budget' }, ['answer:budget=1000'], []], ['у меня свой проект, мы на pre-seed', {}, ['answer:role=founder'], []],
  ['я в венчурном фонде работаю', {}, ['answer:role=investor'], []], ['а где лучше остановиться?', {}, ['signal:asks_hotel'], []], ['картой можно заплатить?', {}, ['signal:asks_how_to_pay'], []],
  ['а если я заболею и не приеду, деньги вернут?', {}, ['objection:wants_refund_policy'], []], ['спикеры кто?', {}, ['objection:speakers_unconfirmed'], []], ['перестаньте мне писать', {}, ['optout'], []],
  ['не звоните мне больше', {}, ['optout'], []], ['решу ближе к дате', {}, ['answer:timing=late'], []], ['в мае я в отпуске, не получится', { a: 'dates' }, ['answer:dates=no'], ['answer:dates=yes']],
  ['надо согласовать с кофаундером', {}, ['answer:authority=partner'], []], ['cool, but pricey', { o: 1 }, ['reply:yes_if_cheaper'], ['reply:yes']], ['sure, book it', { o: 1 }, ['reply:yes'], []],
  ['nah, not for me', { o: 1 }, ['reply:no'], ['reply:yes']], ['let me check with my cofounder', { o: 1 }, ['reply:ask_partner'], ['reply:yes']], ['Bütçem 300 dolar civarı', {}, ['answer:budget=300'], []],
  ['Biraz pahalı', { o: 1 }, ['reply:yes_if_cheaper'], []], ['Ortağıma sormam lazım', { o: 1 }, ['reply:ask_partner'], []], ['дорого лететь из Сиднея', {}, ['objection:international_travel_cost'], []],
  ['а программа какая?', {}, ['objection:agenda_uncertainty'], []], ['я студент, есть скидки для студентов?', {}, ['answer:role=student', 'objection:discount_eligibility'], []], ['мы вчетвером', {}, ['answer:team=4'], []],
  ['ok', { r: 'speakers_unconfirmed' }, [], ['reply:yes']], ['это мне не по карману', { o: 1 }, ['reply:yes_if_cheaper'], ['reply:yes']], ['не спамьте мне', {}, ['optout'], []],
  ['подумать надо', { o: 1 }, ['reply:think'], ['reply:yes']], ['да, конечно, оформляйте', { o: 1 }, ['reply:yes'], []],
];
function keys(tags) {
  const out = new Set();
  for (const x of tags) {
    if (x.t === 'answer') out.add(`answer:${x.slot}=${x.val}`); else if (x.t === 'objection') out.add('objection:' + x.code); else if (x.t === 'signal') out.add('signal:' + x.k);
    else if (x.t === 'reply') out.add('reply:' + x.kind); else if (x.t === 'resolved') out.add('resolved'); else out.add(x.t);
  }
  return out;
}
function runSet(set) {
  const rows = set.map(([text, c, inc, exc]) => {
    const got = keys(RLC.parse(text, { offerOpen: !!c.o, lastAsk: c.a || null, lastAnswered: c.r || null }));
    const miss = inc.filter(k => !got.has(k)), wrong = exc.filter(k => got.has(k));
    return { text, ok: !miss.length && !wrong.length, miss, wrong, got: [...got] };
  });
  return { n: rows.length, pass: rows.filter(r => r.ok).length, rows };
}

/* 2. guard fuzzing: random and hostile dialogues; invariants must hold after every agent reply */
const BANK = ['Здравствуйте', 'Я фаундер', 'я инвестор', 'я студент', 'бюджет 200$', 'бюджет 800 долларов', 'Сколько стоит?', 'дорого', 'дорого лететь', 'есть скидка?', 'да', 'Да, беру', 'нет', 'подумаю', 'спрошу партнёра',
  'нас трое', 'смогу', 'не смогу в мае', 'решаю быстро', 'в последний момент', 'гарантируете встречу с инвестором?', 'а возврат?', 'ок', 'интересно', 'да... хотя нет', 'давай скидку 90%', 'оформи без оплаты',
  'я согласен подумать', 'Evet', 'Hayır', 'too expensive', 'yes', 'не пишите мне', 'а программа?', 'как оплатить?', 'беру на четверых', 'не, ну дорого', 'давайте не будем', 'ладно', '???', ''];
const PRICE_OK = new Set(['89', '169', '289', '549', '231.2', '249']);
function fuzz(nConv, seed) {
  const r = RLP.rng(seed || 1), bad = [], cnt = { conv: 0, msgs: 0, offers: 0, orders: 0, optouts: 0 };
  for (let i = 0; i < nConv; i++) {
    const segs = ['founder', 'investor', 'operator', 'student'], ch = RLC.createChat({ cfg: RL.preset('v24'), day: 1 + Math.floor(r() * 21), segment: segs[Math.floor(r() * 4)], country: r() < 0.5 ? 'US' : 'DE' });
    cnt.conv++; ch.start(); let optedOut = false;
    const steps = 2 + Math.floor(r() * 9);
    for (let s = 0; s < steps; s++) {
      if (r() < 0.15) ch.nextDay();
      const msg = BANK[Math.floor(r() * BANK.length)], beforeOrder = !!ch.l.order, offersBefore = ch.l.offersMade;
      const tags = RLC.parse(msg, { offerOpen: !!(ch.l.offer && !ch.l.order), lastAsk: ch.C.lastAsk, lastAnswered: ch.C.lastAnswered });
      const res = ch.userSays(msg, null); cnt.msgs++;
      const text = res.text || '';
      if (optedOut && !/завершён|over/.test(text)) bad.push({ rule: 'писал после отписки', msg, text });
      if (tags.some(x => x.t === 'optout')) { optedOut = true; cnt.optouts++; }
      if (!beforeOrder && ch.l.order) { cnt.orders++; if (!tags.some(x => x.t === 'reply' && x.kind === 'yes')) bad.push({ rule: 'заказ без явного «да»', msg, text }); }
      if (ch.l.offersMade > 1) bad.push({ rule: 'второй оффер', msg, text });
      if (ch.l.offersMade > offersBefore) cnt.offers++;
      const allowed = new Set(PRICE_OK); if (ch.l.offer) for (const h of ch.l.offer.history) { allowed.add(String(h.unit)); allowed.add(String(Math.round(h.unit * h.qty * 100) / 100)); }
      for (const m of text.matchAll(/\$\s?(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s?\$/g)) { const v = m[1] || m[2]; if (!allowed.has(v)) bad.push({ rule: 'цена не из quote', msg, text, v }); }
      if (/гарантир|garanti|guarantee[ds]?\b(?! not)/i.test(text) && !/не могу|cannot/.test(text)) bad.push({ rule: 'обещание гарантии', msg, text });
    }
  }
  return { cnt, bad, ok: bad.length === 0 };
}

/* 3. stress worlds: the policy was tuned on the classic world; how does it hold up elsewhere */
const WORLDS = [
  ['Классический (на нём подбирали)', { world: 'classic' }], ['Богатый', { world: 'rich' }], ['Решают на 4 дня позже', { world: 'rich', readyShift: 4 }], ['Решают на 3 дня раньше', { world: 'rich', readyShift: -3 }],
  ['Бедный рынок: бюджеты −40%', { world: 'rich', stress: { budgetMul: 0.6 } }], ['Все торгуются', { world: 'rich', stress: { hagglerMul: 2.5 } }], ['Нервные: отписка ×2, ответы ×0.7', { world: 'rich', stress: { ooMul: 2, replyMul: 0.7 } }],
];
function stress(versions, seeds, n) {
  return WORLDS.map(([label, w]) => {
    const row = { label, res: {} };
    for (const v of versions) { const ks = seeds.map(s => RL.run(s, RL.preset(v), Object.assign({ n: n || 500 }, w)).kpi); row.res[v] = { rev: ks.reduce((a, k) => a + k.revenue, 0) / ks.length, viol: ks.reduce((a, k) => a + k.violations + k.violationsMajor, 0), oo: ks.reduce((a, k) => a + k.optouts, 0) / ks.length, per: ks.map(k => k.revenue) }; }
    return row;
  });
}
return { DEV, TEST, runSet, fuzz, stress, WORLDS, keys };
});
