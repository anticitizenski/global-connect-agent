'use strict';
// The customer engine as observed on 29.11 (docs/api/customer-engine.md, last section): the quoted total is compared with
// the persona's budget. Offline engine (src/gc/fuzz.js), the decision features at the decision point (src/gc/agent.js
// minionFeatures) and the customer model's budget state (src/gc/minion/twin-model.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/gc/fuzz');
const T = require('../src/gc/minion/twin-model');

const SEEDS = 160;
let cache = null;
async function runs() {
  if (cache) return cache;
  cache = [];
  for (let s = 1; s <= SEEDS; s++) {
    const ctxs = [];
    const decider = { async decide(ctx) { ctxs.push(ctx); return { move: ctx.legacyMove }; } };
    const r = await F.runOne(s, {}, { keepTimeline: true, agentOptions: { decider, deciderMode: 'shadow' } });
    cache.push({ seed: s, r, ctxs });
  }
  return cache;
}
const budgetOfPid = pid => F.personaFor(Number(/(\d+)$/.exec(pid)[1])).budget;

test('persona engine: a total above the budget gets the budget objection with the figure, a total within it the purchase', async () => {
  let over = 0, yes = 0;
  for (const { r } of await runs()) {
    const budgetOf = new Map(r.leads.map((id, i) => [id, budgetOfPid(r.personas[i])]));
    for (const e of r.T) {
      if (e.k !== 'cust') continue;
      const b = budgetOf.get(e.lead);
      if (e.label === 'budget') {
        over++;
        assert.ok(String(e.text).includes(`$${b}`), `budget line carries the persona's budget $${b}: ${e.text}`);
        assert.match(String(e.text), /bütçemin üzerinde|above my budget/);
      }
      if (e.label === 'yes' && e.approves) {
        yes++;
        const q = r.twin.state.quotes.get(e.approves);
        assert.ok(q && q.final_price_usd <= b + 0.005, `bought ${q && q.final_price_usd} on a budget of ${b}`);
      }
    }
  }
  assert.ok(over >= 10 && yes >= 10, JSON.stringify({ over, yes }));
});

test('persona engine: deferral only after the budget objection was said twice; e-mails carry a salutation and a signature', async () => {
  let mails = 0, defers = 0;
  for (const { r } of await runs()) {
    const personaOf = new Map(r.leads.map((id, i) => [id, F.personaFor(Number(/(\d+)$/.exec(r.personas[i])[1]))]));
    for (const e of r.T) {
      if (e.k !== 'cust' || typeof e.text !== 'string') continue;
      if (e.channel === 'email') { mails++; assert.match(e.text, /^Merhaba,\n\n[\s\S]+\n\n\p{Lu}\p{L}+$/u, e.text); }
      if (e.label === 'defer') {
        assert.match(e.text, /karar vermeyeceğim|not going to decide/);
        const p = personaOf.get(e.lead);
        const overs = r.T.filter(x => x.k === 'cust' && x.lead === e.lead && x.i < e.i && x.label === 'budget').length;
        // Either the persona-fixed ending to the first written price, or the third total above the budget.
        assert.ok(p.writtenEnding === 'defer' || (p.defersOverBudget && overs >= 2), `defer after ${overs} budget objections (${p.pid})`);
        defers++;
      }
    }
  }
  assert.ok(mails >= 5, `e-mail lines seen: ${mails}`);
  assert.ok(defers >= 1, `deferrals seen: ${defers}`);
});

test('engine switches: budgetCheck false restores the old engine (any stated total is accepted)', async () => {
  for (let s = 1; s <= 40; s++) {
    const r = await F.runOne(s, { budgetCheck: false }, { keepTimeline: true });
    assert.ok(!r.T.some(e => e.k === 'cust' && e.label === 'budget'), `seed ${s}`);
  }
});

test('decision point: budget_known / budget_ge_price flip in the same turn the cheaper pass is re-quoted', async () => {
  let flips = 0, above = 0;
  for (const { ctxs } of await runs()) {
    for (const c of ctxs) {
      if (!/bütçemin üzerinde|above my budget/.test(String(c.customerText || ''))) continue;
      assert.equal(c.features.budget_known, 1, 'the stated budget is known at the decision on that line');
      assert.equal(typeof c.budgetUsd, 'number');
      const total = c.quote && c.quote.total_usd;
      if (typeof total !== 'number') continue;
      if (total <= c.budgetUsd) { flips++; assert.equal(c.features.budget_ge_price, 1, `total ${total} fits ${c.budgetUsd}`); }
      else { above++; assert.equal(c.features.budget_ge_price, 0, `total ${total} above ${c.budgetUsd}`); }
    }
  }
  assert.ok(flips >= 1, `re-quoted within budget at the decision: ${flips}`);
  assert.ok(above >= 1, `still above budget at the decision: ${above}`);
});

test('customer model: budget state in the key, back-off for twins fitted before it, the budget objection line', () => {
  assert.equal(T.stateOf({ budget_known: 0, budget_ge_price: 0.5 }).budget, 'u');
  assert.equal(T.stateOf({ budget_known: 1, budget_ge_price: 0, quote_open: 1 }).budget, 'a');
  assert.equal(T.stateOf({ budget_known: 1, budget_ge_price: 1, quote_open: 1 }).budget, 'w');
  const u = T.stateOf({ quote_open: 1, terms_presented: 1 });
  const w = T.stateOf({ quote_open: 1, terms_presented: 1, budget_known: 1, budget_ge_price: 1 });
  assert.equal(T.keyOf(u), 'price|0|110');            // unchanged: tables keyed before the budget state keep working
  assert.equal(T.keyOf(w), 'price|0|110|w');
  for (const s of [u, w, { ...w, budget: 'a' }]) assert.deepEqual(T.parseKey(T.keyOf(s)), s);
  // An old twin (coarse keys only): the budget state backs off to its coarse cell, not to the move marginal.
  const yes = T.LABELS.map(l => (l === 'yes' ? 50 : 0));
  const old = { glob: T.LABELS.map(() => 1), moves: { quote: T.LABELS.map(() => 5) }, cells: { 'price|0|110': { quote: yes } }, trans: {} };
  assert.deepEqual(T.cellProbs(old, w, 'quote'), T.cellProbs(old, u, 'quote'));
  assert.equal(T.nextState(old, w, 'answer', 'question').budget, 'w');
  assert.match(T.lineFor(null, 'objection', 'price', 0, { state: 'a', usd: 180 }).tr, /bütçemin üzerinde; bütçem yaklaşık \$180\./);
  assert.doesNotMatch(T.lineFor(null, 'objection', 'price', 0, { state: 'w', usd: 180 }).tr, /bütçem/);
});
