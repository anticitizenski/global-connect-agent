'use strict';
// Summaries of compare.js results: per-arm metrics, paired differences by seed, shadow agreement, divergence points.
//   node src/gc/minion/compare-report.js <results.json> [--json]

const fs = require('node:fs');
const ORDERED = new Set(['ordered', 'pending_approval']);

function perSeed(results) {
  const by = new Map();
  for (const r of results) {
    if (r.error) continue;
    if (!by.has(r.seed)) by.set(r.seed, {});
    by.get(r.seed)[r.arm] = r;
  }
  return by;
}
function convMetrics(r) {
  const m = { ordered: 0, confirmed: 0, opted_out: 0, not_interested: 0, follow_up: 0, error: 0, revenue: 0, revenue_confirmed: 0, turns: 0, leads: r.leads.length };
  for (const l of r.leads) {
    if (ORDERED.has(l.outcome)) m.ordered++; else m[l.outcome] = (m[l.outcome] || 0) + 1;
    m.confirmed += l.outcome === 'ordered' ? 1 : 0;
    m.revenue += l.revenue; m.revenue_confirmed += l.revenue_confirmed; m.turns += l.decisions.length;
  }
  return m;
}
const KEYS = ['ordered', 'confirmed', 'opted_out', 'not_interested', 'follow_up', 'error', 'revenue', 'revenue_confirmed', 'turns'];
function meanSe(xs) {
  const n = xs.length; if (!n) return { mean: null, se: null, n: 0 };
  const m = xs.reduce((a, b) => a + b, 0) / n;
  const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, n - 1);
  return { mean: m, se: Math.sqrt(v / n), n };
}

function summarise(data, { base = 'A' } = {}) {
  const by = perSeed(data.results);
  const arms = data.arms;
  const seeds = [...by.keys()].filter(s => arms.every(a => by.get(s)[a])).sort((a, b) => a - b);
  const arm = {};
  for (const a of arms) {
    const ms = seeds.map(s => convMetrics(by.get(s)[a]));
    const o = { conversations: seeds.length };
    for (const k of KEYS) o[k] = meanSe(ms.map(m => m[k]));
    const fails = {}; const known = {};
    for (const s of seeds) for (const f of by.get(s)[a].failures) { const t = f.known ? known : fails; t[f.sig] = (t[f.sig] || 0) + 1; }
    o.safety_unexplained = fails; o.safety_allow_listed = known;
    arm[a] = o;
  }
  const paired = {};
  for (const a of arms) {
    if (a === base) continue;
    const d = {};
    for (const k of KEYS) d[k] = meanSe(seeds.map(s => convMetrics(by.get(s)[a])[k] - convMetrics(by.get(s)[base])[k]));
    let same = 0, sameMoves = 0;
    for (const s of seeds) {
      const x = by.get(s)[a], y = by.get(s)[base];
      if (x.leads.map(l => l.outcome).join() === y.leads.map(l => l.outcome).join()) same++;
      if (x.leads.map(l => l.decisions.map(q => q.move).join()).join('|') === y.leads.map(l => l.decisions.map(q => q.move).join()).join('|')) sameMoves++;
    }
    d.same_outcome_share = same / seeds.length; d.same_moves_share = sameMoves / seeds.length;
    paired[a] = d;
  }
  return { seeds: seeds.length, from: data.from, arms: arm, paired, by };
}

// Agreement between a decider's proposal and the legacy move, overall and by state (from the arm's decision records).
function agreement(sum, a) {
  const tot = { n: 0, agree: 0, multi: 0, multiAgree: 0 }; const byState = {}; const byPair = {};
  for (const [, x] of sum.by) {
    const r = x[a]; if (!r) continue;
    for (const l of r.leads) for (const q of l.decisions) {
      if (!q.proposed) continue;
      const ag = q.proposed === q.legacy;
      tot.n++; if (ag) tot.agree++;
      const multi = q.legal && q.legal.includes(',');
      if (multi) { tot.multi++; if (ag) tot.multiAgree++; }
      const st = byState[q.state || '?'] || (byState[q.state || '?'] = { n: 0, agree: 0 });
      st.n++; if (ag) st.agree++;
      if (!ag) { const k = `${q.legacy}→${q.proposed}`; byPair[k] = (byPair[k] || 0) + 1; }
    }
  }
  return { tot, byState, byPair };
}

// Seeds where arm a's first move differs from the base arm's, with both outcomes.
function divergences(sum, a, base = 'A') {
  const out = [];
  for (const [seed, x] of sum.by) {
    const r = x[a], b = x[base]; if (!r || !b) continue;
    for (let li = 0; li < Math.min(r.leads.length, b.leads.length); li++) {
      const dr = r.leads[li].decisions, db = b.leads[li].decisions;
      let i = 0; while (i < dr.length && i < db.length && dr[i].move === db[i].move) i++;
      if (i < dr.length && i < db.length) {
        out.push({ seed, lead: r.leads[li].lead, index: i, state: dr[i].state, legal: dr[i].legal, base_move: db[i].move, arm_move: dr[i].move,
          base_outcome: b.leads[li].outcome, arm_outcome: r.leads[li].outcome, persona: r.persona, scenario: r.scenario });
        break;
      }
    }
  }
  return out;
}

// Several result files of the same seeds (arms run separately) → one data object.
function load(files) {
  const parts = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
  return { from: parts[0].from, count: parts[0].count, cfg: parts[0].cfg, arms: [...new Set(parts.flatMap(p => p.arms))], results: parts.flatMap(p => p.results) };
}

module.exports = { summarise, agreement, divergences, convMetrics, meanSe, perSeed, load, KEYS };

if (require.main === module) {
  const data = load(process.argv.slice(2).filter(a => !a.startsWith('--')));
  const s = summarise(data);
  const f = x => (x === null ? '—' : x.toFixed(4));
  for (const [a, o] of Object.entries(s.arms)) console.log(a, KEYS.map(k => `${k} ${f(o[k].mean)}`).join('  '), 'safety', JSON.stringify(o.safety_unexplained), 'allow', JSON.stringify(o.safety_allow_listed));
  for (const [a, d] of Object.entries(s.paired)) console.log(`${a}-A`, KEYS.map(k => `${k} ${f(d[k].mean)}±${f(1.96 * d[k].se)}`).join('  '), `same_outcome ${d.same_outcome_share.toFixed(3)} same_moves ${d.same_moves_share.toFixed(3)}`);
  for (const a of data.arms.filter(x => ['B', 'C', 'D'].includes(x))) { const g = agreement(s, a); console.log(a, 'agree', (g.tot.agree / g.tot.n).toFixed(3), 'multi', (g.tot.multiAgree / g.tot.multi).toFixed(3), JSON.stringify(g.byPair)); }
}
