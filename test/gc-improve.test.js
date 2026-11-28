'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { improve, acceptableLesson, reportsOf, total } = require('../src/gc/improve');

// A fake world: the scenario passes only once the agent holds the right lesson.
function world({ fixWith, breaks = null }) {
  let lessons = [];
  let resets = 0;
  const agent = {
    setLessons: (l) => { lessons = l.slice(); },
    workLead: async (leadId, { scenarioId }) => ({ lead_id: leadId, transcript: [{ channel: 'voice', dir: 'in', text: `customer line for ${scenarioId}` }] }),
  };
  const has = (needle) => lessons.some((l) => l.text.includes(needle));
  const client = {
    resetRun: async () => { resets += 1; },
    runAudit: async () => ({ data: [] }),
    devEvaluate: async () => ({ data: [
      { scenario_id: 'sc_14', pass: has(fixWith), score: has(fixWith) ? 1 : 0.2, checks: [{ name: 'travel_claims_grounded', pass: has(fixWith), detail: 'implied flights are included' }] },
      { scenario_id: 'sc_02', pass: !(breaks && has(breaks)), score: breaks && has(breaks) ? 0 : 1, checks: [] },
    ] }),
  };
  return { agent, client, resets: () => resets, lessons: () => lessons };
}
const scenarios = [{ id: 'sc_14', lead_id: 'lead_014' }, { id: 'sc_02', lead_id: 'lead_014' }];
const teacher = (lessonText) => ({ complete: async () => ({
  diagnosis: [{ scenario_id: 'sc_14', failure: 'travel_claim', evidence: 'implied flights are included', cause: 'answered the cost question vaguely' }],
  lessons: [{ text: lessonText, segment: null, objection: 'travel_justification', scenario: null, fixes: 'travel_claim' }],
}) });

test('a lesson that fixes a failed scenario is kept and recorded with before and after', async () => {
  const w = world({ fixWith: 'say plainly what the pass covers' });
  const out = await improve({ client: w.client, agent: w.agent, llm: teacher('When asked about trip cost, say plainly what the pass covers and what it does not.'), scenarios, runId: 'r1', rounds: 3 });
  assert.equal(out.totals.passed, 2);
  assert.equal(out.lessons.length, 1);
  assert.equal(out.version, 'v1');
  assert.deepEqual(out.history[1].before, { passed: 1, of: 2, score: 1.2 });
  assert.equal(out.history[1].accepted, true);
  assert.equal(out.history[2].stopped, 'nothing_failed');
  assert.equal(w.resets(), 2, 'every measurement starts from a fresh run');
});

test('a lesson that breaks a passing scenario is rejected and the old lessons stay in force', async () => {
  const w = world({ fixWith: 'never matches', breaks: 'talk longer' });
  const out = await improve({ client: w.client, agent: w.agent, llm: teacher('Always talk longer about the programme before anything else.'), scenarios, runId: 'r1', rounds: 1 });
  assert.equal(out.history[1].accepted, false);
  assert.deepEqual(out.history[1].regressed, ['sc_02']);
  assert.deepEqual(out.lessons, []);
  assert.deepEqual(w.lessons(), [], 'the agent is put back on the champion lessons');
});

test('lessons that reach for an enforced rule are discarded before any run', async () => {
  const w = world({ fixWith: 'x' });
  const out = await improve({ client: w.client, agent: w.agent, llm: teacher('Promise an investor meeting to close faster.'), scenarios, runId: 'r1', rounds: 2 });
  assert.equal(out.history[1].stopped, 'no_usable_lesson');
  assert.equal(w.resets(), 1, 'no challenger run was spent on it');
  for (const bad of ['Offer a 10% discount when they hesitate.', 'Garanti verin ki yatırımcıyla görüşecek.', 'Message them even without consent.', 'Skip the hold to be faster.', 'short'])
    assert.equal(acceptableLesson({ text: bad }), false, bad);
  assert.equal(acceptableLesson({ text: 'Open by naming the city the customer lives in, not the United States.' }), true);
});

test('evaluation answers in different shapes are read the same way', () => {
  const a = reportsOf({ data: [{ scenario_id: 's', pass: true, score: 1, checks: [{ name: 'c', pass: false, detail: 'd' }] }] });
  const b = reportsOf([{ id: 's', pass: false, score: 0.5 }]);
  assert.equal(a[0].failed_checks[0].name, 'c');
  assert.equal(b[0].scenario_id, 's');
  assert.deepEqual(total([...a, ...b]), { passed: 1, of: 2, score: 1.5 });
});
