'use strict';
// One spending ledger for every paid model call made by our tools, shared across processes.
//
// Each API answer carries its token usage; we price it, append one line to a ledger file and refuse
// further paid calls once the total reaches the budget. The caller then falls back to the free route.
// The ledger counts what OUR tools spend from now on; the provider's billing page stays the source of truth.

const fs = require('node:fs');
const path = require('node:path');

// USD per 1M tokens (input, output), published list prices. An unknown model is charged at the
// highest known price so that a typo can never make spending look cheaper than it is.
const PRICES = {
  'gpt-6.2-astra': [8, 40], 'gpt-6-astra': [10, 50],
  'gpt-6.2-sol': [2, 10], 'gpt-6.1-sol': [2, 10], 'gpt-6-sol': [2, 10],
  'gpt-6.1-terra': [1, 5], 'gpt-6-luna': [0.1, 0.5],
};
const WORST = [10, 50];

function priceOf(model) {
  const id = String(model || '').replace(/^openai\//, '');
  return PRICES[id] || Object.entries(PRICES).find(([k]) => id.startsWith(k))?.[1] || WORST;
}
function costOf(model, usage) {
  const [pin, pout] = priceOf(model);
  const input = Number(usage?.prompt_tokens ?? usage?.input_tokens) || 0;
  const output = Number(usage?.completion_tokens ?? usage?.output_tokens) || 0;
  return (input * pin + output * pout) / 1e6;
}

class BudgetError extends Error { constructor(msg) { super(msg); this.name = 'BudgetError'; this.code = 'BUDGET'; } }

function createBudget({ file, limitUsd, refreshEvery = 20 } = {}) {
  const limit = Number(limitUsd);
  if (!file || !(limit > 0)) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let total = 0;
  let sinceRead = 0;
  // Other processes append to the same file: re-read it now and then so every process sees the shared total.
  const reread = () => {
    let sum = 0;
    try { for (const line of fs.readFileSync(file, 'utf8').split('\n')) if (line) sum += Number(JSON.parse(line).usd) || 0; } catch { /* no ledger yet */ }
    total = sum; sinceRead = 0;
  };
  reread();
  return {
    limit,
    spent: () => { reread(); return total; },
    left: () => { reread(); return Math.max(0, limit - total); },
    // Throws before a paid call when the shared total has reached the budget.
    check() {
      if (++sinceRead >= refreshEvery) reread();
      if (total >= limit) { reread(); if (total >= limit) throw new BudgetError(`model budget of ${limit} USD is used up (${total.toFixed(2)} spent)`); }
    },
    add(model, usage) {
      const usd = costOf(model, usage);
      total += usd;
      try { fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), model, in: usage?.prompt_tokens ?? usage?.input_tokens ?? 0, out: usage?.completion_tokens ?? usage?.output_tokens ?? 0, usd: Number(usd.toFixed(6)), pid: process.pid })}\n`); } catch { /* the in-memory total still protects this process */ }
      return usd;
    },
  };
}

// Wraps fetch for an OpenAI-compatible endpoint: checks the budget before the call and books the usage after it.
function meteredFetch(budget, baseFetch = globalThis.fetch) {
  if (!budget) return baseFetch;
  return async (url, init = {}) => {
    budget.check();
    const res = await baseFetch(url, init);
    try {
      const body = await res.clone().json();
      if (body && body.usage) budget.add(body.model || JSON.parse(init.body || '{}').model, body.usage);
    } catch { /* not JSON or no usage: nothing to book */ }
    return res;
  };
}

module.exports = { createBudget, meteredFetch, costOf, priceOf, BudgetError, PRICES };
