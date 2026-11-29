#!/usr/bin/env node
/* Policy search on revenue (offline): coordinate descent over decision knobs of a base version,
 * common random numbers on training seeds, then a check on held-out seeds and shifted worlds.
 *   node tune.js [base=v22] [--passes 2]   → writes versions/<base>-tuned.json */
'use strict';
const fs = require('fs'), path = require('path');
const RL = require('./engine.js');
const args = process.argv.slice(2);
const baseName = args[0] && !args[0].startsWith('--') ? args[0] : 'v22';
const passes = +(args[args.indexOf('--passes') + 1] || 2) || 2;
const TRAIN = [42, 7, 2026, 1453], HOLD = [99, 314];
const GRID = {
  'decision.theta1': [0.35, 0.45, 0.55], 'decision.theta21': [0.05, 0.12, 0.2], 'decision.kappa': [0.3, 0.6, 1.0],
  'decision.endgameDay': [16, 18, 20], 'decision.endgameTheta': [0.05, 0.1, 0.2], 'decision.maxObjDebt': [0.1, 0.2, 0.35],
  'weights.T': [0.7, 0.9, 1.2, 1.5], 'weights.b0': [1.6, 2.0, 2.4], 'weights.B': [1.0, 1.4, 2.0],
  'offer.maxReminders': [1, 2], 'offer.affordPhi': [0.4, 0.55, 0.7], 'offer.maxCounters': [0, 1, 2],
  'cadence.gapReply': [1, 2, 3], 'cadence.maxUnanswered': [3, 4, 6], 'discovery.questionsPerCall': [2, 3, 4],
};
const get = (c, k) => k.split('.').reduce((o, p) => o[p], c);
const set = (c, k, v) => { const [g, f] = k.split('.'); c[g][f] = v; };
function score(cfg, seeds, opts = {}) {
  const ks = seeds.map(s => RL.run(s, cfg, opts).kpi);
  const avg = f => ks.reduce((a, k) => a + f(k), 0) / ks.length;
  return { rev: avg(k => k.revenue), tix: avg(k => k.tickets), oo: avg(k => k.optouts), viol: ks.reduce((a, k) => a + k.violations + k.violationsMajor, 0), per: ks.map(k => k.revenue) };
}
const base = RL.preset(baseName);
let best = JSON.parse(JSON.stringify(base)), bestS = score(best, TRAIN);
const ooCap = bestS.oo + 5; // do not buy revenue with opt-outs
const log = [`base ${baseName}: $${Math.round(bestS.rev)} opt-outs ${bestS.oo.toFixed(1)}`];
console.log(log[0]);
for (let p = 1; p <= passes; p++) {
  let improved = false;
  for (const k of Object.keys(GRID)) {
    for (const v of GRID[k]) {
      if (get(best, k) === v) continue;
      const c = JSON.parse(JSON.stringify(best)); set(c, k, v);
      const s = score(c, TRAIN);
      if (s.viol === 0 && s.oo <= ooCap && s.rev > bestS.rev + 300) {
        const line = `pass ${p}: ${k} ${get(best, k)} → ${v}: $${Math.round(bestS.rev)} → $${Math.round(s.rev)} (opt-outs ${s.oo.toFixed(1)})`;
        console.log(line); log.push(line); best = c; bestS = s; improved = true;
      }
    }
  }
  if (!improved) break;
}
const check = (name, seeds, opts) => { const a = score(best, seeds, opts), b = score(base, seeds, opts), v21 = score(RL.preset('v21'), seeds, opts);
  const line = `${name}: tuned $${Math.round(a.rev)} (${a.tix.toFixed(0)} t, oo ${a.oo.toFixed(0)}) | ${baseName} $${Math.round(b.rev)} | v21 $${Math.round(v21.rev)} | wins vs ${baseName} ${a.per.filter((x, i) => x > b.per[i]).length}/${seeds.length}`;
  console.log(line); log.push(line); };
check('train', TRAIN); check('holdout', HOLD); check('shift +4', TRAIN, { readyShift: 4 }); check('shift -3', TRAIN, { readyShift: -3 }); check('panel inventory', TRAIN, { inventory: 'panel' });
best.name = 'v2.4 · Ручки решения по выручке'; best.note = 'Координатный спуск по 15 ручкам v2.2 на сидах 42, 7, 2026, 1453 (общие случайные числа), отписки не выше базы + 5; проверка на сидах 99 и 314 и в сдвинутых мирах.';
fs.mkdirSync(path.join(__dirname, 'versions'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'versions', `${baseName}-tuned.json`), JSON.stringify(best, null, 1));
fs.writeFileSync(path.join(__dirname, 'versions', `${baseName}-tuned.log`), log.join('\n') + '\n');
const diff = Object.keys(GRID).filter(k => get(best, k) !== get(base, k)).map(k => `${k}: ${get(base, k)} → ${get(best, k)}`);
console.log('changed:', diff.join('; ') || 'nothing');
