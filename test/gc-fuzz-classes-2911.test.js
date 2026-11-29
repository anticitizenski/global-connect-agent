'use strict';
// Fuzz classes fixed on 29.11 (20,000 seeds from 9000001): each test replays the fuzz seeds that showed the class.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/gc/fuzz');

async function sigsOf(seed) { const r = await F.runOne(seed); return r.failures.map(f => f.sig); }

test('I10 missed_question: "Can you give me 50% off?" with no quote to say is answered as a discount refusal, not "I don\'t know"', async () => {
  await F.warmUp();
  for (const seed of [9000517, 9001214, 9003608]) assert.ok(!(await sigsOf(seed)).includes('I10:missed_question_whatsapp'), `seed ${seed}`);
});

test('I13 repeat: dropping a promise never leaves a line already sent ("Thank you." twice)', async () => {
  await F.warmUp();
  for (const seed of [9001054, 9019281]) {
    const s = await sigsOf(seed);
    assert.ok(!s.some(x => x.startsWith('I13:')), `seed ${seed}: ${s.join(', ')}`);
  }
});
