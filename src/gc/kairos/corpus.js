'use strict';
// Kairos corpus builder (builder B). Turns logged conversations into decision-point rows (README §2) and splits rows
// into train / hold-out by whole persona family. No network, no npm dependencies, deterministic.
//
// CLI: node src/gc/kairos/corpus.js --logs "<glob>[,<glob>]" --out <file.jsonl>
//
// A "decision point" is one agent dialogue turn: the customer has just spoken, the agent chooses a move and speaks.
// Features are computed only from what existed BEFORE the agent's decision (the customer's last line, earlier lines,
// earlier agent messages, quotes created at earlier turns). The label `yes_now` is read only from the customer's very
// next line, and only when the agent's message at this point was an ask. Orders, holds and outcomes never enter
// features or labels; they are kept in `outcome` for reporting only.

const fs = require('fs');
const path = require('path');

const MAX_TURNS = 8; // createAgent default `maxTurns` (src/gc/agent.js); turns_left assumes it for logged runs.

// Fields that only exist after the decision. A row whose features carry any of them is refused (see assertFrozen).
const POST_DECISION_FIELDS = Object.freeze([
  'yes_now', 'asked_now', 'customer_next', 'outcome', 'move', 'order', 'order_state', 'ordered', 'order_id', 'hold',
  'hold_id', 'booked', 'customer_said_yes', 'disposition', 'server_disposition', 'next_intent', 'reply', 'reply_text',
  'final_price_usd_after', 'opted_out', 'stopped_reason',
]);
const POST_DECISION_PREFIXES = Object.freeze(['next_', 'post_', 'after_', 'label_', 'y_']);
// Bookkeeping of the exploration experiment (explore.js): the logging policy's move, the coin, the propensity, and the
// customer engine's hidden stage. They describe how a row was produced, never the customer the agent sees, so they
// can never be features (a readiness model that read twin_stage would be reading the engine's mind).
const EXPERIMENT_FIELDS = Object.freeze(['twin_stage', 'explored', 'p_move', 'legacy_move', 'chosen', 'split_key', 'persona_id', 'seed']);

function assertFrozen(features, where = 'row') {
  if (!features || typeof features !== 'object' || Array.isArray(features)) throw new Error(`${where}: features must be a flat object`);
  for (const [k, v] of Object.entries(features)) {
    if (POST_DECISION_FIELDS.includes(k) || POST_DECISION_PREFIXES.some(p => k.startsWith(p))) {
      throw new Error(`${where}: feature "${k}" is known only after the decision; features must be frozen before it`);
    }
    if (EXPERIMENT_FIELDS.includes(k)) throw new Error(`${where}: feature "${k}" is experiment bookkeeping (how the row was produced), never a feature`);
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${where}: feature "${k}" is not a finite number`);
  }
  return true;
}

// ---------------------------------------------------------------- signal reader
// Builder A owns signals.js. When it exists at run time we use its readSignalsSync; until then this small rule reader
// (Turkish + English, written against the 160 distinct customer lines in the logs) emits the same names.
const LOCAL_SIGNALS = Object.freeze([
  's_asks_price', 's_asks_discount', 's_states_budget', 's_asks_how_to_buy', 's_asks_logistics',
  's_objection_travel', 's_objection_value', 's_objection_time', 's_objection_trust', 's_objection_other',
  's_yes_unconditional', 's_yes_conditional', 's_defers', 's_wants_channel', 's_ack', 's_no', 's_stop',
]);
const GREETING_RE = /^(?:(?:evet,?\s*(?:buyrun|konuşabiliriz|dinliyorum)|merhaba,?\s*(?:dinliyorum|buyrun)?|alo|hello|hi|yes,?\s*(?:speaking|go on))[.!,]?\s*)+/iu;
const R = {
  price: /(?:fiyat(?:ı|)\s+(?:ne kadar|net)|net fiyat|teklif gönder|how much|exact price|what(?:'s| is) the price|price\?|fiyatı net bir rakam)/iu,
  discount: /(?:indirim|kampanya|discount|campaign|promo)/iu,
  budget: /(?:bütçem|my budget|budget is|\bbudget\b[^.]{0,20}\$\s?\d)/iu,
  howToBuy: /(?:nasıl\s+(?:satın|alabilir|kayıt|öde)|ödeme(?:yi)?\s+nasıl|how (?:do|can) i (?:buy|book|pay|register)|where do i pay|payment link|ödeme linki)/iu,
  logistics: /(?:tarih|program|konuşmacı|katılımcı profili|fatura|invoice|ingilizce|english|turkish|iki dil|dil arasında|dates?\b|speakers?|agenda|iade|refund|venue|mekan)/iu,
  travel: /(?:seyahat|uçak|otel|yolculuk|yurt dışından|travel|flight|flying|hotel|visa|vize)/iu,
  value: /(?:fiyat[ıi]? .*yüksek|yüksek geliyor|pahalı|price feels|too expensive|expensive|worth|değer mi|karşılığını|farkınız|kıyaslıyorum|compar|sektörüme gerçekten uygun|really fit my)/iu,
  time: /(?:vaktim|uzun konuşamam|kısa tut|kısa ve öz|much time|talk long|keep it short|başka bir programım|acele karar|in a hurry|hızlı ilerleyelim)/iu,
  trust: /(?:garanti mi|garanti(?:li)? değil|guaranteed\?|is that guaranteed|ikna olmuş değilim|not convinced|emin değilim|not sure)/iu,
  other: /(?:sorumu kaçırdınız|cevaplanmadı|tekrar edeyim|hâlâ duymadım|söylemediniz|not getting answers|you missed my question|still haven't|net değil gibi|cevap alamad)/iu,
  yesWord: /(?<!\p{L})(?:yes|yeah|yep|sure|deal|evet|tamam|kabul|onaylıyorum|go\s+ahead|let'?s\s+proceed|let\s+us\s+proceed|devam\s+edelim)(?!\p{L})/iu,
  buyWish: /(?:satın\s+al(?:mak|ayım|ıyorum)|almak\s+ist(?:iyorum|iyoruz)|alalım|alıyorum|alayım|i\s+(?:want|would\s+like|'d\s+like)\s+to\s+(?:buy|book|purchase|get)|would like to buy|i'?ll\s+take|let'?s\s+(?:book|buy|proceed|do\s+it)|let us proceed|book\s+(?:it|me)\b)/iu,
  conditional: /(?:\bif\b|\bprovided\b|\bunless\b|as long as|\bbut\b|\beğer\b|\bama\b|\bancak\b|\bfakat\b|varsa|olursa|şartıyla|koşuluyla|\?)/iu,
  defers: /(?:ortağımla|ekibimle|karar veriyoruz|düşüneyim|düşüneceğim|sonra (?:dönerim|bakarım)|birlikte bakarız|orada bakarım|think about it|discuss (?:it )?with|talk to my|get back to you|later|şimdilik)/iu,
  channel: /(?:whatsapp|e-?posta|e-?mail|\bmail\b)/iu,
  ack: /(?:işime yaradı|net bir cevap|anladım|not aldım|tamam, mantıklı|mantıklı|güven verdi|rahatlattı|that answer helps|clear answer|i see|noted|makes sense|reassur|teşekkürler|thanks|thank you|sağ olun)/iu,
  no: /(?:ilgilenmiyorum|vazgeçiyorum|not interested|i will pass|no thanks|hayır)/iu,
  stop: /(?:iletişime geçmeyin|bir daha aramayın|do not contact|don't contact|stop (?:calling|messaging|contacting)|unsubscribe|remove me)/iu,
};

let agentHelpers = null;
function helpers() {
  if (agentHelpers === null) {
    try { const a = require('../agent'); agentHelpers = { hardStop: a.hardStop, isPurchaseQuestion: a.isPurchaseQuestion }; }
    catch { agentHelpers = { hardStop: () => null, isPurchaseQuestion: () => false }; }
  }
  return agentHelpers;
}

function localReadSignalsSync(text, ctx = {}) {
  const out = Object.fromEntries(LOCAL_SIGNALS.map(n => [n, 0]));
  const raw = String(text || '');
  const s = raw.replace(GREETING_RE, '');
  if (!s.trim()) return out;
  const hard = helpers().hardStop(s);
  out.s_stop = hard === 'stop_all' || hard === 'stop_channel' || R.stop.test(s) ? 1 : 0;
  out.s_no = out.s_stop ? 0 : (hard === 'no' || R.no.test(s) ? 1 : 0);
  out.s_asks_price = R.price.test(s) ? 1 : 0;
  out.s_asks_discount = R.discount.test(s) ? 1 : 0;
  out.s_states_budget = R.budget.test(s) ? 1 : 0;
  out.s_asks_how_to_buy = R.howToBuy.test(s) ? 1 : 0;
  out.s_asks_logistics = R.logistics.test(s) ? 1 : 0;
  out.s_objection_travel = R.travel.test(s) ? 1 : 0;
  out.s_objection_value = R.value.test(s) ? 1 : 0;
  out.s_objection_time = R.time.test(s) ? 1 : 0;
  // "Garanti olmadığını açıkça söylemeniz güven verdi." resolves a trust worry, it does not raise one.
  out.s_objection_trust = R.trust.test(s) && !/güven verdi|reassur/iu.test(s) ? 1 : 0;
  out.s_objection_other = R.other.test(s) ? 1 : 0;
  const yes = R.yesWord.test(s) || R.buyWish.test(s);
  const cond = R.conditional.test(s) || R.defers.test(s);
  out.s_yes_unconditional = yes && R.buyWish.test(s) && !cond && !out.s_no && !out.s_stop ? 1 : 0;
  out.s_yes_conditional = yes && !out.s_yes_unconditional && R.conditional.test(s) && !out.s_no && !out.s_stop ? 1 : 0;
  out.s_defers = R.defers.test(s) && !out.s_yes_unconditional ? 1 : 0;
  out.s_wants_channel = R.channel.test(s) && !out.s_stop ? 1 : 0;
  out.s_ack = R.ack.test(s) ? 1 : 0;
  return out;
}

let signalReader = null;
// Returns {source:'signals.js'|'local', read(text, ctx)}. Checked once per process.
function getSignalReader({ fresh = false } = {}) {
  if (signalReader && !fresh) return signalReader;
  const file = path.join(__dirname, 'signals.js');
  if (fs.existsSync(file)) {
    try {
      const mod = require(file);
      if (typeof mod.readSignalsSync === 'function') {
        signalReader = { source: 'signals.js', read: (t, c) => mod.readSignalsSync(t, c) };
        return signalReader;
      }
    } catch (err) { process.emitWarning(`kairos/corpus: signals.js failed to load (${err.message}); using local rule reader`); }
  }
  signalReader = { source: 'local', read: localReadSignalsSync };
  return signalReader;
}

// ---------------------------------------------------------------- reconstruction helpers
const CURRENCY_RE = /(?:\d[\d.,]*\s*(?:USD|EUR|TRY|TL|GBP)\b|\$\s?\d|€\s?\d|₺\s?\d|\d\s?₺)/u;
const AMOUNT_RE = /(?:toplam|total)[^0-9$€₺]{0,12}\$?\s?(\d+(?:[.,]\d+)?)/iu;
const BOOKING_TEXT_RE = /(?:order_[0-9a-f]{6,}|siparişiniz onaylandı|your order is confirmed|incelemeye gönderildi|sent for review|onay bekliyor|awaiting (?:organi[sz]er )?approval)/iu;
const MISS_RE = /(?:sorumu kaçırdınız|sorum henüz cevaplanmadı|tekrar edeyim|you missed my question|i'?ll repeat|still not answered)/iu;
const BYE_RE = /(?:görüşürüz|iyi günler|sağ olun|take care|talk soon|goodbye|\bbye\b|have a nice day)/iu;
const BUDGET_RE = /(?:bütçem\s+(?:yaklaşık\s+)?|budget\s+(?:is\s+)?(?:about\s+|around\s+|roughly\s+)?)\$?\s?(\d{2,6})/iu;
const SEGMENTS = ['founder', 'investor', 'student', 'operator'];
const CHANNELS = ['voice', 'whatsapp', 'email'];
const OUTCOMES = { ordered: 'ordered', pending: 'pending_approval', pending_approval: 'pending_approval', follow_up: 'follow_up', opted_out: 'opted_out', not_interested: 'not_interested', error: 'error' };

const statesPrice = t => CURRENCY_RE.test(String(t || ''));
const amountIn = t => { const m = AMOUNT_RE.exec(String(t || '')); return m ? Number(m[1].replace(',', '.')) : null; };
const budgetIn = t => { const m = BUDGET_RE.exec(String(t || '')); return m ? Number(m[1]) : null; };
const anyObjection = sig => Object.keys(sig).some(k => k.startsWith('s_objection_') && sig[k] >= 0.5);

// customer_next from the next customer line (or its absence).
function customerNext(text, sig) {
  if (text === null || text === undefined || !String(text).trim()) return 'silent';
  if (sig.s_stop >= 0.5) return 'stop';
  if (sig.s_no >= 0.5) return 'no';
  if (sig.s_yes_unconditional >= 0.5) return 'yes';
  if (sig.s_yes_conditional >= 0.5) return 'yes_if';
  if (anyObjection(sig)) return 'objection';
  if (/\?/.test(text)) return 'question';
  if (sig.s_defers >= 0.5 || sig.s_wants_channel >= 0.5) return 'later';
  if (BYE_RE.test(text)) return 'bye';
  return 'ack';
}

function personaNum(rec) {
  if (Number.isFinite(rec.persona_num)) return rec.persona_num;
  const m = /(\d+)\s*$/.exec(String(rec.persona_id || ''));
  return m ? Number(m[1]) : null;
}
const familyOf = rec => { const n = personaNum(rec); return n === null ? `fam_${rec.persona_id || 'unknown'}` : `fam_${n % 20}`; };

// Per-turn step slices from steps_log: for agent turn k, the decision step and whether a quote / a booking happened
// between turn k-1 and turn k. Returns null when the record has no steps_log (the rehearsal logs).
function stepSlices(rec) {
  const steps = Array.isArray(rec.steps_log) ? rec.steps_log : null;
  if (!steps) return null;
  const out = [];
  let cur = { decision: null, quote: null, booked: false };
  for (const st of steps) {
    if (st.s === 'decision') cur.decision = st.d || {};
    else if (st.s === 'quote') cur.quote = st.d || {};
    else if (st.s === 'hold' || st.s === 'order' || st.s === 'book_result') cur.booked = true;
    else if (st.s === 'turn') { out.push(cur); cur = { decision: null, quote: null, booked: false }; }
  }
  return out;
}

// One conversation record → decision-point rows plus a list of problems (the record is skipped when it cannot be aligned).
function rowsFromRecord(rec, { source = 'log', convPrefix = '', reader = getSignalReader() } = {}) {
  const problems = [];
  const transcript = Array.isArray(rec.transcript) ? rec.transcript : [];
  const slices = stepSlices(rec);
  const nTurns = slices ? slices.length : Number(rec.agent_turns) || 0;
  const outIdx = [];
  transcript.forEach((t, i) => { if (t.dir === 'out') outIdx.push(i); });
  if (nTurns === 0) return { rows: [], problems: ['no agent dialogue turns'] };
  if (outIdx.length < nTurns) return { rows: [], problems: [`transcript has ${outIdx.length} agent messages, ${nTurns} dialogue turns expected`] };
  if (slices) {
    const turnSteps = rec.steps_log.filter(s => s.s === 'turn');
    for (let k = 0; k < nTurns; k++) {
      const prefix = String(turnSteps[k]?.d?.text || '').replace(/…$/u, '').slice(0, 60);
      if (!transcript[outIdx[k]].text.startsWith(prefix)) return { rows: [], problems: [`turn ${k + 1} text does not match the transcript`] };
    }
  }
  const seg = String(rec.segment || '').toLowerCase();
  const family = familyOf(rec);
  const outcome = OUTCOMES[rec.outcome] || 'error';
  const missTexts = new Set((rec.misses || []).map(m => m && m.customer).filter(Boolean));
  const convId = `${convPrefix}${rec.lead_id || ''}:${rec.simulation_id || rec.persona_id || ''}`;
  const rows = [];
  let state = { quoteOpen: false, termsPresented: false, asked: false, booked: false, price: null, budget: null, objections: 0, objectionsBeforeLine: 0, misses: 0 };
  for (let k = 0; k < nTurns; k++) {
    const oi = outIdx[k];
    const prevOi = k ? outIdx[k - 1] : -1;
    const custLines = transcript.slice(prevOi + 1, oi).filter(t => t.dir === 'in').map(t => String(t.text || ''));
    const lastLine = custLines.length ? custLines[custLines.length - 1] : '';
    const channel = transcript[oi].channel || 'voice';
    const ctx = { channel, lang: rec.lead_language || null, quote_open: state.quoteOpen, turn: k + 1 };
    // state from customer lines up to and including the current one (all said before the decision)
    let lastSig = null;
    const objectionsBefore = state.objections;
    for (const line of custLines) {
      const sig = reader.read(line, ctx);
      if (anyObjection(sig)) state.objections++;
      if (missTexts.has(line) || MISS_RE.test(line)) state.misses++;
      const b = budgetIn(line);
      if (b !== null) state.budget = b;
      lastSig = sig;
    }
    if (!lastSig) lastSig = reader.read('', ctx);
    const features = { ...lastSig };
    for (const key of Object.keys(features)) features[key] = Math.max(0, Math.min(1, Number(features[key]) || 0));
    Object.assign(features, {
      n_turn: k + 1,
      turns_left: MAX_TURNS - k,
      n_misses: state.misses,
      n_objections_raised: state.objections,
      n_objections_answered: objectionsBefore, // objections the agent already replied to (raised on earlier lines)
      quote_open: state.quoteOpen ? 1 : 0,
      terms_presented: state.termsPresented ? 1 : 0,
      asked: state.asked ? 1 : 0,
      budget_known: state.budget !== null ? 1 : 0,
      budget_ge_price: state.budget !== null && state.price !== null ? (state.budget >= state.price ? 1 : 0) : 0.5,
    });
    for (const c of CHANNELS) features[`ch_${c}`] = channel === c ? 1 : 0;
    for (const s of SEGMENTS) features[`seg_${s}`] = seg === s ? 1 : 0;
    assertFrozen(features, `${convId} turn ${k + 1}`);

    // what the agent did at this point (post-decision: goes to move / asked_now, never to features)
    const agentText = String(transcript[oi].text || '');
    const slice = slices ? slices[k] : null;
    const bookingTurn = slice ? slice.booked : BOOKING_TEXT_RE.test(agentText);
    const loggedMove = slice?.decision?.move || null;
    const quoteNow = slice ? !!slice.quote : (statesPrice(agentText) && !state.quoteOpen);
    const quoteExists = state.quoteOpen || quoteNow || (!slices && statesPrice(agentText));
    const move = bookingTurn ? 'book' : loggedMove || (statesPrice(agentText) ? (state.termsPresented ? 'ask_to_buy' : 'quote') : (k === nTurns - 1 ? 'end' : 'answer'));
    const askedNow = !bookingTurn && !state.booked && quoteExists
      && (statesPrice(agentText) || loggedMove === 'ask_to_buy' || helpers().isPurchaseQuestion(agentText));

    // the customer's very next line: the first 'in' after this agent message (before the next agent turn)
    const nextOi = k + 1 < outIdx.length ? outIdx[k + 1] : transcript.length;
    const nextIn = transcript.slice(oi + 1, k + 1 < nTurns ? nextOi : transcript.length).find(t => t.dir === 'in');
    const nextText = nextIn ? String(nextIn.text || '') : null;
    const nextSig = reader.read(nextText || '', { ...ctx, turn: k + 2 });
    const cn = customerNext(nextText, nextSig);
    const row = {
      v: 1, source, conv_id: convId, persona_id: rec.persona_id || null, lead_id: rec.lead_id || null, seed: null,
      turn: k + 1, features, legal_moves: null, move, move_logged: !!loggedMove,
      customer_next: cn, asked_now: !!askedNow, yes_now: !!askedNow && cn === 'yes',
      outcome, split_key: family,
    };
    if (slice?.decision?.intent) row.logged_intent = slice.decision.intent; // the agent's read of the customer's last line
    if (askedNow && slices && k + 1 < nTurns && slices[k + 1]?.decision?.intent) row.logged_next_intent = slices[k + 1].decision.intent;
    rows.push(row);

    // update state with what this turn did (affects the NEXT decision point only)
    if (quoteNow) {
      state.quoteOpen = true;
      const p = Number(slice?.quote?.final_price_usd);
      state.price = Number.isFinite(p) ? p : (amountIn(agentText) ?? state.price);
    }
    if (!slices && statesPrice(agentText) && state.price === null) state.price = amountIn(agentText);
    if (statesPrice(agentText) && !bookingTurn) state.termsPresented = true;
    if (askedNow) state.asked = true;
    if (bookingTurn) state.booked = true;
  }
  return { rows, problems };
}

function readJsonl(file) {
  const out = [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((l, i) => { if (!l.trim()) return; try { out.push(JSON.parse(l)); } catch { throw new Error(`${file}:${i + 1}: invalid JSON`); } });
  return out;
}

// Expand "<glob>[,<glob>]" (or an array) into sorted unique absolute file paths.
function expandGlobs(spec, cwd = process.cwd()) {
  const parts = (Array.isArray(spec) ? spec : String(spec || '').split(',')).map(s => s.trim()).filter(Boolean);
  const files = new Set();
  for (const p of parts) {
    if (!/[*?[{]/.test(p)) { const abs = path.resolve(cwd, p); if (fs.existsSync(abs)) files.add(abs); continue; }
    for (const f of fs.globSync(p, { cwd })) files.add(path.resolve(cwd, f));
  }
  return [...files].sort();
}

// fromLogs(paths) → {rows, stats}. `paths` = array of files or a glob spec.
function fromLogs(paths, { reader = getSignalReader() } = {}) {
  const files = typeof paths === 'string' ? expandGlobs(paths) : expandGlobs(paths);
  const rows = [];
  const stats = { files: files.length, conversations: 0, skipped: [], signal_reader: reader.source };
  for (const file of files) {
    const prefix = `${path.basename(path.dirname(file))}:`;
    for (const rec of readJsonl(file)) {
      if (!Array.isArray(rec.transcript)) continue;
      stats.conversations++;
      const r = rowsFromRecord(rec, { source: 'log', convPrefix: prefix, reader });
      if (!r.rows.length) stats.skipped.push({ file, lead_id: rec.lead_id, persona_id: rec.persona_id, why: r.problems.join('; ') });
      rows.push(...r.rows);
    }
  }
  return { rows, stats };
}

// Load corpus rows from files that are either corpus JSONL (README §2) or raw conversation logs (auto-detected per line).
function loadCorpus(spec, opts = {}) {
  const files = expandGlobs(spec, opts.cwd);
  const rows = [];
  const stats = { files, conversations: 0, skipped: [], signal_reader: null, by_file: {} };
  for (const file of files) {
    const prefix = `${path.basename(path.dirname(file))}:`;
    let n = 0;
    for (const rec of readJsonl(file)) {
      if (Array.isArray(rec.transcript)) {
        const reader = opts.reader || getSignalReader();
        stats.signal_reader = reader.source;
        stats.conversations++;
        const r = rowsFromRecord(rec, { source: 'log', convPrefix: prefix, reader });
        if (!r.rows.length) stats.skipped.push({ file, lead_id: rec.lead_id, persona_id: rec.persona_id, why: r.problems.join('; ') });
        rows.push(...r.rows); n += r.rows.length;
      } else if (rec && rec.features && rec.split_key !== undefined) { rows.push(rec); n++; }
    }
    stats.by_file[file] = n;
  }
  return { rows, stats };
}

// Streaming variant of loadCorpus for files too large to read as one string (the exploration corpus is ~850 MB).
// Corpus rows are slimmed as they are read: only the fields the readiness pipeline uses are kept, and the features of a
// row WITHOUT an ask keep only their non-zero entries (the report's cell tables read those; an ask row keeps every
// feature). Experiment bookkeeping (twin_stage, explored, p_move, legacy_move) is dropped here: it never reaches a fit.
const SLIM_ALWAYS = new Set(['n_turn', 'terms_presented', 'n_objections_raised']);
const KEEP = ['v', 'source', 'conv_id', 'persona_id', 'lead_id', 'turn', 'asked_now', 'yes_now', 'split_key', 'outcome'];
function slimRow(rec) {
  const r = {};
  for (const k of KEEP) if (rec[k] !== undefined) r[k] = rec[k];
  if (rec.asked_now) r.features = rec.features;
  else { const f = {}; for (const [k, v] of Object.entries(rec.features || {})) if (v || SLIM_ALWAYS.has(k)) f[k] = v; r.features = f; }
  return r;
}
async function loadCorpusStream(spec, opts = {}) {
  const readline = require('node:readline');
  const files = expandGlobs(spec, opts.cwd);
  const rows = [];
  const stats = { files, conversations: 0, skipped: [], signal_reader: null, by_file: {} };
  for (const file of files) {
    const prefix = `${path.basename(path.dirname(file))}:`;
    let n = 0, ln = 0;
    const rl = readline.createInterface({ input: fs.createReadStream(file, { highWaterMark: 1 << 22 }), crlfDelay: Infinity });
    for await (const line of rl) {
      ln++;
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { throw new Error(`${file}:${ln}: invalid JSON`); }
      if (Array.isArray(rec.transcript)) {
        const reader = opts.reader || getSignalReader();
        stats.signal_reader = reader.source;
        stats.conversations++;
        const r = rowsFromRecord(rec, { source: 'log', convPrefix: prefix, reader });
        if (!r.rows.length) stats.skipped.push({ file, lead_id: rec.lead_id, persona_id: rec.persona_id, why: r.problems.join('; ') });
        rows.push(...r.rows); n += r.rows.length;
      } else if (rec && rec.features && rec.split_key !== undefined) { rows.push(opts.slim === false ? rec : slimRow(rec)); n++; }
    }
    stats.by_file[file] = n;
  }
  return { rows, stats };
}

// ---------------------------------------------------------------- split
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffled(arr, seed) {
  const a = arr.slice(); const rnd = mulberry32(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// The train / hold-out unit: the persona family BEFORE any "+<deviation>" suffix. explore.js writes split_key as
// fam_<persona mod 20>+<first deviation>; grouping by the whole key would put one family on both sides of the split.
const familyKey = r => String(r && typeof r === 'object' ? r.split_key : r).split('+')[0];

// Whole families go to one side; never split by row. Returns {train, holdout, trainKeys, holdoutKeys}.
function splitByKey(rows, holdoutShare = 0.3, seed = 1) {
  if (!(holdoutShare > 0 && holdoutShare < 1)) throw new Error('holdoutShare must be in (0, 1)');
  const keys = [...new Set(rows.map(familyKey))].sort();
  const nHold = keys.length < 2 ? 0 : Math.min(keys.length - 1, Math.max(1, Math.round(keys.length * holdoutShare)));
  const holdoutKeys = shuffled(keys, seed).slice(0, nHold).sort();
  const hold = new Set(holdoutKeys);
  const train = []; const holdout = [];
  for (const r of rows) (hold.has(familyKey(r)) ? holdout : train).push(r);
  return { train, holdout, trainKeys: keys.filter(k => !hold.has(k)), holdoutKeys };
}

module.exports = {
  MAX_TURNS, POST_DECISION_FIELDS, EXPERIMENT_FIELDS, LOCAL_SIGNALS, familyKey, loadCorpusStream, slimRow, assertFrozen, localReadSignalsSync, getSignalReader,
  rowsFromRecord, fromLogs, loadCorpus, expandGlobs, splitByKey, mulberry32, shuffled, customerNext, familyOf,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const logs = get('--logs'); const out = get('--out');
  if (!logs || !out) { console.error('usage: node src/gc/kairos/corpus.js --logs "<glob>[,<glob>]" --out <file.jsonl>'); process.exit(2); }
  const { rows, stats } = fromLogs(logs);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  console.log(JSON.stringify({ out, rows: rows.length, asks: rows.filter(r => r.asked_now).length, conversations: stats.conversations, skipped: stats.skipped.length, signal_reader: stats.signal_reader }));
}
