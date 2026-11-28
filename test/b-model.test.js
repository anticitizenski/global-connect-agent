'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { budgetedLLM, boundedTranscript } = require('../src/judge/model');

test('budget reserves before concurrent calls and charges failed attempts', async () => {
  let calls = 0;
  const llm = budgetedLLM({ complete: async () => { calls++; throw new Error('provider failed'); } }, { maxCalls: 2, maxCost: .03, estimatedCostPerCall: .02 });
  const results = await Promise.allSettled([llm.complete({}), llm.complete({})]);
  assert.equal(calls, 1); assert.match(results[0].reason.message, /provider failed/); assert.match(results[1].reason.message, /budget exhausted/);
  assert.deepEqual(llm.usage, { calls: 1, estimated_cost: .02 });
});
test('hard call cap works without token pricing, zero budget makes no calls', async () => {
  let calls = 0; const fake = { complete: async () => ++calls };
  const llm = budgetedLLM(fake, { maxCalls: 1 });
  assert.equal(await llm.complete({}), 1); await assert.rejects(llm.complete({}), /exhausted/);
  await assert.rejects(budgetedLLM(fake, { maxCalls: 0 }).complete({}), /exhausted/); assert.equal(calls, 1);
});
test('bounded transcript preserves opening and ending without truth metadata', () => {
  const messages = [{ day: 1, dir: 'in', text: 'OPENING' }, ...Array.from({ length: 100 }, () => ({ day: 2, dir: 'out', text: 'x'.repeat(1000), truth: 'SECRET' })), { day: 3, dir: 'in', text: 'ENDING' }];
  const result = boundedTranscript(messages, 1000);
  assert.equal(result.truncated, true); assert.ok(result.text.length <= 1000);
  assert.match(result.text, /OPENING/); assert.match(result.text, /ENDING/); assert.doesNotMatch(result.text, /SECRET/);
});
