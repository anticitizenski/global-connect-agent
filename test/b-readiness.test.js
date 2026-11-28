'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { facts } = require('../src/judge/facts');
const { aggregateJudged, summarizeDay } = require('../src/judge/summary');
const { createPlaybook } = require('../src/judge/playbook');

const all = { package_chosen: true, blocker_addressed: true, asked_how_to_buy: true };
const noneKnown = { package_chosen: null, blocker_addressed: null, asked_how_to_buy: null };
const message = (day, signals, extra = {}) => ({ day, dir: 'in', channel: 'call', text: 'I chose the day package. How do I buy?', readiness_signals: signals, ...extra });

test('readiness counts only pre-offer customer signals; ignores final card, truth and seller guesses', () => {
  const conv = { messages: [message(1, { package_chosen: true }), message(2, all, { dir: 'out' }), message(3, all)],
    offers: [{ day: 2, quote_id: 'Q1' }], card: { readiness_signals: all }, truth: { readiness_signals: all } };
  const before = structuredClone(conv), f = facts(conv);
  assert.deepEqual(f.first_offer.readiness_signals, { ...noneKnown, package_chosen: true });
  assert.deepEqual(conv, before);
});

test('same-day signals need sequence or timestamps and cannot come from the response to that offer', () => {
  const conv = { messages: [message(2, all)], offers: [{ day: 2, quote_id: 'Q1' }] };
  assert.deepEqual(facts(conv).first_offer.readiness_signals, noneKnown);
  conv.offers[0].message_index = 1;
  assert.deepEqual(facts(conv).first_offer.readiness_signals, all);
  conv.offers[0].message_index = 0;
  assert.deepEqual(facts(conv).first_offer.readiness_signals, noneKnown);
  delete conv.offers[0].message_index;
  conv.messages[0].ts = '2026-11-28T10:00:00Z';
  conv.offers[0].ts = '2026-11-28T11:00:00Z';
  assert.deepEqual(facts(conv).first_offer.readiness_signals, all);
  conv.offers[0].ts = '2026-11-28T09:00:00Z';
  assert.deepEqual(facts(conv).first_offer.readiness_signals, noneKnown);
});

test('explicit offer snapshot and later customer retraction override previous signals; null stays unknown', () => {
  const conv = { messages: [message(1, all), message(2, undefined, { meta: { readiness_signals: { blocker_addressed: false } } })],
    offers: [{ day: 3, readiness_signals: { package_chosen: null, asked_how_to_buy: false } }] };
  assert.deepEqual(facts(conv).first_offer.readiness_signals, { package_chosen: null, blocker_addressed: false, asked_how_to_buy: false });
});

test('closed offers match confirmed orders by quote and chronology, not just client outcome', () => {
  const conv = { offers: [{ day: 2, quote_id: 'Q1', readiness_signals: all }, { day: 4, quote_id: 'Q2', readiness_signals: all }],
    orders: [{ day: 3, quote_id: 'Q1' }, { day: 5, quote_id: 'Q2', status: 'pending' }] };
  assert.deepEqual(facts(conv).offers.map(o => o.closed), [true, false]);
  conv.orders[0].quote_id = 'other';
  assert.deepEqual(facts(conv).offers.map(o => o.closed), [false, false]);
  conv.orders = [{ day: 1, quote_id: 'Q1' }];
  assert.deepEqual(facts(conv).offers.map(o => o.closed), [false, false]);
  conv.orders = [{ day: 5 }];
  assert.deepEqual(facts(conv).offers.map(o => o.closed), [false, false]);
  assert.equal(facts({ offers: [{ day: 2 }], order: { day: 3 } }).first_offer.closed, true);
});

test('same-day closing needs strict order sequence', () => {
  const conv = { offers: [{ day: 2, quote_id: 'Q1', message_index: 1 }], order: { day: 2, quote_id: 'Q1' } };
  assert.equal(facts(conv).first_offer.closed, false);
  conv.order.message_index = 3;
  assert.equal(facts(conv).first_offer.closed, true);
});

test('summary exposes counted overlapping offer/closure cohorts per client type, not conversations', async () => {
  const rows = [
    { lead_id: 'L1', client_type: 'group', facts: facts({ current_day: 5,
      offers: [{ day: 2, quote_id: 'Q1', readiness_signals: all }, { day: 3, quote_id: 'Q2', readiness_signals: { package_chosen: true, blocker_addressed: false } }], order: { day: 4, quote_id: 'Q1' } }) },
    { lead_id: 'L2', client_type: 'budget_limited', facts: facts({ offers: [{ day: 2, readiness_signals: { blocker_addressed: true } }] }) },
    { lead_id: 'L3', client_type: 'unknown', facts: facts({ offers: [{ day: 2 }] }) },
  ];
  const book = createPlaybook();
  const result = await summarizeDay([...rows, rows[0]], book, { complete: async req => {
    const a = JSON.parse(req.messages[0].content).aggregates;
    assert.deepEqual(a.client_types.group.readiness_signals.package_chosen.offers, { value: 2, source: 'counted' });
    return { report: 'Review recorded behavior.', playbook_patch: { add: [], remove: [], change: [] }, thresholds: book.thresholds };
  } });
  const a = result.aggregates, g = a.client_types.group.readiness_signals;
  assert.deepEqual(g.blocker_addressed.offers, { value: 1, source: 'counted' });
  assert.deepEqual(g.package_chosen.closed, { value: 1, source: 'counted' });
  assert.deepEqual(g.asked_how_to_buy.unknown, { value: 1, source: 'counted' });
  assert.equal(a.client_types.budget_limited.readiness_signals.blocker_addressed.closed.value, 0);
  assert.deepEqual(a.client_types.unknown.readiness_signals.package_chosen.unknown, { value: 1, source: 'counted' });
  assert.equal(aggregateJudged([{ client_type: 'group' }]).fact_records.value, 0);
});
