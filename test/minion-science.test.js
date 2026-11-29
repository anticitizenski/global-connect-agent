'use strict';
// The science layer around the decision core: family grouping with deviation suffixes, experiment bookkeeping that can
// never become a feature, the streaming twin fit, the what-matters statistics, the value-table rule and the fork rewind.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../src/gc/minion/corpus');
const T = require('../src/gc/minion/twin-model');
const M = require('../src/gc/minion/matters');
const D = require('../src/gc/minion/decider');
const X = require('./minion-twin-fixtures');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'minion-science-'));

test('the family is the part of split_key before "+": a family never lands on both sides of the split', () => {
  assert.equal(C.familyKey({ split_key: 'fam_7+stop_all' }), 'fam_7');
  assert.equal(C.familyKey({ split_key: 'fam_7' }), 'fam_7');
  const rows = [];
  for (let f = 0; f < 20; f++) for (const dev of ['', '+request', '+stop_all', '+silence']) rows.push({ split_key: `fam_${f}${dev}` });
  const s = C.splitByKey(rows, 0.3, 1);
  const tr = new Set(s.train.map(C.familyKey)); const ho = new Set(s.holdout.map(C.familyKey));
  assert.equal(s.holdoutKeys.length, 6);
  for (const k of ho) assert.ok(!tr.has(k), `${k} on both sides`);
});

test('experiment bookkeeping (twin_stage, explored, p_move, legacy_move) can never be a feature', () => {
  for (const k of ['twin_stage', 'explored', 'p_move', 'legacy_move']) {
    assert.throws(() => C.assertFrozen({ s_ack: 1, [k]: 1 }), /bookkeeping/);
  }
  const slim = C.slimRow({ source: 'explore', split_key: 'fam_1+request', asked_now: true, yes_now: false, twin_stage: 'price', explored: true, p_move: 0.5, legacy_move: 'answer', features: { s_ack: 1, n_turn: 3 } });
  for (const k of ['twin_stage', 'explored', 'p_move', 'legacy_move']) assert.ok(!(k in slim) && !(k in slim.features), k);
});

test('the streaming twin fit matches the in-memory fit on the same rows (counts, types) and holds out whole families', async () => {
  const rows = X.genRows(X.MIX).map(r => ({ ...r, split_key: `${r.split_key}${r.conv_id.endsWith('7') ? '+request' : ''}` }));
  const dir = tmp(); const file = path.join(dir, 'c.jsonl');
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const a = T.fitTwin(rows, { holdout: 0 });
  const b = await T.fitTwinFiles([file], { holdout: 0 });
  assert.deepEqual(b.glob, a.glob);
  assert.deepEqual(b.cells, a.cells);
  assert.equal(b.hypotheses.length, a.hypotheses.length);
  const h = await T.fitTwinFiles([file], { holdout: 0.3 });
  for (const f of h.metrics.holdout_families) assert.ok(!h.metrics.train_families.includes(f), f);
  assert.ok(h.metrics.logloss_cell < h.metrics.logloss_baseline);
});

test('what-matters: a randomised move that closes early shows up as a clear loss against the legacy move', async () => {
  // Synthetic exploration rows: in one context, `end` loses the sale 70 % of the time, the other moves never do.
  const rows = [];
  let conv = 0;
  const rnd = (a => () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; })(9);
  for (let i = 0; i < 6000; i++) {
    const legal = ['answer', 'quote', 'end'];
    const explored = rnd() < 0.5;
    const move = explored ? legal[Math.floor(rnd() * 3)] : 'answer';
    const lost = move === 'end' ? rnd() < 0.7 : rnd() < 0.1;
    rows.push({ conv_id: `c${++conv}`, lead_id: 'l', persona_id: `p${i % 50}`, split_key: `fam_${i % 20}`, turn: 1,
      features: { n_turn: 2, s_objection_value: 1, n_objections_raised: 1 }, legal_moves: legal, move, legacy_move: 'answer', explored,
      p_move: explored ? (move === 'answer' ? 0.5 + 0.5 / 3 : 0.5 / 3) : 0.5 + 0.5 / 3, outcome: lost ? 'not_interested' : 'ordered', asked_now: move === 'quote', yes_now: false });
  }
  const dir = tmp(); const file = path.join(dir, 'e.jsonl');
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const st = await M.compute(file);
  const cmp = M.comparisons(st, { z: 3, minN: 200 });
  const end = cmp.find(r => r.move === 'end');
  assert.ok(end && end.clear && end.gap < -0.4, JSON.stringify(end));
  const q = cmp.find(r => r.move === 'quote');
  assert.ok(q && !q.clear, `answer and quote do not differ: ${JSON.stringify(q)}`);
  // The value table never leaves the legacy move for a move that is not clearly better.
  const table = M.valueTable(st);
  const key = Object.keys(table.contexts)[0];
  const [state, legal, legacy] = key.split('#');
  assert.equal(D.tableChoice(table, { state, legal: legal.split(','), legacy }).move, 'answer');
  assert.equal(D.tableChoice(table, { state: 'price|0|110', legal: ['answer', 'quote'], legacy: 'quote' }).known, false);
});

test('decider: rule value_table picks a clearly better move and keeps the legacy move otherwise (public API unchanged)', async () => {
  const state = 'objection|0|000'; const legal = ['answer', 'quote', 'end'];
  const table = { kind: 'minion_value_table', contexts: { [`${state}#${legal.join(',')}#end`]: { legacy: 'end', moves: {
    end: { n: 1000, rate: 0.3, ipw: 0.3, ess: 800 }, answer: { n: 1000, rate: 0.8, ipw: 0.8, ess: 800 }, quote: { n: 1000, rate: 0.79, ipw: 0.79, ess: 800 } } } } };
  const d = D.createDecider({ mode: 'control', rule: 'value_table', table, trace: false, weights: X.WEIGHTS, twin: T.fitTwin(X.genRows(X.MIX)) });
  assert.equal(d.rule, 'value_table');
  const ctx = { leadId: 'l1', turn: 2, turnsLeft: 5, customerText: 'Bilet fiyatı bana biraz yüksek geliyor.', legacyMove: 'end', legalMoves: legal,
    features: { n_turn: 2, turns_left: 5, n_misses: 0, n_objections_raised: 1, n_objections_answered: 0, quote_open: 0, terms_presented: 0, asked: 0 } };
  const r = await d.decide(ctx);
  assert.equal(r.move, 'answer');
  assert.match(r.why, /value table/);
  const r2 = await d.decide({ ...ctx, leadId: 'l2', legacyMove: 'answer' });
  assert.equal(r2.move, 'answer', 'unknown context → legacy move');
  assert.equal(typeof d.observe, 'function');
});

// Until 29.11 09:30 the second branch lost this customer ("not interested"). Since the agent answers the first "you
// missed my question" from its own data, it recovers: the wrong move now costs one of the customer's two chances (the
// customer has to repeat the objection), not the sale. The fork shows that difference, and the test pins it.
test('rewind fork: restating the quote sells at once; closing with a written follow-up costs a repeated objection, then the agent recovers (persona 7)', async () => {
  const { rewindFork } = require('../src/gc/minion/rewind');
  const r = await rewindFork({ lead: 'lead_014', persona: 7, fork: 'price_objection_close' });
  assert.ok(r, 'the fork is reached');
  assert.deepEqual(r.branches.map(b => b.move), ['quote', 'follow_up']);
  assert.equal(r.branches[0].outcome, 'ordered');
  const firstCustomer = b => (b.rest || []).find(x => x.by === 'customer')?.text || '';
  assert.ok(!/Tekrar edeyim|kaçırdınız|missed my question|not been answered/.test(firstCustomer(r.branches[0])), 'the quote is accepted as an answer');
  assert.match(firstCustomer(r.branches[1]), /Tekrar edeyim|kaçırdınız|missed my question|not been answered/, 'the close is a miss: the customer repeats the objection');
  assert.equal(r.branches[1].outcome, 'ordered', 'the agent recovers with the data answer');
  assert.match(r.prefix[r.prefix.length - 1].text_en, /price feels a bit high/);
  assert.ok(r.legal_moves.includes('follow_up') && r.legacy_move === 'quote');
});

// The reason must never contradict the move. Live defect (shadow trace, lead_010 turn 1, "Fiyat ne kadar? Bir indirim
// var mı?", no quote open): p 0.945 < threshold 0.974, the reason said "one more ask is worth $161 against $151 for
// asking now" and the move was ask_to_buy. With no open quote, quote and ask_to_buy are the same action (H5): one ask
// candidate, compared against the best genuinely waiting move.
test('over random states, the move is an ask exactly when the reason says asking now (p at or above the line, or no waiting move)', async () => {
  const B = require('../src/gc/minion/belief');
  const weights = B.loadWeights(); const twin = T.loadTwin();
  assert.ok(weights && twin, 'shipped weights and twin load');
  let a = 0x9e3779b9 >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const SIG = ['s_asks_price', 's_ack', 's_objection_value', 's_objection_time', 's_defers', 's_yes_unconditional', 's_yes_conditional', 's_asks_logistics', 's_asks_discount', 's_wants_channel'];
  const TEXTS = ['Evet, konuşabiliriz. Fiyat ne kadar? Bir indirim var mı?', 'Açıkçası pahalı geldi.', 'Tamam, anladım.', 'Biraz düşüneyim, sonra dönerim.', 'Tarihler ne zaman?', 'Olur, alalım.'];
  const d = createDeciderFor(weights, twin);
  let asks = 0, waits = 0;
  for (let i = 0; i < 300; i++) {
    const quote_open = rnd() < 0.5 ? 1 : 0;
    const terms_presented = quote_open && rnd() < 0.9 ? 1 : 0;
    const asked = rnd() < 0.2 ? 1 : 0;
    const turns_left = 1 + Math.floor(rnd() * 8);
    const features = { n_turn: Math.floor(rnd() * 6), turns_left, n_misses: Math.floor(rnd() * 3), quote_open, terms_presented, asked, ch_voice: 1,
      n_objections_raised: Math.floor(rnd() * 3), n_objections_answered: 0 };
    for (const s of SIG) if (rnd() < 0.2) features[s] = 1;
    const legal = ['answer', ...(rnd() < 0.8 ? ['quote'] : []), ...(rnd() < 0.8 ? ['ask_to_buy'] : []), ...(rnd() < 0.5 ? ['follow_up', 'end'] : [])];
    const legacy = legal[Math.floor(rnd() * legal.length)];
    const r = await d.decide({ runId: 'run_rs', leadId: `lead_${i}`, channel: 'voice', turn: features.n_turn, turnsLeft: turns_left, customerText: TEXTS[i % TEXTS.length], msgId: `m${i}`,
      intent: 'question', legacyMove: legacy, legalMoves: legal, features, quote: quote_open ? { quote_id: 'q', total_usd: 231.2 } : null, lang: 'tr' });
    const fsr = r.foresight;
    assert.ok(legal.includes(r.move), `legal move (${i})`);
    const isAskMove = !features.asked && (r.move === 'ask_to_buy' || (r.move === 'quote' && !features.terms_presented));
    const saysAsk = /asking now is worth/.test(r.why);
    if (fsr.ask_move) {
      assert.equal(isAskMove, saysAsk, `state ${i}: move ${r.move}, reason "${r.why}"`);
      if (isAskMove) {
        asks++;
        assert.equal(r.move, fsr.ask_move, `one ask candidate (${i})`);
        if (isAskNow(legacy, features)) assert.equal(r.move, legacy, `the ask carries the legacy move's rendering (${i})`);
        assert.ok(fsr.p >= fsr.threshold - 0.0015 || fsr.best_wait === null, `ask below the line (${i}): p ${fsr.p} < ${fsr.threshold}`);
      } else {
        waits++;
        assert.ok(fsr.p <= fsr.threshold + 0.0015, `wait above the line (${i}): p ${fsr.p} > ${fsr.threshold}`);
        assert.match(r.why, /below the .* line/);
      }
    } else {
      assert.ok(!saysAsk, `no ask available, yet the reason says asking now (${i})`);
    }
  }
  assert.ok(asks > 10 && waits > 10, `both branches exercised (asks ${asks}, waits ${waits})`);
});
const isAskNow = (m, f) => !f.asked && (m === 'ask_to_buy' || (m === 'quote' && !f.terms_presented));
function createDeciderFor(weights, twin) {
  return D.createDecider({ mode: 'control', weights, twin, trace: false, n: 60, seed: 3, readSignals: async () => ({}) });
}
