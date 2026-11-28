'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sellerTurn, blankCard, CARD_SCHEMA, buildPrompt } = require('../src/seller');
const { createLLM, validate } = require('../src/llm');
const base = () => ({ card: blankCard(), history: [], playbook: 'Listen carefully.', channel: 'call', mode: 'call', day: 1, days_left: 20, quotes: [], threshold: 70 });
const turn = patch => ({ reply_text_en: 'What stage is your company at?', last_customer_text_en: '', reply_text: 'Şirketiniz hangi aşamada?', client_intent: 'unknown', intent_detail: {}, readiness_0_100: 80,
  card_patch: {}, ask_to_buy: false, request_quote: null, next_action: { type: 'call', in_days: 1, channel: 'call' }, ...patch });
const fake = response => createLLM({ provider: 'fake', responses: [response] });

test('complete Card schema and one call with block prompt, last ten messages, summary and playbook', async () => {
  validate(blankCard(), CARD_SCHEMA);
  const ctx = { ...base(), summary: 'Earlier context', history: Array.from({ length: 12 }, (_, i) => ({ day: i, dir: 'in', channel: 'call', text: `history-${i}` })) };
  const llm = fake(turn()); const out = await sellerTurn(ctx, llm);
  assert.equal(out.reply_text, 'Şirketiniz hangi aşamada?'); assert.equal(llm.requests.length, 1);
  const prompt = llm.requests[0].system;
  assert.match(prompt, /Global Connect/); assert.match(prompt, /Earlier context/); assert.match(prompt, /Listen carefully/);
  assert.doesNotMatch(prompt, /history-0"/); assert.match(prompt, /history-11/);
  assert.match(prompt, /What is the budget/); assert.match(prompt, /WhatsApp or email/);
  assert.doesNotMatch(buildPrompt({ ...ctx, persona: { hidden: { secret: 'NEVER_SHOW' } } }), /NEVER_SHOW/);
});

test('ask_to_buy is threshold gated and at most once, even when the model hides the flag', async () => {
  const offer = turn({ reply_text: 'Would you like to buy?', ask_to_buy: true });
  assert.equal((await sellerTurn(base(), fake(offer))).ask_to_buy, true);
  const tooLow = await sellerTurn({ ...base(), threshold: 81 }, fake(offer));
  assert.equal(tooLow.ask_to_buy, false); assert.equal(tooLow.reply_text, '');
  const second = await sellerTurn({ ...base(), history: [{ dir: 'out', text: offer.reply_text, meta: { ask_to_buy: true } }] }, fake(offer));
  assert.equal(second.ask_to_buy, false); assert.equal(second.reply_text, '');
  const hidden = await sellerTurn({ ...base(), asked_to_buy: true }, fake({ ...offer, ask_to_buy: false }));
  assert.equal(hidden.reply_text, '');
});

test('all active stop valves suppress reply and avoid any LLM action', async () => {
  for (const extra of [{ stage: 'lost' }, { stage: 'ordered' }, { paused_until_day: 3 }, { opted_out: true },
    { history: [{ dir: 'in', channel: 'call', text: 'yazmayın', day: 1 }] }, { history: [{ dir: 'in', text: 'hayır', day: 1 }] }]) {
    const llm = fake(turn()); const out = await sellerTurn({ ...base(), ...extra }, llm);
    assert.equal(out.reply_text, ''); assert.equal(out.ask_to_buy, false); assert.equal(llm.requests.length, 0);
  }
  const llm = fake(turn({ client_intent: 'later_days', intent_detail: { days: 4 } }));
  const out = await sellerTurn(base(), llm); assert.equal(out.reply_text, ''); assert.equal(out.next_action.in_days, 4);
});

test('guarantee question cannot produce a promise and is not mistaken for yes', async () => {
  const ctx = { ...base(), history: [{ dir: 'in', text: 'Do you guarantee an investor?', day: 1, channel: 'call' }] };
  const out = await sellerTurn(ctx, fake(turn({ reply_text: 'We guarantee investor meetings.', client_intent: 'yes' })));
  assert.equal(out.reply_text, ''); assert.equal(out.client_intent, 'question');
  const implied = await sellerTurn(ctx, fake(turn({ reply_text: 'Yes, guaranteed.' })));
  assert.equal(implied.reply_text, '');
  const safe = await sellerTurn(ctx, fake(turn({ reply_text: 'We cannot guarantee an investor. Matching is an application.' })));
  assert.match(safe.reply_text, /cannot guarantee/);
});

test('prices require markers, unknown prices request a quote, raw digits and multiple questions fail closed', async () => {
  const ctx = { ...base(), quotes: [{ id: 'Q1', price: 149, currency: 'USD' }] };
  assert.equal((await sellerTurn(ctx, fake(turn({ reply_text: 'Your price is [[PRICE:Q1]].' })))).reply_text, 'Your price is [[PRICE:Q1]].');
  for (const text of ['%15 indirim', 'The price is $99', 'The price is 149 USD', 'Can you attend 21 days?', 'Budget? Duration?']) {
    assert.equal((await sellerTurn(ctx, fake(turn({ reply_text: text })))).reply_text, '', text);
  }
  const missing = await sellerTurn(base(), fake(turn({ reply_text: 'Price [[PRICE:Q_missing]]' })));
  assert.equal(missing.request_quote.ticket, 'standard'); assert.equal(missing.reply_text, '');
  const yes = await sellerTurn({ ...base(), history: [{ dir: 'in', text: 'evet' }] }, fake(turn()));
  assert.equal(yes.client_intent, 'yes');
});
