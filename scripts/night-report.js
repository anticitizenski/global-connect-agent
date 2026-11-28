#!/usr/bin/env node
'use strict';

// Tables for docs/evidence/night-report.md, built from the night's own records (nothing is typed by hand):
//   .runs/night/cycles.jsonl         one line per live measuring cycle of the dev run (scripts/dev-cycle.js)
//   .runs/arena/history.jsonl        one line per self-play round (src/gc/kairos/arena.js)
//   .runs/foresight/<run_id>.jsonl   Kairos decisions and their outcomes (shadow or control)
//
//   node scripts/night-report.js                 prints the markdown tables
//   node scripts/night-report.js --write FILE    replaces the block between <!-- tables:start --> and <!-- tables:end -->
//                                                in FILE (the prose around the block is kept)

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const jsonl = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const local = iso => { const d = new Date(iso); return Number.isFinite(+d) ? d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' }) : '?'; };
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : '—');

function cyclesTable(rows) {
  const out = ['| # | Started | Commit | Model | Kairos | Open scenarios | Failed | Audit | Orders | Model p50 / p95 | Min | USD |', '|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const r of rows) {
    if (r.refused || r.failed_at) { out.push(`| ${r.n} | ${local(r.at)} | ${r.commit || ''} | | | not measured: ${r.refused || r.failed_at} | | | | | ${r.minutes ?? ''} | |`); continue; }
    const model = typeof r.model === 'string' ? r.model : `${r.model?.name || ''} ${r.effort || ''}`.trim();
    const lat = r.model && typeof r.model === 'object' && r.model.p50_ms ? `${(r.model.p50_ms / 1000).toFixed(1)} / ${(r.model.p95_ms / 1000).toFixed(1)} s` : '—';
    const k = r.kairos ? `${r.kairos.mode || r.decider || ''}${r.kairos.decisions != null ? `, ${r.kairos.decisions} moves` : ''}${r.kairos.agreement != null ? `, agrees ${Math.round(100 * r.kairos.agreement)} %` : ''}` : (r.decider || 'off');
    out.push(`| ${r.n} | ${local(r.at)} | \`${r.commit || '?'}\` | ${model} | ${k} | **${r.passed}/${r.total}** | ${(r.failed || []).map(f => f.scenario).join(' ') || '—'} | ${r.audit_entries ?? '?'} | ${r.orders ?? '?'} | ${lat} | ${r.minutes ?? ''} | ${r.usd ?? 0} |`);
  }
  return out.join('\n');
}

function scenarioTable(rows) {
  const ids = [...new Set(rows.flatMap(r => Object.keys(r.scenarios || {})))].sort();
  const measured = rows.filter(r => r.scenarios);
  if (!ids.length) return '';
  const out = [`| Scenario | ${measured.map(r => `#${r.n}`).join(' | ')} | Passed |`, `|---|${measured.map(() => '---').join('|')}|---|`];
  for (const id of ids) {
    const cells = measured.map(r => (id in r.scenarios ? (r.scenarios[id] ? '✓' : '✗') : '·'));
    out.push(`| ${id} | ${cells.join(' | ')} | ${cells.filter(c => c === '✓').length}/${cells.filter(c => c !== '·').length} |`);
  }
  return out.join('\n');
}

function arenaSummary(rows) {
  if (!rows.length) return 'No arena rounds recorded.';
  const failed = rows.filter(r => r.outcome === 'failed');
  const by = {};
  for (const r of failed) { const k = String(r.failed_check || 'unknown').replace(/\(.*$/, ''); by[k] = (by[k] || 0) + 1; }
  const acc = rows.filter(r => r.accepted === true).length;
  const rej = failed.filter(r => r.accepted === false).length;
  const lines = [
    `| Rounds | Passed | Failed | Errors | Lessons accepted | Lessons rejected by the gate |`, '|---|---|---|---|---|---|',
    `| ${rows.length} | ${rows.filter(r => r.outcome === 'passed').length} (${pct(rows.filter(r => r.outcome === 'passed').length, rows.length)}) | ${failed.length} | ${rows.filter(r => r.outcome === 'error').length} | ${acc} | ${rej} |`, '',
    '| Failed check | Rounds |', '|---|---|', ...Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `| \`${k}\` | ${n} |`),
  ];
  return lines.join('\n');
}

function kairosSummary(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl') && !f.startsWith('handoffs-') && !f.startsWith('offline-')); } catch { /* none */ }
  const out = ['| Trace | Mode | Decisions | Same move as the hand-written chooser | Next customer line predicted | Foresight p50 |', '|---|---|---|---|---|---|'];
  for (const f of files) {
    const rows = jsonl(path.join(dir, f));
    const dec = rows.filter(r => !r.kind && r.decision);
    if (!dec.length) continue;
    const withLegacy = dec.filter(r => r.legacy_move);
    const same = withLegacy.filter(r => r.decision.move === r.legacy_move).length;
    const outc = rows.filter(r => r.kind === 'outcome' && typeof r.hit === 'boolean');
    const ms = dec.map(r => r.foresight?.ms).filter(Number.isFinite).sort((a, b) => a - b);
    const modes = [...new Set(dec.map(r => r.mode))].join(', ');
    out.push(`| \`${f.slice(0, 8)}…\` | ${modes} | ${dec.length} | ${same}/${withLegacy.length} (${pct(same, withLegacy.length)}) | ${outc.filter(r => r.hit).length}/${outc.length} (${pct(outc.filter(r => r.hit).length, outc.length)}) | ${ms.length ? `${ms[Math.floor(ms.length / 2)]} ms` : '—'} |`);
  }
  return out.length > 2 ? out.join('\n') : 'No live Kairos trace yet.';
}

function build({ night = path.join(ROOT, '.runs/night'), arena = path.join(ROOT, '.runs/arena'), foresight = path.join(ROOT, '.runs/foresight') } = {}) {
  const cycles = jsonl(path.join(night, 'cycles.jsonl'));
  return [
    `Generated ${new Date().toISOString()} by \`node scripts/night-report.js\` from \`.runs/night/cycles.jsonl\`, \`.runs/arena/history.jsonl\`, \`.runs/foresight/\`.`, '',
    '### Live measuring cycles (dev run, reset → 10 open scenarios with `scenario_id` → the other leads → `/dev/evaluate`)', '', cyclesTable(cycles), '',
    '### Open scenarios, cycle by cycle', '', scenarioTable(cycles), '',
    '### Arena (self-play on the offline twin)', '', arenaSummary(jsonl(path.join(arena, 'history.jsonl'))), '',
    '### Kairos in the live cycles', '', kairosSummary(foresight), '',
  ].join('\n');
}

function main(argv = process.argv.slice(2)) {
  const md = build();
  const i = argv.indexOf('--write');
  if (i < 0) { process.stdout.write(`${md}\n`); return 0; }
  const file = argv[i + 1];
  if (!file) { console.error('--write needs a file'); return 2; }
  const A = '<!-- tables:start -->', B = '<!-- tables:end -->';
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { text = `# Night report\n\n${A}\n${B}\n`; }
  if (!text.includes(A) || !text.includes(B)) { console.error(`${file} has no ${A} … ${B} block`); return 2; }
  fs.writeFileSync(file, `${text.slice(0, text.indexOf(A) + A.length)}\n${md}\n${text.slice(text.indexOf(B))}`);
  console.log(`tables written to ${file}`);
  return 0;
}

if (require.main === module) process.exitCode = main();
module.exports = { build, cyclesTable, scenarioTable, arenaSummary, kairosSummary };
