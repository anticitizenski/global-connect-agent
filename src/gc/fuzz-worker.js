'use strict';
// Child process of src/gc/fuzz.js: runs seed ranges sent by the parent and reports a summary per chunk.
const { runOne, emptySummary, addResult, warmUp } = require('./fuzz');

process.on('message', async m => {
  if (m.type === 'stop') { process.disconnect(); return; }
  const sum = emptySummary();
  const seeds = m.type === 'seeds' ? m.list : Array.from({ length: m.n }, (_, k) => (m.from + k) >>> 0);
  for (const seed of seeds) {
    let r;
    try { r = await runOne(seed, m.cfg || {}); }
    catch (err) { r = { seed, scenario: 'harness', failures: [{ inv: 'HARNESS', sig: 'HARNESS:error', desc: String(err && err.stack || err).slice(0, 400) }], decisions: [], stats: { requests: 0, orders: 0, voice: 0, messages: 0 } }; }
    addResult(sum, r);
  }
  process.send({ type: 'done', summary: sum });
});
warmUp().then(() => process.send({ type: 'ready' }));
