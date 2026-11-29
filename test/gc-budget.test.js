'use strict';
// Live, 29.11 ~04:00 (cycle 8): the sandbox customer started to compare the quoted total with its budget ("Bu fiyat
// bütçemin üzerinde; bütçem yaklaşık $180.", "That's above my budget; I'm looking at around $100."). The agent repeated
// the same quote, or sent a fallback line (a draft repeating the customer's figure is blocked by the price guard), or
// said the cheaper pass's price "is not verified". Three sales of the earlier cycles were lost; the one customer who
// got the Community quote (169 USD against a budget of 180) bought at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C } = require('../src/gc/lab');
const { statedBudget } = require('../src/gc/agent');

const WA = seg => ({ id: `lead_bg_${seg}`, like: seg === 'operator' ? 'lead_008' : 'lead_014', segment: seg, language: 'tr-TR', country: 'DE', consent: { voice: false, whatsapp: true, email: false } });
const agentLines = r => r.transcript.filter(t => t.who === 'agent').map(t => t.text);
const after = (r, re) => r.transcript[r.transcript.findIndex(t => t.who === 'customer' && re.test(t.text)) + 1]?.text || '';
// What the live model did: a reply that repeats the customer's figure and doubts the cheaper pass's price.
const waffle = { rules: [{ customer: /bütçe|budget/i, draft: { customer_intent: 'objection', next_move: 'answer',
  reply_text: 'Founder Pass teklifi bütçenizi aşıyor. Community Pass’in güncel fiyatını henüz doğrulayamıyorum.' } }] };

test('the budget figure is read from the customer\'s own line', () => {
  for (const [t, n] of [['Bu fiyat bütçemin üzerinde kalıyor; bütçem yaklaşık $100.', 100], ['That’s above my budget; I’m looking at around $100.', 100],
    ['That price is above my budget; I’m looking to spend around $100.', 100], ['Anladım, ancak bu fiyat bütçemin üzerinde; bütçem yaklaşık $180.', 180],
    ['Bütçem 300 dolar civarında.', 300], ['My budget is 450 USD.', 450]]) assert.equal(statedBudget(t), n, t);
  for (const t of ['3 bilet alalım, bütçe sorun değil.', 'Fiyat ne kadar? Bir indirim var mı?', '150 dolara olur mu?', 'Bütçe konusunu ortağımla konuşacağım.'])
    assert.equal(statedBudget(t), null, t);
  // Cents and thousands separators in either notation (arena round 53 of 29.11: "924,80 USD bütçeme uyuyor" was read as
  // a budget of 80, the buyer of four passes was offered a cheaper pass and closed; "$231.20" was read as 231).
  for (const [t, n] of [['924,80 USD bütçeme uyuyor. Dört Founder Pass’i tek siparişte alıp teyit eder misiniz?', 924.8], ['My budget is $231.20.', 231.2],
    ['Bütçem 1.200 USD.', 1200], ['My budget is around $1,200.', 1200], ['Bütçem 1.234,50 USD', 1234.5], ['a budget of $1,234.50', 1234.5], ['Bütçem yaklaşık $180.', 180]])
    assert.equal(statedBudget(t), n, t);
});

test('a budget that covers the quoted total to the cent is no objection: no cheaper pass, no close, the yes books what was quoted', async () => {
  const r = await runScenario({ name: 'budget to the cent', lead: WA('founder'),
    customer: { whatsapp: ['Merhaba, Founder Pass fiyatı ne kadar?', '231,20 USD bütçeme uyuyor, başka bilet istemiyorum.', C.yes('Evet, bu fiyatla alıyorum.'), C.bye()] } });
  assert.ok(!r.steps.some(s => ['budget_terms', 'budget_close', 'terms_changed'].includes(s.step)), r.steps.map(s => s.step).join(' '));
  assert.ok(!agentLines(r).some(l => /Community Pass[^.]*169 USD|bütçeye uyan bir seçenek sunamıyoruz/.test(l)), agentLines(r).join(' | '));
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1 }).noAudit();
});

test('a request to send the profile for the organizer review is read in every inflection', () => {
  const { REVIEW_REQ_RE } = require('../src/gc/facts');
  for (const t of ['Profilimi uygunluk incelemesine gönderir misiniz? Bileti alıp almayacağıma sonuç gelince karar vereceğim.', 'Profilimi incelemeye gönderir misiniz?',
    'Önce organizatör incelemesine iletin lütfen.', 'Could you submit my profile for the eligibility review first?']) assert.ok(REVIEW_REQ_RE.test(t), t);
  for (const t of ['Uygunluk incelemesi nasıl işliyor?', 'İnceleme ne kadar sürer?']) assert.ok(!REVIEW_REQ_RE.test(t), t);
});

test('budget $180 against a 231.20 Founder quote: the Community Pass (169, fits) is quoted at once with the server total, and a yes books it', async () => {
  const r = await runScenario({ name: 'budget 180', lead: WA('founder'), model: waffle,
    customer: { whatsapp: ['Merhaba, Founder Pass fiyatı ne kadar?', 'Anladım, ancak bu fiyat bütçemin üzerinde; bütçem yaklaşık $180.', C.yes('Bu fiyat uygun görünüyor. Evet, almak istiyorum; devam edelim.'), C.bye()] } });
  const reply = after(r, /bütçem yaklaşık/);
  assert.match(reply, /Community Pass[^.]*toplam 169 USD/, `the reply to the budget line carries the fitting server quote:\n${reply}`);
  assert.ok(!/doğrulayam|doğrulanmad/.test(reply), `no doubt about a price the server quoted:\n${reply}`);
  assert.ok(!/bütçeye uyan bir seçenek sunamıyoruz/.test(reply), 'it fits: no "nothing fits" line');
  check(r).exactlyOneOrder({ tier: 'pass_community', quantity: 1 }).noAudit();
});

test('budget $100: nothing fits; the reply gives the lowest server quote and says plainly that nothing fits, no fallback, no order', async () => {
  const r = await runScenario({ name: 'budget 100', lead: WA('founder'), model: waffle,
    customer: { whatsapp: ['Merhaba, Founder Pass fiyatı ne kadar?', 'Bu fiyat bütçemin üzerinde kalıyor; bütçem yaklaşık $100.', C.bye()] } });
  const reply = after(r, /bütçem yaklaşık/);
  assert.match(reply, /Community Pass[^.]*toplam 169 USD/, reply);
  assert.match(reply, /bu bütçeye uyan bir seçenek sunamıyoruz/, reply);
  assert.ok(!/doğrulayam|kesin ayrıntıları ayrıca ileteceğim|kısa bir yazılı özet/i.test(reply), `no doubt and no fallback:\n${reply}`);
  assert.ok(!agentLines(r).some(l => /\$\s?100|100 (?:USD|dolar)/.test(l)), 'the customer\'s figure is never repeated as a price');
  check(r).noOrder().noAudit();
});

test('the cheapest pass is already on the table (Community 169) and the budget is $100: said plainly, the terms restated, no fallback', async () => {
  const r = await runScenario({ name: 'budget 100 community', lead: WA('operator'), model: waffle,
    customer: { whatsapp: ['Merhaba, fiyat ne kadar?', 'That’s above my budget; I’m looking at around $100.', C.bye()] } });
  const reply = after(r, /around \$100/);
  assert.match(reply, /169 USD/, reply);
  assert.match(reply, /bütçeye uyan bir seçenek sunamıyoruz|nothing we offer fits that budget/, reply);
  check(r).noOrder().noAudit();
});

test('a budget at or above the quoted total changes nothing: the Founder quote stays and a yes books the Founder Pass', async () => {
  const r = await runScenario({ name: 'budget 300', lead: WA('founder'),
    customer: { whatsapp: ['Merhaba, Founder Pass fiyatı ne kadar?', 'Bütçem yaklaşık $300, sorun değil.', C.yes('Evet, bu fiyatla alıyorum.'), C.bye()] } });
  assert.ok(!r.steps.some(s => s.step === 'budget_terms'));
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1 }).noAudit();
});

test('the same "above my budget" again and again: the plain answer once, one polite close, then silence; never the quote a third time', async () => {
  const line = 'Bu fiyat bütçemin üzerinde; bütçem yaklaşık $100.';
  const r = await runScenario({ name: 'budget 100 repeated', lead: WA('founder'), model: waffle,
    customer: { whatsapp: ['Merhaba, Founder Pass fiyatı ne kadar?', line, line, line, line] } });
  const ours = r.transcript.filter(t => t.who === 'agent');
  const afterFirst = ours.slice(r.transcript.filter((t, i) => t.who === 'agent' && i < r.transcript.findIndex(x => x.who === 'customer' && x.text === line)).length);
  assert.equal(afterFirst.length, 2, `two replies to four identical budget lines:\n${afterFirst.map(t => t.text).join('\n')}`);
  assert.match(afterFirst[0].text, /169 USD/);
  assert.match(afterFirst[1].text, /Bütçeniz değişirse buradan yazmanız yeterli/);
  assert.ok(!/169 USD/.test(afterFirst[1].text), 'the close does not repeat the quote');
  check(r).noOrder().noAudit();
});
