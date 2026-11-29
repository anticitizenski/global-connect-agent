'use strict';
// Minion foresight: Monte-Carlo futures on the local twin (twin-model.js), the README §4 decision rule.
//
//   value(ask now)     = p·R − (1−p)·B          p = readiness, R = quote total, B = best waiting value (what a burnt ask costs)
//   value(wait with m) = mean over futures: the customer's reply to m (twin), readiness after it (weights), then the
//                        best continuation among "answer until decision k, then ask" (k = 1 … horizon−1) and "leave
//                        it open"; buy = R, deferral or still talking = THINK·p'·R, leave / opt-out = 0.
//   ask iff value(ask now) ≥ max_m value(wait with m);  threshold = 2·Vw / (R + Vw), the readiness where both are equal.
// The horizon is min(depth, turns_left) customer turns, so the threshold falls as turns_left falls.
// On an ask, P(yes) comes from readiness (the calibrated model of the ask); every other label comes from the twin.
// Synchronous, seeded, no I/O.

const T = require('./twin-model');

const THINK = 0.1;     // share of p'·R a deferral or an open conversation at the horizon is still worth
const MOVE_TEXT = {
  tr: { discover: '[ihtiyacınızı ve bilet tipini sorar]', answer: '[sorunuzu ya da itirazınızı yanıtlar]', quote: '[sunucu teklifindeki fiyatı söyler]',
    ask_to_buy: '[koşulları sunar ve satın almak isteyip istemediğinizi sorar]', follow_up: '[detayları yazılı gönderir, sonra döner]', end: '[görüşmeyi nazikçe kapatır]' },
  en: { discover: '[asks about your needs and the ticket type]', answer: '[answers your question or objection]', quote: '[states the price from the server quote]',
    ask_to_buy: '[presents the terms and asks whether you want to buy]', follow_up: '[sends the details in writing, follows up later]', end: '[politely closes the conversation]' },
};
const moveText = (move, lang) => (MOVE_TEXT[lang === 'en' ? 'en' : 'tr'][move] || move);

function mulberry32(a) { return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : v === true ? 1 : 0);
const r3 = x => Math.round(x * 1000) / 1000;

function makeReadiness(weights, readinessFn) {
  if (typeof readinessFn === 'function') return f => { const r = readinessFn(weights, f); return typeof r === 'number' ? r : num(r && r.p); };
  if (!weights || !weights.weights) return null;
  const ws = Object.entries(weights.weights); const b = num(weights.intercept);
  return f => { let z = b; for (const [k, w] of ws) z += w * num(f[k]); return 1 / (1 + Math.exp(-z)); };
}

// The ask available in a state (in futures: one ask per set of terms; quote presents terms when none were shown).
function askIn(s, legal) {
  if (s.asked) return null;
  if (legal.has('ask_to_buy') && (s.quote_open || !legal.has('quote'))) return 'ask_to_buy';
  if (legal.has('quote') && !s.terms_presented) return 'quote';
  if (legal.has('ask_to_buy')) return 'ask_to_buy';
  return null;
}
const FUTURE_LEGAL = new Set(['discover', 'answer', 'quote', 'ask_to_buy', 'follow_up', 'end']);

function foresee(opts = {}) {
  const t0 = performance.now();
  const { twin, features = {}, legalMoves = [], n = 300, depth = 3, seed = 1, history = [], lang = 'tr' } = opts;
  if (!twin) throw new Error('foresee: no twin');
  const R = num(opts.priceUsd) > 0 ? num(opts.priceUsd) : 169;
  const rd = makeReadiness(opts.weights, opts.readiness);
  const p0 = typeof opts.p === 'number' ? opts.p : rd ? rd(features) : 0.5;
  const readinessOf = rd || (() => p0);
  const turnsLeft = Math.max(1, Math.round(num(features.turns_left ?? opts.turnsLeft) || num(opts.turnsLeft) || 3));
  const horizon = Math.max(1, Math.min(depth, turnsLeft));
  const s0 = T.stateOf(features);
  const legal = new Set(legalMoves.filter(m => T.MOVES.includes(m)));
  // Every legal move that IS an ask in this state is the same action for the models (with no open quote, ask_to_buy
  // fetches the quote and presents the terms first: agent hard rule H5; with no terms shown, quote states them). They
  // form ONE ask candidate, valued by the rule (value(ask now)); none of them may be simulated as a waiting move, or the
  // ask would bypass the threshold disguised as "one more turn". The models cannot tell them apart, so the one that
  // carries the ask is the legacy policy's when the legacy move is one of them (its rendering, e.g. the purchase
  // question of ask_to_buy), else askIn's.
  const isAskNow = m => !s0.asked && (m === 'ask_to_buy' || (m === 'quote' && !s0.terms_presented));
  const askMove = opts.legacyMove && legal.has(opts.legacyMove) && isAskNow(opts.legacyMove) && askIn(s0, legal) ? opts.legacyMove : askIn(s0, legal);
  const hyps = T.hypotheses(twin, history).slice().sort((a, b) => b.weight - a.weight).slice(0, 6);
  const hypObj = new Map((twin.hypotheses || []).map(h => [h.id, h]));
  const labelSig = twin.label_signals || {};

  const cache = new Map();
  const probsOf = (s, move, hid) => {
    const k = `${T.keyOf(s)}#${move}#${hid}`;
    let p = cache.get(k);
    if (!p) { p = T.cellProbs(twin, s, move, hypObj.get(hid) || null); cache.set(k, p); }
    return p;
  };
  const askProbs = (base, p) => {
    const yi = 0; const rest = 1 - base[yi];
    return base.map((x, i) => (i === yi ? p : rest > 1e-9 ? (x * (1 - p)) / rest : (1 - p) / (base.length - 1)));
  };
  const advance = (f, s, label) => {
    const g = {};
    for (const k in f) g[k] = k.startsWith('s_') ? 0 : f[k];
    Object.assign(g, labelSig[label] || {});
    g.n_turn = num(f.n_turn) + 1; g.turns_left = Math.max(0, num(f.turns_left) - 1);
    g.n_misses = s.n_misses; g.quote_open = s.quote_open; g.terms_presented = s.terms_presented; g.asked = s.asked;
    if (s.budget === 'a' || s.budget === 'w') { g.budget_known = 1; g.budget_ge_price = s.budget === 'w' ? 1 : 0; }
    return g;
  };
  const pickHyp = u => { let x = u; for (const h of hyps) { x -= h.weight; if (x < 0) return h.id; } return hyps[hyps.length - 1].id; };

  let nMessages = 0;
  // One future under continuation policy k: after the first move, answer until decision point k, then ask
  // (k = 0: no ask, the conversation is left open after the first reply). A failed ask ends the future.
  function rollout(first, hid, rng, keepPath, k) {
    let s = s0, f = features, p = p0, move = first, j = 0;
    const path = [];
    let outcome = 'think', value = 0;
    for (;;) {
      if (j > 0 && keepPath) path.push({ by: 'agent', move });
      nMessages++;
      if (move === 'end') { outcome = 'leave'; if (keepPath) path.push({ by: 'customer', label: 'bye', stage: s.stage, misses: 0 }); nMessages++; break; }
      const isAsk = !s.asked && (move === 'ask_to_buy' || (move === 'quote' && !s.terms_presented));
      const base = probsOf(s, move, hid);
      const probs = isAsk ? askProbs(base, p) : base;
      const st = T.step(twin, s, move, rng, { probs });
      const label = st.customer_next;
      const ns = st.state;
      if (move === 'ask_to_buy') { ns.asked = 1; ns.terms_presented = 1; ns.stage = 'after_ask'; }
      if (move === 'quote') { ns.quote_open = 1; ns.terms_presented = 1; if (!ns.asked) ns.stage = 'price'; }
      nMessages++;
      if (keepPath) path.push({ by: 'customer', label, stage: ns.stage, misses: ns.n_misses });
      if (isAsk && label === 'yes') { outcome = 'buy'; value = R; break; }
      if (label === 'stop') { outcome = 'opt_out'; break; }
      if (T.LEAVE_LABELS.has(label)) { outcome = 'leave'; break; }
      f = advance(f, ns, label); s = ns; p = readinessOf(f);
      if (isAsk || label === 'later' || move === 'follow_up') { outcome = 'think'; value = THINK * p * R; break; }
      j++;
      const a = askIn(s, FUTURE_LEGAL);
      if (k === 0 || !a) { outcome = 'think'; value = THINK * p * R; break; }
      move = j >= k ? a : 'answer';
    }
    return { outcome, value, path: keepPath ? path : null };
  }

  // Candidates: every legal move; the ask class is valued by the rule, the rest by futures.
  // Each future i is one sampled customer world (seeded by i, shared by every candidate and policy: common random
  // numbers), evaluated under every continuation policy k ∈ {0, 1, …, horizon−1}; a waiting move is worth its best
  // policy. The policy set only grows with the horizon, so the value of waiting never falls as turns_left grows.
  const order = T.MOVES.filter(m => legal.has(m));
  const waits = order.filter(m => m !== askMove && !(askMove && isAskNow(m)));
  const sims = askMove ? [...waits, askMove] : waits;
  const per = sims.length ? Math.max(10, Math.floor(n / sims.length)) : 0;
  const policies = [];
  for (let k = 0; k < horizon; k++) policies.push(k);
  let nFutures = 0;
  const cands = sims.map(m => {
    const ks = m === askMove || m === 'end' || m === 'follow_up' ? [0] : policies;
    let best = null;
    for (const k of ks) {
      const out = { buy: 0, think: 0, leave: 0, opt_out: 0, violation: 0 };
      let v = 0;
      for (let i = 0; i < per; i++) {
        const rng = mulberry32(T.fnv(`${seed}:${i}`));
        const r = rollout(m, pickHyp(rng()), rng, false, k);
        out[r.outcome]++; v += r.value;
      }
      if (!best || v > best.v + 1e-9) best = { k, v, out };
    }
    nFutures += per;
    const out = best.out;
    for (const key in out) out[key] = r3(out[key] / per);
    // One representative future per customer type, with text, for the trace (under the best policy).
    const personas = hyps.map((h, j) => {
      const rng = mulberry32(T.fnv(`${seed}:rep:${m}:${j}`));
      const r = rollout(m, h.id, rng, true, best.k); nFutures++;
      return { id: h.id, label: h.label, weight: h.weight, outcome: r.outcome, path: renderPath(twin, r.path, lang) };
    });
    return { id: null, move: m, text: moveText(m, lang), text_en: moveText(m, 'en'), blocked: null, value_usd: best.v / Math.max(1, per), ask_after: best.k, outcomes: out, personas, is_ask: m === askMove };
  });

  const waitC = cands.filter(c => !c.is_ask);
  const bestWait = waitC.reduce((b, c) => (!b || c.value_usd > b.value_usd ? c : b), null);
  const Vw = bestWait ? bestWait.value_usd : 0;
  const askC = cands.find(c => c.is_ask) || null;
  if (askC) askC.value_usd = p0 * R - (1 - p0) * Vw;
  const threshold = askC ? r3((2 * Vw) / (R + Vw)) : null;
  let chosen = null;
  if (askC && (!bestWait || askC.value_usd >= Vw)) chosen = askC;
  else chosen = bestWait;
  cands.forEach((c, i) => { c.id = `c${i + 1}`; c.score = r3(Math.max(0, c.value_usd) / R); c.value_usd = Math.round(c.value_usd * 100) / 100; });
  // A blocked candidate is shown when it teaches something: the spent ask.
  const blocked = [];
  if (s0.asked && (s0.terms_presented || s0.quote_open)) {
    blocked.push({ id: `c${cands.length + 1}`, move: 'ask_to_buy', text: lang === 'en' ? MOVE_TEXT.en.ask_to_buy : MOVE_TEXT.tr.ask_to_buy, text_en: MOVE_TEXT.en.ask_to_buy,
      blocked: { reason: 'ask again: one ask per set of terms' }, score: 0, value_usd: 0, outcomes: { buy: 0, think: 0, leave: 0, opt_out: 0, violation: 0 }, personas: [] });
  }
  return {
    threshold, p: r3(p0), price_usd: R, turns_left: turnsLeft, horizon, ask_move: askMove,
    value_ask: askC ? Math.round(askC.value_usd * 100) / 100 : null, value_wait: Math.round(Vw * 100) / 100, best_wait: bestWait ? bestWait.move : null,
    candidates: [...cands.map(({ is_ask, ...c }) => c), ...blocked],
    chosen: chosen ? chosen.id : null, chosen_move: chosen ? chosen.move : null,
    hypotheses: hyps, n_futures: nFutures, n_messages: nMessages, ms: Math.round(performance.now() - t0),
  };
}

function renderPath(twin, path, lang) {
  const out = [];
  for (const e of path || []) {
    if (out.length >= 3) break;
    if (e.by === 'agent') { out.push({ by: 'agent', text: moveText(e.move, lang) }); continue; }
    const l = T.lineFor(twin, e.label, e.stage, e.misses);
    out.push({ by: 'customer', text: lang === 'en' ? l.en : l.tr, text_en: l.en });
  }
  return out;
}

module.exports = { foresee, moveText, MOVE_TEXT, THINK, mulberry32, makeReadiness };
