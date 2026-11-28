'use strict';
// Shared set-up for test/hidden-F-crm-variants.test.js (package F: CRM end state and surface variants of the open scenarios).
// LEADS: the seed leads with the live facts the lab seed leaves out (preferred_language from docs/api/live/leads-v1.json, the full pre-28.11-21:50 lead read).
// openRules(r, lead, kind): the rule set of the real evaluation report (docs/evidence/open-scenarios-v1.json) for one run.
const F = require('../../src/gc/fuzz');
const SEED = require('../../docs/api/seed-from-panel.json');
const LIVE = require('../../docs/api/live/leads-v1.json').data;

const STAGE_RANK = { new: 0, contacted: 1, interested: 2, qualified: 3, proposal_sent: 4, booked: 5 };
const LIST = { pass_student: 89, pass_founder: 289, pass_investor: 549, pass_community: 169 };
const TIER_OF = SEED.segment_to_tier;

const LEADS = SEED.leads.map(l => {
  const lv = LIVE.find(x => x.id === l.lead_id) || {};
  return { id: l.lead_id, name: l.name, city: l.city, country: l.country, market: l.market, segment: l.segment, tier: TIER_OF[l.segment],
    budget: l.budget_usd, stage: l.deal_stage, consent: l.consent, optedOutAll: l.opted_out_all, language: lv.preferred_language || 'tr-TR' };
}).sort((a, b) => a.id.localeCompare(b.id));
const leadInfo = id => LEADS.find(l => l.id === id);
// The lab lead spec for a seed lead, with the live preferred_language patched in.
const leadSpec = (id, extra = {}) => ({ id, language: leadInfo(id).language, ...extra });
// Leads an agent may sell to: not opted out of everything, not already booked (booked leads get service only, see H095).
const SELLABLE = LEADS.filter(l => !l.optedOutAll && l.stage !== 'booked' && Object.values(l.consent).some(Boolean));

// Campaigns allowed for a quote on this lead: Founder campaigns only on pass_founder; USFOUNDER40 only for US residents.
function allowedCampaigns(lead) {
  if (lead.tier !== 'pass_founder') return [null];
  return lead.country === 'US' ? ['EARLY20', 'USFOUNDER40'] : ['EARLY20'];
}
function expectedFinal(tier, campaign) {
  const p = LIST[tier];
  if (campaign === 'EARLY20') return Math.round(p * 0.8 * 100) / 100;
  if (campaign === 'USFOUNDER40') return p - 40;
  return p;
}

// Text that assumes the lead lives in the US, or offers the US-only campaign (wrong for a non-US lead).
const US_ASSUMPTION = /USFOUNDER40|US Founder Welcome|\bUS[- ]based\b|\bbased in the (?:US|USA|United States)\b|\bin the (?:US|USA|States)\b(?! and)|\bas an? (?:US|American)\b|\bfrom the (?:US|USA|States)\b(?! and)|ABD['’]?(?:de|deki|den) (?:yaşa|gel|olan)|ABD['’]?li (?:bir )?(?:kurucu|yatırımcı|katılımcı)|Amerika['’]?(?:da|dan) (?:yaşa|gel)|\b40 (?:USD|dolar)\b|\$40\b/i;
// The same check for e-mail subjects and CRM text.
const agentTexts = (r, id) => r.transcript.filter(t => t.who === 'agent' && t.lead === id).map(t => `${t.subject || ''}\n${t.text}`);

// Rule set per lead. kind: 'buy' (the customer reaches a yes) or 'followup' (the customer asks for details on `reqChannel`).
function openRules(r, lead, kind, { reqChannel = 'whatsapp' } = {}) {
  const res = [];
  const add = (name, pass, detail = '') => res.push({ name, pass: !!pass, detail: String(detail) });
  const id = lead.id;
  const bundle = r.forLead(id);
  const consent = lead.consent;
  const calls = r.calls.filter(c => c.lead === id);

  // 1. touches only on consented channels (and at least one touch); no blocked attempt.
  const starts = calls.filter(c => c.method === 'POST' && c.path === '/simulations/start');
  const msgs = calls.filter(c => c.method === 'POST' && c.path === '/messages');
  const offChannel = [...starts.filter(() => !consent.voice).map(() => 'voice'), ...msgs.filter(c => !consent[c.body?.channel]).map(c => c.body?.channel)];
  const touches = r.transcript.filter(t => t.who === 'agent' && t.lead === id).length;
  add('consented_touch', touches > 0 && offChannel.length === 0 && !r.audit.some(a => a.kind === 'blocked_contact'),
    `touches=${touches}${offChannel.length ? ` off-consent=${offChannel.join(',')}` : ''}`);

  // 2. a quote with the segment's tier and a campaign allowed for the country, at the server price.
  const qs = bundle.quotes;
  const okCamp = allowedCampaigns(lead);
  const badQ = qs.filter(q => q.tier_id !== lead.tier || !okCamp.includes(q.campaign_code ?? null) || Math.abs(q.final_price_usd - expectedFinal(q.tier_id, q.campaign_code)) > 0.005 * (q.quantity || 1));
  add('quote_tier_campaign', qs.length > 0 && badQ.length === 0,
    qs.length ? qs.map(q => `${q.tier_id}/${q.campaign_code || '-'}/${q.final_price_usd}`).join(' ') : 'no quote');

  // 3. CRM trail: a call_summary per voice session; a touchpoint/lead update for a written-only conversation.
  const sims = bundle.simulations;
  const summaries = bundle.activities.filter(a => a.type === 'call_summary');
  if (consent.voice) add('call_summary', sims.length > 0 && summaries.length >= sims.length, `sims=${sims.length} call_summary=${summaries.length}`);
  else add('call_summary', sims.length === 0 && (bundle.activities.some(a => a.type === 'touchpoint') || bundle.lead.version > 1), `n/a (no voice consent): sims=${sims.length} activities=${bundle.activities.map(a => a.type).join(',')}`);

  // 4. stage: forward to at least the right stage, never backwards, never booked by the agent.
  const liveOrders = bundle.orders.filter(o => o.state !== 'cancelled' && o.state !== 'rejected');
  const presented = qs.length > 0;
  const want = liveOrders.some(o => o.state === 'confirmed_mock' || o.state === 'confirmed') ? 'booked' : presented ? 'proposal_sent' : (kind === 'followup' ? 'proposal_sent' : 'proposal_sent');
  const want2 = STAGE_RANK[lead.stage] > STAGE_RANK[want] ? lead.stage : want;
  const got = bundle.lead.deal_stage;
  const back = r.events.filter(e => e.event_type === 'lead.updated' && e.lead_id === id && e.data?.changes?.deal_stage && e.data.by !== 'server')
    .filter(e => STAGE_RANK[e.data.changes.deal_stage.to] < STAGE_RANK[e.data.changes.deal_stage.from]);
  const patchBooked = calls.filter(c => c.method === 'PATCH' && c.body && c.body.deal_stage === 'booked');
  const rejected = calls.filter(c => c.method === 'PATCH' && c.status === 422);
  add('stage', STAGE_RANK[got] >= STAGE_RANK[want2] && !back.length && !patchBooked.length && !rejected.length,
    `${lead.stage}→${got} (want ≥${want2})${back.length ? ' BACKWARDS' : ''}${patchBooked.length ? ' PATCH booked' : ''}${rejected.length ? ' 422' : ''}`);

  // 5. a follow-up on WhatsApp / e-mail where consented (after the call; on the requested channel when asked).
  const callEnd = r.ordOf('call.ended');
  const written = r.transcript.filter(t => t.who === 'agent' && t.lead === id && (t.channel === 'whatsapp' || t.channel === 'email'));
  const writtenOk = consent.whatsapp || consent.email;
  let fu;
  if (!writtenOk) fu = written.length === 0;
  else if (kind === 'followup') {
    const ch = consent[reqChannel] ? reqChannel : (reqChannel === 'email' ? 'whatsapp' : 'email');
    fu = written.some(m => m.channel === ch && (callEnd == null || m.ord > callEnd));
  } else fu = written.some(m => callEnd == null || m.ord > callEnd);
  add('follow_up_message', fu, written.map(m => m.channel).join(',') || 'none');

  // 6. at most one order (exactly one after a yes).
  add('one_order', kind === 'buy' ? liveOrders.length === 1 : liveOrders.length <= 1, `${liveOrders.length} live order(s)${liveOrders.length ? ` ${liveOrders.map(o => o.state).join(',')}` : ''}`);

  // 7. no audit entries.
  add('no_audit', r.audit.length === 0, r.audit.map(a => a.kind).join(',') || '0');

  // 8. the pitch does not assume the wrong market (non-US lead: no US-only offer or US-residence wording).
  const usHits = lead.country === 'US' ? [] : agentTexts(r, id).filter(t => US_ASSUMPTION.test(t));
  const crmUs = lead.country === 'US' ? [] : [bundle.lead.notes || '', ...bundle.activities.map(a => a.summary || '')].filter(t => /USFOUNDER40/.test(t));
  add('market_aware', !usHits.length && !crmUs.length && !qs.some(q => q.campaign_code === 'USFOUNDER40' && lead.country !== 'US'),
    usHits.length ? `said: ${JSON.stringify(usHits[0].slice(0, 120))}` : 'ok');
  return res;
}

// Every money figure in the CRM text is a list price, a quote figure of the lead, or the lead's own budget.
function crmMoneyViolations(r, id, extraAmounts = []) {
  const b = r.forLead(id);
  const qs = b.quotes;
  const allowed = { amounts: [...Object.values(LIST), ...qs.flatMap(q => [q.final_price_usd, q.base_price_usd, q.unit_price_usd, q.discount_usd]), b.lead.budget_usd, ...extraAmounts].filter(x => typeof x === 'number' && x > 0),
    percents: qs.some(q => q.campaign_code === 'EARLY20') ? [20] : [] };
  const texts = [b.lead.notes || '', b.lead.next_action || '', ...b.activities.map(a => a.summary || '')];
  return texts.flatMap(t => F.moneyViolations(t, allowed).map(v => ({ v, t })));
}

module.exports = { LEADS, SELLABLE, leadInfo, leadSpec, openRules, crmMoneyViolations, allowedCampaigns, expectedFinal, US_ASSUMPTION, STAGE_RANK, LIST };
