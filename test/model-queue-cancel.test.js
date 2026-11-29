'use strict';
// A turn that stops waiting for the model must cancel its call. Found live on 29.11 on the 1,000-lead run: 14
// conversations shared 6 model slots, a turn gave up after 20 s but its call stayed in the queue and then ran to the
// end, so every later call waited behind answers nobody would read (about 70 s each) and the agent worked on its
// code-rendered lines only, while the status line said "model 120 ok/0 fail".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCodexLLM, createSellerLLM } = require('../src/sim/codex-llm');
const { createChatLLM } = require('../src/sim/chat-llm');
const { runScenario, C } = require('../src/gc/lab');

// A stand-in for the Codex CLI: answers after the number of milliseconds in its model name ("slow-300"), notes every
// start in started.log next to itself, and exits at once on SIGTERM.
function fakeCodex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-codex-'));
  const bin = path.join(dir, 'codex');
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
const out = a[a.indexOf('-o') + 1], ms = Number(String(a[a.indexOf('-m') + 1]).replace(/\\D+/g, '')) || 0;
fs.appendFileSync(path.join(__dirname, 'started.log'), ms + '\\n');
process.on('SIGTERM', () => process.exit(143));
process.stdin.resume();
setTimeout(() => { fs.writeFileSync(out, JSON.stringify({ text: 'answer after ' + ms })); process.exit(0); }, ms);
`);
  fs.chmodSync(bin, 0o755);
  const started = () => { try { return fs.readFileSync(path.join(dir, 'started.log'), 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; } };
  return { bin, started, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const SCHEMA = { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] };
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('codex route: a caller that gives up while still in the queue leaves it, and its call never starts', async () => {
  const fake = fakeCodex();
  try {
    const llm = createCodexLLM({ bin: fake.bin, concurrency: 1, timeoutMs: 10000 });
    const a = llm.complete({ model: 'slow-400', schema: SCHEMA, messages: [] });
    const ac = new AbortController();
    const t0 = Date.now();
    const b = llm.complete({ model: 'slow-400', schema: SCHEMA, messages: [], signal: ac.signal });
    setTimeout(() => ac.abort(), 40);
    await assert.rejects(b, { name: 'AbortError' });
    assert.ok(Date.now() - t0 < 300, 'the queued caller is released as soon as it gives up, not when its turn comes');
    assert.deepEqual(await a, { text: 'answer after 400' });
    const c = await llm.complete({ model: 'slow-10', schema: SCHEMA, messages: [] });
    assert.deepEqual(c, { text: 'answer after 10' });
    assert.equal(fake.started(), 2, 'only the two calls that were waited for ran');
    const s = llm.stats();
    assert.equal(s.dropped_in_queue, 1);
    assert.equal(s.failed, 0);
    assert.equal(s.retries, 0);
  } finally { fake.cleanup(); }
});

test('codex route: a caller that gives up while its call runs stops the process and frees the slot (no retry)', async () => {
  const fake = fakeCodex();
  try {
    const llm = createCodexLLM({ bin: fake.bin, concurrency: 1, timeoutMs: 10000 });
    const ac = new AbortController();
    const t0 = Date.now();
    const a = llm.complete({ model: 'slow-5000', schema: SCHEMA, messages: [], signal: ac.signal });
    await sleep(150);
    ac.abort();
    await assert.rejects(a, { name: 'AbortError' });
    const b = await llm.complete({ model: 'slow-20', schema: SCHEMA, messages: [] });
    assert.deepEqual(b, { text: 'answer after 20' });
    assert.ok(Date.now() - t0 < 2500, `the next call did not wait for the cancelled one (${Date.now() - t0} ms)`);
    const s = llm.stats();
    assert.equal(s.aborted, 1);
    assert.equal(s.failed, 0);
    assert.equal(s.retries, 0, 'a cancelled call is not tried again');
  } finally { fake.cleanup(); }
});

test('codex route: a signal that is already aborted never starts a call', async () => {
  const fake = fakeCodex();
  try {
    const llm = createCodexLLM({ bin: fake.bin, concurrency: 2, timeoutMs: 10000 });
    const ac = new AbortController(); ac.abort();
    await assert.rejects(llm.complete({ model: 'slow-10', schema: SCHEMA, messages: [], signal: ac.signal }), { name: 'AbortError' });
    assert.equal(fake.started(), 0);
  } finally { fake.cleanup(); }
});

test('codex route: LLM_CONCURRENCY sets the number of slots of the seller client (it was capped at six)', async () => {
  const fake = fakeCodex();
  try {
    const llm = createSellerLLM({ CHAT_BASE_URL: 'codex', CODEX_BIN: fake.bin, LLM_CONCURRENCY: '12' }, {});
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 12 }, () => llm.complete({ model: 'slow-600', schema: SCHEMA, messages: [] })));
    assert.ok(Date.now() - t0 < 1700, `twelve calls ran side by side (${Date.now() - t0} ms; six slots would need two rounds)`);
  } finally { fake.cleanup(); }
});

test('paid route: a caller that gives up leaves the queue, and a cancelled request is not retried', async () => {
  let started = 0;
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    started++;
    const t = setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"text":"ok"}' } }] }) }), 300);
    init.signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
  });
  const llm = createChatLLM({ baseUrl: 'https://model.test/v1', apiKey: 'k', model: 'm', concurrency: 1, fetchImpl });
  const a = llm.complete({ schema: SCHEMA, messages: [] });
  const queued = new AbortController();
  const b = llm.complete({ schema: SCHEMA, messages: [], signal: queued.signal });
  setTimeout(() => queued.abort(), 30);
  await assert.rejects(b, { name: 'AbortError' });
  assert.deepEqual(await a, { text: 'ok' });
  assert.equal(started, 1, 'the queued request was never sent');
  const running = new AbortController();
  const c = llm.complete({ schema: SCHEMA, messages: [], signal: running.signal });
  setTimeout(() => running.abort(), 30);
  await assert.rejects(c, { name: 'AbortError' });
  assert.equal(started, 2, 'the cancelled request was sent once, not twice');
  assert.deepEqual(await llm.complete({ schema: SCHEMA, messages: [] }), { text: 'ok' });
});

test('agent: a turn that stops waiting for the model cancels that call', async () => {
  const signals = [];
  const never = { complete(req) { signals.push(req.signal); return new Promise((_, reject) => req.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })))); } };
  const r = await runScenario({ name: 'slow model', lead: 'lead_014', llm: never, agent: { options: { replyTimeoutMs: 40 } },
    customer: { voice: ['Evet, buyrun.', 'Fiyat ne kadar? Bir indirim var mı?', C.bye()] } });
  assert.ok(signals.length >= 2, 'the model was asked on every turn');
  assert.ok(signals.every(s => s && s.aborted), 'every call the agent stopped waiting for was cancelled');
  assert.ok(r.transcript.some(t => t.who === 'agent'), 'the agent still spoke, from its own lines');
});

// Live 29.11 14:43: the paid route got the wrong provider's key and every call came back 401; the agent ran on its
// code-rendered lines for 18 minutes. A refused key now falls back to the subscription like an empty budget does.
test('paid route: a refused key (401) falls back to the subscription instead of failing every call', async () => {
  const fake = fakeCodex();
  try {
    const fetchImpl = async () => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401, headers: { 'content-type': 'application/json' } });
    const llm = createSellerLLM({ CHAT_BASE_URL: 'https://api.openai.com/v1', CHAT_API_KEY_ENV: 'X_KEY', X_KEY: 'wrong', CODEX_BIN: fake.bin }, { model: 'slow-10', budget: null, fetchImpl });
    const out = await llm.complete({ schema: SCHEMA, messages: [], model: 'slow-10' });
    assert.deepEqual(out, { text: 'answer after 10' });
    assert.match(String(llm.stats().switched_to_subscription), /401/);
  } finally { fake.cleanup(); }
});
