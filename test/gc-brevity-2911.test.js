'use strict';
// Live 29.11: thirteen customers asked for brevity; asked twice, the agent repeated its own limited_time line with
// "Kısaca: " in front, and two then said "sorumu kaçırdınız" and left. Asked again, the answer is one short new sentence.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, C } = require('../src/gc/lab');

const silent = { async complete() { throw Object.assign(new Error('model timed out'), { code: 'LLM_TIMEOUT' }); } };
const Q1 = 'Çok vaktim yok, kısa tutabilir miyiz?';
const Q2 = 'Daha kısa ve öz anlatabilir misiniz? Vaktim çok az.';

test('brevity asked twice: the second reply is new, not the first with a prefix, and under 30 words', async () => {
  const r = await runScenario({ name: 'brevity twice', lead: 'lead_014', llm: silent, customer: { voice: ['Evet, buyrun.', Q1, Q2, C.bye()] } });
  const after = q => { const i = r.transcript.findIndex(t => t.who === 'customer' && t.text === q); return r.transcript.slice(i + 1).find(t => t.who === 'agent')?.text || ''; };
  const first = after(Q1), second = after(Q2);
  assert.ok(first && second, `${first} | ${second}`);
  assert.notEqual(second, first);
  assert.ok(!second.endsWith(first), `prefixed repeat: ${second}`);
  assert.ok(second.split(/\s+/).filter(Boolean).length < 30, second);
  console.log(`# first: ${first}\n# second: ${second}`);
});
