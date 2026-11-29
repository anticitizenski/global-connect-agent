'use strict';
// Minion decider (README §3, §5): signals → belief (readiness) → foresight → decide → trace.
//
//   const d = createDecider({ mode: 'shadow', weights, twin, traceDir, decisions, seed });
//   const { move, why, readiness, foresight } = await d.decide(ctx);   // ctx: README §5
//   d.observe(ctx, { msgId, customerText });                            // the customer's next line → outcome line
// ctx.leadName / ctx.customerTextEn (optional) fill the trace line's lead_name / customer_line_en; customer_line is
// ctx.customerText cut at MAX_TEXT. Per-lead state is keyed by (runId, leadId): one decider can serve a whole process.
//
// Dependencies are injected; the defaults require the sibling modules lazily at call time:
//   readSignals(text, ctx) → {s_*: 0..1}      default: signals.readSignals (with `decisions`) or signals.readSignalsSync
//   readiness(weights, features) → {p, contrib} default: belief.readiness
//   createBelief(weights) → {update(features, meta) → {p, prev, contrib}}   default: belief.createBelief
//   weights / twin: `undefined` loads belief.loadWeights() / twin-model.loadTwin(); `null` means none.
// With no weights or no twin the legacy move is returned ("no model loaded"). Nothing here throws into the agent.

const T = require('./twin-model');
const F = require('./foresight');
const trace = require('./trace');

const r3 = x => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const usd = x => `${x < 0 ? '-' : ''}$${Math.abs(Math.round(x))}`;
const short = (s, n = 80) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const NOUN = { discover: 'question about the need', answer: 'answer', quote: 'quote', ask_to_buy: 'ask', follow_up: 'written follow-up', end: 'goodbye' };

function tryRequire(name) { try { return require(name); } catch { return null; } }

// ------------------------------------------------------------------ the decision rule
// 'foresight'   README §4: readiness + Monte-Carlo futures on the twin (foresight.js).
// 'value_table' the move with the highest eventual order rate measured on the exploration corpus for this exact
//               context (state × legal moves × legacy move), legacy continuation (matters.js valueTable). A move other
//               than the legacy one is chosen only when its lower bound beats the legacy move: gap − z·SE > 0, where
//               SE comes from the effective sample sizes. Little data → wide interval → the legacy move (shrinkage).
// Default: 'foresight', chosen on held-out seeds 2,000,001–2,020,000 (docs/evidence/minion-policy-comparison.md):
// foresight +0.56 orders / 100 vs legacy (CI +0.40 … +0.72); value_table at z = 3 returns the legacy move everywhere
// (no context has evidence beyond noise), at z = 2 it lost 0.15 / 100 on development seeds. opts.rule or GC_MINION_RULE
// selects the other.
const RULES = Object.freeze(['foresight', 'value_table']);
const DEFAULT_RULE = 'foresight';
const VALUE_TABLE_PATH = require('node:path').join(__dirname, 'value-table.json');
const TABLE_Z = 3;          // many contexts × moves are compared: 2 SE lets noise through (measured: z = 2 lost 0.15 orders / 100 on development seeds 1,000,001–1,020,000)
const TABLE_MIN_ESS = 100;  // below this effective sample size the normal interval is not trusted: legacy move
function loadValueTable(p = VALUE_TABLE_PATH) {
  try { const t = JSON.parse(require('node:fs').readFileSync(p, 'utf8')); return t && t.kind === 'minion_value_table' ? t : null; } catch { return null; }
}
function tableChoice(table, { state, legal, legacy, z = TABLE_Z }) {
  const key = `${state}#${legal.join(',')}#${legacy}`;
  const c = table && table.contexts ? table.contexts[key] : null;
  const L = c && c.moves[legacy];
  if (!c || !L || L.ipw === null || !(L.ess > 0)) return { move: legacy, key, known: false, gap: 0, lcb: 0 };
  const seL = Math.sqrt(Math.max(1e-12, L.ipw * (1 - L.ipw)) / L.ess);
  let best = { move: legacy, key, known: true, gap: 0, lcb: 0, value: L.ipw, value_legacy: L.ipw };
  for (const m of legal) {
    const k = c.moves[m];
    if (m === legacy || !k || k.ipw === null || !(k.ess >= TABLE_MIN_ESS) || !(L.ess >= TABLE_MIN_ESS)) continue;
    const se = Math.sqrt(Math.max(1e-12, k.ipw * (1 - k.ipw)) / k.ess + seL * seL);
    const gap = k.ipw - L.ipw; const lcb = gap - z * se;
    if (lcb > best.lcb) best = { move: m, key, known: true, gap, lcb, value: k.ipw, value_legacy: L.ipw };
  }
  return best;
}

// ------------------------------------------------------------------ labelling a real customer line (for observe)
// Customer text is untrusted input: every reader truncates it first, and no pattern has an unbounded gap.
const MAX_TEXT = 2000;
const clip = text => (text == null ? '' : String(text).slice(0, MAX_TEXT));
const RE = {
  stop: /aramay[ıi]n|yazmay[ıi]n|mesaj atmay[ıi]n|göndermeyin|geçmeyin|ulaşmay[ıi]n|listeden çıkar|don.?t (?:call|text|e-?mail|message|contact)|do not (?:call|text|e-?mail|message|contact)|stop (?:call|messag|contact|text)|unsubscribe|remove me/i,
  no: /ilgilenmiyorum|ilgimi çekmiyor|vazgeçiyorum|not interested|no longer interested|almak istemiyorum|istemiyorum|no thanks|hayır/i,
  later: /(?:gönder|yaz|ilet|send|write|e-?posta ile|by e-?mail|on whatsapp|whatsapp(?:’|')?tan)[^.?!]{0,80}(?:whatsapp|e-?posta|e-?mail|detay|details)|(?:whatsapp|e-?posta|e-?mail)[^.?!]{0,80}(?:gönder|yaz|send|write)|düşüneyim|düşünmem lazım|sonra (?:dönerim|konuşalım)|think about it|get back to you|later/i,
  buy: /satın al|alıyorum|devam edelim|let(?:'| u)s proceed|let'?s do it|i(?:'| woul)d like to buy|i(?:'| wi)ll buy|yes,? please|book it/i,
  cond: /(?<!\p{L})(?:but|if|unless|provided|once|wait|ama|eğer|şayet|şartıyla|koşuluyla|ancak|fakat|dur|varsa|olursa)(?!\p{L})/iu,
  objection: /pahalı|yüksek geliyor|emin değilim|değer mi|kararsız|expensive|too high|not sure|worth it|is it worth|concern|endişe|garanti mi|guaranteed\?/i,
  bye: /görüşürüz|goodbye|\bbye\b|iyi günler|have a nice day|take care/i,
  yes: /^(?:\W*)(?:evet|yes|yeah|sure|elbette)(?!\p{L})/iu,
};
// Label of a customer line. One reader of customer text: builder A's rule signals (signals.readSignalsSync) when the
// module is there, mapped to the twin's labels; the patterns below are only the fallback when it is not.
const on = (s, k) => Number(s[k]) >= 0.5;
function labelFromSignals(s, t) {
  if (on(s, 's_stop')) return 'stop';
  if (on(s, 's_no')) return 'no';
  if (on(s, 's_yes_conditional')) return 'yes_if';
  if (on(s, 's_yes_unconditional')) return 'yes';
  if (on(s, 's_defers') || on(s, 's_wants_channel')) return 'later';
  if (Object.keys(s).some(k => k.startsWith('s_objection_') && on(s, k))) return 'objection';
  if (on(s, 's_asks_question') || on(s, 's_unanswered') || Object.keys(s).some(k => k.startsWith('s_asks_') && on(s, k))) return 'question';
  return RE.bye.test(t) ? 'bye' : 'ack';
}
// The customer's own line closed the conversation: a goodbye, a "no", or "no further questions" with nothing asked.
// In the twin every future after such a line is "left" (LEAVE_LABELS), so no move has anything to gain from here.
const CLOSED_RE = /başka\s+(?:bir\s+)?sorum\s+yok|sorum\s+kalmad[ıi]|no\s+(?:further|other|more)\s+questions|(?:do\s?n.?t|do\s+not)\s+have\s+(?:any\s+)?(?:further|other|more)\s+questions|hepsi\s+bu\s+kadar/iu;
function closedByCustomer(signals, text) {
  const t = clip(text);
  if (!t.trim() || /\?/.test(t)) return null;
  const label = signals && Object.keys(signals).length ? labelFromSignals(signals, t) : labelByRules(t);
  if (label === 'bye' || label === 'no') return label;
  // (RE.bye misses "İyi günler": without the Turkish lower-casing the dotted capital İ is not an i.)
  return label === 'ack' && (CLOSED_RE.test(t) || RE.bye.test(t.toLocaleLowerCase('tr'))) ? 'bye' : null;
}
function labelText(text, ctx = {}) {
  const t = clip(text);
  if (!t.trim()) return 'silent';
  const S = tryRequire('./signals');
  if (S && S.readSignalsSync) { try { return labelFromSignals(S.readSignalsSync(t, ctx) || {}, t); } catch { /* fall back */ } }
  return labelByRules(t);
}
function labelByRules(text) {
  const t = clip(text);
  if (!t.trim()) return 'silent';
  if (RE.stop.test(t)) return 'stop';
  if (RE.no.test(t)) return 'no';
  const buy = RE.buy.test(t);
  if (buy || RE.yes.test(t)) {
    if (!buy && /\?/.test(t)) return RE.objection.test(t) ? 'objection' : 'question';   // "Evet, buyrun. …?" is a question
    return RE.cond.test(t) || /\?/.test(t) ? 'yes_if' : 'yes';
  }
  if (RE.later.test(t)) return 'later';
  if (RE.objection.test(t)) return 'objection';
  if (/\?/.test(t)) return 'question';
  if (RE.bye.test(t)) return 'bye';
  return 'ack';
}

// ------------------------------------------------------------------ the decider
function createDecider(opts = {}) {
  const mode = opts.mode === 'control' ? 'control' : 'shadow';
  const ruleName = String(opts.rule ?? process.env.GC_MINION_RULE ?? DEFAULT_RULE);
  const rule = RULES.includes(ruleName) ? ruleName : DEFAULT_RULE;
  let table = opts.table;   // undefined → value-table.json beside this file (loaded lazily); null → none
  let tableLoaded = table !== undefined;
  const seed = opts.seed ?? 1;
  const n = opts.n ?? 300;
  const depth = opts.depth ?? 3;
  const traceDir = opts.traceDir === undefined ? null : opts.traceDir;   // null → trace.defaultDir() at write time
  const writeTrace = opts.trace !== false;
  const now = opts.now || (() => new Date().toISOString());

  let weights = opts.weights;
  let twin = opts.twin;
  let loaded = false;
  function load() {
    if (loaded) return;
    loaded = true;
    if (weights === undefined) { const B = tryRequire('./belief'); try { weights = B && B.loadWeights ? B.loadWeights() : null; } catch { weights = null; } }
    if (twin === undefined) { try { twin = T.loadTwin(); } catch { twin = null; } }
  }
  const readinessFn = () => opts.readiness || (tryRequire('./belief') || {}).readiness || null;
  async function readSignals(text, ctx) {
    try {
      if (opts.readSignals) return (await opts.readSignals(text, ctx)) || {};
      const S = tryRequire('./signals');
      if (!S) return {};
      if (opts.decisions && S.readSignals) return (await S.readSignals(text, ctx, { decisions: opts.decisions })) || {};
      return S.readSignalsSync ? S.readSignalsSync(text, ctx) || {} : {};
    } catch { return {}; }
  }
  function newBelief() {
    const make = opts.createBelief || (opts.readiness ? null : (tryRequire('./belief') || {}).createBelief);
    if (make) { try { return make(weights); } catch { /* fall through */ } }
    let prev = null;
    return {
      update(features) {
        const rf = readinessFn();
        const r = rf ? rf(weights, features) : { p: F.makeReadiness(weights)(features), contrib: [] };
        const out = { p: r.p, prev, contrib: r.contrib || [] };
        prev = r.p;
        return out;
      },
    };
  }
  // Per-lead state is kept per run: one decider serves a whole process (serve.js), and the same lead ids come back in
  // every run and after every organizer reset.
  const leads = new Map();
  const keyOf = ctx => `${ctx.runId || 'run'}|${ctx.leadId || 'lead'}`;
  const leadState = key => { if (!leads.has(key)) leads.set(key, { belief: null, history: [], pending: null, contrib: [] }); return leads.get(key); };

  function observe(ctx = {}, { msgId = null, customerText = null } = {}) {
    try {
      const st = leads.get(keyOf(ctx));
      if (!st || !st.pending || st.pending.observed) return null;
      const label = labelText(customerText, { lang: ctx.lang, channel: ctx.channel });
      st.pending.observed = true;
      st.history.push({ state: st.pending.state, move: st.pending.move, label });
      const rec = { run_id: st.pending.run_id, lead_id: ctx.leadId, turn: st.pending.turn, actual_msg_id: msgId ?? null, actual_label: label, hit: label === st.pending.label };
      if (writeTrace) trace.writeOutcome(traceDir, rec);
      return { v: 1, kind: 'outcome', ...rec };
    } catch { return null; }
  }

  function legacy(ctx, why) { return { move: ctx.legacyMove ?? null, why, readiness: null, foresight: null }; }

  async function decide(ctx = {}) {
    load();
    if (!weights || !twin) return legacy(ctx, `no model loaded (${!weights && !twin ? 'weights and twin' : !weights ? 'weights' : 'twin'} missing): legacy move kept`);
    try {
      const leadId = ctx.leadId || 'lead';
      const st = leadState(keyOf(ctx));
      if (!st.belief) st.belief = newBelief();
      if (st.pending && !st.pending.observed && ctx.customerText !== undefined) observe(ctx, { msgId: ctx.msgId ?? null, customerText: ctx.customerText });

      const text = clip(ctx.customerText);
      const signals = await readSignals(text, ctx);
      const features = { ...(ctx.features || {}), ...signals };
      if (features.turns_left === undefined && typeof ctx.turnsLeft === 'number') features.turns_left = ctx.turnsLeft;
      if (features.n_turn === undefined && typeof ctx.turn === 'number') features.n_turn = ctx.turn;
      if (ctx.quote && features.quote_open === undefined) features.quote_open = 1;
      const b = st.belief.update(features, { msgId: ctx.msgId ?? null, text: ctx.customerText == null ? null : text, turn: ctx.turn }) || {};
      const p = typeof b.p === 'number' ? b.p : 0.5;

      const legal = Array.isArray(ctx.legalMoves) && ctx.legalMoves.length ? ctx.legalMoves : T.MOVES;
      const priceUsd = (ctx.quote && Number(ctx.quote.total_usd)) || ctx.priceUsd || opts.priceUsd || 169;
      const lang = ctx.lang === 'en' ? 'en' : 'tr';
      const fs = F.foresee({ twin, weights, readiness: readinessFn() || undefined, features, legalMoves: legal, legacyMove: ctx.legacyMove ?? null, priceUsd, n, depth, lang,
        seed: T.fnv(`${seed}|${leadId}|${ctx.turn ?? 0}`), history: st.history, p });
      let chosen = fs.candidates.find(c => c.id === fs.chosen) || null;
      let move = chosen ? chosen.move : ctx.legacyMove ?? null;
      let why = explain(fs, chosen);
      // The customer has just closed the conversation: the futures above were simulated as if it went on, which the twin
      // itself denies (after a goodbye every future is "left", worth nothing). With nothing to gain, the rules' move
      // stands. (Live, 29.11: five goodbyes got "answer" against the rules' "end": one more message to a customer who left.)
      const closed = ctx.customerText == null ? null : closedByCustomer(signals, text);
      if (closed && ctx.legacyMove && legal.includes(ctx.legacyMove) && move !== ctx.legacyMove) {
        move = ctx.legacyMove;
        chosen = fs.candidates.find(c => c.move === move && !c.blocked) || chosen;
        if (chosen) fs.chosen = chosen.id;
        why = `the customer closed the conversation (${closed === 'no' ? 'a no' : 'a goodbye'}): no future is left to weigh, the ${NOUN[move] || move} stands`;
      }
      let tableRec = null;
      if (rule === 'value_table') {
        if (!tableLoaded) { table = loadValueTable(); tableLoaded = true; }
        const tc = tableChoice(table, { state: T.keyOf(T.stateOf(features)), legal, legacy: ctx.legacyMove ?? null });
        tableRec = { key: tc.key, known: tc.known, gap: r3(tc.gap), lcb: r3(tc.lcb) };
        if (tc.move && legal.includes(tc.move)) {
          move = tc.move;
          chosen = fs.candidates.find(c => c.move === move && !c.blocked) || chosen;
          why = !tc.known ? `value table: this context was never explored: legacy move ${NOUN[move] || move} kept`
            : move === ctx.legacyMove ? `value table: no move beats the legacy ${NOUN[move] || move} by more than the noise here (eventual order rate ${Math.round(100 * tc.value_legacy)}%)`
              : `value table: ${NOUN[move] || move} sells more here than the legacy ${NOUN[ctx.legacyMove] || ctx.legacyMove} (${Math.round(100 * tc.value)}% vs ${Math.round(100 * tc.value_legacy)}% eventual orders, lower bound +${Math.round(100 * tc.lcb)} points)`;
        }
      }

      // Contributions of the customer's words to readiness (signals read from this line).
      const sig = new Set(Object.keys(signals).filter(k => Number(signals[k]) > 0));
      // belief.js reports delta in percentage points; the trace carries a share of 1 (+0.11 = +11 points).
      const fresh = (b.contrib || []).filter(c => c && sig.has(c.feature) && Math.abs(Number(c.delta) || 0) >= 0.5)
        .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 3)
        .map(c => ({ msg_id: ctx.msgId ?? null, quote: short(text, 80), delta: r3(Number(c.delta) / 100), signal: c.feature }));
      st.contrib = [...st.contrib, ...fresh].slice(-6);

      // Prediction: the most likely next customer label for the chosen move, mixed over customer types.
      const s0 = T.stateOf(features);
      const mix = new Array(T.LABELS.length).fill(0);
      const hypIdx = new Map((twin.hypotheses || []).map(h => [h.id, h]));
      for (const h of fs.hypotheses) T.cellProbs(twin, s0, move || 'answer', hypIdx.get(h.id) || null).forEach((x, i) => { mix[i] += h.weight * x; });
      if (chosen && fs.ask_move === move) { const rest = 1 - mix[0]; for (let i = 1; i < mix.length; i++) mix[i] = rest > 0 ? (mix[i] * (1 - p)) / rest : 0; mix[0] = p; }
      const predLabel = T.LABELS[mix.indexOf(Math.max(...mix))];
      const ns = T.ruleNext(s0, move || 'answer', predLabel);
      const line = T.lineFor(twin, predLabel, ns.stage, ns.n_misses, { state: s0.budget, usd: Number(ctx.budgetUsd) });

      const runId = ctx.runId || 'run';
      const record = {
        v: 1, run_id: runId, lead_id: leadId, turn: Number.isInteger(ctx.turn) ? ctx.turn : 0, at: now(), channel: trace.channelOf(ctx.channel), mode,
        legacy_move: T.MOVES.includes(ctx.legacyMove) ? ctx.legacyMove : null,
        // The demo's conversation view: the customer's line in full (truncated), the lead's name, and the English rendering
        // the seller model returned in the same call (null without a model, e.g. the offline stand-in).
        lead_name: typeof ctx.leadName === 'string' && ctx.leadName ? ctx.leadName.slice(0, 120) : null,
        customer_line: ctx.customerText == null ? null : text,
        customer_line_en: typeof ctx.customerTextEn === 'string' && ctx.customerTextEn.trim() ? clip(ctx.customerTextEn) : null,
        readiness: { p: r3(p), prev: r3(b.prev ?? null), threshold: fs.threshold, contrib: st.contrib },
        offer: { tokens_left: s0.asked ? 0 : 1, fired: !!chosen && fs.ask_move === move, quote_id: (ctx.quote && ctx.quote.quote_id) || null },
        decision: { move: move || 'answer', chosen: chosen ? chosen.id : null, reason: why },
        foresight: { engine: 'local_twin', n_futures: fs.n_futures, n_messages: fs.n_messages, ms: fs.ms, candidates: traceCandidates(fs) },
        prediction: { next_customer: lang === 'en' ? line.en : line.tr, next_customer_en: line.en, actual_msg_id: null, hit: null },
      };
      if (writeTrace) trace.writeTurn(traceDir, record);
      st.pending = { run_id: runId, turn: record.turn, state: s0, move: move || 'answer', label: predLabel, observed: false };
      return { move, why, rule, table: tableRec, readiness: { p: r3(p), prev: r3(b.prev ?? null), threshold: fs.threshold, contrib: st.contrib }, foresight: fs, prediction: { label: predLabel, ...record.prediction }, record };
    } catch (err) {
      return legacy(ctx, `minion error (${short(err && err.message, 60)}): legacy move kept`);
    }
  }
  return { decide, observe, mode, rule, get loaded() { load(); return { weights: !!weights, twin: !!twin }; } };
}

// The 3 candidates that carry text: the chosen one plus the best others, then at most one instructive blocked one.
function traceCandidates(fs) {
  const live = fs.candidates.filter(c => !c.blocked);
  const chosen = live.find(c => c.id === fs.chosen);
  const others = live.filter(c => c !== chosen).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  const pick = [chosen, ...others].filter(Boolean).slice(0, 3).sort((a, b) => (a.id < b.id ? -1 : 1));
  const blocked = fs.candidates.filter(c => c.blocked).slice(0, 1);
  return [...pick, ...blocked].map(c => ({ id: c.id, move: c.move, text: c.text, text_en: c.text_en, blocked: c.blocked, score: c.score, outcomes: c.outcomes, personas: c.personas }));
}

function explain(fs, chosen) {
  if (!chosen) return 'no legal move to simulate: legacy move kept';
  const p = fs.p.toFixed(2);
  const turns = `${fs.turns_left} turn${fs.turns_left === 1 ? '' : 's'} left`;
  if (fs.ask_move === null) {
    const lv = chosen.outcomes.leave + chosen.outcomes.opt_out;
    return `the ask is not available now (${fs.turns_left ? turns : 'no turns left'}): ${NOUN[chosen.move] || chosen.move} keeps the most futures alive, worth ${usd(chosen.value_usd)} with a ${Math.round(lv * 100)}% chance the customer leaves`;
  }
  const th = fs.threshold.toFixed(2);
  if (chosen.move === fs.ask_move) {
    return `readiness ${p} is ${fs.p >= fs.threshold ? 'above' : 'at'} the ${th} line with ${turns}: asking now is worth ${usd(fs.value_ask)} against ${usd(fs.value_wait)} for one more ${NOUN[fs.best_wait] || fs.best_wait || 'turn'}`;
  }
  return `readiness ${p} is below the ${th} line with ${turns}: one more ${NOUN[chosen.move] || chosen.move} is worth ${usd(chosen.value_usd)} against ${usd(fs.value_ask)} for asking now`;
}

module.exports = { createDecider, tableChoice, loadValueTable, RULES, DEFAULT_RULE, labelText, labelByRules, labelFromSignals, closedByCustomer, MAX_TEXT, explain, traceCandidates };
