'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApiClient, API_PATHS } = require('../src/api');

test('all adapter paths centralized; every write has an idempotency key and authentication', async () => {
  const seen = [];
  const api = createApiClient({ baseUrl: 'https://synthetic.invalid', apiKey: 'test', fetchImpl: async (url, options) => {
    seen.push({ url: new URL(url), ...options }); return new Response('{"ok":true}', { status: 200 });
  } });
  for (const name of ['simulate', 'sendMessage', 'quote', 'confirmOrder', 'upsertLead']) {
    await api[name]({ lead_id: 'L1' }, { idempotencyKey: `test-${name}` });
    const req = seen.at(-1); assert.equal(req.url.pathname, API_PATHS[name]); assert.equal(req.method, 'POST');
    assert.equal(req.headers['Idempotency-Key'], `test-${name}`); assert.equal(req.headers.authorization, 'Bearer test');
    assert.deepEqual(JSON.parse(req.body), { lead_id: 'L1' });
  }
  await api.upsertLead({ id: 'L2' }); assert.ok(seen.at(-1).headers['Idempotency-Key']);
  await api.events('E 1/+'); assert.equal(seen.at(-1).url.searchParams.get('since'), 'E 1/+');
  assert.equal(seen.at(-1).method, 'GET');
  await api.policies(); assert.equal(seen.at(-1).url.pathname, '/policies');
  const changed = createApiClient({ baseUrl: 'https://synthetic.invalid/v2', paths: { quote: '/new-quotes' }, fetchImpl: async (url) => {
    assert.equal(url, 'https://synthetic.invalid/v2/new-quotes'); return new Response('{}');
  } });
  await changed.quote({});
});

test('HTTP errors retain status and same key; writes are never blindly retried', async () => {
  let calls = 0;
  const api = createApiClient({ baseUrl: 'https://synthetic.invalid', fetchImpl: async () => { calls++; return new Response('{"error":"opted out"}', { status: 403 }); } });
  await assert.rejects(api.sendMessage({}, { idempotencyKey: 'K1' }), error => error.status === 403 && error.idempotencyKey === 'K1');
  assert.equal(calls, 1);
  const nonJson = createApiClient({ baseUrl: 'https://synthetic.invalid', fetchImpl: async () => new Response('Forbidden', { status: 403 }) });
  await assert.rejects(nonJson.sendMessage({}), error => error.status === 403);
  const slow = createApiClient({ baseUrl: 'https://synthetic.invalid', timeoutMs: 5, fetchImpl: async () => new Promise(() => {}) });
  await assert.rejects(slow.quote({}, { idempotencyKey: 'K2' }), error => error.name === 'TimeoutError' && error.idempotencyKey === 'K2');
});
