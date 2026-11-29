'use strict';
// scripts/explain.js prints, for one customer, the readiness after every customer line and the move with its reason,
// from the decision trace the agent writes. It must never crash on a trace line that lacks an optional field.
const test = require('node:test');
const assert = require('node:assert/strict');
const { lastConversation, show } = require('../scripts/explain');

const line = (turn, extra = {}) => ({ v: 1, run_id: 'r', lead_id: 'lead_x', turn, at: '2026-11-29T06:11:00.000Z', channel: 'call', mode: 'control', legacy_move: 'answer',
  lead_name: 'Test Kişi', customer_line: `line ${turn}`, readiness: { p: 0.4, prev: 0.1, threshold: 0.3, contrib: [{ quote: `line ${turn}`, delta: 0.3, signal: 's_asks_price' }] },
  decision: { move: 'quote', chosen: 'c1', reason: 'readiness 0.40 is above the 0.30 line' },
  foresight: { n_futures: 300, n_messages: 1900, ms: 8, candidates: [{ id: 'c1', move: 'quote', outcomes: { buy: 0.6 } }, { id: 'c2', move: 'answer', outcomes: { buy: 0.2 } }] }, ...extra });

test('the last conversation of a customer starts at its last "turn 1"; outcome lines are attached to their turn', () => {
  const rows = [line(1), line(2), { kind: 'outcome', lead_id: 'lead_x', turn: 2, actual_label: 'no', hit: false },
    line(1, { customer_line: 'second call', readiness: { p: 0.4, prev: 0.1, threshold: 0.3, contrib: [{ quote: 'second call', delta: 0.3, signal: 's_asks_price' }] } }), { kind: 'outcome', lead_id: 'lead_x', turn: 1, actual_label: 'yes', hit: true }, { ...line(1), lead_id: 'lead_y' }];
  const conv = lastConversation(rows, 'lead_x');
  assert.equal(conv.filter(r => r.decision).length, 1);
  const out = [];
  show(conv, l => out.push(l));
  const text = out.join('\n');
  assert.match(text, /second call/);
  assert.match(text, /readiness: .* 10 % → 40 %\s+\(asks when at or above 30 %\)/);
  assert.match(text, /heard:\s+asks the price \(\+30 pts\)/);
  assert.match(text, /move:\s+NAME THE PRICE\s+\(the hand-written rules would: answer\)/);
  assert.match(text, /customer then: yes/);
});

test('a bare trace line (no foresight, no contributions, no prediction) is still printed', () => {
  const out = [];
  show([{ lead_id: 'lead_z', turn: 1, at: '2026-11-29T06:11:00.000Z', channel: 'whatsapp', mode: 'shadow', decision: { move: 'answer', reason: 'legacy move kept' }, readiness: { p: 0.05 } }], l => out.push(l));
  assert.match(out.join('\n'), /Minion in shadow/);
  assert.match(out.join('\n'), /move:\s+ANSWER/);
});
