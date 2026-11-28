'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareAccuracy, handCheckSample } = require('../src/judge/accuracy');

test('accuracy uses gold labels, counts abstentions as misses and leaves unlabeled fields unknown', () => {
  const result = compareAccuracy([
    { truth: { intent: 'yes' }, judged: { intent: 'yes' } },
    { truth: { intent: 'no' }, judged: { intent: 'unknown' } },
    { truth: { intent: 'yes_if', condition: 'Partner approval' }, judged: { intent: 'yes_if', condition: ' Partner   approval ' } },
    { judged: { intent: 'yes', main_reason: 'bought' } },
  ]);
  assert.equal(result.fields.intent.correct, 2); assert.equal(result.fields.intent.total, 3);
  assert.equal(result.fields.intent.accuracy, 2 / 3); assert.equal(result.fields.intent.unknown, 1);
  assert.equal(result.fields.intent.coverage, 2 / 3); assert.equal(result.fields.main_reason.accuracy, null);
  assert.equal(result.fields.condition.accuracy, 1); assert.equal(result.with_truth, 3);
});
test('separate judgments join by lead ID and only final inbound truth is compared', () => {
  const convs = [{ lead_id: 'L1', messages: [{ dir: 'in', truth: { intent: 'question' } }, { dir: 'in', truth: { intent: 'later_days', days: 3 } }, { dir: 'out', truth: { intent: 'yes' } }] }];
  const result = compareAccuracy(convs, [{ lead_id: 'L1', intent: 'later_days', days: 2 }]);
  assert.equal(result.fields.intent.accuracy, 1); assert.equal(result.fields.days.accuracy, 0);
});
test('optional hand labels support exact sets and numeric readiness tolerance', () => {
  const samples = [{ truth: { readiness_estimate: 70, we_dropped_ball: ['wrong_channel', 'promise_made'] }, judged: { readiness_estimate: 72, we_dropped_ball: ['promise_made', 'wrong_channel'] } }];
  assert.equal(compareAccuracy(samples).fields.readiness_estimate.accuracy, 0);
  const r = compareAccuracy(samples, undefined, { readinessTolerance: 2 });
  assert.equal(r.fields.readiness_estimate.accuracy, 1); assert.equal(r.fields.we_dropped_ball.accuracy, 1);
  assert.equal(compareAccuracy([]).fields.intent.accuracy, null);
});
test('hand-check sample is deterministic, unique, stratified and never mutates input', () => {
  const records = Array.from({ length: 40 }, (_, i) => ({ id: i, facts: { stage_reached: i < 38 ? 'new' : i === 38 ? 'offered' : 'ordered' } }));
  const before = structuredClone(records), sample = handCheckSample(records, 6, 7);
  assert.deepEqual(sample, handCheckSample(records, 6, 7)); assert.deepEqual(records, before);
  assert.equal(new Set(sample.map(r => r.id)).size, 6);
  assert.equal(new Set(sample.map(r => r.facts.stage_reached)).size, 3);
  assert.deepEqual(handCheckSample([], 10), []); assert.equal(handCheckSample(records, 100).length, 40);
});
