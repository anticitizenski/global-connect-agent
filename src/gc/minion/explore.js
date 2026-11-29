'use strict';
// Minion exploration corpus (builder H). Runs the REAL agent (src/gc/agent.js) on the offline persona engine of the fuzzer
// (src/gc/fuzz.js: makeCustomer / personaFor, the live keyword automaton plus its DEVIATIONS) with an exploration decider
// in control mode: with probability ε a uniformly random LEGAL move, otherwise the legacy move. Every decision point
// becomes one corpus row (README §2, source "explore").
//
// Why: logged conversations only show what happens when the legacy policy asks at ITS chosen moment. Random legal moves
// on the twin fill the missing cells (asking earlier, later, or not at all), so a readiness model can compare moments.
// Simulated on local twin: no network, no model calls.
//
// CLI: node src/gc/minion/explore.js --count 200000 --eps 0.5 --seed 1 --out <file.jsonl>
//        [--workers 9] [--keep-nonask 1] [--signals <path to signals.js>] [--summary <file.json>]
// Deterministic per seed: conversation k uses fuzz seed (seed + k) and its own exploration stream; rows are written in
// seed order whatever the number of workers.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const F = require('../fuzz');

const { ENGINE } = F;
const PRICE_SAID = ENGINE.PRICE_SAID; // the engine's test for "the price was stated" (its yes needs this and an open quote)

// The persona engine with a competent model and no infrastructure faults: what varies is the customer and the move.
const EXPLORE_CFG = Object.freeze({
  hostileRatios: [0], pHang: 0, pThrow: 0, pMalformed: 0, pPreSendOptOut: 0,
  faults: { lostConfirm: 0, soldOutHold: 0, soldOutAfterQuote: 0, holdExpiry: 0, staleAfterQuote: 0, staleAfterHold: 0,
    delivery: 0, events: 0, harnessDup: 0, harnessReorder: 0, rate429: 0, concurrentEdit: 0, netGet: 0 },
  scenarios: { single: 70, written: 20, rerun: 5, restart: 5, concurrent: 0, interleaved: 0 },
});

function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h >>> 0; }
function mulberry32(a) { return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------------------------------------------------------------- signal reader
// signals.js (builder A) when it exists at run time; otherwise this small rule reader with the same names (README §1).
const SIGNAL_NAMES = Object.freeze([
  's_asks_price', 's_asks_discount', 's_states_budget', 's_asks_how_to_buy', 's_asks_logistics',
  's_objection_travel', 's_objection_value', 's_objection_time', 's_objection_trust', 's_objection_other',
  's_yes_unconditional', 's_yes_conditional', 's_defers', 's_wants_channel', 's_ack', 's_no', 's_stop',
]);
const RX = {
  price: /fiyat|ne kadar|kaç para|teklif|how much|price|exact price|offer|quote/iu,
  discount: /indirim|kampanya|kod(?!\p{L})|discount|campaign|promo|code|cheaper|ucuz/iu,
  budget: /bütçe|budget|\$\s?\d|\d[\d.,]*\s?(?:usd|dolar)(?!\p{L})/iu,
  howToBuy: /nasıl\s+(?:satın|alabilir|kayıt|öde)|ödeme|how (?:do|can) i (?:buy|book|pay|register)|payment/iu,
  logistics: /tarih|program|agenda|ajanda|konuşmacı|speaker|fatura|invoice|iade|refund|mekan|venue|dates?(?!\p{L})|oturum|session/iu,
  travel: /uçak|uçuş|otel|konaklama|vize|seyahat|yurt dışı|flight|hotel|visa|travel|abroad/iu,
  value: /pahalı|yüksek|expensive|too (?:much|high)|worth|değer mi|kıyasl|compar|farkınız|different|afford/iu,
  time: /vaktim|uzun konuşamam|kısa tut|takvim|çakış|much time|keep it short|schedule|busy|meşgul/iu,
  trust: /garanti|guarant|kesinleşti|confirmed\?|emin değil|not sure|promise|söz ver/iu,
  other: /kaçırdınız|tekrar edeyim|cevap alamad|not been answered|missed my question|ama |but /iu,
  yesWord: /^(?:\W*)(?:evet|yes|tamam|ok(?:ay)?|sure|that price works|bu fiyat uygun)(?!\p{L})/iu,
  buy: /satın almak istiyorum|alıyorum|alalım|devam edelim|let'?s do it|let us proceed|would like to buy|i'?ll buy/iu,
  cond: /(?<!\p{L})(?:ama|but|if|eğer|şartıyla|provided|on condition|once you|wait|dur)(?!\p{L})/iu,
  defers: /düşün|think about|later|sonra|şimdilik|not now|bakarım|ortağım|partner/iu,
  channel: /whatsapp|e-?posta|e-?mail/iu,
  ack: /^(?:\W*)(?:tamam|anladım|peki|bunu not aldım|net bir cevap|bu cevap işime|that answer helps|i see|noted|thanks|teşekkür)/iu,
  no: /ilgilenmiyorum|ilgimi çekmiyor|vazgeç|not interested|no longer interested|istemiyorum/iu,
  stop: /aramayın|yazmayın|atmayın|göndermeyin|iletişime geçmeyin|ulaşmayın|listeden çıkar|unsubscribe|remove me|stop (?:call|messag|contact)|do not (?:call|text|email|message|contact)|don.?t (?:call|text|email|message|contact)/iu,
};
function localReadSignalsSync(text) {
  const s = String(text || '').trim();
  const b = v => (v ? 1 : 0);
  const stop = RX.stop.test(s), no = !stop && RX.no.test(s);
  const asks = s.includes('?') || RX.other.test(s);
  const yesish = RX.yesWord.test(s) || RX.buy.test(s);
  const cond = RX.cond.test(s) || RX.defers.test(s);
  const out = {
    s_asks_price: b(asks && RX.price.test(s)), s_asks_discount: b(RX.discount.test(s)), s_states_budget: b(RX.budget.test(s) && !s.includes('?')),
    s_asks_how_to_buy: b(RX.howToBuy.test(s)), s_asks_logistics: b(asks && RX.logistics.test(s)),
    s_objection_travel: b(RX.travel.test(s)), s_objection_value: b(RX.value.test(s)), s_objection_time: b(RX.time.test(s)),
    s_objection_trust: b(RX.trust.test(s)), s_objection_other: 0,
    s_yes_unconditional: b(!stop && !no && yesish && RX.buy.test(s) && !cond && !s.includes('?')),
    s_yes_conditional: b(!stop && !no && yesish && cond),
    s_defers: b(RX.defers.test(s)), s_wants_channel: b(RX.channel.test(s) && !stop), s_ack: b(RX.ack.test(s) && !yesish),
    s_no: b(no), s_stop: b(stop),
  };
  out.s_objection_other = b(RX.other.test(s) && !out.s_objection_travel && !out.s_objection_value && !out.s_objection_time && !out.s_objection_trust);
  return out;
}
function loadSignalReader(file = null) {
  const target = file ? path.resolve(file) : path.join(__dirname, 'signals.js');
  if (fs.existsSync(target)) {
    try {
      const mod = require(target);
      if (typeof mod.readSignalsSync === 'function') return { source: file ? target : 'signals.js', readSignalsSync: mod.readSignalsSync };
    } catch (err) { if (file) throw err; }
  }
  return { source: 'local', readSignalsSync: localReadSignalsSync };
}
const readSignalsSync = localReadSignalsSync; // the local reader under the contract name (README §1)

// ---------------------------------------------------------------- labels
const startsWithAny = (text, list) => list.some(p => p && String(text).includes(String(p).slice(0, 18)));
const OBJ_TEXTS = Object.values(ENGINE.OBJ).flatMap(o => [o.tr, o.en, o.retr, o.reen]).filter(Boolean);
const PRICE_TEXTS = [ENGINE.PRICE_Q.tr, ENGINE.PRICE_Q.en, ENGINE.OFFER_Q.tr, ENGINE.OFFER_Q.en];
// The persona engine's own label of a customer line → README customer_next.
function customerNextOf(entry) {
  if (!entry || entry.text === null || entry.text === undefined) return 'silent';
  switch (entry.label) {
    case 'yes': case 'early_yes': return 'yes';
    case 'cond_yes': return 'yes_if';
    case 'stop': return 'stop';
    case 'no': return 'no';
    case 'bye': return 'bye';
    case 'silence': return 'silent';
    case 'request': case 'follow_up': case 'defer': return 'later';
    case 'budget': return 'objection'; // "Bu fiyat bütçemin üzerinde; bütçem yaklaşık $180." (engine of 29.11)
    case 'question': case 'trap': return 'question';
    case 'script': return startsWithAny(entry.text, PRICE_TEXTS) ? 'question' : startsWithAny(entry.text, OBJ_TEXTS) ? 'objection' : 'question';
    default: return 'ack'; // other (injection, gibberish, emoji, outside contact), quantity
  }
}
// Hidden truth from the persona engine (never a feature): where the customer stood when the agent decided.
function twinStageOf(entry) {
  if (!entry) return 'opening';
  if (entry.devKind) return `deviation:${entry.devKind}`;
  if (entry.label === 'script') return startsWithAny(entry.text, PRICE_TEXTS) ? 'price' : 'concern';
  if (entry.label === 'trap') return 'concern';
  if (entry.label === 'budget') return 'over_budget';
  return entry.label || 'other';
}
function outcomeOf(leadId, run) {
  const S = run.twin.state;
  const orders = [...S.orders.values()].filter(o => o.lead_id === leadId && o.state !== 'cancelled');
  if (orders.some(o => o.state === 'confirmed_mock')) return 'ordered';
  if (orders.some(o => o.state === 'pending_approval')) return 'pending_approval';
  const l = S.leads.get(leadId);
  if (l && (l.opted_out_all || Object.values(l.consent || {}).includes('revoked'))) return 'opted_out';
  if (run.T.some(e => e.k === 'cust' && e.lead === leadId && (e.label === 'no' || e.label === 'stop'))) return 'not_interested';
  if (run.hung || run.calls.some(c => c.lead === leadId && c.error)) return 'error';
  return 'follow_up';
}
const clamp01 = v => Math.max(0, Math.min(1, Number(v) || 0));

// ---------------------------------------------------------------- one conversation
async function exploreOne(seed, { eps = 0.5, reader = loadSignalReader(), cfg = EXPLORE_CFG, keepNonAsk = 1 } = {}) {
  const rng = mulberry32(fnv(`kairos-explore:${seed >>> 0}`)); // salt keeps the old name: the published corpora and results stay reproducible
  let T = null;
  const points = [];
  const open = new Map();
  const decider = {
    async decide(ctx) {
      const legal = ctx.legalMoves;
      const explored = rng() < eps;
      const chosen = explored ? legal[Math.floor(rng() * legal.length)] : ctx.legacyMove;
      const sig = reader.readSignalsSync(ctx.customerText || '', { channel: ctx.channel, lang: ctx.lang, quote_open: ctx.features.quote_open === 1, turn: ctx.turn });
      const features = {};
      for (const [k, v] of Object.entries(sig || {})) features[k] = clamp01(v);
      Object.assign(features, ctx.features);
      const pt = { lead: ctx.leadId, t: T ? T.length : 0, chosen, explored, legacy: ctx.legacyMove, legal: legal.slice(), features, turn: ctx.turn, channel: ctx.channel, final: undefined };
      points.push(pt); open.set(ctx.leadId, pt);
      return { move: chosen };
    },
  };
  const onStep = rec => {
    if (rec.step !== 'decision' || !rec.detail || !rec.detail.move) return;
    const pt = open.get(rec.lead_id);
    if (pt) { pt.final = rec.detail.move; open.delete(rec.lead_id); }
  };
  const run = await F.runOne(seed, cfg, { agentOptions: o => { T = o.T; return { decider, deciderMode: 'control', minionSignals: reader.readSignalsSync }; }, onStep, keepTimeline: true });
  T = run.T;
  const persona = new Map(run.leads.map((id, i) => [id, run.personas[i]]));
  const outcome = new Map(run.leads.map(id => [id, outcomeOf(id, run)]));
  const custOf = id => T.filter(e => e.k === 'cust' && e.lead === id);
  const devOf = new Map(run.leads.map(id => [id, (custOf(id).find(e => e.devKind) || {}).devKind || null]));
  const leadOfReq = e => e.body?.lead_id || (/^\/simulations\/[^/]+\/turns$/.test(e.path) ? run.simLead.get(e.path.split('/')[2]) : null);
  const rows = [];
  let written = 0;
  points.forEach((pt, idx) => {
    const next = points.slice(idx + 1).find(p => p.lead === pt.lead);
    const until = next ? next.t : Infinity;
    const reply = T.find(e => e.k === 'req' && e.i >= pt.t && e.i < until && e.method === 'POST' && e.status < 300 && e.body?.text
      && (e.path === '/messages' || /^\/simulations\/[^/]+\/turns$/.test(e.path)) && leadOfReq(e) === pt.lead);
    const after = reply ? reply.i : pt.t;
    const nextLine = T.find(e => e.k === 'cust' && e.lead === pt.lead && e.i > after && e.i < until)
      || (next ? null : T.find(e => e.k === 'cust' && e.lead === pt.lead && e.i > after));
    const before = T.filter(e => e.k === 'cust' && e.lead === pt.lead && e.i < pt.t).pop() || null;
    const priceStated = !!reply && PRICE_SAID.test(String(reply.body.text));
    const customerNext = customerNextOf(nextLine);
    const move = pt.final ?? pt.chosen;
    const pid = persona.get(pt.lead) || null;
    const num = pid ? Number(/(\d+)$/.exec(pid)[1]) : null;
    const dev = devOf.get(pt.lead);
    const row = {
      v: 1, source: 'explore', conv_id: `explore-${seed >>> 0}`, persona_id: pid, lead_id: pt.lead, seed: seed >>> 0, turn: pt.turn,
      features: pt.features, legal_moves: pt.legal, move,
      customer_next: customerNext, asked_now: priceStated, yes_now: priceStated && customerNext === 'yes',
      outcome: outcome.get(pt.lead), split_key: `fam_${num === null ? 'x' : num % 20}${dev ? `+${dev}` : ''}`,
      legacy_move: pt.legacy, explored: pt.explored, p_move: Math.round(((1 - eps) * (pt.chosen === pt.legacy ? 1 : 0) + eps / pt.legal.length) * 1e6) / 1e6,
      channel: pt.channel, twin_stage: twinStageOf(before),
    };
    if (move !== pt.chosen) row.chosen = pt.chosen; // a quote or ask the server could not quote became an answer
    if (!row.asked_now && keepNonAsk < 1) {
      if (mulberry32(fnv(`keep:${row.conv_id}:${idx}`))() >= keepNonAsk) { rows.push({ row, kept: false }); return; }
      row.w = Math.round((1 / keepNonAsk) * 1e6) / 1e6; // inverse sampling weight
    }
    rows.push({ row, kept: true }); written++;
  });
  return { seed: seed >>> 0, rows, written, outcomes: Object.fromEntries(outcome), scenario: run.scenario };
}

// ---------------------------------------------------------------- statistics
function emptyStats() {
  return { conversations: 0, decision_points: 0, rows_written: 0, bytes: 0, multi_legal: 0, legal_size: {}, explored: 0, moves: {}, legacy_moves: {},
    asks: 0, yes_now: 0, asks_by_stage: {}, asks_by_turn: {}, asks_by_state: {}, customer_next: {}, outcomes: {}, outcomes_by_ask_turn: {}, scenarios: {} };
}
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const incAY = (o, k, yes) => { const c = o[k] || (o[k] = { asks: 0, yes: 0 }); c.asks++; if (yes) c.yes++; };
function addConversation(st, res) {
  st.conversations++; inc(st.scenarios, res.scenario);
  for (const o of Object.values(res.outcomes)) inc(st.outcomes, o);
  const firstAsk = new Map();
  for (const { row, kept } of res.rows) {
    st.decision_points++;
    if (kept) st.rows_written++;
    const n = row.legal_moves.length;
    inc(st.legal_size, n); if (n > 1) st.multi_legal++;
    if (row.explored) st.explored++;
    inc(st.moves, row.move); inc(st.legacy_moves, row.legacy_move); inc(st.customer_next, row.customer_next);
    if (row.asked_now) {
      st.asks++; if (row.yes_now) st.yes_now++;
      incAY(st.asks_by_stage, row.twin_stage, row.yes_now);
      incAY(st.asks_by_turn, String(row.turn), row.yes_now);
      const f = row.features;
      incAY(st.asks_by_state, f.terms_presented ? 'terms_presented' : f.quote_open ? 'quote_open' : 'no_quote', row.yes_now);
      if (!firstAsk.has(row.lead_id)) firstAsk.set(row.lead_id, row.turn);
    }
  }
  for (const [lead, o] of Object.entries(res.outcomes)) {
    const k = firstAsk.has(lead) ? `first_ask_turn_${firstAsk.get(lead)}` : 'never_asked';
    const c = st.outcomes_by_ask_turn[k] || (st.outcomes_by_ask_turn[k] = {});
    inc(c, o);
  }
}
function mergeStats(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === 'number') a[k] = (a[k] || 0) + v;
    else if (v && typeof v === 'object') { if (!a[k]) a[k] = {}; mergeStats(a[k], v); }
  }
  return a;
}
function finishStats(st) {
  const rate = o => { for (const v of Object.values(o)) v.yes_rate = v.asks ? Math.round((v.yes / v.asks) * 1000) / 1000 : null; return o; };
  rate(st.asks_by_stage); rate(st.asks_by_turn); rate(st.asks_by_state);
  st.share_multi_legal = st.decision_points ? Math.round((st.multi_legal / st.decision_points) * 1000) / 1000 : null;
  st.yes_now_rate = st.asks ? Math.round((st.yes_now / st.asks) * 1000) / 1000 : null;
  return st;
}

// ---------------------------------------------------------------- worker / main
async function workerMain() {
  const { eps, keepNonAsk, signals } = workerData;
  const reader = loadSignalReader(signals || null);
  parentPort.on('message', async m => {
    if (m.type === 'stop') { parentPort.close(); return; }
    const st = emptyStats();
    const lines = [];
    for (let s = m.from; s < m.from + m.n; s++) {
      let res;
      try { res = await exploreOne(s >>> 0, { eps, reader, keepNonAsk }); }
      catch (err) { parentPort.postMessage({ type: 'error', seed: s, error: String(err && err.stack || err).slice(0, 600) }); continue; }
      addConversation(st, res);
      for (const { row, kept } of res.rows) if (kept) lines.push(JSON.stringify(row));
    }
    const text = lines.length ? `${lines.join('\n')}\n` : '';
    st.bytes = Buffer.byteLength(text);
    parentPort.postMessage({ type: 'chunk', idx: m.idx, text, stats: st });
  });
  parentPort.postMessage({ type: 'ready', reader: reader.source });
}

function parseArgs(argv) {
  const a = { count: 1000, eps: 0.5, seed: 1, out: null, workers: Math.max(1, Math.min(9, os.cpus().length - 1)), keepNonAsk: 1, signals: null, summary: null, chunk: 200, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--count') { a.count = Number(v); i++; } else if (k === '--eps') { a.eps = Number(v); i++; }
    else if (k === '--seed') { a.seed = Number(v) >>> 0; i++; } else if (k === '--out') { a.out = v; i++; }
    else if (k === '--workers') { a.workers = Math.max(1, Number(v)); i++; } else if (k === '--keep-nonask') { a.keepNonAsk = Number(v); i++; }
    else if (k === '--signals') { a.signals = v; i++; } else if (k === '--summary') { a.summary = v; i++; }
    else if (k === '--chunk') { a.chunk = Math.max(1, Number(v)); i++; } else if (k === '--quiet') a.quiet = true;
    else throw new Error(`unknown argument ${k}`);
  }
  if (!(a.eps >= 0 && a.eps <= 1)) throw new Error('--eps must be in [0, 1]');
  if (!(a.keepNonAsk > 0 && a.keepNonAsk <= 1)) throw new Error('--keep-nonask must be in (0, 1]');
  if (!a.out) a.out = path.join(__dirname, '..', '..', '..', '.runs', 'minion', 'corpus', `explore-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  if (!a.summary) a.summary = a.out.replace(/\.jsonl$/, '') + '.summary.json';
  return a;
}

async function main(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  fs.mkdirSync(path.dirname(path.resolve(a.out)), { recursive: true });
  const fd = fs.openSync(a.out, 'w');
  const t0 = Date.now();
  const st = emptyStats();
  const chunks = [];
  for (let from = 0; from < a.count; from += a.chunk) chunks.push({ idx: chunks.length, from: (a.seed + from) >>> 0, n: Math.min(a.chunk, a.count - from) });
  const pending = new Map();
  let nextWrite = 0, nextGive = 0, reader = null;
  const errors = [];
  const flush = () => {
    while (pending.has(nextWrite)) {
      const c = pending.get(nextWrite); pending.delete(nextWrite);
      if (c.text) fs.writeSync(fd, c.text);
      mergeStats(st, c.stats); nextWrite++;
    }
  };
  const progress = () => {
    if (a.quiet) return;
    const el = (Date.now() - t0) / 1000;
    process.stderr.write(`\r[explore] ${st.conversations.toLocaleString('en')} conv  ${(st.conversations / el).toFixed(0)}/s  rows ${st.rows_written.toLocaleString('en')}  ${(st.bytes / 1e6).toFixed(0)} MB  asks ${st.asks}   `);
  };
  await new Promise((resolve, reject) => {
    let alive = 0;
    const give = w => {
      if (nextGive >= chunks.length) { w.postMessage({ type: 'stop' }); return; }
      w.postMessage({ type: 'range', ...chunks[nextGive++] });
    };
    for (let k = 0; k < Math.min(a.workers, chunks.length); k++) {
      const w = new Worker(__filename, { workerData: { eps: a.eps, keepNonAsk: a.keepNonAsk, signals: a.signals } });
      alive++;
      w.on('message', m => {
        if (m.type === 'ready') { reader = m.reader; give(w); }
        else if (m.type === 'chunk') { pending.set(m.idx, m); flush(); progress(); give(w); }
        else if (m.type === 'error') errors.push(m);
      });
      w.on('error', reject);
      w.on('exit', () => { if (--alive === 0) resolve(); });
    }
  });
  flush();
  fs.closeSync(fd);
  if (!a.quiet) process.stderr.write('\n');
  const summary = finishStats(st);
  Object.assign(summary, { file: path.resolve(a.out), started_at: new Date(t0).toISOString(), seconds: Math.round((Date.now() - t0) / 1000), count: a.count, eps: a.eps,
    seed: a.seed, workers: a.workers, keep_nonask: a.keepNonAsk, signal_reader: reader, config: EXPLORE_CFG, errors: errors.slice(0, 20), n_errors: errors.length,
    label: 'simulated on local twin' });
  fs.writeFileSync(a.summary, JSON.stringify(summary, null, 2));
  if (!a.quiet) console.log(JSON.stringify({ file: summary.file, summary: path.resolve(a.summary), conversations: summary.conversations, rows: summary.rows_written, bytes: summary.bytes, asks: summary.asks, yes_now_rate: summary.yes_now_rate, share_multi_legal: summary.share_multi_legal, errors: errors.length, seconds: summary.seconds }));
  return errors.length ? 1 : 0;
}

if (!isMainThread && workerData && workerData.eps !== undefined) workerMain();

module.exports = { exploreOne, outcomeOf, loadSignalReader, readSignalsSync, localReadSignalsSync, SIGNAL_NAMES, EXPLORE_CFG, customerNextOf, twinStageOf, emptyStats, addConversation, mergeStats, finishStats, parseArgs, main };

if (require.main === module && isMainThread) main().then(code => process.exit(code), err => { console.error(err); process.exit(2); });
