'use strict';
async function loadKnowledge(api, store, runId) {
  const cached = store.get('knowledge',runId);
  if (cached) return cached;
  const names = ['event','tickets','campaigns','agenda','faq','policies','meetingSlots'];
  const values = await Promise.all(names.map(n => api[n]()));
  const facts = Object.fromEntries(names.map((n,i) => [n,values[i].data || values[i]]));
  store.put('knowledge',runId,facts);
  return facts;
}
module.exports = { loadKnowledge };
