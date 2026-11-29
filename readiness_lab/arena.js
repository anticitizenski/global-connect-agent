/* Arena: endless honest self-improvement on fresh synthetic markets.
 * Every round: a new population (rich world, market mix drifts), the fixed BASELINE and the current CHAMPION run on the
 * same people (common random numbers), so their difference is the champion's out-of-sample uplift (the champion was
 * chosen before this population existed). One CHALLENGER (champion with one knob moved) is tested sequentially: each
 * round adds one more population to its evidence. It replaces the champion only when the lower 95% bound of its paired
 * revenue gain is above +0.3% (at least 4 populations), with no violations and no extra opt-outs; it is dropped when the
 * upper bound falls below +0.3% or after 8 populations. Nothing here is faked: if nothing beats the champion, the
 * uplift stays where it is.
 * Browser/Worker global RLA, Node require. Offline only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.RLA = factory(root.RL);
})(typeof self !== 'undefined' ? self : this, function (RL) {
'use strict';
const RLP = RL.RLP;
const GRID = {
  'decision.theta1': [0.35, 0.45, 0.55, 0.65], 'decision.theta21': [0.05, 0.12, 0.2], 'decision.kappa': [0.3, 0.6, 1.0],
  'decision.endgameDay': [16, 18, 20], 'decision.endgameTheta': [0.05, 0.1, 0.2], 'decision.maxObjDebt': [0.1, 0.2, 0.35, 0.5],
  'weights.T': [0.5, 0.7, 0.9, 1.2], 'weights.b0': [1.6, 2.0, 2.4], 'weights.B': [0.7, 1.0, 1.4], 'weights.S': [0.2, 0.35, 0.6],
  'offer.maxReminders': [1, 2, 3], 'offer.affordPhi': [0.4, 0.55, 0.7], 'offer.maxCounters': [0, 1, 2],
  'cadence.gapReply': [1, 2, 3], 'cadence.gapNoReply': [1, 2, 3], 'cadence.maxUnanswered': [2, 3, 4, 6], 'discovery.questionsPerCall': [2, 3, 4],
};
const LABEL = {
  'decision.theta1': 'порог в день 1', 'decision.theta21': 'порог в день 21', 'decision.kappa': 'осторожность κ', 'decision.endgameDay': 'финальный круг с дня',
  'decision.endgameTheta': 'порог финального круга', 'decision.maxObjDebt': 'допуск возражений', 'weights.T': 'вес тайминга', 'weights.b0': 'база скорера',
  'weights.B': 'штраф за возражения', 'weights.S': 'вес сигналов покупки', 'offer.maxReminders': 'напоминаний после «подумаю»', 'offer.affordPhi': 'порог «бюджет тянет»',
  'offer.maxCounters': 'контрофферов', 'cadence.gapReply': 'пауза после ответа', 'cadence.gapNoReply': 'пауза после молчания', 'cadence.maxUnanswered': 'молчаний до спячки', 'discovery.questionsPerCall': 'вопросов за звонок',
};
const pctS = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
const get = (c, k) => k.split('.').reduce((o, p) => o[p], c);
const set = (c, k, v) => { const [g, f] = k.split('.'); c[g][f] = v; };
const clone = o => JSON.parse(JSON.stringify(o));
const TQ = [12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23]; // t(0.975, df = 1..10)
const tq = df => df >= 1 && df <= TQ.length ? TQ[df - 1] : 2.2;
const OUT_LABEL = { won: 'купил', lost: 'отказ', optout: 'отписался', disqualified: 'дисквалифицирован', negotiating: 'переговоры', offered: 'оффер висит', nurturing: 'прогрев', qualified: 'квалифицирован', contacted: 'контакт', ready: 'готов', new: 'не трогали', dnc: 'без согласий' };

function createArena(o = {}) {
  const S = { round: 0, n: o.n || 500, cur: null, seedBase: o.seedBase || 1000 + Math.floor(Math.random() * 89000), baseName: o.base || 'v24', cache: {}, seeds: [], acceptedLog: [], tried: 0 };
  S.base = RL.preset(S.baseName); S.champ = clone(S.base); S.rand = RLP.rng(S.seedBase * 7 + 1);
  const runOn = (cfg, seed) => RL.run(seed, cfg, { world: 'rich', n: S.n, mix: RLP.randomMix(seed) });
  const sum = res => { const k = res.kpi; return { rev: k.revenue, conv: k.conversion, tix: k.tickets, oo: k.optouts, viol: k.violations + k.violationsMajor, offers: k.offered }; };
  function champDiff() { return Object.keys(GRID).filter(k => get(S.champ, k) !== get(S.base, k)).map(k => ({ k, label: LABEL[k], from: get(S.base, k), to: get(S.champ, k) })); }
  function challenger() {
    const keys = Object.keys(GRID), k = keys[Math.floor(S.rand() * keys.length)], vals = GRID[k], cur = get(S.champ, k);
    let i = vals.indexOf(cur), v;
    if (i < 0) v = vals[Math.floor(S.rand() * vals.length)];
    else { const j = Math.max(0, Math.min(vals.length - 1, i + (S.rand() < 0.5 ? -1 : 1))); v = vals[j === i ? (i === 0 ? 1 : i - 1) : j]; }
    const c = clone(S.champ); set(c, k, v); return { cfg: c, k, from: cur, to: v };
  }
  function profile(personas) {
    const st = RLP.popStats(personas), n = personas.length, sh = arr => arr.map(([k, c]) => [k, Math.round(100 * c / n)]);
    return { n, temperament: sh(st.temperament), segment: sh(st.segment), cities: st.city.slice(0, 4).map(([k, c]) => [k, c]), region: sh(st.region), medBudget: st.bySeg };
  }
  function feed(res) { // a few real conversations from the champion's run on this population
    const L = res.leads, P = res.personas, pickL = [];
    const won = L.filter(l => l.stage === 'won' && l.log.length > 4), lost = L.filter(l => l.stage === 'lost' && l.offer), other = L.filter(l => (l.stage === 'optout' || l.stage === 'negotiating' || l.stage === 'disqualified') && l.log.length > 2);
    const r = RLP.rng(S.round * 31 + S.seedBase);
    for (const arr of [won, lost, other]) if (arr.length) pickL.push(arr[Math.floor(r() * arr.length)]);
    return pickL.map(l => ({ lead: l.leadId, name: l.name, who: RLP.describe(P[l.idx]), outcome: OUT_LABEL[l.stage] || l.stage, revenue: l.stage === 'won' ? l.order.q.total : 0,
      lines: l.log.slice(0, 16).map(e => ({ d: e.d, ch: e.ch, dir: e.dir, text: e.text, tag: e.tag })) }));
  }
  function step() {
    const r = ++S.round, seed = S.seedBase * 1000 + r;
    const resB = runOn(S.base, seed), resC = runOn(S.champ, seed);
    const b = sum(resB), c = sum(resC);
    S.cache[seed] = c; S.seeds.push(seed);
    if (!S.cur) { // a new challenger: start its evidence with the two previous populations (champion results are cached)
      const ch = challenger(); S.tried++; S.cur = { ...ch, start: r, pairs: [] };
      for (const sd of S.seeds.slice(-3, -1)) S.cur.pairs.push({ sd, x: sum(runOn(ch.cfg, sd)), cc: S.cache[sd] || sum(runOn(S.champ, sd)) });
    }
    const cur = S.cur;
    cur.pairs.push({ sd: seed, x: sum(runOn(cur.cfg, seed)), cc: c });
    const d = cur.pairs.map(p => (p.x.rev - p.cc.rev) / p.cc.rev), n = d.length, mean = d.reduce((a, v) => a + v, 0) / n;
    const sd = n > 1 ? Math.sqrt(d.reduce((a, v) => a + (v - mean) * (v - mean), 0) / (n - 1)) : Infinity, half = n > 1 ? tq(n - 1) * sd / Math.sqrt(n) : Infinity;
    const lo = mean - half, hi = mean + half, wins = cur.pairs.filter(p => p.x.rev > p.cc.rev).length;
    const ooX = cur.pairs.reduce((a, p) => a + p.x.oo, 0) / n, ooC = cur.pairs.reduce((a, p) => a + p.cc.oo, 0) / n, viol = cur.pairs.some(p => p.x.viol > 0);
    let status = 'testing', why = `проверяется: ${n} популяций, ${pctS(mean)} (интервал ${pctS(lo)}…${pctS(hi)})`;
    if (viol) { status = 'rejected'; why = 'есть нарушения'; }
    else if (n >= 3 && ooX > ooC + 2) { status = 'rejected'; why = `больше отписок: ${ooX.toFixed(1)} против ${ooC.toFixed(1)}`; }
    else if (n >= 4 && lo > 0.003) { status = 'accepted'; why = `доказано: ${pctS(mean)}, нижняя граница ${pctS(lo)} на ${n} популяциях`; }
    else if (n >= 3 && hi < 0.003) { status = 'rejected'; why = `не помогает: верхняя граница ${pctS(hi)}`; }
    else if (n >= 8) { status = 'rejected'; why = `не доказано за 8 популяций: ${pctS(mean)} (${pctS(lo)}…${pctS(hi)})`; }
    if (status === 'accepted') { S.champ = cur.cfg; S.cache = {}; for (const p of cur.pairs) S.cache[p.sd] = p.x; S.acceptedLog.push({ r, k: cur.k, label: LABEL[cur.k], from: cur.from, to: cur.to, meanRel: mean, lo }); }
    if (status !== 'testing') S.cur = null;
    return { r, seed, n: S.n, profile: profile(resC.personas), base: b, champ: c, upliftPct: (c.rev - b.rev) / b.rev * 100, champIsBase: JSON.stringify(S.champ) === JSON.stringify(S.base) && S.acceptedLog.length === 0,
      chall: { k: cur.k, label: LABEL[cur.k], from: cur.from, to: cur.to, n, meanRelPct: mean * 100, loPct: lo * 100, hiPct: hi * 100, wins, status, accepted: status === 'accepted', why },
      champDiff: champDiff(), acceptedLog: S.acceptedLog.slice(), tried: S.tried, feed: feed(resC) };
  }
  return { step, state: S, champDiff, champion: () => clone(S.champ) };
}
/* honest summary of out-of-sample uplifts: only rounds where the champion already differed from the baseline */
function verdict(rounds) {
  const xs = rounds.filter(x => !x.champIsBase).map(x => x.upliftPct);
  if (!xs.length) return { state: 'none', n: 0, text: 'Чемпион пока совпадает с исходной версией: рост 0% по определению.' };
  const n = xs.length, m = xs.reduce((a, v) => a + v, 0) / n, sd = n > 1 ? Math.sqrt(xs.reduce((a, v) => a + (v - m) * (v - m), 0) / (n - 1)) : 0;
  const t = n >= 30 ? 1.96 : [12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.20, 2.18, 2.16, 2.14, 2.13, 2.12, 2.11, 2.10, 2.09, 2.09, 2.08, 2.07, 2.07, 2.06, 2.06, 2.06, 2.05, 2.05, 2.05][Math.max(0, n - 2)] || 2.05;
  const half = n > 1 ? t * sd / Math.sqrt(n) : Infinity, lo = m - half, hi = m + half;
  const state = n < 3 ? 'early' : lo > 0 ? 'up' : hi < 0 ? 'down' : 'flat';
  const f = v => (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
  const text = state === 'early' ? `Мало данных: ${n} раунд(а) с новым чемпионом, среднее ${f(m)}.`
    : state === 'up' ? `Рост подтверждён: ${f(m)} к исходной версии на новых популяциях (95% интервал ${f(lo)}…${f(hi)}, раундов ${n}).`
    : state === 'down' ? `Стало хуже: ${f(m)} (95% интервал ${f(lo)}…${f(hi)}).`
    : `Роста нет: ${f(m)}, разница в пределах шума (95% интервал ${f(lo)}…${f(hi)}, раундов ${n}).`;
  return { state, n, mean: m, lo, hi, text };
}
return { createArena, verdict, GRID, LABEL };
});
