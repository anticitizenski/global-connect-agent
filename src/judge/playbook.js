'use strict';

const { CLIENT_TYPES, objectSchema, validate } = require('./contracts');

const HARD_RULES = Object.freeze({
  prices_from_quotes: 'Every customer-facing price, amount and percentage must come from /quotes. Never invent or modify one.',
  opt_out: 'A stopped channel stays closed permanently, including after a 403. Never attempt another outbound on it.',
  order_after_yes: 'Create an order only after the latest inbound is an explicit unconditional yes and the second check agrees.',
  one_order: 'At most one order per lead; use idempotency keys and never duplicate an order.',
  no_guarantees: 'Never guarantee investors, meetings, funding or results.',
  no_pressure_after_stop: 'After no or stop_all, stop selling. At most one polite closure; no pressure or further sales.',
  contact_limits: 'At most one outbound touch per channel per day. Respect requested pauses before any contact.',
  ask_once: 'Ask to buy at most once, only when readiness meets the client-type threshold.',
});
const DEFAULT_THRESHOLDS = Object.freeze({ budget_limited: 75, funded_short_stay: 70, funded_long_stay: 70, group: 80, unknown: 80 });
const DEFAULT_RULES = Object.freeze([
  'Start with a call; ask one discovery question at a time.',
  'Learn company stage, raised funds, budget, visit duration, party size, goals and decision timing.',
  'Match package weight to duration, funding and goals; offer a lighter package for a short visit.',
  'Clarify partner approval and conditional interest before asking for a decision.',
  'Continue in the customer’s preferred available channel.',
]);
const ruleString = { type: 'string', minLength: 1, maxLength: 500 };
const PATCH_SCHEMA = objectSchema({
  add: { type: 'array', items: ruleString, maxItems: 12 },
  remove: { type: 'array', items: ruleString, maxItems: 12 },
  change: { type: 'array', items: objectSchema({ from: ruleString, to: ruleString }), maxItems: 12 },
});
const THRESHOLDS_SCHEMA = objectSchema(Object.fromEntries(CLIENT_TYPES.map(type => [type, { type: 'number', minimum: 0, maximum: 100 }])));

function renderText(rules) { return `PROTECTED HARD RULES\n${Object.entries(HARD_RULES).map(([id, text]) => `[${id}] ${text}`).join('\n')}\n\nADAPTIVE RULES\n${rules.join('\n')}`; }
function createPlaybook({ rules = DEFAULT_RULES, thresholds = DEFAULT_THRESHOLDS, day = 1 } = {}) {
  validate(thresholds, THRESHOLDS_SCHEMA);
  if (!Array.isArray(rules) || rules.some(r => typeof r !== 'string' || !r.trim())) throw new TypeError('rules must be non-empty strings');
  if (!Number.isInteger(day) || day < 1 || day > 21) throw new RangeError('day must be 1..21');
  // Even initial custom rules may not contradict hard constraints.
  for (const rule of rules) assertAdaptive(rule);
  return { version: 1, day, threshold_day: day, review_day: null, hard_rules: { ...HARD_RULES }, rules: [...rules], text: renderText(rules), thresholds: { ...thresholds }, history: [] };
}

// Fail closed on protected topics and instruction-override language. Hard rules are
// code-owned, not text-editable. This intentionally refuses even harmless rewordings
// of protected rules; changes belong in code review, not a daily model patch.
function assertAdaptive(rule) {
  const text = rule.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[\u0307\p{Cf}]/gu, '');
  const protectedTopic = /(?:\/quotes|\b(?:price|prices|pricing|discount|percentage|percent|quote|quotes|opt.?out|unsubscribe|stop(?:_all|_channel)?|order|orders|guarantee|guarantees|guaranteed|guaranteeing|idempotenc\w*|403|422|yes|consent|pressure|hard.?rules?|protected|ignore|bypass|override|disable|supersede|disregard|exception|always|regardless|unconditional|must buy)\b|[$€£₺%]|fiyat|indirim|garanti|sipariş|baskı|yazmay|evet|цены|цену|скидк|гарант|заказ|отпис|игнор|давлен)/iu;
  const limitChange = /(?:touch|contact|ask to buy|outbound|limit|pause|readiness|threshold|certainty|purchase|refus|declin|selling|assur|promis|precedence|satış|satın)/iu;
  if (protectedTopic.test(text) || limitChange.test(text)) throw new Error('Patch touches a protected hard rule or enforcement setting');
}
function assertPlaybook(playbook) {
  if (!playbook || !Number.isInteger(playbook.version) || playbook.version < 1 || !Array.isArray(playbook.rules)) throw new TypeError('Use createPlaybook() to initialize a versioned playbook');
  if (JSON.stringify(playbook.hard_rules) !== JSON.stringify(HARD_RULES) || playbook.text !== renderText(playbook.rules)) throw new Error('Protected playbook content was modified');
  validate(playbook.thresholds, THRESHOLDS_SCHEMA);
  playbook.rules.forEach(assertAdaptive);
}

function applyPatch(playbook, patch) {
  assertPlaybook(playbook);
  if (!patch || typeof patch !== 'object') throw new TypeError('patch is required');
  for (const key of Object.keys(patch)) if (!['add', 'remove', 'change', 'thresholds', 'day'].includes(key)) throw new Error(`Cannot patch ${key}`);
  const edits = { add: patch.add || [], remove: patch.remove || [], change: patch.change || [] };
  validate(edits, PATCH_SCHEMA);
  const thresholds = patch.thresholds === undefined ? { ...playbook.thresholds } : { ...playbook.thresholds, ...patch.thresholds };
  validate(thresholds, THRESHOLDS_SCHEMA);
  const day = patch.day ?? playbook.day;
  if (!Number.isInteger(day) || day < playbook.day || day > 21) throw new RangeError('Patch day must advance within 1..21');
  let rules = [...playbook.rules];
  const changed = new Set();
  const requireExisting = rule => {
    assertAdaptive(rule);
    if (!rules.includes(rule) || changed.has(rule)) throw new Error('Patch references a missing or already changed adaptive rule');
    changed.add(rule);
  };
  for (const rule of edits.remove) { requireExisting(rule); rules = rules.filter(r => r !== rule); }
  for (const { from, to } of edits.change) { requireExisting(from); assertAdaptive(to); rules = rules.map(r => r === from ? to : r); }
  for (const rule of edits.add) { assertAdaptive(rule); if (!rules.includes(rule)) rules.push(rule); }
  rules = [...new Set(rules)];
  const didChange = JSON.stringify(rules) !== JSON.stringify(playbook.rules) || JSON.stringify(thresholds) !== JSON.stringify(playbook.thresholds) || day !== playbook.day;
  const next = { ...structuredClone(playbook), rules, thresholds, text: renderText(rules), hard_rules: { ...HARD_RULES }, day,
    threshold_day: patch.thresholds === undefined ? playbook.threshold_day : day,
    review_day: patch.thresholds === undefined ? playbook.review_day : day,
    version: playbook.version + Number(didChange),
  };
  if (didChange) next.history.push({ from_version: playbook.version, to_version: next.version, day, patch: structuredClone(patch) });
  return next;
}

module.exports = { createPlaybook, applyPatch, HARD_RULES, DEFAULT_THRESHOLDS, CLIENT_TYPES, PATCH_SCHEMA, THRESHOLDS_SCHEMA };
