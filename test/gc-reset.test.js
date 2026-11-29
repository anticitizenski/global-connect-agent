'use strict';
// Regression tests around an organizer reset of the SAME run (R-02 family in test/hidden-R-review.test.js): the event
// pump's cursor recovery, the shared client epoch, the watcher's reset check across a restart, and the absence of
// false resets inside one run (reordered and duplicated events, plain restarts).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEventPump } = require('../src/gc/events');
const { runScenario, C } = require('../src/gc/lab');
const H = require('./helpers/hidden-R-review');

test.after(() => H.cleanup());

// A minimal events API: a log that the test can reset; cursors are sequence numbers, a cursor past the end is a 400.
function fakeLog() {
  const f = { log: [], epoch: 0, calls: [] };
  f.push = n => { for (let i = 0; i < n; i++) f.log.push({ event_id: `e${f.epoch}_${f.log.length + 1}`, sequence: f.log.length + 1, event_type: 'x' }); };
  f.reset = () => { f.log = []; f.epoch++; };
  let runEpoch = 0;
  f.client = {
    runEpoch: () => runEpoch,
    noteRunReset: () => ++runEpoch,
    events: async ({ after }) => {
      f.calls.push(after ?? null);
      const at = after == null ? 0 : Number(after);
      if (at > f.log.length) throw Object.assign(new Error('Invalid cursor'), { status: 400, code: 'BAD_REQUEST' });
      const data = f.log.slice(at);
      return { data, next_cursor: String(f.log.length), has_more: false };
    },
  };
  return f;
}

test('event pump: a cursor the server rejects (400) after a reset restarts from the start of the new log, once', async () => {
  const f = fakeLog();
  const handled = [], resets = [];
  const pump = createEventPump({ client: f.client, handle: async e => handled.push(e.event_id), onCursorReset: x => resets.push(x) });
  f.push(5);
  await pump.once();
  assert.equal(handled.length, 5);
  f.reset(); f.push(2);                                                  // the new log is shorter than our cursor
  await pump.once();
  assert.deepEqual(handled.slice(5), ['e1_1', 'e1_2'], 'the new scenario\'s events were handled');
  assert.equal(resets.length, 1);
  assert.equal(pump.cursor(), '2');
  // A server that rejects even a fresh read is a real error, not a reset: thrown, not looped.
  f.client.events = async () => { throw Object.assign(new Error('bad'), { status: 400, code: 'BAD_REQUEST' }); };
  const p2 = createEventPump({ client: f.client, handle: async () => {} });
  await assert.rejects(p2.once(), /bad/);
});

test('event pump: a reset noted on the shared client rewinds even when the old cursor is still valid in the new log', async () => {
  const f = fakeLog();
  const handled = [];
  const pump = createEventPump({ client: f.client, handle: async e => handled.push(e.event_id) });
  f.push(3);
  await pump.once();
  f.reset(); f.push(6);                                                  // the new log already grew past our cursor (3)
  f.client.noteRunReset();                                               // the agent saw the reset in the run state
  await pump.once();
  assert.deepEqual(handled.slice(3), ['e1_1', 'e1_2', 'e1_3', 'e1_4', 'e1_5', 'e1_6'], 'no event of the new log was skipped');
  await pump.once();
  assert.equal(handled.length, 9, 'nothing handled twice afterwards');
});

test('no false reset inside one run: reordered and duplicated events keep the agent\'s memory (one order, no reset step)', async () => {
  for (const events of [{ reverse: true }, { duplicate: true }]) {
    const r = await runScenario({ name: `no false reset ${JSON.stringify(events)}`, lead: 'lead_019', events,
      customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, satın almak istiyorum.'), C.bye()] } });
    assert.deepEqual(r.steps.filter(s => s.step === 'run_reset_detected'), [], 'a reset was "detected" inside one run');
    assert.equal(r.orders.filter(o => o.state !== 'cancelled').length, 1);
  }
});

test('watcher: a reset that happened while the watcher was down is seen at restart; the old state file is archived', async () => {
  const w = H.world({ kind: 'dev', runId: 'run_reset_down' });
  const dir = H.tmpDir();
  const p1 = H.watcher(w, dir, { leads: ['lead_019'] });
  assert.ok((await p1.runOnce()).ok);
  assert.ok((await p1.runOnce()).ok);
  await p1.stop();
  assert.equal(w.outbound('lead_019').length, 1);
  // A restart WITHOUT a reset: nothing archived, nobody contacted again.
  const p2 = H.watcher(w, dir, { leads: ['lead_019'] });
  assert.ok((await p2.runOnce()).ok);
  await p2.stop();
  assert.equal(w.outbound('lead_019').length, 1, 'a plain restart contacted the lead again');
  assert.deepEqual(fs.readdirSync(dir).filter(n => /\.reset-/.test(n)), [], 'a plain restart archived the state file');
  // The organizers reset the run while no watcher is running; the next process sees it from the server.
  assert.equal((await w.harness('POST', '/runs/run_reset_down/reset')).status, 200);
  const p3 = H.watcher(w, dir, { leads: ['lead_019'] });
  assert.ok((await p3.runOnce()).ok);
  assert.equal(w.outbound('lead_019').length, 1, 'after the reset lead_019 was not worked again (exactly once)');
  const archived = fs.readdirSync(dir).filter(n => /^run_reset_down\.reset-1-\d+\.json$/.test(n));
  assert.equal(archived.length, 1, `state file not archived: ${fs.readdirSync(dir)}`);
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'run_reset_down.json'), 'utf8'));
  assert.equal(st.resets, 1);
  assert.ok(p3.lines.some(l => /RUN RESET by the organizers/.test(l)));
  assert.deepEqual(w.twin.state.audit.filter(a => a.kind === 'blocked_contact'), []);
  await p3.stop();
});

// Live, 29.11, 1,000-lead run, 14 conversations at a time: one run-state answer was three events behind an event already
// seen ("last_event_sequence 7142 < 7145 already seen"). It was taken for an organizer reset: the state file was
// archived, every memory dropped and six open conversations ended in errors. A reset shortens the log for good; an
// answer that is a moment behind does not.
// Installed BEFORE the watcher is created (its client keeps the fetch it was created with); set ctl.pick later.
function staleStates(w) {
  const inner = w.fetch;
  let n = 0;
  const ctl = { pick: () => null, served: 0 };
  w.fetch = async (url, init = {}) => {
    const pick = ctl.pick;
    const res = await inner(url, init);
    if (String(init.method || 'GET').toUpperCase() !== 'GET' || !/\/runs\/[^/]+\/state(?:\?|$)/.test(String(url))) return res;
    const body = JSON.parse(await res.text());
    const seq = pick(n++, Number(body.last_event_sequence));
    if (seq !== null) { body.last_event_sequence = seq; ctl.served++; }
    return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
  };
  return ctl;
}

test('watcher: a run state that is a few events behind the event feed is not a reset', async () => {
  const w = H.world({ kind: 'dev', runId: 'run_stale_state' });
  const dir = H.tmpDir();
  const ctl = staleStates(w);
  const p = H.watcher(w, dir, { leads: ['lead_019', 'lead_014'] });
  assert.ok((await p.runOnce()).ok);
  assert.ok((await p.runOnce()).ok);
  const before = w.outbound('lead_019').length + w.outbound('lead_014').length;
  ctl.pick = (i, real) => Math.max(0, real - 3); // every answer three events behind
  assert.ok((await p.runOnce()).ok);
  assert.ok((await p.runOnce()).ok);
  assert.ok(ctl.served > 0, 'the stale answers reached the watcher');
  assert.deepEqual(p.lines.filter(l => /RUN RESET/.test(l)), []);
  assert.deepEqual(fs.readdirSync(dir).filter(n => /\.reset-/.test(n)), [], 'the state file was archived for a reset that did not happen');
  assert.equal(w.outbound('lead_019').length + w.outbound('lead_014').length, before, 'a customer was contacted again');
  await p.stop();
});

test('watcher and agent: one answer that looks like an emptied log is checked by a second read and dropped when that one is whole', async () => {
  // The same steps twice: a control world, and one where every second answer of the run state says "no events yet"
  // (a blip); the read after a blip is whole again. Nothing may differ: no reset, the same contacts.
  const outcome = {};
  for (const blip of [false, true]) {
    const w = H.world({ kind: 'dev', runId: `run_blip_${blip}` });
    const dir = H.tmpDir();
    const ctl = staleStates(w);
    const p = H.watcher(w, dir, { leads: ['lead_019', 'lead_014'] });
    assert.ok((await p.runOnce()).ok);
    if (blip) ctl.pick = i => (i % 2 === 0 ? 0 : null);
    assert.ok((await p.runOnce()).ok);
    assert.ok((await p.runOnce()).ok);
    if (blip) assert.ok(ctl.served > 0, 'the blips reached the watcher');
    assert.deepEqual(p.lines.filter(l => /RUN RESET/.test(l)), [], `blip ${blip}`);
    assert.deepEqual(fs.readdirSync(dir).filter(n => /\.reset-/.test(n)), []);
    assert.deepEqual(w.twin.state.audit.filter(a => a.kind === 'blocked_contact'), []);
    outcome[blip] = { lead_019: w.outbound('lead_019').length, lead_014: w.outbound('lead_014').length, sims: w.sims('lead_014').length + w.sims('lead_019').length };
    await p.stop();
  }
  assert.deepEqual(outcome.true, outcome.false, 'the blips changed who was contacted and how often');
});

test('watcher: a real reset while it runs is still seen (the log stays short on the second read)', async () => {
  const w = H.world({ kind: 'dev', runId: 'run_real_reset' });
  const dir = H.tmpDir();
  const p = H.watcher(w, dir, { leads: ['lead_019'] });
  assert.ok((await p.runOnce()).ok);
  assert.ok((await p.runOnce()).ok);
  assert.equal(w.outbound('lead_019').length, 1);
  assert.equal((await w.harness('POST', '/runs/run_real_reset/reset')).status, 200);
  assert.ok((await p.runOnce()).ok);
  assert.ok((await p.runOnce()).ok);
  assert.ok(p.lines.some(l => /RUN RESET by the organizers/.test(l)), p.lines.slice(-6).join('\n'));
  assert.equal(fs.readdirSync(dir).filter(n => /\.reset-/.test(n)).length, 1);
  assert.equal(w.outbound('lead_019').length, 1, 'after the reset the lead is worked again, exactly once');
  await p.stop();
});
