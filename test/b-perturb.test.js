'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { perturbConversation, checkPerturbation } = require('../src/judge/perturb');
const { compareAccuracy } = require('../src/judge/accuracy');

const conversation = text => ({ lead_id: 'L1', current_day: 2,
  messages: [{ day: 1, dir: 'out', channel: 'email', text: 'A day ticket is available.' },
    { day: 2, dir: 'in', channel: 'email', text, intent: 'yes', truth: { intent: 'yes' }, meta: { truth: { intent: 'yes' } } }],
  truth: { intent: 'yes' }, card: { readiness_0_100: 100 }, stage_history: [{ day: 2, to: 'verbal_yes' }], violations: [],
});
const judgment = (text, intent, details = {}) => ({
  outcome: 'open', main_reason: 'unknown_insufficient_evidence', we_dropped_ball: [],
  right_ticket: 'unknown', right_channel: 'unknown', readiness_estimate: 'unknown', client_type: 'unknown',
  intent, condition: null, channel_stop: null, days: null, evidence: [{ day: 2, quote: text, meaning: 'intent' }], ...details,
});

test('swaps one decisive final inbound phrase deterministically without changing the golden conversation', () => {
  for (const [text, expected] of [['Please book it.', 'Please might book it.'], ['email me', "don't email me"], ['Evet', 'belki']]) {
    const conv = conversation(text), before = structuredClone(conv);
    const result = perturbConversation(conv);
    assert.deepEqual(perturbConversation(conv), result);
    assert.deepEqual(conv, before);
    assert.equal(result.messages[1].text, expected);
    assert.equal(result.truth, undefined);
    assert.equal(result.messages[1].truth, undefined);
    assert.equal(result.messages[1].meta.truth, undefined);
    assert.equal(result.perturbation.synthetic, true);
  }
  const result = perturbConversation(conversation('Book it, book it.'));
  assert.equal(result.messages[1].text, 'might book it, book it.');
});

test('no double negation, existing hedge, word substring, seller phrase or earlier-turn substitution', async () => {
  for (const text of ['might book it', "don't email me", 'do not email me', 'never email me', 'maybe book it', 'belki evet', 'deveTV', 'devet', 'evetçi', 'Nothing decisive']) {
    assert.equal(perturbConversation(conversation(text)), null, text);
  }
  const conv = conversation('I have a question');
  conv.messages.unshift({ day: 1, dir: 'in', text: 'book it' });
  conv.messages.push({ day: 3, dir: 'out', text: 'email me' });
  const result = await checkPerturbation(conv, { complete: async () => { throw new Error('No call on skipped pair'); } });
  assert.deepEqual(result, { tested: false, reason: 'no_decisive_phrase', changed_fields: [], decision_changed: null });
});

test('judge self-check detects purchase and channel decision changes with exactly two calls', async () => {
  for (const text of ['book it', 'evet', 'email me']) {
    const conv = conversation(text), before = structuredClone(conv);
    let calls = 0;
    const result = await checkPerturbation(conv, { complete: async req => {
      calls++;
      const input = JSON.parse(req.messages[0].content), transcript = JSON.parse(input.transcript);
      assert.doesNotMatch(req.messages[0].content, /truth|last_inbound_intent/);
      // Cached "yes" must not keep the measured verbal_yes stage in either arm.
      assert.notEqual(input.measured_facts.stage_reached, 'verbal_yes');
      const last = transcript.at(-1).text;
      const intent = last === "don't email me" ? 'stop_channel' : ['might book it', 'belki'].includes(last) ? 'other' : last === 'email me' ? 'other' : 'yes';
      return judgment(last, intent, intent === 'stop_channel' ? { channel_stop: 'email' } : {});
    } });
    assert.equal(calls, 2); assert.equal(result.tested, true); assert.equal(result.valid, true);
    assert.equal(result.decision_changed, true); assert.ok(result.changed_fields.includes('intent'));
    if (text === 'email me') assert.ok(result.changed_fields.includes('channel_stop'));
    assert.deepEqual(conv, before);
  }
});

test('insensitive and invalid models do not pass the self-check; unknown abstention stays visible', async () => {
  const unchanged = await checkPerturbation(conversation('book it'), { complete: async req => {
    const text = JSON.parse(JSON.parse(req.messages[0].content).transcript).at(-1).text;
    return judgment(text, 'yes');
  } });
  assert.equal(unchanged.decision_changed, false);
  assert.deepEqual(unchanged.changed_fields, []);
  const invalid = await checkPerturbation(conversation('book it'), { complete: async () => ({ bad: 'schema' }) });
  assert.equal(invalid.valid, false); assert.equal(invalid.decision_changed, null);
});

test('synthetic variants and their judgments cannot contaminate untouched accuracy', async () => {
  const conv = conversation('book it'), variant = perturbConversation(conv);
  const result = compareAccuracy([conv, variant], [
    { lead_id: 'L1', intent: 'yes' },
    { lead_id: 'L1', intent: 'other', perturbation: variant.perturbation },
  ]);
  assert.equal(result.conversations, 1); assert.equal(result.excluded_perturbations, 1);
  assert.equal(result.fields.intent.total, 1); assert.equal(result.fields.intent.accuracy, 1);
  assert.equal(conv.truth.intent, 'yes');
});
