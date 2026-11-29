'use strict';
// Fuzz on the final code (103k, 29.11 morning): the commonest I10 miss. The customer asks for the details on the very
// written channel she writes on ("Bunları WhatsApp’tan yazar mısınız? Orada bakarım.", "Bunu e-posta ile ayrıntılı
// gönderebilir misiniz?" — standard objections `follow_up_after_whatsapp` / `wants_email_details` of the sandbox
// customer). The agent sent "Ayrıntılar: Founder Pass … toplam 231.20 USD …" without a word saying it was doing what was
// asked: the engine accepts that answer by the channel word, so it counted as a miss. Rule: the details message opens by
// saying, in the present tense and naming the channel, that these are the details asked for; never a promise for later.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C } = require('../src/gc/lab');
const G = require('../src/gc/guard');
const CH = require('../src/gc/channels');

const WA = { id: 'lead_dh1', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent: { voice: false, whatsapp: true, email: false } };
const EM = { id: 'lead_dh2', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent: { voice: false, whatsapp: false, email: true } };
const replyTo = (r, re) => r.transcript[r.transcript.findIndex(t => t.who === 'customer' && re.test(t.text)) + 1];

test('details asked for on this written channel: the reply names the channel, says it is sending them now, and carries the terms', async () => {
  for (const [lead, ch, ask, word] of [
    [WA, 'whatsapp', 'Bunları WhatsApp’tan yazar mısınız? Orada bakarım.', /WhatsApp/],
    [WA, 'whatsapp', 'Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?', /WhatsApp/],
    [WA, 'whatsapp', 'Detayları WhatsApp ile gönderirseniz memnun olurum.', /WhatsApp/],
    [EM, 'email', 'Bunu e-posta ile ayrıntılı gönderebilir misiniz?', /e-posta/],
  ]) {
    const r = await runScenario({ name: `details here: ${ask}`, lead,
      customer: { [ch]: ['Merhaba, Founder Pass hakkında bilgi alabilir miyim?', ask, C.bye()] } });
    const reply = replyTo(r, new RegExp(ask.slice(0, 12)));
    assert.ok(reply && reply.who === 'agent', `no reply to ${ask}`);
    assert.match(reply.text, word, `${ask}\n→ ${reply.text}`);
    assert.match(reply.text, /toplam \d+(?:[.,]\d+)? USD/, `the details carry the server terms: ${reply.text}`);
    assert.equal(G.promiseSentences(reply.text).length, 0, `a promise for later instead of the action: ${reply.text}`);
    check(r).noAudit();
  }
});

test('the channel lead-in is only for a request on this channel: plain details and a request elsewhere keep their text', () => {
  const terms = 'Founder Pass, 1 bilet: toplam 289 USD';
  assert.ok(CH.detailsText('tr', terms).startsWith('Ayrıntılar:'), 'without a channel, no lead-in');
  assert.match(CH.detailsText('tr', terms, 'whatsapp'), /^Tabii, ayrıntıları burada, WhatsApp’tan yazıyorum\. Ayrıntılar:/);
  assert.match(CH.detailsText('en', terms, 'email'), /^Sure, here are the details by e-mail\. The details:/);
  for (const l of ['tr', 'en']) for (const ch of ['whatsapp', 'email']) assert.ok(!G.isPromise(CH.detailsText(l, terms, ch).split('.')[0]), `${l}/${ch} lead-in reads as a promise`);
});

test('a question that is not a channel request gets no "here are the details" line', async () => {
  const r = await runScenario({ name: 'no request', lead: WA,
    customer: { whatsapp: ['Merhaba, Founder Pass hakkında bilgi alabilir miyim?', 'İade politikası nedir?', C.bye()] } });
  const lines = r.transcript.filter(t => t.who === 'agent').map(t => t.text);
  assert.ok(!lines.some(l => /WhatsApp’tan yazıyorum|here are the details/.test(l)), lines.join('\n'));
});

// Same fuzz run (seed 1249901714): the engine's re-ask of the WhatsApp request ("Galiba sorumu kaçırdınız: Detayları
// WhatsApp’tan gönderip göndermeyeceğinizi söylemediniz.") was not read as a request: the model answered "Tabii,
// detayları WhatsApp’tan yazacağım." and nothing followed (a promise without the action), then a fallback line.
test('the re-ask of a channel request is the request: on that channel the reply carries the details, never a bare promise', async () => {
  for (const reask of ['Galiba sorumu kaçırdınız: Detayları WhatsApp’tan gönderip göndermeyeceğinizi söylemediniz.',
    'I think you missed my question: you did not say whether you will send the details on WhatsApp.']) {
    const r = await runScenario({ name: `re-ask: ${reask}`, lead: WA,
      customer: { whatsapp: ['Merhaba, Founder Pass hakkında bilgi alabilir miyim?', reask, C.bye()] } });
    const reply = replyTo(r, /söylemediniz|did not say/);
    assert.ok(reply && reply.who === 'agent', 'no reply to the re-ask');
    assert.match(reply.text, /WhatsApp/, reply.text);
    assert.match(reply.text, /(?:toplam|total) \d+(?:[.,]\d+)? USD|\d+(?:[.,]\d+)? USD total/, `the details carry the server terms: ${reply.text}`);
    assert.equal(G.promiseSentences(reply.text).length, 0, reply.text);
  }
});

test('words that only mention a channel are no request (a refusal, a remark, a stop)', () => {
  const { requestedChannel } = require('../src/gc/agent');
  for (const t of ['WhatsApp’tan yazmayacağınızı biliyorum.', 'Bunu WhatsApp’tan yazmayın.', 'E-postayı okudum, teşekkürler.', 'I wonder whether you read my e-mail.'])
    assert.equal(requestedChannel(t), null, t);
});

// Seed 1249904260: asked on e-mail for the details on WhatsApp (no WhatsApp consent) after the order; the line "WhatsApp’tan
// size ulaşma iznim yok; ayrıntıları e-posta ile göndereceğim." was dropped as an unscheduled promise and only "Ayrıntılar: …"
// went out. In the message that carries the details the line is said in the present tense.
test('details asked for on a channel without consent: the e-mail that carries them says so, in the present tense', async () => {
  for (const pre of [[], [C.yes('Bu fiyat uygun. Evet, satın almak istiyorum, devam edelim.')]]) {
    const r = await runScenario({ name: 'instead', lead: EM,
      customer: { email: ['Merhaba, Founder Pass fiyatı nedir?', ...pre, 'Detayları WhatsApp ile gönderirseniz memnun olurum.', C.bye()] } });
    const reply = replyTo(r, /^Detayları WhatsApp ile/);
    assert.match(reply.text, /WhatsApp’tan size ulaşma iznim yok; ayrıntıları bu e-postayla gönderiyorum\./, reply.text);
    assert.match(reply.text, /toplam \d+(?:[.,]\d+)? USD/, reply.text);
    assert.equal(G.promiseSentences(reply.text).length, 0, reply.text);
    check(r).noAudit();
  }
});

// Seed 1249901720: asked twice on WhatsApp for the details; the second details message was identical to the first, so the
// no-repeat rule turned it into "Teşekkür ederim … kesin ayrıntıları ayrıca ileteceğim." (no channel word, a promise).
test('the details asked for twice on one channel: both replies carry them and name the channel, never the same text twice', async () => {
  const r = await runScenario({ name: 'details twice', lead: WA,
    customer: { whatsapp: ['Detayları WhatsApp ile gönderirseniz memnun olurum.', 'Bu cevap işime yaradı. Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?', C.bye()] } });
  const a = replyTo(r, /^Detayları WhatsApp ile/), b = replyTo(r, /^Bu cevap işime/);
  for (const x of [a, b]) { assert.match(x.text, /WhatsApp/, x.text); assert.match(x.text, /toplam \d+(?:[.,]\d+)? USD/, x.text); assert.equal(G.promiseSentences(x.text).length, 0, x.text); }
  assert.notEqual(a.text, b.text);
});

// Seed 1249906560: in one call the customer asked for the details on WhatsApp and then by e-mail; only the e-mail recap
// went out, the WhatsApp request was never honoured. Each consented channel asked for in the call gets them once.
test('a call with requests for WhatsApp and e-mail: one recap on each; a single request gets a single recap', async () => {
  const ALL = { id: 'lead_dh3', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent: { voice: true, whatsapp: true, email: true } };
  const recapsOf = r => r.transcript.filter(t => t.who === 'agent' && t.channel !== 'voice' && /görüşmemizin kısa özeti|summary of our call/.test(t.text)).map(t => t.channel).sort();
  const r = await runScenario({ name: 'two channels asked', lead: ALL,
    customer: { voice: ['Evet, buyrun.', C.request('whatsapp'), C.request('email'), C.bye()], written: [C.bye(), C.bye()] } });
  assert.deepEqual(recapsOf(r), ['email', 'whatsapp']);
  check(r).noAudit();
  const one = await runScenario({ name: 'one channel asked', lead: ALL, customer: { voice: ['Evet, buyrun.', C.request('email'), C.bye()], written: [C.bye()] } });
  assert.deepEqual(recapsOf(one), ['email']);
});
