'use strict';

const { seededRandom } = require('../personas/generate');

const FIELDS = Object.freeze(['intent', 'condition', 'channel_stop', 'days', 'outcome', 'main_reason', 'right_ticket', 'right_channel', 'readiness_estimate', 'client_type', 'we_dropped_ball']);
function latestTruth(conv) {
  if (conv.truth && typeof conv.truth === 'object') return conv.truth;
  const last = (conv.messages || []).filter(m => m.dir === 'in').at(-1);
  return last?.truth || last?.meta?.truth || null;
}
function normalized(value) {
  if (typeof value === 'string') return value.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (Array.isArray(value)) return [...new Set(value)].sort();
  return value;
}
function equal(a, b, tolerance, field) {
  if (field === 'readiness_estimate' && typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tolerance;
  return JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));
}

// Input: [{truth, judged}] or SPEC logs with final inbound.truth plus a separate
// judgments array joined by lead_id. No model calls and no gold labels inferred
// from budget, interests, seller labels or the judgment under evaluation.
function compareAccuracy(conversations, judgments, { readinessTolerance = 0 } = {}) {
  if (!Array.isArray(conversations)) throw new TypeError('conversations must be an array');
  if (!Number.isFinite(readinessTolerance) || readinessTolerance < 0) throw new RangeError('Invalid tolerance');
  const eligible = conversations.filter(sample => !(sample.conv || sample).perturbation?.synthetic);
  const excludedPerturbations = conversations.length - eligible.length;
  conversations = eligible;
  const byLead = new Map((judgments || []).filter(j => !j.perturbation?.synthetic).map(j => [j.lead_id, j]));
  const fields = Object.fromEntries(FIELDS.map(field => [field, { correct: 0, total: 0, unknown: 0, missing_truth: 0, confusion: {} }]));
  let withTruth = 0;
  for (const sample of conversations) {
    const conv = sample.conv || sample;
    const truth = sample.truth || latestTruth(conv);
    const judged = sample.judged || sample.judge || byLead.get(conv.lead_id) || {};
    if (truth) withTruth++;
    for (const field of FIELDS) {
      const result = fields[field];
      const active = field !== 'condition' || truth?.intent === 'yes_if';
      const relevant = active && (field !== 'channel_stop' || truth?.intent === 'stop_channel') && (field !== 'days' || truth?.intent === 'later_days');
      if (!truth || !Object.hasOwn(truth, field) || truth[field] === undefined || !relevant) { result.missing_truth++; continue; }
      const expected = truth[field], predicted = Object.hasOwn(judged, field) ? judged[field] : 'unknown';
      result.total++;
      if (predicted === 'unknown' || predicted === 'unknown_insufficient_evidence' || predicted === null || predicted === undefined) result.unknown++;
      if (equal(expected, predicted, readinessTolerance, field)) result.correct++;
      const key = JSON.stringify([normalized(expected), normalized(predicted)]);
      result.confusion[key] = (result.confusion[key] || 0) + 1;
    }
  }
  for (const result of Object.values(fields)) {
    result.accuracy = result.total ? result.correct / result.total : null;
    result.coverage = result.total ? (result.total - result.unknown) / result.total : null;
  }
  return { conversations: conversations.length, with_truth: withTruth, fields, excluded_perturbations: excludedPerturbations };
}

// Round-robin across stage strata avoids a sample dominated by untouched leads.
// Returns original records for local inspection only; never submits truth to a model.
function handCheckSample(records, n = 30, seed = 1) {
  if (!Array.isArray(records) || !Number.isInteger(n) || n < 0) throw new TypeError('records array and nonnegative integer n required');
  const random = seededRandom(seed), strata = new Map();
  for (const record of records) {
    const judged = record.judged || record.judge || record;
    const key = judged.facts?.stage_reached || judged.outcome || 'unknown';
    if (!strata.has(key)) strata.set(key, []);
    strata.get(key).push(record);
  }
  const pools = [...strata.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, values]) => {
    const pool = [...values];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool;
  });
  const sample = [];
  while (sample.length < Math.min(n, records.length)) for (const pool of pools) {
    if (pool.length && sample.length < n) sample.push(pool.pop());
  }
  return sample;
}

module.exports = { compareAccuracy, accuracy: compareAccuracy, handCheckSample, FIELDS };
