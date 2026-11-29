'use strict';
// Minion readiness fitter (builder B): L2-regularised logistic regression in plain JavaScript.
//
//   readiness = P(the customer's very next line is an unconditional yes | an ask is made now, features now)
//
// Fitted ONLY on rows with asked_now: true, label yes_now. Numeric state features (any feature with values outside
// 0..1) are standardised for the optimiser; 0..1 signals are used as they are. The written weights are in RAW feature
// units, so weight × value is the visible log-odds evidence a feature adds. Optimiser: Newton / IRLS with step halving
// (deterministic). Regularisation strength: chosen on the training side by cross-validation over whole families.
//
// CLI:
//   node src/gc/minion/fit.js --corpus "<glob>[,<glob>]" --out src/gc/minion/weights.json \
//     --report docs/evidence/minion-calibration.md [--force] [--holdout 0.3] [--seed 1] [--bootstrap 200]
//     [--exclude n_turn,turns_left]   (the default; --exclude "" keeps every feature)
// Refusals (fewer than 200 asks, fewer than 6 held-out families, hold-out Brier not better than the stage-only
// baseline) block writing unless --force. Honesty flags (answers fixed per persona; hold-out AUC > 0.98 on logs alone)
// still write the weights, but with provisional: true and the reason.
// --corpus accepts corpus JSONL (README §2) and raw conversation logs (conversations.jsonl), detected per line.

const fs = require('fs');
const path = require('path');
const C = require('./corpus');

const BASELINE_FEATURES = Object.freeze(['quote_open', 'terms_presented', 'n_turn']);
const L2_GRID = Object.freeze([0.03, 0.1, 0.3, 1, 3, 10, 30, 100]);
const MIN_ASKS = 200;
const MIN_HOLDOUT_FAMILIES = 6;
// Time is not evidence: in the logs these only encode WHEN the old policy chose to ask. The horizon belongs to the
// stopping rule (foresight lowers the threshold as turns run out), not to the belief about the customer.
const DEFAULT_EXCLUDE = Object.freeze(['n_turn', 'turns_left']);

const sigmoid = z => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const clampP = p => Math.min(1 - 1e-12, Math.max(1e-12, p));

// ---------------------------------------------------------------- linear algebra (small dense)
function cholSolve(A, b) {
  const n = b.length; const L = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      if (i === j) { if (s <= 1e-14) s = 1e-14; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k][i] * x[k]; x[i] = s / L[i][i]; }
  return x;
}
function invDiag(A) { // diagonal of A⁻¹ (A symmetric positive definite)
  const n = A.length; const out = new Float64Array(n);
  for (let i = 0; i < n; i++) { const e = new Float64Array(n); e[i] = 1; out[i] = cholSolve(A, e)[i]; }
  return out;
}

// ---------------------------------------------------------------- core optimiser
// X: array of Float64Array rows, column 0 = 1 (intercept, not penalised). Returns {beta, iters, hessian, converged}.
function irls(X, y, l2, { maxIter = 100, tol = 1e-9, sampleWeights = null } = {}) {
  const n = X.length; const d = X[0] ? X[0].length : 1;
  let beta = new Float64Array(d);
  const sw = sampleWeights || new Float64Array(n).fill(1);
  const objective = b => {
    let f = 0;
    for (let i = 0; i < n; i++) { let z = 0; for (let j = 0; j < d; j++) z += X[i][j] * b[j]; const p = clampP(sigmoid(z)); f -= sw[i] * (y[i] ? Math.log(p) : Math.log(1 - p)); }
    for (let j = 1; j < d; j++) f += 0.5 * l2 * b[j] * b[j];
    return f;
  };
  let f = objective(beta); let H = null; let iters = 0; let converged = false;
  for (; iters < maxIter; iters++) {
    const g = new Float64Array(d); H = Array.from({ length: d }, () => new Float64Array(d));
    for (let i = 0; i < n; i++) {
      let z = 0; const xi = X[i];
      for (let j = 0; j < d; j++) z += xi[j] * beta[j];
      const p = sigmoid(z); const w = sw[i] * Math.max(p * (1 - p), 1e-10); const r = sw[i] * ((y[i] ? 1 : 0) - p);
      for (let j = 0; j < d; j++) { if (xi[j] === 0) continue; g[j] += xi[j] * r; const wx = w * xi[j]; for (let k = 0; k <= j; k++) H[j][k] += wx * xi[k]; }
    }
    for (let j = 0; j < d; j++) for (let k = 0; k < j; k++) H[k][j] = H[j][k];
    for (let j = 1; j < d; j++) { g[j] -= l2 * beta[j]; H[j][j] += l2; }
    H[0][0] += 1e-9;
    const step = cholSolve(H, g);
    let t = 1; let next; let fNext;
    for (let h = 0; h < 40; h++) { next = beta.map((b, j) => b + t * step[j]); fNext = objective(next); if (fNext <= f + 1e-12) break; t /= 2; }
    const maxStep = Math.max(...step.map(s => Math.abs(s * t)));
    beta = next; const df = f - fNext; f = fNext;
    if (maxStep < tol || Math.abs(df) < 1e-12) { converged = true; iters++; break; }
  }
  return { beta, iters, hessian: H, converged, objective: f };
}

// ---------------------------------------------------------------- data prep
function askRows(rows) {
  const out = [];
  rows.forEach((r, i) => {
    if (!r || r.asked_now !== true) return;
    C.assertFrozen(r.features, `row ${i} (${r.conv_id || '?'} turn ${r.turn ?? '?'})`);
    if (typeof r.yes_now !== 'boolean') throw new Error(`row ${i}: yes_now must be boolean on an ask row`);
    out.push(r);
  });
  return out;
}
function featureNames(rows) {
  const s = new Set();
  for (const r of rows) for (const k of Object.keys(r.features)) s.add(k);
  return [...s].sort();
}
// Scaling plan from training rows: numeric features outside 0..1 are standardised, constant ones are dropped.
function scalingPlan(rows, names) {
  const plan = {};
  for (const f of names) {
    const v = rows.map(r => Number(r.features[f] ?? 0));
    let min = Infinity, max = -Infinity;   // (no spread: hundreds of thousands of asks exceed the argument limit)
    for (const x of v) { if (x < min) min = x; if (x > max) max = x; }
    const mean = v.reduce((a, b) => a + b, 0) / (v.length || 1);
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length || 1));
    if (!(sd > 1e-12)) plan[f] = { use: false, why: v.length ? `constant ${min} in training asks` : 'no training asks' };
    else if (min < 0 || max > 1) plan[f] = { use: true, standardised: true, mean, sd };
    else plan[f] = { use: true, standardised: false, mean: 0, sd: 1 };
  }
  return plan;
}
function design(rows, used, plan) {
  return rows.map(r => {
    const x = new Float64Array(used.length + 1); x[0] = 1;
    used.forEach((f, j) => { const p = plan[f]; x[j + 1] = (Number(r.features[f] ?? 0) - p.mean) / p.sd; });
    return x;
  });
}

// fit(rows, {l2, features}) → weights in raw units (README §3 shape, without metrics). rows may contain non-ask rows.
function fit(rows, { l2 = 1, features = null, sampleWeights = null, withSe = true } = {}) {
  const asks = askRows(rows);
  if (!asks.length) throw new Error('fit: no ask rows (asked_now: true)');
  const names = features ? features.slice().sort() : featureNames(asks);
  const plan = scalingPlan(asks, names);
  const used = names.filter(f => plan[f].use);
  let X = design(asks, used, plan); let y = asks.map(r => (r.yes_now ? 1 : 0));
  // Identical (features, label) rows collapse into one weighted row: the likelihood is the same, the optimiser is
  // hundreds of times faster on the exploration corpus (360,000 asks, a few thousand distinct feature patterns).
  if (!sampleWeights) {
    const idx = new Map(); const X2 = []; const y2 = []; const w2 = [];
    X.forEach((x, i) => {
      const k = `${y[i]}|${x.join(',')}`;
      const j = idx.get(k);
      if (j === undefined) { idx.set(k, X2.length); X2.push(x); y2.push(y[i]); w2.push(1); } else w2[j]++;
    });
    if (X2.length < X.length) { X = X2; y = y2; sampleWeights = Float64Array.from(w2); }
  }
  const { beta, hessian, converged, iters } = irls(X, y, l2, { sampleWeights });
  const weights = {}; let intercept = beta[0]; const se = {};
  const diag = withSe ? invDiag(hessian) : null;
  for (const f of names) weights[f] = 0;
  used.forEach((f, j) => {
    const p = plan[f]; const w = beta[j + 1] / p.sd; weights[f] = w; intercept -= w * p.mean;
    if (diag) se[f] = Math.sqrt(Math.max(0, diag[j + 1])) / p.sd;
  });
  const scaling = {};
  for (const f of names) scaling[f] = plan[f].use ? (plan[f].standardised ? { standardised: true, mean: plan[f].mean, sd: plan[f].sd } : { standardised: false }) : { dropped: plan[f].why };
  return { intercept, weights, l2, scaling, se: diag ? se : null, converged, iters };
}

function predict(model, features) {
  let z = model.intercept;
  for (const [f, w] of Object.entries(model.weights)) { const v = Number(features?.[f]); if (w && Number.isFinite(v)) z += w * v; }
  return sigmoid(z);
}

// ---------------------------------------------------------------- metrics
function brier(ps, ys) { return ps.reduce((a, p, i) => a + (p - ys[i]) ** 2, 0) / (ps.length || 1); }
function logLoss(ps, ys) { return -ps.reduce((a, p, i) => a + (ys[i] ? Math.log(clampP(p)) : Math.log(1 - clampP(p))), 0) / (ps.length || 1); }
function auc(ps, ys) { // Mann-Whitney with average ranks for ties
  const idx = ps.map((p, i) => i).sort((a, b) => ps[a] - ps[b]);
  const ranks = new Array(ps.length);
  for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && ps[idx[j + 1]] === ps[idx[i]]) j++; const r = (i + j) / 2 + 1; for (let k = i; k <= j; k++) ranks[idx[k]] = r; i = j + 1; }
  const nPos = ys.filter(Boolean).length; const nNeg = ys.length - nPos;
  if (!nPos || !nNeg) return null;
  const sumPos = ranks.reduce((a, r, i) => a + (ys[i] ? r : 0), 0);
  return (sumPos - nPos * (nPos + 1) / 2) / (nPos * nNeg);
}
function reliability(ps, ys, bins = 10) {
  const out = [];
  for (let b = 0; b < bins; b++) {
    const lo = b / bins; const hi = (b + 1) / bins;
    const idx = ps.map((p, i) => i).filter(i => ps[i] >= lo && (b === bins - 1 ? ps[i] <= hi : ps[i] < hi));
    out.push({ lo, hi, n: idx.length, mean_p: idx.length ? idx.reduce((a, i) => a + ps[i], 0) / idx.length : null, rate: idx.length ? idx.reduce((a, i) => a + ys[i], 0) / idx.length : null });
  }
  return out;
}
function evaluate(model, rows) {
  const asks = rows.filter(r => r.asked_now);
  const ps = asks.map(r => predict(model, r.features)); const ys = asks.map(r => (r.yes_now ? 1 : 0));
  return { n: asks.length, brier: brier(ps, ys), log_loss: logLoss(ps, ys), auc: auc(ps, ys), base_rate: ys.reduce((a, b) => a + b, 0) / (ys.length || 1), reliability: reliability(ps, ys), ps, ys };
}

// ---------------------------------------------------------------- model selection and uncertainty
function familyFolds(rows, k, seed) {
  const keys = C.shuffled([...new Set(rows.map(C.familyKey))].sort(), seed);
  const folds = Array.from({ length: Math.min(k, keys.length) }, () => new Set());
  keys.forEach((key, i) => folds[i % folds.length].add(key));
  return folds;
}
function chooseL2(trainRows, { grid = L2_GRID, k = 5, seed = 1, features = null } = {}) {
  const asks = trainRows.filter(r => r.asked_now);
  const folds = familyFolds(asks, k, seed);
  if (folds.length < 2) return { l2: 1, table: [], note: 'fewer than 2 training families: l2 fixed at 1' };
  const table = grid.map(l2 => {
    let ll = 0; let n = 0; let br = 0;
    for (const fold of folds) {
      const tr = asks.filter(r => !fold.has(C.familyKey(r))); const te = asks.filter(r => fold.has(C.familyKey(r)));
      if (!tr.length || !te.length) continue;
      const m = fit(tr, { l2, features, withSe: false });
      for (const r of te) { const p = predict(m, r.features); const y = r.yes_now ? 1 : 0; ll -= y ? Math.log(clampP(p)) : Math.log(1 - clampP(p)); br += (p - y) ** 2; n++; }
    }
    return { l2, cv_log_loss: ll / (n || 1), cv_brier: br / (n || 1) };
  });
  const best = table.reduce((a, b) => (b.cv_log_loss < a.cv_log_loss - 1e-12 ? b : a));
  return { l2: best.l2, table, folds: folds.length };
}
function bootstrapFamilies(trainRows, { l2, B = 200, seed = 7, features = null } = {}) {
  const asks = trainRows.filter(r => r.asked_now);
  const keys = [...new Set(asks.map(C.familyKey))].sort();
  const byKey = new Map(keys.map(k => [k, []]));
  for (const r of asks) byKey.get(C.familyKey(r)).push(r);
  const rnd = C.mulberry32(seed); const draws = {};
  for (let b = 0; b < B; b++) {
    const sample = [];
    for (let i = 0; i < keys.length; i++) sample.push(...byKey.get(keys[Math.floor(rnd() * keys.length)]));
    if (!sample.some(r => r.yes_now) || !sample.some(r => !r.yes_now)) continue;
    const m = fit(sample, { l2, features, withSe: false });
    for (const [f, w] of Object.entries(m.weights)) (draws[f] ||= []).push(w);
  }
  const out = {};
  for (const [f, ws] of Object.entries(draws)) {
    const s = ws.slice().sort((a, b) => a - b); const q = p => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
    out[f] = { lo90: q(0.05), hi90: q(0.95), n: s.length };
  }
  return out;
}

// Persona determinism: how far the answer to an ask is fixed by which persona is talking.
function personaDeterminism(rows) {
  const asks = rows.filter(r => r.asked_now);
  const byPersona = new Map();
  for (const r of asks) { const k = r.persona_id || r.split_key; const p = byPersona.get(k) || { n: 0, yes: 0 }; p.n++; if (r.yes_now) p.yes++; byPersona.set(k, p); }
  const ps = [...byPersona.values()];
  const pure = ps.filter(p => p.yes === 0 || p.yes === p.n).length;
  const majority = ps.reduce((a, p) => a + Math.max(p.yes, p.n - p.yes), 0);
  return { personas: ps.length, pure, pure_share: ps.length ? pure / ps.length : 0, majority, asks: asks.length, majority_share: asks.length ? majority / asks.length : 0 };
}
const DETERMINISM_PURE_SHARE = 0.5;   // "answers fixed per persona for most personas"
const DETERMINISM_MAJORITY_SHARE = 0.8;
const MAX_LOG_ONLY_AUC = 0.98;

// Honesty flags: the weights are still written (exit 0), but marked provisional with these reasons.
function honestyFlags({ all, evalBySource }) {
  const flags = [];
  const d = personaDeterminism(all);
  if (d.personas && (d.pure_share > DETERMINISM_PURE_SHARE || d.majority_share >= DETERMINISM_MAJORITY_SHARE)) {
    flags.push(`answers are fixed per persona: for ${d.pure} of ${d.personas} personas every ask got the same answer, and knowing only the persona predicts ${d.majority} of ${d.asks} answers (${(100 * d.majority_share).toFixed(1)} %); the model mostly recognises persona scripts`);
  }
  const logOnly = all.every(r => r.source === 'log' || r.source === 'live');
  const logEval = evalBySource?.log;
  if (logOnly && logEval && logEval.auc !== null && logEval.auc > MAX_LOG_ONLY_AUC) {
    flags.push(`hold-out AUC ${logEval.auc.toFixed(3)} on logs alone (> ${MAX_LOG_ONLY_AUC}): near-perfect separation of unseen families in a scripted engine means persona-script recognition, not general skill`);
  }
  return flags;
}

// Warnings that do not change the provisional flag but must travel with the weights.
function computeCaveats({ all, trainAsks, model, exclude }) {
  const out = [];
  if (exclude.length) out.push(`excluded from the readiness model: ${exclude.map(f => `\`${f}\``).join(', ')} (time is not evidence: in the logs these only encode when the old policy chose to ask; the horizon belongs to the stopping rule in foresight, which lowers the threshold as turns run out). They stay in the stage-only baseline.`);
  const turns = new Map();
  for (const r of all) { const t = r.features.n_turn; const c = turns.get(t) || { points: 0, asks: 0 }; c.points++; if (r.asked_now) c.asks++; turns.set(t, c); }
  const thin = [...turns.entries()].filter(([, c]) => c.points && c.asks < 5).map(([t]) => t).sort((a, b) => a - b);
  if (thin.length) out.push(`fewer than 5 asks at turn(s) ${thin.join(', ')}: readiness there is extrapolated`);
  const used = Object.keys(model.scaling).filter(f => !model.scaling[f].dropped);
  const cols = new Map(used.map(v => [v, trainAsks.map(r => Number(r.features[v] ?? 0))]));
  const col = v => cols.get(v);
  for (let i = 0; i < used.length; i++) {
    for (let j = i + 1; j < used.length; j++) {
      const a = col(used[i]); const b = col(used[j]); const n = a.length;
      const ma = a.reduce((x, y) => x + y, 0) / n; const mb = b.reduce((x, y) => x + y, 0) / n;
      let sab = 0; let saa = 0; let sbb = 0;
      for (let k = 0; k < n; k++) { sab += (a[k] - ma) * (b[k] - mb); saa += (a[k] - ma) ** 2; sbb += (b[k] - mb) ** 2; }
      const r = sab / (Math.sqrt(saa * sbb) || 1);
      if (Math.abs(r) > 0.98) out.push(`\`${used[i]}\` and \`${used[j]}\` move together (correlation ${r.toFixed(3)} in training asks): they carry one effect and the split of weight between them is arbitrary (L2 shares it); only their combined effect, ${(model.weights[used[i]] + Math.sign(r) * model.weights[used[j]]).toFixed(2)} per unit of \`${used[i]}\`, is supported by the data`);
    }
  }
  if (all.every(r => r.source === 'log' || r.source === 'live')) out.push('every ask in this corpus was made where the logged (legacy) policy chose to make it: the model says nothing about what waiting would do');
  return out;
}

function evaluateBySource(model, base, holdoutRows) {
  const out = {};
  for (const s of [...new Set(holdoutRows.map(r => r.source || 'unknown'))].sort()) {
    const rows = holdoutRows.filter(r => (r.source || 'unknown') === s);
    if (!rows.some(r => r.asked_now)) continue;
    const m = evaluate(model, rows); const b = evaluate(base, rows);
    out[s] = { n: m.n, base_rate: m.base_rate, brier: m.brier, brier_baseline: b.brier, log_loss: m.log_loss, log_loss_baseline: b.log_loss, auc: m.auc, auc_baseline: b.auc,
      reliability: m.reliability, reliability_baseline: b.reliability };
  }
  return out;
}

// ---------------------------------------------------------------- pipeline
function runPipeline(rows, { holdout = 0.3, seed = 1, bootstrap = 200, force = false, corpusStats = null, exclude = DEFAULT_EXCLUDE } = {}) {
  exclude = [...new Set((exclude || []).map(String).filter(Boolean))].sort();
  const all = rows.slice();
  askRows(all); // validates every ask row (frozen features, boolean label) before anything is fitted
  const split = C.splitByKey(all, holdout, seed);
  const trainAsks = split.train.filter(r => r.asked_now); const holdAsks = split.holdout.filter(r => r.asked_now);
  const holdoutFamiliesWithAsks = new Set(holdAsks.map(C.familyKey)).size;
  const reasons = [];
  const totalAsks = trainAsks.length + holdAsks.length;
  if (totalAsks < MIN_ASKS) reasons.push(`only ${totalAsks} asks in the corpus (minimum ${MIN_ASKS})`);
  if (holdoutFamiliesWithAsks < MIN_HOLDOUT_FAMILIES) reasons.push(`only ${holdoutFamiliesWithAsks} held-out families with asks (minimum ${MIN_HOLDOUT_FAMILIES})`);
  let model = null; let base = null; let cv = null; let evalM = null; let evalB = null; let boot = null; let evalBySource = null; let timeDiagnostic = null;
  const features = featureNames(trainAsks).filter(f => !exclude.includes(f));
  const canFit = trainAsks.some(r => r.yes_now) && trainAsks.some(r => !r.yes_now) && features.length > 0;
  if (!canFit) reasons.push('training asks contain only one label value (or no features): nothing to fit');
  else {
    cv = chooseL2(split.train, { seed, features });
    model = fit(split.train, { l2: cv.l2, features });
    const cvB = chooseL2(split.train, { seed, features: BASELINE_FEATURES.slice() });
    base = fit(split.train, { l2: cvB.l2, features: BASELINE_FEATURES.slice() });
    if (holdAsks.length) {
      evalM = evaluate(model, split.holdout); evalB = evaluate(base, split.holdout);
      evalBySource = evaluateBySource(model, base, split.holdout);
      if (!(evalM.brier < evalB.brier)) reasons.push(`hold-out Brier ${evalM.brier.toFixed(4)} is not better than the stage-only baseline ${evalB.brier.toFixed(4)}`);
    } else reasons.push('no asks in the held-out families');
    if (bootstrap > 0) boot = bootstrapFamilies(split.train, { l2: cv.l2, B: bootstrap, seed: seed + 6, features });
    // Diagnostic only (never written as the weights): the same fit WITH the excluded time features, on the same split.
    // It shows how much the excluded features would add on held-out families, i.e. what the exclusion costs.
    if (exclude.length && holdAsks.length) {
      const withTime = featureNames(trainAsks);
      if (withTime.length > features.length) {
        const mt = fit(split.train, { l2: cv.l2, features: withTime, withSe: false });
        const et = evaluate(mt, split.holdout);
        timeDiagnostic = { features: exclude, brier: et.brier, log_loss: et.log_loss, auc: et.auc, n: et.n,
          weights: Object.fromEntries(exclude.map(f => [f, mt.weights[f] ?? 0])), by_source: evaluateBySource(mt, base, split.holdout) };
      }
    }
  }
  const caveats = model ? computeCaveats({ all, trainAsks, model, exclude }) : [];
  const flags = model ? honestyFlags({ all, evalBySource }) : [];
  const ok = reasons.length === 0;          // refusals: block writing unless --force
  const provisional = !ok || flags.length > 0; // honesty flags: write, but provisional
  const bySource = {};
  for (const r of all) { const s = r.source || 'unknown'; const b = (bySource[s] ||= { rows: 0, asks: 0, yes: 0, families: new Set() }); b.rows++; if (r.asked_now) b.asks++; if (r.yes_now) b.yes++; b.families.add(C.familyKey(r)); }
  for (const b of Object.values(bySource)) b.families = b.families.size;
  const artefact = model ? {
    version: 1,
    fitted_at: new Date().toISOString(),
    provisional,
    provisional_reasons: [...reasons, ...flags],
    caveats,
    excluded_features: exclude,
    target: 'P(customer\'s very next line is an unconditional yes | an ask (terms with a currency token, or the purchase question) is made now)',
    intercept: model.intercept,
    weights: model.weights,
    units: 'raw feature units: logit = intercept + sum(weight × value)',
    l2: model.l2,
    scaling: model.scaling,
    uncertainty: Object.fromEntries(Object.keys(model.weights).map(f => [f, { se: model.se?.[f] ?? null, lo90: boot?.[f]?.lo90 ?? null, hi90: boot?.[f]?.hi90 ?? null }])),
    trained_on: {
      rows: all.length, asks: totalAsks, families: split.trainKeys.length + split.holdoutKeys.length,
      train_asks: trainAsks.length, holdout_asks: holdAsks.length, train_families: split.trainKeys, holdout_families: split.holdoutKeys,
      by_source: bySource, holdout_share: holdout, seed, signal_reader: corpusStats?.signal_reader ?? null,
    },
    metrics: evalM ? {
      brier_holdout: evalM.brier, brier_baseline: evalB.brier, log_loss_holdout: evalM.log_loss, log_loss_baseline: evalB.log_loss,
      auc: evalM.auc, auc_baseline: evalB.auc, base_rate_holdout: evalM.base_rate, n_holdout: evalM.n,
      reliability: evalM.reliability, reliability_baseline: evalB.reliability, by_source: evalBySource,
    } : null,
    baseline: { features: BASELINE_FEATURES.slice(), intercept: base.intercept, weights: base.weights, l2: base.l2 },
    cv: { metric: 'log loss, folds = whole training families', table: cv.table, folds: cv.folds },
    ...(timeDiagnostic ? { diagnostic_with_excluded: { features: timeDiagnostic.features, brier_holdout: timeDiagnostic.brier, log_loss_holdout: timeDiagnostic.log_loss, auc: timeDiagnostic.auc, weights: timeDiagnostic.weights } } : {}),
  } : null;
  return { ok, provisional, force, reasons, flags, caveats, exclude, artefact, split, model, base, evalM, evalB, evalBySource, timeDiagnostic, rows: all };
}

// ---------------------------------------------------------------- report
const pct = x => (x === null || x === undefined ? '—' : `${(100 * x).toFixed(1)} %`);
const f3 = x => (x === null || x === undefined ? '—' : Number(x).toFixed(3));
const f2 = x => (x === null || x === undefined ? '—' : Number(x).toFixed(2));
const sgn = x => (x >= 0 ? `+${x.toFixed(2)}` : x.toFixed(2));

function lastLineKind(f) {
  const on = k => Number(f[k] || 0) >= 0.5;
  if (on('s_stop') || on('s_no')) return 'stop / no';
  if (on('s_yes_unconditional')) return 'yes';
  if (on('s_yes_conditional')) return 'conditional yes';
  if (on('s_asks_how_to_buy')) return 'asks how to buy';
  if (on('s_asks_price') || on('s_asks_discount')) return 'asks price / discount';
  if (Object.keys(f).some(k => k.startsWith('s_objection_') && on(k))) return 'objection';
  if (on('s_defers') || on('s_wants_channel')) return 'defers / wants another channel';
  if (on('s_asks_logistics')) return 'logistics question';
  if (on('s_ack')) return 'acknowledgement only';
  return 'other';
}

const READINGS = {
  s_asks_price: 'the customer\'s last line asks the price', s_asks_discount: 'the last line asks about a discount',
  s_states_budget: 'the last line states a budget', s_asks_how_to_buy: 'the last line asks how to buy',
  s_asks_logistics: 'the last line asks about dates, programme, invoice, language or refunds',
  s_objection_travel: 'the last line worries about travel cost', s_objection_value: 'the last line doubts the value or price',
  s_objection_time: 'the last line says time is short', s_objection_trust: 'the last line doubts a promise (guarantees)',
  s_objection_other: 'the last line hesitates for another reason (not convinced, unsure the event fits)', s_yes_unconditional: 'the last line already says yes',
  s_yes_conditional: 'the last line says yes with a condition', s_defers: 'the last line puts the decision off',
  s_wants_channel: 'the last line asks for WhatsApp / e-mail', s_ack: 'the last line acknowledges an answer',
  s_asks_question: 'the last line contains a question or asks for information',
  s_unanswered: 'the last line complains an earlier question went unanswered (or repeats it)',
  s_no: 'the last line refuses', s_stop: 'the last line asks us to stop contacting',
  n_turn: 'per agent turn already taken', turns_left: 'per agent turn still left', n_misses: 'per question the agent missed',
  n_objections_raised: 'per objection raised so far', n_objections_answered: 'per objection already answered',
  quote_open: 'a quote existed before this turn', terms_presented: 'the price was already stated on an earlier turn',
  asked: 'an earlier ask was already made', budget_known: 'the customer\'s budget is known',
  budget_ge_price: 'the budget covers the quoted price (0.5 = unknown)',
  ch_voice: 'the conversation is on voice', ch_whatsapp: 'on WhatsApp', ch_email: 'on e-mail',
  seg_founder: 'segment founder', seg_investor: 'segment investor', seg_student: 'segment student', seg_operator: 'segment operator',
};

function cellTable(rows, keyFn, order) {
  const cells = new Map();
  for (const r of rows) { const k = keyFn(r); const c = cells.get(k) || { points: 0, asks: 0, yes: 0 }; c.points++; if (r.asked_now) c.asks++; if (r.yes_now) c.yes++; cells.set(k, c); }
  const keys = order ? order.filter(k => cells.has(k) || true) : [...cells.keys()].sort();
  return keys.map(k => ({ key: k, ...(cells.get(k) || { points: 0, asks: 0, yes: 0 }) }));
}

function renderReport(res, { corpusSpec = '', corpusStats = null, command = '', wrote = false, outPath = '' } = {}) {
  const A = res.artefact; const rows = res.rows; const asks = rows.filter(r => r.asked_now);
  const L = [];
  L.push('# Minion readiness: calibration report', '');
  const logOnly = rows.every(r => r.source === 'log' || r.source === 'live');
  const personaFlag = (res.flags || []).some(f => /fixed per persona|persona-script/.test(f));
  if (logOnly && personaFlag) {
    L.push('**In plain words: this model, fitted on the logs alone, mostly recognises persona scripts.** The logged customers come from a scripted engine whose answer to an ask is nearly fixed per persona, and the old agent asked only where its own policy chose to. So the model learns *which kind of customer is talking*, not *when an ask will land*. Its weights are marked provisional until the exploration corpus (randomised legal moves) is added.', '');
  } else if (personaFlag) {
    L.push('**In plain words: the answers in this corpus are still nearly fixed per persona, so part of what the model learns is which persona script is talking.** The weights are marked provisional for that reason.', '');
  }
  L.push(`Generated by \`src/gc/minion/fit.js\` on ${new Date().toISOString().slice(0, 10)}. Command:`, '', '```', command, '```', '');
  L.push('**What the number means.** Readiness is the probability that, if the agent makes its purchase ask *now* (states the terms with a currency amount while a quote is open, or asks the purchase question), the customer\'s very next line is an unconditional yes. It is a logistic regression: every feature adds `weight × value` to the log-odds, so each customer line moves readiness by a visible amount. This report checks whether "80 %" means 80 %.', '');
  // status
  L.push('## Status', '');
  if (res.ok && !(res.flags || []).length) L.push(`The fit passed every check. Weights ${wrote ? `were written to \`${outPath}\`` : 'were not written'}.`, '');
  else if (res.ok) {
    L.push(`**Provisional.** The refusal checks (≥ ${MIN_ASKS} asks, ≥ ${MIN_HOLDOUT_FAMILIES} held-out families, hold-out Brier better than the stage-only baseline) passed, and the weights ${wrote ? `were written to \`${outPath}\`` : 'were not written'} with \`provisional: true\` because of the honesty checks:`, '');
    for (const r of res.flags) L.push(`- ${r}`);
    L.push('');
  } else {
    L.push(`**Provisional.** ${wrote ? `Weights were written to \`${outPath}\` only because \`--force\` was given; the artefact carries \`provisional: true\`.` : 'Weights were NOT written.'} Reasons:`, '');
    for (const r of [...res.reasons, ...(res.flags || [])]) L.push(`- ${r}`);
    L.push('');
  }
  L.push('### Time is not evidence', '');
  if ((res.exclude || []).length) L.push(`Excluded from the readiness model: ${res.exclude.map(f => `\`${f}\``).join(', ')}. In the logs these only encode *when* the old policy chose to ask (with them in, the log-only fit put +5.5 log-odds on every turn), so a weight on them would make readiness rise just because time passes. The horizon belongs to the stopping rule — foresight lowers the ask threshold as turns run out — not to the belief about the customer. They stay in the stage-only baseline. (Turn this off with \`--exclude ""\`.)`, '');
  else L.push('No feature was excluded (`--exclude ""`): weights on turn counters describe the logged policy\'s timing, not the customer.', '');
  // data
  L.push('## Data used', '');
  L.push(`Corpus: \`${corpusSpec}\` (${corpusStats?.files?.length ?? '?'} files). Signal reader: **${corpusStats?.signal_reader || 'corpus rows (precomputed)'}**.`, '');
  L.push('| source | decision points | asks | yes after ask | families |', '|---|---:|---:|---:|---:|');
  for (const [s, b] of Object.entries(A?.trained_on.by_source || {})) L.push(`| ${s} | ${b.rows} | ${b.asks} | ${b.yes} | ${b.families} |`);
  L.push('');
  if (corpusStats) L.push(`Conversations read from logs: ${corpusStats.conversations}; skipped because they could not be aligned: ${corpusStats.skipped.length}${corpusStats.skipped.length ? ` (${[...new Set(corpusStats.skipped.map(s => s.why))].join('; ')})` : ''}.`, '');
  if (A) L.push(`Split by persona family (\`split_key\`, persona number mod 20 for logs), never by row: ${A.trained_on.train_families.length} training families (${A.trained_on.train_asks} asks), ${A.trained_on.holdout_families.length} held-out families (${A.trained_on.holdout_asks} asks): ${A.trained_on.holdout_families.join(', ')}.`, '');
  // persona determinism
  const byPersona = new Map();
  for (const r of asks) { const k = r.persona_id || r.split_key; const p = byPersona.get(k) || { n: 0, yes: 0 }; p.n++; if (r.yes_now) p.yes++; byPersona.set(k, p); }
  const pure = [...byPersona.values()].filter(p => p.yes === 0 || p.yes === p.n);
  const majority = [...byPersona.values()].reduce((a, p) => a + Math.max(p.yes, p.n - p.yes), 0);
  L.push(`**How fixed the outcome is per persona.** ${byPersona.size} personas received at least one ask; for ${pure.length} of them every ask got the same answer (always yes or always not-yes). Guessing each persona's majority answer would be right on ${majority} of ${asks.length} asks (${pct(majority / (asks.length || 1))}). The customer engine is close to deterministic per persona script, so most of what can be learned is *which kind of customer* this is, not *when* to ask.`, '');
  // ask cells
  L.push('## Where asks were made (asks per cell)', '');
  L.push('A model can only speak about moments where asks were actually made. Cells with decision points but no ask are moments the logged policy never tested.', '');
  L.push('### By agent turn', '', '| turn | decision points | asks | yes after ask | yes rate |', '|---:|---:|---:|---:|---:|');
  let maxTurn = C.MAX_TURNS, minTurn = 1;
  for (const r of rows) { const t = r.features.n_turn || 0; if (t > maxTurn) maxTurn = t; if (t < minTurn) minTurn = t; }
  const turnCells = cellTable(rows, r => r.features.n_turn || 0, Array.from({ length: maxTurn - minTurn + 1 }, (_, i) => i + minTurn));
  for (const c of turnCells) L.push(`| ${c.key} | ${c.points} | ${c.asks} | ${c.yes} | ${c.asks ? pct(c.yes / c.asks) : '—'} |`);
  L.push('');
  const stageKey = r => `${r.features.n_objections_raised > 0 ? 'after an objection' : 'before any objection'} / ${r.features.terms_presented ? 'terms already stated' : 'terms not yet stated'}`;
  const stageOrder = ['before any objection / terms not yet stated', 'before any objection / terms already stated', 'after an objection / terms not yet stated', 'after an objection / terms already stated'];
  const stageCells = cellTable(rows, stageKey, stageOrder);
  L.push('### By stage', '', '| stage | decision points | asks | yes after ask | yes rate |', '|---|---:|---:|---:|---:|');
  for (const c of stageCells) L.push(`| ${c.key} | ${c.points} | ${c.asks} | ${c.yes} | ${c.asks ? pct(c.yes / c.asks) : '—'} |`);
  L.push('');
  const kindOrder = ['asks price / discount', 'asks how to buy', 'objection', 'logistics question', 'defers / wants another channel', 'acknowledgement only', 'conditional yes', 'yes', 'stop / no', 'other'];
  const kindCells = cellTable(rows, r => lastLineKind(r.features), kindOrder);
  L.push('### By what the customer\'s last line was', '', '| last line | decision points | asks | yes after ask | yes rate |', '|---|---:|---:|---:|---:|');
  for (const c of kindCells) L.push(`| ${c.key} | ${c.points} | ${c.asks} | ${c.yes} | ${c.asks ? pct(c.yes / c.asks) : '—'} |`);
  L.push('');
  L.push('### Empty cells, called out', '');
  const empties = [];
  for (const c of turnCells) {
    if (!c.points) empties.push(`Turn ${c.key}: no decision point exists in the corpus at all — the model cannot speak about asking at turn ${c.key}.`);
    else if (!c.asks) empties.push(`Turn ${c.key}: ${c.points} decision point(s), no ask ever made — the model cannot speak about asking at turn ${c.key}.`);
    else if (c.asks < 20) empties.push(`Turn ${c.key}: only ${c.asks} ask(s) — too few to trust what the model says about this turn.`);
  }
  for (const c of [...stageCells, ...kindCells]) {
    if (!c.points) empties.push(`"${c.key}": never occurred in the corpus.`);
    else if (!c.asks) empties.push(`"${c.key}": ${c.points} decision point(s), no ask was ever made there — the model cannot speak about that moment.`);
    else if (c.asks < 20) empties.push(`"${c.key}": only ${c.asks} ask(s) — thin.`);
    else if (c.yes === 0 || c.yes === c.asks) empties.push(`"${c.key}": ${c.asks} asks, all with the same answer (${c.yes ? 'always yes' : 'never yes'}) — the model sees no contrast there.`);
  }
  for (const e of empties) L.push(`- ${e}`);
  if (!empties.length) L.push('- none');
  L.push('');
  const never = A ? Object.entries(A.scaling).filter(([, s]) => s.dropped).map(([f, s]) => `\`${f}\` (${s.dropped})`) : [];
  if (never.length) L.push(`Features that never varied among training asks get weight 0 and say nothing: ${never.join(', ')}.`, '');
  // weights
  if (A) {
    L.push('## Weights, by absolute size', '');
    L.push(`Intercept ${sgn(A.intercept)} (log-odds when every feature is 0). L2 strength ${A.l2}, chosen by ${A.cv.folds}-fold cross-validation over whole training families (log loss): ${A.cv.table.map(t => `${t.l2} → ${t.cv_log_loss.toFixed(3)}`).join(', ')}.`, '');
    L.push('Weights are in raw units: a 0..1 signal adds its weight when it fires; counts add their weight per unit. "×odds" is exp(weight). The 90 % interval is a bootstrap over training families (whole families resampled); an interval that crosses 0 means the data cannot tell the sign.', '');
    L.push('| feature | weight | ×odds | 90 % interval | reading |', '|---|---:|---:|---|---|');
    const ws = Object.entries(A.weights).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    for (const [f, w] of ws) {
      const u = A.uncertainty[f] || {}; const iv = u.lo90 === null || u.lo90 === undefined ? '—' : `${f2(u.lo90)} … ${f2(u.hi90)}${u.lo90 <= 0 && u.hi90 >= 0 ? ' (sign unclear)' : ''}`;
      const dropped = A.scaling[f]?.dropped;
      const reading = dropped ? `never varied in training asks: no evidence` : `${w >= 0 ? 'raises' : 'lowers'} readiness when ${READINGS[f] || f}`;
      L.push(`| \`${f}\` | ${sgn(w)} | ${Math.exp(w).toFixed(2)} | ${iv} | ${reading} |`);
    }
    L.push('');
  }
  if (res.caveats && res.caveats.length) {
    L.push('## Caveats that travel with the weights', '', 'These do not block writing the weights; they are copied into `weights.json` (`caveats`).', '');
    for (const c of res.caveats) L.push(`- ${c}`);
    L.push('');
  }
  // calibration
  if (A?.metrics) {
    const M = A.metrics;
    L.push('## Hold-out results (families never seen in training)', '');
    L.push('| metric | readiness model | stage-only baseline (quote_open, terms_presented, n_turn) |', '|---|---:|---:|');
    L.push(`| Brier score (lower is better) | ${f3(M.brier_holdout)} | ${f3(M.brier_baseline)} |`);
    L.push(`| log loss (lower is better) | ${f3(M.log_loss_holdout)} | ${f3(M.log_loss_baseline)} |`);
    L.push(`| AUC (0.5 = coin flip) | ${f3(M.auc)} | ${f3(M.auc_baseline)} |`);
    L.push(`| held-out asks / yes rate | ${M.n_holdout} / ${pct(M.base_rate_holdout)} | same |`, '');
    if (M.by_source && Object.keys(M.by_source).length) {
      L.push('### Hold-out by source', '', 'The same model, scored separately on the held-out rows of each source (log = legacy policy\'s asks, explore = randomised legal moves).', '');
      L.push('| source | held-out asks | yes rate | Brier (model / baseline) | log loss (model / baseline) | AUC (model / baseline) |', '|---|---:|---:|---|---|---|');
      for (const [s, m] of Object.entries(M.by_source)) L.push(`| ${s} | ${m.n} | ${pct(m.base_rate)} | ${f3(m.brier)} / ${f3(m.brier_baseline)} | ${f3(m.log_loss)} / ${f3(m.log_loss_baseline)} | ${f3(m.auc)} / ${f3(m.auc_baseline)} |`);
      L.push('');
      for (const [s, m] of Object.entries(M.by_source)) {
        if (!m.reliability) continue;
        L.push(`Reliability on held-out **${s}** asks:`, '');
        L.push('| predicted | asks (model) | mean predicted | observed yes | asks (baseline) | baseline mean predicted | baseline observed |', '|---|---:|---:|---:|---:|---:|---:|');
        m.reliability.forEach((b, i) => { const bb = m.reliability_baseline[i]; L.push(`| ${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)} % | ${b.n} | ${b.n ? pct(b.mean_p) : '—'} | ${b.n ? pct(b.rate) : '—'} | ${bb.n} | ${bb.n ? pct(bb.mean_p) : '—'} | ${bb.n ? pct(bb.rate) : '—'} |`); });
        L.push('');
      }
    }
    if (res.timeDiagnostic) {
      const D = res.timeDiagnostic;
      L.push('### What excluding time costs (diagnostic, not the written weights)', '');
      L.push(`The same fit with ${D.features.map(f => `\`${f}\``).join(', ')} put back in, scored on the same held-out families:`, '');
      L.push('| model | Brier | log loss | AUC |', '|---|---:|---:|---:|');
      L.push(`| written weights (time excluded) | ${f3(M.brier_holdout)} | ${f3(M.log_loss_holdout)} | ${f3(M.auc)} |`);
      L.push(`| with time features (diagnostic) | ${f3(D.brier)} | ${f3(D.log_loss)} | ${f3(D.auc)} |`);
      L.push(`| stage-only baseline (includes \`n_turn\`) | ${f3(M.brier_baseline)} | ${f3(M.log_loss_baseline)} | ${f3(M.auc_baseline)} |`, '');
      L.push(`Time weights in the diagnostic fit: ${Object.entries(D.weights).map(([f, w]) => `\`${f}\` ${sgn(w)}`).join(', ')}.`, '');
    }
    L.push('### Reliability: does "p %" mean p %?', '');
    L.push('| predicted | asks (model) | mean predicted | observed yes | asks (baseline) | baseline mean predicted | baseline observed |', '|---|---:|---:|---:|---:|---:|---:|');
    M.reliability.forEach((b, i) => { const bb = M.reliability_baseline[i]; L.push(`| ${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)} % | ${b.n} | ${b.n ? pct(b.mean_p) : '—'} | ${b.n ? pct(b.rate) : '—'} | ${bb.n} | ${bb.n ? pct(bb.mean_p) : '—'} | ${bb.n ? pct(bb.rate) : '—'} |`); });
    L.push('');
  }
  // claims
  L.push('## What this model can and cannot claim', '');
  if (A?.metrics) {
    const M = A.metrics; const better = M.brier_holdout < M.brier_baseline;
    L.push(`- On ${A.trained_on.holdout_families.length} persona families it never saw, its Brier score is ${f3(M.brier_holdout)} against ${f3(M.brier_baseline)} for a model that only knows the stage: ${better ? 'the customer\'s words add measurable information beyond the stage' : 'the customer\'s words did NOT beat the stage on this hold-out'}.`);
  }
  const hasExplore = rows.some(r => r.source === 'explore');
  if (hasExplore) L.push('- Most of its asks come from the exploration corpus, where half of the moves were drawn uniformly among the legal ones: asks happened early, late and in every stage, so the weights describe the customer at moments the legacy policy would not have chosen too. The customers are still the offline persona engine ("simulated on local twin"), not people.');
  else L.push('- It describes asks made where the logged (legacy) policy chose to make them. Moments where that policy never asked (see the empty cells) are extrapolation, not evidence.');
  L.push(`- The label is the customer's very next line only (an unconditional yes, read from the text). Later orders, failed holds, approvals and the conversation outcome never enter the label.`);
  L.push('- Features are frozen before the decision: each comes from the customer\'s last line, earlier lines, or what the agent had already done. The pipeline refuses rows whose features carry post-decision fields.');
  L.push('- The logged customers come from one scripted engine with ~40–100 personas whose answers are nearly fixed per persona; a weight that "works" here may encode which persona script is talking rather than a general law of buying. Treat it as a description of this sandbox.');
  if (!hasExplore) L.push('- It does not say *when* waiting would raise readiness: that needs asks at deliberately varied moments (the exploration corpus, `source: "explore"`). Refit on that corpus before relying on the timing.');
  else L.push('- Readiness is the chance of a yes to an ask made *now*; it is not the value of the conversation. Whether asking now beats waiting is a different question, measured directly on the exploration corpus in `docs/evidence/minion-what-matters.md`.');
  L.push('');
  L.push('## What could not be reconstructed from the logs', '');
  L.push('- `legal_moves` (not logged): left `null`. `seed`: none.');
  L.push('- The rehearsal logs have no `steps_log`: the move is inferred from the text (price with a currency amount → quote / ask; order id or "confirmed" text → booking turn) and quote timing is inferred from the first message stating a price.');
  L.push(`- \`turns_left\` assumes the agent's default cap of ${C.MAX_TURNS} turns; \`n_objections_answered\` counts objections raised on earlier lines (the agent replied to each one; whether the reply resolved it is not known).`);
  L.push('- `budget_ge_price` uses the budget the customer stated and the price of a quote that already existed; before the first quote it is 0.5 (unknown), even though the agent could have looked the tier price up.');
  L.push('- The agent\'s own logged intent for the customer\'s reply disagrees with the text in a few cases (e.g. "send the details on WhatsApp" logged as `yes`); the label is read from the customer\'s text, not from the logged intent.');
  L.push('');
  if (A && !hasExplore) {
    L.push('## Refit command', '', 'When the exploration corpus lands:', '', '```');
    L.push(`/opt/homebrew/bin/node src/gc/minion/fit.js --corpus "/Volumes/KIOXIA/Projects/openai-hackathon/.runs/minion/corpus/explore-*.jsonl,/Volumes/KIOXIA/Projects/openai-hackathon/.runs/bakeoff/*/conversations.jsonl,/Volumes/KIOXIA/Projects/openai-hackathon/.runs/rehearsal/full/conversations.jsonl" --out src/gc/minion/weights.json --report docs/evidence/minion-calibration.md`);
    L.push('```', '');
  }
  return L.join('\n');
}

module.exports = {
  BASELINE_FEATURES, DEFAULT_EXCLUDE, MIN_ASKS, MIN_HOLDOUT_FAMILIES, L2_GRID, sigmoid, irls, fit, predict, brier, logLoss, auc, reliability,
  evaluate, chooseL2, bootstrapFamilies, runPipeline, renderReport, askRows, lastLineKind, personaDeterminism, honestyFlags,
};

if (require.main === module) (async () => {
  const args = process.argv.slice(2);
  const get = (name, dflt = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
  const corpusSpec = get('--corpus'); const out = get('--out'); const report = get('--report');
  const force = args.includes('--force');
  if (!corpusSpec || !out) { console.error('usage: node src/gc/minion/fit.js --corpus "<glob>[,<glob>]" --out weights.json [--report report.md] [--force] [--holdout 0.3] [--seed 1] [--bootstrap 200]'); process.exit(2); }
  // Streamed and slimmed (corpus.loadCorpusStream): the exploration corpus does not fit in memory as one string.
  const { rows, stats } = await C.loadCorpusStream(corpusSpec);
  if (!rows.length) { console.error(`fit: no rows found for --corpus ${corpusSpec}`); process.exit(1); }
  let res;
  const excludeArg = get('--exclude', null);
  const exclude = excludeArg === null ? DEFAULT_EXCLUDE.slice() : String(excludeArg).split(',').map(s => s.trim()).filter(Boolean);
  try { res = runPipeline(rows, { holdout: Number(get('--holdout', 0.3)), seed: Number(get('--seed', 1)), bootstrap: Number(get('--bootstrap', 200)), force, corpusStats: stats, exclude }); }
  catch (err) { console.error(`fit: refused: ${err.message}`); process.exit(1); }
  const write = res.artefact && (res.ok || force);
  if (write) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify(res.artefact, null, 2) + '\n'); }
  const command = `/opt/homebrew/bin/node src/gc/minion/fit.js ${process.argv.slice(2).map(a => (/[\s*,]/.test(a) ? `"${a}"` : a)).join(' ')}`;
  if (report) { fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true }); fs.writeFileSync(report, renderReport(res, { corpusSpec, corpusStats: stats, command, wrote: !!write, outPath: out })); }
  const M = res.artefact?.metrics;
  console.log(JSON.stringify({ wrote: write ? out : null, provisional: res.provisional, reasons: [...res.reasons, ...res.flags], excluded: res.exclude, rows: rows.length, asks: res.artefact?.trained_on.asks, brier_holdout: M?.brier_holdout, brier_baseline: M?.brier_baseline, auc: M?.auc }));
  if (!res.ok && !force) { console.error(`fit: weights NOT written: ${res.reasons.join('; ')} (use --force to write them marked provisional)`); process.exit(1); }
})().catch(err => { console.error(err); process.exit(2); });
