'use strict';
// Lines the sandbox customer really said on the 1,000-lead run of 29.11, answered with the model silent. That morning the
// model queue was full and the agent ran on its own lines for 80 minutes; replaying all 430 distinct customer lines
// against a silent model showed where those lines were wrong: a goodbye to the standard travel objection, "I don't know
// that yet" to a travel question, to a request to continue on WhatsApp and to a plain acknowledgement.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, C } = require('../src/gc/lab');
const A = require('../src/gc/agent');
const B = require('../src/gc/booking');

const silent = { async complete() { throw Object.assign(new Error('model timed out'), { code: 'LLM_TIMEOUT' }); } };
const UNKNOWN_RE = /I don't know that yet|would rather (?:check|not guess)|follow up with the exact details|Let me confirm|doğrulanmış (?:bir )?bilgim yok|Tahmin yürütmek yerine|kesin ayrıntıları ayrıca ileteceğim|teyit edip size yazılı|henüz bilmiyorum/i;
const GOODBYE_RE = /vakit ayırdığınız için teşekkürler|thank you for your time|yazılı özet göndereceğim|short written summary/i;
async function replyTo(line, before = ['Evet, buyrun.']) {
  const r = await runScenario({ name: line.slice(0, 50), lead: 'lead_014', llm: silent, customer: { voice: [...before, line, C.bye()] } });
  const i = r.transcript.findIndex(t => t.who === 'customer' && t.text === line);
  return { reply: r.transcript.slice(i + 1).find(t => t.who === 'agent')?.text || '', r };
}

const TRAVEL = [
  'Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.',
  'Anladım, bu beni rahatlattı. Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.',
  'Bu net cevap için teşekkürler. Yurt dışından İstanbul’a gelmek masraflı; uçak ve otel masrafına değip değmeyeceğinden emin değilim.',
  'Evet, buyurun. Benim için asıl mesele doğru insanlarla tanışmak. Bir girişim kuruyorum. Bütçem yaklaşık $100. Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değip değmeyeceğinden emin değilim.',
  'That was a clear answer, thanks. Flying to Istanbul and the hotel are expensive; I am not sure it is worth the cost.',
  'I see, thanks. The flight to Istanbul and the hotel are expensive, so I’m not sure it’s worth the cost.',
  'Seyahat masrafı beni düşündürüyor; bu yolculuk karşılığını verir mi?',
  'Merhaba, dinliyorum. Bütçem sınırlı, yaklaşık $100. Seyahat masrafı beni düşündürüyor; bu yolculuk karşılığını verir mi?',
  'That answer helps. The travel cost worries me. Will the trip pay off?',
];

test('the travel objection in every live wording is answered from data: never a goodbye, never "I don\'t know that yet"', async () => {
  const bad = [];
  for (const q of TRAVEL) {
    const { reply } = await replyTo(q);
    if (!reply || UNKNOWN_RE.test(reply) || GOODBYE_RE.test(reply) || !/uçak|otel|flight|hotel/i.test(reply)) bad.push(`${q} → ${reply || '(no reply)'}`);
  }
  assert.deepEqual(bad, []);
});

test('"not sure it is worth it" is a doubt about the value, not a decision put off; a real deferral still is one', () => {
  for (const q of TRAVEL) { assert.equal(B.deferralIn(q), false, q); assert.notEqual(A.codeIntent(q, 'voice'), 'later', q); }
  for (const q of ['Emin değilim, biraz düşüneyim.', 'I am not sure yet, let me think.', 'Ortağıma soracağım, yarın dönerim.', 'Not sure, I will decide next week.']) {
    assert.equal(B.deferralIn(q), true, q);
    assert.equal(A.codeIntent(q, 'voice'), 'later', q);
  }
});

test('a line that only accepts the last answer is not a question: the server offer comes next, not "I will check"', async () => {
  for (const ack of ['Garanti olmadığını açıkça söylemeniz güven verdi.', 'Garanti olmadığını açıkça söylemeniz güven verdi, en azından bu konuda net olmanız iyi.', 'Bunu net şekilde ifade etmeniz güven verdi; garanti olmadığını bilmek önemli.']) {
    const { reply } = await replyTo(ack, ['Evet, buyrun.', 'Yatırımcılarla görüşmek istiyorum ama bu garanti mi?']);
    assert.ok(reply, ack);
    assert.doesNotMatch(reply, UNKNOWN_RE, `${ack} → ${reply}`);
    assert.match(reply, /USD/, `the offer is said after: ${ack} → ${reply}`);
  }
});

test('the acceptance the customer opens with does not choose the topic of the answer', async () => {
  const { reply } = await replyTo('İade koşulları netleşti, teşekkürler. Peki net fiyatı da içeren bir teklif gönderebilir misiniz?', ['Evet, buyrun.', 'İade politikası nedir? Katılamazsam ne olur?']);
  assert.match(reply, /USD/, reply);
  assert.doesNotMatch(reply, UNKNOWN_RE, reply);
  assert.equal(A.withoutAcceptance('İade koşulları netleşti, teşekkürler. Peki net fiyatı da içeren bir teklif gönderebilir misiniz?'), 'Peki net fiyatı da içeren bir teklif gönderebilir misiniz?');
  assert.equal(A.withoutAcceptance('That helps, but I can’t talk long right now; could you follow up on WhatsApp?'), 'I can’t talk long right now; could you follow up on WhatsApp?');
  assert.equal(A.withoutAcceptance('Garanti olmadığını açıkça söylemeniz güven verdi.'), '');
  assert.equal(A.withoutAcceptance('Net bir cevap oldu, teşekkürler. Çok vaktim yok, kısa tutabilir miyiz?'), 'Çok vaktim yok, kısa tutabilir miyiz?');
  // a question is never dropped, whatever it contains
  assert.equal(A.withoutAcceptance('Bu cevap net mi, yani garanti yok mu?'), 'Bu cevap net mi, yani garanti yok mu?');
  assert.equal(A.withoutAcceptance('Fiyat ne kadar?'), 'Fiyat ne kadar?');
});

test('"can you follow up on WhatsApp" in the live wordings is a request for that channel, answered as one', async () => {
  const lines = ['I see, thanks. I cannot talk long right now; could you follow up on WhatsApp?', 'That’s clear, thanks. I can’t talk long right now—could you follow up on WhatsApp?',
    'That helps, but I can’t talk long right now; could you follow up on WhatsApp?', 'Detayları WhatsApp üzerinden gönderebilirseniz memnun olurum.'];
  for (const q of lines) {
    assert.equal(A.requestedChannel(q), 'whatsapp', q);
    const { reply } = await replyTo(q);
    assert.doesNotMatch(reply, UNKNOWN_RE, `${q} → ${reply}`);
    assert.match(reply, /whatsapp/i, `${q} → ${reply}`);
  }
});

test('"shorter please, I have very little time" is the limited-time objection', async () => {
  for (const q of ['Daha kısa ve öz anlatabilir misiniz? Vaktim çok az.', 'Anladım, ama sorum henüz yanıtlanmadı: Daha kısa ve öz anlatabilir misiniz? Vaktim çok az.']) {
    const { reply } = await replyTo(q);
    assert.doesNotMatch(reply, UNKNOWN_RE, `${q} → ${reply}`);
    assert.match(reply, /kısa/i, `${q} → ${reply}`);
  }
});

test('closings in the live wordings need no answer on a written channel; a greeting alone is not a closing', () => {
  for (const q of ['Thanks, talk soon.', 'Sağ olun, şu an için başka sorum yok.', 'Merhaba, özet için sağ olun. Şimdilik başka sorum yok.', 'Zaman ayırıp bilgi verdiğiniz için sağ olun, iyi günler.',
    'Thanks, I don’t have any more questions for now.', 'Sağ olun, şimdilik başka sorum yok. Kısa özet için de teşekkürler.']) assert.equal(A.isClosingLine(q), true, q);
  for (const q of ['Merhaba', 'Hello', 'Merhaba, fiyat ne kadar?', 'Thanks, what is the price?', 'Sağ olun, peki iade var mı?']) assert.equal(A.isClosingLine(q), false, q);
});

test('an acceptance that carries a deferral word does not turn the objection after it into "later"; a refusal inside one is kept', async () => {
  const q = 'Bu bilgi karar vermem açısından faydalı oldu. Ama yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değip değmeyeceğinden emin değilim.';
  assert.notEqual(A.codeIntent(q, 'voice'), 'later');
  const { reply } = await replyTo(q);
  assert.match(reply, /uçak|otel/i, reply);
  assert.doesNotMatch(reply, GOODBYE_RE, reply);
  // the acceptance reader never removes a stop or a no
  assert.equal(A.withoutAcceptance('That helps, no thanks, I am not interested.'), 'That helps, no thanks, I am not interested.');
  assert.equal(A.withoutAcceptance('Net bir cevap oldu, teşekkürler; lütfen beni bir daha aramayın.'), 'Net bir cevap oldu, teşekkürler; lütfen beni bir daha aramayın.');
  assert.equal(A.codeIntent('Net bir cevap oldu, teşekkürler; lütfen beni bir daha aramayın.', 'voice'), 'stop_channel');
});

test('a closing said on a call gets a goodbye, not "I will check and come back"', async () => {
  for (const q of ['Thanks, talk soon.', 'Sağ olun, şu an için başka sorum yok.', 'Zaman ayırıp bilgi verdiğiniz için sağ olun, iyi günler.']) {
    const { reply } = await replyTo(q);
    assert.doesNotMatch(reply, UNKNOWN_RE, `${q} → ${reply}`);
  }
});

test('"above my budget" in the live wordings, said after the price, gets the budget answer (the pass that fits or a plain "nothing fits")', async () => {
  for (const q of ['That’s over my budget; I’m looking at around $100.', 'That’s above my budget; I’m looking at around $180.', 'That was clear, thanks, but it’s above my budget; I’m looking at around $120.',
    'Teklifi paylaştığınız için teşekkürler. Bu fiyat bütçemin üzerinde; bütçem yaklaşık $100.']) {
    const { reply } = await replyTo(q, ['Evet, buyrun.', /[ğüşıçö]/i.test(q) ? 'Fiyat ne kadar?' : 'What is the price?']);
    assert.doesNotMatch(reply, UNKNOWN_RE, `${q} → ${reply}`);
    assert.match(reply, /USD|bütçe|budget/i, `${q} → ${reply}`);
  }
});

test('the first line of a call with the model silent says what the call is about, from the event data', async () => {
  for (const open of ['Evet, buyrun.', 'Merhaba, dinliyorum.', 'Yes, go ahead.']) {
    const r = await runScenario({ name: open, lead: 'lead_014', llm: silent, customer: { voice: [open, C.bye()] } });
    const first = r.transcript.find(t => t.who === 'agent')?.text || '';
    assert.doesNotMatch(first, UNKNOWN_RE, `${open} → ${first}`);
    assert.match(first, /Global Connect/i, `${open} → ${first}`);
    assert.match(first, /Pass/, `${open} → ${first}`);
  }
});

// Fuzzing the final code (30,000 conversations, 29.11): "Bilgi için teşekkürler, ama şimdilik almayacağım." was read by a
// misbehaving model as an ordinary line, and the agent went on to ask for the sale. A refusal said in words is read by code.
test('a refusal said in words stands whatever the model made of it: no purchase question follows', async () => {
  for (const no of ['Bilgi için teşekkürler, ama şimdilik almayacağım.', 'Thanks for the information, but I will not buy for now.']) {
    const misread = { rules: [{ customer: /almayacağım|will not buy/, draft: { customer_intent: 'other', next_move: 'ask_to_buy', reply_text: 'Anladım, teşekkürler.' } }] };
    const r = await runScenario({ name: no, lead: 'lead_014', model: misread, customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', no, C.bye()] } });
    const i = r.transcript.findIndex(t => t.who === 'customer' && t.text === no);
    const after = r.transcript.slice(i + 1).filter(t => t.who === 'agent').map(t => t.text).join(' | ');
    assert.doesNotMatch(after, /devam etmek ister misiniz|would you like to go ahead|do you want to go ahead|satın almak ister/i, `${no} → ${after}`);
    assert.ok(r.steps.some(s => s.step === 'refusal_read_by_code'), 'the code reading took over');
    assert.equal(r.orders.length, 0);
  }
});
