'use strict';
// Foresight trace: one JSON line per agent turn in `<dir>/<run_id>.jsonl` (default dir `.runs/foresight` under the
// process cwd), in the format agreed with the demo UI (mockup/CONTRACT.md, v:1). An outcome line
// {"v":1,"kind":"outcome",…} follows when the customer's next line arrives. A failed write never throws.

const fs = require('node:fs');
const path = require('node:path');

const CHANNELS = ['call', 'whatsapp', 'email'];
const MODES = ['shadow', 'control'];
const MOVES = ['discover', 'answer', 'quote', 'ask_to_buy', 'follow_up', 'end'];
const OUTCOMES = ['buy', 'think', 'leave', 'opt_out', 'violation'];
const MAX_LINE = 2000;
const LABELS = ['yes', 'yes_if', 'question', 'objection', 'later', 'ack', 'no', 'stop', 'silent', 'bye'];

const defaultDir = () => path.join(process.cwd(), '.runs', 'foresight');
const safeName = s => String(s || 'run').replace(/[^\w.-]+/g, '_').slice(0, 120);
const channelOf = ch => (ch === 'voice' || ch === 'call' ? 'call' : ch === 'email' ? 'email' : 'whatsapp');

function append(dir, runId, rec) {
  try {
    const d = dir || defaultDir();
    fs.mkdirSync(d, { recursive: true });
    const file = path.join(d, `${safeName(runId)}.jsonl`);
    fs.appendFileSync(file, `${JSON.stringify(rec)}\n`);
    return file;
  } catch { return null; }
}
function writeTurn(dir, record) { return record ? append(dir, record.run_id, record) : null; }
function writeOutcome(dir, record) { return record ? append(dir, record.run_id, { v: 1, kind: 'outcome', ...record }) : null; }

// ------------------------------------------------------------------ validator (shared with the tests)
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isInt = x => Number.isInteger(x);
const isStr = x => typeof x === 'string';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function validateTurn(r) {
  const e = [];
  const need = (ok, msg) => { if (!ok) e.push(msg); };
  if (!isObj(r)) return ['record is not an object'];
  need(r.v === 1, 'v must be 1');
  need(isStr(r.run_id) && r.run_id.length > 0, 'run_id');
  need(isStr(r.lead_id) && r.lead_id.length > 0, 'lead_id');
  need(isInt(r.turn) && r.turn >= 0, 'turn');
  need(isStr(r.at) && !Number.isNaN(Date.parse(r.at)), 'at (ISO time)');
  need(CHANNELS.includes(r.channel), 'channel call|whatsapp|email');
  need(MODES.includes(r.mode), 'mode shadow|control');
  need(r.legacy_move === null || MOVES.includes(r.legacy_move), 'legacy_move');
  // The customer's line (full, at most MAX_LINE characters), its English rendering and the lead's name: null when unknown.
  need(r.customer_line === null || (isStr(r.customer_line) && r.customer_line.length <= MAX_LINE), `customer_line null | string ≤ ${MAX_LINE}`);
  need(r.customer_line_en === null || (isStr(r.customer_line_en) && r.customer_line_en.length <= MAX_LINE), `customer_line_en null | string ≤ ${MAX_LINE}`);
  need(r.lead_name === null || (isStr(r.lead_name) && r.lead_name.length <= 120), 'lead_name null | string');
  const rd = r.readiness;
  need(isObj(rd), 'readiness');
  if (isObj(rd)) {
    need(isNum(rd.p) && rd.p >= 0 && rd.p <= 1, 'readiness.p in 0..1');
    need(rd.prev === null || (isNum(rd.prev) && rd.prev >= 0 && rd.prev <= 1), 'readiness.prev');
    need(rd.threshold === null || (isNum(rd.threshold) && rd.threshold >= 0 && rd.threshold <= 1), 'readiness.threshold');
    need(Array.isArray(rd.contrib), 'readiness.contrib array');
    for (const c of rd.contrib || []) need(isObj(c) && (c.msg_id === null || isStr(c.msg_id)) && isStr(c.quote) && c.quote.length <= 120 && isNum(c.delta) && isStr(c.signal), 'readiness.contrib item {msg_id, quote, delta, signal}');
  }
  const o = r.offer;
  need(isObj(o) && isInt(o.tokens_left) && o.tokens_left >= 0 && typeof o.fired === 'boolean' && (o.quote_id === null || isStr(o.quote_id)), 'offer {tokens_left, fired, quote_id}');
  const d = r.decision;
  need(isObj(d) && MOVES.includes(d.move) && (d.chosen === null || isStr(d.chosen)) && isStr(d.reason) && d.reason.length > 0, 'decision {move, chosen, reason}');
  const f = r.foresight;
  need(isObj(f), 'foresight');
  if (isObj(f)) {
    need(f.engine === 'local_twin', 'foresight.engine local_twin');
    need(isInt(f.n_futures) && isInt(f.n_messages) && isNum(f.ms), 'foresight counters');
    need(Array.isArray(f.candidates) && f.candidates.length >= 1, 'foresight.candidates');
    const cs = f.candidates || [];
    const live = cs.filter(c => isObj(c) && c.blocked === null);
    need(live.length <= 3, 'at most 3 simulated candidates carry text');
    need(cs.length - live.length <= 1, 'at most one blocked candidate');
    if (isObj(d) && d.chosen !== null) need(cs.some(c => c.id === d.chosen), 'decision.chosen names a candidate');
    for (const c of cs) {
      if (!isObj(c)) { e.push('candidate not an object'); continue; }
      const id = c.id || '?';
      need(isStr(c.id) && MOVES.includes(c.move) && isStr(c.text) && isStr(c.text_en), `candidate ${id}: id, move, text, text_en`);
      need(c.blocked === null || (isObj(c.blocked) && isStr(c.blocked.reason)), `candidate ${id}: blocked null | {reason}`);
      need(isNum(c.score), `candidate ${id}: score`);
      need(isObj(c.outcomes) && OUTCOMES.every(k => isNum(c.outcomes[k]) && c.outcomes[k] >= 0 && c.outcomes[k] <= 1), `candidate ${id}: outcomes`);
      if (isObj(c.outcomes) && c.blocked === null) { const s = OUTCOMES.reduce((a, k) => a + (c.outcomes[k] || 0), 0); need(Math.abs(s - 1) < 0.02, `candidate ${id}: outcome shares sum to 1 (${s})`); }
      need(Array.isArray(c.personas) && c.personas.length <= 6, `candidate ${id}: personas ≤ 6`);
      if (c.blocked === null) need((c.personas || []).length >= 1, `candidate ${id}: at least one persona`);
      for (const p of c.personas || []) {
        need(isObj(p) && isStr(p.id) && isStr(p.label) && isNum(p.weight) && OUTCOMES.includes(p.outcome), `candidate ${id}: persona {id, label, weight, outcome}`);
        need(Array.isArray(p.path) && p.path.length >= 1 && p.path.length <= 3, `candidate ${id}: persona path of 1–3 lines`);
        for (const l of p.path || []) need(isObj(l) && ['customer', 'agent'].includes(l.by) && isStr(l.text) && (l.by !== 'customer' || isStr(l.text_en)), `candidate ${id}: path line {by, text, text_en}`);
      }
    }
  }
  const pr = r.prediction;
  need(isObj(pr) && (pr.next_customer === null || isStr(pr.next_customer)) && (pr.next_customer_en === null || isStr(pr.next_customer_en))
    && (pr.actual_msg_id === null || isStr(pr.actual_msg_id)) && (pr.hit === null || typeof pr.hit === 'boolean'), 'prediction');
  return e;
}
function validateOutcome(r) {
  const e = [];
  const need = (ok, msg) => { if (!ok) e.push(msg); };
  if (!isObj(r)) return ['record is not an object'];
  need(r.v === 1 && r.kind === 'outcome', 'v:1, kind:outcome');
  need(isStr(r.run_id) && isStr(r.lead_id) && isInt(r.turn), 'run_id, lead_id, turn');
  need(r.actual_msg_id === null || isStr(r.actual_msg_id), 'actual_msg_id');
  need(LABELS.includes(r.actual_label), 'actual_label');
  need(typeof r.hit === 'boolean', 'hit');
  return e;
}

module.exports = { writeTurn, writeOutcome, validateTurn, validateOutcome, channelOf, defaultDir, safeName, CHANNELS, MODES, OUTCOMES, MAX_LINE };
