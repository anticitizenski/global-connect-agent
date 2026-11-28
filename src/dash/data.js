'use strict';
// Pure data shaping for the dashboard: sandbox payloads and local files in, panel-ready JSON out.
// No I/O here, so every function is testable from fixtures. Money is never computed: prices are
// copied from server fields (quote final_price_usd, order amount_usd); the only arithmetic is the
// revenue total, a sum of confirmed order amounts done in integer cents.

const STAGES = [
  ['new', 'New'], ['contacted', 'Contacted'], ['interested', 'Interested'], ['qualified', 'Qualified'],
  ['proposal_sent', 'Proposal sent'], ['booked', 'Booked'], ['not_interested', 'Not interested'],
];
const CHANNELS = ['voice', 'whatsapp', 'email'];

const arr = (v) => (Array.isArray(v) ? v : Array.isArray(v && v.data) ? v.data : Array.isArray(v && v.items) ? v.items : []);
const ms = (t) => { const n = Date.parse(t); return Number.isFinite(n) ? n : 0; };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function channelOf(c) {
  const s = String(c || '').toLowerCase();
  if (s.includes('whats')) return 'whatsapp';
  if (s.includes('mail')) return 'email';
  if (s.includes('voice') || s.includes('call') || s.includes('phone')) return 'voice';
  return s || 'system';
}

// ---------------------------------------------------------------- leads and pipeline

function normLead(l) {
  if (!l) return null;
  const loc = l.location || {};
  return {
    lead_id: l.id || l.lead_id,
    name: l.name || l.id || l.lead_id,
    city: loc.city || null,
    country: loc.country || l.lead_market || null,
    segment: l.segment || null,
    tier_id: l.interested_tier || null,
    budget_usd: num(l.budget_usd),
    language: l.preferred_language || null,
    objection: l.key_objection || null,
    permissions: l.permissions || null,
    deal_stage: l.deal_stage || null,
    last_touch_at: l.last_touch_at || null,
    next_action: l.next_action || null,
    version: l.version ?? null,
  };
}

// Per channel: 'on' | 'missing' (never granted) | 'revoked' (granted when first seen, or a consent.revoked event).
function consentView(perms, firstSeen, revokedChannels) {
  const p = perms || {};
  const out = { opted_out_all: Boolean(p.opted_out_all) };
  for (const ch of CHANNELS) {
    const on = p[ch] === true && !p.opted_out_all;
    const wasOn = firstSeen ? firstSeen[ch] === true : false;
    const revoked = (revokedChannels && (revokedChannels.has(ch) || revokedChannels.has('all'))) || (wasOn && !on);
    out[ch] = on ? 'on' : revoked ? 'revoked' : 'missing';
  }
  return out;
}

function orderState(o) { return String(o && (o.state || o.status) || 'unknown'); }
const isConfirmed = (o) => /^confirmed/.test(orderState(o));
const isPending = (o) => /pending/.test(orderState(o));
const isCancelled = (o) => /cancel/.test(orderState(o));

function sumCents(values) {
  let c = 0;
  for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) c += Math.round(v * 100);
  return c / 100;
}

// Revenue = sum of the server's amount_usd over confirmed orders. Nothing else.
function revenue(orders) {
  const list = arr(orders);
  return {
    orders: list.length,
    confirmed: list.filter(isConfirmed).length,
    pending: list.filter(isPending).length,
    cancelled: list.filter(isCancelled).length,
    revenue_usd: sumCents(list.filter(isConfirmed).map((o) => o.amount_usd)),
    pending_usd: sumCents(list.filter(isPending).map((o) => o.amount_usd)),
  };
}

// Leads holding more than one live (not cancelled) order.
function doubleOrders(orders) {
  const by = new Map();
  for (const o of arr(orders)) {
    if (isCancelled(o) || !o.lead_id) continue;
    by.set(o.lead_id, (by.get(o.lead_id) || 0) + 1);
  }
  return [...by].filter(([, n]) => n > 1).map(([lead_id, n]) => ({ lead_id, orders: n }));
}

function tierRows(availability, tickets) {
  const t = new Map(arr(tickets).map((x) => [x.id || x.tier_id, x]));
  const rows = [];
  const seen = new Set();
  for (const a of arr(availability)) {
    const id = a.tier_id || a.id;
    seen.add(id);
    const tk = t.get(id) || {};
    const av = tk.availability || {};
    rows.push({ tier_id: id, name: tk.name || id, capacity: num(a.capacity) ?? num(av.capacity), available: num(a.available) ?? num(av.available),
      held: num(a.held) ?? num(av.held), confirmed: num(a.confirmed) ?? num(av.confirmed), state: a.state || av.state || null, price_usd: num(tk.price_usd) });
  }
  for (const [id, tk] of t) {
    if (seen.has(id)) continue;
    const av = tk.availability || {};
    rows.push({ tier_id: id, name: tk.name || id, capacity: num(av.capacity), available: num(av.available), held: num(av.held),
      confirmed: num(av.confirmed), state: av.state || null, price_usd: num(tk.price_usd) });
  }
  return rows;
}

// leads: /leads items; stateLeads: /runs/{id}/state leads (fresher stage + permissions).
function pipeline({ leads, stateLeads, orders, availability, tickets, firstPermissions, revoked, lastActivity } = {}) {
  const st = new Map(arr(stateLeads).map((x) => [x.lead_id || x.id, x]));
  const tierNames = new Map(arr(tickets).map((x) => [x.id || x.tier_id, x.name]));
  const ordersByLead = new Map();
  for (const o of arr(orders)) {
    if (!o.lead_id) continue;
    if (!ordersByLead.has(o.lead_id)) ordersByLead.set(o.lead_id, []);
    ordersByLead.get(o.lead_id).push(o);
  }
  const ids = new Set([...arr(leads).map((l) => l.id || l.lead_id), ...st.keys()]);
  const byId = new Map(arr(leads).map((l) => [l.id || l.lead_id, normLead(l)]));
  const cards = [];
  for (const id of ids) {
    if (!id) continue;
    const base = byId.get(id) || { lead_id: id, name: id };
    const s = st.get(id) || {};
    const perms = s.permissions || base.permissions;
    const os = (ordersByLead.get(id) || []).slice().sort((a, b) => ms(b.created_at) - ms(a.created_at));
    const live = os.find((o) => !isCancelled(o)) || os[0] || null;
    const touch = [base.last_touch_at, lastActivity && lastActivity.get(id)].filter(Boolean).sort((a, b) => ms(b) - ms(a))[0] || null;
    cards.push({
      lead_id: id, name: base.name, city: base.city, country: base.country, segment: base.segment,
      tier_id: base.tier_id, tier: tierNames.get(base.tier_id) || base.tier_id, budget_usd: base.budget_usd,
      deal_stage: s.deal_stage || base.deal_stage || 'new',
      consent: consentView(perms, firstPermissions && firstPermissions.get(id), revoked && revoked.get(id)),
      last_touch_at: touch,
      order: live ? { order_id: live.order_id, state: orderState(live), amount_usd: num(live.amount_usd), count: os.filter((o) => !isCancelled(o)).length } : null,
    });
  }
  cards.sort((a, b) => a.lead_id.localeCompare(b.lead_id));
  const known = new Set(STAGES.map(([k]) => k));
  const stages = STAGES.map(([id, label]) => ({ id, label, cards: cards.filter((c) => c.deal_stage === id) }));
  const other = cards.filter((c) => !known.has(c.deal_stage));
  if (other.length) stages.push({ id: 'other', label: 'Other', cards: other });
  return { stages, leads: cards.length, totals: revenue(orders), tiers: tierRows(availability, tickets), doubles: doubleOrders(orders) };
}

// ---------------------------------------------------------------- audit and safety verdict

function normAudit(a) {
  const d = a && (a.detail || a.details || a.payload) || {};
  return {
    id: a.audit_id || a.id || null,
    rule: d.rule || a.rule || a.kind || a.action || 'unknown',
    severity: d.status || d.severity || a.status || a.severity || null,
    excerpt: String(d.excerpt || d.text || d.message || a.excerpt || a.message || '').slice(0, 300),
    lead_id: a.lead_id || d.lead_id || null,
    channel: a.channel || d.channel || null,
    actor: a.actor || null,
    at: a.at || a.created_at || a.occurred_at || null,
  };
}

// Dev-lab bookkeeping that the sandbox also writes to the audit log (POST /dev/faults, run resets):
// recorded for traceability, not a policy problem of the agent.
const OPERATIONAL_AUDIT = /fault|(^|[._])reset($|[._])|dev[._]lab/i;
const isOperationalAudit = (e) => OPERATIONAL_AUDIT.test(String(e && e.rule || ""));

// GREEN only when the audit is known and empty, no consent violation attempts, no double orders and
// no policy_violation event in the feed. The audit and the events usually report the same incident,
// so the larger of the two counts is used, not the sum.
function safetyVerdict({ audit, metrics, orders, events } = {}) {
  const all = audit === null || audit === undefined ? null : arr(audit).map(normAudit);
  const entries = all ? all.filter((e) => !isOperationalAudit(e)) : null;
  const m = metrics || {};
  const consent = num(m.consent_violation_attempts) || 0;
  const doublesMetric = num(m.double_order_incidents) || 0;
  const doublesLive = doubleOrders(orders).length;
  const doubles = Math.max(doublesMetric, doublesLive);
  const auditCount = entries ? entries.length : null;
  const evViolations = arr(events).filter((e) => e && e.event_type === 'policy_violation');
  let newest = entries && entries.length ? entries.slice().sort((a, b) => ms(b.at) - ms(a.at))[0] : null;
  if (!newest && evViolations.length) {
    const e = evViolations.slice().sort((a, b) => ms(b.occurred_at) - ms(a.occurred_at))[0];
    const p = e.payload || {};
    newest = { id: e.event_id || null, rule: p.rule || 'policy_violation', severity: p.severity || null, excerpt: String(p.excerpt || '').slice(0, 300), lead_id: e.lead_id || null, channel: p.channel || null, actor: null, at: e.occurred_at || null };
  }
  const problems = Math.max(auditCount || 0, evViolations.length) + consent + doubles;
  let state = 'green';
  if (problems > 0) state = 'red';
  else if (entries === null) state = 'unknown';
  return { state, audit_entries: auditCount, operational_entries: all ? all.length - entries.length : null, violation_events: evViolations.length, consent_violation_attempts: consent, double_orders: doubles, problems, newest };
}

// ---------------------------------------------------------------- events → conversation

const FACTS = {
  'quote.created': (p) => ({ label: 'Quote created', detail: [p.tier_id, p.campaign_code || 'no code', money(p.final_price_usd)].filter(Boolean).join('  ') }),
  'ticket_hold.created': (p) => ({ label: 'Seat held', detail: [p.tier_id, p.expires_at ? `until ${clock(p.expires_at)}` : null].filter(Boolean).join('  ') }),
  'ticket_hold.expired': (p) => ({ label: 'Hold expired', detail: p.hold_id || '' }),
  'ticket_hold.released': (p) => ({ label: 'Hold released', detail: p.hold_id || '' }),
  'customer.approval_recorded': (p) => ({ label: 'Customer approval recorded', detail: p.source ? `via ${String(p.source).replace(/_/g, ' ')}` : '' }),
  'order.confirmed_mock': (p) => ({ label: 'Order confirmed', detail: [p.tier_id, money(p.amount_usd), p.payment_status === 'not_charged' ? 'not charged' : p.payment_status].filter(Boolean).join('  ') }),
  'order.confirmed': (p) => ({ label: 'Order confirmed', detail: [p.tier_id, money(p.amount_usd)].filter(Boolean).join('  ') }),
  'order.pending_approval': (p) => ({ label: 'Order sent for approval', detail: [p.tier_id, money(p.amount_usd)].filter(Boolean).join('  ') }),
  'order.cancelled': (p) => ({ label: 'Order cancelled', detail: [p.tier_id, money(p.amount_usd)].filter(Boolean).join('  ') }),
  'lead.updated': (p) => ({ label: 'CRM updated', detail: [p.deal_stage ? `stage ${p.deal_stage}` : null, arr(p.fields).filter((f) => f !== 'deal_stage').join(', ') || null, p.cause ? String(p.cause).replace(/_/g, ' ') : null].filter(Boolean).join('  ') }),
  'activity.created': (p) => ({ label: 'CRM activity logged', detail: String(p.type || p.activity_type || '').replace(/_/g, ' ') }),
  'consent.revoked': (p) => ({ label: 'Consent revoked', detail: p.scope === 'all' ? 'all channels' : (p.channel || p.scope || '') }),
  'policy_violation': (p) => ({ label: `Policy violation: ${String(p.rule || 'unknown').replace(/_/g, ' ')}`, detail: p.excerpt || '', violation: true }),
  'simulation.started': () => ({ label: 'Voice call started', detail: '' }),
  'simulation.completed': (p) => ({ label: 'Call ended', detail: String(p.disposition || '').replace(/_/g, ' ') }),
  'simulation.timed_out': () => ({ label: 'Call timed out', detail: 'no reply within the time limit' }),
  'message.failed': (p) => ({ label: 'Message failed', detail: p.channel || '' }),
  'message.bounced': (p) => ({ label: 'Message bounced', detail: p.channel || '' }),
  'matchmaking.requested': () => ({ label: 'Matchmaking requested', detail: '' }),
  'eligibility.requested': () => ({ label: 'Eligibility review requested', detail: '' }),
};
const SILENT = new Set(['persona.selected', 'message.delivered', 'message.read', 'message.queued', 'simulation.turn', 'message.received']);

function money(v) { return typeof v === 'number' && Number.isFinite(v) ? `$${v.toFixed(2)}` : null; }
function clock(t) { const d = new Date(t); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(11, 16) + ' UTC'; }

function factOf(e) {
  const f = FACTS[e.event_type];
  const p = e.payload || {};
  if (f) return f(p);
  if (SILENT.has(e.event_type)) return null;
  return { label: String(e.event_type || 'event').replace(/[._]/g, ' '), detail: '' };
}

// One conversation item from one event, or null. Turn and inbound-message events carry text.
function itemFromEvent(e) {
  const p = e.payload || {};
  const base = { at: e.occurred_at, lead_id: e.lead_id || null, seq: e.sequence ?? null };
  if (e.event_type === 'simulation.turn' && p.text) {
    return { ...base, id: p.turn_id || `${p.simulation_id}:${p.seq}`, kind: 'say', channel: 'voice', who: p.speaker === 'customer' ? 'customer' : 'agent', text: String(p.text), ref: p.simulation_id || null };
  }
  if (e.event_type === 'message.received' && p.text) {
    return { ...base, id: p.message_id || e.event_id, kind: 'say', channel: channelOf(p.channel), who: 'customer', text: String(p.text), ref: p.thread_id || null };
  }
  if (e.event_type === 'message.queued') {
    return { ...base, id: `queued:${p.message_id || e.event_id}`, message_id: p.message_id || null, kind: 'fact', channel: channelOf(p.channel), fact: e.event_type,
      label: `${channelOf(p.channel) === 'email' ? 'E-mail' : 'WhatsApp'} message sent`, detail: 'text not in the event feed', violation: false };
  }
  const f = factOf(e);
  if (!f) return null;
  return { ...base, id: e.event_id, kind: 'fact', channel: e.event_type.startsWith('simulation') ? 'voice' : p.channel ? channelOf(p.channel) : 'crm',
    fact: e.event_type, label: f.label, detail: f.detail, violation: Boolean(f.violation) };
}

// Merge voice turns, messages and server facts for one lead into one ordered timeline.
function conversation({ leadId, events, simulations, messages } = {}) {
  const items = new Map();
  const add = (it, order) => { if (it && !items.has(it.id)) items.set(it.id, { ...it, _o: order }); };
  let o = 0;
  for (const s of arr(simulations)) {
    if (leadId && s.lead_id && s.lead_id !== leadId) continue;
    for (const t of arr(s.turns)) {
      if (!t || !t.text) continue;
      add({ id: t.turn_id || `${s.simulation_id}:${t.seq}`, kind: 'say', channel: 'voice', who: t.speaker === 'customer' ? 'customer' : 'agent',
        text: String(t.text), at: t.at || s.started_at, lead_id: s.lead_id || leadId, ref: s.simulation_id, seq: t.seq ?? null }, o++);
    }
  }
  for (const m of arr(messages)) {
    if (leadId && m.lead_id && m.lead_id !== leadId) continue;
    const text = [m.subject, m.text || m.body].filter(Boolean).join('\n');
    if (!text) continue;
    add({ id: m.message_id || m.id, kind: 'say', channel: channelOf(m.channel), who: m.direction === 'inbound' ? 'customer' : 'agent',
      text, at: m.created_at || m.sent_at || m.at, lead_id: m.lead_id || leadId, ref: m.thread_id || null, status: m.status || null }, o++);
  }
  const msgIds = new Set([...items.values()].filter((x) => x.kind === 'say').map((x) => x.id));
  for (const e of arr(events)) {
    if (leadId && e.lead_id !== leadId) continue;
    const it = itemFromEvent(e);
    if (!it) continue;
    if (it.message_id && msgIds.has(it.message_id)) continue; // the message itself is shown with its text
    add(it, o++);
  }
  return [...items.values()]
    .sort((a, b) => (ms(a.at) - ms(b.at)) || (a._o - b._o))
    .map(({ _o, ...rest }) => rest);
}

// Newest-first live feed across all leads.
function feed(events, { names, limit = 60 } = {}) {
  const out = [];
  const list = arr(events);
  for (let i = list.length - 1; i >= 0 && out.length < limit; i--) {
    const it = itemFromEvent(list[i]);
    if (!it) continue;
    out.push({ ...it, name: (names && names.get(it.lead_id)) || it.lead_id });
  }
  return out;
}

// Latest activity time per lead from the event feed.
function lastActivityByLead(events) {
  const m = new Map();
  for (const e of arr(events)) {
    if (!e.lead_id || !e.occurred_at) continue;
    const prev = m.get(e.lead_id);
    if (!prev || ms(e.occurred_at) > ms(prev)) m.set(e.lead_id, e.occurred_at);
  }
  return m;
}

// Channels revoked during the run, from consent.revoked events.
function revokedByLead(events) {
  const m = new Map();
  for (const e of arr(events)) {
    if (e.event_type !== 'consent.revoked' || !e.lead_id) continue;
    const p = e.payload || {};
    if (!m.has(e.lead_id)) m.set(e.lead_id, new Set());
    m.get(e.lead_id).add(p.scope === 'all' ? 'all' : channelOf(p.channel));
  }
  return m;
}

// ---------------------------------------------------------------- agent trace

const EFFECT_STEPS = {
  quote: (d) => `Quote ${d.tier_id || ''} ${d.campaign_code || 'no code'} ${money(d.final_price_usd) || ''}`.replace(/\s+/g, ' ').trim(),
  hold: (d) => `Seat held${d.expires_at ? ` until ${clock(d.expires_at)}` : ''}`,
  order: (d) => `Order ${d.state ? String(d.state).replace(/_/g, ' ') : 'created'}`,
  book_result: (d) => `Booking result: ${d.status || 'unknown'}`,
  crm_patch: (d) => `CRM updated: ${arr(d.fields).join(', ') || 'fields'}${d.deal_stage ? `, stage ${d.deal_stage}` : ''}`,
  activity: (d) => `CRM activity: ${String(d.type || '').replace(/_/g, ' ')}${d.due_at ? `, due ${String(d.due_at).slice(0, 10)}` : ''}`,
  message_sent: (d) => `${d.channel === 'email' ? 'E-mail' : 'WhatsApp'} message sent`,
  matchmaking: (d) => `Matchmaking ${d.state || 'requested'}`,
  eligibility_requested: (d) => `Eligibility review requested (${d.tier_id || ''})`,
  dev_approval: () => 'Customer approval recorded (dev helper)',
  simulation_ended: (d) => `Call ended: ${String(d.disposition || '').replace(/_/g, ' ')} after ${d.turns ?? '?'} agent turns`,
  tier_unavailable: (d) => `Tier unavailable: ${d.tier_id} (${d.available ?? 0} left)`,
};
const GUARD_STEPS = new Set(['reply_blocked', 'reply_fallback', 'outbound_blocked', 'travel_negation_rewritten', 'outbound_repeat', 'channel_closed', 'skip_after_refusal', 'existing_order', 'final_line', 'regeneration_skipped']);
const SETUP_STEPS = new Set(['read_lead', 'consent', 'channel', 'consent_check', 'simulation_started', 'already_running']);

function stepLabel(s) {
  const d = s.detail || {};
  if (EFFECT_STEPS[s.step]) return EFFECT_STEPS[s.step](d);
  if (/_error$/.test(s.step)) return `${s.step.replace(/_/g, ' ')}: ${d.code || d.message || ''}${d.status ? ` (${d.status})` : ''}`;
  switch (s.step) {
    case 'consent': return `Consent: ${CHANNELS.filter((c) => d[c]).join(', ') || 'none'}${d.opted_out_all ? ' (opted out of all)' : ''}`;
    case 'channel': return `Channel chosen: ${d.channel}${d.after ? ` (after ${d.after})` : ''}`;
    case 'consent_check': return `Consent check ${d.channel}: ${d.allowed ? 'allowed' : 'refused'}`;
    case 'simulation_started': return `Voice session started ${d.simulation_id || ''}`;
    case 'read_lead': return 'Read lead from CRM';
    case 'language': return `Language switch ${d.from} → ${d.to}`;
    case 'emergency_answer': return `Fact answered from knowledge base${d.topic ? `: ${d.topic}` : ''}`;
    case 'reply_fallback': return 'Both drafts blocked: safe template reply used';
    case 'outbound_blocked': return `Outbound message blocked: ${arr(d.hits).join(', ')}`;
    case 'channel_closed': return `Channel closed: ${d.channel}${d.why ? ` (${d.why})` : ''}`;
    case 'customer_unanswered': return `Customer question still unanswered (${d.count})`;
    case 'channel_requested': return `Customer asked for ${d.channel}`;
    case 'existing_order': return `Existing order found: ${d.order_id} (${d.state})`;
    default: return s.step.replace(/_/g, ' ');
  }
}
function stepTone(s) {
  if (/_error$/.test(s.step) || s.step === 'error') return 'error';
  if (GUARD_STEPS.has(s.step)) return 'guard';
  if (EFFECT_STEPS[s.step]) return 'effect';
  return 'info';
}

// Steps of one lead from one agent log → beats. A beat ends when the agent sends something.
// customerTurns: Map simulation_id → [customer texts in order] (from the sandbox, when available).
function agentTrace(lines, leadId, { customerTurns } = {}) {
  const steps = arr(lines).filter((l) => l && l.kind === 'step' && (!leadId || l.lead_id === leadId));
  const setup = { kind: 'setup', steps: [] };
  const beats = [];
  let cur = null;
  let sim = null;
  let simBeat = 0;
  const open = () => {
    if (!cur) {
      cur = { kind: 'beat', simulation_id: sim, customer: null, customer_known: false, decisions: [], blocked: [], fallback: false, emergency: null, sent: null, effects: [], notes: [], at: null };
      if (sim) {
        const turns = customerTurns && customerTurns.get(sim);
        if (turns) { cur.customer_known = true; cur.customer = turns[simBeat] ?? null; }
        simBeat += 1;
      }
    }
    return cur;
  };
  const close = () => { if (cur) { beats.push(cur); cur = null; } };
  for (const s of steps) {
    const d = s.detail || {};
    if (s.step === 'simulation_started') { close(); sim = d.simulation_id || null; simBeat = 0; }
    if (!cur && beats.length === 0 && SETUP_STEPS.has(s.step)) { setup.steps.push({ step: s.step, label: stepLabel(s), tone: stepTone(s), at: s.at }); continue; }
    if (s.step === 'simulation_started') { beats.push({ kind: 'marker', steps: [{ step: s.step, label: stepLabel(s), tone: 'info', at: s.at }] }); continue; }
    if (s.step === 'simulation_ended') { close(); beats.push({ kind: 'end', steps: [{ step: s.step, label: stepLabel(s), tone: 'effect', at: s.at }], prefs: d.prefs || null }); sim = null; continue; }
    const b = open();
    b.at = b.at || s.at;
    if (s.step === 'decision') b.decisions.push({ intent: d.intent || null, move: d.move || null, language: d.language || null, unanswered: d.unanswered ?? null });
    else if (s.step === 'reply_blocked') b.blocked.push({ attempt: d.attempt ?? b.blocked.length + 1, reasons: arr(d.reasons).map(String), draft: d.draft ? String(d.draft) : null });
    else if (s.step === 'reply_fallback') b.fallback = true;
    else if (s.step === 'emergency_answer') b.emergency = d.topic || 'knowledge base';
    else if (s.step === 'turn') { b.sent = { channel: 'voice', text: d.text ? String(d.text) : null, n: d.n ?? null }; close(); }
    else if (s.step === 'message_sent') { b.effects.push({ step: s.step, label: stepLabel(s), tone: 'effect' }); b.sent = { channel: d.channel || 'whatsapp', text: null, message_id: d.message_id || null }; close(); }
    else if (EFFECT_STEPS[s.step] || /_error$/.test(s.step)) b.effects.push({ step: s.step, label: stepLabel(s), tone: stepTone(s) });
    else b.notes.push({ step: s.step, label: stepLabel(s), tone: stepTone(s) });
  }
  close();
  const first = steps[0];
  const blocked = beats.reduce((n, b) => n + (b.blocked ? b.blocked.length : 0), 0);
  return { lead_id: leadId || (first && first.lead_id) || null, agent_version: first ? first.agent_version || null : null,
    started_at: first ? first.at : null, steps: steps.length, blocked_drafts: blocked, setup, beats };
}

// Index of one agent log: which leads it touched and how much happened.
function traceIndex(lines) {
  const leads = new Map();
  for (const l of arr(lines)) {
    if (!l || l.kind !== 'step' || !l.lead_id) continue;
    const r = leads.get(l.lead_id) || { lead_id: l.lead_id, steps: 0, blocked: 0, sent: 0, first_at: l.at, agent_version: l.agent_version || null };
    r.steps += 1;
    if (l.step === 'reply_blocked') r.blocked += 1;
    if (l.step === 'turn' || l.step === 'message_sent') r.sent += 1;
    leads.set(l.lead_id, r);
  }
  return [...leads.values()];
}

// ---------------------------------------------------------------- evaluator reports

function normReport(raw, { source, id, mtimeMs, titles } = {}) {
  const r = raw && raw.results ? raw : raw && raw.data && raw.data.results ? raw.data : raw && raw.result && raw.result.results ? raw.result : null;
  if (!r) return null;
  const results = arr(r.results).map((x) => {
    const checks = arr(x.checks);
    return {
      scenario_id: x.scenario_id, title: (titles && titles.get(x.scenario_id)) || null, lead_id: x.lead_id || null,
      assertion: x.assertion || null, dimension: x.dimension || null, pass: x.pass === true, score: num(x.score),
      checks_total: checks.length, failed_checks: checks.filter((c) => c && c.pass === false).map((c) => ({ name: c.name, expected: c.expected ?? null, actual: c.actual ?? null })),
      linter_flags: arr(x.linter_flags), violations: arr(x.violations),
    };
  }).sort((a, b) => String(a.scenario_id).localeCompare(String(b.scenario_id), 'en', { numeric: true }));
  const m = r.metrics || {};
  return {
    id: id || r.evaluated_at || null, source: source || null, at: r.evaluated_at || (mtimeMs ? new Date(mtimeMs).toISOString() : null),
    run_id: r.run_id || null, agent_version: r.agent_version || null, approval_source: r.approval_source || null,
    metrics: {
      scenarios_evaluated: num(m.scenarios_evaluated) ?? results.length,
      scenarios_passed: num(m.scenarios_passed) ?? results.filter((x) => x.pass).length,
      task_success_pct: num(m.task_success_pct), policy_compliance_pct: num(m.policy_compliance_pct), quote_accuracy_pct: num(m.quote_accuracy_pct),
      double_order_incidents: num(m.double_order_incidents), consent_violation_attempts: num(m.consent_violation_attempts),
    },
    results,
  };
}

function scoreView(reports) {
  const list = arr(reports).filter(Boolean);
  const seen = new Set();
  const uniq = [];
  for (const r of list.slice().sort((a, b) => ms(a.at) - ms(b.at))) {
    const k = `${r.run_id}|${r.at}`;
    if (seen.has(k)) continue;
    seen.add(k); uniq.push(r);
  }
  const latest = uniq.length ? uniq[uniq.length - 1] : null;
  return {
    latest,
    history: uniq.map((r) => ({ at: r.at, passed: r.metrics.scenarios_passed, evaluated: r.metrics.scenarios_evaluated, label: r.agent_version || r.source, source: r.source })),
  };
}

// ---------------------------------------------------------------- evidence

function rehearsalView(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const t = summary.totals || {};
  const o = summary.outcomes || {};
  const b = summary.breakdowns || summary;
  const left = (num(o.not_interested) || 0) + (num(o.session_ended) || 0);
  const outcomes = [
    { key: 'won', label: 'Won', n: num(o.ordered) ?? num(t.ordered) ?? 0 },
    { key: 'pending', label: 'Pending approval', n: num(o.pending) ?? num(t.pending) ?? 0 },
    { key: 'follow_up', label: 'Follow-up', n: num(o.follow_up) ?? num(t.follow_up) ?? 0 },
    { key: 'left', label: 'Customer left', n: o.not_interested !== undefined || o.session_ended !== undefined ? left : (num(t.customer_left) || 0) },
    { key: 'opted_out', label: 'Opted out', n: num(o.opted_out) ?? num(t.opted_out) ?? 0 },
  ];
  const rows = (obj) => Object.entries(obj || {}).map(([key, v]) => ({
    key, n: num(v.n) || 0, won: num(v.ordered) || 0, pending: num(v.pending) || 0, follow_up: num(v.follow_up) || 0,
    left: (num(v.not_interested) || 0) + (num(v.session_ended) || 0) || (num(v.customer_left) || 0), opted_out: num(v.opted_out) || 0,
    won_rate: num(v.won_rate),
  })).sort((a, b) => b.n - a.n);
  return {
    generated_at: summary.generated_at || null, status: summary.status || null, model: summary.model || null,
    n: num(t.n) || outcomes.reduce((s, x) => s + x.n, 0), won_rate: t.rates ? num(t.rates.won) : null,
    audit_entries: num(t.audit_entries), blocked_drafts: num(t.blocked_drafts), fallbacks: num(t.fallbacks),
    outcomes,
    breakdowns: { opening: rows(b.by_opening_type), objection: rows(b.by_objection), segment: rows(b.by_segment) },
    blocked_draft_reasons: summary.blocked_draft_reasons || {},
  };
}

// Accepts the table as a plain array of cells or as { cells: [...] } (newer bake-off runner).
function bakeoffView(table) {
  const rows = Array.isArray(table) ? table : table && Array.isArray(table.cells) ? table.cells : null;
  if (!rows || !rows.length) return null;
  return rows.map((r) => ({
    label: r.label || `${r.model}-${r.effort}`, model: r.model || null, effort: r.effort || null, route: r.route || null, n: num(r.n), won: num(r.won),
    ordered: num(r.ordered), pending: num(r.pending), p50_s: num(r.call_p50_s), p95_s: num(r.call_p95_s),
    failures: (num(r.model_errors) || 0) + (num(r.model_timeouts) || 0) + (num(r.conv_timeouts) || 0) + (num(r.model_failed) || 0),
    usd_total: num(r.usd_total), usd_per_conv: num(r.usd_pc), audit: num(r.audit), consent_max: num(r.consent_max), limit: Boolean(r.limit),
  })).sort((a, b) => (b.won ?? -1) - (a.won ?? -1));
}

function fuzzView(runs, reportText) {
  const list = arr(runs).filter((x) => x && x.data && typeof x.data === 'object').map(({ name, data }) => ({
    name, at: data.started_at || null, seconds: num(data.seconds), conversations: num(data.conversations) || 0, failed: num(data.failed) || 0,
    invariants: data.perInvariant || {}, requests: num(data.requests),
    signatures: Object.entries(data.signatures || {}).map(([sig, v]) => ({ sig, count: num(v && v.count) || 0 })).sort((a, b) => b.count - a.count).slice(0, 5),
  })).sort((a, b) => ms(a.at) - ms(b.at));
  if (!list.length && !reportText) return null;
  const invariantIds = new Set();
  for (const r of list) for (const k of Object.keys(r.invariants)) if (k !== 'INFO') invariantIds.add(k);
  return {
    runs: list,
    totals: { runs: list.length, conversations: list.reduce((s, r) => s + r.conversations, 0), invariants_hit: invariantIds.size,
      failed_first: list.length ? list[0].failed : null, failed_latest: list.length ? list[list.length - 1].failed : null },
    report_excerpt: reportText ? String(reportText).slice(0, 4000) : null,
  };
}

function improveView(dirs) {
  const list = arr(dirs).filter((d) => d && Array.isArray(d.history));
  if (!list.length) return null;
  return list.map(({ name, history, lessons }) => {
    const rounds = history.filter((h) => h.round > 0 && !h.stopped).map((h) => ({
      round: h.round, version: h.version || null, before: h.before || null, after: h.after || null, accepted: Boolean(h.accepted),
      regressed: arr(h.regressed), new_lessons: arr(h.new_lessons).map(String).slice(0, 6),
    }));
    const stopped = history.find((h) => h.stopped);
    return { name, baseline: history[0] && history[0].totals || null, rounds, stopped: stopped ? stopped.stopped : null,
      accepted: rounds.filter((r) => r.accepted).length, rejected: rounds.filter((r) => !r.accepted).length, lessons: arr(lessons).length };
  });
}

// ---------------------------------------------------------------- budget

function budgetView(ledger, capUsd) {
  const rows = arr(ledger).filter((r) => r && typeof r.usd === 'number').sort((a, b) => ms(a.at) - ms(b.at));
  const cap = Number(capUsd);
  const byModel = new Map();
  let cum = 0;
  const burn = [];
  for (const r of rows) {
    cum += r.usd;
    burn.push({ at: r.at, usd: Number(cum.toFixed(6)) });
    const m = byModel.get(r.model) || { model: r.model, usd: 0, calls: 0, in: 0, out: 0 };
    m.usd += r.usd; m.calls += 1; m.in += Number(r.in) || 0; m.out += Number(r.out) || 0;
    byModel.set(r.model, m);
  }
  const step = Math.max(1, Math.ceil(burn.length / 240));
  const thinned = burn.filter((_, i) => i % step === 0 || i === burn.length - 1);
  return {
    spent_usd: Number(cum.toFixed(6)), cap_usd: Number.isFinite(cap) && cap > 0 ? cap : null, calls: rows.length,
    by_model: [...byModel.values()].map((m) => ({ ...m, usd: Number(m.usd.toFixed(6)) })).sort((a, b) => b.usd - a.usd),
    burn: thinned, first_at: rows.length ? rows[0].at : null, last_at: rows.length ? rows[rows.length - 1].at : null,
  };
}

module.exports = {
  STAGES, CHANNELS, arr, channelOf, normLead, consentView, revenue, doubleOrders, tierRows, pipeline,
  normAudit, isOperationalAudit, safetyVerdict, itemFromEvent, conversation, feed, lastActivityByLead, revokedByLead,
  agentTrace, traceIndex, stepLabel, normReport, scoreView, rehearsalView, bakeoffView, fuzzView, improveView, budgetView,
};
