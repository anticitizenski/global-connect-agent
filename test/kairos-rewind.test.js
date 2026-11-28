'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rewind, gloss } = require('../src/gc/kairos/rewind');
const T = require('../src/gc/kairos/twin-model');
const X = require('./kairos-twin-fixtures');

test('rewind forks at the last non-price objection and plays both branches to the end', async () => {
  const r = await rewind({ lead: 'lead_014', persona: 10, weights: X.WEIGHTS, twin: T.fitTwin(X.genRows(X.MIX)) });
  assert.equal(r.persona_id, 'persona_0010');
  assert.ok(r.fork_turn >= 1);
  const last = r.prefix[r.prefix.length - 1];
  assert.equal(last.by, 'customer');
  assert.match(last.text_en, /speakers confirmed/i);
  assert.ok(r.prefix.every(l => l.text && l.text_en));
  assert.deepEqual(r.branches.map(b => b.move), ['answer', 'quote']);
  for (const b of r.branches) {
    assert.ok(b.agent_text && b.customer_text, b.move);
    assert.ok(typeof b.p === 'number' && b.p >= 0 && b.p <= 1);
    assert.ok(['ordered', 'pending_approval', 'follow_up', 'opted_out', 'not_interested', 'no_sale'].includes(b.outcome));
  }
  assert.ok(!/\$|USD/.test(r.branches[0].agent_text), 'the answer branch does not name the price');
  assert.match(r.branches[1].agent_text, /USD/, 'the price branch names the price from the quote');
  assert.equal(typeof r.readiness_at_fork, 'number');
});

test('without models the rewind still runs and leaves readiness and p empty', async () => {
  const r = await rewind({ lead: 'lead_014', persona: 2 });
  assert.equal(r.readiness_at_fork, null);
  assert.ok(r.branches.every(b => b.p === null && b.agent_text));
});

test('gloss turns the engine\'s Turkish lines into English', () => {
  assert.equal(gloss('Teşekkürler, görüşürüz.'), 'Thanks, goodbye.');
  assert.match(gloss('Teklifiniz: Founder Pass, 1 bilet, EARLY20 koduyla: toplam 231.20 USD'), /^Your quote: Founder Pass, 1 ticket, code EARLY20: total 231.20 USD/);
  assert.equal(gloss(null), null);
});
