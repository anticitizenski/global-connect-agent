'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { openStore } = require('../src/store');

test('WAL persistence, card merge, stage log, immutable quotes and append-only log', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gc-a-'));
  const store = openStore(join(dir, 'state.sqlite'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true }); });
  assert.equal(store.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  store.upsertLead({ id: 'L1', persona_id: 'P1', card: { name: 'Synthetic Founder' } });
  store.saveCard('L1', { readiness_0_100: 70 });
  assert.equal(store.getLead('L1').card.name, 'Synthetic Founder');
  assert.equal(store.getLead('L1').readiness, 70);
  assert.equal(store.setStage('L1', 'called', 1, 'first call'), true);
  assert.equal(store.setStage('L1', 'called', 1), false);
  store.addMessage({ lead_id: 'L1', day: 1, channel: 'call', dir: 'in', text: 'Hello', intent: 'other' });
  const quote = { id: 'Q1', lead_id: 'L1', day: 1, ticket: 'standard', price: 149, currency: 'USD', group_size: 1 };
  store.recordQuote(quote); store.recordQuote(quote);
  assert.throws(() => store.recordQuote({ ...quote, price: 99 }), /immutable/);
  assert.throws(() => store.exec('UPDATE quotes SET price=99'), /immutable/);
  assert.throws(() => store.exec("INSERT OR REPLACE INTO quotes SELECT id,lead_id,day,ticket,99,currency,group_size,raw,sha256 FROM quotes"), /immutable/);
  assert.throws(() => store.exec('DELETE FROM log'), /append-only/);
  assert.throws(() => store.exec("UPDATE log SET kind='other'"), /append-only/);
  assert.throws(() => store.exec("INSERT OR REPLACE INTO log SELECT id,at,day,lead_id,kind,detail FROM log"), /append-only/);
  const conv = store.conversation('L1');
  assert.deepEqual(conv.stage_history, [{ day: 1, from: 'new', to: 'called', reason: 'first call' }]);
  assert.equal(conv.offers[0].quote_id, 'Q1');
  const second = openStore(join(dir, 'state.sqlite'));
  assert.equal(second.getLead('L1').card.name, 'Synthetic Founder'); second.close();
});

test('atomic reservations, idempotency state, unique order and event deduplication', t => {
  const store = openStore(); t.after(() => store.close());
  store.upsertLead({ id: 'L1' });
  assert.equal(store.reserveTouch('L1', 'email', 1), true);
  assert.equal(store.reserveTouch('L1', 'email', 1), false);
  assert.equal(store.reserveTouch('L1', 'whatsapp', 1), true);
  assert.equal(store.reserveTouch('L1', 'email', 2), true);
  assert.equal(store.recordAttempt('K1', 'send', 'hash'), true);
  assert.equal(store.recordAttempt('K1', 'send', 'hash'), false);
  store.finishAttempt('K1', 'uncertain'); assert.equal(store.getIdem('K1').status, 'uncertain');
  assert.equal(store.recordEvent({ event_id: 'E1', kind: 'reply' }), true);
  assert.equal(store.recordEvent({ event_id: 'E1', kind: 'reply' }), false);
  store.recordQuote({ id: 'Q1', lead_id: 'L1', day: 1, ticket: 'week', price: 450, currency: 'USD', group_size: 1 });
  const order = { lead_id: 'L1', quote_id: 'Q1', day: 1, idem_key: 'K1' };
  store.recordOrder(order); assert.throws(() => store.recordOrder({ ...order, idem_key: 'K2' }), /UNIQUE/);
  store.optOut('L1', 'email'); assert.ok(store.isOptedOut('L1', 'email'));
  assert.throws(() => store.exec('UPDATE channel_state SET opted_out=0'), /permanent/);
  assert.equal(store.markAskedToBuy('L1'), true); assert.equal(store.markAskedToBuy('L1'), false);
});

test('team scope shares one channel/day reservation across leads', t => {
  const store = openStore(':memory:', { touchScope: 'team' }); t.after(() => store.close());
  assert.equal(store.reserveTouch('L1', 'call', 1), true);
  assert.equal(store.reserveTouch('L2', 'call', 1), false);
});
