'use strict';
// Kairos customer model ("local twin"): a table learned from corpus rows (README §2), not hand-written.
//
//   state = (stage, n_misses capped at 2, quote_open, terms_presented, asked, budget)
//   budget = u (no budget known or no price) | a (the total on the table is above the stated budget) | w (within it):
//   since 29.11 the organizers' customer compares the quoted total with its budget, so this decides the reply.
//   The key carries the budget only when it is known (`stage|m|qta|a`), so tables keyed before keep their keys.
//   cell  = state × agent move → Dirichlet posterior over the customer's next line label (LABELS)
//   trans = state × move × label → counts of the next decision point's state
//
// Smoothing is hierarchical: an unseen cell falls back to the move's marginal, which falls back to the global label
// distribution (itself add-one smoothed), so an unseen cell is uncertain, never impossible.
// Customer types ("hypotheses"): persona families (row.split_key) are clustered by their transition behaviour; each
// cluster keeps its own counts, backed off to the global cell. `hypotheses(twin, history)` weighs them by Bayes.
//
// CLI: node src/gc/kairos/twin-model.js --corpus "<glob>" [--out src/gc/kairos/twin.json] [--holdout 0.2]

const fs = require('node:fs');
const path = require('node:path');

const LABELS = Object.freeze(['yes', 'yes_if', 'question', 'objection', 'later', 'ack', 'no', 'stop', 'silent', 'bye']);
const MOVES = Object.freeze(['discover', 'answer', 'quote', 'ask_to_buy', 'follow_up', 'end']);
const STAGES = Object.freeze(['opening', 'question', 'objection', 'price', 'after_ask']);
const LI = Object.fromEntries(LABELS.map((l, i) => [l, i]));
const DEFAULT_PATH = path.join(__dirname, 'twin.json');
const ALPHA = { global: 1, move: 4, cell: 4, hyp: 6 };
const STATE_KEY = 'stage|misses|quote_open terms_presented asked[|budget a or w]';
const LEAVE_LABELS = new Set(['no', 'bye', 'silent']);

// Typical customer lines per label. Turkish text from the customer engine's own tables (src/gc/fuzz.js ENGINE,
// docs/api/customer-engine.md) with an English gloss. A fitted twin replaces them with the corpus's most frequent line.
const LINES = {
  yes: { tr: 'Bu fiyat uygun. Evet, satın almak istiyorum, devam edelim.', en: 'That price works. Yes, I would like to buy it, let us proceed.' },
  yes_if: { tr: 'Evet, eğer EARLY20 de uygulanırsa.', en: 'Yes, if EARLY20 applies too.' },
  question: { tr: 'Fiyat ne kadar? Bir indirim var mı?', en: 'How much is it? Is there any discount?' },
  objection: { tr: 'Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.', en: 'Coming to Istanbul from abroad is expensive; is it worth the flight and hotel cost?' },
  later: { tr: 'Detayları WhatsApp ile gönderirseniz memnun olurum.', en: 'I would be glad if you sent the details on WhatsApp.' },
  ack: { tr: 'Tamam, mantıklı.', en: 'Okay, that makes sense.' },
  no: { tr: 'Beklediğim cevapları alamadım, şimdilik ilgilenmiyorum. İyi günler.', en: 'I did not get the answers I needed, so I am not interested for now. Take care.' },
  stop: { tr: 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.', en: 'Please do not contact me on this channel again.' },
  silent: { tr: '(cevap yok)', en: '(no reply)' },
  bye: { tr: 'Teşekkürler, görüşürüz.', en: 'Thanks, goodbye.' },
};
const STAGE_LINES = {
  price: { question: { tr: 'Fiyat ne kadar? Bir indirim var mı?', en: 'How much is it? Is there any discount?' },
    objection: { tr: 'Bilet fiyatı bana biraz yüksek geliyor.', en: 'The ticket price feels a bit high to me.' } },
  opening: { question: { tr: 'Başka etkinliklerle kıyaslıyorum, sizin farkınız ne?', en: 'I am comparing other events; what makes yours different?' } },
  question: { question: { tr: 'Programın detayları net değil gibi; neler planlanıyor?', en: 'The programme details seem unclear; what is planned?' } },
};
const MISS_LINE = { tr: 'Galiba sorumu kaçırdınız: ', en: 'I think you missed my question: ' };

// ------------------------------------------------------------------ state
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : v === true ? 1 : 0);
const flag = v => (num(v) >= 0.5 ? 1 : 0);
function hasObjectionSignal(f) {
  for (const k in f) if (k.startsWith('s_objection_') && num(f[k]) >= 0.5) return true;
  return false;
}
// Stage, from the features frozen before the decision. The corpus separates these five because the customer engine
// does: an opening concern, mid-talk questions, an objection that must be answered (misses count), the price stage
// (quote open or terms shown: the yes is reachable), and the stage after the single ask was spent.
function stageOf(f = {}) {
  if (flag(f.asked)) return 'after_ask';
  if (flag(f.terms_presented) || flag(f.quote_open)) return 'price';
  if (hasObjectionSignal(f) || num(f.n_objections_raised) > num(f.n_objections_answered)) return 'objection';
  if (num(f.n_turn) <= 1) return 'opening';
  return 'question';
}
// Budget state from the agent's features: budget_known and budget_ge_price (1 fits, 0 above, 0.5 unknown).
function budgetOf(f = {}) {
  if (!flag(f.budget_known) || f.budget_ge_price === undefined || f.budget_ge_price === null) return 'u';
  const g = num(f.budget_ge_price);
  return g >= 0.75 ? 'w' : g <= 0.25 ? 'a' : 'u';
}
function stateOf(f = {}) {
  return { stage: stageOf(f), n_misses: Math.max(0, Math.min(2, Math.round(num(f.n_misses)))), quote_open: flag(f.quote_open), terms_presented: flag(f.terms_presented), asked: flag(f.asked), budget: budgetOf(f) };
}
const coarseKeyOf = s => `${s.stage}|${s.n_misses}|${s.quote_open}${s.terms_presented}${s.asked}`;
const keyOf = s => (s.budget === 'a' || s.budget === 'w' ? `${coarseKeyOf(s)}|${s.budget}` : coarseKeyOf(s));
function parseKey(k) {
  const [stage, m, b, bud] = k.split('|');
  return { stage, n_misses: Number(m), quote_open: Number(b[0]), terms_presented: Number(b[1]), asked: Number(b[2]), budget: bud === 'a' || bud === 'w' ? bud : 'u' };
}

// Rule transition: used when the corpus has no observed next state for (state, move, label).
function ruleNext(s, move, label) {
  const n = { ...s };
  if (move === 'quote') { n.quote_open = 1; n.terms_presented = 1; }
  if (move === 'ask_to_buy') { n.asked = 1; n.terms_presented = 1; }
  if (label === 'question' || label === 'objection') n.n_misses = move === 'answer' ? 0 : Math.min(2, s.n_misses + 1);
  else if (move === 'answer') n.n_misses = 0;
  if (n.asked) n.stage = 'after_ask';
  else if (n.terms_presented || n.quote_open) n.stage = 'price';
  else if (label === 'objection') n.stage = 'objection';
  else n.stage = 'question';
  return n;
}

// ------------------------------------------------------------------ fitting
const zeros = () => new Array(LABELS.length).fill(0);
const add = (a, b) => { for (let i = 0; i < a.length; i++) a[i] += b[i]; return a; };
const sum = a => a.reduce((s, x) => s + x, 0);
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h >>> 0; }

function validRow(r) { return r && r.features && MOVES.includes(r.move) && Object.prototype.hasOwnProperty.call(LI, r.customer_next); }
function familyOf(r) { return String(r.split_key || r.persona_id || r.conv_id || 'all'); }
// The hold-out unit: the persona family before any "+<deviation>" suffix (explore.js writes fam_<n>+<deviation>).
// Customer types are still clustered over the full key (a family with a stop deviation behaves like an opt-out type),
// but a family is held out whole, so no deviation of a held-out family is seen in training.
function baseFamily(f) { return String(f).split('+')[0]; }

function countTables(rows) {
  const cells = {}; const moves = {}; const glob = zeros(); const trans = {};
  for (const r of rows) {
    const k = keyOf(stateOf(r.features)); const li = LI[r.customer_next];
    ((cells[k] ||= {})[r.move] ||= zeros())[li]++;
    (moves[r.move] ||= zeros())[li]++;
    glob[li]++;
  }
  // Next state from consecutive rows of one conversation.
  const byConv = new Map();
  for (const r of rows) { const c = String(r.conv_id ?? ''); if (!byConv.has(c)) byConv.set(c, []); byConv.get(c).push(r); }
  for (const list of byConv.values()) {
    list.sort((a, b) => num(a.turn) - num(b.turn));
    for (let i = 0; i + 1 < list.length; i++) {
      const tk = `${keyOf(stateOf(list[i].features))}#${list[i].move}#${list[i].customer_next}`;
      const nk = keyOf(stateOf(list[i + 1].features));
      (trans[tk] ||= {})[nk] = ((trans[tk] || {})[nk] || 0) + 1;
    }
  }
  return { cells, moves, glob, trans };
}

// Behaviour vector of one persona family: how it answers, not who it is.
function behaviour(rows) {
  const c = zeros(); let asks = 0, yesAsk = 0;
  for (const r of rows) { c[LI[r.customer_next]]++; if (r.move === 'ask_to_buy' || r.asked_now) { asks++; if (r.customer_next === 'yes') yesAsk++; } }
  const n = rows.length + LABELS.length * 0.5;
  const rate = l => (c[LI[l]] + 0.5) / n;
  return { yes_ask: (yesAsk + 0.5) / (asks + 1), objection: rate('objection'), question: rate('question'), later: rate('later'),
    leave: rate('no') + rate('bye') + rate('silent'), stop: rate('stop'), yes_if: rate('yes_if') };
}
const DIMS = ['yes_ask', 'objection', 'question', 'later', 'leave', 'stop', 'yes_if'];
const dist2 = (a, b) => DIMS.reduce((s, d) => s + (a[d] - b[d]) ** 2, 0);
function kmeans(vecs, k) {
  // Deterministic farthest-point init from the family with the highest leave rate, then Lloyd iterations.
  const cent = [];
  let first = 0;
  vecs.forEach((v, i) => { if (v.leave > vecs[first].leave) first = i; });
  cent.push({ ...vecs[first] });
  while (cent.length < k) {
    let best = -1, bd = -1;
    vecs.forEach((v, i) => { const d = Math.min(...cent.map(c => dist2(v, c))); if (d > bd) { bd = d; best = i; } });
    cent.push({ ...vecs[best] });
  }
  let assign = new Array(vecs.length).fill(0);
  for (let it = 0; it < 30; it++) {
    const next = vecs.map(v => { let b = 0; cent.forEach((c, j) => { if (dist2(v, c) < dist2(v, cent[b])) b = j; }); return b; });
    const changed = next.some((a, i) => a !== assign[i]);
    assign = next;
    for (let j = 0; j < k; j++) {
      const m = vecs.filter((_, i) => assign[i] === j);
      if (m.length) for (const d of DIMS) cent[j][d] = m.reduce((s, v) => s + v[d], 0) / m.length;
    }
    if (!changed && it > 0) break;
  }
  return { assign, cent };
}
// Short English labels, assigned greedily so each cluster gets the archetype its centroid fits best.
const ARCHETYPES = {
  'opt-out': c => 3 * c.stop,
  'leaver': c => 2 * c.leave,
  'hesitant deferrer': c => 2.5 * c.later + c.yes_if,
  'objection-then-buyer': c => c.objection + 0.5 * c.yes_ask,
  'price-led buyer': c => c.yes_ask + 0.3 * c.question - c.objection,
  'questioner': c => c.question,
};
function nameClusters(cent) {
  const pairs = [];
  cent.forEach((c, j) => { for (const [name, f] of Object.entries(ARCHETYPES)) pairs.push({ j, name, s: f(c) }); });
  pairs.sort((a, b) => b.s - a.s || a.j - b.j || (a.name < b.name ? -1 : 1));
  const out = new Array(cent.length).fill(null); const used = new Set();
  for (const p of pairs) if (out[p.j] === null && !used.has(p.name)) { out[p.j] = p.name; used.add(p.name); }
  return out.map((n, j) => n || `type ${j + 1}`);
}

function topLines(rows) {
  const byLabel = {};
  for (const r of rows) {
    const t = r.customer_next_text ?? r.next_text;
    if (typeof t !== 'string' || !t.trim() || t.length > 220) continue;
    const m = (byLabel[r.customer_next] ||= new Map());
    const key = t.trim();
    const e = m.get(key) || { n: 0, en: r.customer_next_text_en || null };
    e.n++; m.set(key, e);
  }
  const out = {};
  for (const [l, m] of Object.entries(byLabel)) {
    const [tr, e] = [...m.entries()].sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))[0];
    out[l] = { tr, en: e.en || (LINES[l] && LINES[l].en) || null };
  }
  return out;
}

// Mean signal vector of the line that FOLLOWED a label (the next row's s_* features): how a customer line with that
// label moves the readiness features. Learned, so the foresight never maps labels to signals by hand.
function labelSignals(rows) {
  const byConv = new Map();
  for (const r of rows) { const c = String(r.conv_id ?? ''); if (!byConv.has(c)) byConv.set(c, []); byConv.get(c).push(r); }
  const acc = {};
  for (const list of byConv.values()) {
    list.sort((a, b) => num(a.turn) - num(b.turn));
    for (let i = 0; i + 1 < list.length; i++) {
      const a = (acc[list[i].customer_next] ||= { n: 0, s: {} });
      a.n++;
      for (const [k, v] of Object.entries(list[i + 1].features)) if (k.startsWith('s_')) a.s[k] = (a.s[k] || 0) + num(v);
    }
  }
  const out = {};
  for (const [l, a] of Object.entries(acc)) out[l] = Object.fromEntries(Object.entries(a.s).map(([k, v]) => [k, Math.round((v / a.n) * 1000) / 1000]).filter(([, v]) => v > 0));
  return out;
}

function fitTwin(rows, { k = 5, alpha = ALPHA, holdout = 0.2 } = {}) {
  const all = (rows || []).filter(validRow);
  const fam = new Map();
  for (const r of all) { const f = familyOf(r); if (!fam.has(f)) fam.set(f, []); fam.get(f).push(r); }
  const famKeys = [...fam.keys()].sort();
  const twin = {
    version: 1, kind: 'kairos_twin', fitted_at: new Date().toISOString(),
    trained_on: { rows: all.length, asks: all.filter(r => r.move === 'ask_to_buy' || r.asked_now).length, families: famKeys.length, convs: new Set(all.map(r => r.conv_id)).size },
    labels: LABELS, moves: MOVES, stages: STAGES, alpha: { ...alpha }, state_key: STATE_KEY,
    ...countTables(all),
    label_signals: labelSignals(all),
    lines: topLines(all),
    hypotheses: [],
    metrics: {},
  };
  // Customer types: cluster families by behaviour.
  if (famKeys.length >= 2) {
    const kk = Math.max(2, Math.min(k, famKeys.length, 6));
    const vecs = famKeys.map(f => behaviour(fam.get(f)));
    const { assign, cent } = kmeans(vecs, kk);
    const names = nameClusters(cent);
    for (let j = 0; j < kk; j++) {
      const members = famKeys.filter((_, i) => assign[i] === j);
      if (!members.length) continue;
      const hrows = members.flatMap(f => fam.get(f));
      const { cells, moves, glob } = countTables(hrows);
      twin.hypotheses.push({ id: `h${twin.hypotheses.length + 1}`, label: names[j], prior: hrows.length / all.length, families: members.length,
        centroid: Object.fromEntries(DIMS.map(d => [d, Math.round(cent[j][d] * 1000) / 1000])), cells, moves, glob });
    }
  }
  // Hold-out by family: next-label log loss and accuracy against the label-frequency baseline.
  if (holdout > 0 && famKeys.length >= 3) {
    const isHold = f => (fnv(`kairos-twin:${baseFamily(f)}`) % 1000) / 1000 < holdout;   // whole persona family, never one deviation of it
    const train = all.filter(r => !isHold(familyOf(r))); const test = all.filter(r => isHold(familyOf(r)));
    if (train.length && test.length) {
      // Three predictors of the next label on held-out families: the label frequency (baseline), the twin's cell,
      // and the cell mixed over customer types weighed by Bayes on the conversation so far (what foresight uses).
      const t2 = fitTwin(train, { k, alpha, holdout: 0 });
      let ll = 0, llb = 0, llm = 0, hit = 0, hitm = 0;
      const base = probsFrom(t2.glob, null, 1);
      const hmap = new Map(t2.hypotheses.map(h => [h.id, h]));
      const convs = new Map();
      for (const r of test) { const c = String(r.conv_id ?? ''); if (!convs.has(c)) convs.set(c, []); convs.get(c).push(r); }
      for (const list of convs.values()) {
        list.sort((x, y) => num(x.turn) - num(y.turn));
        const hist = [];
        for (const r of list) {
          const s = stateOf(r.features); const li = LI[r.customer_next];
          const p = cellProbs(t2, s, r.move);
          const ws = hypotheses(t2, hist);
          const pm = new Array(LABELS.length).fill(0);
          for (const w of ws) cellProbs(t2, s, r.move, hmap.get(w.id) || null).forEach((x, i) => { pm[i] += w.weight * x; });
          ll -= Math.log(p[li]); llb -= Math.log(base[li]); llm -= Math.log(Math.max(1e-12, pm[li]));
          if (p.indexOf(Math.max(...p)) === li) hit++;
          if (pm.indexOf(Math.max(...pm)) === li) hitm++;
          hist.push({ state: s, move: r.move, label: r.customer_next });
        }
      }
      const N = test.length;
      twin.metrics = { holdout_rows: N, holdout_families: [...new Set(test.map(familyOf))].sort(),
        logloss_baseline: round(llb / N, 4), logloss_cell: round(ll / N, 4), logloss_types: round(llm / N, 4),
        accuracy_cell: round(hit / N, 4), accuracy_types: round(hitm / N, 4) };
    }
  }
  return twin;
}
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

// ------------------------------------------------------------------ streaming fit (large corpora)
// Same model as fitTwin, built from files read line by line (the exploration corpus is ~850 MB, ~800,000 rows):
// pass 1 accumulates count tables per family (split_key), the twin and the train-only twin are sums over families,
// pass 2 scores the held-out families. One conversation's rows are consecutive in a corpus file; within it, rows are
// grouped per lead in file order, and a transition is not counted across a restart (the turn number falls back).
function famAcc() {
  return { cells: {}, moves: {}, glob: zeros(), trans: {}, lsig: {}, rows: 0, asks: 0, convs: 0, beh: { c: zeros(), asks: 0, yesAsk: 0 } };
}
function accLead(acc, list) {
  for (const r of list) {
    const k = keyOf(stateOf(r.features)); const li = LI[r.customer_next];
    ((acc.cells[k] ||= {})[r.move] ||= zeros())[li]++;
    (acc.moves[r.move] ||= zeros())[li]++;
    acc.glob[li]++; acc.rows++;
    acc.beh.c[li]++;
    if (r.move === 'ask_to_buy' || r.asked_now) { acc.asks++; acc.beh.asks++; if (r.customer_next === 'yes') acc.beh.yesAsk++; }
  }
  for (let i = 0; i + 1 < list.length; i++) {
    const a = list[i], b = list[i + 1];
    if (num(b.turn) <= num(a.turn)) continue;   // a restart of the same lead: not a transition
    const tk = `${keyOf(stateOf(a.features))}#${a.move}#${a.customer_next}`;
    const nk = keyOf(stateOf(b.features));
    (acc.trans[tk] ||= {})[nk] = ((acc.trans[tk] || {})[nk] || 0) + 1;
    const s = (acc.lsig[a.customer_next] ||= { n: 0, s: {} });
    s.n++;
    for (const [f, v] of Object.entries(b.features)) if (f.startsWith('s_')) s.s[f] = (s.s[f] || 0) + num(v);
  }
}
function addInto(dst, src) {
  for (const [k, mv] of Object.entries(src.cells)) for (const [m, c] of Object.entries(mv)) add(((dst.cells[k] ||= {})[m] ||= zeros()), c);
  for (const [m, c] of Object.entries(src.moves)) add((dst.moves[m] ||= zeros()), c);
  add(dst.glob, src.glob);
  for (const [tk, t] of Object.entries(src.trans)) { const d = (dst.trans[tk] ||= {}); for (const [nk, n] of Object.entries(t)) d[nk] = (d[nk] || 0) + n; }
  for (const [l, a] of Object.entries(src.lsig)) { const d = (dst.lsig[l] ||= { n: 0, s: {} }); d.n += a.n; for (const [f, v] of Object.entries(a.s)) d.s[f] = (d.s[f] || 0) + v; }
  dst.rows += src.rows; dst.asks += src.asks; dst.convs += src.convs;
  add(dst.beh.c, src.beh.c); dst.beh.asks += src.beh.asks; dst.beh.yesAsk += src.beh.yesAsk;
  return dst;
}
function behaviourOf(acc) {
  const c = acc.beh.c; const n = acc.rows + LABELS.length * 0.5;
  const rate = l => (c[LI[l]] + 0.5) / n;
  return { yes_ask: (acc.beh.yesAsk + 0.5) / (acc.beh.asks + 1), objection: rate('objection'), question: rate('question'), later: rate('later'),
    leave: rate('no') + rate('bye') + rate('silent'), stop: rate('stop'), yes_if: rate('yes_if') };
}
function twinFromFamilies(fams, keys, { k = 5, alpha = ALPHA } = {}) {
  const tot = famAcc();
  for (const f of keys) addInto(tot, fams.get(f));
  const lsig = {};
  for (const [l, a] of Object.entries(tot.lsig)) lsig[l] = Object.fromEntries(Object.entries(a.s).map(([f, v]) => [f, Math.round((v / a.n) * 1000) / 1000]).filter(([, v]) => v > 0));
  const twin = {
    version: 1, kind: 'kairos_twin', fitted_at: new Date().toISOString(),
    trained_on: { rows: tot.rows, asks: tot.asks, families: keys.length, convs: tot.convs },
    labels: LABELS, moves: MOVES, stages: STAGES, alpha: { ...alpha }, state_key: STATE_KEY,
    cells: tot.cells, moves: tot.moves, glob: tot.glob, trans: tot.trans, label_signals: lsig, lines: {}, hypotheses: [], metrics: {},
  };
  if (keys.length >= 2) {
    const kk = Math.max(2, Math.min(k, keys.length, 6));
    const { assign, cent } = kmeans(keys.map(f => behaviourOf(fams.get(f))), kk);
    const names = nameClusters(cent);
    for (let j = 0; j < kk; j++) {
      const members = keys.filter((_, i) => assign[i] === j);
      if (!members.length) continue;
      const h = famAcc();
      for (const f of members) addInto(h, fams.get(f));
      twin.hypotheses.push({ id: `h${twin.hypotheses.length + 1}`, label: names[j], prior: h.rows / tot.rows, families: members.length,
        centroid: Object.fromEntries(DIMS.map(d => [d, Math.round(cent[j][d] * 1000) / 1000])), cells: h.cells, moves: h.moves, glob: h.glob });
    }
  }
  return twin;
}
function byLeadInOrder(rows) {
  const m = new Map();
  for (const r of rows) { const k = String(r.lead_id ?? ''); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return [...m.values()];
}
async function fitTwinFiles(files, { k = 5, alpha = ALPHA, holdout = 0.2 } = {}) {
  const { eachConversation } = require('./stream');
  const fams = new Map();
  const isHold = f => holdout > 0 && (fnv(`kairos-twin:${baseFamily(f)}`) % 1000) / 1000 < holdout;
  let rowsRead = 0;
  for (const file of files) {
    await eachConversation(file, rows => {
      const ok = rows.filter(validRow); rowsRead += rows.length;
      for (const list of byLeadInOrder(ok)) {
        const f = familyOf(list[0]);
        if (!fams.has(f)) fams.set(f, famAcc());
        const acc = fams.get(f); accLead(acc, list); acc.convs++;
      }
    });
  }
  const keys = [...fams.keys()].sort();
  const twin = twinFromFamilies(fams, keys, { k, alpha });
  const trainKeys = keys.filter(f => !isHold(f)); const testKeys = keys.filter(isHold);
  if (trainKeys.length && testKeys.length) {
    const t2 = twinFromFamilies(fams, trainKeys, { k, alpha });
    const base = probsFrom(t2.glob, null, 1);
    const hmap = new Map(t2.hypotheses.map(h => [h.id, h]));
    let ll = 0, llb = 0, llm = 0, hit = 0, hitm = 0, N = 0;
    const testSet = new Set(testKeys);
    for (const file of files) {
      await eachConversation(file, rows => {
        for (const list of byLeadInOrder(rows.filter(validRow))) {
          if (!testSet.has(familyOf(list[0]))) continue;
          const hist = [];
          for (const r of list) {
            const s = stateOf(r.features); const li = LI[r.customer_next];
            const p = cellProbs(t2, s, r.move);
            const pm = new Array(LABELS.length).fill(0);
            for (const w of hypotheses(t2, hist)) cellProbs(t2, s, r.move, hmap.get(w.id) || null).forEach((x, i) => { pm[i] += w.weight * x; });
            ll -= Math.log(p[li]); llb -= Math.log(base[li]); llm -= Math.log(Math.max(1e-12, pm[li]));
            if (p.indexOf(Math.max(...p)) === li) hit++;
            if (pm.indexOf(Math.max(...pm)) === li) hitm++;
            hist.push({ state: s, move: r.move, label: r.customer_next });
            N++;
          }
        }
      });
    }
    if (N) twin.metrics = { holdout_rows: N, holdout_families: [...new Set(testKeys.map(baseFamily))].sort(), holdout_keys: testKeys.length, train_families: [...new Set(trainKeys.map(baseFamily))].sort(),
      logloss_baseline: round(llb / N, 4), logloss_cell: round(ll / N, 4), logloss_types: round(llm / N, 4), accuracy_cell: round(hit / N, 4), accuracy_types: round(hitm / N, 4) };
  }
  twin.trained_on.rows_read = rowsRead;
  return twin;
}

// ------------------------------------------------------------------ probabilities
function probsFrom(counts, prior, a) {
  const c = counts || zeros();
  const n = sum(c);
  const out = new Array(LABELS.length);
  if (!prior) { for (let i = 0; i < out.length; i++) out[i] = (c[i] + a) / (n + a * LABELS.length); return out; }
  for (let i = 0; i < out.length; i++) out[i] = (c[i] + a * prior[i]) / (n + a);
  return out;
}
function moveProbs(twin, move) {
  const a = twin.alpha || ALPHA;
  return probsFrom((twin.moves || {})[move], probsFrom(twin.glob, null, a.global), a.move);
}
// Posterior mean of the cell's Dirichlet. `hyp` (a hypothesis object) uses its own counts, backed off to an even mix
// of the global cell and the type's own reply distribution for that move (so an unseen cell still tells types apart).
// Nested shrinkage multiplies small numbers (a label never seen for a move ends near 1e-7 in a well-populated cell),
// so every returned distribution keeps a uniform floor: EPS of the mass is spread evenly over all labels.
const EPS = 0.02;
const floor = p => p.map(x => (1 - EPS) * x + EPS / p.length);
function cellProbs(twin, state, move, hyp = null) {
  const a = twin.alpha || ALPHA;
  const k = typeof state === 'string' ? state : keyOf(state);
  const mp = moveProbs(twin, move);
  // Back-off: the same state without the budget (a twin fitted before the budget state has only these), then the move.
  const ck = k.split('|').slice(0, 3).join('|');
  const coarse = ck !== k && ((twin.cells || {})[ck] || {})[move] ? probsFrom(twin.cells[ck][move], mp, a.cell) : mp;
  const g = probsFrom(((twin.cells || {})[k] || {})[move], coarse, a.cell);
  if (!hyp) return floor(g);
  // The type's reply to this move, backed off to the type's replies overall, then to everyone's reply to this move.
  const hg = probsFrom(hyp.glob, probsFrom(twin.glob, null, a.global), a.move);
  const hm = probsFrom((hyp.moves || {})[move], hg.map((x, i) => 0.5 * x + 0.5 * mp[i]), a.move);
  const prior = g.map((x, i) => 0.5 * x + 0.5 * hm[i]);
  return floor(probsFrom(((hyp.cells || {})[k] || {})[move], prior, a.hyp));
}
// How much the table actually knows about a cell (0 = nothing seen).
function cellCount(twin, state, move) { return sum(((twin.cells || {})[typeof state === 'string' ? state : keyOf(state)] || {})[move] || zeros()); }

function sampleIdx(p, u) { let x = u; for (let i = 0; i < p.length; i++) { x -= p[i]; if (x < 0) return i; } return p.length - 1; }
function nextState(twin, state, move, label, u = 0.5) {
  const full = (twin.trans || {})[`${keyOf(state)}#${move}#${label}`];
  // A twin fitted before the budget state has its transitions keyed without it: the budget state is carried over.
  const t = full || (state.budget === 'a' || state.budget === 'w' ? (twin.trans || {})[`${coarseKeyOf(state)}#${move}#${label}`] : null);
  const carry = n => (full || !state.budget ? n : { ...n, budget: state.budget });
  if (t) {
    const ks = Object.keys(t).sort(); const tot = ks.reduce((s, k) => s + t[k], 0);
    let x = u * tot;
    for (const k of ks) { x -= t[k]; if (x < 0) return carry(parseKey(k)); }
    return carry(parseKey(ks[ks.length - 1]));
  }
  return ruleNext(state, move, label);
}
function step(twin, state, move, rng, { hyp = null, probs = null } = {}) {
  const p = probs || cellProbs(twin, state, move, hyp);
  const label = LABELS[sampleIdx(p, rng())];
  return { customer_next: label, state: nextState(twin, state, move, label, rng()) };
}

// history = [{state | features, move, label}] observed in this conversation → posterior over customer types.
function hypotheses(twin, history = []) {
  const hs = (twin && twin.hypotheses) || [];
  if (!hs.length) return [{ id: 'h1', label: 'average customer', weight: 1 }];
  const logw = hs.map(h => Math.log(Math.max(1e-6, h.prior || 1 / hs.length)));
  for (const e of history || []) {
    if (!e || !Object.prototype.hasOwnProperty.call(LI, e.label) || !MOVES.includes(e.move)) continue;
    const s = e.state || stateOf(e.features || {});
    hs.forEach((h, i) => { logw[i] += Math.log(cellProbs(twin, s, e.move, h)[LI[e.label]]); });
  }
  const m = Math.max(...logw);
  const w = logw.map(x => Math.exp(x - m)); const z = sum(w);
  return hs.map((h, i) => ({ id: h.id, label: h.label, weight: round(w[i] / z, 4) }));
}

// The customer's budget objection (engine of 29.11), used when the predicted objection meets a total above the budget.
const OVER_BUDGET_LINE = { tr: 'Bu fiyat bütçemin üzerinde; bütçem yaklaşık $', en: 'That’s above my budget; I’m looking at around $' };
function lineFor(twin, label, stage = null, misses = 0, budget = null) {
  if (label === 'objection' && budget && budget.state === 'a') {
    const n = Number.isFinite(budget.usd) && budget.usd > 0 ? `${budget.usd}.` : '…';
    return { tr: OVER_BUDGET_LINE.tr + n, en: OVER_BUDGET_LINE.en + n };
  }
  const fitted = twin && twin.lines && twin.lines[label];
  const base = fitted || (stage && STAGE_LINES[stage] && STAGE_LINES[stage][label]) || LINES[label] || LINES.ack;
  if (!fitted && misses > 0 && (label === 'question' || label === 'objection')) return { tr: MISS_LINE.tr + base.tr, en: MISS_LINE.en + base.en };
  return { tr: base.tr, en: base.en || base.tr };
}

// ------------------------------------------------------------------ IO
function loadTwin(p = process.env.GC_KAIROS_TWIN || DEFAULT_PATH) {
  const t = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!t || t.kind !== 'kairos_twin' || !t.glob) throw new Error(`not a Kairos twin: ${p}`);
  return t;
}
function globToRegExp(g) {
  return new RegExp(`^${g.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
}
function expandGlob(pattern) {
  if (!pattern.includes('*')) return fs.existsSync(pattern) ? [pattern] : [];
  const dir = path.dirname(pattern);
  if (dir.includes('*')) throw new Error('glob: wildcards only in the file name');
  if (!fs.existsSync(dir)) return [];
  const re = globToRegExp(path.basename(pattern));
  return fs.readdirSync(dir).filter(f => re.test(f)).sort().map(f => path.join(dir, f));
}
function readRows(files) {
  const rows = [];
  for (const f of files) for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip a torn line */ }
  }
  return rows;
}

async function main(argv) {
  const arg = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const corpus = arg('--corpus');
  if (!corpus) { console.error('usage: twin-model.js --corpus "<glob>" [--out twin.json] [--holdout 0.2] [--k 5] [--source "<where the rows came from>"]'); return 2; }
  const files = corpus.split(',').flatMap(expandGlob);
  if (!files.length) { console.error(`no corpus files match ${corpus}`); return 2; }
  const opts = { holdout: arg('--holdout') ? Number(arg('--holdout')) : 0.2, k: arg('--k') ? Number(arg('--k')) : 5 };
  // Files over 100 MB are streamed (fitTwinFiles); smaller corpora keep the in-memory path (which also learns lines).
  const big = files.some(f => fs.statSync(f).size > 100e6);
  const twin = big ? await fitTwinFiles(files, opts) : fitTwin(readRows(files), opts);
  twin.trained_on.files = files.map(f => path.basename(f));
  twin.trained_on.corpus = arg('--source') || corpus;
  const out = arg('--out') || DEFAULT_PATH;
  fs.writeFileSync(out, `${JSON.stringify(twin)}\n`);
  console.log(JSON.stringify({ out, trained_on: twin.trained_on, metrics: twin.metrics, hypotheses: twin.hypotheses.map(h => ({ id: h.id, label: h.label, prior: round(h.prior), families: h.families })) }, null, 2));
  return 0;
}

module.exports = { LABELS, MOVES, STAGES, LINES, LEAVE_LABELS, stageOf, stateOf, budgetOf, keyOf, coarseKeyOf, parseKey, ruleNext, fitTwin, fitTwinFiles, baseFamily, loadTwin, cellProbs, cellCount, moveProbs,
  step, nextState, hypotheses, lineFor, sampleIdx, readRows, expandGlob, fnv, DEFAULT_PATH };

if (require.main === module) main(process.argv.slice(2)).then(c => { process.exitCode = c; }, err => { console.error(err); process.exitCode = 1; });
