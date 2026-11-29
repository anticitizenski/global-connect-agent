#!/usr/bin/env node
/* Readiness Lab CLI (offline, no network).
 *   node cli.js                         all built-in versions on seed 42
 *   node cli.js compare v21 v2 [--seed 7] [--panel]
 *   node cli.js compare versions/my.json v21
 *   --shift 4   world where people decide 4 days later than the agent assumes
 * A version is a built-in preset name (v21, v2, mentor90, spray, interrogate, pushy) or a JSON file with a config. */
'use strict';
const fs = require('fs');
const RL = require('./engine.js');
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const seed = +flag('--seed', 42), inventory = args.includes('--panel') ? 'panel' : 'full', readyShift = +flag('--shift', 0);
const load = v => RL.PRESETS[v] ? RL.preset(v) : RL.withDefaults(JSON.parse(fs.readFileSync(v, 'utf8')));
const fmt = (f, v) => f === 'usd' ? '$' + Math.round(v).toLocaleString('en-US') : f === 'pct' ? (v * 100).toFixed(1) + '%' : String(Math.round(v));
if (args[0] === 'compare') {
  const a = RL.run(seed, load(args[1]), { inventory, readyShift }), b = RL.run(seed, load(args[2]), { inventory, readyShift });
  const c = RL.compare(b, a);
  console.log(`A = ${a.cfg.name}\nB = ${b.cfg.name}\nseed ${seed}, inventory ${inventory}\n`);
  for (const r of c.rows) console.log(r.label.padEnd(28), fmt(r.fmt, r.a).padStart(10), '→', fmt(r.fmt, r.b).padStart(10), (r.d >= 0 ? '+' : '') + fmt(r.fmt, r.d));
  console.log('\nParams changed:'); for (const p of c.params) console.log(' ', p.k, JSON.stringify(p.a), '→', JSON.stringify(p.b));
  console.log('\nTop outcome moves:'); Object.entries(c.trans).filter(([k]) => k.split('→')[0] !== k.split('→')[1]).sort((x, y) => y[1] - x[1]).slice(0, 8).forEach(([k, n]) => console.log(' ', k, n));
} else {
  for (const n of ['v24', 'v22', 'v22full', 'v22fix', 'v21', 'v2', 'mentor90', 'spray', 'interrogate', 'pushy']) {
    const k = RL.run(seed, RL.preset(n), { inventory, readyShift }).kpi;
    console.log(n.padEnd(12), 'revenue', fmt('usd', k.revenue).padStart(9), ' tickets', String(k.tickets).padStart(4), ' avg', fmt('usd', k.avgPrice), ' optouts', String(k.optouts).padStart(3), ' violations', k.violations, '/', k.violationsMajor, ' missed', k.missed, ' ECE', (k.ece * 100).toFixed(1) + '%');
  }
}
