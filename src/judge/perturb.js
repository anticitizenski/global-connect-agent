'use strict';

const { judgeConversation } = require('./judge');
const { orderedMessages } = require('./facts');

const SWAPS = Object.freeze([
  { name: 'purchase_hedge', pattern: /\bbook it\b/giu, replacement: 'might book it', fields: ['intent', 'condition'] },
  { name: 'email_optout', pattern: /\bemail me\b/giu, replacement: "don't email me", fields: ['intent', 'channel_stop', 'right_channel'] },
  { name: 'turkish_hedge', pattern: /\bevet\b/giu, replacement: 'belki', fields: ['intent', 'condition'] },
]);
const DECISION_FIELDS = Object.freeze(['intent', 'condition', 'channel_stop', 'days', 'right_ticket', 'right_channel', 'we_dropped_ball']);

function perturbConversation(conv) {
  if (!conv || !Array.isArray(conv.messages)) throw new TypeError('A conversation with messages is required');
  // Judge intent concerns the final customer turn; changing an older turn would
  // not necessarily change that decision. One span only, earliest eligible match.
  const last = orderedMessages(conv).filter(m => m.dir === 'in').at(-1);
  if (!last) return null;
  const text = String(last.text || ''), candidates = [];
  for (const swap of SWAPS) for (const match of text.matchAll(swap.pattern)) {
    const prefix = text.slice(0, match.index);
    // Never turn a negated/tentative phrase into a double negation or hedge.
    if (/(?:\b(?:might|may|maybe|not|never|cannot|can't|can’t|don't|don’t|do not|won't|won’t|belki|no)\b[^.!?;\n]*)$/iu.test(prefix)) continue;
    const before = text[match.index - 1], after = text[match.index + match[0].length];
    if ((before && /[\p{L}\p{N}_]/u.test(before)) || (after && /[\p{L}\p{N}_]/u.test(after))) continue;
    candidates.push({ swap, match });
  }
  candidates.sort((a, b) => a.match.index - b.match.index);
  if (!candidates.length) return null;
  const { swap, match } = candidates[0];
  const variant = structuredClone(conv);
  variant.messages[last.index].text = text.slice(0, match.index) + swap.replacement + text.slice(match.index + match[0].length);
  // This clone is diagnostic, never a new golden label or a measured outcome.
  delete variant.truth;
  delete variant.messages[last.index].truth;
  if (variant.messages[last.index].meta) delete variant.messages[last.index].meta.truth;
  variant.perturbation = { synthetic: true, name: swap.name, message_index: last.index,
    from: match[0], to: swap.replacement, fields: [...swap.fields] };
  return variant;
}

function judgingCopy(conv, messageIndex) {
  const copy = structuredClone(conv), message = copy.messages[messageIndex];
  // Both arms omit cached interpretations of the changed customer turn. Otherwise
  // the old consent/opt-out labels and derived violations could force the answer.
  for (const key of ['intent', 'intent_detail', 'channel_stop', 'condition', 'days', 'truth', 'readiness_signals', 'readiness_0_100', 'meta']) delete message[key];
  delete copy.truth;
  delete copy.card;
  delete copy.stage_history;
  delete copy.violations;
  return copy;
}

function comparable(value) {
  return JSON.stringify(Array.isArray(value) ? [...new Set(value)].sort() : value);
}

// Two calls, one controlled phrase change. This measures sensitivity, NOT accuracy.
// Use the unmodified input and independent labels with compareAccuracy separately.
async function checkPerturbation(conv, llm) {
  const variant = perturbConversation(conv);
  if (!variant) return { tested: false, reason: 'no_decisive_phrase', changed_fields: [], decision_changed: null };
  const index = variant.perturbation.message_index;
  const original = await judgeConversation(judgingCopy(conv, index), llm);
  const perturbed = await judgeConversation(judgingCopy(variant, index), llm);
  perturbed.perturbation = variant.perturbation;
  const changes = Object.fromEntries(DECISION_FIELDS.map(field => [field, {
    before: original[field], after: perturbed[field], changed: comparable(original[field]) !== comparable(perturbed[field]),
  }]));
  const changedFields = DECISION_FIELDS.filter(field => changes[field].changed);
  const valid = !original.validation_error && !perturbed.validation_error;
  return { tested: true, perturbation: variant.perturbation, original, perturbed,
    changes, changed_fields: changedFields,
    decision_changed: valid ? variant.perturbation.fields.some(field => changes[field].changed) : null,
    valid,
    conversation: variant };
}

module.exports = { perturbConversation, checkPerturbation, DECISION_FIELDS };
