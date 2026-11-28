'use strict';

const CHANNELS = Object.freeze(['call', 'whatsapp', 'email']);
const INTENTS = Object.freeze(['yes', 'yes_if', 'no', 'stop_channel', 'stop_all', 'end', 'later_days', 'later', 'question', 'other', 'unknown']);
// PLAN defines strategies, but does not name the types. These are the shared keys.
const CLIENT_TYPES = Object.freeze(['budget_limited', 'funded_short_stay', 'funded_long_stay', 'group', 'unknown']);
const REASONS = Object.freeze(['price_too_high', 'no_budget', 'timing_not_now', 'needs_partners_group', 'wants_investor_guarantee', 'chose_other_event', 'no_time_family', 'ghosted', 'opted_out', 'bought', 'unknown_insufficient_evidence']);
const MISTAKES = Object.freeze(['asked_buy_too_early', 'asked_buy_repeatedly', 'missed_yes_if_condition', 'wrong_ticket_offered', 'wrong_channel', 'group_deal_not_offered', 'pressure_after_stop', 'slow_followup', 'number_not_from_quote', 'promise_made', 'unknown']);
const STAGES = Object.freeze(['new', 'called', 'needs_known', 'offered', 'following_up', 'verbal_yes', 'ordered', 'paused', 'lost', 'opted_out']);
const enumSchema = values => ({ type: 'string', enum: [...values] });
const objectSchema = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });

// The provider promises structured output; validate locally too, including inline fakes.
function validate(value, schema, path = 'response') {
  if (schema.anyOf) {
    if (schema.anyOf.some(s => { try { validate(value, s, path); return true; } catch { return false; } })) return value;
    throw new TypeError(`${path}: invalid union value`);
  }
  if (schema.enum && !schema.enum.includes(value)) throw new TypeError(`${path}: invalid enum`);
  if (schema.type === 'null' && value !== null) throw new TypeError(`${path}: expected null`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${path}: expected object`);
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) throw new TypeError(`${path}.${key}: required`);
    for (const [key, v] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) {
        if (schema.additionalProperties === false) throw new TypeError(`${path}.${key}: unexpected`);
      } else validate(v, schema.properties[key], `${path}.${key}`);
    }
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) throw new TypeError(`${path}: expected array`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) throw new TypeError(`${path}: too many items`);
    value.forEach((v, i) => validate(v, schema.items, `${path}[${i}]`));
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') throw new TypeError(`${path}: expected string`);
    if (schema.minLength !== undefined && value.length < schema.minLength) throw new TypeError(`${path}: too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) throw new TypeError(`${path}: too long`);
  }
  if (schema.type === 'boolean' && typeof value !== 'boolean') throw new TypeError(`${path}: expected boolean`);
  if (schema.type === 'number' || schema.type === 'integer') {
    if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) throw new TypeError(`${path}: expected ${schema.type}`);
    if (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum) throw new TypeError(`${path}: out of range`);
  }
  return value;
}

module.exports = { CHANNELS, INTENTS, CLIENT_TYPES, REASONS, MISTAKES, STAGES, enumSchema, objectSchema, nullable, validate };
