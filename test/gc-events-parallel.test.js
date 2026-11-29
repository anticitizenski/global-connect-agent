'use strict';
// The event pump answers different customers side by side. Live on 29.11 (1,000 customers) every event waited for the
// one before it and each written message cost a model answer of 10–20 s: customers were answered about 50 minutes late,
// and 97 who had written "yes" were told "sold out" an hour later.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEventPump } = require('../src/gc/events');

const sleep = ms => new Promise(r => setTimeout(r, ms));
function feed(events) {
  const calls = [];
  return { calls, client: { events: async ({ after }) => { calls.push(after ?? null); const at = after == null ? 0 : Number(after); return { data: events.slice(at, at + 100), next_cursor: String(Math.min(events.length, at + 100)), has_more: at + 100 < events.length }; } } };
}
const ev = (n, lead, type = 'message.received') => ({ event_id: `e${n}`, sequence: n, event_type: type, lead_id: lead });
const laneOf = e => (!e.lead_id ? false : e.event_type === 'message.received' ? e.lead_id : null);

test('different customers are handled side by side, never more than `lanes` at once', async () => {
  const events = Array.from({ length: 12 }, (_, i) => ev(i + 1, `lead_${i + 1}`));
  const f = feed(events);
  let active = 0, peak = 0; const done = [];
  const pump = createEventPump({ client: f.client, lanes: 4, laneOf, handle: async e => { active++; peak = Math.max(peak, active); await sleep(40); active--; done.push(e.event_id); } });
  const t0 = Date.now();
  const r = await pump.once();
  const ms = Date.now() - t0;
  assert.equal(r.handled, 12);
  assert.equal(peak, 4, 'four customers at a time');
  assert.ok(ms < 12 * 40 * 0.6, `side by side, not one after another (${ms} ms for 12 × 40 ms)`);
  assert.equal(done.length, 12);
});

test('one customer\'s events stay in the order they came; bookkeeping events go straight through, in order', async () => {
  const events = [ev(1, 'A'), ev(2, 'B'), ev(3, 'A'), ev(4, 'D', 'simulation.turn'), ev(5, 'A'), ev(6, 'B'), ev(7, 'C', 'order.confirmed_mock')];
  const f = feed(events);
  const order = [];
  const pump = createEventPump({ client: f.client, lanes: 3, laneOf, handle: async e => { if (e.event_type === 'message.received') await sleep(e.lead_id === 'A' ? 30 : 5); order.push(e.event_id); } });
  await pump.once();
  const of = lead => order.filter(id => events.find(e => e.event_id === id).lead_id === lead && events.find(e => e.event_id === id).event_type === 'message.received');
  assert.deepEqual(of('A'), ['e1', 'e3', 'e5']);
  assert.deepEqual(of('B'), ['e2', 'e6']);
  assert.ok(order.indexOf('e4') < order.indexOf('e7'), 'bookkeeping events in order');
  assert.ok(order.indexOf('e4') < order.indexOf('e5'), 'a bookkeeping event does not wait for a slow customer');
  assert.equal(order.length, 7);
});

test('the cursor moves only after the whole page; after a failure only what was not handled comes again', async () => {
  const events = [ev(1, 'A'), ev(2, 'B'), ev(3, 'C'), ev(4, 'B')];
  const f = feed(events);
  const handled = []; const saved = [];
  let failB = true;
  const pump = createEventPump({ client: f.client, lanes: 3, laneOf, save: async (cursor, { seen }) => { saved.push({ cursor, seen: seen.slice() }); },
    handle: async e => { await sleep(5); if (e.lead_id === 'B' && failB) throw new Error('boom'); handled.push(e.event_id); } });
  await assert.rejects(pump.once(), /boom/);
  assert.deepEqual(handled.slice().sort(), ['e1', 'e3'], 'the other customers were answered');
  assert.equal(saved.at(-1).cursor, null, 'the cursor did not move');
  assert.deepEqual(saved.at(-1).seen.slice().sort(), ['e1', 'e3'], 'what was handled is remembered');
  failB = false;
  const r = await pump.once();
  assert.deepEqual(handled.slice(2), ['e2', 'e4'], 'only the failed customer\'s events come again, in order');
  assert.equal(r.duplicates, 2);
  assert.equal(saved.at(-1).cursor, '4');
});

test('without lanes nothing changes: one event after another, a throw stops the page', async () => {
  const events = [ev(1, 'A'), ev(2, 'B'), ev(3, 'C')];
  const f = feed(events);
  let active = 0, peak = 0; const handled = [];
  const pump = createEventPump({ client: f.client, handle: async e => { active++; peak = Math.max(peak, active); await sleep(5); active--; if (e.event_id === 'e2') throw new Error('stop'); handled.push(e.event_id); } });
  await assert.rejects(pump.once(), /stop/);
  assert.equal(peak, 1);
  assert.deepEqual(handled, ['e1']);
});

test('the same event twice in one page is handled once', async () => {
  const events = [ev(1, 'A'), { ...ev(1, 'A') }, ev(2, 'A')];
  const f = feed(events);
  const handled = [];
  const pump = createEventPump({ client: f.client, lanes: 2, laneOf, handle: async e => { await sleep(5); handled.push(e.event_id); } });
  const r = await pump.once();
  assert.deepEqual(handled, ['e1', 'e2']);
  assert.equal(r.duplicates, 1);
});

test('an event that belongs to no customer is a barrier: every lane finishes before it, and it is handled alone', async () => {
  const events = [ev(1, 'A'), ev(2, 'B'), ev(3, null, 'run.updated'), ev(4, 'A'), ev(5, 'C')];
  const f = feed(events);
  const order = []; let active = 0, during = null;
  const pump = createEventPump({ client: f.client, lanes: 3, laneOf, handle: async e => { active++; if (e.event_id === 'e3') during = active; await sleep(e.lead_id ? 25 : 1); active--; order.push(e.event_id); } });
  await pump.once();
  assert.equal(during, 1, 'nothing else was in flight while the run-level event was handled');
  assert.ok(order.indexOf('e1') < order.indexOf('e3') && order.indexOf('e2') < order.indexOf('e3'), order.join(','));
  assert.ok(order.indexOf('e3') < order.indexOf('e4') && order.indexOf('e3') < order.indexOf('e5'), order.join(','));
});

test('one customer\'s events stay in order across pages, and the remembered ids are saved in the order of the feed', async () => {
  const events = [];
  for (let i = 1; i <= 230; i++) events.push(ev(i, `lead_${i % 7}`));
  const f = feed(events);
  const per = new Map(); let lastSeen = null;
  const pump = createEventPump({ client: f.client, lanes: 5, laneOf, save: async (cursor, { seen }) => { lastSeen = seen.slice(); },
    handle: async e => { await sleep((e.sequence * 7) % 5); if (!per.has(e.lead_id)) per.set(e.lead_id, []); per.get(e.lead_id).push(e.sequence); } });
  const r = await pump.once();
  assert.equal(r.handled, 230);
  assert.equal(r.pages, 3);
  for (const [lead, seqs] of per) assert.deepEqual(seqs, seqs.slice().sort((a, b) => a - b), `${lead} out of order`);
  assert.deepEqual(lastSeen, events.map(e => e.event_id), 'saved in the order of the feed, whatever finished first');
});

test('stop() during a page waits for the answers in flight and leaves a consistent cursor and list', async () => {
  const events = Array.from({ length: 6 }, (_, i) => ev(i + 1, `lead_${i + 1}`));
  const f = feed(events);
  const handled = []; let saved = null;
  const pump = createEventPump({ client: f.client, lanes: 3, laneOf, defaultPollMs: 5, save: async (cursor, { seen }) => { saved = { cursor, seen: seen.slice() }; },
    handle: async e => { await sleep(30); handled.push(e.event_id); } });
  pump.start();
  await sleep(10);
  await pump.stop();
  assert.equal(handled.length, 6, 'every answer that was started or queued in the page finished before stop() returned');
  assert.equal(saved.cursor, '6');
  assert.deepEqual(saved.seen, events.map(e => e.event_id));
});
