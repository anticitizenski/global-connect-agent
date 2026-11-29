'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/gc/minion/twin-model');
const { foresee } = require('../src/gc/minion/foresight');
const X = require('./minion-twin-fixtures');

const twin = T.fitTwin(X.genRows(X.MIX));
const BASE = { n_turn: 3, n_misses: 0, quote_open: 1, terms_presented: 0, asked: 0 };
const LEGAL = ['discover', 'answer', 'ask_to_buy', 'follow_up', 'end'];
const run = (o = {}) => foresee({ twin, weights: X.WEIGHTS, readiness: X.logistic, features: { ...BASE, turns_left: 4, ...(o.features || {}) }, legalMoves: o.legalMoves || LEGAL,
  priceUsd: 231.2, seed: o.seed ?? 3, ...(o.p !== undefined ? { p: o.p } : {}), ...(o.n ? { n: o.n } : {}), history: o.history || [] });
const strip = r => ({ ...r, ms: 0 });

test('foresight is deterministic for a seed and changes with it', () => {
  assert.deepEqual(strip(run({ seed: 42 })), strip(run({ seed: 42 })));
  const a = run({ seed: 1 }); const b = run({ seed: 2 });
  assert.notDeepEqual(a.candidates.map(c => c.outcomes), b.candidates.map(c => c.outcomes));
});

test('only legal moves are simulated and chosen; violation stays 0', () => {
  const legal = ['answer', 'follow_up'];
  const r = run({ legalMoves: legal, p: 0.95 });
  assert.deepEqual(r.candidates.map(c => c.move).sort(), legal.slice().sort());
  assert.ok(legal.includes(r.chosen_move));
  assert.equal(r.ask_move, null, 'no ask without ask_to_buy or quote');
  assert.equal(r.threshold, null);
  for (const c of r.candidates) assert.equal(c.outcomes.violation, 0);
  const all = run({ p: 0.5 });
  for (const c of all.candidates) {
    assert.ok(LEGAL.includes(c.move));
    const s = Object.values(c.outcomes).reduce((a, x) => a + x, 0);
    assert.ok(Math.abs(s - 1) < 0.02, `${c.move}: ${s}`);
  }
});

test('asks when readiness is high and the horizon is short', () => {
  const r = run({ p: 0.8, features: { turns_left: 1 } });
  assert.equal(r.chosen_move, 'ask_to_buy');
  assert.ok(r.p >= r.threshold);
  assert.ok(r.value_ask >= r.value_wait);
});

test('waits when one more answer is cheap and informative', () => {
  // In this twin an answer mostly draws a buying question (readiness up) and rarely loses the customer.
  const r = run({ p: 0.45, features: { turns_left: 4 } });
  assert.equal(r.chosen_move, 'answer', JSON.stringify({ thr: r.threshold, ask: r.value_ask, wait: r.value_wait }));
  assert.ok(r.p < r.threshold);
  const ans = r.candidates.find(c => c.move === 'answer');
  assert.ok(ans.outcomes.buy > 0.3, 'waiting still ends in sales in the futures');
});

test('the threshold falls as turns_left falls', () => {
  const th = [4, 3, 2, 1].map(t => run({ p: 0.5, features: { turns_left: t } }).threshold);
  for (let i = 1; i < th.length; i++) assert.ok(th[i] <= th[i - 1] + 1e-9, `thresholds ${th}`);
  assert.ok(th[3] < th[0] - 0.2, `thresholds ${th}`);
  // Same readiness, different horizon: wait with time, ask without it.
  assert.equal(run({ p: 0.5, features: { turns_left: 4 } }).chosen_move, 'answer');
  assert.equal(run({ p: 0.5, features: { turns_left: 1 } }).chosen_move, 'ask_to_buy');
});

test('a spent ask shows one blocked candidate and is never chosen', () => {
  const r = run({ p: 0.9, features: { asked: 1, terms_presented: 1 }, legalMoves: ['answer', 'follow_up', 'end'] });
  const blocked = r.candidates.filter(c => c.blocked);
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].blocked.reason, /one ask per set of terms/);
  assert.notEqual(r.chosen_move, 'ask_to_buy');
});

test('personas: one path per customer type with corpus-style lines', () => {
  const r = run({ p: 0.5 });
  const ans = r.candidates.find(c => c.move === 'answer');
  assert.ok(ans.personas.length >= 4 && ans.personas.length <= 6);
  for (const p of ans.personas) {
    assert.ok(p.path.length >= 1 && p.path.length <= 3);
    assert.equal(p.path[0].by, 'customer');
    assert.ok(p.path[0].text && p.path[0].text_en);
  }
  // Seen labels shift the weights: after a stop the opt-out type leads.
  const s = { stage: 'question', n_misses: 0, quote_open: 1, terms_presented: 0, asked: 0 };
  const r2 = run({ p: 0.5, history: [{ state: s, move: 'answer', label: 'stop' }] });
  assert.equal(r2.hypotheses[0].label, 'opt-out');
});

test('n = 300 runs well under 50 ms', () => {
  run({ p: 0.5 }); // warm
  const t0 = performance.now();
  const reps = 10;
  let r;
  for (let i = 0; i < reps; i++) r = run({ p: 0.5, seed: i, n: 300 });
  const ms = (performance.now() - t0) / reps;
  assert.ok(r.n_futures >= 300 && r.n_futures <= 340, `n_futures ${r.n_futures}`);
  assert.ok(r.n_messages > r.n_futures);
  assert.ok(ms < 50, `${ms.toFixed(1)} ms per call`);
});
