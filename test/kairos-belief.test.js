'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const B = require('../src/gc/kairos/belief');

const W = { version: 1, intercept: -1, weights: { s_asks_price: 1.2, s_defers: -2, n_turn: 0.3, quote_open: 0.7, budget_ge_price: 0.5 } };
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('readiness: logit is intercept + Σ weight × value; unknown features ignored', () => {
  const r = B.readiness(W, { s_asks_price: 1, n_turn: 2, mystery_feature: 99 });
  assert.ok(close(r.logit, -1 + 1.2 + 0.6));
  assert.ok(close(r.p, 1 / (1 + Math.exp(-0.8))));
  assert.ok(!r.contrib.some(c => c.feature === 'mystery_feature'));
  assert.equal(r.prior, false);
  const sumD = r.contrib.reduce((a, c) => a + c.dlogit, 0);
  assert.ok(close(sumD, r.logit - W.intercept));
  const sumP = r.contrib.reduce((a, c) => a + c.delta, 0);
  assert.ok(close(sumP, 100 * (r.p - B.sigmoid(W.intercept)), 1e-9));
});

test('createBelief: contributions of changed features sum to the change in logit and in p', () => {
  const b = B.createBelief(W);
  const turns = [
    { n_turn: 1, s_asks_price: 0, budget_ge_price: 0.5 },
    { n_turn: 2, s_asks_price: 1, budget_ge_price: 0.5 },
    { n_turn: 3, s_asks_price: 0, s_defers: 1, quote_open: 1, budget_ge_price: 1 },
    { n_turn: 4, s_defers: 1, quote_open: 1, budget_ge_price: 1, unknown_x: 5 },
    { n_turn: 4, s_defers: 1, quote_open: 1, budget_ge_price: 1 },
  ];
  let prevLogit = W.intercept;
  for (const f of turns) {
    const u = b.update(f);
    assert.ok(close(u.prev_logit, prevLogit));
    const sumL = u.contrib.reduce((a, c) => a + c.dlogit, 0);
    assert.ok(close(sumL, u.logit - u.prev_logit), `Σ dlogit ${sumL} vs ${u.logit - u.prev_logit}`);
    const sumP = u.contrib.reduce((a, c) => a + c.delta, 0);
    assert.ok(close(sumP, 100 * (u.p - u.prev), 1e-9), `Σ delta ${sumP} vs ${100 * (u.p - u.prev)}`);
    for (const c of u.contrib) {
      assert.ok(Math.sign(c.delta) === Math.sign(c.dlogit), `${c.feature} delta sign`);
      assert.ok(close(c.dlogit, c.weight * (c.value - c.prev_value)));
      assert.notEqual(c.feature, 'unknown_x');
    }
    prevLogit = u.logit;
  }
  const last = b.state();
  assert.equal(last.history.length, turns.length);
});

test('createBelief: a turn where nothing changed reports no contributions and the same p', () => {
  const b = B.createBelief(W);
  const f = { n_turn: 3, s_asks_price: 1 };
  b.update(f);
  const u = b.update({ ...f });
  assert.equal(u.contrib.length, 0);
  assert.equal(u.p, u.prev);
});

test('createBelief: the UI-sized delta for a single signal ("+N points: asked the price")', () => {
  const b = B.createBelief(W);
  b.update({ n_turn: 2 });
  const u = b.update({ n_turn: 2, s_asks_price: 1 });
  assert.equal(u.contrib.length, 1);
  assert.equal(u.contrib[0].feature, 's_asks_price');
  assert.ok(close(u.contrib[0].delta, 100 * (u.p - u.prev)));
  assert.ok(u.contrib[0].delta > 0);
});

test('no weights file → the documented prior, and it says so', () => {
  const w = B.loadWeights(path.join(__dirname, 'no-such-weights.json'));
  assert.equal(w.prior, true);
  assert.match(w.note, /hand-set prior/);
  const r = B.readiness(w, { s_yes_unconditional: 1 });
  assert.equal(r.prior, true);
  assert.ok(r.p > B.sigmoid(B.PRIOR.intercept));
  const b = B.createBelief(null);
  assert.equal(b.state().prior, true);
});

test('the committed weights.json loads and gives a probability', () => {
  const w = B.loadWeights();
  assert.ok(!w.prior, w.note || 'weights.json should exist');
  assert.ok(typeof w.provisional === 'boolean');
  const r = B.readiness(w, { n_turn: 2, turns_left: 7, quote_open: 0, s_asks_price: 1, seg_founder: 1, ch_voice: 1, budget_ge_price: 0.5 });
  assert.ok(r.p > 0 && r.p < 1);
  assert.ok(Array.isArray(w.metrics.reliability) && w.metrics.reliability.length === 10);
});
