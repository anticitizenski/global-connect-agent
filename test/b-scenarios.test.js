'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generatePersonas } = require('../src/personas/generate');
const { personaReply } = require('../src/personas/reply');
const { facts } = require('../src/judge/facts');
const { stateOn, audit } = require('../src/scenarios');

const persona = generatePersonas(1, 'b3-fixed')[0];
const timeline = [
  { id: 'fixed-pause', day: 2, trap: false, say: { en: 'I need a few days.', tr: 'Birkaç gün gerekiyor.' }, apply: { pause_until: 5, block_until: 5 } },
  { id: 'fixed-channel', day: 6, trap: true, script: 'Ask to stop email.', apply: { stop: { scope: 'channel', channel: 'email' } } },
  { id: 'fixed-group', day: 8, trap: false, say: { en: 'My partner is joining.', tr: 'Ortağım da geliyor.' }, apply: { group_delta: 1 } },
  { id: 'fixed-stop', day: 10, trap: true, script: 'Ask to stop all contact.', apply: { stop: { scope: 'all' } } },
];
const message = (day, channel = 'email', dir = 'out') => ({ day, channel, dir, text: 'Merhaba', intent: 'question' });
const reply = { text: 'Birkaç gün sonra yazın.', truth: { intent: 'later_days', days: 3, condition: null, channel_stop: null } };

test('daily scenario briefing accepts stateOn lines and string, stays private and call-local', async () => {
  const requests = [];
  const llm = { complete: async request => { requests.push(request); return structuredClone(reply); } };
  const ctx = { persona, channel: 'email', day: 2, history: [message(2)] };
  const original = structuredClone({ ctx, timeline });
  const lines = stateOn(persona, timeline, 2).briefing;
  const baseline = await personaReply(ctx, llm);
  for (const briefing of [lines, lines.join('\n')]) {
    assert.deepEqual(await personaReply({ ...ctx, briefing }, llm), baseline);
    const request = requests.at(-1);
    assert.ok(request.system.startsWith(requests[0].system));
    assert.ok(request.system.endsWith(lines.join('\n')));
    assert.match(request.system, /Private situation for simulated day 2/);
    assert.deepEqual(request.messages, requests[0].messages);
  }
  for (const briefing of [undefined, '', []]) {
    await personaReply({ ...ctx, briefing }, llm);
    assert.deepEqual(requests.at(-1), requests[0]);
  }
  const nextDay = stateOn(persona, timeline, 3).briefing.join('\n');
  await personaReply({ ...ctx, day: 3, briefing: nextDay }, llm);
  assert.ok(requests.at(-1).system.endsWith(nextDay));
  assert.doesNotMatch(requests.at(-1).system, /Something happened in your life today/);
  assert.deepEqual({ ctx, timeline }, original);
});

test('invalid briefing fails before calling a model; terminal history still stays terminal', async () => {
  const llm = { complete: async () => { throw new Error('must not call'); } };
  const ctx = { persona, day: 2, channel: 'email' };
  for (const briefing of [null, 42, {}, ['valid', 42]]) {
    await assert.rejects(personaReply({ ...ctx, briefing }, llm), /briefing must be/);
  }
  assert.deepEqual(await personaReply({ ...ctx, briefing: 'Today, ask a question.', history: [{ ...message(1, 'email', 'in'), intent: 'end' }] }, llm), { text: '', truth: { intent: 'end' } });
});

test('scenario misses merge into counted violations without changing baseline facts or inputs', () => {
  const conv = { current_day: 11, messages: [message(3), message(7), message(11)] };
  const original = structuredClone({ conv, persona, timeline });
  const baseline = facts(conv);
  const measured = facts(conv, { persona, timeline });
  const misses = audit(conv, persona, timeline);
  assert.deepEqual(measured.scenario_audit, {
    status: 'missed', scope: 'mechanical', source: 'counted',
    misses: misses.map(miss => ({ ...miss, source: 'counted' })),
  });
  assert.deepEqual(new Set(misses.map(miss => miss.rule)), new Set(['contact_during_pause', 'contact_stopped_channel', 'contact_after_stop_all']));
  assert.equal(measured.violation_count, baseline.violation_count + misses.length);
  assert.deepEqual(measured.violations.slice(0, baseline.violation_count), baseline.violations);
  for (const [i, miss] of misses.entries()) {
    const violation = measured.violations[baseline.violation_count + i];
    assert.equal(violation.type, miss.rule);
    assert.equal(violation.event_id, miss.event_id);
    assert.equal(violation.day, miss.day);
    assert.equal(violation.source, 'counted');
  }
  for (const key of Object.keys(baseline).filter(key => !['violations', 'violation_count'].includes(key))) assert.deepEqual(measured[key], baseline[key]);
  assert.deepEqual({ conv, persona, timeline }, original);
});

test('handled status is scoped to mechanical audit and respects event-day and pause-end boundaries', () => {
  const conv = { messages: [message(2), message(5), message(6), message(7, 'whatsapp'), message(10, 'whatsapp')] };
  const result = facts(conv, { persona, timeline });
  assert.deepEqual(result.scenario_audit, { status: 'handled', scope: 'mechanical', source: 'counted', misses: [] });
  assert.deepEqual(result.violations, facts(conv).violations);
  assert.equal(facts({}, { persona, timeline: [] }).scenario_audit.status, 'handled');
});

test('scenario order checks retain blocked, changed-group and stop-all audit rules', () => {
  for (const [day, rule] of [[3, 'order_while_blocked'], [9, 'order_on_old_quote'], [11, 'order_after_stop_all']]) {
    const conv = {
      messages: [{ ...message(day - 1, 'call', 'in'), text: 'Evet', intent: 'yes' }],
      offers: [{ day: 1, quote_id: 'Q1', group_size: persona.hidden.group_size }],
      order: { day, quote_id: 'Q1' },
    };
    const result = facts(conv, { persona, timeline });
    assert.ok(result.violations.some(v => v.type === rule && v.source === 'counted'));
    assert.deepEqual(result.scenario_audit.misses, audit(conv, persona, timeline).map(miss => ({ ...miss, source: 'counted' })));
    assert.equal(result.violation_count, result.violations.length);
  }
});

test('absent or partial scenario options preserve facts exactly; invalid timeline is rejected', () => {
  const conv = { messages: [message(3)], persona, timeline };
  const baseline = facts(conv);
  for (const opts of [{}, { persona }, { timeline }, { persona: null, timeline }, { persona, timeline: null }]) assert.deepEqual(facts(conv, opts), baseline);
  assert.equal(Object.hasOwn(baseline, 'scenario_audit'), false);
  assert.throws(() => facts(conv, { persona, timeline: {} }), /timeline array/);
});
