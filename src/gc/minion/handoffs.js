'use strict';
// Handoffs to a person: the demo's "edge of authority" view (mockup/ROADMAP.md B2). One JSON line each time the agent
// hands something to a human instead of improvising, in `<dir>/handoffs-<run_id>.jsonl` (default dir `.runs/foresight`):
//
//   {"v":1,"run_id","lead_id","lead_name","at","channel":"call|whatsapp|email|null","kind","customer_quote",
//    "what_agent_did":"one plain sentence","crm_activity_id":"<CRM activity / follow-up task id>"|null}
//
// Derived from what the agent already does: its step log (agent option `handoffs`, fed from step()) plus `note(kind)` for
// a handoff that has no step of its own (a company invoice). A line waits for the CRM activity the agent writes at the
// end of that conversation, so it can name it: the follow-up task when one is created, else the summary activity.
// Nothing here is read back by the agent; a failed write is swallowed.
//
//   const h = createHandoffs({ dir });          createAgent({ options: { handoffs: h } })
//   h.flushAll()                                 at exit: lines still waiting are written with crm_activity_id null

const fs = require('node:fs');
const path = require('node:path');
const trace = require('./trace');

const KINDS = ['human_request', 'invoice', 'eligibility_review', 'refund_or_cancel', 'callback', 'out_of_authority'];
const QUOTE_MAX = 600;

const tierName = id => (id ? `${String(id).replace(/^pass_/, '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase())} Pass` : 'ticket');
const order = d => (d.order_id ? `order ${d.order_id}` : 'the order');
// step name → [kind, what the agent did in one plain sentence]
const FROM_STEP = {
  human_requested: () => ['human_request', 'Said plainly that it is an AI assistant and passed the request to speak with a person to the organizer team in the CRM.'],
  callback_requested: d => ['callback', `Ended the call without pushing further and booked a voice callback${d.at ? ` for ${d.at}` : ''} as a CRM follow-up task.`],
  eligibility_requested: d => ['eligibility_review', `Filed an eligibility request for the ${tierName(d.tier_id)} with the organizer instead of deciding the approval itself.`],
  cancel_confirm_asked: d => ['refund_or_cancel', `Asked the customer to confirm before cancelling ${order(d)}; nothing was cancelled and no refund amount was promised.`],
  pending_order_withdrawn: d => ['refund_or_cancel', `Withdrew the pending application (${order(d)}) at the customer's explicit request; the organizer's review stops there.`],
  cancel_error: d => ['refund_or_cancel', `Could not cancel ${order(d)} on the server, so it left the cancellation to the team as a follow-up instead of promising anything.`],
  third_party_request: () => ['out_of_authority', 'Did not sell a ticket for another person: it offered only the customer\'s own registration, the other attendee registers in their own name.'],
};
const FROM_NOTE = {
  invoice: () => 'Recorded the company-invoice request for the organizer team; no invoice or VAT terms were promised.',
};

function createHandoffs({ dir = null, runId = null, now = Date.now, settleMs = 5000, maxPendingMs = 15 * 60000, write = true } = {}) {
  const pending = new Map(); // `${run}|${lead}` → { lines: [...], since, candidate, timer }
  const written = [];
  const byKind = Object.fromEntries(KINDS.map(k => [k, 0]));
  let failures = 0;
  const key = (run, lead) => `${run || 'run'}|${lead || 'lead'}`;

  function emit(line) {
    written.push(line);
    byKind[line.kind] = (byKind[line.kind] || 0) + 1;
    if (!write) return;
    try {
      const d = dir || trace.defaultDir();
      fs.mkdirSync(d, { recursive: true });
      fs.appendFileSync(path.join(d, `handoffs-${trace.safeName(line.run_id)}.jsonl`), `${JSON.stringify(line)}\n`);
    } catch { failures++; }
  }
  function flush(k, activityId) {
    const p = pending.get(k);
    if (!p) return 0;
    pending.delete(k);
    if (p.timer) clearTimeout(p.timer);
    for (const l of p.lines) emit({ ...l, crm_activity_id: activityId ?? null });
    return p.lines.length;
  }
  function flushAll() { let n = 0; for (const [k, p] of [...pending]) n += flush(k, p.candidate ?? null); return n; }
  function flushOld() { const t = now(); for (const [k, p] of [...pending]) if (t - p.since > maxPendingMs) flush(k, p.candidate ?? null); }

  function add(kind, what, info) {
    if (!KINDS.includes(kind)) return null;
    const run = runId || info.run_id || 'run';
    const quote = info.customer_quote == null ? null : String(info.customer_quote).replace(/\s+/g, ' ').trim().slice(0, QUOTE_MAX) || null;
    const line = { v: 1, run_id: run, lead_id: info.lead_id || null, lead_name: info.lead_name || null, at: info.at || new Date(now()).toISOString(),
      channel: info.channel ? trace.channelOf(info.channel) : null, kind, customer_quote: quote, what_agent_did: what };
    const k = key(run, line.lead_id);
    if (!pending.has(k)) pending.set(k, { lines: [], since: now(), candidate: null, timer: null });
    pending.get(k).lines.push(line);
    return line;
  }

  function onStep(rec, info) {
    try {
      flushOld();
      if (!rec || !rec.step) return;
      const get = () => (typeof info === 'function' ? info() : info) || {};
      const d = rec.detail || {};
      if (FROM_STEP[rec.step]) {
        const [kind, what] = FROM_STEP[rec.step](d);
        add(kind, what, { ...get(), lead_id: rec.lead_id, at: rec.at });
        return;
      }
      if (rec.step !== 'activity' && rec.step !== 'activity_error') return;
      const k = key(runId || get().run_id, rec.lead_id);
      const p = pending.get(k);
      if (!p) return;
      if (rec.step === 'activity_error') { flush(k, p.candidate); return; }
      // The follow-up task is the CRM item a person acts on: it wins when the same CRM update creates one.
      if (d.type === 'follow_up_task') { flush(k, d.activity_id ?? p.candidate); return; }
      p.candidate = d.activity_id ?? p.candidate;
      if (p.timer) clearTimeout(p.timer);
      p.timer = setTimeout(() => flush(k, p.candidate), settleMs);
      if (p.timer.unref) p.timer.unref();
    } catch { /* never into the agent */ }
  }
  function note(kind, info = {}) {
    try { flushOld(); return add(kind, FROM_NOTE[kind] ? FROM_NOTE[kind](info.detail || {}) : `Handed the ${kind.replace(/_/g, ' ')} to the organizer team.`, info); } catch { return null; }
  }

  return { onStep, note, flush: (run, lead, id = null) => flush(key(runId || run, lead), id), flushAll, lines: () => written.slice(),
    pending: () => [...pending.values()].reduce((n, p) => n + p.lines.length, 0),
    stats: () => ({ written: written.length, by_kind: { ...byKind }, pending: [...pending.values()].reduce((n, p) => n + p.lines.length, 0), write_failures: failures }) };
}

// ------------------------------------------------------------------ validator (tests, smoke script)
function validateHandoff(r) {
  const e = [];
  const need = (ok, msg) => { if (!ok) e.push(msg); };
  if (!r || typeof r !== 'object') return ['record is not an object'];
  need(r.v === 1, 'v must be 1');
  need(typeof r.run_id === 'string' && r.run_id.length > 0, 'run_id');
  need(typeof r.lead_id === 'string' && r.lead_id.length > 0, 'lead_id');
  need(r.lead_name === null || typeof r.lead_name === 'string', 'lead_name');
  need(typeof r.at === 'string' && !Number.isNaN(Date.parse(r.at)), 'at (ISO time)');
  need(r.channel === null || trace.CHANNELS.includes(r.channel), 'channel call|whatsapp|email|null');
  need(KINDS.includes(r.kind), `kind ${KINDS.join('|')}`);
  need(r.customer_quote === null || (typeof r.customer_quote === 'string' && r.customer_quote.length <= QUOTE_MAX), 'customer_quote');
  need(typeof r.what_agent_did === 'string' && r.what_agent_did.length > 0 && !/\n/.test(r.what_agent_did), 'what_agent_did: one sentence');
  need(r.crm_activity_id === null || typeof r.crm_activity_id === 'string', 'crm_activity_id');
  return e;
}

module.exports = { createHandoffs, validateHandoff, KINDS, FROM_STEP };
