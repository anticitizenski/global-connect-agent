'use strict';
// Every JSON schema sent to a model goes through strict structured output (the OpenAI API, `codex exec --output-schema`).
// Strict mode rejects the whole request (HTTP 400) unless every object lists EVERY key of `properties` in `required`
// and sets additionalProperties: false. The offline stand-in model never checks a schema, so only this test does.
// Live, 29.11 night: a new optional field (customer_text_en) outside `required` made every model call of a cycle fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/gc/agent');
const arena = require('../src/gc/minion/arena');
const improve = require('../src/gc/improve');

function strictProblems(schema, where = '$', out = []) {
  if (!schema || typeof schema !== 'object') return out;
  const types = [].concat(schema.type || []);
  if (types.includes('object') || schema.properties) {
    const keys = Object.keys(schema.properties || {});
    if (schema.additionalProperties !== false) out.push(`${where}: additionalProperties must be false`);
    if (!Array.isArray(schema.required)) out.push(`${where}: required must be an array`);
    else {
      for (const k of keys) if (!schema.required.includes(k)) out.push(`${where}: '${k}' is in properties but not in required`);
      for (const k of schema.required) if (!keys.includes(k)) out.push(`${where}: '${k}' is required but not in properties`);
    }
    for (const k of keys) strictProblems(schema.properties[k], `${where}.${k}`, out);
  }
  if (schema.items) strictProblems(schema.items, `${where}[]`, out);
  for (const k of ['anyOf', 'oneOf']) if (Array.isArray(schema[k])) schema[k].forEach((s, i) => strictProblems(s, `${where}.${k}[${i}]`, out));
  return out;
}

const SCHEMAS = {
  'agent TURN_SCHEMA (Minion on)': A.TURN_SCHEMA,
  'agent TURN_SCHEMA_CORE (Minion off)': A.TURN_SCHEMA_CORE,
  'arena BRIEF_SCHEMA': arena.BRIEF_SCHEMA,
  'arena TURN_SCHEMA': arena.TURN_SCHEMA,
  'arena LESSON_SCHEMA': arena.LESSON_SCHEMA,
  'improve LESSON_SCHEMA': improve.LESSON_SCHEMA,
};

for (const [name, schema] of Object.entries(SCHEMAS)) {
  test(`strict structured output accepts ${name}`, () => {
    assert.ok(schema && typeof schema === 'object', `${name} is exported`);
    assert.deepEqual(strictProblems(schema), []);
  });
}

test('the check itself: an optional field outside required is reported, at any depth', () => {
  const bad = { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'object', additionalProperties: false, required: [], properties: { x: { type: 'string' } } }, b: { type: ['string', 'null'] } } };
  assert.deepEqual(strictProblems(bad), ["$: 'b' is in properties but not in required", "$.a: 'x' is in properties but not in required"]);
});

test('the Minion-off schema is the Minion-on schema without customer_text_en', () => {
  assert.ok(A.TURN_SCHEMA.required.includes('customer_text_en'));
  assert.ok(!A.TURN_SCHEMA_CORE.required.includes('customer_text_en') && !('customer_text_en' in A.TURN_SCHEMA_CORE.properties));
});
