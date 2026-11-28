'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLLM } = require('../src/llm');
const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false };
const req = { system: 'System', messages: [{ role: 'user', content: 'Hi' }], schema, schemaName: 'test_reply' };
const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });

test('fake scripts/functions record requests and reject missing required keys', async () => {
  const llm = createLLM({ provider: 'fake', responses: [{ answer: 'yes' }, r => ({ answer: r.messages[0].content }), {}] });
  assert.deepEqual(await llm.complete(req), { answer: 'yes' });
  assert.equal((await llm.complete(req)).answer, 'Hi');
  await assert.rejects(llm.complete(req), /required key/);
  assert.equal(llm.requests.length, 3);
  await assert.rejects(llm.complete(req), /exhausted/);
  assert.equal((await createLLM({ provider: 'fake', responses: () => ({ answer: 'ok' }) }).complete(req)).answer, 'ok');
});

for (const provider of ['openai', 'anthropic']) test(`${provider} request shape, cheap model, and response extraction`, async () => {
  let sent;
  const llm = createLLM({ provider, apiKey: 'test', model: 'main', cheapModel: 'cheap', fetchImpl: async (url, options) => {
    sent = { url, ...options, body: JSON.parse(options.body) };
    return response(provider === 'openai'
      ? { output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"ok"}' }] }] }
      : { content: [{ type: 'text', text: '{"answer":"ok"}' }] });
  } });
  assert.deepEqual(await llm.complete({ ...req, cheap: true }), { answer: 'ok' });
  assert.equal(sent.body.model, 'cheap');
  assert.equal(sent.method, 'POST');
  assert.ok(sent.signal instanceof AbortSignal);
  if (provider === 'openai') {
    assert.match(sent.url, /\/v1\/responses$/);
    assert.equal(sent.headers.authorization, 'Bearer test');
    assert.deepEqual(sent.body.input, req.messages);
    assert.equal(sent.body.instructions, 'System');
    assert.deepEqual(sent.body.text.format, { type: 'json_schema', name: 'test_reply', strict: true, schema });
  } else {
    assert.equal(sent.headers['x-api-key'], 'test');
    assert.equal(sent.headers['anthropic-version'], '2023-06-01');
    assert.deepEqual(sent.body.output_config.format, { type: 'json_schema', schema });
    assert.deepEqual(sent.body.messages, req.messages);
  }
});

test('retry only 429/5xx twice, with backoff; no 403 retry', async () => {
  let calls = 0; const delays = [];
  const llm = createLLM({ provider: 'openai', apiKey: 'test', sleep: async ms => delays.push(ms), fetchImpl: async () => {
    calls++; return calls < 3 ? response({}, calls === 1 ? 429 : 503) : response({ output_text: '{"answer":"ok"}' });
  } });
  assert.equal((await llm.complete(req)).answer, 'ok');
  assert.deepEqual(delays, [250, 500]);
  calls = 0;
  const denied = createLLM({ provider: 'openai', apiKey: 'test', fetchImpl: async () => { calls++; return response({}, 403); } });
  await assert.rejects(denied.complete(req), /403/); assert.equal(calls, 1);
  calls = 0;
  const down = createLLM({ provider: 'openai', apiKey: 'test', sleep: async () => {}, fetchImpl: async () => { calls++; return response({}, 500); } });
  await assert.rejects(down.complete(req), /500/); assert.equal(calls, 3);
});

test('timeout includes body consumption; malformed/partial output fails closed', async () => {
  const slow = createLLM({ provider: 'openai', apiKey: 'test', timeoutMs: 5, fetchImpl: async () => new Promise(() => {}) });
  await assert.rejects(slow.complete(req), { name: 'TimeoutError' });
  for (const body of [{ output_text: '{}' }, { output_text: 'not json' }, { status: 'incomplete', output_text: '{"answer":"x"}' }]) {
    await assert.rejects(createLLM({ provider: 'openai', apiKey: 'test', fetchImpl: async () => response(body) }).complete(req));
  }
});
