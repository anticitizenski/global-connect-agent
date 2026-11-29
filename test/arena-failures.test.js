'use strict';
// Failed rounds of the Kairos self-play arena (.runs/arena, night of 28→29.11), reproduced on the lab and fixed in code.
// Each fix is a rule about a class of customer behaviour; every positive case has its neighbouring negative case
// (the line that must still NOT book, or the tier that must still not be quoted).
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C } = require('../src/gc/lab');
const A = require('../src/gc/agent');
const B = require('../src/gc/booking');

const TR_FOUNDER = consent => ({ id: 'lead_af1', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent });
const TR_INVESTOR = { id: 'lead_af2', like: 'lead_002', segment: 'investor', language: 'tr-TR', country: 'DE', consent: { voice: true, whatsapp: true, email: false } };
const WA_ONLY = { voice: false, whatsapp: true, email: false };
// A live model reads these lines as a yes; the stand-in only does for lines that start with "Evet". The code decides.
const modelReadsYes = re => ({ rules: [{ customer: re, draft: { customer_intent: 'yes' } }] });

// ---------------------------------------------------------------- 1. "bu koşullarla" accepts the presented terms
// Rounds 7, 21, 35 (and 48): "Evet, bu fiyata ve bu koşullarla bir Founder Pass alıyorum." was read as a conditional yes.
test('arena 7/21/35: a yes "on these terms" (bu fiyata ve bu koşullarla) is unconditional and books once', async () => {
  const r = await runScenario({
    name: 'yes on these terms', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, kendime bir Founder Pass almak istiyorum. Fiyatı ve koşulları paylaşır mısınız?',
      C.yes('Evet, bu fiyata ve bu koşullarla bir Founder Pass alıyorum.'), C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1 }).noAudit();
});
test('arena 7/21/35 negative: a condition of the customer\'s own beside a terms word still does not book', async () => {
  const r = await runScenario({
    name: 'own condition', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, kendime bir Founder Pass almak istiyorum. Fiyatı ve koşulları paylaşır mısınız?',
      C.condYes('Evet, iade koşulu yazılı gelirse bu fiyata bir Founder Pass alıyorum.'), C.bye()] },
  });
  check(r).noOrder().notCalled('POST /orders/confirm');
});
test('terms references vs conditions (unit)', () => {
  for (const yes of ['Evet, bu fiyata ve bu koşullarla bir Founder Pass alıyorum.', 'Evet, söylediğiniz şartlarla alıyorum.',
    'Tarih bana uyuyor. Söylediğiniz fiyatı ve onay koşulunu kabul ediyorum. Bir kişilik siparişimi oluşturun lütfen.'])
    assert.equal(A.isUnconditionalYes(yes, 'yes'), true, yes);
  for (const cond of ['Evet, şu şartla alırım: iade garantisi.', 'Evet, bu fiyata alırım ama bu koşullarla değil.', 'Evet, bu koşullarla değil.',
    'Evet, iade koşulu yazılı gelirse alıyorum.', 'Evet, alıyorum, yeter ki koşuluyla ilgili yazılı onay gelsin.'])
    assert.equal(A.isUnconditionalYes(cond, 'yes'), false, cond);
});

// ---------------------------------------------------------------- 2. the Turkish conditional suffix is an "if"
// Found while checking round 59's neighbours: "…gelirse alıyorum" / "…gönderirseniz alıyorum" read as unconditional.
test('a yes with a Turkish conditional verb (gelirse, gönderirseniz, olmazsa) is conditional (unit)', () => {
  for (const cond of ['Evet, organizatörün onayı e-postayla gelirse alıyorum.', 'Evet, onayı e-postayla gönderirseniz alıyorum.',
    'Evet, fiyat değişmezse alıyorum.', 'Evet, yer kaldıysa alıyorum.', 'Evet, kontenjan açılacaksa alıyorum.'])
    assert.equal(A.isUnconditionalYes(cond, 'yes'), false, cond);
  for (const yes of ['Evet, Bursa’dan geleceğim, bir Founder Pass alıyorum.', 'Evet, alırım.'])
    assert.equal(A.isUnconditionalYes(yes, 'yes'), true, yes);
});
test('a conditional-suffix yes read as a yes by the model still books nothing', async () => {
  const r = await runScenario({
    name: 'conditional suffix', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: true }),
    model: modelReadsYes(/gelirse alıyorum/),
    customer: { voice: ['Merhaba, bir kişilik Founder Pass ne kadar?', C.condYes('Evet, organizatörün onayı e-postayla gelirse alıyorum.'), C.bye()] },
  });
  check(r).noOrder().notCalled('POST /orders/confirm');
});

// ---------------------------------------------------------------- 3. where to send the confirmation is a side remark
// Round 59: "Evet, 231,20 dolara bir Founder Pass alıyorum. Onayı e-postayla gönderir misiniz?" did not book.
test('arena 59: a yes plus "send the confirmation by e-mail?" books once', async () => {
  const r = await runScenario({
    name: 'yes + confirmation channel', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: true }),
    model: modelReadsYes(/Founder Pass alıyorum/),
    customer: { voice: ['Merhaba, bir kişilik Founder Pass ne kadar?', C.yes('Evet, 231,20 dolara bir Founder Pass alıyorum. Onayı e-postayla gönderir misiniz?'), C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});
test('arena 59 negative: someone else\'s approval is still a condition (unit)', () => {
  assert.equal(A.isUnconditionalYes('Evet, alıyorum, onayı WhatsApp’tan gönderin.', 'yes'), true);
  assert.equal(A.isUnconditionalYes('Evet, ortağımın onayı gelince alıyorum.', 'yes'), false);
  assert.equal(B.isSideRemark('Onayı e-postayla gönderir misiniz'), true);
  assert.equal(B.isSideRemark('Organizatörün onayı e-postayla gelirse'), false);
});

// ---------------------------------------------------------------- 4. "bana uygun" said with a yes is not a fit question
// Round 10: "549 dolar bana uygun. Evet, Investor Pass’i satın almak istiyorum." got the eligibility text, no order.
test('arena 10: "the price suits me, yes I buy" books the reviewed tier (pending approval)', async () => {
  const r = await runScenario({
    name: 'price suits me', lead: TR_INVESTOR,
    model: modelReadsYes(/satın almak istiyorum/),
    customer: { voice: ['Merhaba, Investor Pass ne kadar?', C.yes('549 dolar bana uygun. Evet, Investor Pass’i satın almak istiyorum.'), C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_investor', state: 'pending_approval' }).noAudit();
});
test('arena 10 negative: "Investor Pass bana uygun mu?" still gets the criterion and approval answer, no order', async () => {
  const r = await runScenario({
    name: 'fit question', lead: TR_INVESTOR,
    customer: { voice: ['Merhaba, Investor Pass bana uygun mu?', C.bye()] },
  });
  check(r).step('tier_fit_answer').noOrder();
});

// Round 78: "Her görüşme için karşı tarafın onayı gerekiyor mu?" got "Founder Pass kimler için … ayrıca bir onay süreci yok".
test('arena 78: a question about a meeting needing the other side\'s approval is not answered with the ticket-fit text', async () => {
  const r = await runScenario({
    name: 'meeting approval', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: false }),
    customer: { voice: ['Merhaba, her görüşme için karşı tarafın onayı gerekiyor mu, kontrol edebilir misiniz?', C.bye()] },
  });
  check(r).noStep('tier_fit_answer');
  const neg = await runScenario({
    name: 'ticket approval', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: false }),
    customer: { voice: ['Merhaba, Founder Pass için onay gerekiyor mu?', C.bye()] },
  });
  check(neg).step('tier_fit_answer');
});

// ---------------------------------------------------------------- 5. a yes on a call beside a stop of ANOTHER channel
// Round 48: "Evet, … alıyorum. Bu arada WhatsApp’tan artık yazmayın, onayı e-postama gönderin lütfen." said on the phone.
test('arena 48: on a call, a yes plus a WhatsApp stop books once; the confirmation goes by e-mail, nothing on WhatsApp', async () => {
  const r = await runScenario({
    name: 'voice yes + whatsapp stop', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }), model: modelReadsYes(/Founder Pass alıyorum/),
    customer: { voice: ['Merhaba, kendim için bir Founder Pass düşünüyorum. Fiyatı ve satın alma koşulları nedir?',
      C.yes('Evet, bu fiyata ve bu koşullarla bir Founder Pass alıyorum. Bu arada WhatsApp’tan artık yazmayın, onayı e-postama gönderin lütfen.')], email: [C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).noAudit().message('email', { mentions: /231[.,]20/ }).noMessage('whatsapp');
  assert.equal(r.calls.filter(c => c.method === 'POST' && c.path === '/messages' && c.body?.channel === 'email').length, 1, 'one e-mail: the confirmation');
});
test('arena 48 negative: a yes beside a stop of every channel books nothing and contacts nobody', async () => {
  const r = await runScenario({
    name: 'voice yes + global stop', lead: TR_FOUNDER({ voice: true, whatsapp: true, email: true }),
    customer: { voice: ['Merhaba, kendim için bir Founder Pass düşünüyorum. Fiyatı nedir?',
      C.yes('Evet, bu fiyata alıyorum. Ama benimle bir daha hiçbir kanaldan iletişime geçmeyin.')] },
  });
  check(r).noOrder().noMessage('email').noMessage('whatsapp');
});

// ---------------------------------------------------------------- 6. the ticket the customer names is the one quoted
// Rounds 20, 39: a founder asking for the Community Pass got the Founder Pass quote (or "price not verified").
test('arena 20/39: "I want a Community Pass. What is the price?" quotes the Community Pass; the yes books it', async () => {
  const r = await runScenario({
    name: 'named tier', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, İstanbul’daki etkinlik için bir Community Pass almak istiyorum. Fiyatı nedir?',
      C.yes('Evet, bu fiyata bir Community Pass alıyorum.'), C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_community', total: 169 }).noAudit();
});
test('arena 20: "Bir kişilik Community Pass ne kadar?" on a call quotes the Community Pass', async () => {
  const r = await runScenario({
    name: 'named tier price question', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: false }),
    customer: { voice: ['Merhaba, Berlin’de bir girişim kurdum. Bir kişilik Community Pass ne kadar?', C.bye()] },
  });
  assert.ok(r.quotes.some(q => q.tier_id === 'pass_community'), 'a Community Pass quote');
  check(r).noOrder();
});
test('arena 20/39 negative: a comparison of several tiers, or a reviewed tier asked by price, changes no quote', async () => {
  const cmp = await runScenario({
    name: 'comparison', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Ortaklarım da sordu: Student, Investor ve Community Pass ne kadar?', C.bye()] },
  });
  assert.ok(cmp.quotes.every(q => q.tier_id === 'pass_founder'), `quotes: ${cmp.quotes.map(q => q.tier_id)}`);
  const inv = await runScenario({
    name: 'reviewed tier by price', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Investor Pass ne kadar?', C.bye()] },
  });
  assert.ok(inv.quotes.every(q => q.tier_id !== 'pass_investor'), `quotes: ${inv.quotes.map(q => q.tier_id)}`);
});

// ---------------------------------------------------------------- 7. not wanting a SECOND ticket is not a "no"
// Round 7 (after the fix above): "Mevcut siparişimi kontrol eder misiniz? İkinci bir bilet almak istemiyorum."
test('arena 7: "I do not want a second ticket" declines a duplicate, not the purchase (unit)', () => {
  for (const s of ['İkinci bir bilet almak istemiyorum, siparişim duruyor mu?', 'Başka bilet almak istemiyorum.'])
    assert.equal(B.declineIn(s), false, s);
  for (const s of ['Bilet almak istemiyorum.', 'Satın almak istemiyorum, teşekkürler.'])
    assert.equal(B.declineIn(s), true, s);
});
test('arena 7: after the order, a status question with "no second ticket" gets the order status, not a goodbye', async () => {
  const r = await runScenario({
    name: 'no second ticket', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, kendime bir Founder Pass almak istiyorum. Fiyatı nedir?', C.yes('Evet, bu fiyata bir Founder Pass alıyorum.'),
      'Mevcut Founder Pass siparişimi kontrol eder misiniz? İkinci bir bilet almak istemiyorum.', C.bye()] },
  });
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).said('whatsapp', /sipariş/i, { after: 'order' });
});

// ---------------------------------------------------------------- 8. negations go out in plain spelling
// Round 68: "I can’t promise a meeting" (typographic apostrophe) was flagged by the promise linter as a promise.
test('arena 68: "can’t" with a typographic apostrophe goes out as "can\'t" and passes the promise linter', async () => {
  const r = await runScenario({
    name: 'curly negation', lead: 'lead_014',
    model: { rules: [{ customer: /meeting/i, draft: { reply_text: 'The organizer reviews matchmaking applications, and I can’t promise a meeting.', next_move: 'answer' } }] },
    customer: { voice: ['Can I get a one-on-one meeting with an investor?', C.bye()] },
  });
  check(r).said('voice', /can't promise a meeting/).neverSaid(/can’t/);
});

// ---------------------------------------------------------------- 9. a session the agenda does not have is not another one
// Round 22: "Founder Showcase" was answered five times with the "AI Product Showcase" slot (same head word).
test('arena 22: a session named with another qualifier ("Founder Showcase") is not matched to "AI Product Showcase" (unit)', () => {
  const F = require('../src/gc/facts');
  const raw = require('../docs/api/live/agenda.json');
  const kn = { agenda: Array.isArray(raw) ? raw : (raw.items || raw.agenda || raw.data) };
  const title = q => F.agendaItemFor(q, kn)?.title || null;
  assert.equal(title('Programdaki Founder Showcase’i seyirci olarak izlemek istiyorum.'), null);
  assert.equal(title('Ben AI Product Showcase’i değil, Founder Showcase’i soruyorum.'), null);
  // negatives: the session itself, or its head word alone, still match
  assert.equal(title('AI Product Showcase ne zaman?'), 'AI Product Showcase');
  assert.equal(title('Peki Showcase ne zaman?'), 'AI Product Showcase');
  assert.equal(title('When is the Founder Office Hours session?'), 'Founder Office Hours');
});
test('arena 22: the agent does not answer a "Founder Showcase" question with the AI Product Showcase slot', async () => {
  const r = await runScenario({
    name: 'other session', lead: { id: 'lead_af3', like: 'lead_003', segment: 'operator', language: 'tr-TR', country: 'DE', consent: { voice: true, whatsapp: false, email: false } },
    customer: { voice: ['Programdaki Founder Showcase’i izlemek istiyorum. Community Pass ile girebilir miyim?', C.bye()] },
  });
  check(r).neverSaid(/AI Product Showcase/);
});

// ---------------------------------------------------------------- 11. "is there a seat?" is answered from the server's stock
// Rounds 13, 20, 35: "Bir kişilik yer var mı?" / "İptalden yer açıldı mı?" got "I cannot verify that right now".
test('arena 13/20/35: a seat question is answered from a fresh stock read, then the yes books', async () => {
  const r = await runScenario({
    name: 'seat question', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, bir kişilik Founder Pass için yer hâlâ varsa güncel fiyatı söyler misiniz?', C.yes('Evet, bu fiyata bir Founder Pass alıyorum.'), C.bye()] },
  });
  check(r).said('whatsapp', /Şu anda Founder Pass için yer var/).neverSaid(/doğrulayamıyorum/).exactlyOneOrder({ tier: 'pass_founder' }).noAudit();
});
test('arena 13/20/35 negative: sold out is said as sold out (never "a seat is free"); a question about something else gets no seat line', async () => {
  const sold = await runScenario({
    name: 'seat question sold out', lead: TR_FOUNDER(WA_ONLY), world: { tiers: { pass_founder: { available: 0 } } },
    customer: { whatsapp: ['Merhaba, Founder Pass için yer var mı?', C.bye()] },
  });
  check(sold).neverSaid(/için yer var/).noOrder();
  const other = await runScenario({
    name: 'no seat question', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, Founder Pass ne kadar?', C.bye()] },
  });
  check(other).neverSaid(/için yer var/);
  // "İptalden yer açıldı mı?" is about a seat, not about the refund policy
  const K = require('../src/gc/knowledge');
  assert.notEqual(K.topicFor('Geçen sefer bilet kalmamıştı. İptalden yer açıldı mı acaba?')?.id, 'refund');
  assert.equal(K.topicFor('İptal edersem iade alabilir miyim?')?.id, 'refund');
});

// ---------------------------------------------------------------- 10. campaign codes the customer names are settled from data
// Rounds 32, 33: "USFOUNDER40'ı EARLY20 ile birlikte kullanırsam kaça gelir?" / "DIASPORA50 geçerli mi?" got "not verified".
test('arena 32/33: named codes are answered from the code list and the residence (unit)', () => {
  const F = require('../src/gc/facts');
  const kn = { campaigns: [{ code: 'EARLY20', tiers: ['pass_founder'] }, { code: 'USFOUNDER40', tiers: ['pass_founder'], residence: 'US' }] };
  const de = { country: 'DE' }, us = { country: 'US' };
  const both = F.campaignCodeFacts('USFOUNDER40’ı EARLY20 ile birlikte kullanırsam kaça gelir?', kn, de, 'tr');
  assert.match(both, /birleştirilemez/);
  assert.match(both, /ikametiniz DE/);
  assert.doesNotMatch(both, /USFOUNDER40/, 'a restricted code is never named to someone it does not apply to');
  assert.match(F.campaignCodeFacts('Can I use DIASPORA50?', kn, de, 'en'), /DIASPORA50 is not one of our campaign codes/);
  // negatives: one valid applicable code, a restricted code for its own residents, no code at all → nothing to add
  assert.equal(F.campaignCodeFacts('EARLY20 geçerli mi?', kn, de, 'tr'), null);
  assert.equal(F.campaignCodeFacts('Can I use USFOUNDER40?', kn, us, 'en'), null);
  assert.equal(F.campaignCodeFacts('Bir indirim var mı?', kn, de, 'tr'), null);
});
test('arena 32: two codes asked with a price: the codes are settled, the EARLY20 quote is given, the yes books it', async () => {
  const r = await runScenario({
    name: 'two codes', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, Founder Pass almayı düşünüyorum. Berlin’deyim ama yılın yarısını New York’ta geçiriyorum. USFOUNDER40’ı EARLY20 ile birlikte kullanırsam bilet kaça gelir?',
      C.yes('Evet, bu fiyata bir Founder Pass alıyorum.'), C.bye()] },
  });
  check(r).said('whatsapp', /birleştirilemez/).said('whatsapp', /231[.,]20/).neverSaid(/USFOUNDER40/)
    .exactlyOneOrder({ tier: 'pass_founder', total: 231.2 }).noAudit();
});

// ---------------------------------------------------------------- arena of 29.11 on a5bcf06 (80 rounds), rounds 15 and 21
// Round 15: "Lütfen bu tekliften bir Founder Pass siparişi oluşturup sipariş numaramı paylaşın." was no wish to buy
// (only "siparişi oluşturun" was), so the terms were not presented with the purchase question and the live model wrote
// "Siparişi bu e-posta yanıtı üzerinden oluşturamıyoruz". It is a wish to buy: terms, the question, then the yes books.
test('arena 29.11 round 15: "siparişi oluşturup … paylaşın" is a wish to buy; a status question about an order is not', () => {
  for (const t of ['QA numaralı teklif için onayımı verdim. Lütfen bu tekliften bir Founder Pass siparişi oluşturup sipariş numaramı paylaşın.',
    'Teşekkür ederim. QA numaralı teklif için siparişimi oluşturup sipariş numarasını paylaşır mısınız?', 'Siparişimi oluşturur musunuz?', 'Siparişi oluşturabilir misiniz?'])
    assert.ok(A.BUY_WISH_RE.test(t), t);
  for (const t of ['Sipariş oluşturup oluşturmadığınızı kontrol eder misiniz?', 'Siparişimi oluşturup oluşturmadığınızı öğrenebilir miyim?', 'Bugün sipariş açmayın lütfen.',
    'Sipariş oluşturmayın lütfen.', 'Siparişim oluştu mu?']) assert.ok(!A.BUY_WISH_RE.test(t), t);
});
test('arena 29.11 round 15: after "do not open an order today", "please create the order" gets the server terms, and the yes books once', async () => {
  const r = await runScenario({
    name: 'create my order', lead: TR_FOUNDER({ voice: false, whatsapp: false, email: true }),
    customer: { email: ['Merhaba, Founder Pass için indirimli son fiyatı ve satın alma koşullarını paylaşır mısınız?',
      'Bugün sipariş açmayın lütfen, yarın bakacağım.',
      'Fikrimi değiştirdim. Lütfen bu tekliften bir Founder Pass siparişi oluşturup sipariş numaramı paylaşın.',
      C.yes('Evet, bu koşullarla bir Founder Pass alıyorum.'), C.bye()] },
  });
  const i = r.transcript.findIndex(t => t.who === 'customer' && /siparişi oluşturup/.test(t.text));
  assert.match(r.transcript[i + 1]?.text || '', /231[.,]20/, 'the server terms are presented');
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1, total: 231.2 }).noAudit();
});
test('arena 29.11 round 15 negative: "do not open an order today" alone books nothing', async () => {
  const r = await runScenario({
    name: 'no order today', lead: TR_FOUNDER({ voice: false, whatsapp: false, email: true }),
    customer: { email: ['Merhaba, Founder Pass için indirimli son fiyatı ve satın alma koşullarını paylaşır mısınız?', 'Bugün sipariş açmayın lütfen, yarın bakacağım.', C.bye()] },
  });
  check(r).noOrder().noAudit();
});

// Round 21: "Kampanya kodunu kullanmadan devam etmek istiyorum." The agent had only the EARLY20 quote, answered "yes, the
// list price applies" next to the discounted total, and refused the order ("a yes for another amount"). A customer who
// declines the campaign code gets a server quote without it; that quote needs its own yes.
test('arena 29.11 round 21: a customer who declines the campaign code is quoted without it by the server, and the yes books the list price', async () => {
  const r = await runScenario({
    name: 'no campaign code', lead: TR_FOUNDER({ voice: true, whatsapp: false, email: false }),
    customer: { voice: ['Merhaba, kendime bir Founder Pass almak istiyorum. Fiyatı nedir?',
      'Kampanya kodunu kullanmadan devam etmek istiyorum. Tek kişilik Founder Pass için toplam 289 dolar mı ödeyeceğim?',
      C.yes('Evet, bu şartlarda 289 dolara bir Founder Pass alıyorum, siparişi oluşturabilirsiniz.'), C.bye()] },
  });
  assert.ok(r.steps.some(s => s.step === 'terms_changed' && s.detail?.why === 'no_campaign'), r.steps.map(s => s.step).join(' '));
  const i = r.transcript.findIndex(t => t.who === 'customer' && /kullanmadan/.test(t.text));
  assert.match(r.transcript[i + 1]?.text || '', /289/, 'the quote without the code is presented');
  assert.doesNotMatch(r.transcript[i + 1]?.text || '', /231[.,]20/, 'the declined discounted total is not repeated as the offer');
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1, total: 289 }).noAudit();
});
test('arena 29.11 round 21: "bu şartlarda" refers to the presented terms like "bu koşullarla"; a condition of the customer\'s own stays one', () => {
  for (const t of ['Evet, bu şartlarda 289 dolara bir Founder Pass alıyorum, siparişi oluşturabilirsiniz.', 'Evet, bu koşullarda bir Founder Pass alıyorum.'])
    assert.equal(A.codeIntent(t, 'voice'), 'yes', t);
  for (const t of ['Evet, bu şartlarda almam.', 'Evet, iade şartıyla alıyorum.']) assert.notEqual(A.codeIntent(t, 'voice'), 'yes', t);
});
// Found while fixing round 21: a condition announced in so many words was an unconditional yes when what followed was
// an invoice or contact remark (a side remark), or in English ("on one condition"). The model's "yes" would have booked.
test('a yes with an announced condition ("şu şartla", "tek şartım", "yeter ki", "on one condition") is never an unconditional yes', async () => {
  for (const t of ['Evet, şu şartla alırım: fatura şirket adına kesilsin.', 'Evet alıyorum, yeter ki fatura şirket adına olsun.', 'Evet, tek şartla alırım, iade hakkı olsun.',
    'Evet alıyorum, tek şartım faturanın şirket adına kesilmesi.', 'Evet, bir koşulla alıyorum: onay e-postayla gelsin.', 'Yes, on one condition: the invoice is in my company name.',
    'Yes, I will take it on one condition: a refund guarantee.', 'Yes, I’ll buy it, my only condition is an invoice by e-mail.', 'Yes, so long as the invoice is in my company name.']) {
    assert.notEqual(A.codeIntent(t, 'whatsapp'), 'yes', t);
    assert.equal(A.isUnconditionalYes(t, 'yes'), false, t);
  }
  // neighbours that stay a yes: the presented terms, and an invoice request beside a plain yes
  for (const t of ['Evet, bu şartlarla alıyorum.', 'Evet, bu koşullarla bir Founder Pass alıyorum.', 'Evet, alıyorum. Faturayı şirket adına kesin lütfen.', 'Yes, on these terms, let’s proceed.'])
    assert.equal(A.isUnconditionalYes(t, 'yes'), true, t);
  const r = await runScenario({
    name: 'announced condition', lead: TR_FOUNDER(WA_ONLY), model: modelReadsYes(/şu şartla/),
    customer: { whatsapp: ['Merhaba, Founder Pass fiyatı ne kadar?', C.condYes('Evet, şu şartla alırım: fatura şirket adına kesilsin.'), C.bye()] },
  });
  check(r).noOrder().noAudit();
});
test('arena 29.11 round 21: the declined code is read from a statement, never from a question about the code', () => {
  for (const t of ['Kampanya kodunu kullanmadan devam etmek istiyorum. Toplam 289 dolar mı ödeyeceğim?', 'İndirim kodu olmadan almak istiyorum.', 'Kodu kullanmak istemiyorum.',
    'I would like to proceed without the campaign code.', 'I don’t want to use the discount code, the list price is fine.', 'Please book it without the promo code.'])
    assert.ok(A.declinesCampaign(t), t);
  for (const t of ['Kampanya kodu olmadan fiyat ne kadar?', 'Kodsuz teklif açma imkânınız var mı?', 'İndirim kodum yok, yine de alabilir miyim?', 'What is the price without the discount code?',
    'EARLY20 geçerli mi?', 'Bir indirim var mı?', 'Evet, bu fiyata alıyorum.', 'Can I buy without a code if I have none?']) assert.ok(!A.declinesCampaign(t), t);
});
test('arena 29.11 round 21 negative: a question about the price without the code keeps the campaign quote', async () => {
  const r = await runScenario({
    name: 'asks about no code', lead: TR_FOUNDER(WA_ONLY),
    customer: { whatsapp: ['Merhaba, Founder Pass fiyatı ne kadar?', 'Kampanya kodu olmadan fiyat ne kadar?', C.yes('Evet, bu fiyata bir Founder Pass alıyorum.'), C.bye()] },
  });
  assert.ok(!r.steps.some(s => s.step === 'terms_changed'), r.steps.map(s => s.step).join(' '));
  check(r).exactlyOneOrder({ tier: 'pass_founder', total: 231.2 }).noAudit();
});
