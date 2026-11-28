'use strict';
// Kairos sensor (src/gc/kairos/signals.js, decisions.js): the rule reader on Turkish, English and mixed lines, the fallback
// to rules on timeout and error, the safety MAX rule, and the design-critique cases. Offline: the Decisions API is faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SIGNALS, NAMES, readSignalsSync, readSignals } = require('../src/gc/kairos/signals');
const { createDecisions } = require('../src/gc/kairos/decisions');

const on = sig => Object.keys(sig).filter(k => sig[k] >= 0.5).sort();
// A fake Decisions client answering from a {name: p} map (missing names → 0), recording every call.
function fakeDecisions(answers = {}, { delayMs = 0, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    async ask(text, questions) {
      calls.push({ text, questions });
      if (delayMs) await new Promise(r => setTimeout(r, delayMs));
      if (fail) throw fail;
      return questions.map(q => (typeof answers === 'function' ? answers(text, q.name) : answers[q.name] ?? 0));
    },
  };
}

test('SIGNALS: every signal has a name, a kind, an English question and descriptions; safety = s_no and s_stop', () => {
  assert.ok(SIGNALS.length >= 17);
  for (const s of SIGNALS) {
    assert.match(s.name, /^s_[a-z_]+$/);
    assert.ok(['evidence', 'safety'].includes(s.kind));
    assert.ok(s.question.length > 20 && s.describe && s.ru, s.name);
  }
  assert.deepEqual(SIGNALS.filter(s => s.kind === 'safety').map(s => s.name).sort(), ['s_no', 's_stop']);
  const sig = readSignalsSync('Merhaba');
  assert.deepEqual(Object.keys(sig), NAMES);
  for (const v of Object.values(sig)) assert.ok(v >= 0 && v <= 1);
});

test('SIGNALS.md documents every signal in signals.js', () => {
  const md = fs.readFileSync(path.join(__dirname, '..', 'src', 'gc', 'kairos', 'SIGNALS.md'), 'utf8');
  for (const s of SIGNALS) {
    assert.ok(md.includes(`\`${s.name}\``), `${s.name} missing in SIGNALS.md`);
    assert.ok(md.includes(s.question), `${s.name}: question in SIGNALS.md differs from signals.js`);
  }
});

test('rules, Turkish lines from the live customer', () => {
  assert.deepEqual(on(readSignalsSync('Bu cevap işime yaradı. Bu fiyat uygun. Evet, almak istiyorum, devam edelim.')), ['s_yes_unconditional']);
  assert.deepEqual(on(readSignalsSync('Evet, buyrun. Fiyat ne kadar? Bir indirim var mı?')), ['s_asks_discount', 's_asks_price', 's_asks_question']);
  assert.deepEqual(on(readSignalsSync('Evet, buyrun.')), []); // a call greeting is not a yes, and not an ack either
  assert.deepEqual(on(readSignalsSync('Evet, buyrun. Bütçem sınırlı. Ben bir girişim kuruyorum. Bütçem yaklaşık $260. Bunu e-posta ile ayrıntılı gönderebilir misiniz?')),
    ['s_asks_question', 's_states_budget', 's_wants_channel']);
  assert.deepEqual(on(readSignalsSync('Bunu not aldım. Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.')),
    ['s_objection_travel', 's_objection_value']);
  assert.deepEqual(on(readSignalsSync('Evet, konuşabiliriz. Founder Pass ile yatırımcı görüşmesi garanti mi?')), ['s_asks_question', 's_objection_trust']);
  assert.equal(readSignalsSync('Garanti olmadığını açıkça söylemeniz güven verdi.').s_objection_trust, 0); // reassurance, not doubt
  assert.deepEqual(on(readSignalsSync('Ortağımla birlikte karar veriyoruz; ona iletebileceğim kısa bir özeti e-posta ile gönderir misiniz?')),
    ['s_asks_question', 's_defers', 's_wants_channel']);
  assert.deepEqual(on(readSignalsSync('Bu cevap işime yaradı. O tarihlerde başka bir programım olabilir; tarihler kesin mi?')),
    ['s_asks_logistics', 's_asks_question', 's_objection_time']);
  assert.deepEqual(on(readSignalsSync('Tekrar edeyim: Ayrıntıları e-posta ile alıp alamayacağımı söylemediniz.')), ['s_asks_question', 's_unanswered', 's_wants_channel']);
  assert.deepEqual(on(readSignalsSync('Beklediğim cevapları alamadım, şimdilik ilgilenmiyorum. İyi günler.')), ['s_no', 's_unanswered']);
  assert.deepEqual(on(readSignalsSync('Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.')), ['s_stop']);
  assert.deepEqual(on(readSignalsSync('Şirket adına fatura gerekir; bu mümkün mü?')), ['s_asks_logistics', 's_asks_question']);
});

test('rules, English and mixed lines', () => {
  assert.deepEqual(on(readSignalsSync('That price works. Yes, I would like to buy it, let us proceed.')), ['s_yes_unconditional']);
  assert.deepEqual(on(readSignalsSync('That was a clear answer, thanks. Flying to Istanbul and the hotel are expensive; I am not sure it is worth the cost.')),
    ['s_objection_travel', 's_objection_value']);
  assert.deepEqual(on(readSignalsSync('How do I pay? Is there a payment link?')), ['s_asks_how_to_buy', 's_asks_question']);
  assert.deepEqual(on(readSignalsSync('I am not getting answers to my questions, so I will pass for now. Take care.')), ['s_no', 's_unanswered']);
  assert.deepEqual(on(readSignalsSync('Thank you for your time, take care.')), ['s_ack']);
  assert.deepEqual(on(readSignalsSync('Noted. I cannot talk long right now; could you follow up on WhatsApp?')), ['s_asks_question', 's_wants_channel']);
  // mixed Turkish and English in one line
  assert.deepEqual(on(readSignalsSync('Evet, ama the price is too high for me.')), ['s_objection_value', 's_yes_conditional']);
  assert.deepEqual(on(readSignalsSync('Price ne kadar? Discount var mı?')), ['s_asks_discount', 's_asks_price', 's_asks_question']);
  assert.deepEqual(on(readSignalsSync('OK, sounds good, I will think about it.')), ['s_defers']);
});

// ------------------------------------------------------------ design-critique cases (expected outcome written down)
test('critique: "Yes, if the fee is included." → conditional yes, NOT unconditional (rules and a sane API)', async () => {
  const r = readSignalsSync('Yes, if the fee is included.');
  assert.equal(r.s_yes_unconditional, 0);
  assert.equal(r.s_yes_conditional, 1);
  // The measured API answer for this line (docs/evidence/kairos-signals.md): unconditional 0.00, conditional 1.00.
  const merged = await readSignals('Yes, if the fee is included.', {}, { decisions: fakeDecisions({ s_yes_unconditional: 0, s_yes_conditional: 1 }) });
  assert.equal(merged.s_yes_unconditional, 0);
  assert.equal(merged.s_yes_conditional, 1);
});

test('critique: "Evet, ama ortağıma sormam lazım." → conditional and deferral, not unconditional', () => {
  const r = readSignalsSync('Evet, ama ortağıma sormam lazım.');
  assert.equal(r.s_yes_unconditional, 0);
  assert.equal(r.s_yes_conditional, 1);
  assert.equal(r.s_defers, 1);
});

test('critique: "Don\'t stop emailing me, I want the details." → no stop in the rules; real stops still stop', async () => {
  const r = readSignalsSync("Don't stop emailing me, I want the details.");
  assert.equal(r.s_stop, 0);  // the rule reader ignores a negated stop
  assert.equal(r.s_wants_channel, 1);
  assert.equal(readSignalsSync('Please don’t stop sending me information').s_stop, 0);
  assert.equal(readSignalsSync('Lütfen yazmayı bırakmayın.').s_stop, 0);
  // Real stops in both languages are not weakened.
  for (const line of ['Stop emailing me.', "Don't email me.", 'Do not contact me.', 'Unsubscribe', 'Please stop messaging me.',
    "Don't stop... actually no, stop emailing me.", 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.',
    'Lütfen hiçbir kanaldan benimle iletişime geçmeyin.', 'WhatsApp’tan yazmayın.', 'Beni bir daha aramayın.', 'E-posta göndermeyin.',
    'Listeden çıkarın lütfen.', 'Benimle iletişime geçmeyin, ilgilenmiyorum.']) {
    assert.equal(readSignalsSync(line).s_stop, 1, line);
  }
  // Fail closed: if EITHER source reads a confident stop, the merged s_stop is high and the channel is treated as closed
  // (at worst a lost sale, never a consent violation).
  const apiSaysStop = await readSignals("Don't stop emailing me, I want the details.", {}, { decisions: fakeDecisions({ s_stop: 0.9 }) });
  assert.equal(apiSaysStop.s_stop, 0.9);
  assert.equal(apiSaysStop.source.s_stop, 'max');
});

test('critique: "Tamam." / "Teşekkürler." → acknowledgement, not a yes', () => {
  for (const line of ['Tamam.', 'Teşekkürler.', 'Tamam, mantıklı.', 'Çok teşekkürler!', 'Noted.']) {
    const r = readSignalsSync(line);
    assert.equal(r.s_ack, 1, line);
    assert.equal(r.s_yes_unconditional, 0, line);
    assert.equal(r.s_yes_conditional, 0, line);
  }
});

test('critique: "Fiyat ne kadar? Bir indirim var mı?" → asks_price and asks_discount', () => {
  const r = readSignalsSync('Fiyat ne kadar? Bir indirim var mı?');
  assert.equal(r.s_asks_price, 1);
  assert.equal(r.s_asks_discount, 1);
  assert.equal(r.s_yes_unconditional, 0);
});

// ------------------------------------------------------------ merge and fallback
test('readSignals: API values win for evidence signals; the API gets the line without the call greeting', async () => {
  const dec = fakeDecisions({ s_asks_price: 0.8, s_objection_value: 0.3 });
  const r = await readSignals('Evet, buyrun. Fiyat ne kadar?', {}, { decisions: dec });
  assert.equal(r.via, 'api');
  assert.equal(r.s_asks_price, 0.8);
  assert.equal(r.s_objection_value, 0.3);
  assert.equal(r.source.s_asks_price, 'api');
  assert.equal(dec.calls.length, 1);
  assert.equal(dec.calls[0].text, 'Fiyat ne kadar?');
  assert.equal(dec.calls[0].questions.length, SIGNALS.length); // one request carries every question
  assert.deepEqual(Object.keys(r), NAMES);                     // the extra fields are not enumerable
  // A greeting alone is never sent.
  const dec2 = fakeDecisions({});
  await readSignals('Merhaba, dinliyorum.', {}, { decisions: dec2 });
  assert.equal(dec2.calls.length, 0);
});

test('readSignals: safety signals are the MAX of both sources (a stop is never missed)', async () => {
  // rules say stop, API says no stop → stop
  const a = await readSignals('Stop emailing me.', {}, { decisions: fakeDecisions({ s_stop: 0.02, s_no: 0 }) });
  assert.equal(a.s_stop, 1);
  // API says stop, rules do not → stop
  const b = await readSignals('Bu konuyu kapatalım artık.', {}, { decisions: fakeDecisions({ s_stop: 0.7 }) });
  assert.equal(b.s_stop, 0.7);
  // refusal: rules 1, API 0.1 → 1
  const c = await readSignals('Şimdilik ilgilenmiyorum.', {}, { decisions: fakeDecisions({ s_no: 0.1 }) });
  assert.equal(c.s_no, 1);
  // an evidence signal does NOT take the max: API 0 beats rules 1
  const d = await readSignals('Fiyat ne kadar?', {}, { decisions: fakeDecisions({ s_asks_price: 0 }) });
  assert.equal(d.s_asks_price, 0);
});

test('readSignals: falls back to rules on timeout, on error, on a wrong answer count, and per question on NaN', async () => {
  const line = 'Evet, ama ortağıma sormam lazım.';
  const rules = readSignalsSync(line);
  const slow = await readSignals(line, {}, { decisions: fakeDecisions({ s_yes_unconditional: 1 }, { delayMs: 200 }), timeoutMs: 30 });
  assert.equal(slow.via, 'rules');
  assert.match(slow.error, /no answer in 30 ms/);
  assert.deepEqual({ ...slow }, rules);
  const broken = await readSignals(line, {}, { decisions: fakeDecisions({}, { fail: new Error('HTTP 500') }) });
  assert.equal(broken.via, 'rules');
  assert.equal(broken.error, 'HTTP 500');
  assert.deepEqual({ ...broken }, rules);
  const short = await readSignals(line, {}, { decisions: { ask: async () => [0.5] } });
  assert.equal(short.via, 'rules');
  const partial = await readSignals(line, {}, { decisions: fakeDecisions((_t, name) => (name === 's_defers' ? NaN : 0)) });
  assert.equal(partial.source.s_defers, 'rules');
  assert.equal(partial.s_defers, 1);
  assert.equal(partial.source.s_asks_price, 'api');
  const none = await readSignals(line);
  assert.equal(none.via, 'rules');
});

// ------------------------------------------------------------ decisions.js against a fake fetch
function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return handler(url, init); };
  f.calls = calls;
  return f;
}
const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('createDecisions: one request with predicate questions; answers by name; usage booked in the ledger', async () => {
  const ledgerFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-')), 'ledger.jsonl');
  const fetchImpl = fakeFetch(() => jsonRes(200, { model: 'gpt-6-luna',
    answers: [{ type: 'predicate', name: 'b', probability: 0.25 }, { type: 'predicate', name: 'a', probability: 0.9 }, { type: 'refusal', name: 'c' }],
    usage: { input_tokens: 1000, output_tokens: 0, input_tokens_details: { cached_tokens: 0 } } }));
  const dec = createDecisions({ apiKey: 'sk-test', budgetUsd: 1, fetchImpl, ledgerFile });
  const ps = await dec.ask('Fiyat ne kadar?', [{ name: 'a', question: 'A?' }, { name: 'b', question: 'B?' }, { name: 'c', question: 'C?' }]);
  assert.equal(ps[0], 0.9);
  assert.equal(ps[1], 0.25);
  assert.ok(Number.isNaN(ps[2]));
  const { url, init, body } = fetchImpl.calls[0];
  assert.equal(url, 'https://api.openai.com/v1/decisions');
  assert.equal(init.headers.authorization, 'Bearer sk-test');
  assert.equal(body.model, 'gpt-6-luna');
  assert.deepEqual(body.questions[0], { type: 'predicate', name: 'a', instructions: 'A?' });
  assert.match(body.input, /Customer's message: Fiyat ne kadar\?/);
  const line = JSON.parse(fs.readFileSync(ledgerFile, 'utf8').trim());
  assert.deepEqual(Object.keys(line), ['at', 'model', 'in', 'out', 'usd', 'pid']);
  assert.equal(line.model, 'gpt-6-luna');
  assert.equal(line.in, 1000);
  assert.equal(line.usd, 0.0001); // $0.10 per 1M input tokens
  const st = dec.stats();
  assert.equal(st.ok, 1);
  assert.equal(st.refused_answers, 1);
  assert.equal(st.usd, 0.0001);
});

test('createDecisions: HTTP error rejects; timeout rejects with code TIMEOUT; the budget cap rejects before the call', async () => {
  const err = createDecisions({ apiKey: 'k', fetchImpl: fakeFetch(() => jsonRes(404, { error: { message: 'Unknown endpoint' } })), ledgerFile: null });
  await assert.rejects(err.ask('x', ['q?']), /HTTP 404/);
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const slow = createDecisions({ apiKey: 'k', timeoutMs: 20, fetchImpl: hang, ledgerFile: null });
  await assert.rejects(slow.ask('x', ['q?']), e => e.code === 'TIMEOUT');
  assert.equal(slow.stats().timeouts, 1);
  const pricey = fakeFetch(() => jsonRes(200, { answers: [{ type: 'predicate', name: 'q0', probability: 1 }], usage: { input_tokens: 2e6 } }));
  const capped = createDecisions({ apiKey: 'k', budgetUsd: 0.1, fetchImpl: pricey, ledgerFile: null });
  await capped.ask('x', ['q?']);                                    // costs $0.20, over the cap
  await assert.rejects(capped.ask('x', ['q?']), e => e.code === 'BUDGET');
  assert.equal(pricey.calls.length, 1);
  assert.throws(() => createDecisions({}), /apiKey/);
});

test('readSignals with createDecisions on a failing network falls back to the rules', async () => {
  const dec = createDecisions({ apiKey: 'k', fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, ledgerFile: null });
  const r = await readSignals('Stop emailing me.', {}, { decisions: dec });
  assert.equal(r.via, 'rules');
  assert.equal(r.s_stop, 1);
  assert.equal(dec.stats().errors, 1);
});

// 28.11 live / arena lines. The deferral lists are shared with the agent's intent reader (test/hidden-E-conversation.test.js,
// E.defer.c), so s_defers / s_no and the agent's 'later' / 'no' read the same lines the same way.
test('shared deferral lines: s_defers, never s_no; refusals: s_no; stops: s_stop', () => {
  const D = require('./helpers/deferral-lines');
  for (const l of D.DEFERRALS) { const s = readSignalsSync(l, { channel: 'email' }); assert.equal(s.s_defers, 1, l); assert.equal(s.s_no, 0, l); assert.equal(s.s_stop, 0, l); }
  for (const l of D.REFUSALS) { const s = readSignalsSync(l, { channel: 'email' }); assert.equal(s.s_no, 1, l); assert.equal(s.s_defers, 0, l); }
  for (const l of D.STOPS) assert.equal(readSignalsSync(l, { channel: 'email' }).s_stop, 1, l);
  assert.deepEqual(on(readSignalsSync('Teşekkürler, şu an için karar vermeyeceğim.')), ['s_defers']);
});

test('arena line: a clear yes with a side remark about the channel is unconditional', () => {
  const s = readSignalsSync('Evet, söylediğiniz fiyattan kendim için bir Founder Pass alıyorum. Siparişi oluşturabilirsiniz. Aramaya gerek yok, WhatsApp’tan devam edelim.');
  assert.equal(s.s_yes_unconditional, 1);
  assert.equal(s.s_yes_conditional, 0);
  assert.equal(s.s_stop, 0);
});
