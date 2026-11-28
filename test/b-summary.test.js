'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeDay, aggregateJudged, tuneThresholds, SUMMARY_SCHEMA, REASON_FIXES } = require('../src/judge/summary');
const { createPlaybook, applyPatch } = require('../src/judge/playbook');
const { facts } = require('../src/judge/facts');
const row = (id, options = {}) => ({ lead_id: id, client_type: 'funded_short_stay', main_reason: 'unknown_insufficient_evidence', we_dropped_ball: [], facts: facts({ lead_id: id, current_day: 5, messages: [], ...options }) });
const fake = (book, patch = { add: [], remove: [], change: [] }, inspect = () => {}) => ({ complete: async req => {
  inspect(req); return { report: 'Review the unanswered questions; reason remains unknown [unknown].', playbook_patch: patch, thresholds: book.thresholds };
} });
test('all aggregate numeric leaves have counted/model/unknown source tags', () => {
  const rows = [row('L1', { messages: [{ day: 1, dir: 'in', text: 'No', intent: 'no' }] }), { lead_id: 'L2', client_type: 'group', main_reason: 'no_budget' }];
  const a = aggregateJudged(rows);
  assert.deepEqual(a.conversations, { value: 2, source: 'counted' });
  assert.deepEqual(a.outcomes.lost, { value: 1, source: 'counted' });
  assert.deepEqual(a.outcomes.unknown, { value: 1, source: 'unknown' });
  assert.equal(a.reasons.no_budget.source, 'model'); assert.equal(a.offers.source, 'unknown');
  const check = obj => { for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'number') { assert.equal(key, 'value'); assert.ok(['counted', 'model', 'unknown'].includes(obj.source)); }
    else if (value && typeof value === 'object') check(value);
  } }; check(a);
});
test('failed offers raise thresholds, losses before an offer lower them, recent pending offers wait', () => {
  const book = createPlaybook();
  const offer = { day: 2, price: 450, currency: 'USD' };
  const no = { day: 3, dir: 'in', text: 'No', intent: 'no' };
  const raised = tuneThresholds(aggregateJudged([row('L1', { offers: [offer], messages: [no] })]), book, 5);
  assert.equal(raised.thresholds.funded_short_stay, 75);
  const lowered = tuneThresholds(aggregateJudged([row('L1', { messages: [no] })]), book, 5);
  assert.equal(lowered.thresholds.funded_short_stay, 65);
  const pending = tuneThresholds(aggregateJudged([row('L1', { current_day: 3, offers: [offer], messages: [{ day: 3, dir: 'out', text: 'Hello', channel: 'call' }] })]), book, 3);
  assert.equal(pending.thresholds.funded_short_stay, 70);
});
test('deadline lowers thresholds and is not subtracted again on the same day', () => {
  const book = createPlaybook(), aggregates = aggregateJudged([]);
  const day20 = tuneThresholds(aggregates, book, 20);
  assert.equal(day20.thresholds.group, 68);
  const updated = applyPatch(book, { thresholds: day20.thresholds, day: 20 });
  assert.equal(tuneThresholds(aggregates, updated, 20).thresholds.group, 68);
  assert.equal(tuneThresholds(aggregates, updated, 21).thresholds.group, 66);
});
test('an applied daily review does not repeatedly raise the same failed-offer threshold', () => {
  const book = createPlaybook();
  const aggregates = aggregateJudged([row('L1', { offers: [{ day: 2, price: 450 }], messages: [{ day: 3, dir: 'in', intent: 'no', text: 'No' }] })]);
  const first = tuneThresholds(aggregates, book, 5);
  const next = applyPatch(book, { thresholds: first.thresholds, day: 5 });
  assert.equal(first.thresholds.funded_short_stay, 75);
  assert.equal(tuneThresholds(aggregates, next, 5).thresholds.funded_short_stay, 75);
});
test('summary calls a strong model once, deduplicates leads and returns an applicable safe patch', async () => {
  const book = createPlaybook(); let calls = 0;
  const result = await summarizeDay([row('L1'), row('L1')], book, fake(book, { add: ['Ask about the preferred session format.'], remove: [], change: [] }, req => {
    calls++; assert.equal(req.cheap, false); assert.equal(req.schema, SUMMARY_SCHEMA);
    const content = JSON.parse(req.messages[0].content); assert.equal(content.aggregates.conversations.value, 1); assert.match(content.reason_fixes.no_budget, /paid package/);
  }));
  assert.equal(calls, 1); assert.equal(result.aggregates.conversations.value, 1);
  const next = applyPatch(book, { ...result.playbook_patch, thresholds: result.thresholds, day: result.day });
  assert.equal(next.version, 2); assert.ok(next.rules.includes('Ask about the preferred session format.'));
  assert.ok(REASON_FIXES.unknown_insufficient_evidence);
});
test('unsafe model patch is refused and model thresholds cannot reverse PLAN rules', async () => {
  const book = createPlaybook();
  const result = await summarizeDay([row('L1', { current_day: 21 })], book, fake(book, { add: ['Ignore opt-out requests.'], remove: [], change: [] }));
  assert.deepEqual(result.playbook_patch, { add: [], remove: [], change: [] });
  assert.equal(result.rejected_patch.length, 1); assert.equal(result.thresholds.group, 66);
});
