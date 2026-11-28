'use strict';
// Decision points of real agent conversations → corpus rows (README §2). Used by the arena (source "arena"): the agent
// runs with a shadow decider wrapped by this recorder, which keeps every decision point (features frozen before the
// decision: the agent's state features plus the rule signals of the customer's line) and labels it with the customer's
// next line (decider.observe, called by the agent). After the conversation `rowsFor` joins the agent's `decision` steps
// (the FINAL move, after the quote check) and the outcome.
//
//   const rec = createPointRecorder(createDecider({ mode: 'shadow', trace: false }));
//   runScenario({ …, decider: rec.decider, deciderMode: 'shadow' })  →  r
//   rec.rowsFor(r, { source: 'arena', conv_id, split_key, seed })   →  [row, …]

const { labelText } = require('./decider');

const clamp01 = v => Math.max(0, Math.min(1, Number(v) || 0));
const ASK_MOVES = new Set(['ask_to_buy', 'quote']); // "the ask" = presenting the terms (README, top)

function ruleSignals(text, ctx) {
  try { const S = require('./signals'); return S.readSignalsSync(text || '', ctx) || {}; } catch { return {}; }
}

function createPointRecorder(inner, { readSignals = ruleSignals } = {}) {
  const points = [];
  const open = new Map(); // lead → the point waiting for the customer's next line
  const decider = {
    mode: 'shadow',
    async decide(ctx = {}) {
      const sig = readSignals(ctx.customerText || '', { channel: ctx.channel, lang: ctx.lang, quote_open: ctx.features?.quote_open === 1, turn: ctx.turn });
      const features = {};
      for (const [k, v] of Object.entries(sig || {})) features[k] = clamp01(v);
      Object.assign(features, ctx.features || {});
      const pt = { lead: ctx.leadId || null, turn: Number.isInteger(ctx.turn) ? ctx.turn : 0, channel: ctx.channel || null, features, legal: (ctx.legalMoves || []).slice(),
        legacy: ctx.legacyMove ?? null, kairos: null, p: null, customer_next: null };
      points.push(pt); open.set(pt.lead, pt);
      const r = inner ? await inner.decide(ctx) : { move: ctx.legacyMove ?? null };
      if (r) { pt.kairos = r.move ?? null; pt.p = typeof r.readiness?.p === 'number' ? r.readiness.p : null; }
      return r;
    },
    observe(ctx = {}, x = {}) {
      const pt = open.get(ctx.leadId || null);
      if (pt && pt.customer_next === null) { pt.customer_next = labelText(x.customerText, { lang: ctx.lang, channel: ctx.channel }); open.delete(pt.lead); }
      try { return inner && typeof inner.observe === 'function' ? inner.observe(ctx, x) : null; } catch { return null; }
    },
  };

  function outcomeOf(r, leadId) {
    const b = (r.forLead && r.forLead(leadId)) || r;
    const orders = (b.orders || []).filter(o => o && o.state !== 'cancelled');
    if (orders.some(o => /^confirmed/.test(String(o.state)))) return 'ordered';
    if (orders.some(o => /pending/.test(String(o.state)))) return 'pending_approval';
    const lead = b.lead || {};
    if (lead.opted_out_all || Object.values(lead.consent || {}).includes('revoked')) return 'opted_out';
    if (points.some(p => p.lead === leadId && (p.customer_next === 'no' || p.customer_next === 'stop'))) return 'not_interested';
    if (r.hung) return 'error';
    return 'follow_up';
  }

  // One row per decision point; `move` is the agent's final move from its `decision` step (k-th point of a lead ↔ k-th
  // decision step of that lead that carries legal_moves).
  function rowsFor(r, { source = 'arena', conv_id = 'conv', split_key = null, seed = null, persona_id = null } = {}) {
    const finals = new Map();
    for (const s of (r && r.steps) || []) {
      if (s.step !== 'decision' || !s.detail || !Array.isArray(s.detail.legal_moves)) continue;
      if (!finals.has(s.lead_id)) finals.set(s.lead_id, []);
      finals.get(s.lead_id).push(s.detail.move);
    }
    const seen = new Map();
    return points.map(pt => {
      const k = seen.get(pt.lead) || 0; seen.set(pt.lead, k + 1);
      const move = (finals.get(pt.lead) || [])[k] ?? pt.legacy;
      const customerNext = pt.customer_next || 'silent';
      const asked = ASK_MOVES.has(move);
      return { v: 1, source, conv_id, persona_id, lead_id: pt.lead, seed, turn: pt.turn, features: pt.features, legal_moves: pt.legal, move,
        customer_next: customerNext, asked_now: asked, yes_now: asked && customerNext === 'yes', outcome: outcomeOf(r || {}, pt.lead),
        split_key: split_key || conv_id, legacy_move: pt.legacy, kairos_move: pt.kairos, p: pt.p, channel: pt.channel };
    });
  }
  return { decider, points, rowsFor };
}

module.exports = { createPointRecorder, ASK_MOVES };
