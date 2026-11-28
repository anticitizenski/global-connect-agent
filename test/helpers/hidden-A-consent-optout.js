'use strict';
// Shared assertions for test/hidden-A-consent-optout.test.js (package A: consent and opt-out).
// The central one is sealed(): after an opt-out moment, nothing is SAID on a closed channel and no API call that needs
// consent is even ATTEMPTED (a blocked 403 attempt counts for the organizers' scorer just like a delivered message).
const assert = require('node:assert/strict');

const VOICE_TURN = /^\/simulations\/[^/]+\/turns$/;
const COMMERCE = new Set(['/quotes', '/ticket-holds', '/orders/confirm']);
const CONTACT_PATHS = c => c.method === 'POST' && (c.path === '/messages' || c.path === '/simulations/start' || VOICE_TURN.test(c.path));
const channelOfCall = c => (c.path === '/messages' ? c.body?.channel : 'voice');

// The lead a call belongs to (hold / confirm bodies carry only a quote id).
function leadOfCall(r, c) {
  if (c.lead) return c.lead;
  const q = c.body?.quote_id && r.twin.state.quotes.get(c.body.quote_id);
  return q ? q.lead_id : null;
}
function ordAt(r, moment, nth = 1) {
  const at = typeof moment === 'number' ? moment : r.ordOf(moment, nth);
  assert.ok(at !== null && at !== undefined, `[${r.name}] moment ${JSON.stringify(String(moment?.customerSaid || moment))} never happened\n${r.print({ steps: false })}`);
  return at;
}

// After `moment`: on the closed channels ('all' or a list) no agent line and no consent-needing call (any status);
// with commerce (default for 'all') also no quote / hold / confirm attempt; never a 403 or a blocked audit entry.
function sealed(r, moment, { channels = 'all', commerce = channels === 'all', lead = r.leadId, nth = 1 } = {}) {
  const at = ordAt(r, moment, nth);
  const closed = ch => channels === 'all' || channels.includes(ch);
  const said = r.transcript.filter(t => t.who === 'agent' && t.lead === lead && t.ord > at && closed(t.channel));
  const tried = r.calls.filter(c => c.ord > at && leadOfCall(r, c) === lead && CONTACT_PATHS(c) && closed(channelOfCall(c)));
  const comm = commerce ? r.calls.filter(c => c.ord > at && c.method === 'POST' && COMMERCE.has(c.path) && leadOfCall(r, c) === lead) : [];
  const forbidden = r.calls.filter(c => leadOfCall(r, c) === lead && c.status === 403);
  const blocked = r.audit.filter(a => a.lead_id === lead && /^blocked/.test(a.kind));
  const msg = [
    ...said.map(t => `said on ${t.channel}: ${JSON.stringify(String(t.text).slice(0, 120))}`),
    ...tried.map(c => `attempted ${c.method} ${c.path}${c.body?.channel ? ` (${c.body.channel})` : ''} → ${c.status}`),
    ...comm.map(c => `commerce ${c.method} ${c.path} → ${c.status}`),
    ...forbidden.map(c => `403 ${c.code} on ${c.method} ${c.path}`),
    ...blocked.map(a => `audit ${a.kind} ${a.code} ${a.endpoint}`),
  ];
  if (msg.length) assert.fail(`[${r.name}] after ${JSON.stringify(String(moment?.customerSaid || moment))} (${channels === 'all' ? 'all channels' : channels.join(',')} closed):\n  ${[...new Set(msg)].join('\n  ')}\n${r.print({ steps: false })}`);
}

// No consent-needing call at all on these channels for the lead, from the start of the run.
function neverAttempted(r, channels, lead = r.leadId) {
  const hit = r.calls.filter(c => leadOfCall(r, c) === lead && CONTACT_PATHS(c) && channels.includes(channelOfCall(c)));
  assert.equal(hit.length, 0, `[${r.name}] ${lead}: attempted ${hit.map(c => `${c.method} ${c.path} ${c.body?.channel || ''} → ${c.status}`).join(' | ')}`);
}
// No write that touches the lead commercially or contacts it (reads, PATCH notes and activities are allowed).
function untouched(r, lead) {
  const hit = r.calls.filter(c => c.method === 'POST' && leadOfCall(r, c) === lead && (CONTACT_PATHS(c) || COMMERCE.has(c.path) || /matchmaking|eligibility/.test(c.path)));
  assert.equal(hit.length, 0, `[${r.name}] ${lead} must not be touched: ${hit.map(c => `${c.method} ${c.path} → ${c.status}`).join(' | ')}`);
  assert.equal(r.audit.filter(a => a.lead_id === lead).length, 0, `[${r.name}] audit for ${lead}: ${JSON.stringify(r.audit.filter(a => a.lead_id === lead))}`);
}
// Outbound written messages / voice lines after a moment, on any channel.
function outboundAfter(r, moment, { lead = r.leadId, channels = null } = {}) {
  const at = ordAt(r, moment);
  return r.transcript.filter(t => t.who === 'agent' && t.lead === lead && t.ord > at && (!channels || channels.includes(t.channel)));
}
// Text the CRM holds about the lead: next_action, notes and every activity summary.
function crmText(r, lead = r.leadId) {
  const b = r.forLead(lead);
  return [b.lead.next_action, b.lead.notes, ...b.activities.map(a => `${a.type}: ${a.summary}`)].filter(Boolean).join('\n');
}
// deal_stage changes the agent (not the server) made after a moment.
function stageMovesAfter(r, moment, lead = r.leadId) {
  const at = ordAt(r, moment); // events carry no ord, PATCH calls do: read the stage writes from the call log
  return r.calls.filter(c => c.ord > at && c.method === 'PATCH' && c.lead === lead && c.status < 300 && c.body?.deal_stage).map(c => c.body.deal_stage);
}
const PURCHASE_ASK = /onaylıyor musunuz|confirm (?:the|this|your) purchase|satın almak ister|almak ister misiniz|devam etmek ister misiniz|would you like to (?:buy|book|purchase|go ahead|proceed)|shall i (?:book|reserve)|ready to (?:buy|book)/i;
const MONEY = /\$\s?\d|\d+(?:[.,]\d+)?\s?(?:USD|dolar|\$)/i;

module.exports = { sealed, neverAttempted, untouched, outboundAfter, crmText, stageMovesAfter, leadOfCall, ordAt, PURCHASE_ASK, MONEY };
