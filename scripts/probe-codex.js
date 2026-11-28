#!/usr/bin/env node
'use strict';
// Manual only: CODEX_HOME_RUNTIME=/path/to/runtime-account node scripts/probe-codex.js
const { createLLM } = require('../src/llm');
const llm = createLLM({ provider: 'codex' });
(async () => {
  for (let i = 0; i < 3; i++) {
    const value = await llm.complete({ cheap: true, system: 'Return ok=true.', messages: [{ role: 'user', content: 'Synthetic connectivity probe.' }],
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } });
    console.log(`Call ${i + 1}: ${llm.stats().calls.at(-1).latencyMs.toFixed(0)} ms; ok=${value.ok}`);
  }
  console.log(JSON.stringify(llm.stats(), null, 2));
})().catch(error => { console.error(`${error.name}: ${error.message}`); process.exitCode = 1; });
