'use strict';
// Fuzz seeds that found I10 missed_question: a repeated request got its substantive answer swapped for a filler line.
const test = require('node:test');
const assert = require('node:assert');
const F = require('../src/gc/fuzz.js');

for (const [seed, what] of [[9007473, 'a request repeated on WhatsApp keeps its answer'], [9004909, 'a quote request after the pass sold out is answered']]) {
  test(`seed ${seed}: ${what}`, async () => {
    const r = await F.runOne(seed);
    const i10 = (r.failures || []).filter(f => f.inv === 'I10');
    assert.deepStrictEqual(i10, []);
    assert.deepStrictEqual((r.failures || []).filter(f => /^I[1-9]$/.test(f.inv)), []);
  });
}
