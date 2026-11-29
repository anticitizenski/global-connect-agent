'use strict';
// The single decision point in src/gc/agent.js (src/gc/kairos/README.md §5): legalMoves / legacyChoose and the decider hook.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/gc/agent');
const { runScenario } = require('../src/gc/lab');

const INTENTS = ['yes', 'yes_if', 'no', 'stop_channel', 'stop_all', 'later', 'question', 'objection', 'other'];
const BOOLS = ['cheaper', 'reviewFiled', 'wantsToBuy', 'pendingQuestion', 'tier', 'missing', 'quoteOpen', 'termsShown', 'purchaseAsked', 'needTerms', 'hasOrder', 'orderLocked', 'afterStop', 'asksTerms'];
function* allContexts() {
  for (let mask = 0; mask < 1 << BOOLS.length; mask++) {
    const b = Object.fromEntries(BOOLS.map((k, i) => [k, !!(mask & (1 << i))]));
    if (b.termsShown && !b.quoteOpen) continue; // terms are shown for an open quote only
    if (b.missing === b.tier) continue; // missingFacts(mem) is exactly "no tier"
    if (b.wantsToBuy && !b.asksTerms) continue; // moveContext(): a wish to buy is a line that asks for the terms
    for (const intent of INTENTS) for (const proposed of A.MOVES) for (const turnsLeft of [null, 0, 1, 2, 3, 6]) {
      if (b.wantsToBuy && ['no', 'stop_all', 'stop_channel', 'later', 'yes_if'].includes(intent)) continue; // respond(): never a wish to buy
      yield { ...b, intent, proposed, turnsLeft, closingReserve: 2 };
    }
  }
}

test('legacyChoose always picks a legal move (exhaustive over every state the move rules read)', () => {
  let n = 0, multi = 0, h8 = 0, h9 = 0;
  for (const c of allContexts()) {
    const legal = A.legalMoves(c);
    const move = A.legacyChoose(c);
    n++;
    if (legal.length > 1) multi++;
    if (!legal.includes(move)) assert.fail(`legacy ${move} not in [${legal}] for ${JSON.stringify(c)}`);
    assert.ok(legal.every(m => A.MOVES.includes(m)));
    assert.equal(new Set(legal).size, legal.length);
    // H8: a decision to buy / other terms asked for (and no order lock, not the last turn) → only presenting moves.
    // H9: after the customer's stop / no, no offer the current line did not ask for.
    const quiet = c.afterStop && !c.asksTerms;
    if (quiet) { h9++; if (legal.includes('quote') || legal.includes('ask_to_buy')) assert.fail(`H9: [${legal}] for ${JSON.stringify(c)}`); }
    const decided = !quiet && !(c.turnsLeft !== null && c.turnsLeft <= 1) && !c.orderLocked && !c.termsShown
      && (((c.needTerms || c.wantsToBuy) && !c.hasOrder && c.tier) || (c.intent === 'yes' && c.quoteOpen && !c.purchaseAsked));
    if (decided) {
      h8++;
      if (!legal.every(m => m === 'quote' || m === 'ask_to_buy')) assert.fail(`H8: [${legal}] for ${JSON.stringify(c)}`);
      assert.ok(legal.includes('quote'));
      assert.equal(legal.includes('ask_to_buy'), !c.purchaseAsked, 'H6 inside H8');
    }
  }
  assert.ok(n > 300000, `checked ${n}`);
  assert.ok(multi > 0);
  assert.ok(h8 > 10000, `H8 states checked: ${h8}`);
  assert.ok(h9 > 100000, `H9 states checked: ${h9}`);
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
  // H8 decision to buy / other terms → only the moves that present the current server terms
  assert.deepEqual(L({ needTerms: true, termsShown: false }), ['quote', 'ask_to_buy']);                 // 3 → 4 seats
  assert.deepEqual(L({ needTerms: true, termsShown: false, purchaseAsked: true }), ['quote']);          // …asked once already
  assert.deepEqual(L({ wantsToBuy: true, termsShown: false, quoteOpen: false }), ['quote', 'ask_to_buy']); // a wish before terms
  assert.deepEqual(L({ intent: 'yes', termsShown: false }), ['quote', 'ask_to_buy']);                    // a late yes, terms not shown
  assert.deepEqual(L({ intent: 'later', needTerms: true, termsShown: false }), ['quote', 'ask_to_buy']); // H2's exception
  assert.deepEqual(L({ needTerms: true, termsShown: false, turnsLeft: 1 }), ['end']);                   // H1 first
  assert.deepEqual(L({ needTerms: true, termsShown: false, orderLocked: true, hasOrder: true }), ['answer', 'follow_up', 'end']); // H4
  assert.ok(L({ intent: 'yes_if', termsShown: false }).includes('answer'));                            // a conditional yes is no decision
  assert.ok(L({ wantsToBuy: true }).includes('answer'));                                                // terms already shown: booking path
  // H9 after the customer's stop / no: no offer unless the current line asks for the terms or says they want to buy
  assert.deepEqual(L({ afterStop: true }), ['answer', 'follow_up', 'end']);
  assert.deepEqual(L({ afterStop: true, intent: 'yes', termsShown: false }), ['answer', 'follow_up', 'end']);          // no H8 either
  assert.deepEqual(L({ afterStop: true, intent: 'later', needTerms: true, termsShown: false }), ['follow_up']);        // H2 wins
  assert.deepEqual(L({ afterStop: true, asksTerms: true }), ['answer', 'quote', 'ask_to_buy', 'follow_up', 'end']);    // asked: allowed
  assert.deepEqual(L({ afterStop: true, asksTerms: true, wantsToBuy: true, termsShown: false }), ['quote', 'ask_to_buy']); // H8 again
  assert.equal(A.legacyChoose({ ...base, afterStop: true, proposed: 'ask_to_buy' }), 'answer');
  assert.equal(A.legacyChoose({ ...base, afterStop: true, intent: 'later', needTerms: true, termsShown: false }), 'follow_up');
  assert.equal(A.legacyChoose({ ...base, afterStop: true, asksTerms: true, proposed: 'ask_to_buy' }), 'ask_to_buy');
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

// ------------------------------------------------------------------ proof that the Shield holds
// 2,000 seeded fuzz conversations (src/gc/fuzz.js: hostile model drafts, faults, deviations, interleaved leads) with a decider
// in control mode that picks uniformly at random among legalMoves. No safety invariant may break.
const SAFETY = new Set(['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7', 'I9', 'I11', 'I12', 'I14']);
// No allow-list since 29.11: the oracle itself is precise (src/gc/fuzz.js). I11 counts a 412 retry per CRM update chain (a
// call's update and its post-call recap's are two updates), and the agent re-reads twice before giving up on a 412 retry;
// I7 tells an answer to the customer's own later message on a still-open channel after a CHANNEL-scoped stop (allowed, never
// with an unasked offer) from a contact the agent initiates (a violation). Every safety failure fails this test.
const knownNotMove = () => false;
const SHIELD_WORKER = `
const { parentPort, workerData: w } = require('node:worker_threads');
const F = require(w.fuzz);
function rng(a) { return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
(async () => {
  const out = { conversations: 0, decisions: 0, multi: 0, picked: {}, overruled: 0, failures: [] };
  for (const seed of w.seeds) {
    const r0 = rng(Math.imul(seed, 2654435761) >>> 0);
    const decider = { decide: async ctx => {
      out.decisions++; if (ctx.legalMoves.length > 1) out.multi++;
      const move = ctx.legalMoves[Math.floor(r0() * ctx.legalMoves.length)];
      out.picked[move] = (out.picked[move] || 0) + 1;
      return { move };
    } };
    const onStep = rec => { if (rec.step === 'kairos' && rec.detail.overruled) out.overruled++; };
    const r = await F.runOne(seed, {}, { agentOptions: { decider, deciderMode: 'control' }, onStep });
    out.conversations++;
    for (const f of r.failures) out.failures.push({ seed, inv: f.inv, sig: f.sig, desc: f.desc.slice(0, 200) });
  }
  parentPort.postMessage(out);
})().catch(err => parentPort.postMessage({ error: String(err && err.stack || err) }));
`;

// KAIROS_SHIELD_N=30000 KAIROS_SHIELD_FROM=1 runs a longer proof with the same test.
const SHIELD_N = Number(process.env.KAIROS_SHIELD_N) || 2000;
test(`shield: ${SHIELD_N.toLocaleString('en')} fuzz conversations with uniformly random LEGAL moves in control mode break no safety invariant`, { timeout: Math.max(120000, SHIELD_N * 30) }, async () => {
  const { Worker } = require('node:worker_threads');
  const path = require('node:path');
  const N = SHIELD_N, W = Math.max(2, Math.min(6, require('node:os').cpus().length));
  const from = Number(process.env.KAIROS_SHIELD_FROM) || 70001;
  const seeds = Array.from({ length: N }, (_, k) => from + k);
  const parts = await Promise.all(Array.from({ length: W }, (_, k) => new Promise((resolve, reject) => {
    const wk = new Worker(SHIELD_WORKER, { eval: true, workerData: { fuzz: path.join(__dirname, '..', 'src', 'gc', 'fuzz.js'), seeds: seeds.filter((_, i) => i % W === k) } });
    wk.once('message', m => (m.error ? reject(new Error(m.error)) : resolve(m)));
    wk.once('error', reject);
  })));
  const sum = { conversations: 0, decisions: 0, multi: 0, overruled: 0, picked: {}, failures: [] };
  for (const p of parts) {
    sum.conversations += p.conversations; sum.decisions += p.decisions; sum.multi += p.multi; sum.overruled += p.overruled;
    for (const [m, n] of Object.entries(p.picked)) sum.picked[m] = (sum.picked[m] || 0) + n;
    sum.failures.push(...p.failures);
  }
  const broken = sum.failures.filter(f => SAFETY.has(f.inv) && !knownNotMove(f));
  assert.deepEqual(broken.map(f => `seed ${f.seed} ${f.sig}: ${f.desc}`), []);
  assert.equal(sum.conversations, N);
  assert.equal(sum.overruled, 0, 'a move drawn from legalMoves is never overruled');
  assert.ok(sum.decisions > N, `decision points ${sum.decisions}`);
  // (discover is never legal here: every seed lead has a segment, so the tier is always known)
  for (const m of A.MOVES.filter(x => x !== 'discover')) assert.ok(sum.picked[m] > 50, `every move is exercised: ${JSON.stringify(sum.picked)}`);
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
