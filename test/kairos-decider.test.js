'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../src/gc/kairos/twin-model');
const trace = require('../src/gc/kairos/trace');
const { createDecider, labelText, labelByRules, closedByCustomer } = require('../src/gc/kairos/decider');
const X = require('./kairos-twin-fixtures');

const twin = T.fitTwin(X.genRows(X.MIX));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-dec-'));
const readLines = (dir, run) => fs.readFileSync(path.join(dir, `${run}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l));
// Fake signal reader (builder A's role): a buying question, a deferral, an objection.
const readSignals = async text => ({
  s_asks_how_to_buy: /nasıl alabilirim|how do i (?:buy|pay)|fiyat/i.test(text) ? 1 : 0,
  s_defers: /sonra|later|düşüneyim/i.test(text) ? 1 : 0,
  s_objection_value: /pahalı|değer mi|expensive/i.test(text) ? 1 : 0,
  s_ack: /tamam|anladım/i.test(text) ? 1 : 0,
});
const mk = (o = {}) => createDecider({ weights: X.WEIGHTS, twin, readiness: X.logistic, readSignals, seed: 5, now: () => '2026-11-29T01:00:00.000Z', ...o });
const ctx = (o = {}) => ({ runId: 'run_t1', leadId: 'lead_014', channel: 'voice', turn: 3, turnsLeft: 4, customerText: 'Tamam. Bileti nasıl alabilirim?', msgId: 'm12',
  intent: 'question', legacyMove: 'answer', legalMoves: ['discover', 'answer', 'ask_to_buy', 'follow_up', 'end'],
  features: { n_turn: 3, turns_left: 4, n_misses: 0, quote_open: 1, terms_presented: 0, asked: 0, ch_voice: 1 }, quote: { quote_id: 'q_1', total_usd: 231.2 }, lang: 'tr', ...o });

test('decide returns a legal move, a readable why, readiness and foresight; the trace line validates', async () => {
  const dir = tmp();
  const d = mk({ traceDir: dir });
  const r = await d.decide(ctx());
  assert.ok(ctx().legalMoves.includes(r.move));
  assert.match(r.why, /^readiness 0\.\d\d is (above|at|below) the 0\.\d\d line with 4 turns left: .*\$\d+ against \$\d+/);
  assert.ok(r.readiness.p > 0.5, 'a buying question lifts readiness');
  assert.ok(r.readiness.contrib.some(c => c.signal === 's_asks_how_to_buy' && c.msg_id === 'm12' && c.quote.includes('nasıl alabilirim')));
  const [line] = readLines(dir, 'run_t1');
  assert.deepEqual(trace.validateTurn(line), []);
  assert.equal(line.channel, 'call');
  assert.equal(line.mode, 'shadow');
  assert.equal(line.legacy_move, 'answer');
  assert.equal(line.offer.quote_id, 'q_1');
  assert.equal(line.decision.move, r.move);
  assert.ok(line.foresight.candidates.filter(c => !c.blocked).length <= 3);
  assert.ok(line.foresight.candidates.some(c => c.id === line.decision.chosen));
  assert.ok(line.prediction.next_customer && line.prediction.next_customer_en);
});

test('decide is deterministic for a seed', async () => {
  const a = await mk({ trace: false }).decide(ctx());
  const b = await mk({ trace: false }).decide(ctx());
  assert.equal(a.move, b.move);
  assert.equal(a.why, b.why);
  assert.deepEqual({ ...a.foresight, ms: 0 }, { ...b.foresight, ms: 0 });
});

test('asks with a high readiness and one turn left; waits on an objection with time left', async () => {
  const d = mk({ trace: false });
  const ask = await d.decide(ctx({ leadId: 'l_a', turnsLeft: 1, features: { ...ctx().features, turns_left: 1 } }));
  assert.equal(ask.move, 'ask_to_buy');
  assert.equal(ask.record.offer.fired, true);
  const wait = await d.decide(ctx({ leadId: 'l_b', customerText: 'Açıkçası pahalı, gelmeye değer mi?' }));
  assert.notEqual(wait.move, 'ask_to_buy');
  assert.match(wait.why, /below the/);
});

test('observe appends an outcome line and feeds the customer-type posterior', async () => {
  const dir = tmp();
  const d = mk({ traceDir: dir });
  await d.decide(ctx());
  const o = d.observe(ctx(), { msgId: 'm13', customerText: 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.' });
  assert.deepEqual(trace.validateOutcome(o), []);
  assert.equal(o.actual_label, 'stop');
  assert.equal(d.observe(ctx(), { msgId: 'm13', customerText: 'x' }), null, 'one outcome per decision');
  const lines = readLines(dir, 'run_t1');
  assert.equal(lines.length, 2);
  assert.equal(lines[1].kind, 'outcome');
  assert.equal(lines[1].turn, 3);
  assert.equal(lines[1].actual_msg_id, 'm13');
  assert.equal(typeof lines[1].hit, 'boolean');
  // The next decision sees the opt-out type in front.
  const next = await d.decide(ctx({ turn: 4, msgId: 'm14', customerText: 'Tamam.' }));
  assert.equal(next.foresight.hypotheses[0].label, 'opt-out');
});

test('an unobserved previous turn is labelled from the next decision\'s customer text', async () => {
  const dir = tmp();
  const d = mk({ traceDir: dir });
  await d.decide(ctx());
  await d.decide(ctx({ turn: 4, msgId: 'm14', customerText: 'Bu fiyat uygun. Evet, satın almak istiyorum, devam edelim.' }));
  const lines = readLines(dir, 'run_t1');
  assert.deepEqual(lines.map(l => l.kind || 'turn'), ['turn', 'outcome', 'turn']);
  assert.equal(lines[1].actual_label, 'yes');
  for (const l of lines) assert.deepEqual(l.kind ? trace.validateOutcome(l) : trace.validateTurn(l), []);
});

test('a spent ask shows the blocked candidate in the trace', async () => {
  const dir = tmp();
  const d = mk({ traceDir: dir });
  const r = await d.decide(ctx({ legalMoves: ['answer', 'follow_up', 'end'], features: { ...ctx().features, asked: 1, terms_presented: 1 } }));
  assert.notEqual(r.move, 'ask_to_buy');
  const [line] = readLines(dir, 'run_t1');
  assert.deepEqual(trace.validateTurn(line), []);
  assert.equal(line.offer.tokens_left, 0);
  assert.equal(line.foresight.candidates.filter(c => c.blocked).length, 1);
});

test('with the real signals.js and belief.js (no injection) the trace still validates', async () => {
  const dir = tmp();
  const d = createDecider({ twin, traceDir: dir, seed: 5 });
  const r = await d.decide(ctx({ customerText: 'Bileti nasıl alabilirim? Ödeme linki gönderir misiniz?' }));
  assert.ok(r.foresight, r.why);
  assert.ok(ctx().legalMoves.includes(r.move));
  const [line] = readLines(dir, 'run_t1');
  assert.deepEqual(trace.validateTurn(line), []);
  for (const c of line.readiness.contrib) assert.ok(Math.abs(c.delta) <= 1, 'delta is a share of 1, not points');
});

test('no weights or no twin: the legacy move and "no model loaded"', async () => {
  for (const o of [{ weights: null }, { twin: null }, { weights: null, twin: null }]) {
    const r = await mk({ trace: false, ...o }).decide(ctx({ legacyMove: 'discover' }));
    assert.equal(r.move, 'discover');
    assert.match(r.why, /no model loaded/);
    assert.equal(r.foresight, null);
  }
});

test('failures never reach the agent', async () => {
  const boom = mk({ trace: false, readiness: () => { throw new Error('bad weights'); } });
  const r = await boom.decide(ctx({ legacyMove: 'answer' }));
  assert.equal(r.move, 'answer');
  assert.match(r.why, /kairos error/);
  const badSignals = mk({ trace: false, readSignals: async () => { throw new Error('api down'); } });
  assert.ok((await badSignals.decide(ctx())).foresight, 'signal failure falls back to no signals');
  const unwritable = mk({ traceDir: '/dev/null/nope' });
  assert.ok((await unwritable.decide(ctx())).move, 'a failed trace write is swallowed');
  assert.equal(trace.writeTurn('/dev/null/nope', { run_id: 'x' }), null);
});

test('the validator catches format breaks', () => {
  assert.ok(trace.validateTurn({}).length > 5);
  const good = { v: 1, run_id: 'r', lead_id: 'l', turn: 1, at: '2026-11-29T00:00:00Z', channel: 'call', mode: 'shadow', legacy_move: null,
    lead_name: 'Elif Kaya', customer_line: 'Fiyat ne kadar?', customer_line_en: 'How much is it?',
    readiness: { p: 0.5, prev: null, threshold: 0.7, contrib: [] }, offer: { tokens_left: 1, fired: false, quote_id: null },
    decision: { move: 'answer', chosen: 'c1', reason: 'x' },
    foresight: { engine: 'local_twin', n_futures: 1, n_messages: 2, ms: 1, candidates: [{ id: 'c1', move: 'answer', text: 't', text_en: 't', blocked: null, score: 0.1,
      outcomes: { buy: 0.5, think: 0.5, leave: 0, opt_out: 0, violation: 0 }, personas: [{ id: 'h1', label: 'x', weight: 1, outcome: 'buy', path: [{ by: 'customer', text: 'a', text_en: 'a' }] }] }] },
    prediction: { next_customer: null, next_customer_en: null, actual_msg_id: null, hit: null } };
  assert.deepEqual(trace.validateTurn(good), []);
  assert.ok(trace.validateTurn({ ...good, channel: 'voice' }).length === 1);
  assert.ok(trace.validateTurn({ ...good, decision: { ...good.decision, chosen: 'c9' } }).length === 1);
  assert.deepEqual(trace.validateTurn({ ...good, lead_name: null, customer_line: null, customer_line_en: null }), []);
  const { customer_line, ...noLine } = good; // eslint-disable-line no-unused-vars
  assert.equal(trace.validateTurn(noLine).length, 1, 'customer_line is a required key (null when unknown)');
  assert.equal(trace.validateTurn({ ...good, customer_line: 'x'.repeat(2001) }).length, 1);
});

test('turn lines carry the customer line in full (truncated at 2,000), its English rendering and the lead name', async () => {
  const d = mk({ trace: false });
  const long = `Fiyat ne kadar? ${'çok uzun bir mesaj '.repeat(200)}`;
  const r = await d.decide(ctx({ customerText: long, leadName: 'Elif Kaya', customerTextEn: 'How much is it? …' }));
  assert.equal(r.record.customer_line, long.slice(0, 2000));
  assert.equal(r.record.customer_line_en, 'How much is it? …');
  assert.equal(r.record.lead_name, 'Elif Kaya');
  assert.deepEqual(trace.validateTurn(r.record), []);
  const r2 = await mk({ trace: false }).decide(ctx({ customerText: null }));
  assert.equal(r2.record.customer_line, null);
  assert.equal(r2.record.customer_line_en, null);
  assert.equal(r2.record.lead_name, null);
});

test('lead state is kept per run: the same lead id in a new run starts fresh', async () => {
  const d = mk({ trace: false });
  const a = await d.decide(ctx({ runId: 'run_a', turn: 1 }));
  assert.equal(a.record.readiness.prev, null);
  const b = await d.decide(ctx({ runId: 'run_b', turn: 1 }));
  assert.equal(b.record.readiness.prev, null, 'no belief carried over from run_a');
  const a2 = await d.decide(ctx({ runId: 'run_a', turn: 2 }));
  assert.notEqual(a2.record.readiness.prev, null);
});

test('labelText reads the customer engine\'s lines', () => {
  const cases = {
    'That price works. Yes, I would like to buy it, let us proceed.': 'yes',
    'Evet, eğer EARLY20 de uygulanırsa.': 'yes_if',
    'Evet, buyrun. Programın detayları net değil gibi; neler planlanıyor?': 'question',
    'Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.': 'objection',
    'Detayları WhatsApp ile gönderirseniz memnun olurum.': 'later',
    'Beklediğim cevapları alamadım, şimdilik ilgilenmiyorum. İyi günler.': 'no',
    'Beni bir daha aramayın lütfen.': 'stop',
    'Teşekkürler, görüşürüz.': 'bye',
    'Bu cevap işime yaradı.': 'ack',
    '': 'silent',
  };
  for (const [t, l] of Object.entries(cases)) {
    assert.equal(labelText(t), l, `signals: ${t}`);
    assert.equal(labelByRules(t), l, `fallback rules: ${t}`);
  }
  assert.equal(labelText(null), 'silent');
  // Builder A's reader is the one reader: a doubt about fit is an objection (s_objection_other) for the twin too.
  assert.equal(labelText('Evet, buyrun. Networking benim sektörüme gerçekten uygun olacak mı?'), 'objection');
});

test('a 200,000-character customer line without punctuation is labelled in under 50 ms', async () => {
  const long = 'detayları whatsapp e-posta gönder yaz send write '.repeat(4200).slice(0, 200000);
  assert.equal(long.length, 200000);
  for (const fn of [labelText, labelByRules]) {
    const t0 = performance.now();
    fn(long);
    const ms = performance.now() - t0;
    assert.ok(ms < 50, `${fn.name}: ${ms.toFixed(1)} ms`);
  }
  const t0 = performance.now();
  const r = await mk({ trace: false }).decide(ctx({ customerText: long }));
  assert.ok(r.foresight, 'decide still runs');
  assert.ok(performance.now() - t0 < 200);
});

// Found live on 29.11: five goodbyes got "answer" against the rules' "end" (one more message to a customer who left).
test('the customer closed the conversation: the rules\' move stands, with a reason that says so', async () => {
  const legalMoves = ['answer', 'quote', 'ask_to_buy', 'follow_up', 'end'];
  const base = { legacyMove: 'end', legalMoves, intent: 'other', msgId: 'm20' };
  for (const customerText of ['Zaman ayırdığınız için sağ olun. İyi günler,\nEce', 'Bilgilendirme için sağ olun. Şimdilik başka sorum yok.', 'Teşekkürler. Görüşürüz.', 'Thanks, I have no further questions.']) {
    const dir = tmp();
    const r = await mk({ traceDir: dir }).decide(ctx({ ...base, customerText }));
    assert.equal(r.move, 'end', customerText);
    assert.match(r.why, /closed the conversation \(a goodbye\)/);
    const line = readLines(dir, 'run_t1')[0];
    assert.deepEqual(trace.validateTurn(line), []);
    assert.equal(line.decision.move, 'end');
    assert.ok(line.foresight.candidates.some(c => c.id === line.decision.chosen && c.move === 'end'), 'the chosen candidate is in the trace');
    assert.equal(line.offer.fired, false);
  }
  // The same goodbye without the fix's precondition: a question in the line is not a closed conversation.
  const open = await mk({ trace: false }).decide(ctx({ ...base, customerText: 'Teşekkürler, iyi günler. Bilet fiyatı nedir?' }));
  assert.doesNotMatch(open.why, /closed the conversation/);
  // A legacy move that is not legal is never restored; the opening turn (no customer line) is decided as before.
  const odd = await mk({ trace: false }).decide(ctx({ ...base, legacyMove: 'discover', customerText: 'Teşekkürler. Görüşürüz.' }));
  assert.ok(legalMoves.includes(odd.move));
  const first = await mk({ trace: false }).decide(ctx({ ...base, legacyMove: 'answer', customerText: null }));
  assert.doesNotMatch(first.why, /closed the conversation/);
});

test('closedByCustomer: goodbyes, a no and "no further questions"; never a line with a question or a wish to buy', () => {
  const S = require('../src/gc/kairos/signals');
  const c = t => closedByCustomer(S.readSignalsSync(t, {}), t);
  assert.equal(c('teşekkürler. Görüşürüz.\nBurcu'), 'bye');
  assert.equal(c('zaman ayırdığınız için sağ olun. İyi günler, Ece'), 'bye');      // the dotted capital İ
  assert.equal(c('Sağ olun; şimdilik başka sorum yok.'), 'bye');
  assert.equal(c('Thank you, have a nice day.'), 'bye');
  assert.equal(c('İlgilenmiyorum, teşekkürler.'), 'no');
  for (const t of ['', 'Teşekkürler, iyi günler. Fiyat nedir?', 'Evet, almak istiyorum.', 'Bu fiyat bütçemin üzerinde, bütçem yaklaşık $100.',
    'Teşekkürler, şu an için karar vermeyeceğim.', 'Tamam, anladım.']) assert.equal(c(t), null, t);
  assert.equal(closedByCustomer({}, 'Goodbye'), 'bye');                            // no signals: the fallback patterns
});
