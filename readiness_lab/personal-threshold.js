#!/usr/bin/env node
/* Personal certainty threshold: does a per-person offset of θ (by temperament, behaviour or CRM segment) beat one
 * threshold for everyone? Rich world only (temperaments exist there). Coordinate search on TRAIN populations, honest
 * check on HELD-OUT populations, paired against v2.4 on the same people.
 *   node personal-threshold.js           → personal-threshold.json (offset of θ)
 *   node personal-threshold.js hazard    → personal-hazard.json (offset of the daily risk of losing the person while we wait) */
'use strict';
const fs = require('fs'), path = require('path');
const RL = require('./engine.js'), RLI = require('./improve.js');
const KIND = process.argv[2] === 'hazard' ? 'hazard' : 'theta', KEY = KIND === 'hazard' ? 'hazardBy' : 'thetaBy';
const TRAIN = [501, 502, 503, 504], HOLD = [601, 602, 603, 604, 605, 606], N = 600, OFFS = KIND === 'hazard' ? [-0.05, 0, 0.05, 0.1, 0.2] : [-0.2, -0.1, 0, 0.1, 0.2];
const GROUPS = { oracle: ['sanguine', 'choleric', 'phlegmatic', 'melancholic'], behavior: ['chatty', 'brisk', 'slow', 'cautious'], segment: ['founder', 'investor', 'operator', 'student'] };
const base = RL.preset('v24'), opt = s => ({ world: 'rich', n: N, mix: RL.RLP.randomMix(s) });
const baseRev = {}; for (const s of [...TRAIN, ...HOLD]) baseRev[s] = RL.run(s, base, opt(s)).kpi.revenue;
const cfgFor = (mode, offsets) => { const c = JSON.parse(JSON.stringify(base)); c.decision[KEY] = { mode, offsets }; return c; };
const score = (c, seeds) => RLI.paired(seeds.map(s => (RL.run(s, c, opt(s)).kpi.revenue - baseRev[s]) / baseRev[s]));
const out = { kind: KIND, base: base.name, n: N, train: TRAIN, hold: HOLD, modes: {} };
for (const [mode, groups] of Object.entries(GROUPS)) {
  const offsets = {}; for (const g of groups) offsets[g] = 0;
  let best = score(cfgFor(mode, offsets), TRAIN);
  for (let pass = 0; pass < 2; pass++) for (const g of groups) for (const v of OFFS) {
    if (offsets[g] === v) continue;
    const trial = Object.assign({}, offsets, { [g]: v }), sc = score(cfgFor(mode, trial), TRAIN);
    if (sc.mean > best.mean + 0.003) { Object.assign(offsets, trial); best = sc; }
  }
  const hold = score(cfgFor(mode, offsets), HOLD);
  out.modes[mode] = { offsets, train: best, hold };
  console.log(mode.padEnd(8), JSON.stringify(offsets), 'train', (best.mean * 100).toFixed(1) + '%', '| held-out', (hold.mean * 100).toFixed(1) + '% [' + (hold.lo * 100).toFixed(1) + ', ' + (hold.hi * 100).toFixed(1) + ']');
}
// how well does observed behaviour recover the hidden temperament? (confusion on one population)
const res = RL.run(HOLD[0], cfgFor('behavior', { chatty: 0 }), opt(HOLD[0])), conf = {};
for (const l of res.leads) { if (!l.touches) continue; const t = res.personas[l.idx].temperament, g = RL.behaviorGroup(l); conf[t] = conf[t] || {}; conf[t][g] = (conf[t][g] || 0) + 1; }
out.confusion = conf; console.log('temperament → observed group', JSON.stringify(conf));
fs.writeFileSync(path.join(__dirname, KIND === 'hazard' ? 'personal-hazard.json' : 'personal-threshold.json'), JSON.stringify(out, null, 1));
