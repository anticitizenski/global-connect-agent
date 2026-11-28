'use strict';
// Kairos belief (builder B): readiness = P(an ask made now gets an unconditional yes on the customer's next line).
//
//   logit = intercept + Σ weight[f] × features[f]        p = 1 / (1 + e^−logit)
//
// Every feature adds a visible amount of evidence (weight × value, in log-odds). Unknown features (not in the weights)
// are ignored with weight 0. `createBelief().update()` explains each turn's change: for every feature whose value
// changed since the previous turn it reports {feature, value, prev_value, weight, dlogit, delta}, where
//   dlogit = weight × (value − prev_value)           (these sum exactly to logit − prevLogit)
//   delta  = dlogit × (p − prev) / (logit − prevLogit) × 100, in percentage points
//            (the secant slope of the logistic curve; deltas sum exactly to the change in p, keep the sign of dlogit,
//             and when the logit did not move the slope is the curve's derivative at that point)
// so the UI can say "+11: asked how to buy".

const fs = require('fs');
const path = require('path');

const DEFAULT_PATH = path.join(__dirname, 'weights.json');

// Used only when no weights file exists. Hand-set, NOT fitted: a cautious starting belief so the UI can run.
// Base readiness ≈ 12 %; an explicit yes or a how-to-buy question raises it, deferral / refusal / stop lowers it.
const PRIOR = Object.freeze({
  version: 0,
  prior: true,
  source: 'hand-set prior (src/gc/kairos/belief.js), not fitted on any data',
  intercept: -2,
  weights: Object.freeze({
    s_yes_unconditional: 3, s_asks_how_to_buy: 1.5, s_asks_price: 0.8, s_asks_discount: 0.4, s_states_budget: 0.3,
    quote_open: 0.4, budget_ge_price: 0.4, s_yes_conditional: 0.5,
    s_defers: -1.2, s_objection_value: -0.4, s_objection_travel: -0.4, s_objection_time: -0.3, s_objection_trust: -0.4,
    s_objection_other: -0.3, n_misses: -0.4, s_no: -3, s_stop: -6,
  }),
});

const sigmoid = z => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

function isWeights(w) { return w && typeof w === 'object' && Number.isFinite(Number(w.intercept)) && w.weights && typeof w.weights === 'object'; }

// loadWeights(path?) → the weights object; with no file (or an unreadable one) → PRIOR with `prior: true` and `note`.
function loadWeights(file = DEFAULT_PATH) {
  try {
    const w = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isWeights(w)) throw new Error('not a weights artefact (needs intercept and weights)');
    return w;
  } catch (err) {
    return { ...PRIOR, weights: { ...PRIOR.weights }, note: `no usable weights at ${file} (${err.code || err.message}); using the hand-set prior` };
  }
}

function logitOf(weights, features) {
  let z = Number(weights.intercept) || 0;
  for (const [f, w] of Object.entries(weights.weights)) {
    const v = Number(features?.[f]);
    if (w && Number.isFinite(v)) z += w * v;
  }
  return z;
}

// readiness(weights, features) → {p, logit, contrib:[{feature, value, weight, dlogit, delta}], prior}
// contrib lists every feature that adds evidence (weight × value ≠ 0) relative to the intercept-only belief;
// delta is in percentage points using the same secant rule as update(), so contributions sum to p − p(intercept).
function readiness(weights, features) {
  const W = isWeights(weights) ? weights : loadWeights(null);
  const logit = logitOf(W, features);
  const p = sigmoid(logit);
  const base = Number(W.intercept) || 0;
  const pBase = sigmoid(base);
  const slope = slopeBetween(base, pBase, logit, p);
  const contrib = [];
  for (const [f, w] of Object.entries(W.weights)) {
    const v = Number(features?.[f]);
    if (!w || !Number.isFinite(v) || v === 0) continue;
    const dlogit = w * v;
    contrib.push({ feature: f, value: v, weight: w, dlogit, delta: 100 * slope * dlogit });
  }
  contrib.sort((a, b) => Math.abs(b.dlogit) - Math.abs(a.dlogit));
  return { p, logit, contrib, prior: !!W.prior };
}

function slopeBetween(z0, p0, z1, p1) {
  if (Math.abs(z1 - z0) > 1e-9) return (p1 - p0) / (z1 - z0);
  const p = sigmoid((z0 + z1) / 2);
  return p * (1 - p);
}

// createBelief(weights?) → {update(features, meta) → {p, prev, logit, prev_logit, contrib, prior}, state()}
// The first update compares against the intercept-only belief (a customer we know nothing about).
function createBelief(weights) {
  const W = isWeights(weights) ? weights : loadWeights(weights === undefined ? DEFAULT_PATH : null);
  let prevFeatures = {};
  let prevLogit = Number(W.intercept) || 0;
  let prevP = sigmoid(prevLogit);
  const history = [];
  return {
    weights: W,
    update(features = {}, meta = {}) {
      const logit = logitOf(W, features);
      const p = sigmoid(logit);
      const slope = slopeBetween(prevLogit, prevP, logit, p);
      const contrib = [];
      for (const [f, w] of Object.entries(W.weights)) {
        if (!w) continue;
        const now = Number.isFinite(Number(features[f])) ? Number(features[f]) : 0;
        const before = Number.isFinite(Number(prevFeatures[f])) ? Number(prevFeatures[f]) : 0;
        if (now === before) continue;
        const dlogit = w * (now - before);
        contrib.push({ feature: f, value: now, prev_value: before, weight: w, dlogit, delta: 100 * slope * dlogit });
      }
      contrib.sort((a, b) => Math.abs(b.dlogit) - Math.abs(a.dlogit));
      const out = { p, prev: prevP, logit, prev_logit: prevLogit, contrib, prior: !!W.prior };
      history.push({ turn: meta.turn ?? history.length + 1, p, logit });
      prevFeatures = { ...features }; prevLogit = logit; prevP = p;
      return out;
    },
    state() { return { p: prevP, logit: prevLogit, features: { ...prevFeatures }, history: history.slice(), prior: !!W.prior, note: W.note || null }; },
  };
}

module.exports = { DEFAULT_PATH, PRIOR, loadWeights, readiness, createBelief, sigmoid };
