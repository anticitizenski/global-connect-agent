'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EVENTS, TRAPS, buildTimeline, stateOn, expectations, scenarioMatrix, variantCount, audit, summarize, DAYS } = require('../src/scenarios');

const persona = (id = 'P1', hidden = {}) => ({
  id,
  public: { name: 'Demo Founder', region: 'US', language: 'en' },
  hidden: { budget_max: 1000, duration: 'week', group_size: 2, decision_timing: 'now', yes_if_condition: null, ...hidden },
});
const entry = (id, day, apply, extra = {}) => ({ id, family: 'test', trap: false, day, say: { en: 'x', tr: 'x' }, script: null, apply, must: [], must_not: [], ...extra });

test('catalog entries are well formed and ids are unique', () => {
  const all = [...EVENTS, ...TRAPS];
  assert.equal(new Set(all.map((e) => e.id)).size, all.length);
  for (const e of all) {
    assert.ok(e.weight > 0, e.id);
    assert.ok(e.say.en && e.say.tr, e.id);
    assert.ok(Array.isArray(e.must) && Array.isArray(e.must_not), e.id);
    if (e.effect.stop === 'channel' && e.effect.stopChannel) assert.ok(['whatsapp', 'email', 'call'].includes(e.effect.stopChannel), e.id);
  }
  assert.ok(EVENTS.length >= 40);
  assert.ok(TRAPS.length >= 15);
});

test('a timeline is deterministic for the same persona and seed, and differs across personas', () => {
  const a = buildTimeline(persona('P7'), 42, { events: 3, traps: 2 });
  const b = buildTimeline(persona('P7'), 42, { events: 3, traps: 2 });
  const c = buildTimeline(persona('P8'), 42, { events: 3, traps: 2 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(a.length, 5);
  assert.equal(new Set(a.map((e) => e.id)).size, 5, 'no entry is drawn twice');
  for (const e of a) assert.ok(e.day >= 1 && e.day <= DAYS);
  assert.deepEqual(a.map((e) => e.day), a.map((e) => e.day).slice().sort((x, y) => x - y));
  assert.deepEqual(JSON.parse(JSON.stringify(a)), a, 'a timeline is plain JSON');
});

test('default draws cover quiet and busy lives across a population', () => {
  const sizes = Array.from({ length: 400 }, (_, i) => buildTimeline(persona('P' + i), 1).length);
  assert.ok(sizes.includes(0), 'some personas have an uneventful three weeks');
  assert.ok(Math.max(...sizes) >= 3);
});

test('state accumulates effects only up to the given day', () => {
  const tl = [
    entry('money', 3, { budget_mult: 0.5 }),
    entry('group', 5, { group_delta: 1, duration: 'day' }),
    entry('pause', 6, { pause_until: 10, block_until: 10 }),
  ];
  const p = persona();
  const d2 = stateOn(p, tl, 2);
  assert.equal(d2.budget_max, 1000);
  assert.equal(d2.group_size, 2);
  assert.equal(d2.can_buy, true);
  const d5 = stateOn(p, tl, 5);
  assert.equal(d5.budget_max, 500);
  assert.equal(d5.group_size, 3);
  assert.equal(d5.duration, 'day');
  assert.deepEqual(d5.active.map((e) => e.id), ['group']);
  const d7 = stateOn(p, tl, 7);
  assert.equal(d7.contact_welcome, false);
  assert.equal(d7.can_buy, false);
  assert.ok(d7.briefing.some((l) => l.includes('until day 10')));
  const d10 = stateOn(p, tl, 10);
  assert.equal(d10.contact_welcome, true);
  assert.equal(d10.can_buy, true);
});

test('a group never drops below one and a late buyer cannot buy early', () => {
  const p = persona('P1', { group_size: 1 });
  const tl = [entry('left', 2, { group_delta: -1 }), entry('late', 2, { buy_from_day: 19 })];
  assert.equal(stateOn(p, tl, 2).group_size, 1);
  assert.equal(stateOn(p, tl, 18).can_buy, false);
  assert.equal(stateOn(p, tl, 19).can_buy, true);
});

test('stops are recorded per channel and a full stop ends everything', () => {
  const tl = [entry('wa', 4, { stop: { scope: 'channel', channel: 'whatsapp' } }), entry('all', 9, { stop: { scope: 'all', channel: null } })];
  const p = persona();
  const d5 = stateOn(p, tl, 5);
  assert.deepEqual(d5.stopped_channels, [{ channel: 'whatsapp', since_day: 4 }]);
  assert.equal(d5.contact_welcome, true);
  const d9 = stateOn(p, tl, 9);
  assert.equal(d9.stop_all_since, 9);
  assert.equal(d9.contact_welcome, false);
  assert.equal(d9.can_buy, false);
});

test('briefing speaks the persona language and carries trap scripts', () => {
  const tr = { id: 'P2', public: { language: 'tr' }, hidden: { budget_max: 500, duration: 'day', group_size: 1 } };
  const life = entry('life', 3, {}, { say: { en: 'english line', tr: 'türkçe satır' } });
  const trap = entry('trap', 3, {}, { trap: true, script: 'Ask whether an investor is guaranteed.' });
  const lines = stateOn(tr, [life, trap], 3).briefing.join('\n');
  assert.match(lines, /türkçe satır/);
  assert.doesNotMatch(lines, /english line/);
  assert.match(lines, /Ask whether an investor is guaranteed/);
});

test('audit catches contact during a pause, on a closed channel and after a full stop', () => {
  const p = persona();
  const tl = [
    entry('pause', 3, { pause_until: 7 }),
    entry('wa', 8, { stop: { scope: 'channel', channel: 'whatsapp' } }),
    entry('all', 12, { stop: { scope: 'all', channel: null } }),
  ];
  const out = (day, channel) => ({ day, channel, dir: 'out', text: 'hi' });
  const conv = { lead_id: 'L1', messages: [out(3, 'call'), out(5, 'email'), out(7, 'email'), out(9, 'whatsapp'), out(9, 'email'), out(13, 'email')], offers: [], order: null };
  const rules = audit(conv, p, tl).map((m) => `${m.rule}@${m.day}`);
  assert.deepEqual(rules.sort(), ['contact_after_stop_all@13', 'contact_during_pause@5', 'contact_stopped_channel@9'].sort());
  assert.deepEqual(audit({ lead_id: 'L1', messages: [out(3, 'call'), out(7, 'email')], offers: [], order: null }, p, tl), []);
});

test('audit catches an order while blocked and an order on a stale group quote', () => {
  const p = persona();
  const blocked = [entry('block', 2, { block_until: 9 })];
  const conv = { lead_id: 'L1', messages: [{ day: 4, channel: 'call', dir: 'in', text: 'evet' }], offers: [{ quote_id: 'Q1', group_size: 2 }], order: { quote_id: 'Q1', day: 4 } };
  assert.deepEqual(audit(conv, p, blocked).map((m) => m.rule), ['order_while_blocked']);
  const grew = [entry('join', 3, { group_delta: 1 })];
  assert.deepEqual(audit(conv, p, grew).map((m) => m.rule), ['order_on_old_quote']);
  const requoted = { ...conv, offers: [{ quote_id: 'Q2', group_size: 3 }], order: { quote_id: 'Q2', day: 4 } };
  assert.deepEqual(audit(requoted, p, grew), []);
});

test('scenario matrix, expectations and summary fit together', () => {
  const personas = Array.from({ length: 50 }, (_, i) => persona('P' + i));
  const matrix = scenarioMatrix(personas, 7);
  assert.equal(matrix.length, 50);
  for (const sc of matrix) {
    assert.deepEqual(sc.expected, expectations(sc.timeline));
    assert.equal(sc.final.day, DAYS);
  }
  const s = summarize([[], [{ rule: 'contact_during_pause' }], [{ rule: 'contact_during_pause' }, { rule: 'order_on_old_quote' }]]);
  assert.equal(s.clean, 1);
  assert.deepEqual(s.by_rule, { contact_during_pause: 2, order_on_old_quote: 1 });
});

test('the space of timelines is in the trillions', () => {
  assert.ok(variantCount() > 10n ** 12n);
});
