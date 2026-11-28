'use strict';
const text = { type: 'string' };
const strings = { type: 'array', items: text };
const choice = values => ({ type: 'string', enum: values });
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const properties = {
  name: text, region: choice(['US', 'EU_UK', 'OTHER']), language: text, company_stage: text,
  raised: nullable({ type: 'number', minimum: 0 }), budget: nullable({ type: 'number', minimum: 0 }),
  duration: choice(['day', 'week', 'three_weeks', 'unknown']), group_size: nullable({ type: 'integer', minimum: 1 }),
  goals: { type: 'array', items: choice(['investors', 'networking', 'auction', 'learning', 'other']) },
  decision_timing: choice(['now', 'near_event', 'unknown']), preferred_channel: nullable(choice(['call', 'whatsapp', 'email'])),
  communication_style: text, interest: choice(['hot', 'warm', 'cold']), readiness_0_100: { type: 'number', minimum: 0, maximum: 100 },
  readiness_reason: text, motivators: strings, objections: strings, hypotheses: strings, yes_if_conditions: strings, competitor_events: strings,
  what_happened_last: text, next_best_action: text,
  evidence: { type: 'array', items: { type: 'object', properties: { day: { type: 'integer' }, quote: text, meaning: text }, required: ['day', 'quote', 'meaning'], additionalProperties: false } },
  needs_confirmation: strings, verdict: choice(['ready_to_buy', 'nurture', 'cold', 'ordered', 'not_a_fit']),
};
const CARD_SCHEMA = { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
// Nullable entries also support Responses strict mode's representation of an omitted patch field.
const CARD_PATCH_SCHEMA = { type: 'object', properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, nullable(v)])), additionalProperties: false };
function blankCard() {
  return { name: '', region: 'OTHER', language: 'tr', company_stage: 'unknown', raised: null, budget: null,
    duration: 'unknown', group_size: null, goals: [], decision_timing: 'unknown', preferred_channel: null,
    communication_style: '', interest: 'cold', readiness_0_100: 0, readiness_reason: '', motivators: [], objections: [], hypotheses: [],
    yes_if_conditions: [], competitor_events: [], what_happened_last: '', next_best_action: '', evidence: [], needs_confirmation: [], verdict: 'nurture' };
}
module.exports = { CARD_SCHEMA, CARD_PATCH_SCHEMA, blankCard };
