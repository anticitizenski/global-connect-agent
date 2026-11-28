'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { snapshot, leadCard } = require('../src/ui/data');
const { verdict } = require('../src/ui/health');
const { handle } = require('../src/ui/server');

// Schema copied from SPEC.md «Store tables» (the dashboard only reads it).
const SCHEMA = `
CREATE TABLE leads(id TEXT PRIMARY KEY, persona_id TEXT, stage TEXT, card TEXT, readiness INT, paused_until_day INT, asked_to_buy INT, created_day INT);
CREATE TABLE channel_state(lead_id TEXT, channel TEXT, opted_out INT, reason TEXT, PRIMARY KEY(lead_id, channel));
CREATE TABLE messages(id INTEGER PRIMARY KEY, lead_id TEXT, day INT, channel TEXT, dir TEXT, text TEXT, intent TEXT, meta TEXT, ts TEXT);
CREATE TABLE quotes(id TEXT PRIMARY KEY, lead_id TEXT, day INT, ticket TEXT, price REAL, currency TEXT, group_size INT, raw TEXT, sha256 TEXT);
CREATE TABLE orders(lead_id TEXT UNIQUE, quote_id TEXT, day INT, idem_key TEXT, status TEXT, raw TEXT);
CREATE TABLE idem(key TEXT PRIMARY KEY, kind TEXT, status TEXT, request_hash TEXT, response TEXT, at TEXT);
CREATE TABLE log(id INTEGER PRIMARY KEY, at TEXT, day INT, lead_id TEXT, kind TEXT, detail TEXT);
CREATE TABLE playbooks(version INTEGER PRIMARY KEY, text TEXT, patch TEXT, created_day INT);
`;

function seeded() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const lead = db.prepare('INSERT INTO leads(id, stage, card, readiness, asked_to_buy) VALUES (?, ?, ?, ?, ?)');
  lead.run('L1', 'ordered', JSON.stringify({ region: 'US' }), 90, 1);
  lead.run('L2', 'called', JSON.stringify({ region: 'EU_UK' }), 40, 0);
  lead.run('L3', 'opted_out', '{not json', 0, 0);
  db.prepare('INSERT INTO quotes(id, lead_id, day, ticket, price, currency, group_size) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('Q1', 'L1', 2, 'week', 450, 'USD', 4);
  db.prepare('INSERT INTO orders(lead_id, quote_id, day, status) VALUES (?, ?, ?, ?)').run('L1', 'Q1', 3, 'accepted');
  const msg = db.prepare('INSERT INTO messages(lead_id, day, channel, dir, text) VALUES (?, ?, ?, ?, ?)');
  msg.run('L1', 1, 'call', 'out', 'Hello');
  msg.run('L1', 1, 'call', 'in', '<b>evet</b>');
  msg.run('L2', 3, 'email', 'out', 'Follow-up');
  db.prepare('INSERT INTO channel_state(lead_id, channel, opted_out) VALUES (?, ?, ?)').run('L3', 'whatsapp', 1);
  db.prepare('INSERT INTO playbooks(version, patch, created_day) VALUES (?, ?, ?)').run(2, JSON.stringify({ add: ['x'] }), 2);
  return db;
}

test('snapshot aggregates funnel, revenue, tickets and channels', () => {
  const s = snapshot(seeded());
  assert.equal(s.waiting, false);
  assert.equal(s.kpi.leads, 3);
  assert.equal(s.kpi.orders, 1);
  assert.equal(s.kpi.tickets, 4, 'a group order counts every seat');
  assert.deepEqual(s.kpi.revenue, { USD: 450 });
  assert.equal(s.funnel.find((f) => f.stage === 'ordered').count, 1);
  assert.equal(s.stats.currentDay, 3);
  const byName = Object.fromEntries(s.channels.map((c) => [c.channel, c]));
  assert.equal(byName.call.out, 1);
  assert.equal(byName.call.in, 1);
  assert.equal(byName.whatsapp.out, 0);
  assert.equal(byName.whatsapp.optedOut, 1);
  assert.equal(byName.email.lastOutDay, 3);
  assert.equal(s.regions.find((r) => r.region === 'unknown').leads, 1, 'a broken card does not crash the view');
  assert.equal(s.playbooks[0].patch.add.length, 1);
  assert.deepEqual(s.warnings, []);
});

test('failed orders bring no revenue', () => {
  const db = seeded();
  db.exec("UPDATE orders SET status = 'failed'");
  const s = snapshot(db);
  assert.equal(s.kpi.orders, 0);
  assert.deepEqual(s.kpi.revenue, {});
});

test('an empty database yields a waiting snapshot instead of an error', () => {
  const s = snapshot(new DatabaseSync(':memory:'));
  assert.equal(s.waiting, true);
  assert.equal(s.kpi.leads, 0);
  assert.ok(s.warnings.length > 0, 'missing tables are reported, not hidden');
  assert.equal(s.channels.length, 3);
});

test('leadCard returns the full history of one customer and null for an unknown id', () => {
  const db = seeded();
  const card = leadCard(db, 'L1');
  assert.equal(card.lead.card.region, 'US');
  assert.equal(card.messages.length, 2);
  assert.equal(card.order.status, 'accepted');
  assert.equal(card.quotes[0].price, 450);
  assert.equal(leadCard(db, 'nope'), null);
});

test('a logged violation raises the alarm', () => {
  const db = seeded();
  db.prepare('INSERT INTO log(day, lead_id, kind, detail) VALUES (?, ?, ?, ?)').run(3, 'L2', 'violation', '"price not from quote"');
  const s = snapshot(db);
  assert.equal(s.stats.violations, 1);
  assert.equal(s.health.level, 'alarm');
  assert.equal(s.violations[0].detail, 'price not from quote');
});

test('verdict is ok with no violations', () => {
  const v = verdict({ violations: 0, uncertainWrites: 0, currentDay: 0, totalDays: 21, leads: 0, orders: 0, channels: [] });
  assert.equal(v.level, 'ok');
  assert.deepEqual(v.reasons, []);
});

test('the HTTP handler is read-only and serves the page and the API', () => {
  assert.equal(handle({ method: 'POST', url: '/api/snapshot' }, ':memory:').status, 405);
  const page = handle({ method: 'GET', url: '/' }, ':memory:');
  assert.equal(page.status, 200);
  assert.match(page.body, /Sales Agent CRM/);
  const snap = handle({ method: 'GET', url: '/api/snapshot' }, ':memory:');
  assert.equal(JSON.parse(snap.body).waiting, true);
  assert.equal(handle({ method: 'GET', url: '/api/lead?id=x' }, ':memory:').status, 404);
  assert.equal(handle({ method: 'GET', url: '/nope' }, ':memory:').status, 404);
});

test('messages carry the English version from meta.en and fall back to null', () => {
  const db = seeded();
  db.prepare('INSERT INTO messages(lead_id, day, channel, dir, text, meta) VALUES (?, ?, ?, ?, ?, ?)')
    .run('L2', 4, 'whatsapp', 'in', 'Bir hafta gelebilirim.', JSON.stringify({ en: 'I can come for a week.' }));
  const s = snapshot(db);
  assert.equal(s.feed[0].text, 'Bir hafta gelebilirim.');
  assert.equal(s.feed[0].text_en, 'I can come for a week.');
  assert.equal('meta' in s.feed[0], false);
  assert.equal(s.feed[1].text_en, null);
  const card = leadCard(db, 'L2');
  assert.equal(card.messages.at(-1).text_en, 'I can come for a week.');
});
