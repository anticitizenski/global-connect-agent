'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGcClient, GcError, OPERATIONS, deriveIdempotencyKey, canonicalJson, parseRetryAfter } = require('../src/gc/client');
const { createEventPump } = require('../src/gc/events');

const BASE = 'https://sandbox.test/api/v1';
const KEY = 'sbx_team_SECRET_DO_NOT_LOG';

function json(status, body, headers = {}) {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
function errorBody(code, retryable = false, extra = {}) {
  return { error: { code, message: code.toLowerCase(), request_id: 'req_1', retryable, ...extra } };
}
// Fake fetch: each call takes the next responder (url, init, n) → Response | Promise | throw.
function fakeFetch(...responders) {
  const calls = [];
  const fn = async (url, init) => {
    const n = calls.length;
    calls.push({ url, init, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const r = responders[Math.min(n, responders.length - 1)];
    return typeof r === 'function' ? r(url, init, n) : r.clone();
  };
  fn.calls = calls;
  return fn;
}
function hang(_url, init) {
  return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
}
function makeClient(fetchImpl, extra = {}) {
  const sleeps = [];
  const lines = [];
  const client = createGcClient({ baseUrl: BASE, apiKey: KEY, fetchImpl, sleep: async ms => { sleeps.push(ms); },
    random: () => 0.5, onCall: l => lines.push(l), ...extra });
  return { client, sleeps, lines };
}

test('request shape: auth header, JSON body, idempotency key on writes, query on reads', async () => {
  const f = fakeFetch(json(200, { quote_id: 'q1' }), json(200, { data: [], next_cursor: null, has_more: false }));
  const { client } = makeClient(f);
  await client.createQuote({ tier_id: 'pass_founder', lead_id: 'lead_014', quantity: 1 });
  const post = f.calls[0];
  assert.equal(post.url, `${BASE}/quotes`);
  assert.equal(post.init.method, 'POST');
  assert.equal(post.headers.authorization, `Bearer ${KEY}`);
  assert.equal(post.headers['content-type'], 'application/json');
  assert.match(post.headers['Idempotency-Key'], /^gc_[0-9a-f]{64}$/);
  assert.equal(post.init.body, '{"lead_id":"lead_014","quantity":1,"tier_id":"pass_founder"}');

  await client.leads({ segment: 'founder', limit: 20, q: undefined });
  const get = f.calls[1];
  assert.equal(get.url, `${BASE}/leads?segment=founder&limit=20`);
  assert.equal(get.init.method, 'GET');
  assert.equal(get.init.body, undefined);
  assert.equal(get.headers['Idempotency-Key'], undefined);
});

test('path params are encoded and every spec operation has a method', async () => {
  const f = fakeFetch(json(200, { order_id: 'o/1' }));
  const { client } = makeClient(f);
  await client.order('o/1 x');
  assert.equal(f.calls[0].url, `${BASE}/orders/o%2F1%20x`);
  for (const name of Object.keys(OPERATIONS)) assert.equal(typeof client[name], 'function', name);
  // Every operation in the spec is covered, and idempotency follows x-idempotency.
  const spec = require('../docs/api/openapi.json');
  const table = new Map(Object.values(OPERATIONS).map(([m, p, i]) => [`${m} ${p}`, i]));
  let count = 0;
  for (const [path, ops] of Object.entries(spec.paths)) for (const [method, o] of Object.entries(ops)) {
    count++;
    const key = `${method.toUpperCase()} ${path}`;
    assert.ok(table.has(key), `missing ${key}`);
    const idem = table.get(key);
    if (method !== 'get') assert.equal(Boolean(idem), Boolean(o['x-idempotency']), key);
  }
  assert.equal(table.size, count);
});

test('idempotency key is deterministic, scope-sensitive, and caller keys win', async () => {
  const f = fakeFetch(json(202, { message_id: 'm1' }));
  const { client } = makeClient(f);
  const body = { lead_id: 'lead_1', channel: 'whatsapp', text: 'Merhaba' };
  await client.sendMessage(body);
  await client.sendMessage({ text: 'Merhaba', channel: 'whatsapp', lead_id: 'lead_1' }); // other key order
  await client.sendMessage(body, { scope: 'day-2' });
  await client.sendMessage(body, { idempotencyKey: 'caller-key-1' });
  const keys = f.calls.map(c => c.headers['Idempotency-Key']);
  assert.equal(keys[0], keys[1]);
  assert.equal(keys[0], deriveIdempotencyKey('POST', '/messages', body));
  assert.notEqual(keys[2], keys[0]);
  assert.equal(keys[2], deriveIdempotencyKey('POST', '/messages', body, 'day-2'));
  assert.equal(keys[3], 'caller-key-1');
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: undefined }], c: 3 } }), '{"a":{"c":3,"d":[2,{"z":1}]},"b":1}');
  await assert.rejects(client.sendMessage(body, { idempotencyKey: 'has space' }), TypeError);
});

test('repeatable actions need a scope or key instead of a silent random key', async () => {
  const f = fakeFetch(json(201, { run_id: 'r1' }));
  const { client } = makeClient(f);
  await assert.rejects(client.createRun(), TypeError);
  await assert.rejects(client.simulationTurn('sim_1', 'Evet'), TypeError);
  assert.equal(f.calls.length, 0);
  await client.createRun({ scope: 'run-2026-11-28-a' });
  await client.simulationTurn('sim_1', 'Evet', { scope: 'turn-3' });
  assert.match(f.calls[0].headers['Idempotency-Key'], /^gc_/);
  assert.deepEqual(f.calls[1].body, { text: 'Evet' });
});

test('retry on 503 then success reuses the same idempotency key', async () => {
  const f = fakeFetch(json(503, errorBody('TEMPORARILY_OVERLOADED', true)), json(201, { order_id: 'o1' }));
  const { client, sleeps, lines } = makeClient(f);
  const order = await client.confirmOrder({ quote_id: 'q1', hold_id: 'h1' });
  assert.equal(order.order_id, 'o1');
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].headers['Idempotency-Key'], f.calls[1].headers['Idempotency-Key']);
  assert.equal(f.calls[0].init.body, f.calls[1].init.body);
  assert.equal(sleeps.length, 1);
  assert.deepEqual(lines.map(l => [l.attempt, l.status, l.code]), [[1, 503, 'TEMPORARILY_OVERLOADED'], [2, 201, null]]);
  assert.equal(order.$meta.attempts, 2);
});

test('Retry-After is honoured in seconds and as an HTTP date', async () => {
  const at = Date.parse('2026-11-28T10:00:00Z');
  const f = fakeFetch(
    json(429, errorBody('TEAM_BUSY', true), { 'retry-after': '2' }),
    json(429, errorBody('RATE_LIMITED', true), { 'retry-after': new Date(at + 3000).toUTCString() }),
    json(200, { data: [] }));
  const { client, sleeps } = makeClient(f, { now: () => at });
  await client.tickets();
  assert.deepEqual(sleeps, [2000, 3000]);
  assert.equal(parseRetryAfter('0.5'), 500);
  assert.equal(parseRetryAfter('garbage'), null);
});

test('gives up after 4 attempts with the same key and surfaces the error', async () => {
  const f = fakeFetch(json(500, errorBody('INTERNAL_ERROR', true)));
  const { client, sleeps } = makeClient(f);
  await assert.rejects(client.createActivity({ lead_id: 'l', type: 'touchpoint', summary: 's' }), err => {
    assert.ok(err instanceof GcError);
    assert.equal(err.code, 'INTERNAL_ERROR');
    assert.equal(err.attempt, 4);
    assert.equal(err.idempotencyKey, f.calls[0].headers['Idempotency-Key']);
    return true;
  });
  assert.equal(f.calls.length, 4);
  assert.equal(new Set(f.calls.map(c => c.headers['Idempotency-Key'])).size, 1);
  assert.deepEqual(sleeps, [188, 375, 750]); // equal jitter with random() = 0.5
});

test('403 OPTED_OUT is never retried and is flagged as a consent block', async () => {
  for (const code of ['OPTED_OUT', 'CHANNEL_CONSENT_REQUIRED']) {
    // Even if a server bug marks it retryable, a consent block is attempted exactly once.
    const f = fakeFetch(json(403, errorBody(code, true, { details: { channel: 'whatsapp' } }), { 'x-request-id': 'req_9' }));
    const { client, sleeps, lines } = makeClient(f);
    await assert.rejects(client.sendMessage({ lead_id: 'lead_3', channel: 'whatsapp', text: 'hi' }), err => {
      assert.ok(err instanceof GcError);
      assert.equal(err.isConsentBlock, true);
      assert.equal(err.status, 403);
      assert.equal(err.code, code);
      assert.deepEqual(err.details, { channel: 'whatsapp' });
      assert.equal(err.requestId, 'req_1');
      assert.match(err.idempotencyKey, /^gc_/);
      return true;
    });
    assert.equal(f.calls.length, 1);
    assert.equal(sleeps.length, 0);
    assert.equal(lines.length, 1);
  }
  const f = fakeFetch(json(403, errorBody('FORBIDDEN')));
  const { client } = makeClient(f);
  await assert.rejects(client.createRun({ scope: 'x' }), err => err.isConsentBlock === false && err.code === 'FORBIDDEN');
});

test('422 is not retried; 409 IDEMPOTENCY_IN_PROGRESS is', async () => {
  const f1 = fakeFetch(json(422, errorBody('IDEMPOTENCY_CONFLICT')));
  const { client: c1 } = makeClient(f1);
  await assert.rejects(c1.createQuote({ lead_id: 'l', tier_id: 't' }), { code: 'IDEMPOTENCY_CONFLICT', status: 422 });
  assert.equal(f1.calls.length, 1);

  const f2 = fakeFetch(json(409, errorBody('TIER_SOLD_OUT')));
  const { client: c2 } = makeClient(f2);
  await assert.rejects(c2.createHold({ quote_id: 'q' }), { code: 'TIER_SOLD_OUT' });
  assert.equal(f2.calls.length, 1);

  const f3 = fakeFetch(json(409, errorBody('IDEMPOTENCY_IN_PROGRESS', true)), json(201, { hold_id: 'h1' }));
  const { client: c3 } = makeClient(f3);
  assert.equal((await c3.createHold({ quote_id: 'q' })).hold_id, 'h1');
  assert.equal(f3.calls.length, 2);
  assert.equal(f3.calls[0].headers['Idempotency-Key'], f3.calls[1].headers['Idempotency-Key']);
});

test('Idempotent-Replayed and ETag are surfaced', async () => {
  const f = fakeFetch(
    json(201, { order_id: 'o1' }, { 'idempotent-replayed': 'true', 'x-request-id': 'req_7' }),
    json(200, { lead_id: 'lead_1', version: 3 }, { etag: '"3"' }),
    json(200, { lead_id: 'lead_1', version: 4 }, { etag: '"4"' }));
  const { client, lines } = makeClient(f);
  const order = await client.confirmOrder({ quote_id: 'q', hold_id: 'h' });
  assert.equal(order.$meta.replayed, true);
  assert.equal(order.$meta.requestId, 'req_7');
  assert.equal(lines[0].replayed, true);
  assert.deepEqual(Object.keys(order), ['order_id']); // meta is not enumerable / not serialised

  const { lead, etag, version } = await client.lead('lead_1');
  assert.equal(lead.lead_id, 'lead_1');
  assert.equal(etag, '"3"');
  assert.equal(version, '3');
  const patched = await client.patchLead('lead_1', { next_action: 'call' }, { ifMatch: version });
  assert.equal(f.calls[2].headers['If-Match'], '"3"');
  assert.equal(f.calls[2].init.method, 'PATCH');
  assert.equal(patched.etag, '"4"');
});

test('pagination helpers walk cursors', async () => {
  const f = fakeFetch(
    json(200, { data: [{ id: 1 }, { id: 2 }], next_cursor: 'c1', has_more: true }),
    json(200, { data: [{ id: 3 }], next_cursor: 'c2', has_more: true }),
    json(200, { data: [{ id: 4 }], next_cursor: null, has_more: false }));
  const { client } = makeClient(f);
  const ids = [];
  for await (const lead of client.all('/leads', { segment: 'investor' })) ids.push(lead.id);
  assert.deepEqual(ids, [1, 2, 3, 4]);
  assert.deepEqual(f.calls.map(c => new URL(c.url).searchParams.get('cursor')), [null, 'c1', 'c2']);
  assert.ok(f.calls.every(c => new URL(c.url).searchParams.get('segment') === 'investor'));

  const f2 = fakeFetch(json(200, { data: [1], next_cursor: 'x', has_more: true }), json(200, { data: [2], next_cursor: null, has_more: false }));
  const { client: c2 } = makeClient(f2);
  const seen = [];
  for await (const page of c2.pages(cursor => c2.orders({ cursor, lead_id: 'l1' }))) seen.push(page.data[0]);
  assert.deepEqual(seen, [1, 2]);
});

test('rate-limit headers and business version are captured', async () => {
  const changes = [];
  const f = fakeFetch(
    json(200, {}, { 'x-ratelimit-limit': '120', 'x-ratelimit-remaining': '119', 'x-ratelimit-reset': '30', 'x-business-version': '1' }),
    json(200, {}, { 'x-ratelimit-limit': '120', 'x-ratelimit-remaining': '118', 'x-ratelimit-reset': '29',
      'x-ratelimit-team-remaining': '7', 'x-business-version': '2' }));
  const { client } = makeClient(f, { onBusinessVersionChange: (v, prev) => changes.push([prev, v]) });
  await client.me();
  assert.equal(client.businessVersion(), '1');
  await client.policies();
  const limits = client.limits();
  assert.equal(limits.default.limit, 120);
  assert.equal(limits.default.remaining, 118);
  assert.equal(limits.default.reset, 29);
  assert.equal(limits.team.remaining, 7);
  assert.equal(client.businessVersion(), '2');
  assert.deepEqual(changes, [['1', '2']]);
});

test('concurrency cap is respected', async () => {
  let inFlight = 0;
  let peak = 0;
  const f = fakeFetch(async () => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise(r => setImmediate(r));
    inFlight--;
    return json(200, { ok: true });
  });
  const { client } = makeClient(f, { maxConcurrency: 2 });
  const results = await Promise.all(Array.from({ length: 7 }, (_, i) => client.ticket(`t${i}`)));
  assert.equal(results.length, 7);
  assert.equal(peak, 2);
  assert.equal(f.calls.length, 7);

  peak = 0;
  const { client: d } = makeClient(f);
  await Promise.all(Array.from({ length: 10 }, () => d.agenda()));
  assert.equal(peak, 4); // default
});

test('a timeout on a write is retried with the same key; an unkeyed write is not', async () => {
  const f = fakeFetch(hang, json(201, { order_id: 'o1' }, { 'idempotent-replayed': 'true' }));
  const { client, lines } = makeClient(f, { timeoutMs: 10 });
  const order = await client.confirmOrder({ quote_id: 'q1', hold_id: 'h1' });
  assert.equal(order.$meta.replayed, true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].headers['Idempotency-Key'], f.calls[1].headers['Idempotency-Key']);
  assert.equal(lines[0].code, 'TIMEOUT');
  assert.equal(lines[0].status, 0);

  const f2 = fakeFetch(hang, json(201, {}));
  const { client: c2 } = makeClient(f2, { timeoutMs: 10 });
  await assert.rejects(c2.armFault({ hook: 'holds.create', type: 'sold_out' }), err => {
    assert.equal(err.code, 'TIMEOUT');
    assert.equal(err.outcomeUnknown, true);
    return true;
  });
  assert.equal(f2.calls.length, 1);
  assert.equal(f2.calls[0].headers['Idempotency-Key'], undefined);
});

test('the API key never reaches onCall lines or errors', async () => {
  const f = fakeFetch(json(401, errorBody('UNAUTHENTICATED')));
  const { client, lines } = makeClient(f);
  const err = await client.me().catch(e => e);
  assert.equal(err.code, 'UNAUTHENTICATED');
  assert.equal(f.calls.length, 1);
  const dump = JSON.stringify(lines) + JSON.stringify(err) + JSON.stringify(Object.entries(err)) + err.stack;
  assert.ok(!dump.includes(KEY));
  assert.deepEqual(Object.keys(lines[0]).sort(), ['attempt', 'code', 'idempotencyKey', 'method', 'ms', 'path', 'replayed', 'requestId', 'status']);
});

test('event pump de-duplicates by event_id and persists the cursor', async () => {
  const pages = {
    '': { data: [{ event_id: 'e1', sequence: 1 }, { event_id: 'e2', sequence: 2 }], next_cursor: 'c2', has_more: true, poll_after_ms: 1500 },
    c2: { data: [{ event_id: 'e2', sequence: 2 }, { event_id: 'e4', sequence: 4 }, { event_id: 'e3', sequence: 3 }], next_cursor: 'c3', has_more: false, poll_after_ms: 1500 },
    c3: { data: [{ event_id: 'e4', sequence: 4 }, { event_id: 'e5', sequence: 5 }], next_cursor: 'c4', has_more: false, poll_after_ms: 1000 },
  };
  const f = fakeFetch(url => json(200, pages[new URL(url).searchParams.get('after') || '']));
  const { client } = makeClient(f);
  let stored = null;
  const saves = [];
  const handled = [];
  const pump = createEventPump({ client, load: async () => stored, save: async c => { stored = c; saves.push(c); }, handle: async e => handled.push(e.event_id) });
  const r1 = await pump.once();
  assert.deepEqual(handled, ['e1', 'e2', 'e4', 'e3']);
  assert.equal(r1.duplicates, 1);
  assert.equal(r1.pollAfterMs, 1500);
  assert.equal(stored, 'c3');
  const r2 = await pump.once();
  assert.deepEqual(handled, ['e1', 'e2', 'e4', 'e3', 'e5']);
  assert.equal(r2.duplicates, 1);
  assert.deepEqual(saves, ['c2', 'c3', 'c4']);
  assert.deepEqual(f.calls.map(c => new URL(c.url).searchParams.get('after')), [null, 'c2', 'c3']);

  // A new pump resumes from the persisted cursor.
  const pump2 = createEventPump({ client, load: async () => stored, save: async () => {}, handle: async () => {} });
  await pump2.once();
  assert.equal(new URL(f.calls.at(-1).url).searchParams.get('after'), 'c4');
});

test('event pump does not advance past a failed handler and retries it next time', async () => {
  const page = { data: [{ event_id: 'a' }, { event_id: 'b' }], next_cursor: 'n1', has_more: false };
  const f = fakeFetch(json(200, page));
  const { client } = makeClient(f);
  const saves = [];
  const handled = [];
  let fail = true;
  const pump = createEventPump({ client, save: async c => saves.push(c), handle: async e => {
    if (e.event_id === 'b' && fail) { fail = false; throw new Error('boom'); }
    handled.push(e.event_id);
  } });
  await assert.rejects(pump.once(), /boom/);
  assert.deepEqual(saves, []);
  assert.equal(pump.cursor(), null);
  await pump.once();
  assert.deepEqual(handled, ['a', 'b']);
  assert.deepEqual(saves, ['n1']);
});

test('event pump start/stop honours poll_after_ms', async () => {
  const f = fakeFetch(json(200, { data: [{ event_id: 'x' }], next_cursor: 'k', has_more: false, poll_after_ms: 750 }));
  const { client } = makeClient(f);
  const waits = [];
  let pump;
  pump = createEventPump({ client, handle: async () => {}, sleep: async ms => { waits.push(ms); if (waits.length === 3) pump.stop(); } });
  await pump.start();
  assert.deepEqual(waits, [750, 750, 750]);
  assert.equal(pump.isRunning(), false);
  assert.equal(f.calls.length, 3);
});

// Live, 29.11, 1,000-lead run, 14 conversations at a time: eight conversations ended with "Rate limit exceeded (600
// requests/minute). Retry after 1s." after four tries. The watcher's client now starts at most a set number of requests
// a minute, and a 429 (refused at the door, so safe to repeat) is tried again as long as the server asks, with a little
// random extra so calls refused together do not return together.
test('pacing: no more than maxPerMinute requests start within a minute; the one over the limit waits for its turn', async () => {
  let t = 1000000;
  const sleeps = [];
  const client = createGcClient({ baseUrl: 'https://x.test/api/v1', apiKey: 'k', now: () => t, sleep: async ms => { sleeps.push(ms); t += ms; }, maxPerMinute: 5,
    fetchImpl: async () => { t += 10; return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }); } });
  for (let i = 0; i < 5; i++) await client.request('GET', '/tickets');
  assert.deepEqual(sleeps, [], 'the first five start at once');
  await client.request('GET', '/tickets');
  assert.equal(sleeps.length, 1, 'the sixth waited');
  assert.ok(sleeps[0] > 59000 && sleeps[0] <= 60000, `it waited until the first one left the minute (${sleeps[0]} ms)`);
  const p = client.pacing();
  assert.equal(p.waits, 1);
  assert.equal(p.max_per_minute, 5);
});

test('429: with rateLimitAttempts a refused call waits as long as Retry-After says (plus jitter) and is tried again, beyond maxAttempts', async () => {
  const sleeps = [];
  let n = 0;
  const client = createGcClient({ baseUrl: 'https://x.test/api/v1', apiKey: 'k', sleep: async ms => { sleeps.push(ms); }, random: () => 0.5, maxAttempts: 2, rateLimitAttempts: 6, rateLimitJitterMs: 400,
    fetchImpl: async () => (++n <= 4
      ? new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded (600 requests/minute). Retry after 1s.', retryable: true } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } })
      : new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })) });
  const out = await client.request('POST', '/messages', { body: { a: 1 }, idempotencyKey: 'k1' });
  assert.ok(out);
  assert.equal(n, 5, 'four refusals, then the call went through');
  assert.deepEqual(sleeps, [1200, 1200, 1200, 1200], 'Retry-After 1 s plus half of the 400 ms jitter');
  assert.equal(client.pacing().rate_limited, 4);
});

test('429: without rateLimitAttempts the old limit of maxAttempts stands (offline tools are unchanged)', async () => {
  let n = 0;
  const client = createGcClient({ baseUrl: 'https://x.test/api/v1', apiKey: 'k', sleep: async () => {}, random: () => 0.5, maxAttempts: 2,
    fetchImpl: async () => { n++; return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'slow down', retryable: true } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } }); } });
  await assert.rejects(client.request('GET', '/tickets'), { status: 429 });
  assert.equal(n, 2);
});
