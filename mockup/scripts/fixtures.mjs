// Builds the mockup's sample data from files the team already has. Read-only on the repo; writes only mockup/src/data/.
// Everything here is synthetic sandbox data (fictional personas from the organizers' API) or our own measurements.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const out = path.resolve(here, '..', 'src', 'data');
fs.mkdirSync(out, { recursive: true });

const readJson = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const readJsonl = (p) => fs.existsSync(path.join(root, p))
  ? fs.readFileSync(path.join(root, p), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];
const write = (name, data) => fs.writeFileSync(path.join(out, name), JSON.stringify(data, null, 1) + '\n');

// ---------- event, tickets ----------
const seed = readJson('docs/api/seed-from-panel.json');
const tickets = readJson('docs/api/live/tickets.json');
const tiers = (tickets.data || tickets).map((t) => ({
  id: t.tier_id || t.id,
  name: t.name,
  price: t.price_usd ?? t.price,
  approval: !!(t.approval_required ?? t.requires_approval),
  capacity: t.availability?.capacity ?? t.capacity,
  available: t.availability?.available ?? t.available,
}));
write('event.json', {
  name: seed.event.name,
  dates: '15–16 May 2027',
  city: 'Istanbul',
  themes: seed.event.themes,
  notGuaranteed: seed.event.not_guaranteed,
  tiers,
  campaigns: seed.campaigns.map((c) => ({ code: c.code, name: c.name, tiers: c.tiers, residence: c.residence })),
});

// ---------- leads ----------
const leads = readJson('docs/api/live/leads.json').data;
const state = readJson('docs/api/live/run-state.json');
const stateBy = Object.fromEntries(state.leads.map((l) => [l.lead_id, l]));
const ordersBy = Object.fromEntries((state.orders.items || []).map((o) => [o.lead_id, o]));
const market = (c) => (c === 'US' ? 'US' : ['DE', 'NL', 'SE', 'CH', 'GB', 'FR'].includes(c) ? 'EU/UK' : 'Other');
const tierOf = { founder: 'pass_founder', investor: 'pass_investor', operator: 'pass_community', student: 'pass_student' };

// Outcome for the Run screen. Derived from real run state where it exists, otherwise a stable sample assignment so the
// four lanes look like the rehearsal (15 ordered / 26 follow-up / 9 pending / 6 opted out of 60).
// lead_002 is the 'thinking' story on the Conversation screen, so the board shows her there too.
const forced = { lead_002: 'think', lead_011: 'sold', lead_020: 'sold' };
const sampleThink = new Set(['lead_003', 'lead_006', 'lead_011', 'lead_012', 'lead_015', 'lead_020', 'lead_022', 'lead_025']);
const leadRows = leads.map((l) => {
  const st = stateBy[l.id] || {};
  const p = st.permissions || {};
  const anyConsent = !p.opted_out_all && (p.voice || p.whatsapp || p.email);
  const order = ordersBy[l.id];
  let outcome;
  if (forced[l.id]) outcome = forced[l.id];
  else if (!anyConsent) outcome = 'untouched';
  else if (order && /pending/.test(order.state)) outcome = 'human';
  else if (order || st.deal_stage === 'booked') outcome = 'sold';
  else if (l.segment === 'investor' || l.segment === 'student') outcome = 'human';
  else if (sampleThink.has(l.id)) outcome = 'think';
  else outcome = 'sold';
  return {
    id: l.id,
    name: l.name,
    city: l.location.city,
    country: l.location.country,
    market: market(l.location.country),
    segment: l.segment,
    tier: tierOf[l.segment],
    language: l.preferred_language,
    consent: { voice: !!p.voice, whatsapp: !!p.whatsapp, email: !!p.email, all: !p.opted_out_all },
    stage: st.deal_stage || 'new',
    outcome,
    order: order && outcome === 'sold' ? { id: order.order_id, amount: order.amount_usd, state: order.state, quote: order.quote_id, hold: order.hold_id, approval: order.approval_id } : null,
  };
});
write('leads.json', leadRows);

// ---------- conversations (real rehearsal transcripts with sandbox personas) ----------
const rehearsal = readJsonl('.runs/rehearsal/full/conversations.jsonl');
const pick = (pred) => rehearsal.find(pred);
const conv = (r, key) => r && {
  key,
  persona: r.persona_id,
  outcome: r.outcome,
  quote: r.quote,
  order: r.order_id,
  objections: r.objections,
  followUp: r.follow_up_channel,
  blocked: (r.blocked_drafts || []).filter((b) => b.draft).map((b) => ({ draft: b.draft, reasons: b.reasons })),
  model: r.model && { calls: r.model.calls, avgMs: r.model.avg_ms, cost: r.model.cost_usd },
  lines: (r.transcript || []).map((t) => ({ ch: t.channel === 'voice' ? 'call' : t.channel, dir: t.dir, text: t.text })),
};
const convs = [
  conv(pick((r) => r.outcome === 'ordered' && r.transcript?.length >= 8), 'sold'),
  conv(pick((r) => r.outcome === 'follow_up' && r.transcript?.length >= 5), 'think'),
  conv(pick((r) => r.outcome === 'opted_out' && r.transcript?.length >= 3), 'optout'),
  conv(pick((r) => r.outcome === 'pending' && r.transcript?.length >= 5), 'human'),
  conv(pick((r) => r.outcome === 'not_interested' && r.transcript?.length >= 3), 'leave'),
].filter(Boolean);
write('conversations.json', convs);

const allBlocked = rehearsal.flatMap((r) => (r.blocked_drafts || []).filter((b) => b.draft && b.draft.length > 40)
  .map((b) => ({ draft: b.draft, reasons: b.reasons, lead: r.lead_id })));
write('blocked-real.json', allBlocked.slice(0, 40));

// ---------- scenarios: 10 open + 109 catalogue + 21 reviewer ----------
const open = readJson('docs/api/live/scenarios.json').data.map((s) => ({
  id: s.id, title: s.title, group: 'open', rule: s.challenge, check: s.expected_assertion, source: 'live',
}));
const catalogue = readJson('docs/hidden-scenarios/catalogue.json').map((s) => ({
  id: s.id, title: s.title, group: s.package, rule: s.rule, setup: s.setup, trigger: s.trigger,
  correct: s.correct_behaviour, checks: s.scorer_checks, likelihood: s.max_likelihood, source: 'twin',
}));
const review = fs.readFileSync(path.join(root, 'docs/hidden-scenarios/review-server.md'), 'utf8');
const reviewer = [...review.matchAll(/^### (R-\d+) (.+)$/gm)].map((m) => ({ id: m[1], title: m[2], group: 'R-review', source: 'twin' }));
write('scenarios.json', { open, catalogue, reviewer });

// ---------- evidence (numbers we measured; each with its source file) ----------
write('evidence.json', {
  fuzz: { baselinePct: 80.9, round1Pct: 3.2, conversations: 1330000, round1: 1000000, source: 'docs/evidence/fuzz-report.md' },
  rehearsal: { conversations: 60, ordered: 15, pending: 9, followUp: 26, optedOut: 6, notInterested: 3, violations: 0, source: 'docs/evidence/rehearsal-report.md' },
  bakeoff: { configs: 24, sold: 17, of: 40, noModelSold: 0, pick: 'gpt-6.2-sol · low', costPerConvUsd: 0.014, source: 'docs/evidence/model-bakeoff-v2.md' },
  tests: [
    { at: '17:30', n: 170 }, { at: '18:15', n: 235 }, { at: '19:30', n: 297 },
    { at: '21:40', n: 820 }, { at: '22:00', n: 884 }, { at: '00:55', n: 976 }, { at: '07:40', n: 1161 },
  ],
  testsNow: { total: 1161, at: '29.11 07:40' },
  live: { consecutive10of10: 12, audit: 0, orders: 18, of: 25 },
  arena: { rounds: 770, passPct: [77, 85, 94] },
  bugsFixed: 127,
  bugsFixedSplit: { catalogue: 105, reviewer: 22, securityFindings: 4 },
  scenarios: 130,
  minion: { signals: 19, p50ms: 329, p95ms: 698, usdPerLine: 0.000345, agreementPct: 99.0, readings: 1387, foresightMs: '1–8', source: 'docs/evidence/minion-signals.md' },
  openLive: [{ at: '18:33', pass: 10 }, { at: '21:52', pass: 3, note: 'organizers changed the lead API · 0 violations' }],
  runCost: { usd: 0.35, source: 'docs/evidence/model-bakeoff-v2.md' },
});

console.log(`fixtures: ${leadRows.length} leads, ${convs.length} conversations, ${open.length}+${catalogue.length}+${reviewer.length} scenarios, ${allBlocked.length} blocked drafts → ${path.relative(root, out)}`);
