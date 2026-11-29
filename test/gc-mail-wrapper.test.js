'use strict';
// Live, 29.11 02:30 (cycle 5): the sandbox customer's e-mails carry a salutation and a signature
// ("Merhaba,\n\nSağ olun, şimdilik başka sorum yok.\n\nAslı"). The closing-line rule did not recognise them, so the
// agent answered every "thanks": 7 e-mails to one customer, a run that never went quiet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { isClosingLine, unwrapMail } = require('../src/gc/agent');

test('a closing line inside an e-mail wrapper is still a closing line (the exact live lines)', () => {
  for (const t of [
    'Merhaba, sağ olun, şimdilik başka sorum yok.\n\nAslı', 'Merhaba, teşekkürler, benim için bu konu tamam.\n\nAslı',
    'Sağ olun, şimdilik başka sorum yok.\n\nAslı', 'Teşekkürler, benim için bu konu tamam.\n\nAslı',
    'Merhaba,\n\nSağ olun, şimdilik başka sorum yok.\n\nİdil', 'Merhaba,\n\nTeşekkürler, benim için bu konu tamam.\n\nİdil',
    'Teşekkürler, görüşürüz.\n\nİdil', 'Teşekkürler, görüşürüz.', 'Merhaba Selin Hanım,\n\nÇok teşekkürler!\n\nCem Bilgin',
    "Hello,\n\nThanks, that's all for now.\n\nBest,\nJohn Smith", '👍',
  ]) assert.ok(isClosingLine(t), `not recognised as a closing line: ${JSON.stringify(t)}`);
});

test('content inside the wrapper is still content: a yes, a question, a stop, a bare greeting are not closing lines', () => {
  for (const t of [
    'Merhaba,\n\nOrtağım da onayladı; evet, alıyorum, devam edelim.\n\nİdil', 'Merhaba, fiyat ne kadar?\n\nAslı',
    'Merhaba. Founder Pass ile yatırımcı görüşmesi garanti mi?', 'Teşekkürler. Peki tarihler kesin mi?\n\nAslı', 'Merhaba',
    'Tamam, alıyorum.\n\nAslı', 'Lütfen bir daha yazmayın.\n\nAslı', 'Merhaba,\n\nFounder Pass\n\nAslı',
  ]) assert.ok(!isClosingLine(t), `wrongly a closing line: ${JSON.stringify(t)}`);
});

test('unwrapMail removes only the salutation and the signature; a message without them is unchanged', () => {
  assert.equal(unwrapMail('Merhaba,\n\nOrtağım da onayladı; evet, alıyorum, devam edelim.\n\nİdil'), 'Ortağım da onayladı; evet, alıyorum, devam edelim.');
  assert.equal(unwrapMail('Bu fiyat uygun. Evet, almak istiyorum, devam edelim.'), 'Bu fiyat uygun. Evet, almak istiyorum, devam edelim.');
  assert.equal(unwrapMail('Tamam\nFounder Pass'), 'Tamam\nFounder Pass', 'two lines of a chat message are not a letter');
  assert.equal(unwrapMail('Merhaba'), 'Merhaba');
});

// Same cycle, lead_016 (WhatsApp): the terms were presented in the first message; the customer then asked "Fiyat ne kadar?
// Bir indirim var mı?" twice and the model answered twice that the price "is not verified yet". The sale was lost.
const { runScenario, check, C } = require('../src/gc/lab');
const WA = { id: 'lead_pq1', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent: { voice: false, whatsapp: true, email: false } };
const doubtful = { rules: [{ customer: /Fiyat ne kadar/, draft: { customer_intent: 'question', next_move: 'answer',
  reply_text: 'Founder Pass’in güncel fiyatı ve size uygulanabilecek bir indirim olup olmadığı henüz doğrulanmadı. Net fiyatı paylaşabilmek için güncel kampanya uygunluğunu kontrol etmemiz gerekiyor.' } }] };

test('a direct price question with a server quote open gets the quote terms, never "the price is not verified yet"', async () => {
  const r = await runScenario({ name: 'price asked again', lead: WA, model: doubtful,
    customer: { whatsapp: ['Merhaba, kendime bir Founder Pass almak istiyorum. Fiyatı ve koşulları paylaşır mısınız?',
      'Fiyat ne kadar? Bir indirim var mı?', C.yes('Evet, bu fiyatla alıyorum.'), C.bye()] } });
  const lines = r.transcript.filter(t => t.who === 'agent').map(t => t.text);
  assert.ok(!lines.some(l => /doğrulanmadı|kontrol etmemiz gerekiyor/.test(l)), `a doubt about the price was sent:\n${lines.join('\n')}`);
  const afterAsk = r.transcript[r.transcript.findIndex(t => t.who === 'customer' && /Fiyat ne kadar/.test(t.text)) + 1];
  assert.match(afterAsk.text, /toplam \d+(?:[.,]\d+)? USD/, 'the answer to the price question carries the server total');
  check(r).exactlyOneOrder({ tier: 'pass_founder', quantity: 1 }).noAudit();
});

test('not a price question: the word "teklif" in a remark, or a question about the programme, adds no terms', async () => {
  const r = await runScenario({ name: 'no price asked', lead: WA,
    customer: { whatsapp: ['Merhaba, kendime bir Founder Pass almak istiyorum. Fiyatı ve koşulları paylaşır mısınız?',
      'Teklif için teşekkürler. Program ne zaman açıklanacak?', C.bye()] } });
  assert.ok(!r.steps.some(s => s.step === 'price_question_terms'), 'no terms forced into an answer about the programme');
});

// Live, cycles 7, 10, 13 (lead_018): the model did not answer in time, and to "the agenda seems unclear—what's planned?"
// the agent said "I don't know that yet … I will check with the organizers" although the agenda is in the server's data.
// The deterministic programme answer was rejected by the relevance check: it shared no word with the question.
test('model silent on the agenda question: the answer comes from the event data, in the customer\'s words, never "I don\'t know that yet"', async () => {
  for (const q of ['That helps; the agenda seems unclear—what’s planned?', 'That helps. The schedule seems unclear; what is planned?', 'Programın detayları net değil gibi; neler planlanıyor?']) {
    const silent = { async complete() { throw Object.assign(new Error('model timed out'), { code: 'LLM_TIMEOUT' }); } };
    const r = await runScenario({ name: `agenda, model down: ${q}`, lead: 'lead_018', llm: silent, customer: { voice: ['Evet, buyrun.', q, C.bye()] } });
    const reply = r.transcript[r.transcript.findIndex(t => t.who === 'customer' && t.text === q) + 1]?.text || '';
    assert.match(reply, /planned on the programme|planlanan oturumlar/, `${q}\n→ ${reply}`);
    assert.ok(!/I don't know that yet|henüz bilmiyorum/i.test(reply), reply);
  }
});

// The offline customer engine of 29.11 (e-mails with salutation and signature) exposed it: a price question inside the
// wrapper was not matched as a question, and the agent answered "I will check with the organizers".
test('a price question inside an e-mail wrapper is answered with the server quote, like the same question without the wrapper', async () => {
  const MAIL = { id: 'lead_mw1', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent: { voice: false, whatsapp: false, email: true } };
  const silent = { async complete() { throw Object.assign(new Error('model timed out'), { code: 'LLM_TIMEOUT' }); } };
  const r = await runScenario({ name: 'wrapped price question', lead: MAIL, llm: silent,
    customer: { email: ['Merhaba,\n\nFiyat ne kadar? Bir indirim var mı?\n\nAslı', C.bye()] } });
  const at = r.transcript.findIndex(t => t.who === 'customer' && /Fiyat ne kadar/.test(t.text));
  const reply = r.transcript[at + 1]?.text || '';
  assert.match(reply, /toplam \d+(?:[.,]\d+)? USD/, `the wrapped price question gets the quote:\n${reply}`);
  assert.ok(!/organizatör\S* teyit|kesin ayrıntıları ayrıca ileteceğim|doğrulanmış (?:bir )?bilgim yok/i.test(reply), reply);
});

// The wrapper is never removed at the price of an opt-out: a last line that looks like a signature but reads as a stop
// or a no stays, so the stop is heard.
test('unwrapMail never cuts off a stop or a refusal that sits where a signature would', () => {
  const { hardStop } = require('../src/gc/agent');
  for (const raw of ['Teşekkürler.\n\nStop', 'Merhaba,\n\nFiyat ne kadar?\n\nLütfen Yazmayın', 'Hello,\n\nThanks for the details.\n\nUnsubscribe', 'Merhaba,\n\nBilgi için teşekkürler.\n\nİlgilenmiyorum']) {
    const out = unwrapMail(raw);
    assert.equal(hardStop(out), hardStop(raw), `the stop reading of ${JSON.stringify(raw)} is unchanged`);
    if (hardStop(raw)) assert.equal(out, raw, 'nothing is cut from a message that carries a stop');
  }
  assert.equal(unwrapMail('Merhaba,\n\nFiyat ne kadar?\n\nAslı'), 'Fiyat ne kadar?');
});

test('a message that is only the opt-out word is a stop; the same word inside a sentence is not', () => {
  const { hardStop } = require('../src/gc/agent');
  for (const t of ['Stop', 'STOP', 'Stop.', 'Dur', 'DUR!', 'Lütfen durun.', 'Remove me', 'No more messages', 'Yeter']) assert.equal(hardStop(t), 'stop_channel', t);
  for (const t of ['Stop by our booth?', 'Dur bir dakika, fiyat ne kadar?', 'Yeterli bilgi aldım, teşekkürler; fiyat ne kadar?', 'Bu durumda fiyat ne olur?']) assert.equal(hardStop(t), null, t);
  assert.equal(unwrapMail('Teşekkürler.\n\nStop'), 'Teşekkürler.\n\nStop', 'a bare STOP in the signature place is kept');
});
