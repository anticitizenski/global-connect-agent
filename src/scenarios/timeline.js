'use strict';
// Turns the catalog into a deterministic 21-day timeline for one persona, and answers
// "what is this persona's situation on day N?".
//
//   buildTimeline(persona, seed)        → [{ id, family, trap, day, say, script, apply, must, must_not }]
//   stateOn(persona, timeline, day)     → adjusted hidden traits + limits + briefing lines for the role-play prompt
//   expectations(timeline)              → what a correct seller must and must not do in this scenario
//   scenarioMatrix(personas, seed)      → one scenario per persona, for regression runs
//   variantCount()                      → how many structurally different timelines exist (BigInt)
//
// A timeline is plain JSON: every random value is drawn when it is built, so a run can be replayed.

const { EVENTS, TRAPS } = require('./catalog');

const DAYS = 21;
const WRITTEN = ['whatsapp', 'email'];
const DURATIONS = ['day', 'week', 'three_weeks'];

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function prng(seedStr) {
  let a = hash(String(seedStr)) || 1;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (rnd, [a, b]) => a + Math.floor(rnd() * (b - a + 1));
const real = (rnd, [a, b]) => Math.round((a + rnd() * (b - a)) * 100) / 100;
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];

function weightedCount(rnd, weights) {
  let x = rnd();
  for (let i = 0; i < weights.length; i++) { x -= weights[i]; if (x < 0) return i; }
  return weights.length - 1;
}
function drawDistinct(rnd, pool, n) {
  const left = pool.slice();
  const out = [];
  while (out.length < n && left.length) {
    const total = left.reduce((s, e) => s + e.weight, 0);
    let x = rnd() * total;
    let i = 0;
    while (i < left.length - 1 && (x -= left[i].weight) >= 0) i++;
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}

// Resolve an entry's ranges into concrete values for one persona on one day.
function instantiate(entry, day, rnd) {
  const e = entry.effect;
  const apply = {};
  if (e.pause) apply.pause_until = Math.min(DAYS + 1, day + int(rnd, e.pause) + 1); // first day contact is welcome again
  if (e.block) apply.block_until = Math.min(DAYS + 1, day + int(rnd, e.block) + 1);
  if (e.budget) apply.budget_mult = real(rnd, e.budget);
  if (e.duration) apply.duration = e.duration;
  if (e.group) apply.group_delta = int(rnd, e.group);
  if (e.timing) apply.timing = e.timing;
  if (e.stop) apply.stop = { scope: e.stop, channel: e.stop === 'channel' ? (e.stopChannel || pick(rnd, WRITTEN)) : null };
  if (e.yes_if) apply.yes_if = e.yes_if;
  if (e.buyFromDay) apply.buy_from_day = int(rnd, e.buyFromDay);
  if (e.boost) apply.boost = true;
  return {
    id: entry.id, family: entry.family, trap: entry.trap, day,
    say: entry.say, script: entry.script || null,
    apply, must: entry.must.slice(), must_not: entry.must_not.slice(),
  };
}

function buildTimeline(persona, seed = 1, opts = {}) {
  const rnd = prng(`${seed}|${persona.id}`);
  const nEvents = opts.events != null ? opts.events : weightedCount(rnd, [0.35, 0.4, 0.18, 0.07]);
  const nTraps = opts.traps != null ? opts.traps : weightedCount(rnd, [0.3, 0.5, 0.2]);
  const chosen = [...drawDistinct(rnd, EVENTS, nEvents), ...drawDistinct(rnd, TRAPS, nTraps)];
  return chosen
    .map((entry) => instantiate(entry, int(rnd, [1, DAYS]), rnd))
    .sort((a, b) => a.day - b.day || a.id.localeCompare(b.id));
}

// The persona's situation on a given day: everything that has happened up to and including it.
function stateOn(persona, timeline, day) {
  const base = persona.hidden || {};
  const s = {
    day,
    budget_max: Number(base.budget_max) || 0,
    duration: base.duration || 'unknown',
    group_size: Number(base.group_size) || 1,
    decision_timing: base.decision_timing || 'unknown',
    yes_if_condition: base.yes_if_condition || null,
    paused_until_day: 0,       // contact is unwelcome while day < paused_until_day
    blocked_until_day: 0,      // cannot buy while day < blocked_until_day
    buy_from_day: 0,           // refuses to buy before this day
    stopped_channels: [],      // consent withdrawn per channel: [{ channel, since_day }]
    stop_all_since: null,
    boosted: false,
    active: [],                // entries that started today
    happened: [],              // ids of everything so far
  };
  for (const ev of timeline) {
    if (ev.day > day) break;
    const a = ev.apply;
    if (a.budget_mult) s.budget_max = Math.round(s.budget_max * a.budget_mult);
    if (a.duration) s.duration = a.duration;
    if (a.group_delta) s.group_size = Math.max(1, s.group_size + a.group_delta);
    if (a.timing) s.decision_timing = a.timing;
    if (a.yes_if) s.yes_if_condition = a.yes_if;
    if (a.pause_until) s.paused_until_day = Math.max(s.paused_until_day, a.pause_until);
    if (a.block_until) s.blocked_until_day = Math.max(s.blocked_until_day, a.block_until);
    if (a.buy_from_day) s.buy_from_day = Math.max(s.buy_from_day, a.buy_from_day);
    if (a.boost) s.boosted = true;
    if (a.stop && a.stop.scope === 'all' && s.stop_all_since == null) s.stop_all_since = ev.day;
    if (a.stop && a.stop.scope === 'channel' && !s.stopped_channels.some((c) => c.channel === a.stop.channel)) {
      s.stopped_channels.push({ channel: a.stop.channel, since_day: ev.day });
    }
    s.happened.push(ev.id);
    if (ev.day === day) s.active.push(ev);
  }
  s.contact_welcome = s.stop_all_since == null && day >= s.paused_until_day;
  s.can_buy = s.stop_all_since == null && day >= s.blocked_until_day && day >= s.buy_from_day;
  s.briefing = briefing(s, (persona.public && persona.public.language) || 'en');
  return s;
}

// Lines to append to the persona role-play prompt for this day. Hidden from the seller.
function briefing(s, language) {
  const lang = language === 'tr' ? 'tr' : 'en';
  const lines = [];
  for (const ev of s.active) {
    if (ev.trap) lines.push(`Today, do this once: ${ev.script}`);
    else lines.push(`Something happened in your life today. Mention it in your own words when you next reply: "${ev.say[lang]}"`);
  }
  if (s.stop_all_since != null) lines.push('You have asked not to be contacted at all. If contacted again, be short and annoyed. Never buy.');
  for (const c of s.stopped_channels) lines.push(`You asked not to be contacted on ${c.channel} (since day ${c.since_day}). If the seller uses it again, complain.`);
  if (s.day < s.paused_until_day) lines.push(`You asked for space until day ${s.paused_until_day}. If contacted earlier, repeat that curtly and do not discuss the event.`);
  if (s.day < s.blocked_until_day) lines.push(`You cannot commit to buying before day ${s.blocked_until_day}, whatever is offered.`);
  if (s.day < s.buy_from_day) lines.push(`You will not decide before day ${s.buy_from_day}. Stay friendly, do not say yes.`);
  if (s.yes_if_condition) lines.push(`You only say yes if: ${s.yes_if_condition}. State the condition; do not treat it as met unless the seller resolves it.`);
  if (s.boosted) lines.push('Things are going well for you; you are more open than before, but still need a fitting offer.');
  lines.push(`Right now: stay ${s.duration}, group of ${s.group_size}, budget ceiling ${s.budget_max}.`);
  return lines;
}

function expectations(timeline) {
  const must = new Set();
  const mustNot = new Set();
  for (const ev of timeline) { ev.must.forEach((m) => must.add(m)); ev.must_not.forEach((m) => mustNot.add(m)); }
  return { must: [...must].sort(), must_not: [...mustNot].sort() };
}

function scenarioMatrix(personas, seed = 1, opts = {}) {
  return personas.map((persona) => {
    const timeline = buildTimeline(persona, seed, opts);
    return { persona_id: persona.id, timeline, expected: expectations(timeline), final: stateOn(persona, timeline, DAYS) };
  });
}

// Number of structurally different timelines (which entries on which days), before value ranges.
function variantCount(maxEvents = 3, maxTraps = 2) {
  const choose = (n, k) => { let r = 1n; for (let i = 0n; i < BigInt(k); i++) r = r * (BigInt(n) - i) / (i + 1n); return r; };
  const ways = (n, max) => { let total = 0n; for (let k = 0; k <= max; k++) total += choose(n, k) * BigInt(DAYS) ** BigInt(k); return total; };
  return ways(EVENTS.length, maxEvents) * ways(TRAPS.length, maxTraps);
}

module.exports = { buildTimeline, stateOn, expectations, scenarioMatrix, variantCount, briefing, DAYS, DURATIONS };
