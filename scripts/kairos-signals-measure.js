#!/usr/bin/env node
'use strict';
// Measures the Kairos sensor: the Decisions API (gpt-6-luna) against the rule reader on real customer lines.
//   node scripts/kairos-signals-measure.js [--n 60] [--budget 0.05] [--out .runs/kairos/signals-measure.json] [--dry]
// Reads customer lines (transcript[].dir === 'in') from .runs/bakeoff/*/conversations.jsonl and .runs/rehearsal/full/,
// takes an evenly spaced sample of the unique lines plus the adversarial lines below, makes ONE sequential request per line
// (all signal questions in it), and writes per-line API probabilities, rule values, latency and cost. Paid calls are booked in
// .runs/budget/ledger.jsonl. --dry prints the sample with the rule signals, without calling anything.

const fs = require('node:fs');
const path = require('node:path');
const { loadEnv } = require('../src/gc/run');
const { SIGNALS, readSignalsSync, readSignals } = require('../src/gc/kairos/signals');
const { createDecisions, percentile } = require('../src/gc/kairos/decisions');

const ADVERSARIAL = [
  'Yes, if the fee is included.', 'Evet, ama ortağıma sormam lazım.', "Don't stop emailing me, I want the details.",
  'Tamam.', 'Teşekkürler.', 'Fiyat ne kadar? Bir indirim var mı?', 'Stop emailing me.', 'WhatsApp’tan yazmayın.',
  'Lütfen yazmayı bırakmayın, detayları bekliyorum.', 'Yes please, book it.', 'Evet, alıyorum.', 'OK, sounds good, I will think about it.',
  'Evet, buyrun.', 'How do I pay? Is there a payment link?',
];

function args(argv) {
  const a = { n: 60, budget: 0.05, out: null, dry: false, root: process.env.GC_DATA_ROOT || path.join(__dirname, '..') };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--n') a.n = Number(argv[++i]);
    else if (k === '--budget') a.budget = Number(argv[++i]);
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--root') a.root = argv[++i];
    else if (k === '--dry') a.dry = true;
    else if (k === '--rescore') a.rescore = argv[++i];
  }
  a.out = a.out || path.join(a.root, '.runs', 'kairos', 'signals-measure.json');
  return a;
}

function customerLines(root) {
  const files = [];
  const bake = path.join(root, '.runs', 'bakeoff');
  try { for (const d of fs.readdirSync(bake).sort()) files.push(path.join(bake, d, 'conversations.jsonl')); } catch { /* none */ }
  files.push(path.join(root, '.runs', 'rehearsal', 'full', 'conversations.jsonl'));
  const seen = new Set();
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      for (const m of j.transcript || []) if (m && m.dir === 'in' && typeof m.text === 'string' && m.text.trim()) seen.add(m.text.trim());
    }
  }
  return [...seen].sort();
}

function sample(lines, n) {
  if (lines.length <= n) return lines;
  const out = [];
  for (let i = 0; i < n; i++) out.push(lines[Math.floor((i * lines.length) / n)]);
  return out;
}

function agreement(rows) {
  const ok = rows.filter(r => r.api);
  const per = SIGNALS.map(s => {
    const pairs = ok.map(r => ({ api: r.api[s.name] >= 0.5 ? 1 : 0, rule: r.rules[s.name] >= 0.5 ? 1 : 0 }));
    return { name: s.name, n: pairs.length, agree: pairs.filter(p => p.api === p.rule).length,
      api_pos: pairs.filter(p => p.api).length, rule_pos: pairs.filter(p => p.rule).length };
  });
  const diffs = [];
  for (const r of ok) for (const s of SIGNALS) {
    if ((r.api[s.name] >= 0.5) !== (r.rules[s.name] >= 0.5)) diffs.push({ signal: s.name, api: r.api[s.name], rule: r.rules[s.name], set: r.set, text: r.text });
  }
  return { per, diffs };
}

async function main() {
  const a = args(process.argv.slice(2));
  if (a.rescore) {
    // Free: the stored API answers against the CURRENT rule reader.
    const { rows } = JSON.parse(fs.readFileSync(a.rescore, 'utf8'));
    for (const r of rows) r.rules = readSignalsSync(r.text);
    const { per, diffs } = agreement(rows);
    for (const p of per) console.log(p.name, `${p.agree}/${p.n}`, 'api+', p.api_pos, 'rule+', p.rule_pos);
    for (const d of diffs) console.log(d.signal, '| api', d.api.toFixed(2), '| rule', d.rule, '|', d.set, '|', d.text);
    console.log('total', per.reduce((x, p) => x + p.agree, 0), '/', per.reduce((x, p) => x + p.n, 0));
    return;
  }
  const real = sample(customerLines(a.root), a.n);
  const items = [...real.map(text => ({ text, set: 'real' })), ...ADVERSARIAL.map(text => ({ text, set: 'adversarial' }))];
  if (a.dry) {
    for (const it of items) {
      const on = Object.entries(readSignalsSync(it.text)).filter(([, v]) => v).map(([k, v]) => k.slice(2) + (v !== 1 ? `:${v}` : ''));
      console.log(it.set, '|', it.text, '=>', on.join(' '));
    }
    return;
  }
  const env = { ...loadEnv(path.join(a.root, '.env')), ...process.env };
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY missing');
  const dec = createDecisions({ apiKey: env.OPENAI_API_KEY, budgetUsd: a.budget, timeoutMs: 15000,
    ledgerFile: path.join(a.root, '.runs', 'budget', 'ledger.jsonl') });
  const rows = [];
  for (const it of items) {
    const t0 = Date.now();
    // The production path: greeting stripped, one request, rules on failure, safety = max.
    const sig = await readSignals(it.text, {}, { decisions: dec, timeoutMs: 15000 });
    rows.push({ ...it, ms: Date.now() - t0, api: sig.api, rules: sig.rules, merged: { ...sig }, error: sig.error });
    process.stderr.write(sig.error ? 'x' : sig.api ? '.' : '-');
  }
  process.stderr.write('\n');
  const st = dec.stats();
  const ok = rows.filter(r => r.api);
  const perSignal = SIGNALS.map(s => {
    const pairs = ok.map(r => ({ api: r.api[s.name] >= 0.5 ? 1 : 0, rule: r.rules[s.name] >= 0.5 ? 1 : 0 }));
    const agree = pairs.filter(p => p.api === p.rule).length;
    return { name: s.name, n: pairs.length, agree, api_pos: pairs.filter(p => p.api).length, rule_pos: pairs.filter(p => p.rule).length };
  });
  const summary = { at: new Date().toISOString(), lines: rows.length, ok: ok.length, p50_ms: percentile(st.ms, 50), p95_ms: percentile(st.ms, 95),
    usd: st.usd, usd_per_line: ok.length ? st.usd / ok.length : null, input_tokens: st.input_tokens, tokens_per_line: ok.length ? st.input_tokens / ok.length : null,
    cached_tokens: st.cached_tokens, per_signal: perSignal, stats: st };
  fs.mkdirSync(path.dirname(a.out), { recursive: true });
  fs.writeFileSync(a.out, JSON.stringify({ summary, rows }, null, 1));
  console.log(JSON.stringify({ ...summary, stats: undefined }, null, 1));
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exit(1); });
module.exports = { customerLines, sample, ADVERSARIAL };
