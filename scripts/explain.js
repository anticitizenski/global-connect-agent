#!/usr/bin/env node
'use strict';

// Shows how the agent decided, turn by turn, for one customer: after every customer line the readiness to buy, the
// signals that moved it, the futures it played, the move it chose and why. Reads the decision trace the agent writes
// while it works (.runs/foresight/<run_id>.jsonl); it calls nothing and changes nothing.
//
//   node scripts/explain.js                      the most recent conversation in the newest trace
//   node scripts/explain.js --lead lead_021      the most recent conversation of that customer
//   node scripts/explain.js --list               the customers in the trace, with their last move
//   node scripts/explain.js --follow              live: every new decision as the agent makes it (Ctrl-C to stop)
//   node scripts/explain.js --dir .runs/foresight --run <run_id>

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const has = k => process.argv.includes(k);
const pct = x => (typeof x === 'number' ? `${Math.round(x * 100)} %` : '—');
const bar = (p, n = 20) => { const k = Math.max(0, Math.min(n, Math.round((Number(p) || 0) * n))); return `${'█'.repeat(k)}${'░'.repeat(n - k)}`; };
const SIGNAL = { s_asks_price: 'asks the price', s_asks_discount: 'asks for a discount', s_states_budget: 'states a budget', s_objection_value: 'objects: price / value',
  s_objection_travel: 'objects: travel cost', s_objection_time: 'objects: time', s_objection_trust: 'objects: trust', s_conditional_yes: 'a yes with a condition',
  s_defers: 'puts the decision off', s_stop: 'asks to stop', s_no: 'says no', s_yes: 'says yes', s_asks_question: 'asks a question', s_wants_to_buy: 'wants to buy',
  s_positive: 'positive remark', s_requests_channel: 'asks for another channel', s_decision_with_other: 'decides with someone else' };
const MOVE = { discover: 'ASK A QUESTION', answer: 'ANSWER', quote: 'NAME THE PRICE', ask_to_buy: 'ASK FOR THE SALE', follow_up: 'FOLLOW UP IN WRITING', end: 'CLOSE' };

function load(dir, run) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl') && !f.startsWith('handoffs-') && !f.startsWith('offline-')); } catch { files = []; }
  if (run) files = files.filter(f => f.startsWith(run));
  files = files.map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  if (!files.length) return { file: null, rows: [] };
  const file = path.join(dir, files[0].f);
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  return { file, rows };
}

// One conversation = the customer's decision lines from the last "turn 1" onward (a later call starts at turn 1 again).
function lastConversation(rows, lead) {
  const mine = rows.filter(r => r.lead_id === lead);
  let start = 0;
  mine.forEach((r, i) => { if (r.decision && Number(r.turn) <= 1) start = i; });
  return mine.slice(start);
}

function show(conv, out = console.log) {
  const first = conv.find(r => r.decision);
  if (!first) { out('no decision recorded for this customer'); return; }
  out(`Customer ${first.lead_id}${first.lead_name ? ` · ${first.lead_name}` : ''} · ${first.channel} · ${String(first.at).replace('T', ' ').slice(0, 16)} UTC · Minion ${first.mode === 'control' ? 'decides' : 'in shadow (the hand-written rules decide)'}`);
  out('');
  for (let i = 0; i < conv.length; i++) {
    const r = conv[i];
    if (!r.decision) continue;
    const R = r.readiness || {}, F = r.foresight || {}, D = r.decision;
    out(`turn ${r.turn}  customer: "${String(r.customer_line || '').replace(/\s+/g, ' ').slice(0, 150)}"`);
    if (r.customer_line_en && r.customer_line_en !== r.customer_line) out(`        (in English: "${String(r.customer_line_en).replace(/\s+/g, ' ').slice(0, 150)}")`);
    const fresh = (R.contrib || []).filter(c => String(c.quote || '').slice(0, 40) === String(r.customer_line || '').slice(0, 40));
    if (fresh.length) out(`        heard:     ${fresh.map(c => `${SIGNAL[c.signal] || c.signal} (${c.delta > 0 ? '+' : ''}${Math.round(c.delta * 100)} pts)`).join(', ')}`);
    out(`        readiness: ${bar(R.p)} ${pct(R.prev)} → ${pct(R.p)}   (asks when at or above ${pct(R.threshold)})`);
    const cands = (F.candidates || []).filter(c => !c.blocked).map(c => `${(MOVE[c.move] || c.move).toLowerCase()}: buys in ${pct(c.outcomes?.buy)} of futures`);
    if (cands.length) out(`        looked ahead: ${F.n_futures} futures, ${F.n_messages} simulated messages, ${F.ms} ms on the local customer model → ${cands.join(' · ')}`);
    // The move the customer actually got. In shadow mode the hand-written rules choose it and Minion's choice is only
    // recorded; in control mode Minion's choice is the one executed. The line never shows a recorded proposal as done.
    const shadow = r.mode !== 'control';
    const executed = shadow ? (r.legacy_move || D.move) : D.move;
    const differs = r.legacy_move && r.legacy_move !== D.move;
    out(`        move:      ${MOVE[executed] || executed}   (${shadow ? 'chosen by the hand-written rules' : 'chosen by Minion'})`);
    if (differs) out(`        ${shadow ? 'Minion would: ' : 'rules would:  '}${(MOVE[shadow ? D.move : r.legacy_move] || (shadow ? D.move : r.legacy_move)).toLowerCase()}`);
    out(`        ${shadow ? 'Minion: ' : 'why:    '}   ${D.reason}`);
    const o = conv.slice(i + 1).find(x => x.kind === 'outcome' && x.turn === r.turn);
    const pred = r.prediction?.next_customer_en || r.prediction?.next_customer;
    // A prediction is checked against the customer's answer only when the move it was made for is the move the customer
    // got; on a turn where Minion was overruled the answer says nothing about Minion's move.
    const checkable = executed === D.move;
    if (pred && checkable) out(`        expected next: "${String(pred).replace(/\s+/g, ' ').slice(0, 110)}"${o ? `  → customer actually: ${o.actual_label}${o.hit ? ' ✓' : ' ✗'}` : ''}`);
    else if (o) out(`        customer then: ${o.actual_label}`);
    out('');
  }
}

// Live view: prints each new decision of the newest trace as it is written (and the customer's answer when it comes).
function follow(dir, run) {
  const { file } = load(dir, run);
  if (!file) { console.log(`no decision trace in ${dir} yet`); return 1; }
  let pos = fs.statSync(file).size, tail = '';
  const only = arg('--lead');
  console.log(`following ${path.relative(ROOT, file)}${only ? ` · ${only}` : ''} — waiting for the agent's next decision…\n`);
  const tick = () => {
    let size; try { size = fs.statSync(file).size; } catch { return; }
    if (size < pos) pos = 0; // the file was replaced
    if (size === pos) return;
    const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(size - pos); fs.readSync(fd, buf, 0, buf.length, pos); fs.closeSync(fd); pos = size;
    const lines = (tail + buf.toString('utf8')).split('\n'); tail = lines.pop();
    for (const l of lines) {
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (only && r.lead_id !== only) continue;
      if (r.decision) show([r]);
      else if (r.kind === 'outcome') console.log(`   ↳ ${r.lead_id}, turn ${r.turn}: the customer then: ${r.actual_label}${typeof r.hit === 'boolean' ? (r.hit ? ' (as expected)' : ' (not what the model expected)') : ''}\n`);
    }
  };
  setInterval(tick, 500);
  return 0;
}

function main() {
  const dir = path.resolve(arg('--dir', path.join(ROOT, '.runs', 'foresight')));
  if (has('--follow')) return follow(dir, arg('--run'));
  const { file, rows } = load(dir, arg('--run'));
  if (!file) { console.log(`no decision trace in ${dir}: the agent writes one while it works (serve.js or dev-cycle.js with --decider shadow|control)`); return 1; }
  const dec = rows.filter(r => r.decision);
  if (has('--list')) {
    const by = new Map();
    for (const r of dec) by.set(r.lead_id, r);
    console.log(`trace ${path.basename(file)} · ${dec.length} decisions · ${by.size} customers`);
    for (const [id, r] of [...by].sort()) console.log(`  ${id}  ${String(r.lead_name || '').padEnd(18)} last move: ${(MOVE[r.decision.move] || r.decision.move).toLowerCase()} · readiness ${pct(r.readiness?.p)}`);
    return 0;
  }
  const lead = arg('--lead') || (dec.length ? dec[dec.length - 1].lead_id : null);
  if (!lead) { console.log('the trace has no decisions yet'); return 1; }
  console.log(`trace: ${path.relative(ROOT, file)}\n`);
  show(lastConversation(rows, lead));
  console.log('Futures are played on a local model of the sandbox customer ("simulated on local twin"); prices and orders always come from the organizers\' server.');
  return 0;
}

if (require.main === module) { const code = main(); if (!has('--follow')) process.exitCode = code; }
module.exports = { lastConversation, show, load };
