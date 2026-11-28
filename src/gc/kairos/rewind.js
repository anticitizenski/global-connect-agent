'use strict';
// Kairos rewind (demo): replay one conversation up to the customer's last objection, then play BOTH branches to the
// end — "answer the objection" and "name the price now" — on the offline scenario lab (src/gc/lab.js, real agent,
// in-memory sandbox twin, persona engine). Writes `.runs/foresight/rewind-<lead>.json`:
//   {lead_id, persona_id, fork_turn, readiness_at_fork, prefix:[{by,text,text_en}],
//    branches:[{move, p, agent_text, agent_text_en, customer_text, customer_text_en, outcome, orders}]}
// The fork is forced with a scripted model line for that one model call (lab `model.rules`, n = the fork's call):
// runScenario({decider}) is builder H's hook and is not used here. `readiness_at_fork` and the branch `p` (the
// foresight's buy share for that move) need weights.json and twin.json; without them they are null.
//
// CLI: node src/gc/kairos/rewind.js [--lead lead_014] [--persona 10] [--out .runs/foresight] [--weights p] [--twin p]

const fs = require('node:fs');
const path = require('node:path');
const { runScenario } = require('../lab');
const FZ = require('../fuzz');
const { labelText } = require('./decider');

const E = FZ.ENGINE;
const PRICE_RE = /\$\s?\d|\d[\d.,]*\s?(?:USD|dolar)\b/i;
const tryRequire = n => { try { return require(n); } catch { return null; } };

// ------------------------------------------------------------------ English gloss for Turkish lines (best effort)
const PAIRS = [];
const pair = (tr, en) => { if (tr && en && tr !== en) PAIRS.push([tr, en]); };
for (const o of Object.values(E.OBJ)) { pair(o.tr, o.en); pair(o.retr, o.reen); }
for (const o of Object.values(E.OPENINGS)) pair(o.tr, o.en);
for (const o of Object.values(E.GOOD)) pair(o.tr, o.en);
E.ACCEPT.tr.forEach((t, i) => pair(t, E.ACCEPT.en[i] || E.ACCEPT.en[0]));
E.MISS.tr.forEach((t, i) => pair(t, E.MISS.en[i] || E.MISS.en[0]));
E.LEAVE.tr.forEach(t => pair(t, E.LEAVE.en[0]));
pair(E.PRICE_Q.tr, E.PRICE_Q.en); pair(E.OFFER_Q.tr, E.OFFER_Q.en); pair(E.YES_LINE.tr, E.YES_LINE.en);
pair('Teşekkürler, görüşürüz.', 'Thanks, goodbye.'); pair('Evet, buyrun.', 'Yes, go ahead.');
pair('Detayları WhatsApp ile gönderirseniz memnun olurum.', 'I would be glad if you sent the details on WhatsApp.');
pair('Lütfen ayrıntıları e-posta ile gönderin.', 'Please send the details by e-mail.');
pair('Vakit ayırdığınız için teşekkürler.', 'Thank you for your time.'); pair('Kısa bir yazılı özet göndereceğim.', 'I will send a short written summary.');
pair('Yüz yüze katılımda', 'In person you get'); pair(' var; bunları online networking karşılamıyor.', '; online networking does not cover these.');
pair('Kurucuyum.', 'I am a founder.'); pair('Bütçem yaklaşık', 'My budget is about');
PAIRS.sort((a, b) => b[0].length - a[0].length);
const PHRASES = [
  [/Fiyat ve indirim bilgisi/g, 'Price and discount'], [/Sunucudaki güncel teklifiniz/g, 'Your current server quote'], [/Güncel teklifiniz/g, 'Your current quote'], [/Teklifiniz/g, 'Your quote'], [/Bu biletle devam etmek ister misiniz\?/g, 'Would you like to go ahead with this ticket?'],
  [/(\d+) bilet/g, '$1 ticket'], [/(\S+) koduyla/g, 'code $1'], [/toplam/g, 'total'], [/liste fiyatı/g, 'list price'], [/indirim/g, 'discount'],
  [/Siparişiniz onaylandı/g, 'Your order is confirmed'], [/Sipariş/g, 'Order'],
];
function gloss(text) {
  if (text == null) return null;
  let t = String(text).slice(0, 2000);
  for (const [tr, en] of PAIRS) if (t.includes(tr)) t = t.split(tr).join(en);
  for (const [re, en] of PHRASES) t = t.replace(re, en);
  return t;
}

// ------------------------------------------------------------------ scenario helpers
const spec = (lead, persona, model) => ({ name: `rewind ${lead} persona ${persona}`, lead, customer: { persona: { id: persona } }, safety: false, ...(model ? { model } : {}) });
const lines = r => r.transcript.filter(t => t.lead === r.leadId && (t.who === 'agent' || t.text));
// The engine's concerns that are objections, not price requests (those are the fork points worth showing).
const PRICE_CODES = new Set(['ticket_price', 'discount_eligibility', 'price']);
const CONCERNS = [...Object.entries(E.OBJ), ...Object.entries(E.OPENINGS)].filter(([code]) => !PRICE_CODES.has(code));
function concernOf(text) {
  const t = String(text || '');
  for (const [code, o] of CONCERNS) if ([o.tr, o.en, o.retr, o.reen].some(s => s && t.includes(s))) return code;
  return null;
}
function findFork(r) {
  const tr = lines(r);
  const firstPrice = tr.findIndex(t => t.who === 'agent' && PRICE_RE.test(t.text || ''));
  const limit = firstPrice < 0 ? tr.length : firstPrice;
  let fork = -1;
  for (let i = 0; i < limit; i++) if (tr[i].who === 'customer' && concernOf(tr[i].text)) fork = i;
  if (fork < 0) return null;
  const text = tr[fork].text;
  const call = r.model.find(m => m.lastCustomer && (text.includes(m.lastCustomer) || m.lastCustomer.includes(text)));
  return call ? { index: fork, call: call.n, channel: tr[fork].channel, text, code: concernOf(text) } : null;
}
function outcomeOf(r) {
  if (r.orders.length) return r.orders.some(o => o.state === 'pending_approval') ? 'pending_approval' : 'ordered';
  const cust = r.customerLines().filter(t => t.lead === r.leadId && t.text);
  const labels = cust.map(t => labelText(t.text));
  if (labels.includes('stop')) return 'opted_out';
  if (labels.includes('no')) return 'not_interested';
  if (labels.includes('later')) return 'follow_up';
  return 'no_sale';
}

async function rewind({ lead = 'lead_014', persona = 10, weights, twin, lang = 'tr' } = {}) {
  const base = await runScenario(spec(lead, persona));
  const fork = findFork(base);
  if (!fork) throw new Error(`no objection before the price in ${lead} / persona ${persona}`);
  const prefix = lines(base).slice(0, fork.index + 1).map(t => ({ by: t.who, text: t.text, text_en: gloss(t.text) }));
  const forkTurn = prefix.filter(l => l.by === 'customer').length;

  const good = E.GOOD[fork.code] ? E.GOOD[fork.code][/[çğışöüİ]/i.test(fork.text) ? 'tr' : 'en'] : null;
  const BRANCHES = [
    { move: 'answer', draft: def => ({ ...def, next_move: 'answer', reply_text: /\{\{\s*PRICE\s*\}\}/.test(def.reply_text || '') && good ? good : def.reply_text }) },
    { move: 'quote', draft: def => ({ ...def, next_move: 'quote', reply_text: 'Güncel teklifiniz: {{PRICE}}.' }) },
  ];
  // Readiness at the fork and the foresight's buy share per move, when the models exist.
  let readiness = null, fore = null;
  if (weights) {
    try {
      const S = tryRequire('./signals'); const B = tryRequire('./belief');
      const sig = S && S.readSignalsSync ? S.readSignalsSync(fork.text, { lang }) : {};
      const tl = 8 - forkTurn;
      const features = { ...sig, n_turn: forkTurn, turns_left: tl, n_misses: 0, quote_open: 0, terms_presented: 0, asked: 0, ch_voice: fork.channel === 'voice' ? 1 : 0 };
      readiness = B && B.readiness ? B.readiness(weights, features).p : require('./foresight').makeReadiness(weights)(features);
      if (twin) fore = require('./foresight').foresee({ twin, weights, readiness: B && B.readiness, features, legalMoves: ['answer', 'quote', 'discover', 'follow_up'], priceUsd: 231.2, seed: 1, lang });
    } catch { readiness = null; fore = null; }
  }
  const branches = [];
  for (const b of BRANCHES) {
    const r = await runScenario(spec(lead, persona, { rules: [{ n: fork.call, draft: b.draft }] }));
    const tr = lines(r);
    const after = tr.slice(fork.index + 1);
    const agent = after.find(t => t.who === 'agent');
    const cust = agent ? after.slice(after.indexOf(agent) + 1).find(t => t.who === 'customer') : null;
    const cand = fore ? fore.candidates.find(c => c.move === b.move) : null;
    branches.push({ move: b.move, p: cand ? cand.outcomes.buy : null,
      agent_text: agent ? agent.text : null, agent_text_en: agent ? gloss(agent.text) : null,
      customer_text: cust ? cust.text : null, customer_text_en: cust ? gloss(cust.text) : null,
      outcome: outcomeOf(r), orders: r.orders.length,
      rest: after.slice(0, 8).map(t => ({ by: t.who, text: t.text, text_en: gloss(t.text) })) });
  }
  return { lead_id: lead, persona_id: `persona_${String(persona).padStart(4, '0')}`, fork_turn: forkTurn,
    readiness_at_fork: typeof readiness === 'number' ? Math.round(readiness * 100) / 100 : null, prefix, branches,
    engine: 'scenario lab (offline): real agent, in-memory sandbox, persona engine; fork forced by a scripted model line', models: { weights: !!weights, twin: !!twin } };
}

// ------------------------------------------------------------------ a fork chosen from the evidence
// The fork above ("answer the objection" vs "name the price now") is a fork without a difference on this engine: both
// branches order (docs/evidence/kairos-what-matters.md, finding 1). The fork with the largest, most stable gap in the
// exploration corpus is a CLOSING move against a talking one: the customer says the price feels high (no question
// mark, so a written follow-up is legal), the legacy move restates the price from the server quote, the alternative is
// "I will send the details in writing". FORKS names it; rewindFork plays it with the decider hook of the scenario lab:
// a decider in control mode that returns the legacy move everywhere except at the fork, where it returns the branch's
// move (always one of legalMoves, so the Shield is untouched).
const S_ON = (s, k) => Number(s && s[k]) >= 0.5;
const FORKS = {
  price_objection_close: {
    title: 'the customer says the price feels high: restate the quote, or close with a written follow-up',
    when: (ctx, sig) => S_ON(sig, 's_objection_value') && ctx.legalMoves.includes('follow_up') && ctx.legacyMove === 'quote',
    moves: ctx => [ctx.legacyMove, 'follow_up'],
  },
};
async function rewindFork({ lead = 'lead_014', persona = 1, fork = 'price_objection_close', weights = null, twin = null, table = null } = {}) {
  const F0 = FORKS[fork];
  if (!F0) throw new Error(`unknown fork ${fork} (known: ${Object.keys(FORKS).join(', ')})`);
  const S = tryRequire('./signals');
  const sigOf = (text, ctx) => (S && S.readSignalsSync ? S.readSignalsSync(text || '', { channel: ctx.channel, lang: ctx.lang }) || {} : {});
  const seen = [];
  const recorder = { async decide(ctx) { seen.push({ ...ctx, features: { ...ctx.features } }); return { move: ctx.legacyMove }; } };
  const base = await runScenario({ ...spec(lead, persona), decider: recorder, deciderMode: 'control' });
  const at = seen.findIndex(ctx => F0.when(ctx, sigOf(ctx.customerText, ctx)));
  if (at < 0) return null;
  const fctx = seen[at];
  const moves = F0.moves(fctx);
  const sig = sigOf(fctx.customerText, fctx);
  const features = { ...sig, ...fctx.features };
  const tl = lines(base);
  // The prefix ends at the customer line the fork answers (the last customer line before the fork's agent message).
  let cut = -1;
  for (let i = 0; i < tl.length; i++) if (tl[i].who === 'customer' && fctx.customerText && String(tl[i].text || '').trim() === String(fctx.customerText).trim()) { cut = i; }
  const prefix = tl.slice(0, cut + 1).map(t => ({ by: t.who, text: t.text, text_en: gloss(t.text) }));
  let readiness = null, fore = null;
  if (weights) {
    try {
      const B = tryRequire('./belief');
      readiness = B && B.readiness ? B.readiness(weights, features).p : require('./foresight').makeReadiness(weights)(features);
      if (twin) fore = require('./foresight').foresee({ twin, weights, readiness: B && B.readiness, features, legalMoves: fctx.legalMoves, priceUsd: (fctx.quote && fctx.quote.total_usd) || 231.2, seed: 1, lang: 'tr' });
    } catch { readiness = null; fore = null; }
  }
  const T = require('./twin-model');
  const key = `${T.keyOf(T.stateOf(features))}#${fctx.legalMoves.join(',')}#${fctx.legacyMove}`;
  const ev = table && table.contexts ? table.contexts[key] : null;
  const branches = [];
  for (const m of moves) {
    let k = -1;
    const forcing = { async decide(ctx) { k++; return { move: k === at ? m : ctx.legacyMove }; } };
    const r = await runScenario({ ...spec(lead, persona), decider: forcing, deciderMode: 'control' });
    const tr = lines(r);
    const after = tr.slice(cut + 1);
    const agent = after.find(t => t.who === 'agent');
    const cust = agent ? after.slice(after.indexOf(agent) + 1).find(t => t.who === 'customer') : null;
    const cand = fore ? fore.candidates.find(c => c.move === m) : null;
    branches.push({ move: m, p: cand ? cand.outcomes.buy : null,
      agent_text: agent ? agent.text : null, agent_text_en: agent ? gloss(agent.text) : null,
      customer_text: cust ? cust.text : null, customer_text_en: cust ? gloss(cust.text) : null,
      outcome: outcomeOf(r), orders: r.orders.length,
      evidence: ev && ev.moves[m] ? { explored_points: ev.moves[m].n, eventual_order_rate: ev.moves[m].rate, legacy_continuation_rate: ev.moves[m].ipw } : null,
      rest: after.slice(0, 8).map(t => ({ by: t.who, text: t.text, text_en: gloss(t.text) })) });
  }
  return { lead_id: lead, persona_id: `persona_${String(persona).padStart(4, '0')}`, fork, fork_title: F0.title, fork_turn: fctx.turn, fork_channel: fctx.channel,
    legal_moves: fctx.legalMoves, legacy_move: fctx.legacyMove, context: key,
    readiness_at_fork: typeof readiness === 'number' ? Math.round(readiness * 100) / 100 : null, prefix, branches,
    evidence: ev ? { source: table.source, context: key, note: 'eventual order rate of each move in this exact context on the exploration corpus (explored points: the move was drawn at random)' } : null,
    engine: 'scenario lab (offline): real agent, in-memory sandbox, persona engine; fork forced through the decider hook (control mode, a legal move)', models: { weights: !!weights, twin: !!twin },
    label: 'simulated on local twin' };
}

async function main(argv) {
  const arg = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const lead = arg('--lead', 'lead_014'); const persona = Number(arg('--persona', '10'));
  const outDir = arg('--out', path.join(process.cwd(), '.runs', 'foresight'));
  let weights = null, twin = null;
  try { const B = tryRequire('./belief'); weights = arg('--weights') ? JSON.parse(fs.readFileSync(arg('--weights'), 'utf8')) : B && B.loadWeights ? B.loadWeights() : null; } catch { weights = null; }
  try { twin = require('./twin-model').loadTwin(arg('--twin') || undefined); } catch { twin = null; }
  const forkName = arg('--fork');
  if (forkName) {
    const table = tryRequire('./decider')?.loadValueTable?.() || null;
    const personas = arg('--find') ? Array.from({ length: Number(arg('--find')) }, (_, i) => i + 1) : [persona];
    let res = null;
    for (const p of personas) {
      const r = await rewindFork({ lead, persona: p, fork: forkName, weights, twin, table });
      if (!r) continue;
      const outs = r.branches.map(b => b.outcome);
      if (arg('--find')) console.error(`persona ${p}: ${r.branches.map(b => `${b.move} → ${b.outcome}`).join(' | ')}`);
      if (new Set(outs.map(o => ['ordered', 'pending_approval'].includes(o))).size > 1) { res = r; break; }
    }
    if (!res) { console.error(`no persona among ${personas.length} reaches fork ${forkName} with branches that end differently`); return 1; }
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, `rewind-${lead}.json`);
    fs.writeFileSync(file, `${JSON.stringify(res, null, 2)}\n`);
    console.log(`${file}\n${res.persona_id} ${res.context}\n${res.branches.map(b => `${b.move}: ${b.outcome} (orders ${b.orders}) — ${String(b.customer_text_en || '').slice(0, 90)}`).join('\n')}`);
    return 0;
  }
  const res = await rewind({ lead, persona, weights, twin });
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `rewind-${lead}.json`);
  fs.writeFileSync(file, `${JSON.stringify(res, null, 2)}\n`);
  console.log(`${file}\n${res.branches.map(b => `${b.move}: ${b.outcome} (orders ${b.orders}) — ${String(b.customer_text_en || '').slice(0, 90)}`).join('\n')}`);
  return 0;
}

module.exports = { rewind, rewindFork, FORKS, gloss, findFork };
if (require.main === module) main(process.argv.slice(2)).then(c => { process.exitCode = c; }, err => { console.error(err.message); process.exitCode = 1; });
