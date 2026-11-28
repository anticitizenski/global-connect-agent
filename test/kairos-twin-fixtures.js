'use strict';
// Synthetic README §2 corpus rows from known customer types, for the twin / foresight / decider tests.
const T = require('../src/gc/kairos/twin-model');

function mulberry32(a) { return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SIG = { yes: { s_yes_unconditional: 1 }, yes_if: { s_yes_conditional: 1 }, question: { s_asks_how_to_buy: 1 }, objection: { s_objection_value: 1 },
  later: { s_defers: 1 }, ack: { s_ack: 1 }, no: { s_no: 1 }, stop: { s_stop: 1 }, silent: {}, bye: {} };

// A type = (state, move) → {label: weight}.
const TYPES = {
  buyer: (s, m) => (m === 'ask_to_buy' || m === 'quote' ? { yes: 0.8, question: 0.1, later: 0.1 } : { question: 0.55, ack: 0.3, yes: 0.1, bye: 0.05 }),
  objector: (s, m) => (m === 'ask_to_buy' || m === 'quote' ? { yes: 0.5, objection: 0.3, later: 0.2 } : m === 'answer' ? { objection: 0.4, ack: 0.4, question: 0.15, no: 0.05 } : { objection: 0.6, no: 0.4 }),
  leaver: (s, m) => ({ no: 0.45, bye: 0.25, silent: 0.15, question: 0.15 }),
  deferrer: (s, m) => ({ later: 0.55, yes_if: 0.2, ack: 0.25 }),
  optout: (s, m) => ({ stop: 0.6, ack: 0.4 }),
};
function draw(dist, u) {
  const ks = Object.keys(dist); const z = ks.reduce((a, k) => a + dist[k], 0);
  let x = u * z;
  for (const k of ks) { x -= dist[k]; if (x < 0) return k; }
  return ks[ks.length - 1];
}
function legalFor(s) {
  const l = ['discover', 'answer', 'follow_up'];
  if (!s.terms_presented) l.push('quote');
  if (s.quote_open && !s.asked) l.push('ask_to_buy');
  return l;
}
// spec: [{type, families, convs}] → rows
function genRows(spec, { seed = 7, maxTurns = 6, movePolicy = null } = {}) {
  const rng = mulberry32(seed);
  const rows = [];
  let convN = 0;
  for (const { type, families = 3, convs = 40 } of spec) {
    const table = typeof type === 'function' ? type : TYPES[type];
    const tname = typeof type === 'string' ? type : 'custom';
    for (let f = 0; f < families; f++) for (let c = 0; c < convs; c++) {
      const conv = `conv_${++convN}`;
      let s = { stage: 'opening', n_misses: 0, quote_open: 0, terms_presented: 0, asked: 0 };
      let sig = tname === 'objector' ? { s_objection_value: 1 } : {};
      for (let turn = 1; turn <= maxTurns; turn++) {
        const features = { ...sig, n_turn: turn, turns_left: maxTurns - turn + 1, n_misses: s.n_misses, quote_open: s.quote_open, terms_presented: s.terms_presented, asked: s.asked };
        const legal = legalFor(s);
        const move = movePolicy ? movePolicy(s, legal, rng) : legal[Math.floor(rng() * legal.length)];
        const label = draw(table(s, move), rng());
        const isAsk = move === 'ask_to_buy' || (move === 'quote' && !s.terms_presented);
        rows.push({ v: 1, source: 'explore', conv_id: conv, persona_id: `${tname}_${f}`, lead_id: 'lead_x', seed, turn, features, legal_moves: legal, move,
          customer_next: label, asked_now: isAsk, yes_now: isAsk && label === 'yes', outcome: 'follow_up', split_key: `${tname}_${f}` });
        if ((isAsk && label === 'yes') || ['stop', 'no', 'bye', 'silent', 'later'].includes(label)) break;
        s = T.ruleNext(s, move, label);
        sig = SIG[label] || {};
      }
    }
  }
  return rows;
}
const MIX = [{ type: 'buyer', families: 4, convs: 40 }, { type: 'objector', families: 4, convs: 40 }, { type: 'leaver', families: 3, convs: 40 },
  { type: 'deferrer', families: 3, convs: 40 }, { type: 'optout', families: 2, convs: 40 }];
// Readiness weights in the README shape: an answered question raises it, a defer or objection lowers it.
const WEIGHTS = { version: 1, intercept: -0.4, weights: { s_asks_how_to_buy: 2.2, s_yes_unconditional: 3, s_ack: 0.6, s_objection_value: -0.8, s_defers: -1, s_no: -3, s_stop: -4, quote_open: 0.3 } };
// Same shape as belief.readiness: delta in percentage points.
const logistic = (w, f) => {
  let z = w.intercept; const contrib = [];
  for (const [k, v] of Object.entries(w.weights)) { const x = Number(f[k]) || 0; z += v * x; if (x) contrib.push({ feature: k, value: x, weight: v, dlogit: v * x }); }
  const p = 1 / (1 + Math.exp(-z));
  for (const c of contrib) c.delta = 100 * p * (1 - p) * c.dlogit;
  return { p, logit: z, contrib };
};

module.exports = { genRows, TYPES, MIX, SIG, WEIGHTS, logistic, mulberry32 };
