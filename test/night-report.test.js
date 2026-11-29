'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { cyclesTable } = require('../scripts/night-report');

test('Kairos agreement is printed as the percent already stored in cycles.jsonl, not multiplied again', () => {
  const rows = [{ n: 4, at: '2026-11-28T22:51:29.327Z', commit: 'abc', model: { name: 'm' }, effort: 'medium', decider: 'shadow',
    passed: 10, total: 10, failed: [], audit_entries: 0, orders: 20, kairos: { mode: 'shadow', decisions: 70, agreement: 71.4 } }];
  const text = String(cyclesTable(rows));
  assert.match(text, /agrees 71 %/);
  assert.doesNotMatch(text, /7140/);
});
