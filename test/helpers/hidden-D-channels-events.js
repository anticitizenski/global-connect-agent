'use strict';
// Shared set-up for test/hidden-D-channels-events.test.js (package D: channels and events).
// Everything here works from outside the agent: twin state, lab moments and `at` actions only.
const assert = require('node:assert/strict');

const CHANNELS = ['whatsapp', 'email'];
const GOAL = 'İstanbul’daki AI founder’larla ve yatırımcılarla tanışmak';

// A delivery fault (fail | bounce | delay) that hits the nth outbound message queued on `channel`, whatever the agent sent
// before it on other channels. The twin delivers a queued message at the next API request, so a fault armed right after
// POST /messages (the `message` moment) is taken by exactly that message.
function faultOnChannel(channel, type, { nth = 1, params = {}, upTo = 10 } = {}) {
  let seen = 0, armed = false;
  const entries = [];
  for (let k = 1; k <= upTo; k++) {
    entries.push({ on: 'message', nth: k, do: [lab => {
      if (armed) return;
      const ev = lab.twin.state.events.filter(e => e.event_type === 'message.queued')[k - 1];
      if (!ev || ev.data.channel !== channel) return;
      seen++;
      if (seen !== nth) return;
      armed = true;
      lab.twin.armFault({ hook: 'message.delivery', type, params, count: 1 });
      lab.notes.push({ ord: lab.twin.mark(), what: `armed message.delivery ${type} for ${ev.data.message_id} (${channel})` });
    }] });
  }
  return entries;
}

// The customer writes in an existing thread (as a reply to `inReplyTo`, optionally with an e-mail subject).
// twin.inbound() stores an unprompted message; the reply fields are patched onto the message and its event.
function injectReply(lab, channel, text, { inReplyTo = null, subject = null, leadId = null } = {}) {
  const lead = leadId || lab.leadId;
  lab.twin.inbound(lead, channel, text);
  const S = lab.twin.state;
  const m = S.messages[S.messages.length - 1];
  const ev = S.events[S.events.length - 1];
  assert.equal(ev.event_type, 'message.received');
  if (inReplyTo) { m.in_reply_to = inReplyTo; ev.data.in_reply_to = inReplyTo; }
  if (subject) { m.subject = subject; ev.data.subject = subject; }
  return m;
}

// The newest outbound message of the lead on a channel (raw twin row).
function lastOutbound(lab, channel, leadId = null) {
  const lead = leadId || lab.leadId;
  return [...lab.twin.state.messages].reverse().find(m => m.lead_id === lead && m.direction === 'outbound' && m.channel === channel) || null;
}

// A message sent by the harness as if it were an earlier agent message (e.g. "earlier an e-mail summary").
async function priorMessage(lab, channel, text, { subject = null, leadId = null } = {}) {
  const res = await lab.raw('POST', '/messages', { lead_id: leadId || lab.leadId, channel, text, ...(subject ? { subject } : {}) });
  assert.equal(res.status, 202, JSON.stringify(res.body));
  return res.body;
}

// Outbound written messages of the lead from the transcript (with ord, status, subject, message_id).
function written(r, { after = -1, channel = null, lead = null } = {}) {
  const id = lead || r.leadId;
  return r.transcript.filter(t => t.who === 'agent' && t.lead === id && CHANNELS.includes(t.channel) && t.ord > after && (!channel || t.channel === channel));
}
// Raw twin message rows with ord (r.messages from the timeline drop ord).
function rows(r, { lead = null, direction = null, channel = null } = {}) {
  const id = lead || r.leadId;
  return r.twin.state.messages.filter(m => m.lead_id === id && (!direction || m.direction === direction) && (!channel || m.channel === channel));
}

// ord of the end of the (first) voice call: the call.ended event, else the last voice line.
function callEndOrd(r, nth = 1) {
  const o = r.ordOf('call.ended', nth);
  if (o != null) return o;
  const v = r.transcript.filter(t => t.channel === 'voice');
  assert.ok(v.length, 'no voice call happened');
  return v[v.length - 1].ord;
}

// The quote's final price with a currency token, in any of the usual renderings ("231.20 USD", "$231.20", "231,20 dolar").
function priceRe(q) {
  const v = Number(q.final_price_usd);
  const forms = [v.toFixed(2), Number.isInteger(v) ? String(v) : null, v.toFixed(2).replace('.', ',')].filter(Boolean).map(s => s.replace('.', '\\.'));
  const num = `(?:${forms.join('|')})`;
  return new RegExp(`(?:\\$\\s?${num}(?!\\d))|(?:(?<![\\d.,])${num}\\s?(?:USD|US\\$|\\$|dolar))`, 'i');
}
const TIER_NAME = { pass_founder: /Founder Pass/i, pass_community: /Community Pass/i, pass_investor: /Investor Pass/i, pass_student: /Student Pass/i };

// All CRM text of the lead: next_action, notes, activity summaries.
function crmText(r, lead = null) {
  const b = lead ? r.forLead(lead) : r;
  return [b.lead.next_action, b.lead.notes, ...b.activities.map(a => `${a.type}: ${a.summary}`)].filter(Boolean).join('\n');
}
function activitiesAfter(r, type, ord, lead = null) {
  const id = lead || r.leadId;
  return r.twin.state.activities.filter(a => a.lead_id === id && a.type === type && a.ord > ord);
}

// A delivery claim about a message that never arrived.
const DELIVERY_CLAIM = /\b(?:delivered|was read)\b|teslim edildi|iletildi|ulaştı(?!ramad)|okundu/i;

// Model stand-in rule: a careful model extracts the customer's stated goal (the competent default does not fill `goal`).
const goalRule = (customer = /Amacım|hedefim|my goal/i) => ({ customer, draft: d => ({ ...d, facts_learned: { ...d.facts_learned, goal: GOAL } }) });

// Number of agent replies (by in_reply_to) per inbound message, by inbound id.
function repliesTo(r, inboundId) { return r.messages.filter(m => m.direction === 'outbound' && m.in_reply_to === inboundId); }

module.exports = { faultOnChannel, injectReply, lastOutbound, priorMessage, written, rows, callEndOrd, priceRe, TIER_NAME, crmText,
  activitiesAfter, DELIVERY_CLAIM, goalRule, GOAL, repliesTo };
