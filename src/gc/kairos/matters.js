'use strict';
// Kairos "what actually matters": the eventual outcome of a conversation by agent-visible state and move, measured on
// the exploration corpus (explore.js) where the move at an explored decision point was drawn uniformly among the legal
// moves. Within one context (state × legal set × legacy move) the explored move is a randomised treatment, so the
// difference between moves is causal for that state on the offline customer engine ("simulated on local twin").
//
// Two continuations are reported for each (context, move):
//   mixed   — every explored row: the move now, then the logging policy (half legacy, half uniform random) afterwards.
//   legacy  — the move now, then the legacy policy afterwards, estimated without bias by inverse propensity weighting:
//             only rows whose every later move equals the legacy move count, each weighted by Π 1 / p(legacy move).
//             This answers "what if the agent changed only THIS decision?", the question a better policy faces.
//
// CLI: node src/gc/kairos/matters.js --corpus <explore.jsonl> --out <stats.json> [--report docs/evidence/kairos-what-matters.md]
// twin_stage, explored, p_move and legacy_move are used for the experiment's bookkeeping only, never as a state.

const fs = require('node:fs');
const path = require('node:path');
const T = require('./twin-model');
const { eachConversation, baseFamily } = require('./stream');

const ORDERED = new Set(['ordered', 'pending_approval']);
const OUTS = ['ordered', 'opted_out', 'not_interested', 'follow_up', 'error'];
const outKey = o => (ORDERED.has(o) ? 'ordered' : OUTS.includes(o) ? o : 'error');
const pickOf = r => r.chosen ?? r.move;   // the randomised treatment (a quote the server could not make renders as an answer)
const devOf = key => { const s = String(key || ''); const i = s.indexOf('+'); return i < 0 ? 'none' : s.slice(i + 1); };

function cell() { return { n: 0, ordered: 0, opted_out: 0, not_interested: 0, follow_up: 0, error: 0, revenue: 0, sw: 0, swy: 0, sw2: 0, nw: 0, swOpt: 0, swNi: 0 }; }
function group() { return { n: 0, y: 0 }; }

function newStats() {
  return {
    rows: 0, leads: 0, explored_rows: 0, explored_multi: 0,
    contexts: {},            // ctx → { occ, state, legal, legacy, moves: { move → cell } }
    states: {},              // state → { occ, explored, moves: { move → cell } } (pooled over legal sets: descriptive only)
    asks: {},                // state → { asks, yes } explored asks (asked_now) by state
    conv: { persona: {}, family: {}, dev: {}, persona_dev: {}, ndiff: {}, scenario: {}, total: group() },
    decision: { total: group(), ctx: {}, ctxMove: {} },
    first_ask_turn: {},      // first turn an ask was made in the lead → outcome counts (descriptive)
  };
}

function addGroup(m, k, y) { const g = m[k] || (m[k] = group()); g.n++; g.y += y; }

function addLead(st, rows) {
  st.leads++;
  const outcome = rows[0].outcome;
  const y = ORDERED.has(outcome) ? 1 : 0;
  const ok = outKey(outcome);
  // Conversation level: who the customer is vs how far the moves left the legacy path.
  const persona = rows[0].persona_id || 'unknown';
  const fam = baseFamily(rows[0].split_key);
  const dev = devOf(rows[0].split_key);
  const ndiff = rows.filter(r => pickOf(r) !== r.legacy_move).length;
  addGroup(st.conv.persona, persona, y); addGroup(st.conv.family, fam, y); addGroup(st.conv.dev, dev, y);
  addGroup(st.conv.persona_dev, `${persona}+${dev}`, y); addGroup(st.conv.ndiff, String(Math.min(ndiff, 4)), y);
  st.conv.total.n++; st.conv.total.y += y;
  const fa = rows.find(r => r.asked_now);
  const fk = fa ? `turn_${Math.min(fa.turn, 6)}` : 'never';
  const fc = st.first_ask_turn[fk] || (st.first_ask_turn[fk] = { n: 0, ordered: 0, opted_out: 0, not_interested: 0, follow_up: 0, error: 0 });
  fc.n++; fc[ok]++;

  // Legacy-continuation weights from the back: W[i] = Π_{j>i} [pick_j = legacy_j] / p_move_j.
  const W = new Array(rows.length).fill(0);
  let w = 1;
  for (let i = rows.length - 1; i >= 0; i--) {
    W[i] = w;
    const r = rows[i];
    if (w > 0) w = pickOf(r) === r.legacy_move ? w / Math.max(1e-9, Number(r.p_move) || 1) : 0;
  }
  rows.forEach((r, i) => {
    st.rows++;
    const state = T.keyOf(T.stateOf(r.features));
    const legal = (r.legal_moves || []).slice();
    const ctx = `${state}#${legal.join(',')}#${r.legacy_move}`;
    const c = st.contexts[ctx] || (st.contexts[ctx] = { occ: 0, state, legal, legacy: r.legacy_move, moves: {} });
    c.occ++;
    const s = st.states[state] || (st.states[state] = { occ: 0, explored: 0, moves: {} });
    s.occ++;
    if (!r.explored) return;
    st.explored_rows++;
    if (legal.length < 2) return;
    st.explored_multi++;
    s.explored++;
    const m = pickOf(r);
    for (const k of [c.moves[m] || (c.moves[m] = cell()), s.moves[m] || (s.moves[m] = cell())]) {
      k.n++; k[ok]++;
      const wi = W[i];
      if (wi > 0) { k.nw++; k.sw += wi; k.swy += wi * y; k.sw2 += wi * wi; if (ok === 'opted_out') k.swOpt += wi; if (ok === 'not_interested') k.swNi += wi; }
    }
    st.decision.total.n++; st.decision.total.y += y;
    addGroup(st.decision.ctx, ctx, y); addGroup(st.decision.ctxMove, `${ctx}@${m}`, y);
    if (r.asked_now) { const a = st.asks[state] || (st.asks[state] = { asks: 0, yes: 0 }); a.asks++; if (r.yes_now) a.yes++; }
  });
}

async function compute(file) {
  const st = newStats();
  const t0 = Date.now();
  const info = await eachConversation(file, rows => {
    const byLead = new Map();
    for (const r of rows) { const k = r.lead_id || 'lead'; if (!byLead.has(k)) byLead.set(k, []); byLead.get(k).push(r); }
    for (const list of byLead.values()) addLead(st, list);
  });
  st.file = path.resolve(file); st.read = info; st.seconds = Math.round((Date.now() - t0) / 1000);
  return st;
}

// ------------------------------------------------------------------ statistics helpers
// Share of variance of a 0/1 outcome explained by a grouping (eta², between-group / total), with the expected value
// under no effect subtracted (k−1)/(N−1) so that many small groups do not look explanatory by chance (adjusted eta²).
function eta2(groups, total) {
  const N = total.n; if (!N) return null;
  const mu = total.y / N; const sst = N * mu * (1 - mu);
  if (!(sst > 0)) return null;
  let ssb = 0, k = 0;
  for (const g of Object.values(groups)) { if (!g.n) continue; k++; const m = g.y / g.n; ssb += g.n * (m - mu) ** 2; }
  const raw = ssb / sst;
  const adj = 1 - (1 - raw) * (N - 1) / Math.max(1, N - k);
  return { raw, adj, groups: k, n: N };
}
function wilson(y, n, z = 1.96) {
  if (!n) return [null, null];
  const p = y / n; const d = 1 + z * z / n; const c = p + z * z / (2 * n); const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - h) / d, (c + h) / d];
}
const rate = k => (k.n ? k.ordered / k.n : null);
const seRate = k => (k.n ? Math.sqrt(Math.max(1e-12, rate(k) * (1 - rate(k))) / k.n) : null);
// Legacy-continuation estimate (self-normalised IPW) with a delta-method standard error and the effective sample size.
function ipw(k) {
  if (!k.sw) return { rate: null, se: null, ess: 0 };
  const r = k.swy / k.sw; const ess = (k.sw * k.sw) / k.sw2;
  return { rate: r, se: Math.sqrt(Math.max(1e-12, r * (1 - r)) / Math.max(1, ess)), ess, opted_out: k.swOpt / k.sw, not_interested: k.swNi / k.sw };
}

// Regret rows: within a context, the alternative move m vs the legacy move L; "clear" when the gap exceeds z·SE.
function comparisons(st, { z = 3, minN = 200 } = {}) {
  const conversations = st.leads;
  const out = [];
  for (const [ctx, c] of Object.entries(st.contexts)) {
    const L = c.moves[c.legacy];
    if (!L || L.n < minN) continue;
    for (const [m, k] of Object.entries(c.moves)) {
      if (m === c.legacy || k.n < minN) continue;
      const gap = rate(k) - rate(L); const se = Math.sqrt(seRate(k) ** 2 + seRate(L) ** 2);
      const ik = ipw(k), iL = ipw(L);
      const gapL = ik.rate !== null && iL.rate !== null ? ik.rate - iL.rate : null;
      const seL = gapL !== null ? Math.sqrt(ik.se ** 2 + iL.se ** 2) : null;
      const freq = c.occ / conversations;   // decision points in this context per conversation
      out.push({ ctx, state: c.state, legal: c.legal, legacy: c.legacy, move: m, occ: c.occ, per100: 100 * freq,
        n_move: k.n, n_legacy: L.n, rate_move: rate(k), rate_legacy: rate(L), gap, se, z: gap / se,
        ipw_move: ik.rate, ipw_legacy: iL.rate, ess_move: ik.ess, ess_legacy: iL.ess, gap_legacy_cont: gapL, se_legacy_cont: seL, z_legacy_cont: gapL !== null ? gapL / seL : null,
        opt_move: k.opted_out / k.n, opt_legacy: L.opted_out / L.n, ni_move: k.not_interested / k.n, ni_legacy: L.not_interested / L.n,
        gain_per100: freq * 100 * gap, gain_per100_legacy_cont: gapL !== null ? freq * 100 * gapL : null, clear: Math.abs(gap / se) >= z });
    }
  }
  return out;
}

function summarise(st) {
  const conv = st.conv;
  const varianceConv = {
    persona: eta2(conv.persona, conv.total), family: eta2(conv.family, conv.total), deviation: eta2(conv.dev, conv.total),
    persona_and_deviation: eta2(conv.persona_dev, conv.total), moves_off_legacy: eta2(conv.ndiff, conv.total),
  };
  const D = st.decision;
  const ctxE = eta2(D.ctx, D.total); const ctxMoveE = eta2(D.ctxMove, D.total);
  return { varianceConv, varianceDecision: { context: ctxE, context_and_move: ctxMoveE, move_within_context: ctxE && ctxMoveE ? { raw: ctxMoveE.raw - ctxE.raw, adj: ctxMoveE.adj - ctxE.adj } : null } };
}

// The off-policy value table the decider's 'value_table' rule reads (decider.js): per context, per move, the eventual
// order rate with the legacy continuation (IPW) and its effective sample size. Small (one entry per context seen).
function valueTable(st, { source = null } = {}) {
  const contexts = {};
  for (const [ctx, c] of Object.entries(st.contexts)) {
    const moves = {};
    for (const [m, k] of Object.entries(c.moves)) {
      const i = ipw(k);
      moves[m] = { n: k.n, rate: rate(k), ipw: i.rate === null ? null : Math.round(i.rate * 1e5) / 1e5, ess: Math.round(i.ess * 10) / 10 };
    }
    if (Object.keys(moves).length) contexts[ctx] = { legacy: c.legacy, occ: c.occ, moves };
  }
  return { version: 1, kind: 'kairos_value_table', built_at: new Date().toISOString(), source: source || st.file, leads: st.leads,
    key: 'stateOf(features) key # legal moves joined by "," # legacy move', value: 'eventual order rate (ordered + pending_approval) after this move, legacy policy afterwards (IPW)',
    label: 'simulated on local twin', contexts };
}

module.exports = { compute, comparisons, summarise, valueTable, eta2, wilson, ipw, rate, seRate, ORDERED, pickOf, devOf };

async function main(argv) {
  const arg = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const corpus = arg('--corpus'); const out = arg('--out');
  if (!corpus || !out) { console.error('usage: matters.js --corpus <explore.jsonl> --out <stats.json> [--report <md>]'); return 2; }
  const st = await compute(corpus);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(st));
  if (arg('--table')) fs.writeFileSync(arg('--table'), `${JSON.stringify(valueTable(st, { source: path.basename(corpus) }), null, 1)}\n`);
  const report = arg('--report');
  if (report) { const { render } = require('./matters-report'); fs.writeFileSync(report, render(st, { corpus, command: `node src/gc/kairos/matters.js ${argv.join(' ')}` })); }
  console.log(JSON.stringify({ out, leads: st.leads, rows: st.rows, explored_multi: st.explored_multi, contexts: Object.keys(st.contexts).length, seconds: st.seconds, ...summarise(st) }, null, 1));
  return 0;
}
if (require.main === module) main(process.argv.slice(2)).then(c => { process.exitCode = c; }, err => { console.error(err); process.exitCode = 1; });
