/* Experience: the agent thinks over every batch of conversations three times and keeps what is proven.
 *  Pass 1 «Что произошло»: counts what people said and how the conversations ended.
 *  Pass 2 «Почему так вышло»: credit assignment, e.g. how many people with an unresolved objection bought vs those
 *          whose objection was answered; at what day people of each decision style said yes.
 *  Pass 3 «Что меняю»: evidence is added up across batches. A difference that is statistically significant (|z| ≥ 2)
 *          becomes a candidate lesson; each candidate is then tested ALONE on new simulated people (same people with and
 *          without it, sequential 95% interval) and is applied only when the lower bound of its gain is above zero.
 *          Rules (consent, explicit yes, one order, server price) are never learned.
 * Learns only from what the agent observed (its own conversations), never from the simulator's hidden truth.
 * Browser global RLX, Node require. Offline only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.RLX = factory(root.RL);
})(typeof self !== 'undefined' ? self : this, function (RL) {
'use strict';
const RLP = RL.RLP, OBJ = RLP.OBJ, SIG = RLP.SIGNALS;
const sigByText = {}; for (const k in SIG) sigByText[SIG[k][0]] = k;
const objByText = {}; for (const c in OBJ) objByText[OBJ[c].ask] = c;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const lg = p => { p = clamp(p, 0.01, 0.99); return Math.log(p / (1 - p)); };
const pc = x => Math.round(x * 100) + '%';
const SIG_RU = { asks_price: 'спросил цену', asks_how_to_pay: 'спросил, как оплатить', names_dates: 'назвал даты', mentions_team: 'упомянул команду', asks_hotel: 'спросил про отель', asks_refund: 'спросил про возврат', inbound_ask: 'написал сам' };
const TQ = [12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.20, 2.18];

function newMemory() { return { v: 2, batches: 0, conversations: 0, human: 0, lessons: {}, diary: [], testing: null, applied: [], rejected: [] }; }
const z2 = (a, n1, b, n2) => { const p = (a + b) / Math.max(1, n1 + n2), se = Math.sqrt(Math.max(1e-9, p * (1 - p) * (1 / Math.max(1, n1) + 1 / Math.max(1, n2)))); return (a / Math.max(1, n1) - b / Math.max(1, n2)) / se; };

/* pass 1 + 2 on a list of finished conversations (engine leads or chat leads with tagged log lines) */
function observe(leads) {
  const o = { n: 0, replied: 0, offers: 0, won: 0, revenue: 0, sig: {}, obj: {}, time: {}, cal: { p: 0, y: 0, n: 0 }, miss: { convs: 0, withMiss: 0 }, objRaised: {}, lost: {} };
  for (const l of leads) {
    if (l.stage === 'dnc') continue;
    o.n++;
    const log = l.log || [], won = l.stage === 'won';
    if (log.some(e => e.dir === 'in' && e.tag !== 'silence')) o.replied++;
    if (won) { o.won++; o.revenue += l.order ? l.order.q.total : 0; }
    if (l.stage === 'lost' && l.lostReason) o.lost[l.lostReason] = (o.lost[l.lostReason] || 0) + 1;
    const offDay = l.offer ? l.offer.day : 99;
    const seen = new Set(); for (const e of log) { const k = e.sig || (e.tag === 'signal' ? sigByText[e.text] : null); if (k && e.d <= offDay) seen.add(k); }
    for (const k of seen) { const s = o.sig[k] = o.sig[k] || { n: 0, won: 0 }; s.n++; if (won) s.won++; }
    const raised = new Set(); for (const e of log) { const c = e.obj || (e.tag === 'objection' ? objByText[e.text] : null); if (c && e.d <= offDay) raised.add(c); }
    for (const c of raised) o.objRaised[c] = (o.objRaised[c] || 0) + 1;
    if (l.offer) {
      o.offers++;
      for (const c of raised) { const open = !!(l.obj && l.obj[c] && l.obj[c].open), s = o.obj[c] = o.obj[c] || { openN: 0, openWon: 0, resN: 0, resWon: 0 }; if (open) { s.openN++; if (won) s.openWon++; } else { s.resN++; if (won) s.resWon++; } }
      const t = l.known && l.known.timing && (!l.src || !l.src.timing || l.src.timing.d <= offDay) ? l.known.timing : null;
      if (t && t !== 'never') (o.time[t] = o.time[t] || []).push([offDay, won ? 1 : 0]);
      if (l.offer.P != null) { o.cal.p += l.offer.P; o.cal.y += won ? 1 : 0; o.cal.n++; }
    }
    if (log.some(e => e.dir === 'out' && e.tag === 'discover')) { o.miss.convs++; if (log.some(e => e.tag === 'miss')) o.miss.withMiss++; }
  }
  return o;
}

/* add a batch to the evidence kept in memory */
function accumulate(mem, o, human) {
  const L = mem.lessons, get = (id, init) => (L[id] = L[id] || { id, acc: init(), batches: 0, dirs: [] });
  for (const k in o.sig) { const x = get('sig:' + k, () => ({ n: 0, won: 0 })); x.acc.n += o.sig[k].n; x.acc.won += o.sig[k].won; }
  const all = get('sig:*', () => ({ n: 0, won: 0 })); for (const k in o.sig) { all.acc.n += o.sig[k].n; all.acc.won += o.sig[k].won; }
  for (const c in o.obj) { const x = get('obj:' + c, () => ({ openN: 0, openWon: 0, resN: 0, resWon: 0 })); for (const f of ['openN', 'openWon', 'resN', 'resWon']) x.acc[f] += o.obj[c][f]; }
  for (const t in o.time) { const x = get('time:' + t, () => ({ ev: [] })); x.acc.ev.push(...o.time[t]); if (x.acc.ev.length > 600) x.acc.ev.splice(0, x.acc.ev.length - 600); }
  const cal = get('cal', () => ({ p: 0, y: 0, n: 0 })); cal.acc.p += o.cal.p; cal.acc.y += o.cal.y; cal.acc.n += o.cal.n;
  const q = get('qpc', () => ({ convs: 0, withMiss: 0 })); q.acc.convs += o.miss.convs; q.acc.withMiss += o.miss.withMiss;
  if (human) mem.human += o.n; else mem.batches++;
  mem.conversations += o.n;
}

/* pass 2: turn evidence into hypotheses; significant ones become candidates for testing */
const ST = { hyp: 'гипотеза', none: 'не важно', cand: 'кандидат', test: 'проверяется', applied: 'применено', rejected: 'отклонено' };
function consolidate(mem) {
  const L = mem.lessons, out = [];
  const allSig = L['sig:*'] ? L['sig:*'].acc : { n: 0, won: 0 };
  for (const id in L) {
    const x = L[id], a = x.acc; let ev = null;
    if (id.startsWith('sig:') && id !== 'sig:*') {
      const k = id.slice(4), restN = allSig.n - a.n, restW = allSig.won - a.won, r = a.n ? a.won / a.n : 0, rr = restN ? restW / restN : 0, z = z2(a.won, a.n, restW, restN);
      const m = rr ? Math.round(clamp(r / rr, 0.6, 1.8) * 20) / 20 : 1;
      ev = { n: a.n, enough: a.n >= 30, sig: Math.abs(z) >= 2 && Math.abs(m - 1) >= 0.1, z, effect: m,
        why: `«${SIG_RU[k] || k}» до оффера: купили ${pc(r)} (n = ${a.n}), после других сигналов ${pc(rr)} (z = ${z.toFixed(1)})`, what: `вес сигнала ×${m.toFixed(2)}` };
    } else if (id.startsWith('obj:')) {
      const c = id.slice(4), wo = a.openN ? a.openWon / a.openN : 0, wr = a.resN ? a.resWon / a.resN : 0, sev = OBJ[c].sev, z = z2(a.resWon, a.resN, a.openWon, a.openN);
      const nsev = z >= 2 ? Math.min(0.9, sev + 0.2) : z <= -1 ? Math.max(0.05, sev - 0.1) : sev;
      ev = { n: Math.min(a.openN, a.resN), enough: a.openN >= 15 && a.resN >= 15, sig: (z >= 2 || z <= -2) && nsev !== sev, z, effect: Math.round(nsev * 100) / 100,
        why: `«${OBJ[c].label}»: неснятым купили ${pc(wo)} (n = ${a.openN}), снятым ${pc(wr)} (n = ${a.resN}, z = ${z.toFixed(1)})`,
        what: nsev > sev ? `считать тяжелее: ${sev} → ${nsev.toFixed(2)}, снимать до оффера` : `почти не мешает: ${sev} → ${nsev.toFixed(2)}` };
    } else if (id.startsWith('time:')) {
      const t = id.slice(5), e = a.ev; let best = null;
      for (let D = 5; D <= 19; D++) {
        const b = e.filter(q => q[0] < D), f = e.filter(q => q[0] >= D); if (b.length < 15 || f.length < 15) continue;
        const wb = b.reduce((u, q) => u + q[1], 0), wf = f.reduce((u, q) => u + q[1], 0), z = z2(wf, f.length, wb, b.length);
        if (wb / b.length < 0.3 && z >= 2 && (!best || z > best.z)) best = { D, rb: wb / b.length, rf: wf / f.length, nb: b.length, nf: f.length, z };
      }
      ev = best ? { n: e.length, enough: true, sig: true, z: best.z, effect: best.D, why: `«${RL.ARCH_LABEL[t]}»: до дня ${best.D} купили ${pc(best.rb)} (n = ${best.nb}), с дня ${best.D} ${pc(best.rf)} (n = ${best.nf}, z = ${best.z.toFixed(1)})`, what: `не предлагать раньше дня ${best.D}` }
        : { n: e.length, enough: e.length >= 40, sig: false, z: 0, effect: null, why: `«${RL.ARCH_LABEL[t]}»: ${e.length} офферов, явного порога по дням нет`, what: 'ничего не меняю' };
    } else if (id === 'cal' && a.n) {
      const pp = a.p / a.n, yy = a.y / a.n, z = (yy - pp) / Math.sqrt(Math.max(1e-6, pp * (1 - pp) / a.n)), shift = Math.round(clamp(0.7 * (lg(yy) - lg(pp)), -1, 1) * 20) / 20;
      ev = { n: a.n, enough: a.n >= 60, sig: Math.abs(z) >= 2 && Math.abs(yy - pp) > 0.04, z, effect: shift, why: `обещал в среднем ${pc(pp)}, купили ${pc(yy)} (n = ${a.n} офферов)`, what: `база скорера ${shift >= 0 ? '+' : ''}${shift.toFixed(2)}` };
    } else if (id === 'qpc' && a.convs) {
      const r = a.withMiss / a.convs;
      ev = { n: a.convs, enough: a.convs >= 60, sig: r > 0.25, z: 0, effect: -1, why: `вопросы натыкаются на неснятое возражение в ${pc(r)} разговоров`, what: 'задавать на один вопрос меньше за звонок' };
    }
    if (!ev) continue;
    const prev = x.status; x.ev = ev;
    if (x.status === ST.applied || x.status === ST.rejected || x.status === ST.test) continue; // decided or under test: keep
    x.status = !ev.enough ? ST.hyp : ev.sig ? ST.cand : ST.none;
    if (prev !== x.status) out.push(x);
  }
  return out;
}
function activeLessons(mem) { return Object.values(mem.lessons).filter(x => x.status === ST.applied && x.fx != null); }

function buildLessons(cfg, list) {
  const c = JSON.parse(JSON.stringify(cfg)), LS = { sigW: {}, objSev: {}, minOfferDay: {} };
  for (const x of list) {
    const [kind, key] = x.id.split(':'), v = x.fx;
    if (kind === 'sig') LS.sigW[key] = v; else if (kind === 'obj') LS.objSev[key] = v; else if (kind === 'time') LS.minOfferDay[key] = v;
    else if (x.id === 'cal') c.weights.b0 = Math.round((c.weights.b0 + v) * 100) / 100;
    else if (x.id === 'qpc') c.discovery.questionsPerCall = Math.max(1, c.discovery.questionsPerCall + v);
  }
  if (Object.keys(LS.objSev).length) { const full = {}; for (const k in OBJ) full[k] = OBJ[k].sev; LS.objSev = Object.assign(full, LS.objSev); } else delete LS.objSev;
  c.lessons = LS; return c;
}
/* the cfg the agent actually uses: only lessons proven on new people */
function applyLessons(cfg, mem) { return buildLessons(cfg, mem ? activeLessons(mem) : []); }

/* pass 3: test one candidate at a time on new simulated people (paired, sequential), apply only if proven */
function validate(mem, baseCfg, seeds, n) {
  const L = mem.lessons;
  if (!mem.testing) {
    const cands = Object.values(L).filter(x => x.status === ST.cand && x.ev && x.ev.effect != null).sort((a, b) => Math.abs(b.ev.z) - Math.abs(a.ev.z));
    if (!cands.length) return null;
    const x = cands[0]; x.status = ST.test; x.fx = x.ev.effect; mem.testing = { id: x.id, diffs: [], what: x.ev.what };
  }
  const T = mem.testing, x = L[T.id], applied = activeLessons(mem);
  for (const sd of seeds) {
    const opts = { world: 'rich', n: n || 400, mix: RLP.randomMix(sd) };
    const a = RL.run(sd, buildLessons(baseCfg, applied), opts).kpi, b = RL.run(sd, buildLessons(baseCfg, [...applied, x]), opts).kpi;
    T.diffs.push({ rel: (b.revenue - a.revenue) / a.revenue, oo: b.optouts - a.optouts, viol: b.violations + b.violationsMajor });
  }
  const d = T.diffs.map(q => q.rel), k = d.length, m = d.reduce((u, v) => u + v, 0) / k;
  const sd = k > 1 ? Math.sqrt(d.reduce((u, v) => u + (v - m) * (v - m), 0) / (k - 1)) : Infinity, half = k > 1 ? (TQ[k - 2] || 2.2) * sd / Math.sqrt(k) : Infinity;
  T.mean = m; T.lo = m - half; T.hi = m + half; T.n = k;
  const oo = T.diffs.reduce((u, q) => u + q.oo, 0) / k;
  let verdict = 'testing';
  if (T.diffs.some(q => q.viol > 0)) verdict = 'rejected';
  else if (k >= 4 && T.lo > 0 && oo <= 2) verdict = 'applied';
  else if ((k >= 4 && T.hi < 0.003) || k >= 12) verdict = 'rejected';
  T.verdict = verdict;
  if (verdict !== 'testing') {
    x.status = verdict === 'applied' ? ST.applied : ST.rejected; x.test = { mean: m, lo: T.lo, hi: T.hi, n: k };
    (verdict === 'applied' ? mem.applied : mem.rejected).push({ id: x.id, what: T.what, mean: m, lo: T.lo, hi: T.hi, n: k, batch: mem.batches });
    mem.testing = null;
  }
  return Object.assign({ id: x.id }, T);
}

/* one learning batch: talk to fresh simulated people with the current experience, think it over three times, test */
function learnBatch(mem, baseCfg, seed, opts = {}) {
  const n = opts.n || 300, popOpts = { world: 'rich', n, mix: RLP.randomMix(seed) };
  const res = RL.run(seed, applyLessons(baseCfg, mem), popOpts);
  const o = observe(res.leads);
  accumulate(mem, o, false);
  const changed = consolidate(mem);
  const T = validate(mem, baseCfg, [seed + 7001, seed + 7002], opts.valN || 400);
  const entry = diaryEntry(mem, o, changed, T, `Пачка ${mem.batches}: ${n} симулированных людей`);
  mem.diary.unshift(entry); if (mem.diary.length > 30) mem.diary.length = 30;
  return { entry, kpi: res.kpi };
}
/* a finished chat conversation with a real person (one lead) */
function learnFromChat(mem, lead) {
  const o = observe([lead]);
  accumulate(mem, o, true);
  const changed = consolidate(mem);
  const entry = diaryEntry(mem, o, changed, null, 'Разбор разговора в чате');
  mem.diary.unshift(entry); if (mem.diary.length > 30) mem.diary.length = 30;
  return entry;
}
function diaryEntry(mem, o, changed, T, title) {
  const p1 = [], p2 = [], p3 = [];
  p1.push(`Разговоров ${o.n}, ответили ${o.replied}, офферов ${o.offers}, купили ${o.won}${o.revenue ? ` на $${Math.round(o.revenue).toLocaleString('en-US')}` : ''}.`);
  const topObj = Object.entries(o.objRaised).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, k]) => `${OBJ[c].label} (${k})`);
  if (topObj.length) p1.push('Чаще всего возражали: ' + topObj.join(', ') + '.');
  const topSig = Object.entries(o.sig).sort((a, b) => b[1].n - a[1].n).slice(0, 3).map(([k, v]) => `${SIG_RU[k] || k} (${v.n})`);
  if (topSig.length) p1.push('Сигналы покупки: ' + topSig.join(', ') + '.');
  const lostTop = Object.entries(o.lost).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, k]) => `${({ price: 'цена', dates: 'даты', objection: 'возражение', not_convinced: 'не убедили', wrong_ticket: 'не тот билет', sold_out: 'нет мест', approval_rejected: 'не одобрили' })[r] || r} ${k}`);
  if (lostTop.length) p1.push('Отказы: ' + lostTop.join(', ') + '.');
  const evs = Object.values(mem.lessons).filter(x => x.ev && x.ev.enough).sort((a, b) => Math.abs(b.ev.z) - Math.abs(a.ev.z)).slice(0, 7);
  for (const x of evs) p2.push(x.ev.why + '.');
  if (!p2.length) p2.push('Пока мало данных, чтобы связывать причины и исходы.');
  for (const x of changed) if (x.status === 'кандидат') p3.push(`Гипотеза стала кандидатом: ${x.ev.why} → ${x.ev.what}. Проверю на новых людях.`); else if (x.status === 'не важно') p3.push(`Проверил данные и отбросил: ${x.ev.why}.`);
  if (T) p3.push(T.verdict === 'applied' ? `Урок доказан и применён: «${T.what}» дал ${sgn(T.mean)} к выручке на новых людях (95% интервал ${sgn(T.lo)}…${sgn(T.hi)}, популяций ${T.n}).`
    : T.verdict === 'rejected' ? `Урок отклонён: «${T.what}» на новых людях ${sgn(T.mean)} (интервал ${sgn(T.lo)}…${sgn(T.hi)}, популяций ${T.n}). Данные говорили одно, проверка другое.`
    : `Проверяю «${T.what}» на новых людях: ${sgn(T.mean)} (интервал ${sgn(T.lo)}…${sgn(T.hi)}, популяций ${T.n}). Пока не применяю.`);
  else if (title.startsWith('Пачка')) p3.push('Кандидатов на проверку нет.');
  const act = activeLessons(mem);
  p3.push(act.length ? `Сейчас применяю ${act.length}: ${act.map(x => x.ev.what).join('; ')}.` : 'Сейчас не применяю ни одного урока: ничего не доказано.');
  return { t: Date.now(), title, p1, p2, p3 };
}
const sgn = v => v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%';

return { newMemory, observe, accumulate, consolidate, applyLessons, buildLessons, activeLessons, validate, learnBatch, learnFromChat, SIG_RU, ST, sgn };
});
