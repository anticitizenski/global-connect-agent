'use strict';
// The owed-recap pass of the watcher (src/gc/serve.js, owedRecaps): a call that ended without its written recap
// (live 29.11: the send was cut off by a false "run reset", by the request limit or by a restart) gets that recap from
// the next process, once, without a new call. A customer who said stop or no in that call gets nothing.
// Offline: the sandbox twin, no model (the agent speaks its own lines). Each "process" is a fresh createWatcher().
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTwin } = require('../src/gc/twin');
const { createGcClient } = require('../src/gc/client');
const { createAgent } = require('../src/gc/agent');
const { createWatcher } = require('../src/gc/serve');

const BASE = 'https://twin.test/api/v1';
const LEAD = 'lead_014';
const WA = 'Detayları WhatsApp ile gönderirseniz memnun olurum.';

const dirs = [];
function tmpDir() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-owed-')); dirs.push(d); return d; }
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// The customer's voice lines in order; in writing the customer stays silent.
const customer = lines => async ({ channel, history }) => {
  if (channel !== 'voice') return null;
  const line = lines[history.filter(h => h.speaker === 'agent').length];
  if (line === undefined) return { text: 'Teşekkürler, görüşürüz.', ends: true };
  return typeof line === 'string' ? { text: line } : line;
};

function world(lines, { realShape = false } = {}) {
  const twin = createTwin({ kind: 'dev', runId: 'run_owed', customer: customer(lines) });
  const w = { twin, log: [], cutMessages: false, realShape };
  w.fetch = async (url, init = {}) => {
    const p = new URL(String(url)).pathname.replace(/^\/api\/v1/, '');
    const method = String(init.method || 'GET').toUpperCase();
    w.log.push({ method, path: p });
    // The recap send that never reached the server (connection lost before the request).
    if (w.cutMessages && method === 'POST' && p === '/messages') throw new TypeError('fetch failed: connection reset');
    const res = await twin.fetch(String(url), init);
    if (!w.realShape || method !== 'GET' || res.status !== 200) return res;
    // The organizers' server, as seen live on 29.11: a call in the lead timeline carries no turns (they are on
    // GET /simulations/{id} only), and the seller's turns are labelled "sales_agent".
    const j = await res.json();
    if (/^\/leads\/[^/]+\/timeline$/.test(p)) for (const it of j.data || j.items || []) if (it.kind === 'call' && it.data) delete it.data.turns;
    if (/^\/simulations\/[^/]+$/.test(p) && Array.isArray(j.turns)) for (const t of j.turns) if (t.speaker === 'agent') t.speaker = 'sales_agent';
    return new Response(JSON.stringify(j), { status: 200, headers: res.headers });
  };
  w.client = () => createGcClient({ baseUrl: BASE, apiKey: 'sbx_team_test', fetchImpl: w.fetch, timeoutMs: 5000, random: () => 0.5, maxAttempts: 2,
    sleep: async ms => { await twin.advance(Math.min(ms, 60000)); } });
  w.sims = () => [...twin.state.simulations.values()].filter(s => s.lead_id === LEAD);
  w.out = () => twin.state.messages.filter(m => m.lead_id === LEAD && m.direction === 'outbound');
  w.sends = from => w.log.slice(from).filter(e => e.method === 'POST' && e.path === '/messages').length;
  w.calls = from => w.log.slice(from).filter(e => e.method === 'POST' && e.path === '/simulations/start').length;
  return w;
}
function watcher(w, dir, options = {}) {
  const lines = [];
  const wt = createWatcher({ client: w.client(), stateDir: dir, log: l => lines.push(String(l)), err: l => lines.push(`ERR ${l}`), sleep: async () => {},
    options: { concurrency: 3, replyTimeout: 1, grace: 0, leads: [LEAD], devScenarios: false, ...options } });
  wt.lines = lines;
  return wt;
}
const readState = dir => JSON.parse(fs.readFileSync(path.join(dir, 'run_owed.json'), 'utf8'));

// Process 1: the call happens, every written send is lost. Returns after that process has stopped.
async function callWithoutRecap(w) {
  w.cutMessages = true;
  const p1 = watcher(w, tmpDir());
  await p1.runOnce();
  await p1.stop();
  w.cutMessages = false;
  assert.equal(w.sims().length, 1, 'process 1 made the call');
  assert.ok(w.sims().every(s => s.state !== 'in_progress'), 'the call is over');
  assert.equal(w.out().length, 0, 'no written message reached the server');
}

test('a call whose recap never went out: a process that knows nothing of it sends that recap once, without a new call', async () => {
  const w = world(['Evet, konuşabiliriz. Tarihler kesin mi?', { text: WA, ends: true }]);
  await callWithoutRecap(w);

  // Process 2 starts with an empty state folder (what a false reset or a lost state file leaves behind).
  const dir = tmpDir();
  let n = w.log.length;
  const p2 = watcher(w, dir);
  assert.ok((await p2.runOnce()).ok);
  await p2.stop();
  assert.equal(w.calls(n), 0, 'no new call for a recap');
  assert.equal(w.sims().length, 1);
  assert.equal(w.out().length, 1, `one recap: ${p2.lines.filter(l => /recap/.test(l)).join(' | ')}`);
  assert.equal(w.out()[0].channel, 'whatsapp', 'the channel the customer asked for in that call');
  assert.match(w.out()[0].text, /tarih/i, 'the recap is about that call');
  const L = readState(dir).leads[LEAD];
  assert.equal(L.recap_checked, 2);
  assert.equal(L.done, true);
  assert.ok(p2.lines.some(l => /owed recaps: 1 sent/.test(l)), 'the log says what was sent');

  // Process 3, same folder: the call has its recap, nothing more goes out.
  n = w.log.length;
  const p3 = watcher(w, dir);
  assert.ok((await p3.runOnce()).ok);
  await p3.stop();
  assert.equal(w.sends(n), 0, 'nothing is written again');
  assert.equal(w.calls(n), 0);
  assert.equal(w.out().length, 1);

  // Process 4 with an empty folder again: the server shows the recap, so there is nothing to check.
  n = w.log.length;
  const p4 = watcher(w, tmpDir());
  assert.ok((await p4.runOnce()).ok);
  await p4.stop();
  assert.equal(w.sends(n), 0);
  assert.equal(w.out().length, 1);
  assert.deepEqual(w.twin.state.audit, [], 'no audit entry');
});

test('the organizers\' server shape (no turns in the timeline, the seller is "sales_agent"): the recap is still found and sent once', async () => {
  // Live 29.11: 38 customers had a call and no written message; the first owed-recap pass sent none of them, because the
  // real timeline lists a call without its turns. The twin lists them, so the tests above passed.
  const w = world(['Evet, konuşabiliriz. Tarihler kesin mi?', { text: WA, ends: true }], { realShape: true });
  await callWithoutRecap(w);
  const dir = tmpDir();
  let n = w.log.length;
  const p2 = watcher(w, dir);
  assert.ok((await p2.runOnce()).ok);
  await p2.stop();
  assert.equal(w.calls(n), 0);
  assert.equal(w.out().length, 1, `one recap: ${p2.lines.filter(l => /recap/.test(l)).join(' | ')}`);
  assert.equal(w.out()[0].channel, 'whatsapp');
  n = w.log.length;
  const p3 = watcher(w, tmpDir());
  assert.ok((await p3.runOnce()).ok);
  await p3.stop();
  assert.equal(w.sends(n), 0, 'not sent again');
  // And a stop said in that call is still read from the session's own turns.
  const w2 = world(['Evet, buyrun.', { text: 'Lütfen beni bir daha aramayın, ilgilenmiyorum.', ends: true }], { realShape: true });
  await callWithoutRecap(w2);
  const p4 = watcher(w2, tmpDir());
  assert.ok((await p4.runOnce()).ok);
  await p4.stop();
  assert.equal(w2.out().length, 0, 'no recap after a stop');
});

test('the customer said stop in that call: the owed-recap check writes nothing, in any channel', async () => {
  const w = world(['Evet, buyrun.', { text: 'Lütfen beni bir daha aramayın, ilgilenmiyorum.', ends: true }]);
  await callWithoutRecap(w);
  const dir = tmpDir();
  const n = w.log.length;
  const p2 = watcher(w, dir);
  assert.ok((await p2.runOnce()).ok);
  await p2.stop();
  assert.equal(w.sends(n), 0, 'no message after a stop');
  assert.equal(w.calls(n), 0);
  assert.equal(w.out().length, 0);
  assert.deepEqual(w.twin.state.audit, []);
});

test('the customer said no in that call: no recap', async () => {
  const w = world(['Evet, buyrun.', { text: 'Hayır, ilgilenmiyorum. Teşekkürler.', ends: true }]);
  await callWithoutRecap(w);
  const n = w.log.length;
  const p2 = watcher(w, tmpDir());
  assert.ok((await p2.runOnce()).ok);
  await p2.stop();
  assert.equal(w.sends(n), 0);
  assert.equal(w.calls(n), 0);
  assert.equal(w.out().length, 0);
});

test('the API is down during the check: the lead is looked at again by the next process, not marked as checked', async () => {
  const w = world(['Evet, konuşabiliriz. Tarihler kesin mi?', { text: WA, ends: true }]);
  await callWithoutRecap(w);
  const dir = tmpDir();
  w.cutMessages = true;
  const p2 = watcher(w, dir);
  await p2.runOnce();
  await p2.stop();
  w.cutMessages = false;
  assert.equal(w.out().length, 0);
  assert.notEqual(readState(dir).leads[LEAD].recap_checked, 2, 'a failed check is not a finished check');
  const p3 = watcher(w, dir);
  assert.ok((await p3.runOnce()).ok);
  await p3.stop();
  assert.equal(w.out().length, 1, 'the recap goes out when the API is back');
  assert.equal(w.sims().length, 1);
});

test('--dry: the owed-recap check writes nothing', async () => {
  const w = world(['Evet, konuşabiliriz. Tarihler kesin mi?', { text: WA, ends: true }]);
  await callWithoutRecap(w);
  const n = w.log.length;
  const p2 = watcher(w, tmpDir(), { dry: true });
  await p2.runOnce();
  await p2.stop();
  assert.equal(w.log.slice(n).filter(e => e.method !== 'GET').length, 0, 'a dry run only reads');
});

test('agent, recapOnly: a lead with no call is never contacted', async () => {
  const w = world(['Evet, buyrun.']);
  const agent = createAgent({ client: w.client(), llm: null, options: { runNonce: 't', replyTimeoutMs: 1000 } });
  const out = await agent.workLead(LEAD, { recapOnly: true });
  assert.equal(out.stopped_reason, 'no_recap_owed');
  assert.equal(w.sims().length, 0);
  assert.equal(w.out().length, 0);
  assert.equal(w.log.filter(e => e.method !== 'GET').length, 0, 'nothing was written');
});

// ---------------------------------------------------------------------------------------------------------------
test('dev run: the open scenarios\' customers are called before everyone else, whatever --order says', async () => {
  const twin = createTwin({ kind: 'dev', runId: 'run_order', customer: customer(['Evet, buyrun.', { text: 'Teşekkürler, şimdilik bu kadar. Hoşça kalın.', ends: true }]) });
  const starts = [];
  const fetchImpl = async (url, init = {}) => {
    const p = new URL(String(url)).pathname.replace(/^\/api\/v1/, '');
    if (String(init.method || 'GET').toUpperCase() === 'POST' && p === '/simulations/start') starts.push(JSON.parse(init.body).lead_id);
    return twin.fetch(String(url), init);
  };
  const client = createGcClient({ baseUrl: BASE, apiKey: 'sbx_team_test', fetchImpl, timeoutMs: 5000, random: () => 0.5, maxAttempts: 2, sleep: async ms => { await twin.advance(Math.min(ms, 60000)); } });
  const wt = createWatcher({ client, stateDir: tmpDir(), log: () => {}, err: () => {}, sleep: async () => {},
    options: { concurrency: 1, replyTimeout: 1, grace: 0, order: ['operator', 'student', 'investor', 'founder'] } });
  assert.ok((await wt.runOnce()).ok);
  await wt.stop();
  const scenarioLeads = ['lead_002', 'lead_010', 'lead_014'];           // sc_05's lead_009 opted out: never called
  const firstOther = starts.findIndex(id => !scenarioLeads.includes(id));
  assert.ok(firstOther > 0, `calls: ${starts.join(' ')}`);
  for (const id of scenarioLeads) {
    assert.ok(starts.indexOf(id) >= 0 && starts.indexOf(id) < firstOther, `${id} is called before the first ordinary customer: ${starts.slice(0, 12).join(' ')}`);
  }
  assert.ok(starts.slice(firstOther).every(id => !scenarioLeads.includes(id)), 'all scenario calls are done before the ordinary ones start');
});
