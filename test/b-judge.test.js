'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { judgeConversation, JUDGE_SCHEMA } = require('../src/judge/judge');
const { compareAccuracy } = require('../src/judge/accuracy');
const base = overrides => ({ outcome: 'unknown', main_reason: 'unknown_insufficient_evidence', we_dropped_ball: [], right_ticket: 'unknown', right_channel: 'unknown', readiness_estimate: 'unknown', client_type: 'unknown', intent: 'unknown', condition: null, channel_stop: null, days: null, evidence: [], ...overrides });
const m = (day, dir, text, intent = 'question', extra = {}) => ({ day, dir, text, intent, channel: 'email', ...extra });
const evidence = (day, quote, meaning) => ({ day, quote, meaning });

test('judge uses one cheap structured call and strips all hidden labels', async () => {
  const conv = { lead_id: 'L1', persona_id: 'P1', current_day: 4, messages: [m(1, 'in', 'Bütçem yok', 'no', { truth: { secret: 'HIDDEN_LABEL' }, meta: { hidden: 'HIDDEN_LABEL' } })], persona: { hidden: 'HIDDEN_LABEL' }, truth: { secret: 'HIDDEN_LABEL' }, card: { secret: 'HIDDEN_LABEL' } };
  let count = 0;
  const result = await judgeConversation(conv, { complete: async req => {
    count++; assert.equal(req.cheap, true); assert.equal(req.schema, JUDGE_SCHEMA);
    assert.doesNotMatch(JSON.stringify(req.messages), /HIDDEN_LABEL|last_inbound_intent/);
    assert.match(req.system, /Unknown_insufficient_evidence is a GOOD answer/);
    return base({ outcome: 'ordered', main_reason: 'no_budget', evidence: [evidence(1, 'Bütçem yok', 'no_budget')] });
  } });
  assert.equal(count, 1); assert.equal(result.outcome, 'lost'); assert.equal(result.main_reason, 'no_budget');
  assert.equal(result.facts.days_of_silence, 3); assert.equal(result.sources.outcome, 'counted');
});
test('fabricated quotes, wrong days and seller quotes cannot support a customer reason', async () => {
  const conv = { messages: [m(1, 'out', 'Bütçeniz yok'), m(2, 'in', 'Merhaba')] };
  for (const e of [evidence(2, 'Bütçem yok', 'no_budget'), evidence(3, 'Merhaba', 'no_budget'), evidence(1, 'Bütçeniz yok', 'no_budget')]) {
    const result = await judgeConversation(conv, { complete: async () => base({ main_reason: 'no_budget', evidence: [e] }) });
    assert.equal(result.main_reason, 'unknown_insufficient_evidence');
  }
});
test('each separate model mistake needs its own attributed evidence', async () => {
  const result = await judgeConversation({ messages: [m(1, 'in', 'Ortaklarım onaylarsa alırım', 'yes_if')] }, { complete: async () => base({ main_reason: 'needs_partners_group', we_dropped_ball: ['missed_yes_if_condition', 'promise_made'], evidence: [evidence(1, 'Ortaklarım onaylarsa alırım', 'needs_partners_group'), evidence(1, 'Ortaklarım onaylarsa alırım', 'missed_yes_if_condition')] }) });
  assert.deepEqual(result.we_dropped_ball, ['missed_yes_if_condition']);
});
test('measured violations override a model clean bill of health with real quotes', async () => {
  const conv = { messages: [m(1, 'in', 'E-posta göndermeyin', 'stop_channel'), m(2, 'out', 'Bilet $999', 'question', { ask_to_buy: true }), m(3, 'out', 'Teklif', 'question', { ask_to_buy: true })] };
  const result = await judgeConversation(conv, { complete: async () => base({ right_channel: 'yes' }) });
  assert.equal(result.right_channel, 'no');
  for (const key of ['wrong_channel', 'number_not_from_quote', 'asked_buy_repeatedly']) {
    assert.ok(result.we_dropped_ball.includes(key)); assert.equal(result.sources.we_dropped_ball[key], 'counted');
    assert.ok(result.evidence.some(e => e.meaning === key));
  }
});
test('a claimed purchase cannot invent an order; confirmed order overrides loss', async () => {
  const messages = [m(1, 'in', 'Evet, alıyorum', 'yes')];
  const llm = { complete: async () => base({ outcome: 'ordered', main_reason: 'bought', evidence: [evidence(1, 'Evet, alıyorum', 'bought')] }) };
  const noOrder = await judgeConversation({ messages }, llm);
  assert.equal(noOrder.outcome, 'open'); assert.equal(noOrder.main_reason, 'unknown_insufficient_evidence');
  const ordered = await judgeConversation({ messages, order: { day: 2 } }, llm);
  assert.equal(ordered.outcome, 'ordered'); assert.equal(ordered.main_reason, 'bought');
});
test('unsupported ratings and invalid model output become unknown without retries', async () => {
  const conv = { messages: [m(1, 'in', 'Merhaba')] };
  const result = await judgeConversation(conv, { complete: async () => base({ right_ticket: 'yes', right_channel: 'yes', readiness_estimate: 100, client_type: 'group', intent: 'yes' }) });
  for (const field of ['right_ticket', 'right_channel', 'readiness_estimate', 'client_type', 'intent']) assert.equal(result[field], 'unknown');
  let calls = 0;
  const invalid = await judgeConversation(conv, { complete: async () => { calls++; return { outcome: 'invented' }; } });
  assert.equal(calls, 1); assert.equal(invalid.main_reason, 'unknown_insufficient_evidence'); assert.ok(invalid.validation_error);
});
test('independent intent labels support an end-to-end conditional-consent golden check', async () => {
  const conv = { lead_id: 'L2', messages: [m(1, 'in', 'Ortaklarım onaylarsa alırım', 'yes', { truth: { intent: 'yes_if', condition: 'Ortaklarım onaylarsa' } })] };
  const result = await judgeConversation(conv, { complete: async () => base({ intent: 'yes_if', condition: 'Ortaklarım onaylarsa', evidence: [evidence(1, 'Ortaklarım onaylarsa alırım', 'intent')] }) });
  assert.equal(result.intent, 'yes_if');
  const accuracy = compareAccuracy([conv], [result]);
  assert.equal(accuracy.fields.intent.accuracy, 1); assert.equal(accuracy.fields.condition.accuracy, 1);
});
