'use strict';

// Reserve before calling, including failed calls. The injected provider does not expose
// token usage, so this is an explicit estimated-cost/call cap, never an actual bill.
function budgetedLLM(llm, { maxCalls, maxCost = Infinity, estimatedCostPerCall = 0 } = {}) {
  if (!llm || typeof llm.complete !== 'function') throw new TypeError('llm.complete is required');
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 0 || !(maxCost >= 0) || !Number.isFinite(estimatedCostPerCall) || estimatedCostPerCall < 0) throw new RangeError('Invalid model budget');
  let calls = 0;
  return {
    get usage() { return { calls, estimated_cost: calls * estimatedCostPerCall }; },
    async complete(request) {
      if (calls >= maxCalls || (calls + 1) * estimatedCostPerCall > maxCost + 1e-12) throw new Error('Model budget exhausted');
      calls++;
      return llm.complete(request);
    },
  };
}

// Keep the opening and ending; never let an oversized conversation multiply calls.
function boundedTranscript(messages, maxChars = 40000) {
  const clean = messages.filter(m => m && (m.dir === 'in' || m.dir === 'out')).map(m => ({
    day: m.day, channel: m.channel, dir: m.dir, text: String(m.text || ''),
  }));
  const full = JSON.stringify(clean);
  if (full.length <= maxChars) return { text: full, truncated: false };
  const half = Math.floor((maxChars - 80) / 2);
  return { text: `${full.slice(0, half)}\n[... transcript omitted; do not infer missing evidence ...]\n${full.slice(-half)}`, truncated: true };
}

module.exports = { budgetedLLM, boundedTranscript };
