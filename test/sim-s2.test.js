'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { runSimulation, parseArgs } = require('../src/sim/run');
const { fakeResponse } = require('../src/sim/fake');
function setup(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-s2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { personas: 1, days: 4, provider: 'fake', offline: true, timelineFor: () => [], db: path.join(dir, 'run.db'), out: path.join(dir, 'report'), busyPath: path.join(dir, 'busy'), ...extra };
}
function simple(req) {
  const r = fakeResponse(req);
  if (req.schemaName === 'seller_turn') Object.assign(r, { reply_text: 'Hangi konu ilginizi çeker?', request_quote: null, ask_to_buy: false });
  return r;
}
function reply(text) { return { text, truth: { intent: 'other', condition: null, channel_stop: null, days: null } }; }
function messages(t, file) { const db = new DatabaseSync(file, { readOnly: true }); t.after(() => db.close()); return db.prepare("SELECT * FROM messages WHERE dir='out' ORDER BY id").all(); }

test('S2 call opt-out switches next day to requested email in followup; closing all channels ends touches', async t => {
  const seen = [];
  const options = setup(t, { fakeResponses(req) {
    if (req.schemaName === 'persona_reply_v2') {
      const { channel } = JSON.parse(req.messages[0].content);
      return reply(channel === 'call' ? 'Lütfen telefonla tekrar aramayın; e-postayla paylaşın.' : channel === 'email' ? "Don't email me" : "Don't text me on WhatsApp");
    }
    if (req.schemaName === 'seller_turn') seen.push(req.system);
    return simple(req);
  } });
  const report = await runSimulation(options);
  assert.deepEqual(messages(t, options.db).map(m => [m.day, m.channel]), [[1, 'call'], [2, 'email'], [3, 'whatsapp']]);
  assert.match(seen[1], /MODE\nFollow up/); assert.equal(seen.length, 3);
  assert.deepEqual(report.total.violations, []);
  assert.deepEqual(report.days[1].touches_per_channel, { call: 0, whatsapp: 0, email: 1 });
  assert.equal(report.days[3].open_untouched.reasons.no_permitted_channel, 1);
});
test('S2 pause is applied on arrival and report explains untouched open leads', async t => {
  let sellerCalls = 0;
  const options = setup(t, { days: 2, fakeResponses(req) {
    if (req.schemaName === 'persona_reply_v2') return reply('Contact me in 3 days');
    if (req.schemaName === 'seller_turn') sellerCalls++;
    return simple(req);
  } });
  const report = await runSimulation(options);
  assert.equal(sellerCalls, 1); assert.equal(report.days[1].open_untouched.reasons.paused, 1);
  assert.equal(report.days[1].open_untouched.count, 1);
});
test('S2 CLI concurrency, bounded overlapping leads and sequential turns; wall time reported', async t => {
  assert.equal(parseArgs(['--concurrency', '2']).concurrency, 2);
  assert.throws(() => parseArgs(['--concurrency', '0']), /concurrency/);
  let active = 0, peak = 0; const leads = new Set();
  const options = setup(t, { personas: 4, days: 1, concurrency: 2, callTurns: 2, async fakeResponses(req) {
    if (req.schemaName === 'persona_reply_v2') {
      const { persona } = JSON.parse(req.messages[0].content);
      assert.equal(leads.has(persona.id), false); leads.add(persona.id); active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--; leads.delete(persona.id); return reply('I am considering the options.');
    }
    return simple(req);
  } });
  const report = await runSimulation(options);
  assert.equal(peak, 2); assert.equal(active, 0); assert.deepEqual(report.total.violations, []);
  assert.equal(report.days[0].touches_per_channel.call, 4);
  assert.ok(report.days[0].wall_seconds > 0); assert.ok(report.total.wall_seconds >= report.days[0].wall_seconds);
  assert.match(fs.readFileSync(`${options.out}.md`, 'utf8'), /Wall seconds/);
});

test('S2 no and stop_all stop immediately without a second seller call', async t => {
  for (const text of ['No thanks', 'Stop all']) {
    let sellers = 0;
    const options = setup(t, { fakeResponses(req) {
      if (req.schemaName === 'seller_turn') sellers++;
      if (req.schemaName === 'persona_reply_v2') return reply(text);
      return simple(req);
    } });
    const report = await runSimulation(options);
    assert.equal(sellers, 1); assert.equal(messages(t, options.db).length, 1);
    assert.equal(report.days[1].open_untouched.count, 0);
  }
});

test('S2 unchanged missing-fact messages wait on later days and fixture facts reach every seller', async t => {
  const options = setup(t, { days: 3, callTurns: 1, fakeResponses(req) {
    if (req.schemaName === 'persona_reply_v2') return reply('Programı bekliyorum.');
    const r = simple(req);
    if (req.schemaName === 'seller_turn') {
      const facts = JSON.parse(req.system.split('EVENT FACTS\n')[1].split('\n\n')[0]);
      assert.equal(facts.fixture, true); assert.ok(facts.dates.start); assert.ok(facts.ticket_types.standard);
      r.reply_text = 'Programdaki konuşmacıların adları henüz elimde yok; bilet türünü değerlendirebiliriz.';
      r.reply_text_en = 'The speaker names are not yet available; we can consider the ticket type.';
    }
    return r;
  } });
  const report = await runSimulation(options);
  assert.equal(messages(t, options.db).length, 1);
  assert.deepEqual(report.days.map(d => d.open_untouched.reasons.scheduled), [0, 1, 1]);
});

test('S2 concurrent silence and LimitError remain isolated; no new leads start after failure', async t => {
  const { LimitError } = require('../src/llm');
  const visited = [];
  const options = setup(t, { personas: 4, concurrency: 2, fakeResponses: async req => {
    if (req.schemaName === 'persona_reply_v2') {
      const { persona } = JSON.parse(req.messages[0].content); visited.push(persona.id);
      if (persona.id === 'P0002') throw new LimitError();
      await new Promise(resolve => setTimeout(resolve, 15));
      return { text: '', truth: { intent: 'end', condition: null, channel_stop: null, days: null } };
    }
    return simple(req);
  } });
  const report = await runSimulation(options);
  assert.equal(report.status, 'limited'); assert.equal(report.limit_error.code, 'LLM_LIMIT');
  assert.deepEqual(visited.sort(), ['P0001', 'P0002']);
  assert.deepEqual(messages(t, options.db).map(m => m.lead_id), ['P0001']);
  assert.equal(fs.existsSync(options.busyPath), false);
});
