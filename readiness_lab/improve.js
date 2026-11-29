/* Improvement proposals: experiments that look for a better strategy, turned into concrete suggestions with evidence.
 * The same suggestions feed the CRM tab «Улучшения» (via suggestions.json) and the Telegram notifier (notify.js).
 * Every number is a paired comparison on the same simulated people against the current version, with a 95% interval;
 * nothing is suggested as «proven» unless the lower bound is above zero.
 * Browser global RLI (rendering helpers only), Node require (experiments). Offline only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.RLI = factory(root.RL);
})(typeof self !== 'undefined' ? self : this, function (RL) {
'use strict';
const TQ = { 1: 12.71, 2: 4.30, 3: 3.18, 4: 2.78, 5: 2.57, 6: 2.45, 7: 2.36, 8: 2.31, 9: 2.26, 10: 2.23 };
const clone = o => JSON.parse(JSON.stringify(o));
function paired(xs) { const n = xs.length, m = xs.reduce((a, v) => a + v, 0) / n, sd = n > 1 ? Math.sqrt(xs.reduce((a, v) => a + (v - m) * (v - m), 0) / (n - 1)) : 0, h = n > 1 ? (TQ[n - 1] || 2) * sd / Math.sqrt(n) : Infinity; return { mean: m, lo: m - h, hi: m + h, n }; }
const WORLDS = { classic: { world: 'classic' }, rich: { world: 'rich' } };
function kpiOf(k) { return { rev: k.revenue, tix: k.tickets, conv: k.conversion, win: k.winRate, oo: k.optouts, offers: k.offered, early: (k.cats.lost_too_early || 0), late: (k.cats.lost_too_late || 0), missed: k.missed, viol: k.violations + k.violationsMajor }; }
function avg(rows, f) { return rows.reduce((a, r) => a + f(r), 0) / rows.length; }

/* certainty-threshold sweep: constant levels (no endgame) in two decision modes + day schedules, vs the base version */
function thresholdSweep(o = {}) {
  const base = RL.preset(o.base || 'v24'), seeds = o.seeds || [401, 402, 403, 404, 405], n = o.n || 1000, log = o.log || (() => {});
  const levels = o.levels || [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
  const out = { base: base.name, seeds, n, levels, worlds: {}, schedules: {}, t: Date.now() };
  for (const [wName, w] of Object.entries(WORLDS)) {
    const opts = s => Object.assign({ n }, w);
    const baseK = seeds.map(s => kpiOf(RL.run(s, base, opts(s)).kpi));
    const res = { base: summarize(baseK, baseK), constant: { certainty: [], hybrid: [] }, schedule: [] };
    for (const mode of ['certainty', 'hybrid']) for (const th of levels) {
      const c = clone(base); Object.assign(c.decision, { mode, theta1: th, theta21: th, endgameDay: 0 });
      const ks = seeds.map(s => kpiOf(RL.run(s, c, opts(s)).kpi)); res.constant[mode].push(Object.assign({ th }, summarize(ks, baseK)));
      log(`${wName} ${mode} θ=${th}`);
    }
    for (const t1 of [0.35, 0.45, 0.55, 0.65, 0.75]) for (const t21 of [0.05, 0.12, 0.2, 0.3]) {
      const c = clone(base); Object.assign(c.decision, { theta1: t1, theta21: t21 });
      const ks = seeds.map(s => kpiOf(RL.run(s, c, opts(s)).kpi)); res.schedule.push(Object.assign({ t1, t21 }, summarize(ks, baseK)));
      log(`${wName} schedule ${t1}→${t21}`);
    }
    out.worlds[wName] = res;
  }
  return out;
}
function summarize(ks, baseK) {
  const d = paired(ks.map((k, i) => (k.rev - baseK[i].rev) / baseK[i].rev));
  return { rev: avg(ks, k => k.rev), tix: avg(ks, k => k.tix), conv: avg(ks, k => k.conv), win: avg(ks, k => k.win), oo: avg(ks, k => k.oo), offers: avg(ks, k => k.offers), early: avg(ks, k => k.early), late: avg(ks, k => k.late), missed: avg(ks, k => k.missed), viol: ks.reduce((a, k) => a + k.viol, 0), d };
}

/* turn experiment results into proposals the team can act on */
const pc = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
function suggestions(sweep, extra = {}) {
  const S = [], W = sweep.worlds;
  // 1) the best constant certainty level, per world, and whether it is robust across worlds
  const best = {};
  for (const w of Object.keys(W)) for (const mode of ['certainty', 'hybrid']) { const arr = W[w].constant[mode]; const b = arr.reduce((a, r) => r.rev > a.rev ? r : a, arr[0]); best[w + ':' + mode] = b; }
  const lvl = sweep.levels, both = lvl.map(th => { const a = W.classic.constant.hybrid.find(r => r.th === th), b = W.rich.constant.hybrid.find(r => r.th === th); return { th, score: (a.d.mean + b.d.mean) / 2, a, b }; });
  const robust = both.reduce((x, y) => y.score > x.score ? y : x, both[0]);
  const proven = robust.a.d.lo > 0 && robust.b.d.lo > 0;
  S.push({ id: `theta-constant-${robust.th}`, kind: 'threshold', status: proven ? 'доказано' : robust.score > 0 ? 'кандидат' : 'не лучше текущего',
    title: `Порог уверенности: лучший постоянный уровень ${Math.round(robust.th * 100)}%`,
    what: `Заменить расписание порога (${'55% → 12%, финальный круг 10% с 18-го дня'}) на постоянный порог ${Math.round(robust.th * 100)}% в режиме «уверенность + оптимальная остановка».`,
    evidence: [`Классический мир: ${pc(robust.a.d.mean)} к текущей версии (95% интервал ${pc(robust.a.d.lo)}…${pc(robust.a.d.hi)}), win-rate ${Math.round(robust.a.win * 100)}%, офферов ${Math.round(robust.a.offers)}.`,
      `Богатый мир: ${pc(robust.b.d.mean)} (интервал ${pc(robust.b.d.lo)}…${pc(robust.b.d.hi)}), win-rate ${Math.round(robust.b.win * 100)}%, офферов ${Math.round(robust.b.offers)}.`],
    change: { 'decision.theta1': robust.th, 'decision.theta21': robust.th, 'decision.endgameDay': 0 }, effect: { mean: robust.score } });
  // 2) the best day schedule (the current one is 0.55 → 0.12 with endgame), if any beats it on both worlds
  const sch = W.classic.schedule.map(a => { const b = W.rich.schedule.find(r => r.t1 === a.t1 && r.t21 === a.t21); return { t1: a.t1, t21: a.t21, a, b, score: (a.d.mean + b.d.mean) / 2 }; });
  const bs = sch.reduce((x, y) => y.score > x.score ? y : x, sch[0]), bsProven = bs.a.d.lo > 0 && bs.b.d.lo > 0;
  S.push({ id: `theta-schedule-${bs.t1}-${bs.t21}`, kind: 'threshold', status: bs.t1 === 0.55 && bs.t21 === 0.12 ? 'текущее уже лучшее' : bsProven ? 'доказано' : bs.score > 0.002 ? 'кандидат' : 'не лучше текущего',
    title: `Расписание порога: ${Math.round(bs.t1 * 100)}% в день 1 → ${Math.round(bs.t21 * 100)}% в день 21`,
    what: bs.t1 === 0.55 && bs.t21 === 0.12 ? 'Текущее расписание (55% → 12%) лучшее среди 20 проверенных.' : `Поменять порог: день 1 ${Math.round(bs.t1 * 100)}%, день 21 ${Math.round(bs.t21 * 100)}% (сейчас 55% → 12%), финальный круг оставить.`,
    evidence: [`Классический мир: ${pc(bs.a.d.mean)} (интервал ${pc(bs.a.d.lo)}…${pc(bs.a.d.hi)}).`, `Богатый мир: ${pc(bs.b.d.mean)} (интервал ${pc(bs.b.d.lo)}…${pc(bs.b.d.hi)}).`],
    change: { 'decision.theta1': bs.t1, 'decision.theta21': bs.t21 }, effect: { mean: bs.score } });
  // 3) the trade-off the team should know: high thresholds win more of the offers they make but make far fewer offers
  const hi = W.rich.constant.hybrid.find(r => r.th === 0.9) || W.rich.constant.hybrid[W.rich.constant.hybrid.length - 1], lo = W.rich.constant.hybrid.find(r => r.th === robust.th);
  S.push({ id: 'theta-tradeoff', kind: 'insight', status: 'вывод', title: 'Высокий порог ≠ больше продаж',
    what: `При пороге ${Math.round(hi.th * 100)}% win-rate ${Math.round(hi.win * 100)}%, но офферов всего ${Math.round(hi.offers)} и выручка ${pc(hi.d.mean)} к текущей версии. При ${Math.round(robust.th * 100)}%: win-rate ${Math.round(lo.win * 100)}%, офферов ${Math.round(lo.offers)}, выручка ${pc(lo.d.mean)} (богатый мир).`,
    evidence: ['Метрика «процент закрытых офферов» обманчива: её легко поднять, предлагая только самым тёплым. Оптимизируем выручку при нуле нарушений.'], change: null });
  for (const x of extra.items || []) S.push(x);
  return S;
}

/* Telegram text for one proposal (HTML parse mode) */
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function toTelegram(s, siteUrl) {
  const icon = s.status === 'доказано' ? '🟢' : s.status === 'кандидат' ? '🟡' : s.status === 'вывод' ? '💡' : '⚪️';
  return `${icon} <b>${esc(s.title)}</b>\n<i>Статус: ${esc(s.status)}</i>\n\n${esc(s.what)}\n\n${(s.evidence || []).map(e => '• ' + esc(e)).join('\n')}` +
    (s.change ? `\n\n<b>Что поменять в конфиге:</b>\n<code>${esc(Object.entries(s.change).map(([k, v]) => k + ' = ' + v).join('\n'))}</code>` : '') +
    (siteUrl ? `\n\n<a href="${siteUrl}">Открыть CRM → вкладка «Улучшения»</a>` : '');
}
return { thresholdSweep, suggestions, toTelegram, paired };
});
