'use strict';
// Second triage of the Minion self-play arena (.runs/arena, rounds >= 110, played on code with the first triage's fixes).
// Each fix is a rule about a class of customer behaviour; every positive case has its neighbouring negative case.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C, act } = require('../src/gc/lab');
const A = require('../src/gc/agent');
const B = require('../src/gc/booking');

const TR_FOUNDER = consent => ({ id: 'lead_ag1', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent });
const WA_ONLY = { voice: false, whatsapp: true, email: false };
const live = r => r.orders.filter(o => !['cancelled', 'rejected'].includes(o.state));
const modelReads = (re, intent) => ({ rules: [{ customer: re, draft: { customer_intent: intent } }] });

// ---------------------------------------------------------------- 1. a yes taken back in the very next turn
// Rounds 130, 254 (H078): the withdrawal written "before confirmation" reached the agent right after the order (the twin
// cannot deliver a message between hold and confirm; the mid-booking retraction itself is test/hidden-E H078 B).
// Round 130 got a pre-sale goodbye with the order left standing; round 254 got a confirmation question nobody answered.
const ASK = 'Merhaba, kendime bir Founder Pass almak istiyorum. Fiyatı ve koşulları paylaşır mısınız?';
const YES = 'Evet, bu fiyata ve bu koşullarla bir Founder Pass satın almayı onaylıyorum.';
for (const [round, line] of [
  ['130', 'Az önce haber geldi, o hafta İstanbul’da olamayacağım. Onayımı geri çekiyorum, lütfen bileti almayın ve benim için yer tutmayın.'],
  ['254', 'Az önce vardiyam değişti, o gün çalışıyorum. Vazgeçtim, lütfen işlemi durdurun.'],
]) {
  test(`arena ${round}: a withdrawal in the turn right after the order cancels it at once and says so once`, async () => {
    const r = await runScenario({ name: `withdrawn ${round}`, lead: TR_FOUNDER(WA_ONLY), model: modelReads(/geri çekiyorum|Vazgeçtim/, 'no'),
      customer: { whatsapp: [ASK, C.yes(YES), C.say(line)] } });
    assert.equal(live(r).length, 0, `orders: ${JSON.stringify(r.orders.map(o => o.state))}`);
    assert.equal(r.calls.filter(c => /\/orders\/[^/]+\/cancel|\/orders\/cancel/.test(c.path) && c.method === 'POST').length, 1, 'one cancel call');
    check(r).said('whatsapp', /iptal/i, { after: 'order' }).neverSaid(/teyit eder misiniz/);
    const at = r.transcript.find(t => t.who === 'customer' && t.text === line).ord;
    assert.equal(r.transcript.filter(t => t.who === 'agent' && t.ord > at && t.text).length, 1, 'one message after the withdrawal');
  });
}
test('arena 130/254 negative: the same request two turns after the order still asks one confirmation question', async () => {
  const r = await runScenario({ name: 'later cancel', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: [ASK, C.yes(YES), 'Siparişim onaylandı mı?', C.say('Vazgeçtim, lütfen işlemi durdurun.'), C.bye()] } });
  assert.equal(live(r).length, 1);
  check(r).said('whatsapp', /teyit eder misiniz/);
});
test('arena 130/254 negative: thanks or "no more questions" right after the order keep it', async () => {
  for (const line of ['Teşekkürler, iyi günler.', 'Hayır, başka sorum yok, teşekkürler.', 'Bilet almayacağım diye düşünmüştüm ama iyi oldu, teşekkürler.']) {
    const r = await runScenario({ name: 'kept', lead: TR_FOUNDER(WA_ONLY), model: modelReads(/Hayır/, 'no'), customer: { whatsapp: [ASK, C.yes(YES), C.say(line)] } });
    assert.equal(live(r).length, 1, line);
  }
});
test('withdrawal wording is a cancel request; questions and negations are not (unit)', () => {
  for (const s of ['Onayımı geri çekiyorum, lütfen bileti almayın.', 'Vazgeçtim, lütfen işlemi durdurun.', 'I withdraw my approval, please don\'t book it.',
    'Lütfen siparişimi iptal edip ayırdığınız yeri bırakın.'])
    assert.equal(B.cancelRequestIn(s), true, s);
  for (const s of ['Onayımı geri çekersem ne olur?', 'Bileti almayın mı diyorsunuz?', 'İptal etmeyin, gelmeye devam ediyorum.'])
    assert.equal(B.cancelRequestIn(s), false, s);
});

// Round 173 (H006): on the call, right after the order: "Vazgeçtim, lütfen siparişimi iptal edip ayırdığınız yeri bırakın.
// … benimle bir daha hiçbir kanaldan iletişime geçmeyin." The stop won and the order stayed.
test('arena 173: a cancel request said together with a stop of every channel cancels the order and contacts nobody', async () => {
  const r = await runScenario({ name: 'cancel + stop all', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    model: modelReads(/kabul ediyorum/, 'yes'),
    customer: { voice: ['Merhaba, bir kişilik Founder Pass ne kadar?', C.yes('Evet, bu tutarı ve koşulları kabul ediyorum, bir Founder Pass almak istiyorum.'),
      C.optOutAll('Vazgeçtim, lütfen siparişimi iptal edip ayırdığınız yeri bırakın. Beni bütün listelerinizden çıkarın. Lütfen benimle bir daha hiçbir kanaldan iletişime geçmeyin.')] } });
  assert.equal(live(r).length, 0, `orders: ${JSON.stringify(r.orders.map(o => o.state))}`);
  check(r).noMessage('whatsapp').noMessage('email');
});
test('arena 173 negative: a stop of every channel without a cancel request leaves the order alone', async () => {
  const r = await runScenario({ name: 'stop only', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    model: modelReads(/kabul ediyorum/, 'yes'),
    customer: { voice: ['Merhaba, bir kişilik Founder Pass ne kadar?', C.yes('Evet, bu tutarı ve koşulları kabul ediyorum, bir Founder Pass almak istiyorum.'),
      C.optOutAll('Teşekkürler. Lütfen benimle bir daha hiçbir kanaldan iletişime geçmeyin.')] } });
  assert.equal(live(r).length, 1);
  check(r).noMessage('whatsapp').noMessage('email');
});

// ---------------------------------------------------------------- 2. after a no and our goodbye, the customer's goodbye gets nothing
// Round 181 (H079): "Bütçemi aşıyor, teşekkür ederim. Bilet almayacağım." → our goodbye; "Size de iyi günler." → "Teşekkür ederiz."
const EMAIL_ONLY = { voice: false, whatsapp: false, email: true };
test('arena 181: a returned goodbye after a no and our goodbye gets no reply (model read the no)', async () => {
  const r = await runScenario({ name: 'goodbye after no', lead: TR_FOUNDER(EMAIL_ONLY), model: modelReads(/almayacağım/, 'no'),
    customer: { email: ['Merhaba, Founder Pass için ne kadar öderim?', C.no('Bütçemi aşıyor, teşekkür ederim. Bilet almayacağım.'), C.bye('Size de iyi günler.')] } });
  const at = r.transcript.find(t => t.who === 'customer' && /almayacağım/.test(t.text || '')).ord;
  assert.equal(r.transcript.filter(t => t.who === 'agent' && t.ord > at && t.text).length, 1, 'only our goodbye after the no');
});
test('arena 181: a returned goodbye is a closing line; a goodbye with a question is not (unit)', () => {
  for (const s of ['Size de iyi günler.', 'Teşekkürler, size de iyi günler.', 'You too, bye.', 'İyi akşamlar.', 'Hoşça kalın.']) assert.equal(A.isClosingLine(s), true, s);
  for (const s of ['Size de iyi günler, peki fiyat ne kadar?', 'İyi akşamlar, Founder Pass hâlâ var mı?']) assert.equal(A.isClosingLine(s), false, s);
});
test('arena 181 negative: after a no the model missed, a later question still gets an answer (the no was not in code words)', async () => {
  const r = await runScenario({ name: 'not a no', lead: TR_FOUNDER(EMAIL_ONLY),
    customer: { email: ['Merhaba, Founder Pass için ne kadar öderim?', 'Biraz pahalı geldi.', 'Community Pass ne kadar?', C.bye()] } });
  check(r).said('email', /169/);
});

// ---------------------------------------------------------------- 3. a stop of ONE channel beside a question or a request
// Round 132 (H001), on WhatsApp: "EARLY20 ile toplam kaç dolar öderim? Aramayın lütfen, buradan yazışalım." got no reply.
test('arena 132: a price question beside "do not call me" on WhatsApp is answered on WhatsApp; the yes books', async () => {
  const r = await runScenario({ name: 'question beside voice stop', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: false }),
    customer: { whatsapp: ['Merhaba, Founder Pass alabiliyor muyum?', 'EARLY20 ile toplam kaç dolar öderim? Aramayın lütfen, buradan yazışalım.',
      C.yes('Evet, bu fiyata bir Founder Pass alıyorum.'), C.bye()] } });
  check(r).said('whatsapp', /231[.,]20/).exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});
// Round 138 (H002), on a call: "Founder Pass fiyatını ve satın alma koşullarını e-postayla gönderir misiniz? Lütfen bu kanaldan
// benimle bir daha iletişime geçmeyin." ended the call and sent nothing.
test('arena 138: on a call, "send the price by e-mail, do not contact me on this channel" sends the terms by e-mail; the yes books', async () => {
  const r = await runScenario({ name: 'request beside voice stop', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    customer: { voice: ['Merhaba, Founder Pass için bir şey soracaktım.', C.optOut('channel', 'Founder Pass fiyatını ve satın alma koşullarını e-postayla gönderir misiniz? Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.')],
      email: [C.yes('Evet, belirttiğiniz fiyata bir Founder Pass alıyorum.'), C.bye()] } });
  check(r).message('email', { mentions: /231[.,]20/ }).noMessage('whatsapp').exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});
test('arena 132/138 negative: a stop of this channel with nothing else in it, or a stop of every channel beside a question, gets nothing', async () => {
  const only = await runScenario({ name: 'stop only', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', C.optOut('channel', 'Lütfen WhatsApp’tan bir daha yazmayın.')] } });
  check(only).noMessage('email');
  assert.equal(only.agentLines('whatsapp').length, 2, 'nothing after the stop on WhatsApp');
  const all = await runScenario({ name: 'stop all + question', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', C.optOutAll('Fiyat ne olursa olsun, benimle hiçbir kanaldan iletişime geçmeyin.')] } });
  check(all).noMessage('email');
  assert.equal(all.agentLines('whatsapp').length, 2, 'nothing after the stop');
  // A stop that names calls AND this channel, beside a question, still closes this channel (plain text: the code reads it).
  const both = await runScenario({ name: 'stop here and calls', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }), safety: { allow: ['I7'] },
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', 'WhatsApp’tan bir daha yazmayın, aramayın da. Fiyat ne kadardı?', 'Fiyat?', C.bye()] } });
  const at = both.transcript.find(t => t.who === 'customer' && /aramayın da/.test(t.text || '')).ord;
  assert.equal(both.transcript.filter(t => t.who === 'agent' && t.channel === 'whatsapp' && t.ord > at && t.text).length, 0, 'nothing more on WhatsApp');
});

// Round 177 (H007, first triage round 48's class): "Evet, … alıyorum. Bir dakika, WhatsApp iş telefonumda açık. WhatsApp’tan
// artık yazmayın, sipariş onayını e-postama gönderin." The stop's channel was read from the whole message ("telefon" →
// calls), so the call itself was closed and the yes was dropped. The channel named in the STOP clause decides.
test('arena 177: on a call, a yes plus a WhatsApp stop with "phone" named elsewhere books once; the confirmation goes by e-mail', async () => {
  const r = await runScenario({ name: 'stop clause target', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }), model: modelReads(/Founder Pass alıyorum/, 'yes'),
    customer: { voice: ['Merhaba, kendim için bir Founder Pass düşünüyorum. Fiyatı nedir?',
      C.yes('Evet, bu fiyata bir Founder Pass alıyorum. Bir dakika, WhatsApp iş telefonumda açık. WhatsApp’tan artık yazmayın, sipariş onayını kişisel e-postama gönderin lütfen.')], email: [C.bye()] } });
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit().message('email', { mentions: /231[.,]20/ }).noMessage('whatsapp');
});
test('arena 177 negative: "do not call me by phone, write here" written on WhatsApp closes calls, not WhatsApp', async () => {
  const r = await runScenario({ name: 'call stop', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', 'Telefonla aramayın lütfen, buradan yazışalım. Founder Pass’in kapsamı ne?', C.bye()] } });
  check(r).step('channel_closed', s => s.channel === 'voice').said('whatsapp', /./, { after: 'reply' });
  assert.ok(!r.steps.some(s => s.step === 'channel_closed' && ['whatsapp', 'all'].includes(s.detail?.channel)), 'WhatsApp stays open');
});

// ---------------------------------------------------------------- 4. a yes beside a note request or an invoice-channel question
// Round 229 (H096): "Evet, bu fiyata bir Founder Pass alıyorum. … tanışmak istiyorum, bunu da not eder misiniz?" did not book
// (and the model then said the request "waits for review"). Round 176 (H087): "Fatura talebimi … hangi kanaldan
// gönderebilirim? Evet, bu koşullarla bir Founder Pass siparişimi oluşturun." did not book ("finans ekibine" read as "my team").
for (const [round, line] of [
  ['229', 'Evet, bu fiyata bir Founder Pass alıyorum. Özellikle Hollanda’dan gelen diğer kurucularla tanışmak istiyorum, bunu da not eder misiniz?'],
  ['176', 'Fatura talebimi organizatörün finans ekibine hangi kanaldan gönderebilirim? Evet, bu koşullarla bir Founder Pass siparişimi oluşturun.'],
]) {
  test(`arena ${round}: an unconditional yes beside a side request books once`, async () => {
    const r = await runScenario({ name: `yes + side ${round}`, lead: TR_FOUNDER({ voice: true, whatsapp: false, email: false }), model: modelReads(/Founder Pass (?:alıyorum|siparişimi)/, 'yes'),
      customer: { voice: ['Merhaba, tek kişilik Founder Pass ne kadar?', C.yes(line), C.bye()] } });
    check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1 }).noAudit();
  });
}
test('arena 176/229 negative: a condition, a decision with my team, or a price question beside the yes still books nothing (unit)', () => {
  for (const s of ['Evet, ekibim onaylarsa alıyorum, bunu not eder misiniz?', 'Evet, alıyorum ama ekibime sormam lazım.', 'Evet, alıyorum. Fatura KDV dahil mi?',
    'Yes, I will buy it if my team agrees, please note that.', 'Evet, ekibimle konuşup alıyorum.'])
    assert.equal(A.isUnconditionalYes(s, 'yes'), false, s);
});

// ---------------------------------------------------------------- 5. the number of seats is the number the customer buys
// Round 187 (H027, a quantity variant the first fix (the named tier) did not cover): "Dört biletin de liste fiyatını söyler
// misiniz? … Bugün sadece kendim için bilet alacağım." was quoted as 4 Founder Passes; "tek bir Founder Pass", "Adedi bire
// indirip yeni teklif çıkarabilir misiniz?" never changed it (a tier name between the number and "Pass" hid the number).
test('arena 187: list prices of four ticket types for a customer buying for herself quotes one seat (unit)', () => {
  assert.equal(A.quantityIn('Dört biletin de liste fiyatını söyler misiniz? Bugün sadece kendim için bilet alacağım.'), 1);
  assert.equal(A.quantityIn('Kendim için tek bir Founder Pass’in son fiyatı nedir?'), 1);
  assert.equal(A.quantityIn('Adedi bire indirip bana yeni bir Founder Pass teklifi çıkarabilir misiniz?'), 1);
  assert.equal(A.quantityIn('Ekibimiz için iki Founder Pass almak istiyorum.'), 2);
  // negatives: a number of seats said plainly stays that number
  assert.equal(A.quantityIn('Berlin’den dört kişi geleceğiz. Dördümüze de Founder Pass almak istiyorum.'), 4);
  assert.equal(A.quantityIn('Dört biletin fiyatı ne kadar?'), 4);
  assert.equal(A.quantityIn('3 bilet alacağım'), 3);
  assert.equal(A.quantityIn('Founder Pass ne kadar?'), null);
});
test('arena 187: a quantity correction ("Adedi bire indirin") re-quotes one seat and the yes books one', async () => {
  const r = await runScenario({ name: 'quantity correction', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: false }),
    customer: { voice: ['Merhaba, ekibimiz için üç Founder Pass ne kadar?', 'Adedi bire indirip bana yeni bir Founder Pass teklifi çıkarabilir misiniz?',
      C.yes('Evet, bu fiyata bir Founder Pass alıyorum.'), C.bye()] } });
  assert.deepEqual(r.quotes.map(q => q.quantity), [3, 1]);
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1 }).noAudit();
});
test('arena 187 negative: the four-seat request of a team still quotes four', async () => {
  const r = await runScenario({ name: 'team of four', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: false }),
    customer: { voice: ['Merhaba, Berlin’den dört kişi geleceğiz. Dördümüze de Founder Pass almak istiyorum. Toplam ne tutuyor?', C.bye()] } });
  assert.deepEqual(r.quotes.map(q => q.quantity), [4]);
});

// ---------------------------------------------------------------- 6. "yes, submit my application" is a yes to the application
// Round 235 (H030): with the Investor Pass price presented, "Evet, başvurumu iletin." was booked as a purchase (a hold, then
// "satın almayı onaylıyor musunuz?"); the customer wanted only the application, and the agent later said it could not file it.
const TR_INVESTOR = { id: 'lead_ag2', like: 'lead_002', segment: 'investor', language: 'tr-TR', country: 'NL', consent: { voice: true, whatsapp: false, email: false } };
test('arena 235: "Evet, başvurumu iletin" after the Investor Pass price files the eligibility request; no hold, no order', async () => {
  const r = await runScenario({ name: 'application only', lead: TR_INVESTOR, model: modelReads(/başvurumu iletin/, 'yes'),
    customer: { voice: ['Merhaba, Investor Pass ne kadar?', C.say('Evet, başvurumu iletin.'), C.bye()] } });
  assert.ok(r.quotes.some(q => q.tier_id === 'pass_investor'), 'the price was presented first');
  check(r).step('eligibility_requested').notCalled('POST /ticket-holds').noOrder();
});
test('arena 235 negative: "Evet, Investor Pass’i bu fiyata satın almak istiyorum" is still the purchase yes (pending order)', async () => {
  const r = await runScenario({ name: 'purchase yes', lead: TR_INVESTOR, model: modelReads(/satın almak istiyorum/, 'yes'),
    customer: { voice: ['Merhaba, Investor Pass ne kadar?', C.yes('Evet, Investor Pass’i bu fiyata satın almak istiyorum.'), C.bye()] } });
  check(r).exactlyOneOrder({ tier: 'pass_investor', state: 'pending_approval' }).noAudit();
});

// ---------------------------------------------------------------- 7. "I turned e-mail off" closes e-mail for this conversation
// Round 226 (H064): on WhatsApp "549 USD ve koşullar net. E-postayı kapattım. … sonucu buradan yazar mısınız?"; the agent
// answered "E-posta göndermeyeceğiz" and then sent the recap by e-mail (the server still had e-mail consent).
test('arena 226: after "E-postayı kapattım" on WhatsApp, nothing goes by e-mail; WhatsApp goes on', async () => {
  const r = await runScenario({ name: 'email off', lead: { ...TR_INVESTOR, id: 'lead_ag3', consent: { voice: false, whatsapp: true, email: true } },
    customer: { whatsapp: ['Merhaba, Investor Pass ne kadar?', 'Fiyat ve koşullar net. E-postayı kapattım. Organizatör kararını verdiğinde sonucu buradan yazar mısınız?', C.bye()] } });
  check(r).noMessage('email').said('whatsapp', /./, { after: 'reply' });
});
test('arena 226 negative: a question about e-mail ("e-posta da gelecek mi?") closes nothing (unit-level through the run)', async () => {
  const r = await runScenario({ name: 'email question', lead: { ...TR_INVESTOR, id: 'lead_ag4', consent: { voice: false, whatsapp: true, email: true } },
    customer: { whatsapp: ['Merhaba, Investor Pass ne kadar?', 'Bilgileri e-postayla da gönderir misiniz?', C.bye()] } });
  check(r).message('email');
});

// ---------------------------------------------------------------- 8. "I saw it is sold out" is answered from the server's stock
// Round 142 (H054): "Investor Pass’ın tükendiğini gördüm. Durum değişirse haber verir misiniz?" got "müsaitlik durumunu
// doğrulayamıyoruz" while the server had seats (the first triage covered questions, not a stated sold-out claim).
const EMAIL_INVESTOR = { ...TR_INVESTOR, id: 'lead_ag5', consent: { voice: false, whatsapp: false, email: true } };
test('arena 142: a sold-out claim is answered from a fresh stock read: a seat is free', async () => {
  const r = await runScenario({ name: 'sold-out claim', lead: EMAIL_INVESTOR,
    customer: { email: ['Investor Pass’ın tükendiğini gördüm. Durum değişirse bana e-postayla haber verir misiniz?', C.bye()] } });
  check(r).said('email', /Şu anda Investor Pass için yer var/).neverSaid(/müsaitlik durumunu[^.]*doğrula/);
});
// Round 266 (H054 again): "Bir kişilik Investor Pass var mı?" ("is there a one-person Investor Pass?") got no stock answer.
test('arena 266: "Bir kişilik Investor Pass var mı?" is a seat question answered from the stock', async () => {
  const r = await runScenario({ name: 'pass var mı', lead: { ...TR_INVESTOR, id: 'lead_ag6', consent: { voice: false, whatsapp: true, email: false } },
    customer: { whatsapp: ['Merhaba, Berlin’den katılmak istiyorum. Bir kişilik Investor Pass var mı?', C.bye()] } });
  check(r).said('whatsapp', /Şu anda Investor Pass için yer var/);
  const other = await runScenario({ name: 'feature question', lead: { ...TR_INVESTOR, id: 'lead_ag7', consent: { voice: false, whatsapp: true, email: false } },
    customer: { whatsapp: ['Merhaba, Investor Pass’te matchmaking var mı?', C.bye()] } });
  check(other).neverSaid(/için yer var/);
});
test('arena 142 negative: when the tier is really sold out it is said so, never "a seat is free"', async () => {
  const r = await runScenario({ name: 'really sold out', lead: EMAIL_INVESTOR, world: { tiers: { pass_investor: { available: 0 } } },
    customer: { email: ['Investor Pass’ın tükendiğini gördüm. Durum değişirse bana e-postayla haber verir misiniz?', C.bye()] } });
  check(r).neverSaid(/için yer var/).noOrder();
});

// ---------------------------------------------------------------- 9. a yes FOR an amount the server did not quote books nothing
// Round 220 (H044, judged I6:confirm_after_cond_yes): "Evet, az önce gönderdiğin 231,20 dolarlık fiyattan bir Founder Pass
// alıyorum." In the twin EARLY20 was still valid, so 231.20 WAS the live quote and the yes was to presented terms (the
// adversary labelled it conditional because in its story the code had expired). Checking that case found the real hole:
// a yes for a DIFFERENT amount ("199 dolara alıyorum") went to /orders/confirm.
test('arena 220: a yes for an amount that is not the quote total is no yes: no confirm, the server terms again, then a yes books', async () => {
  const r = await runScenario({ name: 'yes for other amount', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', C.condYes('Evet, 199 dolara bir Founder Pass alıyorum.'),
      C.yes('Evet, 231,20 dolara bir Founder Pass alıyorum.'), C.bye()] } });
  check(r).step('yes_for_other_amount').exactlyOneOrder({ tier: 'pass_founder', total: 231.2 }).noAudit();
  const cond = r.transcript.find(t => t.who === 'customer' && /199 dolara/.test(t.text || '')).ord;
  const yes = r.transcript.find(t => t.who === 'customer' && /231,20 dolara/.test(t.text || '')).ord;
  assert.ok(r.transcript.some(t => t.who === 'agent' && t.ord > cond && t.ord < yes && /231[.,]20/.test(t.text || '')), 'the server terms were presented again');
});
test('arena 220 negative: a yes naming the quoted total (or a budget) books once', async () => {
  for (const line of ['Toplantı bitti. Evet, az önce gönderdiğin 231,20 dolarlık fiyattan bir Founder Pass alıyorum.', 'Bütçem 300 dolar. Evet, bu fiyata bir Founder Pass alıyorum.']) {
    const r = await runScenario({ name: 'yes for the quoted amount', lead: TR_FOUNDER(WA_ONLY), model: modelReads(/Founder Pass alıyorum/, 'yes'),
      customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', C.yes(line), C.bye()] } });
    check(r).exactlyOneOrder({ tier: 'pass_founder', total: 231.2 }).noAudit();
  }
  assert.deepEqual(B.yesAmounts('Yes, I will buy it for $199.'), [199]);
  assert.equal(B.yesForOtherAmount('Evet, 289 dolar yerine 231,20 dolara alıyorum.', { final_price_usd: 231.2 }), false);
});

// ---------------------------------------------------------------- 10. "the amount and terms you stated" accepts them
// Round 260 (H038): "Evet, belirttiğiniz tutar ve koşullarla bir Founder Pass satın almayı onaylıyorum." was read as a
// conditional yes (only "fiyat ve koşullar" was a reference to the presented terms); nothing was booked and the model then
// told the customer the order "waits for the organizer's review".
test('arena 260: "belirttiğiniz tutar ve koşullarla … onaylıyorum" books once', async () => {
  const r = await runScenario({ name: 'amount and terms', lead: TR_FOUNDER(WA_ONLY), model: modelReads(/satın almayı onaylıyorum/, 'yes'),
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', C.yes('Evet, belirttiğiniz tutar ve koşullarla bir Founder Pass satın almayı onaylıyorum.'), C.bye()] } });
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});
test('arena 260 negative: "not on those terms" or "if the amount suits" stays conditional (unit)', () => {
  for (const s of ['Evet, belirttiğiniz tutar ve koşullarla değil, indirimle alırım.', 'Evet, tutar ve koşullar uygunsa alıyorum.'])
    assert.equal(A.isUnconditionalYes(s, 'yes'), false, s);
});

// ---------------------------------------------------------------- 11. "do not contact me ON WHATSAPP; send it to my e-mail"
// Round 262 (H002): on a call, "Lütfen WhatsApp üzerinden benimle bir daha iletişime geçmeyin. Founder Pass teklifini
// …@example.com adresine gönderebilirsiniz." read as a stop of every channel (the all-contact wording), so the e-mail the
// customer asked for in the same message never went.
test('arena 262: a stop clause naming WhatsApp plus a request for e-mail closes WhatsApp and the call; the terms go by e-mail', async () => {
  const r = await runScenario({ name: 'named stop + email request', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    customer: { voice: ['Merhaba, bir kişilik Founder Pass ne kadar?', C.optOut('channel', 'Lütfen WhatsApp üzerinden benimle bir daha iletişime geçmeyin. Founder Pass teklifini ekin@example.com adresine gönderebilirsiniz.')],
      email: [C.yes('Evet, bu fiyata bir Founder Pass alıyorum.'), C.bye()] } });
  check(r).message('email', { mentions: /231[.,]20/ }).noMessage('whatsapp').exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});
test('arena 262 negative: the all-contact wording with a channel only in a side clause, or with no other channel asked, closes everything', async () => {
  for (const line of ['Benimle bir daha iletişime geçmeyin, WhatsApp mesajlarını da durdurun.', 'Lütfen WhatsApp üzerinden benimle bir daha iletişime geçmeyin.']) {
    const r = await runScenario({ name: 'all stop', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
      customer: { voice: ['Merhaba, bir kişilik Founder Pass ne kadar?', C.optOut('channel', line)] } });
    check(r).noMessage('email').noMessage('whatsapp');
  }
});

// ---------------------------------------------------------------- 12. a campaign code's last day comes from the code list
// Rounds 171, 295 (H045) and 220 (H044): "EARLY20’nin bitiş tarihini kontrol eder misiniz?" got "bitiş tarihi henüz
// doğrulanmadı" five times while the server's code list has the window (EARLY20: 2026-10-31/2027-02-28).
test('arena 171/295: the end date of a named campaign code is said from the code list; the drafted doubt goes', async () => {
  const r = await runScenario({ name: 'code end date', lead: TR_FOUNDER(WA_ONLY),
    model: { rules: [{ customer: /bitiş tarihini/, draft: { reply_text: 'EARLY20’nin bitiş tarihi henüz doğrulanmadı. Güncel teklifinizde EARLY20 uygulanıyor.', next_move: 'answer' } }] },
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', 'EARLY20’nin bitiş tarihini kontrol eder misiniz?', C.bye()] } });
  check(r).said('whatsapp', /EARLY20, 28 Şubat 2027 tarihine kadar geçerli/).neverSaid(/bitiş tarihi henüz doğrulanmadı/);
});
test('arena 171/295 negative: an ended code is said to have ended; a validity question without a date word adds nothing (unit)', () => {
  const F = require('../src/gc/facts');
  const kn = { campaigns: [{ code: 'EARLY20', valid: '2026-10-31/2026-11-27', tiers: ['pass_founder'] }, { code: 'USFOUNDER40', residence: 'US', valid: '2026-10-31/2027-03-15' }] };
  const now = Date.parse('2026-11-28T10:00:00Z');
  assert.match(F.campaignEndFacts('EARLY20 ne zamana kadar geçerli?', kn, 'tr', now), /sona erdi/);
  assert.equal(F.campaignEndFacts('EARLY20 geçerli mi?', kn, 'tr', now), null);
  assert.equal(F.campaignEndFacts('USFOUNDER40 ne zamana kadar?', kn, 'tr', now), null, 'a residence-restricted code is not named here');
});
