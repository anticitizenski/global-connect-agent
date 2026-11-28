'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generatePersonas } = require('../src/personas/generate');
const { personaReply, REPLY_SCHEMA } = require('../src/personas/reply');

test('generator is deterministic, fictional and has exact regional quotas', () => {
  const people = generatePersonas(1000, 'hackathon');
  assert.deepEqual(people, generatePersonas(1000, 'hackathon'));
  assert.notDeepEqual(people, generatePersonas(1000, 'another-seed'));
  assert.deepEqual(people.reduce((acc, p) => { acc[p.public.region]++; return acc; }, { US: 0, EU_UK: 0, OTHER: 0 }), { US: 550, EU_UK: 350, OTHER: 100 });
  assert.equal(new Set(people.map(p => p.id)).size, 1000);
  for (const p of people) {
    assert.match(p.public.name, /fictional/); assert.match(p.public.company, /fictional/);
    assert.equal(p.public.language, 'tr'); assert.equal(p.public.hidden, undefined);
    assert.equal(p.public.budget_max, undefined);
    assert.ok(p.hidden.group_size >= 1 && p.hidden.group_size <= 5);
    for (const key of ['patience', 'optout_tendency', 'price_sensitivity']) assert.ok(p.hidden[key] >= 0 && p.hidden[key] <= 1);
  }
  for (const key of ['company_stage', 'raised']) assert.ok(new Set(people.map(p => p.public[key])).size >= 4);
  for (const key of ['duration', 'decision_timing']) assert.equal(new Set(people.map(p => p.hidden[key])).size, 3);
  assert.ok(people.some(p => p.hidden.budget_max === 0));
  assert.ok(people.some(p => p.hidden.partners_needed_to_buy));
  assert.ok(people.some(p => p.hidden.yes_if_condition));
  assert.ok(people.some(p => p.hidden.channel_dislikes.length));
});
test('small populations use largest-remainder allocation and reject invalid n', () => {
  assert.equal(generatePersonas(3, 1).length, 3); assert.deepEqual(generatePersonas(0), []);
  for (const n of [-1, 1.2, NaN, Infinity, 100001]) assert.throws(() => generatePersonas(n), RangeError);
});

function founder() {
  const p = generatePersonas(1, 1)[0];
  Object.assign(p.hidden, { budget_max: 500, decision_timing: 'now', group_size: 1, partners_needed_to_buy: false, yes_if_condition: null, channel_dislikes: [] });
  return p;
}
const response = (text, intent, detail = {}) => ({ text, truth: { intent, condition: null, channel_stop: null, days: null, ...detail } });
test('reply uses injected structured model once and keeps truth outside customer text', async () => {
  let calls = 0;
  const result = await personaReply({ persona: founder(), history: [{ day: 1, dir: 'out', channel: 'call', text: 'Merhaba' }], channel: 'call', day: 1 }, { complete: async req => {
    calls++; assert.equal(req.schema, REPLY_SCHEMA); assert.equal(req.cheap, true);
    assert.match(req.system, /yes_if is conditional/); assert.match(req.system, /partners_needed_to_buy/);
    assert.equal(JSON.parse(req.messages[0].content).persona.hidden.budget_max, 500);
    return response('Ortaklarım onaylarsa alırım.', 'yes_if', { condition: 'Ortaklarım onaylarsa' });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { text: 'Ortaklarım onaylarsa alırım.', truth: { intent: 'yes_if', condition: 'Ortaklarım onaylarsa' } });
});
test('channel stops and later dates retain only applicable truth details', async () => {
  for (const [reply, expected] of [[response('E-posta göndermeyin.', 'stop_channel', { channel_stop: 'email' }), { intent: 'stop_channel', channel_stop: 'email' }], [response('3 gün sonra yazın.', 'later_days', { days: 3 }), { intent: 'later_days', days: 3 }]]) {
    const r = await personaReply({ persona: founder(), channel: 'email', day: 1 }, { complete: async () => reply });
    assert.deepEqual(r.truth, expected);
  }
});
test('purchase guard rejects unaffordable and unpriced offers, permits affordable consent', async () => {
  for (const [text, expected] of [['Bilet $600', 'question'], ['Merhaba', 'question'], ['Bilet €100', 'question'], ['Bilet $200', 'yes']]) {
    const result = await personaReply({ persona: founder(), history: [{ dir: 'out', text }], channel: 'call', day: 2 }, { complete: async () => response('Evet, alıyorum.', 'yes') });
    assert.equal(result.truth.intent, expected, text);
    if (expected !== 'yes') assert.doesNotMatch(result.text, /Evet/);
  }
});
test('zero budget and last-day personas cannot buy a paid offer early', async () => {
  const p = founder(); p.hidden.budget_max = 0;
  const args = { persona: p, history: [{ dir: 'out', text: 'Bilet $100' }], channel: 'call', day: 2 };
  const llm = { complete: async () => response('Evet', 'yes') };
  assert.equal((await personaReply(args, llm)).truth.intent, 'question');
  p.hidden.budget_max = 500; p.hidden.decision_timing = 'last_day';
  assert.deepEqual((await personaReply(args, llm)).truth, { intent: 'later_days', days: 19 });
  assert.equal((await personaReply({ ...args, day: 21 }, llm)).truth.intent, 'yes');
});
test('reply rejects unknown enum values and inconsistent truth details', async () => {
  const args = { persona: founder(), channel: 'call', day: 1 };
  for (const r of [response('x', 'purchase'), response('x', 'yes_if'), response('x', 'stop_channel'), response('x', 'later_days')]) await assert.rejects(personaReply(args, { complete: async () => r }), TypeError);
});
test('whole-party budget covers every member and ambiguous totals cannot buy', async () => {
  const p = founder(); p.hidden.group_size = 5; p.hidden.budget_max = 300;
  for (const [text, expected] of [['Kişi başı $100', 'question'], ['Bilet $100', 'question'], ['Grup için toplam $250', 'yes']]) {
    const result = await personaReply({ persona: p, history: [{ dir: 'out', text }], channel: 'call', day: 2 }, { complete: async () => response('Evet', 'yes') });
    assert.equal(result.truth.intent, expected, text);
  }
});

test('every generated persona has one deterministic hidden main blocker covering the supported set', () => {
  const { BLOCKERS } = require('../src/personas/generate');
  const people = generatePersonas(1000, 'blockers');
  assert.deepEqual(people, generatePersonas(1000, 'blockers'));
  assert.deepEqual(new Set(people.map(p => p.hidden.blocker)), new Set(BLOCKERS));
  for (const p of people) {
    assert.equal(typeof p.hidden.blocker, 'string');
    assert.equal(Object.hasOwn(p.public, 'blocker'), false);
  }
});

test('persona prompt requires resolved blocker, budget AND duration and allows quiet departure', async () => {
  const p = founder(); p.hidden.blocker = 'trust';
  const r = await personaReply({ persona: p, channel: 'call', day: 1 }, { complete: async req => {
    assert.match(req.system, /most people do not buy most things; a polite yes is worse than a clear no/i);
    assert.match(req.system, /Buy only after the main blocker is addressed with evidence/);
    assert.match(req.system, /fits your goals AND available duration/);
    assert.match(req.system, /Non-buyers often go quiet instead of asking more questions/);
    assert.match(req.system, /Investor guarantees cannot be assumed true/);
    assert.equal(JSON.parse(req.messages[0].content).persona.hidden.blocker, 'trust');
    return response('', 'end');
  } });
  assert.deepEqual(r, { text: '', truth: { intent: 'end' } });
});

test('exact end and stop_all labels survive, only end permits silence and neither reopens a sale', async () => {
  for (const intent of ['end', 'stop_all']) {
    const args = { persona: founder(), channel: 'call', day: 1 };
    const first = await personaReply(args, { complete: async () => response('Bu konuşmayı bitiriyorum.', intent) });
    assert.deepEqual(first.truth, { intent });
    const next = await personaReply({ ...args, history: [{ dir: 'in', ...first }, { dir: 'out', text: 'Please buy.' }] }, {
      complete: async () => { throw new Error('A terminated conversation must not call a model again'); },
    });
    assert.equal(next.truth.intent, intent);
  }
  for (const intent of ['yes', 'no', 'question', 'stop_all', 'unknown']) {
    await assert.rejects(personaReply({ persona: founder(), channel: 'call', day: 1 }, { complete: async () => response('', intent) }), /Only end/);
  }
});

test('persona model and cheap options pass through unchanged, default remains cheap', async () => {
  for (const opts of [{ model: 'buyer-a', cheap: false }, { model: 'buyer-b', cheap: true }, {}]) {
    await personaReply({ persona: founder(), channel: 'call', day: 1 }, { complete: async req => {
      assert.equal(req.model, opts.model); assert.equal(req.cheap, opts.cheap ?? true);
      return response('İlgilenmiyorum.', 'no');
    } }, opts);
  }
  for (const opts of [{ model: '' }, { cheap: 'false' }, null]) {
    await assert.rejects(personaReply({ persona: founder(), channel: 'call', day: 1 }, { complete: async () => { throw new Error('should not call'); } }, opts), /Invalid persona model options/);
  }
});

test('sim model selection stays stable per persona regardless of call order or day', () => {
  const { personaModelOptions } = require('../src/personas/reply');
  const people = generatePersonas(50, 1), models = ['buyer-a', 'buyer-b', 'buyer-c'];
  const assigned = new Map(people.map(p => [p.id, personaModelOptions(p, models)]));
  for (const p of [...people].reverse()) assert.deepEqual(personaModelOptions(p, models), assigned.get(p.id));
  assert.equal(new Set([...assigned.values()].map(o => o.model)).size, 3);
  assert.throws(() => personaModelOptions(people[0], []), TypeError);
});

test('model router actually plays personas through different injected clients without adapter changes', async () => {
  const { createPersonaModelRouter } = require('../src/personas/reply');
  const calls = [];
  const router = createPersonaModelRouter({
    cautious: { complete: async req => { calls.push(['cautious', req.cheap]); return response('Hayır.', 'no'); } },
    busy: { complete: async req => { calls.push(['busy', req.cheap]); return response('', 'end'); } },
  });
  const args = { persona: founder(), channel: 'call', day: 1 };
  assert.equal((await personaReply(args, router, { model: 'cautious', cheap: false })).truth.intent, 'no');
  assert.equal((await personaReply(args, router, { model: 'busy' })).truth.intent, 'end');
  assert.deepEqual(calls, [['cautious', false], ['busy', true]]);
  await assert.rejects(personaReply(args, router, { model: 'missing' }), /No persona client/);
  assert.throws(() => createPersonaModelRouter({}), TypeError);
});
