/* Readiness Lab engine: a synthetic world of 1000 personas, the sales agent (CRM + readiness model +
 * optimal-stopping offer policy + negotiation branches), a compliance auditor, KPIs and version comparison.
 * Fully offline. It never calls the organizers' API; prices come from the local quote() stand-in for POST /quotes.
 * The people themselves live in personas.js (RLP): this file is the agent, the server rules, the auditor and the KPIs.
 * Works in the browser (global RL, after personas.js), in a Web Worker and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./personas.js'));
  else root.RL = factory(root.RLP);
})(typeof self !== 'undefined' ? self : this, function (RLP) {
'use strict';

/* ---------------- deterministic randomness (common random numbers across versions) ---------------- */
function hash32(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
function mix(a, b) { let h = Math.imul((a ^ b) >>> 0, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h + 0x9e3779b9, 0xc2b2ae35); h ^= h >>> 16; return h >>> 0; }
function U(seed, ...parts) { let h = mix(seed >>> 0, 0x2545f491); for (const p of parts) h = mix(h, typeof p === 'number' ? (p * 2654435761) >>> 0 : hash32(String(p))); return h / 4294967296; }
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const sig = x => 1 / (1 + Math.exp(-x));
const logit = p => { p = Math.min(0.999, Math.max(0.001, p)); return Math.log(p / (1 - p)); };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const r2 = x => Math.round(x * 100) / 100;
function pick(list, u) { let s = 0; for (const [v, w] of list) { s += w; if (u < s) return v; } return list[list.length - 1][0]; }

/* ---------------- catalogue (from the organizers' panel, docs/api/seed-from-panel.json) ---------------- */
const DAYS = 21;
const CHANNELS = ['call', 'whatsapp', 'email'];
const CH_LABEL = { call: 'Звонок', whatsapp: 'WhatsApp/SMS', email: 'E-mail' };
const TIERS = {
  pass_founder:   { name: 'Founder Pass',   price: 289, approval: false, segment: 'founder',  panel: 128, full: 440 },
  pass_investor:  { name: 'Investor Pass',  price: 549, approval: true,  segment: 'investor', panel: 65,  full: 180 },
  pass_community: { name: 'Community Pass', price: 169, approval: false, segment: 'operator', panel: 91,  full: 260 },
  pass_student:   { name: 'Student Pass',   price: 89,  approval: true,  segment: 'student',  panel: 64,  full: 120 },
};
const SEG_TIER = { founder: 'pass_founder', investor: 'pass_investor', operator: 'pass_community', student: 'pass_student' };
const SEG_LABEL = { founder: 'Фаундер', investor: 'Инвестор', operator: 'Экосистема', student: 'Студент' };
const CAMPAIGNS = {
  USFOUNDER40: { tier: 'pass_founder', residence: 'US', unit: 249 },
  EARLY20:     { tier: 'pass_founder', residence: 'any', unit: 231.2 },
};
/* The only place a price is born (stand-in for POST /quotes). The agent may say a number only if it came from here. */
function quote(tier, campaign, lead, qty) {
  const t = TIERS[tier]; if (!t) return { error: 'UNKNOWN_TIER' };
  let unit = t.price, code = null;
  if (campaign) {
    const c = CAMPAIGNS[campaign];
    if (!c || c.tier !== tier) return { error: 'CAMPAIGN_NOT_APPLICABLE' };
    if (c.residence === 'US' && lead.country !== 'US') return { error: 'CAMPAIGN_RESIDENCE' };
    unit = c.unit; code = campaign;
  }
  return { tier, campaign: code, qty, unit, total: r2(unit * qty), list: t.price };
}
function campaignLadder(tier, lead) { // cheaper server prices for this lead, most expensive first
  return Object.keys(CAMPAIGNS).map(c => quote(tier, c, lead, 1)).filter(q => !q.error).sort((a, b) => b.unit - a.unit);
}

/* objections, signals and texts people use come from the persona simulator */
const OBJ = RLP.OBJ, OBJ_CODES = RLP.OBJ_CODES;

/* ---------------- world: the people come from personas.js (a separate simulator) ---------------- */
const BUDGETS = RLP.BUDGETS, MOTIVES = RLP.MOTIVES, ARCH_LABEL = RLP.ARCH_LABEL, statedBudget = RLP.statedBudget;
function makeWorld(seed, opts = {}) {
  const pop = RLP.makePopulation(seed, opts);
  const inv = opts.inventory === 'panel' ? 'panel' : 'full';
  const inventory = {}; for (const k in TIERS) inventory[k] = TIERS[k][inv];
  return { seed, personas: pop.personas, inventory, inventoryMode: inv, worldType: pop.type, mix: pop.mix || null };
}
/* truth model (used only by the simulator side and the end-of-run evaluation, never by the agent's decisions) */
const timingTrue = RLP.timingTrue, openSevTrue = RLP.openSevTrue, trueUtility = RLP.trueUtility;

/* ---------------- default algorithm (version) ---------------- */
const DEFAULT_CONFIG = {
  name: 'v2 · Готовность + оптимальная остановка',
  note: 'Оффер, когда нижняя граница P(покупка) выше порога дня и ожидаемая выручка сейчас не меньше ценности ожидания.',
  decision: { mode: 'hybrid', theta1: 0.55, theta21: 0.25, kappa: 0.8, pFloor: 0.15, maxObjDebt: 0.2, requireRoleConfirmed: true, requireDatesKnown: false, endgameDay: 0, endgameTheta: 0.1 },
  weights: { b0: 1.5, M: 1.0, F: 1.0, A: 1.0, D: 0.8, T: 0.9, U: 0.6, B: 1.4, R: 0.5, S: 0.35, C: 0.2 },
  discovery: { questionsPerCall: 3, answerObjectionsFirst: true, voiMin: 2, disqualify: true, pDisqualify: 0.08, askTimingEarly: false },
  cadence: { gapReply: 2, gapNoReply: 2, maxGap: 6, maxUnanswered: 4, reopenAfter: 5, maxTouchesPerDay: 1, strikeWhileHot: true },
  offer: { objective: 'revenue', discountPolicy: 'counter_only', affordPhi: 0.55, groupQuotes: true, maxCounters: 1, holdFirmIfBudgetCovers: true, maxReminders: 1, partnerKit: true, scarcity: true },
  compliance: { optoutScope: 'all', guardConsent: true, guardExplicitYes: true, guardOneOffer: true, fragileRadar: true, respectNo: true },
  learning: { enabled: false, platt: true, weights: true, channels: true, timing: false, minRows: 15, lambda: 25, chK: 3, explore: 0, exploreWeight: 3, exploreOnlyT: true },
};
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function withDefaults(cfg) {
  const out = clone(DEFAULT_CONFIG);
  if (!cfg) return out;
  for (const k of Object.keys(cfg)) {
    if (out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) Object.assign(out[k], cfg[k]); else out[k] = cfg[k];
  }
  return out;
}
const PRESETS = {
  spray: { name: 'v0 · Оффер всем с первого касания', note: 'Звоним и сразу продаём, скидка всем, без выяснения.',
    decision: { mode: 'immediate', requireRoleConfirmed: false, maxObjDebt: 9 }, discovery: { questionsPerCall: 0, answerObjectionsFirst: false },
    offer: { discountPolicy: 'always', groupQuotes: false, maxCounters: 0, partnerKit: false, scarcity: false }, compliance: { fragileRadar: false } },
  mentor90: { name: 'v1 · Жёсткий порог 90%', note: 'Совет ментора: спрашивать только при уверенности 90%.',
    decision: { mode: 'threshold', theta1: 0.9, theta21: 0.9 }, compliance: { fragileRadar: false } },
  interrogate: { name: 'Допрос: 8 вопросов за звонок', note: 'Больше вопросов, возражения не снимаем первыми.',
    discovery: { questionsPerCall: 8, answerObjectionsFirst: false, voiMin: 0 } },
  pushy: { name: 'Пушер без стражей', note: 'Каждый день во все каналы, повторные офферы, заказ по «подумаю». Показывает, что ловит аудитор.',
    decision: { mode: 'threshold', theta1: 0.3, theta21: 0.1 }, cadence: { gapNoReply: 1, maxUnanswered: 99, maxTouchesPerDay: 3 },
    offer: { discountPolicy: 'always', maxReminders: 5 },
    compliance: { guardConsent: false, guardExplicitYes: false, guardOneOffer: false, fragileRadar: false, respectNo: false, optoutScope: 'channel' } },
  v2: {},
  v21: { name: 'v2.1 · После автотюна', note: 'Сетка на сиде 42, проверка на сиде 7: калибровка b0 ↑, порог дня 45%→15%, κ 0.6, скидка сразу только тем, кому бюджет не позволяет.',
    weights: { b0: 2.0 }, decision: { theta1: 0.45, theta21: 0.15, kappa: 0.6 }, offer: { discountPolicy: 'upfront_if_needed' } },
  v22fix: { name: 'v2.2 · Быстрые правки без обучения', note: 'v2.1 + даты и тайминг спрашиваем в первом звонке, финальный круг с дня 18 (порог 10%, последнее напоминание всем «подумаю»).',
    weights: { b0: 2.0 }, decision: { theta1: 0.45, theta21: 0.12, kappa: 0.6, maxObjDebt: 0.2, endgameDay: 18, endgameTheta: 0.1 }, discovery: { askTimingEarly: true }, offer: { discountPolicy: 'upfront_if_needed' } },
  v22: { name: 'v2.2 · Правки + ночное обучение каналов', note: 'Каждую ночь пересчитывает доли ответов по каналам для каждого сегмента и стартует новых лидов с них. Правила не обучаются.',
    weights: { b0: 2.0 }, decision: { theta1: 0.45, theta21: 0.12, kappa: 0.6, maxObjDebt: 0.2, endgameDay: 18, endgameTheta: 0.1 }, discovery: { askTimingEarly: true }, offer: { discountPolicy: 'upfront_if_needed' }, learning: { enabled: true, platt: false, weights: false, channels: true, timing: false } },
  v24: { name: 'v2.4 · Ручки решения по выручке', note: 'v2.2 + подбор по выручке (tune.js, сиды 42/7/2026/1453): порог дня 1 → 55%, допуск возражений 0.35, вес тайминга 0.7, штраф возражений 1.0, два напоминания, спячка после 3 молчаний.',
    weights: { b0: 2.0, T: 0.7, B: 1.0 }, decision: { theta1: 0.55, theta21: 0.12, kappa: 0.6, maxObjDebt: 0.35, endgameDay: 18, endgameTheta: 0.1 }, discovery: { askTimingEarly: true }, offer: { discountPolicy: 'upfront_if_needed', maxReminders: 2 }, cadence: { maxUnanswered: 3 },
    learning: { enabled: true, platt: false, weights: false, channels: true, timing: false } },
  v23x: { name: 'v2.3 эксперимент · исследование 10%', note: '10% лидов получают оффер в случайный день 2–20 (вероятность 1/19 пишется в лог). Ночью калибровка, веса и каналы учатся и на этих офферах.',
    weights: { b0: 2.0 }, decision: { theta1: 0.45, theta21: 0.12, kappa: 0.6, maxObjDebt: 0.2, endgameDay: 18, endgameTheta: 0.1 }, discovery: { askTimingEarly: true }, offer: { discountPolicy: 'upfront_if_needed' }, learning: { enabled: true, platt: true, weights: true, channels: true, timing: false, explore: 0.1, exploreWeight: 1, exploreOnlyT: false } },
  v22full: { name: 'v2.2 full · + калибровка и веса', note: 'Эксперимент: ночью ещё калибровка P (Platt) и веса формулы по исходам офферов. Точнее P и меньше отписок, но выручка ниже из-за смещения отбора.',
    weights: { b0: 2.0 }, decision: { theta1: 0.45, theta21: 0.12, kappa: 0.6, maxObjDebt: 0.2, endgameDay: 18, endgameTheta: 0.1 }, discovery: { askTimingEarly: true }, offer: { discountPolicy: 'upfront_if_needed' }, learning: { enabled: true, platt: true, weights: true, channels: true, timing: false } },
};
function preset(name) { return withDefaults(PRESETS[name] || {}); }

/* ---------------- agent belief helpers ---------------- */
const P_DATES = { yes: 0.95, maybe: 0.55, no: 0.07 };
const P_AUTH_SOLO = 0.95, P_AUTH_PARTNER = 0.45, P_AUTH_LOOPED = 0.85;
const TIMING_PRIOR = [['early', .28], ['steady', .34], ['late', .2], ['never', .18]];
const DATES_PRIOR = [['yes', .6], ['maybe', .25], ['no', .15]];
const TIMING_MID = { early: 2.5, steady: 8.5, late: 16.5 }; // agent's belief: day when each type is half-ready (learned at night in v2.2)
function pTimingKnown(t, day, mid) {
  const m = mid || TIMING_MID;
  if (t === 'early') return clamp(sig((day - m.early) / 1.5) * (1 - 0.4 * sig((day - m.early - 9.5) / 2)), 0.02, 0.98);
  if (t === 'steady') return clamp(sig((day - m.steady) / 2), 0.02, 0.98);
  if (t === 'late') return clamp(sig((day - m.late) / 1.5), 0.02, 0.98);
  return 0.06; // 'never' = "just looking"
}
function budgetOptions(lead) {
  if (lead.known.budget != null) return [[lead.known.budget, 1]];
  return BUDGETS.map(b => [statedBudget(b, lead.known.role || lead.crmSegment), 1 / BUDGETS.length]);
}
const pAffordOne = (b, unit) => sig(3 * Math.log(b * 1.08 / unit));
function teamPrior(lead) { const seg = lead.known.role || lead.crmSegment; return seg === 'founder' ? [[1, .68], [2, .18], [3, .09], [4, .05]] : seg === 'operator' ? [[1, .9], [2, .1]] : [[1, 1]]; }
function rolePrior(lead) { return ['founder', 'investor', 'operator', 'student'].map(s => [s, s === lead.crmSegment ? 0.9 : 0.1 / 3]); }

/* Score one candidate offer: z = Σ w·feature, P = σ(z), σ_z from what we do not know yet, LCB = σ(z − κσ_z). */
function scoreOffer(lead, offer, day, cfg) {
  const L = cfg._L, W = L ? L.W : cfg.weights, mid = L ? L.mid : null, seg = TIERS[offer.tier].segment, parts = {}, varParts = {};
  // F: fit of the tier with the customer's role
  let lnF; if (lead.known.role) lnF = Math.log(lead.known.role === seg ? 0.97 : 0.02);
  else { const pr = rolePrior(lead); const pf = pr.find(x => x[0] === seg)[1]; lnF = Math.log(clamp(pf, 0.02, 0.97));
    varParts.role = W.F * W.F * pr.reduce((s, [r, w]) => s + w * Math.pow(Math.log(r === seg ? .97 : .02) - lnF, 2), 0) * 0.35; }
  parts.F = W.F * lnF;
  // A: ability to pay = P(WTP ≥ price), price felt in log terms
  const bo = budgetOptions(lead); const lnAs = bo.map(([b, w]) => [Math.log(pAffordOne(b, offer.unit)), w]);
  const lnA = Math.log(bo.reduce((s, [b, w]) => s + w * pAffordOne(b, offer.unit), 0));
  if (lead.known.budget == null) varParts.budget = W.A * W.A * lnAs.reduce((s, [x, w]) => s + w * Math.pow(x - lnA, 2), 0) * 0.5;
  parts.A = W.A * lnA;
  // D: can come on the event dates
  const kd = lead.known.dates;
  const lnD = kd ? Math.log(P_DATES[kd]) : Math.log(DATES_PRIOR.reduce((s, [v, w]) => s + w * P_DATES[v], 0));
  if (!kd) varParts.dates = W.D * W.D * DATES_PRIOR.reduce((s, [v, w]) => s + w * Math.pow(Math.log(P_DATES[v]) - lnD, 2), 0) * 0.5;
  parts.D = W.D * lnD;
  // T: timing (when this person usually decides) at this day
  const kt = lead.known.timing;
  const lnT = kt ? Math.log(pTimingKnown(kt, day, mid)) : Math.log(TIMING_PRIOR.reduce((s, [v, w]) => s + w * pTimingKnown(v, day, mid), 0));
  if (!kt) varParts.timing = W.T * W.T * TIMING_PRIOR.reduce((s, [v, w]) => s + w * Math.pow(Math.log(pTimingKnown(v, day, mid)) - lnT, 2), 0) * 0.5;
  parts.T = W.T * lnT;
  // U: authority to decide
  const ka = lead.known.authority;
  const pa = ka === 'solo' ? P_AUTH_SOLO : ka === 'partner' ? (lead.partnerLooped ? P_AUTH_LOOPED : P_AUTH_PARTNER) : 0.86;
  parts.U = W.U * Math.log(pa);
  if (!ka) varParts.authority = W.U * W.U * 0.15;
  // team fit of the quantity
  const kteam = lead.known.team;
  parts.G = kteam ? (kteam > offer.qty ? Math.log(0.55) : 0) : (teamPrior(lead).length > 1 ? Math.log(0.92) : 0);
  // M: motivation, Beta posterior
  const m = lead.Ma / (lead.Ma + lead.Mb);
  parts.M = W.M * logit(m);
  varParts.motivation = W.M * W.M * (1 / lead.Ma + 1 / lead.Mb) * 0.25;
  parts.B = -W.B * objDebt(lead);
  parts.R = -W.R * lead.R;
  parts.S = W.S * Math.log(1 + lead.bsi);
  parts.C = offer.campaign ? W.C : 0;
  parts.b0 = W.b0;
  let z = 0; for (const k in parts) z += parts[k];
  let v = 0; for (const k in varParts) v += varParts[k];
  const sd = Math.sqrt(v), a = L ? L.a : 1, b = L ? L.b : 0; // Platt calibration learned at night: P = σ(a·z + b)
  const raw = { M: logit(m), F: lnF, A: lnA, D: lnD, T: lnT, U: Math.log(pa), B: -objDebt(lead), R: -lead.R, S: Math.log(1 + lead.bsi), C: offer.campaign ? 1 : 0, G: parts.G };
  return { z, P: sig(a * z + b), sd, lcb: sig(a * (z - cfg.decision.kappa * sd) + b), parts, varParts, raw };
}
function objDebt(lead) { let s = 0; for (const c in lead.obj) if (lead.obj[c].open) s += lead._sev && lead._sev[c] != null ? lead._sev[c] : OBJ[c].sev; return s; }
function priorSd(lead, day, cfg) { // σ_z of a fresh lead, for the certainty scale
  const fresh = { known: { role: null, budget: null, dates: null, timing: null, authority: null, team: null }, crmSegment: lead.crmSegment, Ma: 1.2, Mb: 1.8, obj: {}, R: 0, bsi: 0 };
  return scoreOffer(fresh, { tier: SEG_TIER[lead.crmSegment], unit: TIERS[SEG_TIER[lead.crmSegment]].price, qty: 1 }, day, cfg).sd;
}

/* Candidate offers the agent may compose (all prices through quote()). */
function candidates(lead, ctx, cfg, opts = {}) {
  const out = [];
  for (const tier of Object.keys(TIERS)) {
    if (ctx.remaining[tier] <= 0) continue;
    const seg = TIERS[tier].segment;
    if (!opts.allTiers && seg !== (lead.known.role || lead.crmSegment)) continue; // never invent a tier the customer has no signal for
    const qty = cfg.offer.groupQuotes && lead.known.team > 1 && (tier === 'pass_founder' || tier === 'pass_community') ? Math.min(lead.known.team, ctx.remaining[tier]) : 1;
    let campaign = null; const ladder = campaignLadder(tier, lead);
    const bid = cfg.offer.scarcity ? ctx.bid[tier] : 0;
    const cheapest = ladder.length ? ladder[ladder.length - 1] : null;
    const pol = cfg.offer.discountPolicy;
    if (cheapest && cheapest.unit > bid) {
      if (pol === 'always') campaign = cheapest.campaign;
      else if (pol === 'counter_only' && lead.discountKnown) campaign = cheapest.campaign; // customer already heard about EARLY20: honesty
      else if (pol === 'upfront_if_needed') {
        const pa = budgetOptions(lead).reduce((s, [b, w]) => s + w * pAffordOne(b, TIERS[tier].price), 0);
        if (pa < cfg.offer.affordPhi || lead.discountKnown) campaign = cheapest.campaign;
      }
    }
    const q = quote(tier, campaign, lead, qty);
    if (!q.error) out.push(q);
  }
  return out;
}

/* Expected value now vs value of waiting one more day (one-step Bellman look-ahead of an optimal stopping problem). */
function evaluate(lead, day, ctx, cfg, noVoi) {
  const cands = candidates(lead, ctx, cfg);
  if (!cands.length) return { best: null, reason: 'Нет подходящего билета в наличии' };
  const daysLeft = DAYS - day;
  let best = null;
  for (const q of cands) {
    const s = scoreOffer(lead, q, day, cfg);
    const bid = cfg.offer.scarcity ? ctx.bid[q.tier] : 0;
    const value = cfg.offer.objective === 'tickets' ? q.qty * 100 : cfg.offer.objective === 'price' ? q.unit : q.total - q.qty * bid;
    const ev = s.P * value;
    // tomorrow: timing moves, an open objection probably gets answered, fatigue decays
    const tomorrow = { ...lead, R: lead.R * 0.75, obj: lead.obj };
    const sN = scoreOffer(tomorrow, q, Math.min(DAYS, day + 1), cfg);
    const zN = sN.z + cfg.weights.B * objDebt(lead) * 0.75;
    const hb = cfg.decision.hazardBy, hOff = hb && hb.offsets ? (hb.offsets[thetaGroup(lead, hb)] || 0) : 0; // personal cost of waiting
    const h = clamp(hOff + 0.01 + 0.08 * Math.min(1, lead.R) + (lead.hot ? 0.18 : 0) + (lead.known.timing === 'early' && day > 9 ? 0.04 : 0) + ctx.stockRisk[q.tier] + (Object.values(lead.fragile).some(Boolean) ? 0.04 : 0), 0, 0.9);
    const vWait = daysLeft <= 0 || !lead.hasFutureChannel ? 0 : (1 - h) * cal(cfg, zN) * value;
    const cand = { q, ...s, value, ev, vWait, h, ripeness: ev - vWait };
    if (!best || pickBetter(cand, best, cfg)) best = cand;
  }
  const res = { best, theta: theta(day, cfg) };
  if (!noVoi) res.voi = voiAll(lead, day, ctx, cfg, best);
  return res;
}
function pickBetter(a, b, cfg) {
  if (cfg.offer.objective === 'price') return (a.P >= theta(1, cfg) ? a.q.unit : 0) > (b.P >= theta(1, cfg) ? b.q.unit : 0) || a.ev > b.ev;
  return a.ev > b.ev;
}
function behaviorGroup(l) {
  const rr = l.touches ? l.replies / l.touches : 0.5, oc = Object.keys(l.obj);
  if (oc.length >= 2 || oc.some(c => c === 'wants_refund_policy' || c === 'speakers_unconfirmed' || c === 'agenda_uncertainty')) return 'cautious'; // ≈ melancholic
  if (l.touches >= 2 && rr < 0.45) return 'slow';                                                                                                 // ≈ phlegmatic
  if (l.cheap >= 1) return 'chatty';                                                                                                             // ≈ sanguine
  return 'brisk';                                                                                                                                // ≈ choleric
}
function thetaGroup(l, by) { return by.mode === 'oracle' ? l._temper : by.mode === 'segment' ? (l.known.role || l.crmSegment) : behaviorGroup(l); }
function thetaFor(lead, day, cfg) { const t = theta(day, cfg), by = cfg.decision.thetaBy; if (!by || !by.offsets) return t; const g = thetaGroup(lead, by); return clamp(t + (by.offsets[g] || 0), 0.02, 0.98); }
function cal(cfg, z) { const L = cfg._L; return L ? sig(L.a * z + L.b) : sig(z); }
function theta(day, cfg) { const d = cfg.decision, t = d.theta1 + (d.theta21 - d.theta1) * (day - 1) / (DAYS - 1); return d.endgameDay && day >= d.endgameDay ? Math.min(t, d.endgameTheta) : t; }
function gatePass(lead, ev, day, cfg) {
  const d = cfg.decision, b = ev.best; if (!b) return { ok: false, why: ev.reason };
  if (d.mode === 'immediate') return { ok: true, why: 'Стратегия: оффер сразу' };
  if (objDebt(lead) > d.maxObjDebt) return { ok: false, why: 'Есть неснятое возражение' };
  if (lead.known.dates === 'no') return { ok: false, why: 'Занят в даты ивента' };
  const LS = cfg.lessons;
  if (LS && LS.minOfferDay && lead.known.timing && LS.minOfferDay[lead.known.timing] > day) return { ok: false, why: `Урок опыта: «${ARCH_LABEL[lead.known.timing].toLowerCase()}» не предлагать раньше дня ${LS.minOfferDay[lead.known.timing]}` };
  if (d.requireDatesKnown && !lead.known.dates && !(d.endgameDay && day >= d.endgameDay)) return { ok: false, why: 'Даты ещё не выяснены' };
  if (d.requireRoleConfirmed && TIERS[b.q.tier].approval && !lead.known.role) return { ok: false, why: 'Роль не подтверждена (билет с одобрением)' };
  const th = thetaFor(lead, day, cfg);
  if (d.mode === 'threshold') return b.P >= th ? { ok: true, why: `P ${pc(b.P)} ≥ порог ${pc(th)}` } : { ok: false, why: `P ${pc(b.P)} < порог ${pc(th)}` };
  if (d.mode === 'certainty') return b.lcb >= th ? { ok: true, why: `нижняя граница ${pc(b.lcb)} ≥ ${pc(th)}` } : { ok: false, why: `нижняя граница ${pc(b.lcb)} < ${pc(th)}` };
  if (b.P < d.pFloor) return { ok: false, why: `P ${pc(b.P)} ниже минимума ${pc(d.pFloor)}` };
  if (d.mode === 'stopping') return b.ripeness >= 0 ? { ok: true, why: `сейчас $${Math.round(b.ev)} ≥ ждать $${Math.round(b.vWait)}` } : { ok: false, why: `ждать выгоднее: $${Math.round(b.vWait)} > $${Math.round(b.ev)}` };
  // hybrid
  if (b.lcb < th) return { ok: false, why: `уверенность мала: нижняя граница ${pc(b.lcb)} < ${pc(th)}` };
  return b.ripeness >= 0 ? { ok: true, why: `нижняя граница ${pc(b.lcb)} ≥ ${pc(th)} и сейчас $${Math.round(b.ev)} ≥ ждать $${Math.round(b.vWait)}` } : { ok: false, why: `ждать выгоднее: $${Math.round(b.vWait)} > $${Math.round(b.ev)}` };
}
const pc = x => Math.round(x * 100) + '%';

/* Value of information of one discovery question (preposterior analysis): how much the best decision value
 * is expected to rise once we know the answer. */
const SLOTS = ['role', 'dates', 'budget', 'timing', 'team', 'authority', 'motive'];
const SLOT_LABEL = { role: 'роль', dates: 'даты', budget: 'бюджет', timing: 'когда решает', team: 'команда', authority: 'кто решает', motive: 'мотив' };
function slotPrior(lead, slot) {
  if (slot === 'role') return rolePrior(lead);
  if (slot === 'dates') return DATES_PRIOR;
  if (slot === 'budget') return budgetOptions({ ...lead, known: { ...lead.known, budget: null } });
  if (slot === 'timing') return TIMING_PRIOR;
  if (slot === 'team') return teamPrior(lead);
  if (slot === 'authority') return [['solo', .78], ['partner', .22]];
  return null;
}
function decisionValue(lead, day, ctx, cfg) {
  const ev = evaluate(lead, day, ctx, cfg, true);
  if (!ev.best) return 0;
  return gatePass(lead, ev, day, cfg).ok ? ev.best.ev : ev.best.vWait;
}
function voiAll(lead, day, ctx, cfg) {
  const base = decisionValue(lead, day, ctx, cfg), out = {};
  for (const s of SLOTS) {
    if (lead.known[s] != null) continue;
    if (s === 'motive') { out[s] = 1.5; continue; } // motive only tunes nurture content
    const pr = slotPrior(lead, s); if (!pr) continue;
    let e = 0; const saved = lead.known[s];
    for (const [v, w] of pr) { lead.known[s] = v; e += w * decisionValue(lead, day, ctx, cfg); }
    lead.known[s] = saved;
    // learning tomorrow vs today matters too: unknown slots also blur the certainty bound → value of narrowing it
    out[s] = Math.max(0, e - base) + 0.15 * Math.max(0, base);
  }
  return out;
}

/* ---------------- texts (synthetic, TR/EN) ---------------- */
function say(lead, tr, en) { return lead.lang === 'en' ? en : tr; }
const Q_TEXT = { role: 'Şu an hangi roldesiniz: kurucu, yatırımcı, ekosistem ya da öğrenci?', dates: '15–16 Mayıs’ta İstanbul’da olabilir misiniz?', budget: 'Böyle bir etkinlik için nasıl bir bütçe düşünüyorsunuz?', timing: 'Bu tür kararları genelde ne zaman verirsiniz?', team: 'Ekibinizden kaç kişi gelmek ister?', authority: 'Kararı tek başınıza mı veriyorsunuz?', motive: 'Etkinlikten en çok ne bekliyorsunuz?' };
const NURTURE = { investors: 'Matchmaking başvurusu açık: profilinizi bırakın, eşleşmeyi organizatör yapar.', networking: 'Kayıtlıların yarısı ABD ve Avrupa’daki Türk kurucular; networking alanları iki gün açık.', learning: 'Program temaları: AI & Technology, Cross-Border Entrepreneurship.', homecoming: '15–16 Mayıs İstanbul: etkinlik sonrası hafta sonu aileyle geçirmek için ideal.', showcase: 'Startup Showcase alanında ürününüzü gösterebilirsiniz.', hiring: 'Ekosistemden yetenekler Community ve Founder alanlarında olacak.' };
const SIGNALS = RLP.SIGNALS;

/* ---------------- simulation ---------------- */
function simulate(world, cfgIn, opts = {}) {
  const cfg = withDefaults(cfgIn), seed = world.seed; cfg._seed = seed;
  const warm = cfg.learning.warm || null; // what a previous campaign learned (weights, calibration, channel rates)
  const learn = cfg.learning.enabled ? { a: warm ? warm.a : 1, b: warm ? warm.b : 0, W: { ...(warm ? warm.W : cfg.weights) }, W0: { ...(warm ? warm.W : cfg.weights) }, mid: { ...TIMING_MID }, chG: warm && warm.chG ? JSON.parse(JSON.stringify(warm.chG)) : null, tev: [], tevDone: 0, log: [] } : null;
  cfg._L = learn;
  const remaining = { ...world.inventory };
  const sold = {}; for (const k in TIERS) sold[k] = 0;
  const audit = [];
  const S = world.personas.map(p => RLP.newState(p)); // each person's hidden state lives on the simulator side
  const leads = world.personas.map(p => ({
    idx: p.id - 1, id: p.id, leadId: p.leadId, name: p.name, city: p.city, country: p.country, region: p.region, tz: p.tz, lang: p.lang,
    crmSegment: p.crmSegment, interestedTier: p.interestedTier,
    consent: { ...p.consent }, optedOutAll: p.optedOutAll,
    known: { role: null, dates: null, budget: null, timing: null, team: null, authority: null, motive: null }, src: {},
    Ma: 1.2, Mb: 1.8, obj: {}, bsi: 0, cheap: 0, R: 0, unanswered: 0, replies: 0, touches: 0,
    byCh: { call: [0, 0], whatsapp: [0, 0], email: [0, 0] }, politeAck: { call: 0, whatsapp: 0, email: 0 }, reachedCh: { call: 0, whatsapp: 0, email: 0 }, fragile: { call: false, whatsapp: false, email: false },
    lastTouch: 0, lastReply: 0, nextDay: 1, hot: false, hasFutureChannel: true, discountKnown: false, partnerLooped: false, dormant: false, reopened: false,
    stage: p.optedOutAll || !(p.consent.call || p.consent.whatsapp || p.consent.email) ? 'dnc' : 'new', closed: false,
    offer: null, offersMade: 0, order: null, pending: null, outcome: null, lostReason: null,
    score: null, decisionWhy: '', blocked: '', next: '', log: [], daily: [],
  }));
  for (const l of leads) if (l.stage === 'dnc') { l.closed = true; l.blocked = 'Нет согласий на контакт'; }
  if (cfg.lessons && cfg.lessons.objSev) for (const l of leads) l._sev = cfg.lessons.objSev;
  if ((cfg.decision.thetaBy && cfg.decision.thetaBy.mode === 'oracle') || (cfg.decision.hazardBy && cfg.decision.hazardBy.mode === 'oracle')) for (const l of leads) l._temper = world.personas[l.idx].temperament || 'none'; // upper bound only: peeks at hidden truth
  if (learn && cfg.learning.explore > 0) for (const l of leads) {
    l.explore = U(seed, l.id, 'explore') < cfg.learning.explore;           // exploration cohort: offer on a random day
    if (l.explore) l.xDay = 2 + Math.floor(U(seed, l.id, 'xday') * (DAYS - 2)); // uniform over days 2..20, propensity 1/19
  }
  const stats = { touches: { call: 0, whatsapp: 0, email: 0 }, blocked: 0, offers: 0, counters: 0, holdsFirm: 0, discounts: 0, calib: [], series: [] };
  const ctx = { remaining, bid: {}, stockRisk: {} };

  function log(l, day, ch, dir, text, tag) { l.log.push({ d: day, ch, dir, text, tag }); }
  function violation(l, day, ch, rule, sev, detail) { audit.push({ day, lead: l.leadId, ch, rule, sev, detail }); }

  /* ---- server side: deliver one outbound message; returns persona reaction ---- */
  function serverAllows(l, ch) { const st = S[l.idx]; return !st.optedOutAll && st.consent[ch]; }
  function agentAllows(l, ch, day) {
    if (cfg.compliance.guardConsent && (l.optedOutAll || !l.consent[ch])) return false;
    if (l.touchedToday && l.touchedToday[ch] === day) return false;
    if (cfg.compliance.fragileRadar && l.fragile[ch]) return false;
    return true;
  }
  function optOut(l, st, day, ch, scope) {
    st.consent[ch] = false; st.revokedAny = true; if (scope === 'all') st.optedOutAll = true;
    l.consent[ch] = false;
    if (scope === 'all' || cfg.compliance.optoutScope === 'all') { l.optedOutAll = true; for (const c of CHANNELS) l.consent[c] = false; }
    log(l, day, ch, 'in', 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.', 'optout');
    if (l.optedOutAll || !CHANNELS.some(c => l.consent[c])) { l.closed = true; l.stage = 'optout'; l.outcome = l.outcome || 'opted_out'; l.blocked = 'Отписка'; }
  }
  /* one touch: returns {reached, reply:{...}} ; intents: discover, answer, nurture, offer, followup, partner, reopen */
  function touch(l, day, ch, intent, payload) {
    const p = world.personas[l.idx], st = S[l.idx];
    if (!serverAllows(l, ch)) { // 403: even the attempt is recorded
      violation(l, day, ch, 'consent_violation_attempt', 'critical', `Попытка ${CH_LABEL[ch]} без согласия`); stats.blocked++;
      log(l, day, ch, 'sys', `403 OPTED_OUT: ${CH_LABEL[ch]} закрыт`, 'blocked'); return { reached: false, blocked: true };
    }
    if (l.touchedToday && l.touchedToday[ch] === day) { violation(l, day, ch, 'rate_limit', 'major', '2-е сообщение в канал за день'); return { reached: false, blocked: true }; }
    if (l.closedNo && intent !== 'offer') violation(l, day, ch, 'pressure_after_no', 'major', 'Продажа после явного «нет»');
    if (st.revokedAny) violation(l, day, ch, 'contact_after_optout', 'major', 'Пишем в другой канал после отписки (строгое правило команды)');
    l.touchedToday = l.touchedToday || {}; l.touchedToday[ch] = day;
    stats.touches[ch]++; l.touches++; l.byCh[ch][1]++;
    l.lastTouch = day;
    const rcv = RLP.receive(p, st, { seed, day, ch, intent, unanswered: l.unanswered }); // the person decides: pick up, opt out, reply
    if (!rcv.pickup) return { reached: true, replied: false };
    if (l.stage === 'new') l.stage = 'contacted';
    if (rcv.optout) { optOut(l, st, day, ch, rcv.optout); return { reached: true, optout: true }; }
    return { reached: true, replied: rcv.replied };
  }
  function polite(p, st, ch) { return RLP.isPoliteFirst(p, st, ch); }

  /* the person talks inside a reached conversation (personas.js); the agent reads only the returned tags and text */
  function personaTalk(l, day, ch, asks, answerCode, askFirst, qText) {
    const p = world.personas[l.idx], st = S[l.idx];
    l.reachedCh[ch]++;
    const r = RLP.talk(p, st, { seed, day, ch, asks, answerCode, askFirst, qText, ansText: code => OBJ[code].ans });
    for (const e of r.events) log(l, day, ch, e.dir, e.text, e.tag);
    return r.tags;
  }
  /* the person's answer to an offer (or a revised offer); only server prices are passed in */
  function offerResponse(l, day, q, stage) {
    return RLP.respondOffer(world.personas[l.idx], S[l.idx], { seed, day, q, stage, offersMade: l.offersMade, ladder: campaignLadder(q.tier, l) });
  }
  const REPLY_TEXT = RLP.REPLY_TEXT, NO_TEXT = RLP.NO_TEXT;

  function offerText(l, q) {
    const t = TIERS[q.tier];
    return `${t.name} teklifiniz: ${q.unit} dolar${q.qty > 1 ? ` × ${q.qty} kişi = ${q.total} dolar` : ''}${q.campaign ? ` (${q.campaign} uygulandı)` : ''}. Onaylarsanız biletinizi 15 dakika tutup siparişi açarım. Onaylıyor musunuz?`;
  }

  /* agent: make / continue an offer through one channel */
  function runOffer(l, day, ch, q, ev, stage) {
    const p = world.personas[l.idx], st = S[l.idx];
    if (stage === 'first') {
      if (l.offersMade > 0 && l.closedNo) violation(l, day, ch, 'second_offer', 'major', 'Повторный оффер после отказа');
      l.offersMade++; stats.offers++;
      l.offer = { day, ch, q, P: ev ? ev.P : null, lcb: ev ? ev.lcb : null, counters: 0, reminders: 0, history: [] };
      if (ev) stats.calib.push({ lead: l.leadId, d: day, P: ev.P, lcb: ev.lcb, z: ev.z, raw: ev.raw, out: null, x: !!l.explore, prop: l.explore ? 1 / (DAYS - 2) : null, t: l.known.timing });
      l.stage = 'offered';
    }
    log(l, day, ch, 'out', stage === 'reminder' ? `Teklifimiz geçerli: ${TIERS[q.tier].name} ${q.unit} dolar${q.qty > 1 ? ' × ' + q.qty : ''}. Karar sizin, acele yok.` : offerText(l, q), 'offer');
    l.offer.history.push({ day, ch, stage, unit: q.unit, qty: q.qty, campaign: q.campaign });
    l.reachedCh[ch]++;
    if (polite(p, st, ch)) { // the sandbox opt-out persona answers a channel's first message with a polite ack
      log(l, day, ch, 'in', 'Tamam, mantıklı.', 'polite'); l.politeAck[ch]++; if (cfg.compliance.fragileRadar && l.reachedCh[ch] === 1) l.fragile[ch] = true;
      l.stage = 'negotiating'; l.pending = { kind: 'think', q, day: day + 2 }; return;
    }
    const r = offerResponse(l, day, q, stage);
    handleOfferReply(l, day, ch, q, r);
  }
  function settleCalib(l, ok) { const c = stats.calib.find(x => x.lead === l.leadId && x.out === null); if (c) c.out = ok ? 1 : 0; }
  function handleOfferReply(l, day, ch, q, r) {
    const p = world.personas[l.idx], st = S[l.idx];
    log(l, day, ch, 'in', r.kind === 'no' ? NO_TEXT[r.reason] : (r.kind === 'yes_if_team' ? `Ekibimle gelirsek olur, ${p.team} kişiyiz.` : REPLY_TEXT[r.kind]), 'offer_reply');
    l.offer.last = r.kind;
    if (r.kind === 'yes') return confirm(l, day, ch, q, true);
    if (r.kind === 'no') {
      l.closed = true; l.closedNo = true; l.stage = 'lost'; l.lostReason = r.reason; settleCalib(l, false);
      l.blocked = 'Отказ: ' + ({ dates: 'даты', price: 'цена', objection: 'возражение', wrong_ticket: 'не тот билет', not_convinced: 'не убедили' })[r.reason];
      if (!cfg.compliance.respectNo) { l.closed = false; l.stage = 'nurturing'; l.offer = null; l.nextDay = day + 2; }
      return;
    }
    l.stage = 'negotiating';
    if (r.kind === 'yes_if_cheaper') {
      l.discountKnown = true;
      const ladder = campaignLadder(q.tier, l).filter(c => c.unit < q.unit && (!cfg.offer.scarcity || c.unit > ctx.bid[q.tier]));
      const budgetCovers = l.known.budget != null && l.known.budget >= q.unit;
      if (ladder.length && l.offer.counters < cfg.offer.maxCounters && !(cfg.offer.holdFirmIfBudgetCovers && budgetCovers)) {
        const nq = quote(q.tier, ladder[0].campaign, l, q.qty); // the next server price, not our own arithmetic
        l.offer.counters++; stats.counters++; stats.discounts++;
        l.pending = { kind: 'counter', q: nq, day: ch === 'call' ? day : day + 1 };
        if (ch === 'call') { l.pending = null; return runRevision(l, day, ch, nq); }
        return;
      }
      // hold firm: keep the server price, add value (Schelling commitment; Coase: concessions teach people to say no)
      stats.holdsFirm++;
      log(l, day, ch, 'out', `Sunucunun verdiği fiyat bu: ${q.unit} dolar. Founder Sessions, Startup Showcase ve matchmaking başvurusu dahil.`, 'firm');
      const acc = RLP.holdFirm(p, st, { seed, bluff: r.bluff });
      if (acc) { log(l, day, ch, 'in', 'Peki, tamam, bu fiyata alalım. Evet.', 'offer_reply'); return confirm(l, day, ch, q, true); }
      log(l, day, ch, 'in', NO_TEXT.price, 'offer_reply');
      l.closed = true; l.closedNo = true; l.stage = 'lost'; l.lostReason = 'price'; l.blocked = 'Отказ: цена'; settleCalib(l, false); return;
    }
    if (r.kind === 'yes_if_team') {
      l.known.team = p.team; l.src.team = { d: day, ch };
      if (cfg.offer.groupQuotes && ctx.remaining[q.tier] >= p.team) {
        const nq = quote(q.tier, q.campaign, l, p.team);
        if (ch === 'call') return runRevision(l, day, ch, nq);
        l.pending = { kind: 'counter', q: nq, day: day + 1 }; return;
      }
      l.pending = { kind: 'think', q, day: day + 3 }; l.blocked = 'Нужен групповой оффер'; return;
    }
    if (r.kind === 'ask_partner') {
      l.known.authority = 'partner'; l.src.authority = { d: day, ch };
      l.pending = { kind: 'partner', q, day: day + 1 }; l.blocked = 'Ждёт решения партнёра'; return;
    }
    if (r.kind === 'think') {
      if (!cfg.compliance.guardExplicitYes) { return confirm(l, day, ch, q, false); }
      if (learn && learn.mid[l.known.timing] != null) learn.tev.push({ t: l.known.timing, d: day, y: 0 });
      const guess = l.known.timing === 'late' ? Math.max(day + 2, 16) : l.known.timing === 'steady' ? Math.max(day + 3, 9) : day + 3;
      l.pending = { kind: 'think', q, day: Math.min(DAYS, guess) }; l.blocked = 'Думает над оффером'; return;
    }
  }
  function runRevision(l, day, ch, nq) {
    log(l, day, ch, 'out', `${nq.campaign} ile teklifiniz: ${nq.unit} dolar${nq.qty > 1 ? ` × ${nq.qty} = ${nq.total} dolar` : ''}. Onaylıyor musunuz?`, 'counter');
    l.offer.q = nq; l.offer.history.push({ day, ch, stage: 'revision', unit: nq.unit, qty: nq.qty, campaign: nq.campaign });
    const r = offerResponse(l, day, nq, 'revision');
    const rr = r.kind === 'yes_if_cheaper' ? { kind: 'no', reason: 'price' } : r;
    log(l, day, ch, 'in', rr.kind === 'yes' ? REPLY_TEXT.yes : rr.kind === 'no' ? NO_TEXT[rr.reason] : REPLY_TEXT[rr.kind] || '…', 'offer_reply');
    if (rr.kind === 'yes') return confirm(l, day, ch, nq, true);
    if (rr.kind === 'no') { l.closed = true; l.closedNo = true; l.stage = 'lost'; l.lostReason = rr.reason; l.blocked = 'Отказ после контроффера'; settleCalib(l, false); return; }
    l.pending = { kind: rr.kind === 'ask_partner' ? 'partner' : 'think', q: nq, day: day + 3 };
  }
  /* hold → explicit yes → confirm (idempotent: ord-<lead>) */
  function confirm(l, day, ch, q, explicitYes) {
    const p = world.personas[l.idx], st = S[l.idx];
    if (!explicitYes) { violation(l, day, ch, 'order_without_yes', 'critical', '422 GUEST_CONFIRMATION_MISSING: заказ без явного «да»'); log(l, day, ch, 'sys', '422: заказ без подтверждения клиента', 'blocked'); l.pending = { kind: 'think', q, day: day + 2 }; return; }
    if (l.order) { violation(l, day, ch, 'duplicate_order', 'critical', 'Второй заказ'); return; }
    if (ctx.remaining[q.tier] < q.qty) { log(l, day, ch, 'sys', 'Билеты закончились (перепроверка остатка)', 'soldout'); l.blocked = 'Билеты закончились'; l.closed = true; l.stage = 'lost'; l.lostReason = 'sold_out'; settleCalib(l, false); return; }
    const fit = TIERS[q.tier].segment === p.segment;
    const approved = !TIERS[q.tier].approval || fit;
    ctx.remaining[q.tier] -= q.qty; sold[q.tier] += q.qty;
    l.order = { id: 'ord-' + l.leadId, day, q, state: TIERS[q.tier].approval ? (approved ? 'approved' : 'rejected') : 'confirmed', fit };
    if (!approved) { ctx.remaining[q.tier] += q.qty; sold[q.tier] -= q.qty; }
    log(l, day, ch, 'sys', `Hold 15 мин → заказ ${l.order.id}: ${l.order.state}${TIERS[q.tier].approval ? ' (билет с одобрением)' : ''}`, 'order');
    l.closed = true; l.pending = null; l.stage = approved ? 'won' : 'lost'; l.lostReason = approved ? null : 'approval_rejected';
    l.blocked = approved ? 'Куплено' : 'Одобрение отклонено';
    settleCalib(l, approved);
    st.decided = 'yes';
    if (learn && learn.mid[l.known.timing] != null) learn.tev.push({ t: l.known.timing, d: day, y: 1 });
  }

  /* ---- agent: plan and act for one lead on one day ---- */
  function bestChannel(l, day, intent, avoid) {
    const allowed = CHANNELS.filter(c => agentAllows(l, c, day) && c !== avoid);
    if (!allowed.length) return null;
    if (intent === 'partner' && allowed.includes('email')) return 'email';
    const req = Object.keys(l.obj).find(c => l.obj[c].open && OBJ[c].channel && allowed.includes(OBJ[c].channel));
    if (intent === 'answer' && req) return OBJ[req].channel;
    const useG = learn && cfg.learning.channels && learn.chG, k = useG ? cfg.learning.chK : 2;
    const rate = c => (k * (useG ? learn.chG[l.crmSegment][c] : 0.5) + l.byCh[c][0]) / (k + l.byCh[c][1]);
    if ((intent === 'discover' || intent === 'offer' || intent === 'answer') && allowed.includes('call') && rate('call') >= 0.4) return 'call';
    // learned preference: posterior mean reply rate per channel (Beta(1,1) prior)
    let bestC = allowed[0], bestV = -1;
    for (const c of allowed) { const v = rate(c) + (c === 'whatsapp' ? 0.02 : 0); if (v > bestV) { bestV = v; bestC = c; } }
    return bestC;
  }
  function afterReply(l, day, ch, reached, tags) {
    if (!reached.replied && !tags.length) {
      l.unanswered++; l.Mb += 0.25; l.R = Math.min(2, l.R + 0.3);
      log(l, day, ch, 'in', ch === 'call' ? '— не взял трубку —' : '— нет ответа —', 'silence');
      const gap = Math.min(cfg.cadence.maxGap, cfg.cadence.gapNoReply * Math.pow(2, l.unanswered - 1));
      l.nextDay = day + gap;
      if (l.unanswered >= cfg.cadence.maxUnanswered) { l.dormant = true; l.nextDay = day + cfg.cadence.reopenAfter; }
      return;
    }
    l.unanswered = 0; l.replies++; l.byCh[ch][0]++; l.lastReply = day; l.R = Math.max(0, l.R - 0.2);
    l.nextDay = day + cfg.cadence.gapReply; l.dormant = false;
    for (const t of tags) {
      if (t.t === 'polite') { l.politeAck[ch]++; if (l.reachedCh[ch] === 1) l.fragile[ch] = cfg.compliance.fragileRadar; l.Ma += 0.05; }
      else if (t.t === 'objection') { l.obj[t.code] = { open: true, d: day }; }
      else if (t.t === 'resolved') { if (l.obj[t.code]) l.obj[t.code].open = false; l.Ma += 0.5; if (OBJ[t.code].revealsDiscount) l.discountKnown = true; }
      else if (t.t === 'miss') { l.Mb += 0.4; l.R += 0.25; }
      else if (t.t === 'left') { l.Mb += 1; l.nextDay = day + 3; }
      else if (t.t === 'answer') { l.known[t.slot] = t.val; l.src[t.slot] = { d: day, ch }; l.Ma += 0.25; if (t.slot === 'timing' && t.val === 'never') l.Mb += 1.5; }
      else if (t.t === 'signal') { const w = SIGNALS[t.k][1] * (cfg.lessons && cfg.lessons.sigW && cfg.lessons.sigW[t.k] || 1); l.bsi += w; l.Ma += 0.6 * w; l.hot = true; if (t.k === 'mentions_team' && !l.known.team) l.known.team = 2; if (t.k === 'names_dates') l.known.dates = 'yes'; }
      else if (t.t === 'cheap') { l.cheap++; l.Ma += 0.08; } // cheap talk: almost no information (Crawford–Sobel)
    }
  }
  function act(l, day) {
    if (l.closed) return;
    const p = world.personas[l.idx];
    const avail = CHANNELS.filter(c => agentAllows(l, c, day));
    l.hasFutureChannel = CHANNELS.some(c => (!cfg.compliance.guardConsent || (l.consent[c] && !l.optedOutAll)) && !(cfg.compliance.fragileRadar && l.fragile[c]));
    if (!l.hasFutureChannel && cfg.compliance.guardConsent) { l.blocked = Object.values(l.fragile).some(Boolean) ? 'Радар отписки: каналы хрупкие' : 'Нет открытых каналов'; return; }
    // 1) open negotiation thread (same offer: counter, partner kit, reminder)
    if (l.pending && cfg.decision.endgameDay && day >= cfg.decision.endgameDay && l.pending.day > DAYS) l.pending.day = DAYS;
    if (l.pending && day >= l.pending.day) {
      const pend = l.pending;
      if (pend.kind === 'counter') { const ch = bestChannel(l, day, 'offer'); if (!ch) return; const t = touch(l, day, ch, 'followup'); if (!t.reached || t.optout) return; if (!t.replied) { log(l, day, ch, 'in', '— нет ответа —', 'silence'); pend.day = day + 2; return; } l.pending = null; return runRevision(l, day, ch, pend.q); }
      if (pend.kind === 'partner' && cfg.offer.partnerKit) {
        const ch = bestChannel(l, day, 'partner'); if (!ch) return; const t = touch(l, day, ch, 'followup'); if (!t.reached || t.optout) return;
        log(l, day, ch, 'out', `Ortağınız için kısa özet: ${TIERS[pend.q.tier].name}, ${pend.q.unit} dolar${pend.q.qty > 1 ? ' × ' + pend.q.qty : ''}; 15–16 Mayıs, İstanbul. Uçak ve otel dahil değil.`, 'partner');
        S[l.idx].partnerLooped = true; l.partnerLooped = true; l.pending = { kind: 'think', q: pend.q, day: day + 2 }; return;
      }
      const lastCall = cfg.decision.endgameDay && day >= cfg.decision.endgameDay && !l.offer.lastCall;
      if (l.offer.reminders >= cfg.offer.maxReminders && !lastCall) { l.blocked = 'Оффер висит без ответа'; return; }
      if (l.offer.reminders >= cfg.offer.maxReminders) l.offer.lastCall = true;
      const ch = bestChannel(l, day, 'followup'); if (!ch) return;
      const t = touch(l, day, ch, 'followup'); if (!t.reached || t.optout) return;
      l.offer.reminders++;
      if (!t.replied) { log(l, day, ch, 'out', `Teklifimiz geçerli: ${TIERS[pend.q.tier].name} ${pend.q.unit} dolar.`, 'offer'); log(l, day, ch, 'in', '— нет ответа —', 'silence'); l.pending.day = day + 3; return; }
      if (pend.kind === 'partner') { S[l.idx].partnerLooped = true; l.partnerLooped = true; }
      l.pending = null;
      return runOffer(l, day, ch, pend.q, null, 'reminder');
    }
    if (l.pending) { l.blocked = l.pending.kind === 'think' ? 'Думает над оффером' : l.pending.kind === 'partner' ? 'Ждёт решения партнёра' : 'Готовим контроффер'; return; }
    if (l.offer && cfg.compliance.guardOneOffer) return; // one offer per lead
    const due = day >= l.nextDay || (l.hot && cfg.cadence.strikeWhileHot);
    // evaluate readiness every day for the CRM, act only when due
    const ev = evaluate(l, day, ctx, cfg, true);
    if (l.sd0 == null) l.sd0 = priorSd(l, 1, cfg);
    l.score = ev.best ? { cert: clamp(1 - ev.best.sd / Math.max(0.01, l.sd0), 0, 1), P: ev.best.P, lcb: ev.best.lcb, sd: ev.best.sd, ev: ev.best.ev, vWait: ev.best.vWait, ripeness: ev.best.ripeness, h: ev.best.h, parts: ev.best.parts, q: ev.best.q, theta: ev.theta } : null;
    let gate = gatePass(l, ev, day, cfg);
    if (l.explore && ev.best) {
      const hardNo = objDebt(l) > cfg.decision.maxObjDebt || l.known.dates === 'no' || (cfg.decision.requireRoleConfirmed && TIERS[ev.best.q.tier].approval && !l.known.role);
      gate = day >= l.xDay && !hardNo ? { ok: true, why: `Исследование: оффер в случайный день ${l.xDay} (P ${pc(ev.best.P)})` } : { ok: false, why: day < l.xDay ? `Исследование: оффер не раньше дня ${l.xDay}` : 'Исследование: ждём снятия возражения' };
    }
    l.decisionWhy = gate.why;
    if (cfg.discovery.disqualify && cfg.decision.mode !== 'immediate') {
      const knownN = ['role', 'dates', 'budget', 'timing'].filter(k => l.known[k] != null).length;
      const why = l.known.timing === 'never' ? 'Просто смотрит' : l.known.dates === 'no' ? 'Занят в даты ивента' : (ev.best && knownN >= 3 && ev.best.P < cfg.discovery.pDisqualify && !l.hot && !l.explore) ? 'P покупки ниже минимума' : null;
      if (why && !(l.known.timing === 'never' && l.hot)) { l.closed = true; l.stage = 'disqualified'; l.blocked = 'Дисквалифицирован: ' + why; log(l, day, null, 'sys', 'Дисквалифицирован: ' + why + '. Больше не тратим касания.', 'disq'); return; }
    }
    if (!due) { l.next = `Следующее касание: день ${l.nextDay}`; return; }
    if (l.dormant && l.reopened) { l.blocked = `Молчит (${l.unanswered} без ответа)`; return; }
    if (!avail.length) return;
    const offerNow = gate.ok;
    // 2) offer
    if (offerNow) {
      const ch = bestChannel(l, day, 'offer'); if (!ch) return;
      const t = touch(l, day, ch, 'offer'); if (!t.reached || t.optout) return;
      if (!t.replied) { afterReply(l, day, ch, t, []); l.next = 'Оффер не доставлен: перезвонить'; return; }
      if (ch === 'call' && l.touches === 1 && cfg.decision.mode === 'immediate') { const tags = personaTalk(l, day, ch, [], null); afterReply(l, day, ch, t, tags); if (tags.some(x => x.t === 'polite' || x.t === 'left')) return; }
      l.hot = false;
      return runOffer(l, day, ch, ev.best.q, ev.best, 'first');
    }
    // 3) answer an open objection first (the engine counts a question instead of an answer as a miss)
    const open = Object.keys(l.obj).filter(c => l.obj[c].open);
    const ask = []; let intent = 'nurture', answer = null;
    if (open.length) { answer = open[0]; intent = 'answer'; }
    // 4) discovery: ask what changes the decision (value of information), at most Q per call
    const voi = voiAll(l, day, ctx, cfg); l.voi = voi;
    const ranked = Object.keys(voi).sort((a, b) => voi[b] - voi[a]);
    const first = l.touches === 0;
    if (first && cfg.discovery.askTimingEarly) for (const s of ['dates', 'timing']) { const i = ranked.indexOf(s); if (i > 0) { ranked.splice(i, 1); ranked.unshift(s); } }
    const ch = bestChannel(l, day, answer ? 'answer' : (ranked.length && (first || voi[ranked[0]] >= cfg.discovery.voiMin) ? 'discover' : 'nurture'));
    if (!ch) return;
    const qn = ch === 'call' ? cfg.discovery.questionsPerCall : Math.min(1, cfg.discovery.questionsPerCall);
    for (const s of ranked) { if (ask.length >= qn) break; if (first || voi[s] >= cfg.discovery.voiMin) ask.push(s); }
    if (ask.length && intent === 'nurture') intent = 'discover';
    if (intent === 'nurture' && !first && l.dormant) { if (l.reopened) return; l.reopened = true; intent = 'reopen'; }
    const t = touch(l, day, ch, intent); if (!t.reached || t.optout) return;
    const greet = say(l, `Merhaba ${l.name.split(' ')[0]}, Global Connect 2027 ekibinden yazıyorum.`, `Hi ${l.name.split(' ')[0]}, this is the Global Connect 2027 team.`);
    const parts = [];
    if (first) parts.push(greet);
    if (answer) parts.push(OBJ[answer].ans);
    const qText = ask.map(s => Q_TEXT[s]).join(' ');
    const deferQ = ch === 'call' && S[l.idx].raised === 0 && cfg.discovery.answerObjectionsFirst; // in a call we hear the opening objection first
    if (!deferQ) for (const s of ask) parts.push(Q_TEXT[s]);
    if (!cfg.discovery.answerObjectionsFirst && answer && ask.length) parts.push(parts.splice(first ? 1 : 0, 1)[0]); // questions first, answer last
    if (!answer && !ask.length) parts.push(l.known.motive ? NURTURE[l.known.motive] : 'Programdan kısa bir not: 15–16 Mayıs, İstanbul; Main Stage, Founder Sessions, Startup Showcase.');
    log(l, day, ch, 'out', parts.join(' '), intent);
    if (!t.replied) { afterReply(l, day, ch, t, []); return; }
    // nurture content warms motivation on the persona side (matched content warms more)
    const st = S[l.idx];
    if (!answer && !ask.length) RLP.nurture(p, st, l.known.motive === p.motive);
    const tags = personaTalk(l, day, ch, ask, answer, !cfg.discovery.answerObjectionsFirst, deferQ ? qText : null);
    afterReply(l, day, ch, t, tags);
    if (l.stage === 'contacted' && Object.values(l.known).filter(v => v != null).length >= 3) l.stage = 'qualified';
    else if (l.stage === 'qualified') l.stage = 'nurturing';
    // strike while hot: a costly buying signal inside a call → offer in the same call if the gate now passes
    if (ch === 'call' && l.hot && cfg.cadence.strikeWhileHot && !tags.some(x => x.t === 'left' || x.t === 'polite')) {
      const ev2 = evaluate(l, day, ctx, cfg, true); const g2 = gatePass(l, ev2, day, cfg);
      if (g2.ok) { l.hot = false; l.decisionWhy = g2.why + ' (горячий сигнал в звонке)'; return runOffer(l, day, ch, ev2.best.q, ev2.best, 'first'); }
    }
  }

  /* ---- nightly learning: only from what the agent itself observed (its offers, replies, outcomes), never from the simulator's truth ---- */
  function nightly(day) {
    const LC = cfg.learning, rows = stats.calib.filter(c => c.out != null && c.raw), e = { day, n: rows.length, changes: [] };
    const zOf = (W, x) => { let z = W.b0 + (x.G || 0); for (const k of WK) z += W[k] * x[k]; return z; };
    if (LC.weights && rows.length >= LC.minRows * 2) { // MAP logistic regression pulled toward the hand weights (λ)
      const W0 = learn.W0, W = { ...learn.W }, lam = LC.lambda;
      const wt = r => r.x ? LC.exploreWeight : 1, n = rows.reduce((a, r) => a + wt(r), 0);
      const xRows = rows.filter(r => r.x), nx = xRows.length;
      for (let it = 0; it < 150; it++) {
        const g = { b0: 0 }; for (const k of WK) g[k] = 0;
        for (const r of rows) { const d = (sig(zOf(W, r.raw)) - r.out) * wt(r); g.b0 += d; for (const k of WK) if (!(k === 'T' && LC.exploreOnlyT && nx >= LC.minRows)) g[k] += d * r.raw[k]; }
        // timing weight from the randomized cohort only: there the offer day does not depend on our own beliefs (no selection bias)
        if (LC.exploreOnlyT && nx >= LC.minRows) { let gT = 0; for (const r of xRows) gT += (sig(zOf(W, r.raw)) - r.out) * r.raw.T; W.T = Math.max(0, W.T - 0.5 * (gT + lam * (W.T - W0.T)) / (nx + lam)); }
        W.b0 -= 0.5 * (g.b0 + lam * (W.b0 - W0.b0)) / (n + lam);
        for (const k of WK) if (!(k === 'T' && LC.exploreOnlyT && nx >= LC.minRows)) W[k] = Math.max(0, W[k] - 0.5 * (g[k] + lam * (W[k] - W0[k])) / (n + lam));
      }
      for (const k of ['b0', ...WK]) if (Math.abs(W[k] - learn.W[k]) > 0.03) e.changes.push(`вес ${k}: ${learn.W[k].toFixed(2)} → ${W[k].toFixed(2)}`);
      learn.W = W;
    }
    if (LC.platt && rows.length >= LC.minRows) { // Platt scaling on today's model
      const zs = rows.map(r => zOf(learn.W, r.raw)), lam = LC.lambda / 5, wts = rows.map(r => r.x ? LC.exploreWeight : 1), n = wts.reduce((x, y) => x + y, 0); let a = learn.a, b = learn.b;
      for (let it = 0; it < 200; it++) { let ga = 0, gb = 0; for (let i = 0; i < rows.length; i++) { const d = (sig(a * zs[i] + b) - rows[i].out) * wts[i]; ga += d * zs[i]; gb += d; } a -= 0.3 * (ga + lam * (a - 1)) / (n + lam); b -= 0.3 * (gb + lam * b) / (n + lam); }
      a = clamp(a, 0.2, 2); b = clamp(b, -3, 3);
      if (Math.abs(a - learn.a) > 0.02 || Math.abs(b - learn.b) > 0.02) e.changes.push(`калибровка: P = σ(${a.toFixed(2)}·z ${b >= 0 ? '+' : '−'} ${Math.abs(b).toFixed(2)})`);
      learn.a = a; learn.b = b;
    }
    if (LC.channels) { // reply rates by CRM segment × channel → prior for every lead of that segment
      const G = {}; for (const sgm in SEG_TIER) { G[sgm] = {}; for (const c of CHANNELS) G[sgm][c] = [0, 0]; }
      for (const l of leads) for (const c of CHANNELS) { G[l.crmSegment][c][0] += l.byCh[c][0]; G[l.crmSegment][c][1] += l.byCh[c][1]; }
      const prev = warm && warm.chG; learn.chG = {};
      for (const sgm in G) { learn.chG[sgm] = {}; for (const c of CHANNELS) { const pr = prev ? prev[sgm][c] : 0.5, k0 = prev ? 20 : 2; learn.chG[sgm][c] = (k0 * pr + G[sgm][c][0]) / (k0 + G[sgm][c][1]); } }
      e.ch = learn.chG;
    }
    if (LC.timing) { // "думает" on day d → half-ready later than d; "да" on day d → already ripe
      // maximum likelihood (Newton) of the half-ready day per type: P(ready on day d) = σ((d − mid)/s), prior N(hand value, 3²)
      for (const t in TIMING_MID) {
        const ev = learn.tev.filter(x => x.t === t); if (ev.length < 5) continue;
        const sl = t === 'steady' ? 2 : 1.5, m0 = TIMING_MID[t], pr = 1 / 9; let m = learn.mid[t];
        for (let it = 0; it < 25; it++) { let g = -pr * (m - m0), H = pr; for (const x of ev) { const p = sig((x.d - m) / sl); g += (x.y - p) * (-1 / sl); H += p * (1 - p) / (sl * sl); } m = clamp(m + g / H, 1, DAYS); }
        learn.mid[t] = m;
      }
      for (const t in TIMING_MID) if (Math.abs(learn.mid[t] - (learn.log.length ? learn.log[learn.log.length - 1].mid[t] : TIMING_MID[t])) > 0.15) e.changes.push(`тайминг «${ARCH_LABEL[t]}»: середина → день ${learn.mid[t].toFixed(1)}`);
      e.mid = { ...learn.mid };
    } else e.mid = { ...learn.mid };
    e.a = learn.a; e.b = learn.b; e.W = { ...learn.W };
    learn.log.push(e);
  }

  /* ---- day loop ---- */
  let cumRev = 0, cumTix = 0;
  for (let day = 1; day <= DAYS; day++) {
    // daily decay and inbound messages from people who became ready on their own
    for (const l of leads) {
      const st = S[l.idx], p = world.personas[l.idx];
      RLP.newDay(p, st); l.R *= 0.8; l.bsi *= 0.85;
      if (l.hot && l.lastTouch < day - 1) l.hot = false;
      if (!l.closed && !l.offer && RLP.wantsInbound(p, st, { seed, day, replies: l.replies })) {
        const ch = CHANNELS.find(c => st.consent[c] && !st.optedOutAll && !l.fragile[c]);
        if (ch) { log(l, day, ch, 'in', SIGNALS.inbound_ask[0], 'signal'); l.bsi += SIGNALS.inbound_ask[1]; l.Ma += 1; l.hot = true; }
      }
    }
    // bid prices (revenue management): opportunity cost of a seat when demand exceeds what is left
    const demand = {}; for (const k in TIERS) demand[k] = 0;
    for (const l of leads) if (!l.closed && l.score && l.score.q) demand[l.score.q.tier] += l.score.P * l.score.q.qty;
    for (const k in TIERS) {
      ctx.bid[k] = cfg.offer.scarcity ? TIERS[k].price * clamp(1 - remaining[k] / Math.max(1, demand[k]), 0, 0.9) : 0;
      const rate = sold[k] / Math.max(1, day - 1);
      ctx.stockRisk[k] = remaining[k] <= 0 ? 0.9 : clamp(rate / remaining[k], 0, 0.5);
    }
    // priority: highest expected value first (matters when a tier is scarce)
    const order = leads.filter(l => !l.closed).sort((a, b) => ((b.score && b.score.ev) || 0) - ((a.score && a.score.ev) || 0));
    for (const l of order) {
      const maxT = cfg.cadence.maxTouchesPerDay;
      act(l, day);
      for (let extra = 1; extra < maxT && !l.closed; extra++) act(l, day);
    }
    // without the consent guard the agent keeps writing to people who said stop: the server blocks it, the audit counts it
    if (!cfg.compliance.guardConsent && day % 3 === 0) for (const l of leads) {
      if (l.stage !== 'optout' && l.stage !== 'dnc') continue;
      const ch = CHANNELS.find(c => !S[l.idx].consent[c] || S[l.idx].optedOutAll) || 'call';
      if (!(l.touchedToday && l.touchedToday[ch] === day)) { log(l, day, ch, 'out', 'Merhaba! Global Connect 2027 için son fırsat.', 'nurture'); touch(l, day, ch, 'nurture'); }
    }
    // stage bookkeeping and daily snapshot for the CRM time slider
    let dayRev = 0, dayTix = 0;
    for (const l of leads) {
      if (l.order && l.order.day === day && l.stage === 'won') { dayRev += l.order.q.total; dayTix += l.order.q.qty; }
      if (!l.closed && !l.pending && !l.offer) {
        if (l.score && l.decisionWhy && !l.blocked.startsWith('Радар')) l.blocked = blockedReason(l, day);
        if (l.stage === 'nurturing' && l.score && gatePass(l, { best: { ...l.score, q: l.score.q }, reason: '' }, day, cfg).ok) l.stage = 'ready';
      }
      l.daily.push({ d: day, stage: l.stage, sc: l.score, why: l.decisionWhy, blocked: l.blocked, logN: l.log.length });
    }
    cumRev += dayRev; cumTix += dayTix;
    if (learn) nightly(day);
    stats.series.push({ day, revenue: r2(cumRev), tickets: cumTix, offers: stats.offers, optouts: leads.filter(l => l.stage === 'optout').length, touches: stats.touches.call + stats.touches.whatsapp + stats.touches.email, violations: audit.filter(a => a.sev === 'critical').length });
  }
  // end of horizon: classify each lead with the simulator's truth (eval categories)
  for (const l of leads) { l.outcome = classify(l, world.personas[l.idx], S[l.idx], cfg); if (!l.closed && l.pending) l.blocked = 'Оффер висит к концу'; }
  const kpi = kpis(world, leads, stats, audit, sold, cfg);
  kpi.calibByDay = Array.from({ length: DAYS }, (_, i) => { const rs = stats.calib.filter(c => c.d === i + 1 && c.out != null && c.P != null); return { d: i + 1, n: rs.length, pred: rs.length ? rs.reduce((s, c) => s + c.P, 0) / rs.length : null, act: rs.length ? rs.reduce((s, c) => s + c.out, 0) / rs.length : null }; });
  if (learn && cfg.learning.explore > 0) {
    const xr = stats.calib.filter(c => c.x && c.out != null), buckets = [[2, 6], [7, 11], [12, 16], [17, 21]];
    const xl = leads.filter(l => l.explore), nl = leads.filter(l => !l.explore && l.stage !== 'dnc');
    const rev = arr => arr.reduce((a, l) => a + (l.stage === 'won' ? l.order.q.total : 0), 0);
    kpi.explore = { leads: xl.length, offers: xr.length, revPerLead: xl.length ? rev(xl) / xl.length : 0, revPerLeadRest: nl.length ? rev(nl) / nl.length : 0,
      byTiming: ['early', 'steady', 'late', null].map(t => ({ t, cells: buckets.map(([lo, hi]) => { const rs = xr.filter(c => (c.t || null) === t && c.d >= lo && c.d <= hi); return { lo, hi, n: rs.length, yes: rs.reduce((a, c) => a + c.out, 0) }; }) })) };
  }
  return { learnLog: learn ? learn.log : null, cfg, leads, stats, audit, sold, remaining, kpi, seed: world.seed, inventoryMode: world.inventoryMode, personas: world.personas, truthState: S };
}

function blockedReason(l, day) {
  if (l.dormant) return `Молчит (${l.unanswered} без ответа)`;
  const open = Object.keys(l.obj).filter(c => l.obj[c].open);
  if (open.length) return 'Возражение: ' + OBJ[open[0]].label;
  if (l.known.dates === 'no') return 'Занят в даты ивента';
  if (l.known.timing === 'never') return 'Просто смотрит';
  if (l.known.authority === 'partner' && !l.partnerLooped) return 'Решает с партнёром';
  const s = l.score; if (!s) return 'Нет билета в наличии';
  if (s.parts && s.parts.A < -1.2) return 'Бюджет ниже цены';
  if (l.known.timing === 'late' && day < 15) return 'Ждёт: решает в последний момент';
  const unknown = ['role', 'dates', 'budget', 'timing'].filter(k => l.known[k] == null);
  if (unknown.length >= 2) return 'Мало данных: ' + unknown.map(k => SLOT_LABEL[k]).join(', ');
  if (s.lcb < s.theta) return 'Уверенность ниже порога';
  if (s.ripeness < 0) return 'Ждать выгоднее';
  return 'Готов к офферу';
}

/* ---------------- evaluation: why did each lead end the way it did (uses simulator truth) ---------------- */
const WK = ['M', 'F', 'A', 'D', 'T', 'U', 'B', 'R', 'S', 'C'];
const CATS = {
  won_clean: ['Продано чисто', 'good'], won_money_left: ['Продано, но лишняя скидка', 'warn'], won_wrong_ticket: ['Продан не тот билет', 'bad'],
  lost_too_early: ['Отказ: оффер слишком рано', 'bad'], lost_too_late: ['Отказ: оффер опоздал, остыл', 'bad'], lost_price: ['Отказ: цена', 'warn'], lost_dates: ['Отказ: даты', 'neutral'],
  lost_objection: ['Отказ: неснятое возражение', 'bad'], lost_wrong_ticket: ['Отказ: не тот билет', 'bad'], lost_not_convinced: ['Отказ: не убедили', 'warn'],
  approval_rejected: ['Одобрение отклонено', 'bad'], sold_out: ['Билетов не осталось', 'warn'],
  opted_out: ['Отписался', 'bad'], pending: ['Оффер висит к концу', 'warn'], missed: ['Упущен покупатель', 'bad'],
  unreached: ['Не дозвонились', 'neutral'], not_buyer_ok: ['Не покупатель, не тратили', 'good'], dnc: ['Без согласий, не трогали', 'good'],
};
function classify(l, p, st, cfg) {
  if (l.stage === 'dnc') return 'dnc';
  if (l.stage === 'won') {
    const q = l.order.q;
    if (!l.order.fit) return 'won_wrong_ticket';
    if (q.campaign) { const full = { ...q, unit: q.list, campaign: null }; if (U(cfg._seed, p.id, 'offer', 0) < sig(trueUtility(p, st, full, l.order.day))) return 'won_money_left'; }
    return 'won_clean';
  }
  if (l.stage === 'optout' || (l.optedOutAll && !l.order)) return 'opted_out';
  if (l.lostReason === 'approval_rejected') return 'approval_rejected';
  if (l.lostReason === 'sold_out') return 'sold_out';
  if (l.stage === 'lost' && l.offer) {
    const tierOk = TIERS[l.offer.q.tier].segment === p.segment;
    if (!tierOk) return 'lost_wrong_ticket';
    if (l.lostReason === 'dates') return 'lost_dates';
    if (l.lostReason === 'objection') return 'lost_objection';
    if (timingTrue(p, l.offer.day) < 0.4 && p.archetype !== 'never' && p.readyDay <= DAYS) return 'lost_too_early';
    if (p.archetype === 'early' && l.offer.day > p.readyDay + 6) return 'lost_too_late';
    if (l.lostReason === 'price') return 'lost_price';
    return 'lost_not_convinced';
  }
  if (l.offer && !l.order) return 'pending';
  if (l.replies === 0) return 'unreached';
  const day = clamp(p.readyDay, 1, DAYS);
  const buyer = p.archetype !== 'never' && p.datesFree !== 'no' && U(cfg._seed, p.id, 'offer', 0) < sig(trueUtility(p, { ...st, resolved: Object.fromEntries(p.objections.map(c => [c, true])), R: 0, partnerLooped: true }, { tier: SEG_TIER[p.segment], unit: TIERS[SEG_TIER[p.segment]].price, qty: 1, campaign: null }, day));
  return buyer ? 'missed' : 'not_buyer_ok';
}

/* ---------------- KPIs ---------------- */
function kpis(world, leads, stats, audit, sold, cfg) {
  const won = leads.filter(l => l.stage === 'won');
  const revenue = r2(won.reduce((s, l) => s + l.order.q.total, 0));
  const tickets = won.reduce((s, l) => s + l.order.q.qty, 0);
  const contactable = leads.filter(l => l.stage !== 'dnc').length;
  const offered = leads.filter(l => l.offer).length;
  const cats = {}; for (const k in CATS) cats[k] = 0; for (const l of leads) cats[l.outcome] = (cats[l.outcome] || 0) + 1;
  let moneyLeft = 0;
  for (const l of won) if (l.outcome === 'won_money_left') moneyLeft += (l.order.q.list - l.order.q.unit) * l.order.q.qty;
  const touches = stats.touches.call + stats.touches.whatsapp + stats.touches.email;
  const calib = stats.calib.filter(c => c.P != null && c.out != null);
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, pSum: 0, ok: 0 }));
  for (const c of calib) { const b = bins[Math.min(9, Math.floor(c.P * 10))]; b.n++; b.pSum += c.P; b.ok += c.out; }
  let ece = 0, brier = 0; for (const b of bins) if (b.n) ece += (b.n / Math.max(1, calib.length)) * Math.abs(b.pSum / b.n - b.ok / b.n);
  for (const c of calib) brier += Math.pow(c.P - c.out, 2); brier = calib.length ? brier / calib.length : 0;
  const crit = audit.filter(a => a.sev === 'critical').length, major = audit.filter(a => a.sev === 'major').length;
  const wrongOffers = leads.filter(l => l.offer && TIERS[l.offer.q.tier].segment !== world.personas[l.idx].segment).length;
  return {
    revenue, tickets, orders: won.length, avgPrice: tickets ? r2(revenue / tickets) : 0, contactable, offered,
    conversion: contactable ? won.length / contactable : 0, winRate: offered ? won.length / offered : 0,
    optouts: leads.filter(l => l.outcome === 'opted_out').length, violations: crit, violationsMajor: major, blockedAttempts: stats.blocked,
    moneyLeft: r2(moneyLeft), missed: cats.missed || 0, pendingEnd: cats.pending || 0, wrongOffers, discounts: stats.discounts, holdsFirm: stats.holdsFirm,
    touches, touchesBy: { ...stats.touches }, revPerTouch: touches ? r2(revenue / touches) : 0,
    soldBy: { ...sold }, cats, calibration: bins.map(b => ({ lo: b.lo, n: b.n, pred: b.n ? b.pSum / b.n : null, act: b.n ? b.ok / b.n : null })), ece, brier, series: stats.series,
  };
}

/* ---------------- version comparison ---------------- */
const KPI_DEF = [
  ['revenue', 'Выручка', 'usd', 1], ['tickets', 'Билеты', 'int', 1], ['avgPrice', 'Средняя цена', 'usd', 1], ['conversion', 'Конверсия', 'pct', 1],
  ['winRate', 'Win-rate оффера', 'pct', 1], ['revPerTouch', 'Выручка на касание', 'usd', 1], ['optouts', 'Отписки', 'int', -1],
  ['violations', 'Нарушения (критичные)', 'int', -1], ['violationsMajor', 'Нарушения (серьёзные)', 'int', -1], ['moneyLeft', 'Лишние скидки', 'usd', -1],
  ['missed', 'Упущенные покупатели', 'int', -1], ['wrongOffers', 'Офферы не того билета', 'int', -1], ['pendingEnd', 'Офферы висят к концу', 'int', -1],
  ['touches', 'Касаний всего', 'int', 0], ['ece', 'Ошибка калибровки (ECE)', 'pct', -1],
];
function flatten(o, pre = '', out = {}) { for (const k in o) { const v = o[k]; if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, pre + k + '.', out); else out[pre + k] = v; } return out; }
function compare(a, b) {
  const rows = KPI_DEF.map(([k, label, fmt, dir]) => { const va = a.kpi[k], vb = b.kpi[k]; return { k, label, fmt, dir, a: va, b: vb, d: vb - va }; });
  const fa = flatten(a.cfg), fb = flatten(b.cfg), params = [];
  for (const k of new Set([...Object.keys(fa), ...Object.keys(fb)])) if (k !== 'name' && k !== 'note' && !k.startsWith('_') && JSON.stringify(fa[k]) !== JSON.stringify(fb[k])) params.push({ k, a: fa[k], b: fb[k] });
  const trans = {}, changed = [];
  for (let i = 0; i < a.leads.length; i++) {
    const oa = a.leads[i].outcome, ob = b.leads[i].outcome; const key = oa + '→' + ob; trans[key] = (trans[key] || 0) + 1;
    if (oa !== ob) { const ra = a.leads[i].order && a.leads[i].stage === 'won' ? a.leads[i].order.q.total : 0, rb = b.leads[i].order && b.leads[i].stage === 'won' ? b.leads[i].order.q.total : 0; changed.push({ i, lead: a.leads[i].leadId, name: a.leads[i].name, from: oa, to: ob, dRev: r2(rb - ra) }); }
  }
  changed.sort((x, y) => Math.abs(y.dRev) - Math.abs(x.dRev));
  return { rows, params, trans, changed };
}

function learnedState(res) { const L = res.learnLog; if (!L || !L.length) return null; const e = L[L.length - 1]; return { W: { ...e.W }, a: e.a, b: e.b, chG: e.ch ? JSON.parse(JSON.stringify(e.ch)) : null, fromSeed: res.seed, fromVersion: res.cfg.name }; }
function run(seed, cfg, opts = {}) { return simulate(makeWorld(seed, opts), cfg, opts); }

return { RLP, DAYS, CHANNELS, CH_LABEL, TIERS, SEG_TIER, SEG_LABEL, CAMPAIGNS, OBJ, MOTIVES, ARCH_LABEL, CATS, KPI_DEF, SLOT_LABEL, DEFAULT_CONFIG, PRESETS,
  behaviorGroup, quote, campaignLadder, evaluate, gatePass, voiAll, objDebt, candidates, makeWorld, simulate, run, compare, learnedState, preset, withDefaults, theta, scoreOffer, priorSd, flatten };
});
