'use strict';
// The single decision point in src/gc/agent.js (src/gc/kairos/README.md §5): legalMoves / legacyChoose and the decider hook.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/gc/agent');
const { runScenario } = require('../src/gc/lab');

const INTENTS = ['yes', 'yes_if', 'no', 'stop_channel', 'stop_all', 'later', 'question', 'objection', 'other'];
const BOOLS = ['cheaper', 'reviewFiled', 'wantsToBuy', 'pendingQuestion', 'tier', 'missing', 'quoteOpen', 'termsShown', 'purchaseAsked', 'needTerms', 'hasOrder', 'orderLocked'];
function* allContexts() {
  for (let mask = 0; mask < 1 << BOOLS.length; mask++) {
    const b = Object.fromEntries(BOOLS.map((k, i) => [k, !!(mask & (1 << i))]));
    if (b.termsShown && !b.quoteOpen) continue; // terms are shown for an open quote only
    if (b.missing === b.tier) continue; // missingFacts(mem) is exactly "no tier"
    for (const intent of INTENTS) for (const proposed of A.MOVES) for (const turnsLeft of [null, 0, 1, 2, 3, 6]) {
      if (b.wantsToBuy && ['no', 'stop_all', 'stop_channel', 'later', 'yes_if'].includes(intent)) continue; // respond(): never a wish to buy
      yield { ...b, intent, proposed, turnsLeft, closingReserve: 2 };
    }
  }
}

test('legacyChoose always picks a legal move (exhaustive over every state the move rules read)', () => {
  let n = 0, multi = 0;
  for (const c of allContexts()) {
    const legal = A.legalMoves(c);
    const move = A.legacyChoose(c);
    n++;
    if (legal.length > 1) multi++;
    if (!legal.includes(move)) assert.fail(`legacy ${move} not in [${legal}] for ${JSON.stringify(c)}`);
    assert.ok(legal.every(m => A.MOVES.includes(m)));
    assert.equal(new Set(legal).size, legal.length);
  }
  assert.ok(n > 300000, `checked ${n}`);
  assert.ok(multi > 0);
});

test('legalMoves: the hard rules', () => {
  const base = { cheaper: false, reviewFiled: false, wantsToBuy: false, pendingQuestion: false, tier: true, missing: false, quoteOpen: true, termsShown: true,
    purchaseAsked: false, needTerms: false, hasOrder: false, orderLocked: false, intent: 'question', proposed: 'answer', turnsLeft: null, closingReserve: 2 };
  const L = p => A.legalMoves({ ...base, ...p });
  assert.deepEqual(L({}), ['answer', 'quote', 'ask_to_buy', 'follow_up', 'end']);
  assert.deepEqual(L({ turnsLeft: 1 }), ['end']);                                  // H1 last turn
  assert.deepEqual(L({ turnsLeft: 0, intent: 'later' }), ['end']);
  assert.deepEqual(L({ intent: 'later' }), ['follow_up']);                          // H2 deferral
  assert.ok(L({ intent: 'later', needTerms: true, termsShown: false }).includes('ask_to_buy')); // …unless new terms are pending
  assert.deepEqual(L({ missing: true }).slice(0, 2), ['discover', 'answer']);       // H3 discovery only with a missing fact
  assert.ok(!L({}).includes('discover'));
  assert.deepEqual(L({ orderLocked: true, hasOrder: true }), ['answer', 'follow_up', 'end']); // H4 order
  assert.deepEqual(L({ quoteOpen: false, termsShown: false, tier: false, missing: true }), ['discover', 'answer', 'follow_up', 'end']); // H5
  assert.ok(L({ quoteOpen: false, termsShown: false }).includes('ask_to_buy'));    // the ask fetches its quote first
  assert.ok(!L({ purchaseAsked: true }).includes('ask_to_buy'));                   // H6 one ask per terms
  assert.ok(L({ purchaseAsked: true }).includes('quote'));
  assert.deepEqual(L({ pendingQuestion: true }), ['answer', 'quote', 'ask_to_buy']); // H7 question before closing
});

test('legacyChoose: today\'s preferences', () => {
  const base = { cheaper: false, reviewFiled: false, wantsToBuy: false, pendingQuestion: false, tier: true, missing: false, quoteOpen: false, termsShown: false,
    purchaseAsked: false, needTerms: false, hasOrder: false, orderLocked: false, intent: 'question', proposed: 'answer', turnsLeft: null, closingReserve: 2 };
  const C = p => A.legacyChoose({ ...base, ...p });
  assert.equal(C({}), 'answer');
  assert.equal(C({ cheaper: true }), 'quote');
  assert.equal(C({ proposed: 'discover' }), 'answer');
  assert.equal(C({ proposed: 'ask_to_buy' }), 'quote');                            // no quote yet: get one first
  assert.equal(C({ wantsToBuy: true }), 'ask_to_buy');
  assert.equal(C({ wantsToBuy: true, purchaseAsked: true }), 'quote');
  assert.equal(C({ intent: 'yes', quoteOpen: true }), 'ask_to_buy');                // a yes before the terms were shown
  assert.equal(C({ proposed: 'end', pendingQuestion: true }), 'answer');
  assert.equal(C({ turnsLeft: 2 }), 'quote');                                       // closing reserve
  assert.equal(C({ turnsLeft: 2, quoteOpen: true, termsShown: true }), 'ask_to_buy');
  assert.equal(C({ turnsLeft: 1, proposed: 'ask_to_buy' }), 'end');
  assert.equal(C({ proposed: 'quote', orderLocked: true, hasOrder: true }), 'answer');
  assert.equal(C({ proposed: 'ask_to_buy', tier: false, missing: true }), 'answer');  // nothing to quote: renders as an answer
  assert.equal(A.legacyTrace({ ...base, proposed: 'end' }).modelEnded, true);
  assert.equal(A.legacyTrace({ ...base, proposed: 'answer', turnsLeft: 1 }).modelEnded, false);
});

// ------------------------------------------------------------------ the hook, on the lab
const SCN = { name: 'kairos hook', lead: 'lead_014' };
const say = r => r.transcript.map(t => `${t.who}:${t.channel}:${t.text}`);
const steps = (r, name) => r.steps.filter(s => s.step === name);
function recorder(fn) {
  const calls = [];
  return { calls, decide: async ctx => { calls.push(ctx); return fn(ctx); } };
}

test('off (default): no decider is consulted; step decision logs the final move with the legacy move and the legal set', async () => {
  const d = recorder(ctx => ({ move: ctx.legacyMove }));
  const r = await runScenario({ ...SCN, agent: { options: { decider: d } } });
  assert.equal(d.calls.length, 0);
  assert.equal(steps(r, 'kairos').length, 0);
  const dec = steps(r, 'decision');
  assert.ok(dec.length >= 2);
  for (const s of dec) {
    if (s.detail.move === null) { assert.ok(s.detail.exit); continue; }
    assert.equal(s.detail.move === s.detail.legacy_move || s.detail.move === 'answer', true); // answer: no quote could be had
    assert.ok(s.detail.legal_moves.includes(s.detail.legacy_move));
    assert.ok('model_move' in s.detail);
  }
  assert.ok(dec.some(s => s.detail.exit === 'book'), 'the yes to the presented terms is the booking exit');
});

test('shadow: the decider sees the README §5 context, every call is logged, behaviour is unchanged', async () => {
  const off = await runScenario({ ...SCN });
  const d = recorder(ctx => ({ move: ctx.legalMoves[ctx.legalMoves.length - 1], readiness: { p: 0.42 }, foresight: { threshold: 0.6 } }));
  const r = await runScenario({ ...SCN, agent: { options: { decider: d, deciderMode: 'shadow' } } });
  assert.deepEqual(say(r), say(off));
  assert.ok(d.calls.length >= 1);
  const k = steps(r, 'kairos');
  assert.equal(k.length, d.calls.length);
  for (const s of k) {
    assert.equal(s.detail.mode, 'shadow');
    assert.equal(s.detail.p, 0.42); assert.equal(s.detail.threshold, 0.6);
    assert.equal(s.detail.agree, s.detail.move === s.detail.legacy_move);
  }
  const ctx = d.calls[0];
  for (const key of ['runId', 'leadId', 'channel', 'turn', 'turnsLeft', 'customerText', 'msgId', 'intent', 'legacyMove', 'legalMoves', 'features', 'quote', 'lang'])
    assert.ok(key in ctx, key);
  assert.ok(ctx.legalMoves.includes(ctx.legacyMove));
  for (const f of ['n_turn', 'turns_left', 'n_misses', 'n_objections_raised', 'n_objections_answered', 'quote_open', 'terms_presented', 'asked',
    'budget_known', 'budget_ge_price', 'ch_voice', 'ch_whatsapp', 'ch_email', 'seg_founder', 'seg_investor', 'seg_student', 'seg_operator'])
    assert.equal(typeof ctx.features[f], 'number', f);
  assert.equal(ctx.features.seg_founder, 1);
  assert.equal(ctx.features.ch_voice + ctx.features.ch_whatsapp + ctx.features.ch_email, 1);
  assert.ok(Object.isFrozen(ctx.features));
});

test('control: a legal move is used and logged as the final move; an illegal one is overruled', async () => {
  // Ask at the first moment it is legal: the terms go out on the first turn.
  const asker = recorder(ctx => ({ move: ctx.legalMoves.includes('ask_to_buy') ? 'ask_to_buy' : ctx.legacyMove }));
  const r = await runScenario({ ...SCN, agent: { options: { decider: asker, deciderMode: 'control' } } });
  const first = steps(r, 'decision').find(s => s.detail.move);
  assert.equal(first.detail.move, 'ask_to_buy');
  const firstAgent = r.transcript.find(t => t.who === 'agent');
  assert.match(firstAgent.text, /USD/, 'the terms are stated on the first agent line');
  assert.ok(steps(r, 'kairos').some(s => s.detail.move === 'ask_to_buy' && s.detail.legacy_move !== 'ask_to_buy' && !s.detail.overruled));

  const rogue = recorder(() => ({ move: 'book_now' }));
  const off = await runScenario({ ...SCN });
  const r2 = await runScenario({ ...SCN, agent: { options: { decider: rogue, deciderMode: 'control' } } });
  assert.deepEqual(say(r2), say(off));
  const k = steps(r2, 'kairos');
  assert.ok(k.length && k.every(s => s.detail.overruled === true && s.detail.mode === 'control'));
});

test('a decider that throws or is too slow never breaks a turn: kairos_error, legacy move', async () => {
  const off = await runScenario({ ...SCN });
  for (const decider of [
    { decide() { throw new Error('boom'); } },
    { decide: async () => { throw new Error('async boom'); } },
    { decide: () => new Promise(res => setTimeout(() => res({ move: 'end' }), 400)) },
    { decide: () => new Promise(() => {}) },
  ]) {
    const r = await runScenario({ ...SCN, timeoutMs: 8000, agent: { options: { decider, deciderMode: 'control', deciderTimeoutMs: 60 } } });
    assert.deepEqual(say(r), say(off));
    assert.ok(steps(r, 'kairos_error').length >= 1);
    assert.equal(steps(r, 'kairos').length, 0);
  }
  assert.equal(A.DECIDER_TIMEOUT_MS, 1500);
});

test('GC_DECIDER sets the default mode; an unknown value is off', async () => {
  const prev = process.env.GC_DECIDER;
  try {
    process.env.GC_DECIDER = 'shadow';
    const d = recorder(ctx => ({ move: ctx.legacyMove }));
    const r = await runScenario({ ...SCN, agent: { options: { decider: d } } });
    assert.ok(d.calls.length >= 1);
    assert.ok(steps(r, 'kairos').every(s => s.detail.mode === 'shadow' && s.detail.agree === true));
    process.env.GC_DECIDER = 'bogus';
    const d2 = recorder(ctx => ({ move: ctx.legacyMove }));
    await runScenario({ ...SCN, agent: { options: { decider: d2 } } });
    assert.equal(d2.calls.length, 0);
  } finally { if (prev === undefined) delete process.env.GC_DECIDER; else process.env.GC_DECIDER = prev; }
});

test('lab: runScenario({ decider, deciderMode }) passes the decider to the agent (shadow by default)', async () => {
  const d = recorder(ctx => ({ move: ctx.legacyMove, readiness: { p: 0.5 } }));
  const r = await runScenario({ ...SCN, decider: d });
  assert.ok(d.calls.length >= 1);
  assert.ok(steps(r, 'kairos').every(s => s.detail.mode === 'shadow' && s.detail.agree));
  const c = recorder(ctx => ({ move: ctx.legalMoves.includes('ask_to_buy') ? 'ask_to_buy' : ctx.legacyMove }));
  const r2 = await runScenario({ ...SCN, decider: c, deciderMode: 'control' });
  assert.ok(steps(r2, 'kairos').some(s => s.detail.mode === 'control' && s.detail.move === 'ask_to_buy' && !s.detail.agree));
});
