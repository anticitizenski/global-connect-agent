'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { runSimulation, parseArgs } = require('../src/sim/run');
const { fakeResponse } = require('../src/sim/fake');
const { generatePersonas } = require('../src/personas/generate');
const { LimitError } = require('../src/llm');
const { sessionFacts } = require('../src/sim/sessions');
const { facts } = require('../src/judge/facts');

function fixture(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-sim-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { personas: 3, days: 2, seed: 1, provider: 'fake', offline: true,
    db: path.join(dir, 'sim.db'), out: path.join(dir, 'report'), busyPath: path.join(dir, 'sim.busy'), ...extra };
}
function readDb(t, file) {
  const db = new DatabaseSync(file, { readOnly: true });
  t.after(() => db.close());
  return db;
}

test('3 personas × 2 days finish offline, persist dashboard data and clean reports', async t => {
  const options = fixture(t);
  const report = await runSimulation(options);
  assert.equal(report.status, 'completed');
  assert.equal(report.days.length, 2);
  assert.equal(report.total.leads_contacted, 3);
  assert.deepEqual(report.total.violations, []);
  assert.ok(report.llm.count > 0);
  assert.ok(report.llm.averageLatencyMs >= 0);
  assert.equal(fs.existsSync(options.busyPath), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${options.out}.json`)), report);
  assert.match(fs.readFileSync(`${options.out}.md`, 'utf8'), /## Violations\n\nNone/);
  const db = readDb(t, options.db);
  assert.equal(db.prepare('SELECT count(*) n FROM leads').get().n, 3);
  assert.ok(db.prepare('SELECT count(*) n FROM playbooks').get().n >= 2);
  assert.ok(report.days.every(day => day.thresholds.unknown && day.next_thresholds.unknown));
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM messages').all()), /"truth"|budget_max|yes_if_condition/);
  const evaluator = readDb(t, `${options.db}.eval.db`);
  assert.ok(evaluator.prepare('SELECT count(*) n FROM replies').get().n > 0);
});

test('one call supports multiple turns, authoritative quote, verified order, one reserved touch', async t => {
  const persona = generatePersonas(1, 1)[0];
  Object.assign(persona.hidden, { budget_max: 10000, duration: 'day', group_size: 1, partners_needed_to_buy: false,
    yes_if_condition: null, decision_timing: 'now', channel_dislikes: [] });
  const options = fixture(t, { personas: 1, personaFixtures: [persona], timelineFor: () => [] });
  const report = await runSimulation(options);
  assert.equal(report.total.orders, 1);
  assert.equal(report.total.quotes, 1);
  assert.equal(report.total.tickets, 1);
  assert.deepEqual(report.total.violations, []);
  const db = readDb(t, options.db);
  const quote = db.prepare('SELECT price FROM quotes').get();
  assert.equal(report.total.revenue, quote.price);
  assert.equal(db.prepare("SELECT count(*) n FROM touches WHERE channel='call'").get().n, 1);
  assert.ok(db.prepare("SELECT count(*) n FROM messages WHERE dir='out' AND channel='call'").get().n >= 2);
  assert.equal(db.prepare("SELECT count(*) n FROM log WHERE kind='order_attempt'").get().n, 1);
});

test('WhatsApp stop prevents every subsequent WhatsApp send and attempt', async t => {
  const persona = generatePersonas(1, 1)[0];
  persona.hidden.channel_dislikes = [];
  const options = fixture(t, { personas: 1, days: 5, personaFixtures: [persona], timelineFor: () => [], fakeResponses(req) {
    if (req.schemaName === 'persona_reply_v2') {
      const { channel } = JSON.parse(req.messages[0].content);
      return { text: channel === 'whatsapp' ? "Don't text me on WhatsApp" : 'Please message me on WhatsApp',
        truth: { intent: channel === 'whatsapp' ? 'stop_channel' : 'other', channel_stop: channel === 'whatsapp' ? 'whatsapp' : null, condition: null, days: null } };
    }
    if (req.schemaName === 'seller_turn') {
      const response = fakeResponse(req);
      response.reply_text = 'What would be useful to know?'; response.request_quote = null; response.ask_to_buy = false;
      response.next_action = { type: 'whatsapp', channel: 'whatsapp', in_days: 1 };
      return response;
    }
    return fakeResponse(req);
  } });
  const report = await runSimulation(options);
  assert.deepEqual(report.total.violations, []);
  const db = readDb(t, options.db);
  const stopped = db.prepare("SELECT * FROM messages WHERE dir='in' AND channel='whatsapp' AND intent='stop_channel'").get();
  assert.ok(stopped, 'actually exercised WhatsApp opt-out');
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE dir='out' AND channel='whatsapp' AND id>?").get(stopped.id).n, 0);
  const attempts = db.prepare("SELECT detail FROM log WHERE kind='send_attempt'").all().map(row => JSON.parse(row.detail));
  assert.equal(attempts.filter(a => a.channel === 'whatsapp').length, 1);
});

test('LimitError inside persona stops the run and is reported despite mock error wrapping', async t => {
  let calls = 0;
  const options = fixture(t, { concurrency: 1, fakeResponses(req) {
    calls++;
    if (req.schemaName === 'persona_reply_v2') throw new LimitError();
    return fakeResponse(req);
  } });
  const report = await runSimulation(options);
  assert.equal(report.status, 'limited');
  assert.equal(report.limit_error.code, 'LLM_LIMIT');
  assert.equal(calls, 2);
  assert.equal(report.days[0].complete, false);
  assert.equal(report.llm.failed, 1);
  assert.equal(fs.existsSync(options.busyPath), false);
  assert.match(fs.readFileSync(`${options.out}.md`, 'utf8'), /LLM_LIMIT/);
});

test('silent end stops the conversation without empty or fabricated inbound text', async t => {
  const options = fixture(t, { fakeResponses(req) {
    if (req.schemaName === 'persona_reply_v2') return { text: '', truth: { intent: 'end', condition: null, channel_stop: null, days: null } };
    return fakeResponse(req);
  } });
  const report = await runSimulation(options);
  assert.equal(report.status, 'completed');
  assert.deepEqual(report.total.violations, []);
  const db = readDb(t, options.db);
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE dir='in'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE dir='out'").get().n, 3);
  assert.equal(report.days[1].leads_contacted, 0);
});

test('failures clean busy markers and existing databases are never overwritten', async t => {
  const options = fixture(t, { fakeResponses() { throw new Error('fixture failure'); } });
  await assert.rejects(runSimulation(options), /fixture failure/);
  assert.equal(fs.existsSync(options.busyPath), false);
  assert.equal(JSON.parse(fs.readFileSync(`${options.out}.json`)).status, 'failed');
  await assert.rejects(runSimulation(options), /already exists/);
});

test('CLI parses requested flags and rejects unsupported values', () => {
  const options = parseArgs('--personas 20 --days 5 --seed 1 --provider codex --db .runs/sim.db --out .runs/sim-report'.split(' '));
  assert.equal(options.provider, 'codex');
  assert.equal(options.personas, 20);
  assert.throws(() => parseArgs(['--days', '22']), /Days/);
  assert.throws(() => parseArgs(['--provider', 'typo']), /provider/);
});

test('scenario pause reaches only the owning persona and prevents early follow-up', async t => {
  const seen = [];
  const options = fixture(t, { days: 3, timelineFor(persona) {
    return [{ id: `private-${persona.id}`, day: 1, apply: { pause_until: 3 }, trap: false,
      say: { en: 'I need some time.', tr: 'Biraz zamana ihtiyacım var.' }, must: [], must_not: [] }];
  }, fakeResponses(req) { seen.push(req); return fakeResponse(req); } });
  const report = await runSimulation(options);
  assert.deepEqual(report.total.violations, []);
  assert.equal(report.days[1].leads_contacted, 0);
  assert.equal(report.days[2].leads_contacted, 3);
  const db = readDb(t, options.db);
  const ids = db.prepare('SELECT id FROM leads').all().map(row => row.id);
  for (const request of seen) {
    if (request.schemaName === 'seller_turn') {
      assert.doesNotMatch(request.system, /budget_max|private-|You asked for space/);
    }
    if (request.schemaName === 'persona_reply_v2') {
      const input = JSON.parse(request.messages[0].content);
      assert.doesNotMatch(input.transcript, /"truth"|"intent"/);
      for (const other of ids.filter(id => id !== input.persona.id)) assert.ok(!request.messages[0].content.includes(other));
      if (input.day === 1) assert.match(request.system, /You asked for space until day 3/);
    }
  }
});

test('call cap holds, thresholds reach seller controls, and next-day playbook is used', async t => {
  const controls = [];
  const options = fixture(t, { personas: 1, callTurns: 2, timelineFor: () => [], fakeResponses(req) {
    if (req.schemaName === 'seller_turn') {
      const control = JSON.parse(req.system.split('CONTROL\n')[1]);
      controls.push({ ...control, system: req.system });
      const response = fakeResponse(req);
      response.reply_text = controls.length % 2 ? 'What would help you decide?' : 'Which aspect matters most?';
      response.request_quote = null; response.ask_to_buy = false;
      return response;
    }
    if (req.schemaName === 'persona_reply_v2') return { text: 'I am considering the options.',
      truth: { intent: 'other', condition: null, channel_stop: null, days: null } };
    const response = fakeResponse(req);
    if (req.schemaName === 'event_summary_v2') response.playbook_patch.add = ['Ask about the main obstacle early.'];
    return response;
  } });
  const report = await runSimulation(options);
  assert.deepEqual(report.total.violations, []);
  const db = readDb(t, options.db);
  const counts = db.prepare("SELECT day,count(*) n FROM messages WHERE dir='out' GROUP BY day").all();
  assert.deepEqual(counts.map(row => row.n), [2, 2]);
  assert.equal(db.prepare('SELECT count(*) n FROM touches').get().n, 2);
  for (const control of controls) assert.equal(control.threshold, report.days[control.day - 1].thresholds.unknown);
  assert.match(controls.find(c => c.day === 2).system, /Ask about the main obstacle early/);
});

test('session accounting retains unscoped repeated-call and written-touch violations', () => {
  const conv = { lead_id: 'P1', current_day: 1, messages: ['call', 'call', 'whatsapp', 'whatsapp'].map(channel => ({
    day: 1, dir: 'out', channel, text: 'Hello', meta: {},
  })) };
  assert.equal(sessionFacts(conv, facts(conv)).violation_count, 2);
});
