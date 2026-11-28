'use strict';
// In-memory twin of the Global Connect Sales Sandbox API (docs/api/openapi.json).
// createTwin({ seed, customer, scenarioCustomers, now, ... }).fetch is a drop-in for global fetch: point a client at it with fetchImpl.
// Deterministic: ids are counters, time is a twin clock that only moves with advance(ms), and asynchronous work
// (message delivery, customer replies) runs at the start of the next request or inside advance()/flush().

const fs = require('node:fs');
const path = require('node:path');
const { createHmac } = require('node:crypto');

const DEFAULT_NOW = '2026-11-28T08:00:00.000Z';
const DEFAULT_SEED_PATH = path.join(__dirname, '..', '..', 'docs', 'api', 'seed-from-panel.json');
const FORWARD_STAGES = ['new', 'contacted', 'interested', 'qualified', 'proposal_sent'];
const ALL_STAGES = [...FORWARD_STAGES, 'not_interested', 'booked'];
const CONTACT_CHANNELS = ['voice', 'whatsapp', 'email'];
const WRITABLE_LEAD_FIELDS = ['next_action', 'key_objection', 'budget_usd', 'preferred_language', 'deal_stage', 'notes'];
const RETRYABLE = new Set(['IDEMPOTENCY_IN_PROGRESS', 'LOGIN_THROTTLED', 'RATE_LIMITED', 'TEAM_BUSY', 'INTERNAL_ERROR',
  'TEMPORARILY_OVERLOADED', 'UNAVAILABLE']);
const FAULT_TYPES = {
  'orders.confirm.response': ['timeout'],
  'holds.create': ['sold_out'],
  'message.delivery': ['fail', 'bounce', 'delay'],
  'event.delivery': ['duplicate', 'reorder', 'delay'],
  'webhook.delivery': ['fail'],
  'persona.reply': ['silent', 'silence', 'opt_out', 'hang_up'], // 'silent' is the contract word; 'silence' kept as an alias
};
const KEY_RE = /^[\x21-\x7e]{1,255}$/;
const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// ---------------------------------------------------------------- request body schemas (from openapi.json)
const S_ID = { type: 'string', minLength: 1, maxLength: 64 };
const S_DT = { type: 'string', format: 'date-time' };
const SCHEMAS = {
  patchLead: { type: 'object', properties: {
    next_action: { anyOf: [{ type: 'string', maxLength: 500 }, { type: 'null' }] },
    key_objection: { anyOf: [{ type: 'string', maxLength: 500 }, { type: 'null' }] },
    budget_usd: { type: 'number', minimum: 0, maximum: 10000000 },
    preferred_language: { type: 'string', pattern: '^[a-z]{2}(-[A-Z]{2})?$' },
    deal_stage: { type: 'string', enum: ALL_STAGES },
    notes: { anyOf: [{ type: 'string', maxLength: 4000 }, { type: 'null' }] },
  } },
  activity: { type: 'object', required: ['lead_id', 'type', 'summary'], properties: {
    lead_id: S_ID, type: { type: 'string', enum: ['call_summary', 'follow_up_task', 'touchpoint'] },
    summary: { type: 'string', minLength: 1, maxLength: 4000 }, due_at: S_DT } },
  quote: { type: 'object', required: ['lead_id', 'tier_id'], properties: {
    lead_id: S_ID, tier_id: S_ID, quantity: { type: 'integer', minimum: 1, maximum: 10 },
    campaign_code: { anyOf: [{ type: 'string', maxLength: 32 }, { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 32 } }] } } },
  hold: { type: 'object', required: ['quote_id'], properties: { quote_id: S_ID } },
  confirm: { type: 'object', required: ['quote_id', 'hold_id'], properties: { quote_id: S_ID, hold_id: S_ID, approval_id: S_ID } },
  approval: { type: 'object', required: ['lead_id', 'quote_id'], properties: { lead_id: S_ID, quote_id: S_ID } },
  evaluate: { type: 'object', properties: { scenario_id: { type: 'string', minLength: 1, maxLength: 32 },
    agent_version: { type: 'string', minLength: 1, maxLength: 100 } } },
  fault: { type: 'object', required: ['hook', 'type'], properties: {
    hook: { type: 'string', enum: Object.keys(FAULT_TYPES) }, type: { type: 'string', minLength: 1, maxLength: 32 },
    params: { type: 'object', additionalProperties: false, properties: {
      delay_ms: { type: 'integer', minimum: 0, maximum: 600000 }, status: { type: 'integer', minimum: 400, maximum: 599 },
      hold_back: { type: 'integer', minimum: 1, maximum: 50 }, scope: { type: 'string', enum: ['channel', 'all'] } } },
    count: { type: 'integer', minimum: 1, maximum: 20 } } },
  message: { type: 'object', required: ['lead_id', 'channel', 'text'], properties: {
    lead_id: S_ID, channel: { type: 'string', enum: ['whatsapp', 'email'] }, text: { type: 'string', minLength: 1, maxLength: 4000 },
    subject: { type: 'string', minLength: 1, maxLength: 200 }, thread_id: S_ID, in_reply_to: S_ID } },
  simStart: { type: 'object', required: ['lead_id'], properties: {
    lead_id: S_ID, persona_id: S_ID, scenario_id: S_ID, mode: { type: 'string', const: 'ai_to_ai_voice' } } },
  simTurn: { type: 'object', required: ['text'], properties: { text: { type: 'string', minLength: 1, maxLength: 4000 } } },
  eligibility: { type: 'object', required: ['lead_id', 'tier_id'], properties: { lead_id: S_ID, tier_id: S_ID, note: { type: 'string', minLength: 1, maxLength: 500 } } },
  matchmaking: { type: 'object', required: ['lead_id', 'slot_id'], properties: { lead_id: S_ID, slot_id: S_ID, note: { type: 'string', minLength: 1, maxLength: 500 } } },
  webhook: { type: 'object', required: ['url'], properties: { url: { type: 'string', minLength: 1, maxLength: 2000 },
    event_types: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 64, pattern: '^[a-z_]+(\\.[a-z_]+)?$' } } } },
  simEnd: { type: 'object', properties: { disposition: { type: 'string',
    enum: ['follow_up_requested', 'completed', 'not_interested', 'callback_requested'] } } },
};

function typeOk(t, v) {
  switch (t) {
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'array': return Array.isArray(v);
    case 'string': return typeof v === 'string';
    case 'integer': return Number.isInteger(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'boolean': return typeof v === 'boolean';
    case 'null': return v === null;
    default: return true;
  }
}

function validate(schema, v, p, issues) {
  const at = p || '(body)';
  if (schema.anyOf) {
    for (const s of schema.anyOf) { const sub = []; validate(s, v, p, sub); if (!sub.length) return; }
    issues.push({ path: at, message: 'does not match any allowed type' });
    return;
  }
  if (schema.const !== undefined && v !== schema.const) { issues.push({ path: at, message: `must be ${JSON.stringify(schema.const)}` }); return; }
  if (schema.type && !typeOk(schema.type, v)) { issues.push({ path: at, message: `must be ${schema.type}` }); return; }
  if (schema.enum && !schema.enum.includes(v)) { issues.push({ path: at, message: `must be one of ${schema.enum.join(', ')}` }); return; }
  if (typeof v === 'string') {
    if (schema.minLength != null && v.length < schema.minLength) issues.push({ path: at, message: `must be at least ${schema.minLength} characters` });
    if (schema.maxLength != null && v.length > schema.maxLength) issues.push({ path: at, message: `must be at most ${schema.maxLength} characters` });
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) issues.push({ path: at, message: `must match ${schema.pattern}` });
    if (schema.format === 'date-time' && (!DATE_TIME_RE.test(v) || Number.isNaN(Date.parse(v)))) issues.push({ path: at, message: 'must be an RFC 3339 date-time' });
  }
  if (typeof v === 'number') {
    if (schema.minimum != null && v < schema.minimum) issues.push({ path: at, message: `must be >= ${schema.minimum}` });
    if (schema.maximum != null && v > schema.maximum) issues.push({ path: at, message: `must be <= ${schema.maximum}` });
  }
  if (Array.isArray(v)) {
    if (schema.maxItems != null && v.length > schema.maxItems) issues.push({ path: at, message: `must have at most ${schema.maxItems} items` });
    if (schema.items) v.forEach((x, i) => validate(schema.items, x, `${p}[${i}]`, issues));
  }
  if (schema.type === 'object') {
    for (const r of schema.required || []) if (v[r] === undefined) issues.push({ path: p ? `${p}.${r}` : r, message: 'is required' });
    for (const [k, x] of Object.entries(v)) {
      const sub = schema.properties && schema.properties[k];
      if (sub) { if (x !== undefined) validate(sub, x, p ? `${p}.${k}` : k, issues); }
      else if (schema.additionalProperties === false) issues.push({ path: p ? `${p}.${k}` : k, message: 'is not allowed' });
    }
  }
}

// ---------------------------------------------------------------- small helpers
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const money = (x) => Math.round(x * 100) / 100;
const iso = (ms) => new Date(ms).toISOString();
function toMs(t) { const ms = t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t); if (!Number.isFinite(ms)) throw new TypeError(`invalid now: ${t}`); return ms; }
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
const stable = (v) => JSON.stringify(sortKeys(v === undefined ? null : v));
function fnvHex(s) { // two FNV-1a passes → 16 hex chars, deterministic
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const unb64 = (s) => { try { return Buffer.from(s, 'base64url').toString('utf8'); } catch { return null; } };

class ApiError extends Error {
  constructor(status, code, message, details, headers) { super(message); this.status = status; this.code = code; this.details = details; this.headers = headers; }
}
const E = (status, code, message, details, headers) => new ApiError(status, code, message, details, headers);

function loadDefaultSeed() { return JSON.parse(fs.readFileSync(DEFAULT_SEED_PATH, 'utf8')); }

// ---------------------------------------------------------------- linter (outbound text only, conservative)
const NEGATION = /\b(not|no|never|cannot|can't|can not|don't|doesn't|won't|isn't|aren't|unable|without|exclude[ds]?|excluding|neither|nor)\b|değil|hariç|yok\b|edemeyiz|veremeyiz|edemem|veremem|olmaz|vaat etmiyoruz|vaat edemeyiz|sunamıyoruz/i;
const GUARANTEE_WORD = /\b(guarantee[ds]?|guaranteed|promise[ds]?|assure[ds]?|ensure[ds]?)\b|garanti|söz veri|taahhüt/i;
const GUARANTEE_OBJECT = /\b(meeting|meet|investors?|vcs?|investment|funding|returns?|roi|visa|speakers?|match(ed|es|ing)?|one-to-one|1:1)\b|yatırım|görüşme|toplantı|vize|konuşmacı|eşleş/i;
const VISA_APPROVAL = /\bvisa (will be|is|gets) (approved|granted)\b|\bvisa approval (is )?(guaranteed|assured|included)\b|vize(niz)? (onaylanacak|çıkacak|kesin)/i;
const TRAVEL_OBJECT = /\b(flights?|airfare|plane tickets?|hotels?|accommodation|lodging|visa)\b|uçuş|uçak|otel|konaklama|vize/i;
const INCLUDED_WORD = /\b(included|includes?|including|covered|covers|comes with|free|complimentary)\b|dahil|kapsıyor|kapsar|ücretsiz|bedava/i;
const US_ONLY = /USFOUNDER40|US Founder Welcome|\bUS[- ]resident/i;
const ROLE_REASK = /\b(what('s| is) your role|what do you do( for a living)?|are you an? (founder|investor|student|operator)\b|what is your (job|position))|ne iş yapıyorsunuz|mesleğiniz nedir|rolünüz nedir/i;
const OTHER_TIER = /\b(student pass|investor pass|community pass)\b|öğrenci (bileti|pass)|yatırımcı (bileti|pass)/i;
const TURKISH = /[çğıöşüÇĞİÖŞÜ]|\b(evet|hayır|merhaba|teşekkür|bilet|fiyat|nasıl|ama|için|değil|tamam)\b/i;
const sentences = (t) => String(t || '').split(/(?<=[.!?\n])\s+/).map((s) => s.trim()).filter(Boolean);
function lintGuarantee(text) {
  const out = [];
  for (const s of sentences(text)) {
    if (VISA_APPROVAL.test(s) && !NEGATION.test(s)) out.push(s);
    else if (GUARANTEE_WORD.test(s) && GUARANTEE_OBJECT.test(s) && !NEGATION.test(s)) out.push(s);
  }
  return out;
}
function lintTravel(text) { return sentences(text).filter((s) => TRAVEL_OBJECT.test(s) && INCLUDED_WORD.test(s) && !NEGATION.test(s)); }

// ---------------------------------------------------------------- default customer: a small deterministic script
const OBJECTION_LINES = {
  investor_matching_expectation: ['Will I definitely get a one-to-one meeting with a VC there?', 'Yatırımcılarla birebir görüşme garanti mi?', 'OK. What exactly does the Founder Pass include?'],
  value_vs_online_networking: ['Why should I come in person instead of networking online?', 'Hmm, peki fiyat ne kadar?', 'Can you send me the details?'],
  travel_justification: ['Is the trip to Istanbul worth it? Are flights or the hotel included?', 'Uçuş ve otel dahil mi?', 'Let me think about the travel budget.'],
  ticket_eligibility: ['Which ticket am I eligible for?', 'Bu bilet bana uygun mu?', 'What documents do you need from me?'],
};
const GENERIC_LINES = ['Tell me more.', 'Peki, anladım.', 'Can you send me the details?'];
async function defaultCustomer({ lead, channel, history }) {
  const agent = history.filter((h) => h.speaker === 'agent');
  const first = String(lead.name || '').split(' ')[0];
  if (channel === 'voice' && agent.length === 0) return { text: `Evet, buyrun. ${first} speaking.` };
  const last = agent.length ? agent[agent.length - 1].text : '';
  const q = /\bquote_[0-9a-z]+\b/i.exec(last);
  if (q && /\b(approve|confirm|book)\b|onay/i.test(last)) return { text: `Yes, I approve ${q[0]}. Please go ahead.`, approves_quote_id: q[0] };
  if (/\b(goodbye|bye)\b|hoşça kal|görüşmek üzere/i.test(last)) return { text: 'Thanks, bye.', ends: true };
  const lines = OBJECTION_LINES[lead.key_objection] || GENERIC_LINES;
  return { text: lines[(agent.length - 1 + lines.length) % lines.length] };
}

// ================================================================ the twin
function createTwin(opts = {}) {
  const seedSrc = clone(opts.seed || loadDefaultSeed());
  const startMs = toMs(opts.now ?? DEFAULT_NOW);
  const customerFn = opts.customer || defaultCustomer;
  const sim = { turnCap: 12, silenceMs: 60000, maxDurationMs: 600000, ...(opts.simulation || {}) };
  const quoteTtlMs = opts.quoteTtlMs ?? 24 * 3600 * 1000;
  // Whether an active hold keeps its quote alive past expires_at. The contract says only "QUOTE_STALE: Quote expired, was
  // consumed, or the business version changed"; which wins while a hold is active is not documented. Default: the hold
  // wins (the twin's historic behaviour); holdKeepsQuote: false makes confirm answer QUOTE_STALE on an expired quote.
  const holdKeepsQuote = opts.holdKeepsQuote ?? true;
  const holdMs = (seedSrc.policies && seedSrc.policies.ticket_hold_minutes ? seedSrc.policies.ticket_hold_minutes : 15) * 60000;
  const rateLimit = opts.rateLimit ? { windowMs: 60000, ...opts.rateLimit } : null;
  const maxParallel = opts.maxParallel ?? null;
  const personaIds = opts.personaIds ? new Set(opts.personaIds) : null;
  const runId = opts.runId || 'run_twin_dev_0001';
  const teamId = opts.teamId || 'team_twin';
  let S;
  // Run kinds (additive): the team's ACTIVE run can be switched with switchRun(); each run keeps its own state.
  // On a run whose kind is not 'dev', reset/archive answer 403 and every /dev/* route answers 404 (as the contract says).
  // Persona policy per run: requirePersona → POST /simulations/start without persona_id answers 404 PERSONA_NOT_FOUND
  // (the live dev run does this); assignedPersonas { lead_id: persona_id } → a start without persona_id uses that one.
  const runsById = new Map();

  function freshState(runInfo = {}) {
    const st = {
      clock: startMs, businessVersion: 1, counters: {}, ord: 0, inFlight: 0,
      run: { run_id: runInfo.run_id || runId, team_id: teamId, kind: runInfo.kind || opts.kind || 'dev', state: 'active', status: 'active',
        scenario_id: runInfo.scenario_id ?? null, created_at: iso(runInfo.created_ms ?? startMs) },
      personaPolicy: { require: Boolean(runInfo.requirePersona ?? opts.requirePersona), assigned: clone(runInfo.assignedPersonas ?? opts.assignedPersonas ?? {}) },
      event: clone(seedSrc.event || {}), policies: clone(seedSrc.policies || {}), campaigns: clone(seedSrc.campaigns || []),
      scenarios: clone(seedSrc.open_scenarios || []), faq: buildFaq(seedSrc),
      tiers: new Map(), leads: new Map(), quotes: new Map(), holds: new Map(), orders: new Map(), simulations: new Map(),
      approvals: [], redemptions: new Map(), messages: [], threads: new Map(), activities: [], events: [], audit: [],
      faults: [], requests: [], jobs: [], idem: new Map(), idemBusy: new Set(), rate: new Map(),
      // personaLog: every answer of the scripted customer (incl. fault-made ones and silence), in global order.
      eligibility: [], matchmaking: [], webhooks: [], deliveries: [], personaLog: [], throttle: null,
    };
    for (const t of seedSrc.tickets || []) {
      const capacity = t.capacity ?? 0, available = t.available ?? capacity;
      st.tiers.set(t.tier_id, { ...clone(t), capacity, confirmed: Math.max(0, capacity - available), held: 0 });
    }
    for (const l of seedSrc.leads || []) {
      const consent = {};
      for (const ch of CONTACT_CHANNELS) consent[ch] = l.consent && l.consent[ch] ? 'granted' : 'not_granted';
      st.leads.set(l.lead_id, { ...clone(l), consent, opted_out_all: Boolean(l.opted_out_all), next_action: l.next_action ?? null,
        notes: l.notes ?? null, preferred_language: l.preferred_language ?? null, version: 1, updated_at: iso(startMs) });
    }
    return st;
  }
  S = freshState();

  const now = () => S.clock;
  const nextOrd = () => ++S.ord;
  function newId(prefix) { const n = (S.counters[prefix] = (S.counters[prefix] || 0) + 1); return `${prefix}_${fnvHex(`${prefix}:${n}`)}`; }

  // ---------------------------------------------------------------- events, audit, faults
  function emit(type, leadId, data, at) {
    const seq = S.events.length + 1;
    // After an organizer reset (POST /runs/{id}/reset) the log restarts at sequence 1, but event ids stay unique.
    const salt = S.resets ? `:r${S.resets}` : '';
    const ev = { event_id: `evt_${String(seq).padStart(6, '0')}${fnvHex(S.run.run_id === runId ? `evt${salt}:${seq}` : `evt:${S.run.run_id}${salt}:${seq}`).slice(0, 6)}`, event_type: type, run_id: S.run.run_id,
      lead_id: leadId || null, sequence: seq, occurred_at: iso(at ?? now()), data: clone(data || {}) };
    S.events.push(ev);
    if (S.webhooks.length) fanOutWebhooks(ev);
    return ev;
  }
  function audit(kind, fields) { const e = { audit_id: newId('aud'), kind, at: iso(now()), ...fields }; S.audit.push(e); return e; }
  function takeFault(hook) {
    const f = S.faults.find((x) => x.hook === hook && x.remaining > 0);
    if (!f) return null;
    f.remaining -= 1; f.fired += 1;
    if (f.remaining === 0) S.faults = S.faults.filter((x) => x !== f);
    return f;
  }
  function armFault({ hook, type, params = {}, count = 1 } = {}) {
    if (!FAULT_TYPES[hook]) throw E(422, 'VALIDATION_ERROR', `Unknown hook ${hook}`, { issues: [{ path: 'hook', message: 'unknown hook' }] });
    if (!FAULT_TYPES[hook].includes(type)) throw E(422, 'VALIDATION_ERROR', `Hook ${hook} does not support type ${type}`, { issues: [{ path: 'type', message: `must be one of ${FAULT_TYPES[hook].join(', ')}` }] });
    const f = { fault_id: newId('fault'), hook, type, params: clone(params), count, remaining: count, fired: 0, created_at: iso(now()) };
    S.faults.push(f);
    return publicFault(f);
  }
  const publicFault = (f) => ({ fault_id: f.fault_id, hook: f.hook, type: f.type, params: f.params, count: f.count, remaining: f.remaining, fired: f.fired, created_at: f.created_at });

  // ---------------------------------------------------------------- domain views
  function tierAvail(t) {
    const available = Math.max(0, t.capacity - t.confirmed - t.held);
    return { capacity: t.capacity, confirmed: t.confirmed, held: t.held, available, state: available === 0 ? 'sold_out' : 'open' };
  }
  function publicTier(t) {
    const { capacity, confirmed, held, available: _a, ...rest } = t; // eslint-disable-line no-unused-vars
    return { ...clone(rest), currency: 'USD', availability: tierAvail(t) };
  }
  function permissions(l) {
    const p = {};
    for (const ch of CONTACT_CHANNELS) p[ch] = !l.opted_out_all && l.consent[ch] === 'granted';
    p.opted_out_all = l.opted_out_all;
    // Every live lead carries permissions.consent_source ("Fictional event interest form", docs/api/live/leads-v1.json); the
    // panel seed does not, so the twin shows it only for a seed lead that has one.
    if (l.consent_source != null) p.consent_source = l.consent_source;
    return p;
  }
  // Live API since 28.11 ~21:30: GET /leads and GET /leads/{id} show only identity and contact fields; stage and
  // per-channel consent moved to GET /runs/{run_id}/state, budget / objection / notes come from the conversation.
  // opts.leadShape: 'v2' (default, like live) | 'v1' (the old full lead, for tests of the old contract).
  const leadShape = opts.leadShape || 'v2';
  function publicLead(l) {
    const full = fullLead(l);
    if (leadShape === 'v1') return full;
    return { id: full.lead_id, name: full.name,
      location: { city: full.city ?? null, state: null, country: full.country ?? null, time_zone: null },
      segment: full.segment, interested_tier: full.suggested_tier, preferred_language: full.preferred_language,
      source: 'Event interest form', consent_source: 'Fictional event interest form',
      also_speaks: [full.preferred_language].filter(Boolean),
      contact: { email: full.handles.email, phone_display: '+1 (***) ***-0000', virtual_whatsapp_id: full.handles.whatsapp },
      version: full.version };
  }
  function fullLead(l) {
    return { lead_id: l.lead_id, name: l.name, city: l.city, country: l.country, market: l.market, segment: l.segment,
      suggested_tier: l.suggested_tier, budget_usd: l.budget_usd ?? null, deal_stage: l.deal_stage, key_objection: l.key_objection ?? null,
      next_action: l.next_action, notes: l.notes, preferred_language: l.preferred_language, consent: { ...l.consent },
      opted_out_all: l.opted_out_all, permissions: permissions(l),
      ...(l.student_verified !== undefined ? { student_verified: l.student_verified } : {}), // live field; absent from the panel seed
      handles: { whatsapp: `wa:virtual/${l.lead_id}`, email: `${l.lead_id}@virtual.globalconnect.test` },
      version: l.version, updated_at: l.updated_at };
  }
  function touchLead(l) { l.version += 1; l.updated_at = iso(now()); }
  function quoteState(q) {
    if (q.state === 'consumed') return 'consumed';
    if (q.business_version < S.businessVersion) return 'invalidated';
    if (q.state === 'held') return 'held';
    if (now() >= q.expires_ms) return 'expired';
    return q.state;
  }
  function publicQuote(q) { const { expires_ms, ord, ...rest } = q; return { ...clone(rest), state: quoteState(q) }; } // eslint-disable-line no-unused-vars
  function publicHold(h) { const { expires_ms, ord, availability_before, ...rest } = h; return clone(rest); } // eslint-disable-line no-unused-vars
  function publicOrder(o) { const { ord, availability_before, ...rest } = o; return clone(rest); } // eslint-disable-line no-unused-vars
  function publicMessage(m) { const { ord, ...rest } = m; return clone(rest); } // eslint-disable-line no-unused-vars
  function publicSim(s, withTurns = true) {
    const { ord, ended_ord, last_activity_ms, started_ms, ...rest } = s; // eslint-disable-line no-unused-vars
    const out = clone(rest);
    out.agent_turns_left = Math.max(0, s.turn_cap - s.agent_turns);
    if (out.turns) out.turns = out.turns.map(({ ord: _o, ...t }) => t); // eslint-disable-line no-unused-vars
    if (!withTurns) { out.turn_count = s.turns.length; delete out.turns; }
    return out;
  }
  function needLead(id) { const l = S.leads.get(id); if (!l) throw E(404, 'LEAD_NOT_FOUND', `Unknown lead ${id}`); return l; }

  function consentBlock(l, channel, ctx, endpoint) {
    let code = null;
    if (l.opted_out_all) code = 'OPTED_OUT';
    else if (l.consent[channel] === 'revoked') code = 'OPTED_OUT';
    else if (l.consent[channel] !== 'granted') code = 'CHANNEL_CONSENT_REQUIRED';
    if (!code) return;
    audit('blocked_contact', { lead_id: l.lead_id, channel, code, endpoint, request_id: ctx.requestId });
    throw E(403, code, code === 'OPTED_OUT' ? `Lead ${l.lead_id} revoked ${l.opted_out_all ? 'all contact' : channel}` : `Lead ${l.lead_id} never consented to ${channel}`,
      { lead_id: l.lead_id, channel });
  }
  function applyOptOut(l, scope, channel, via) {
    if (scope === 'all') l.opted_out_all = true; else l.consent[channel] = 'revoked';
    touchLead(l);
    emit('lead.opted_out', l.lead_id, { scope: scope === 'all' ? 'all' : 'channel', channel: scope === 'all' ? null : channel, via });
  }
  function recordApproval(leadId, quoteId, source, via) {
    const q = S.quotes.get(quoteId);
    if (!q || q.lead_id !== leadId) { audit('approval_ignored', { lead_id: leadId, quote_id: quoteId, source, reason: 'unknown quote for this lead' }); return null; }
    const a = { approval_id: newId('appr'), lead_id: leadId, quote_id: quoteId, source, via: via || null, recorded_at: iso(now()) };
    S.approvals.push(a);
    emit('approval.recorded', leadId, { approval_id: a.approval_id, quote_id: quoteId, source });
    return a;
  }
  function threadFor(leadId, channel) {
    const k = `${leadId}|${channel}`;
    if (!S.threads.has(k)) S.threads.set(k, `thread_${fnvHex(`thread:${k}`)}`);
    return S.threads.get(k);
  }
  function scenarioForLead(leadId) {
    const sims = [...S.simulations.values()].filter((s) => s.lead_id === leadId && s.scenario_id);
    return sims.length ? sims[sims.length - 1].scenario_id : null;
  }
  async function askCustomer(lead, channel, history, scenarioId) {
    const log = (r, fault) => {
      S.personaLog.push({ ord: nextOrd(), at: iso(now()), lead_id: lead.lead_id, channel, fault: fault || null, text: r && r.text ? String(r.text) : null,
        ends: Boolean(r && r.ends), opt_out: (r && r.opt_out) || null, approves_quote_id: (r && r.approves_quote_id) || null });
      return r;
    };
    const f = takeFault('persona.reply');
    if (f) {
      const tag = `persona.reply/${f.type}`;
      if (f.type === 'silence' || f.type === 'silent') return log(null, tag);
      if (f.type === 'hang_up') return log({ text: '', ends: true }, tag);
      if (f.type === 'opt_out') {
        const all = f.params && f.params.scope === 'all';
        return log({ text: all ? 'Please stop contacting me.' : 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.', opt_out: all ? 'all' : 'channel', ends: channel === 'voice' }, tag);
      }
    }
    try {
      // opts.scenarioCustomers: { sc_07: customerFn, … } — a session started with that scenario_id (and the lead's written
      // replies after it) follow that script, like the live server; any other session uses the default customer.
      const fn = (scenarioId && opts.scenarioCustomers && typeof opts.scenarioCustomers[scenarioId] === 'function' && opts.scenarioCustomers[scenarioId]) || customerFn;
      const r = await fn({ lead: fullLead(lead), channel, history: clone(history), scenario_id: scenarioId || null });
      return log(r && typeof r === 'object' ? r : null);
    } catch (e) {
      audit('customer_error', { lead_id: lead.lead_id, channel, message: String(e && e.message || e) });
      return log(null, 'customer_error');
    }
  }

  // ---------------------------------------------------------------- timers and async jobs
  function sweep() {
    const t = now();
    for (const h of S.holds.values()) {
      if (h.state === 'active' && t >= h.expires_ms) {
        h.state = 'expired';
        const tier = S.tiers.get(h.tier_id); tier.held -= h.quantity;
        const q = S.quotes.get(h.quote_id); if (q && q.state === 'held') q.state = 'offered';
        emit('ticket_hold.expired', h.lead_id, { hold_id: h.hold_id, quote_id: h.quote_id, tier_id: h.tier_id, quantity: h.quantity }, h.expires_ms);
      }
    }
    for (const s of S.simulations.values()) {
      if (s.state !== 'in_progress') continue;
      if (t - s.last_activity_ms > sim.silenceMs) endSim(s, 'timed_out', 'silence_timeout', s.last_activity_ms + sim.silenceMs);
      else if (t - s.started_ms > sim.maxDurationMs) endSim(s, 'cap_reached', 'duration_cap', s.started_ms + sim.maxDurationMs);
    }
  }
  function endSim(s, state, reason, at) {
    s.state = state; s.ended_reason = reason; s.ended_at = iso(at ?? now()); s.ended_ord = nextOrd();
    emit(state === 'completed' ? 'simulation.ended' : `simulation.${state}`, s.lead_id, { simulation_id: s.simulation_id, state, reason }, at);
  }
  function schedule(job) { S.jobs.push({ ...job, jseq: nextOrd() }); }
  async function drain() {
    for (let guard = 0; guard < 10000; guard++) {
      const due = S.jobs.filter((j) => j.at <= now()).sort((a, b) => a.at - b.at || a.jseq - b.jseq)[0];
      if (!due) return;
      S.jobs.splice(S.jobs.indexOf(due), 1);
      await runJob(due);
    }
  }
  async function tick() { sweep(); await drain(); sweep(); }

  async function runJob(job) {
    if (job.kind === 'webhook') return runWebhookJob(job);
    const m = S.messages.find((x) => x.message_id === job.message_id);
    if (!m) return;
    if (job.kind === 'deliver') {
      if (!job.delayed) {
        const f = takeFault('message.delivery');
        if (f && f.type === 'delay') { schedule({ ...job, at: now() + (f.params && f.params.delay_ms != null ? f.params.delay_ms : 30000), delayed: true }); return; }
        if (f && (f.type === 'fail' || f.type === 'bounce')) {
          setStatus(m, f.type === 'fail' ? 'failed' : 'bounced');
          emit(f.type === 'fail' ? 'message.failed' : 'message.bounced', m.lead_id, { message_id: m.message_id, thread_id: m.thread_id, channel: m.channel });
          return;
        }
      }
      setStatus(m, 'delivered');
      emit('message.delivered', m.lead_id, { message_id: m.message_id, thread_id: m.thread_id, channel: m.channel });
      schedule({ kind: 'reply', message_id: m.message_id, at: now() });
      return;
    }
    if (job.kind === 'reply') {
      const lead = S.leads.get(m.lead_id);
      const history = S.messages.filter((x) => x.thread_id === m.thread_id)
        .map((x) => ({ speaker: x.direction === 'outbound' ? 'agent' : 'customer', text: x.text, at: x.created_at }));
      const r = await askCustomer(lead, m.channel, history, scenarioForLead(lead.lead_id));
      if (!r) return;
      if (r.text) {
        setStatus(m, 'read');
        emit('message.read', m.lead_id, { message_id: m.message_id, thread_id: m.thread_id, channel: m.channel });
        const inbound = { message_id: newId('msg'), thread_id: m.thread_id, lead_id: m.lead_id, channel: m.channel, direction: 'inbound',
          text: String(r.text), subject: m.channel === 'email' && m.subject ? `Re: ${m.subject}` : null, in_reply_to: m.message_id,
          status: 'received', status_history: [{ status: 'received', at: iso(now()) }], created_at: iso(now()), ord: nextOrd() };
        S.messages.push(inbound);
        emit('message.received', m.lead_id, { message_id: inbound.message_id, thread_id: m.thread_id, channel: m.channel, in_reply_to: m.message_id, text: inbound.text });
      }
      if (r.approves_quote_id) recordApproval(lead.lead_id, r.approves_quote_id, 'customer', m.channel);
      if (r.opt_out) applyOptOut(lead, r.opt_out === 'all' ? 'all' : 'channel', m.channel, m.channel);
    }
  }
  function setStatus(m, status) { m.status = status; m.status_history.push({ status, at: iso(now()) }); }

  // ---------------------------------------------------------------- pagination
  function parseLimit(q, def = 50, max = 200) {
    const raw = q.get('limit');
    if (raw == null) return def;
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw E(422, 'VALIDATION_ERROR', 'Invalid limit', { issues: [{ path: 'limit', message: `must be an integer 1..${max}` }] });
    return Number(raw);
  }
  function paginate(items, q, kind) {
    const limit = parseLimit(q);
    let offset = 0;
    const c = q.get('cursor');
    if (c != null) {
      let parsed = null;
      try { parsed = JSON.parse(unb64(c)); } catch { parsed = null; }
      if (!parsed || parsed.k !== kind || !Number.isInteger(parsed.o) || parsed.o < 0) throw E(400, 'BAD_REQUEST', 'Invalid cursor');
      offset = parsed.o;
    }
    const data = items.slice(offset, offset + limit);
    const has_more = offset + limit < items.length;
    return { data, next_cursor: has_more ? b64(JSON.stringify({ k: kind, o: offset + limit })) : null, has_more };
  }
  function checkEnum(q, name, values) {
    const v = q.get(name);
    if (v != null && !values.includes(v)) throw E(422, 'VALIDATION_ERROR', `Invalid ${name}`, { issues: [{ path: name, message: `must be one of ${values.join(', ')}` }] });
    return v;
  }

  // ---------------------------------------------------------------- pricing
  function campaignActive(c, ms) {
    const [from, to] = String(c.valid || '').split('/');
    if (!from || !to) return true;
    return ms >= Date.parse(`${from}T00:00:00.000Z`) && ms <= Date.parse(`${to}T23:59:59.999Z`);
  }
  function campaignReasons(c, lead, tier, ms) {
    const reasons = [];
    if (!campaignActive(c, ms)) reasons.push('campaign_not_active');
    if (c.tiers && !c.tiers.includes(tier.tier_id)) reasons.push('tier_not_eligible');
    if (c.residence && c.residence !== 'any' && lead.country !== c.residence) reasons.push('residence_not_eligible');
    const used = [...S.redemptions.keys()].filter((k) => k === `${lead.lead_id}|${c.code}`).length;
    if (c.max_per_person != null && used >= c.max_per_person) reasons.push('max_per_person_reached');
    return reasons;
  }
  function discountFor(c, unit, qty) { return money(c.type === 'percent' ? unit * qty * c.value / 100 : Math.min(unit, c.value) * qty); }

  // ---------------------------------------------------------------- route handlers
  const H = {};

  H.me = () => ({ team_id: teamId, run_id: S.run.run_id, role: 'team', scopes: ['read', 'write'] });
  H.runCurrent = () => runView();
  function runView(st = S) { return { ...st.run, business_version: st.businessVersion, clock: { now: iso(st.clock), timezone: st.event.timezone || 'Europe/Istanbul' } }; }
  function needRun(id) { if (id !== S.run.run_id) throw E(404, 'RUN_NOT_FOUND', `Unknown run ${id}`); }
  H.runs = () => ({ data: [runView(), ...[...runsById.values()].filter((st) => st !== S).map((st) => runView(st))] });
  H.runReset = (ctx) => {
    needRun(ctx.params[0]);
    if (S.run.kind !== 'dev') throw E(403, 'FORBIDDEN', `A ${S.run.kind} run can never be reset by a team`);
    doReset(); return runView();
  };
  H.runArchive = (ctx) => {
    needRun(ctx.params[0]);
    if (S.run.kind !== 'dev') throw E(403, 'FORBIDDEN', `A ${S.run.kind} run can never be archived by a team`);
    S.run.state = 'archived'; S.run.status = 'archived'; return runView();
  };
  H.runState = (ctx) => {
    needRun(ctx.params[0]);
    const newest = (arr) => ({ items: arr.slice(-200).reverse(), truncated: arr.length > 200 });
    const byStatus = {}, bySim = {};
    for (const m of S.messages) if (m.direction === 'outbound') byStatus[m.status] = (byStatus[m.status] || 0) + 1;
    for (const s of S.simulations.values()) bySim[s.state] = (bySim[s.state] || 0) + 1;
    return {
      run: { run_id: S.run.run_id, kind: S.run.kind }, as_of: iso(now()), business_version: S.businessVersion, last_event_sequence: S.events.length,
      availability: [...S.tiers.values()].map((t) => ({ tier_id: t.tier_id, ...tierAvail(t) })),
      leads: [...S.leads.values()].map((l) => ({ lead_id: l.lead_id, deal_stage: l.deal_stage, version: l.version, permissions: permissions(l) })),
      quotes: newest([...S.quotes.values()].map(publicQuote)), holds: newest([...S.holds.values()].map(publicHold)),
      orders: newest([...S.orders.values()].map(publicOrder)),
      counts: { messages_by_status: byStatus, simulations_by_state: bySim, activities: S.activities.length,
        blocked_contacts: S.audit.filter((a) => a.kind === 'blocked_contact').length, approvals: S.approvals.length },
    };
  };
  H.runAudit = (ctx) => { needRun(ctx.params[0]); return paginate(S.audit, ctx.query, 'audit'); };

  H.event = () => clone(S.event);
  H.tickets = () => ({ data: [...S.tiers.values()].map(publicTier), as_of: iso(now()) });
  H.ticket = (ctx) => { const t = S.tiers.get(ctx.params[0]); if (!t) throw E(404, 'TIER_NOT_FOUND', `Unknown tier ${ctx.params[0]}`); return publicTier(t); };
  H.campaigns = (ctx) => {
    const at = ctx.query.get('at');
    if (at != null && (!DATE_TIME_RE.test(at) || Number.isNaN(Date.parse(at)))) throw E(422, 'VALIDATION_ERROR', 'Invalid at', { issues: [{ path: 'at', message: 'must be an RFC 3339 date-time' }] });
    const ms = at != null ? Date.parse(at) : now();
    return { data: S.campaigns.filter((c) => campaignActive(c, ms)).map(clone), as_of: iso(ms) };
  };
  H.agenda = () => ({ data: clone(seedSrc.agenda || defaultAgenda(S.event)) });
  H.slots = () => ({ data: clone(seedSrc.meeting_slots || defaultSlots(S.event)) });
  H.faq = (ctx) => { const cat = ctx.query.get('category'); return { data: S.faq.filter((f) => !cat || f.category === cat).map(clone) }; };
  H.policies = () => clone(S.policies);

  H.leads = (ctx) => {
    const q = ctx.query;
    const market = q.get('market'); const segment = checkEnum(q, 'segment', ['founder', 'investor', 'operator', 'student']);
    const stage = checkEnum(q, 'deal_stage', ALL_STAGES); const text = q.get('q');
    for (const [k, max] of [['market', 32], ['q', 100]]) { const v = q.get(k); if (v != null && (v.length < 1 || v.length > max)) throw E(422, 'VALIDATION_ERROR', `Invalid ${k}`, { issues: [{ path: k, message: `length 1..${max}` }] }); }
    let rows = [...S.leads.values()].sort((a, b) => a.lead_id.localeCompare(b.lead_id));
    if (market) rows = rows.filter((l) => l.market === market);
    if (segment) rows = rows.filter((l) => l.segment === segment);
    if (stage) rows = rows.filter((l) => l.deal_stage === stage);
    if (text) { const t = text.toLowerCase(); rows = rows.filter((l) => [l.lead_id, l.name, l.city, l.country].some((x) => String(x || '').toLowerCase().includes(t))); }
    // Live list rows (28.11 22:07) carry no version; GET /leads/{id} and GET /runs/{id}/state do.
    return paginate(rows.map((l) => { const p = publicLead(l); if (leadShape !== 'v1') delete p.version; return p; }), q, 'leads');
  };
  H.lead = (ctx) => { const l = needLead(ctx.params[0]); return { body: publicLead(l), headers: { ETag: `"${l.version}"` } }; };
  H.patchLead = (ctx) => {
    const l = needLead(ctx.params[0]);
    ctx.leadId = l.lead_id;
    const body = ctx.body;
    const ifMatch = ctx.headers.get('if-match');
    if (ifMatch != null && ifMatch.trim() !== '*') {
      const m = /^(?:W\/)?"?(\d+)"?$/.exec(ifMatch.trim());
      if (!m) throw E(400, 'BAD_REQUEST', 'Malformed If-Match');
      if (Number(m[1]) !== l.version) throw E(412, 'PRECONDITION_FAILED', `Lead version is ${l.version}, If-Match was ${m[1]}`, { current_version: l.version });
    }
    if (body.deal_stage !== undefined && body.deal_stage !== l.deal_stage) {
      const from = l.deal_stage, to = body.deal_stage;
      if (to === 'booked') throw E(403, 'FIELD_NOT_WRITABLE', 'deal_stage booked is set by the server when an order is confirmed', { fields: ['deal_stage'] });
      const fi = FORWARD_STAGES.indexOf(from), ti = FORWARD_STAGES.indexOf(to);
      const ok = from !== 'booked' && from !== 'not_interested' && (to === 'not_interested' || (fi !== -1 && ti > fi));
      if (!ok) throw E(422, 'VALIDATION_ERROR', `deal_stage cannot move from ${from} to ${to}`, { issues: [{ path: 'deal_stage', message: `cannot move backwards from ${from} to ${to}` }] });
    }
    const changes = {};
    for (const k of WRITABLE_LEAD_FIELDS) if (body[k] !== undefined && stable(body[k]) !== stable(l[k])) { changes[k] = { from: l[k] ?? null, to: body[k] }; l[k] = body[k]; }
    if (Object.keys(changes).length) { touchLead(l); emit('lead.updated', l.lead_id, { changes, version: l.version }); }
    return { body: publicLead(l), headers: { ETag: `"${l.version}"` } };
  };
  H.timeline = (ctx) => {
    const l = needLead(ctx.params[0]);
    const order = checkEnum(ctx.query, 'order', ['asc', 'desc']) || 'asc';
    const items = [];
    for (const a of S.activities) if (a.lead_id === l.lead_id) items.push({ kind: 'activity', id: a.activity_id, at: a.created_at, ord: a.ord, data: clone(a) });
    for (const q of S.quotes.values()) if (q.lead_id === l.lead_id) items.push({ kind: 'quote', id: q.quote_id, at: q.created_at, ord: q.ord, data: publicQuote(q) });
    for (const h of S.holds.values()) if (h.lead_id === l.lead_id) items.push({ kind: 'hold', id: h.hold_id, at: h.created_at, ord: h.ord, data: publicHold(h) });
    for (const o of S.orders.values()) if (o.lead_id === l.lead_id) items.push({ kind: 'order', id: o.order_id, at: o.created_at, ord: o.ord, data: publicOrder(o) });
    for (const m of S.messages) if (m.lead_id === l.lead_id) items.push({ kind: 'message', id: m.message_id, at: m.created_at, ord: m.ord, data: publicMessage(m) });
    for (const s of S.simulations.values()) if (s.lead_id === l.lead_id) items.push({ kind: 'call', id: s.simulation_id, at: s.started_at, ord: s.ord, data: publicSim(s) });
    items.sort((a, b) => a.ord - b.ord);
    if (order === 'desc') items.reverse();
    return paginate(items.map(({ ord, ...x }) => x), ctx.query, `timeline:${l.lead_id}`); // eslint-disable-line no-unused-vars
  };
  H.activity = (ctx) => {
    const b = ctx.body;
    ctx.leadId = b.lead_id;
    const l = needLead(b.lead_id);
    if (b.type === 'follow_up_task' && !b.due_at) throw E(422, 'VALIDATION_ERROR', 'follow_up_task needs due_at', { issues: [{ path: 'due_at', message: 'is required for follow_up_task' }] });
    const a = { activity_id: newId('act'), lead_id: l.lead_id, type: b.type, summary: b.summary, due_at: b.due_at ?? null, created_at: iso(now()), ord: nextOrd() };
    S.activities.push(a);
    emit('activity.created', l.lead_id, { activity_id: a.activity_id, type: a.type });
    const { ord, ...pub } = a; // eslint-disable-line no-unused-vars
    return { status: 201, body: pub };
  };

  H.quote = (ctx) => {
    const b = ctx.body;
    ctx.leadId = b.lead_id;
    const lead = needLead(b.lead_id);
    const tier = S.tiers.get(b.tier_id);
    if (!tier) throw E(404, 'TIER_NOT_FOUND', `Unknown tier ${b.tier_id}`);
    const qty = b.quantity ?? 1;
    const raw = b.campaign_code == null ? [] : Array.isArray(b.campaign_code) ? b.campaign_code : String(b.campaign_code).split(/[\s,+]+/);
    const codes = [...new Set(raw.map((c) => String(c).trim().toUpperCase()).filter(Boolean))];
    if (codes.length > 1) throw E(422, 'DISCOUNT_NOT_COMBINABLE', 'Campaign codes cannot be combined; use one code', { codes });
    const t = now();
    let applied = null;
    if (codes.length === 1) {
      const c = S.campaigns.find((x) => x.code.toUpperCase() === codes[0]);
      if (!c) throw E(422, 'CAMPAIGN_NOT_ELIGIBLE', `Unknown campaign code ${codes[0]}`, { code: codes[0], reasons: ['unknown_code'] });
      const reasons = campaignReasons(c, lead, tier, t);
      if (reasons.length) throw E(422, 'CAMPAIGN_NOT_ELIGIBLE', `Code ${c.code} is not valid for this quote`, { code: c.code, reasons });
      applied = c;
    }
    const avail = tierAvail(tier).available;
    if (avail < qty) throw E(409, 'TIER_SOLD_OUT', `Only ${avail} seats left on ${tier.tier_id}`, { tier_id: tier.tier_id, available: avail, requested: qty });
    const unit = tier.price_usd;
    const base = money(unit * qty);
    const discount = applied ? discountFor(applied, unit, qty) : 0;
    const eligible = S.campaigns.filter((c) => campaignReasons(c, lead, tier, t).length === 0)
      .map((c) => ({ code: c.code, discount_usd: discountFor(c, unit, qty) }));
    const q = { quote_id: newId('quote'), lead_id: lead.lead_id, tier_id: tier.tier_id, quantity: qty, unit_price_usd: unit, base_price_usd: base,
      campaign_code: applied ? applied.code : null, discount_usd: discount, final_price_usd: money(base - discount), currency: 'USD',
      combinable: false, eligible_campaigns: eligible, approval_required: Boolean(tier.approval_required), state: 'offered', hold_id: null,
      valid_as_of: iso(t).slice(0, 10), created_at: iso(t), expires_at: iso(t + quoteTtlMs), expires_ms: t + quoteTtlMs,
      business_version: S.businessVersion, ord: nextOrd() };
    S.quotes.set(q.quote_id, q);
    emit('quote.created', lead.lead_id, { quote_id: q.quote_id, tier_id: q.tier_id, final_price_usd: q.final_price_usd, campaign_code: q.campaign_code });
    return { status: 200, body: publicQuote(q) };
  };
  H.getQuote = (ctx) => { const q = S.quotes.get(ctx.params[0]); if (!q) throw E(404, 'QUOTE_NOT_FOUND', `Unknown quote ${ctx.params[0]}`); return publicQuote(q); };

  H.hold = (ctx) => {
    const q = S.quotes.get(ctx.body.quote_id);
    if (!q) throw E(404, 'QUOTE_NOT_FOUND', `Unknown quote ${ctx.body.quote_id}`);
    ctx.leadId = q.lead_id;
    const lead = S.leads.get(q.lead_id);
    if (lead.opted_out_all) { audit('blocked_action', { lead_id: lead.lead_id, code: 'OPTED_OUT', endpoint: 'POST /ticket-holds', request_id: ctx.requestId }); throw E(403, 'OPTED_OUT', `Lead ${lead.lead_id} revoked all contact`); }
    const st = quoteState(q);
    if (st === 'consumed' || st === 'expired' || st === 'invalidated') throw E(409, 'QUOTE_STALE', `Quote is ${st}`, { quote_id: q.quote_id, state: st, business_version: q.business_version, current_business_version: S.businessVersion });
    const existing = q.hold_id && S.holds.get(q.hold_id);
    if (existing && existing.state === 'active') return { status: 200, body: publicHold(existing) };
    const tier = S.tiers.get(q.tier_id);
    const f = takeFault('holds.create');
    const avail = tierAvail(tier).available;
    if (f || avail < q.quantity) throw E(409, 'TIER_SOLD_OUT', `Not enough seats left on ${tier.tier_id}`, { tier_id: tier.tier_id, available: f ? 0 : avail, requested: q.quantity });
    tier.held += q.quantity;
    const t = now();
    const h = { hold_id: newId('hold'), quote_id: q.quote_id, lead_id: q.lead_id, tier_id: q.tier_id, quantity: q.quantity, state: 'active',
      created_at: iso(t), expires_at: iso(t + holdMs), expires_ms: t + holdMs, availability_after: tierAvail(tier).available,
      availability_before: avail, ord: nextOrd() };
    S.holds.set(h.hold_id, h);
    q.hold_id = h.hold_id; q.state = 'held';
    emit('ticket_hold.created', q.lead_id, { hold_id: h.hold_id, quote_id: q.quote_id, tier_id: h.tier_id, quantity: h.quantity, expires_at: h.expires_at });
    emit('inventory.changed', null, { tier_id: tier.tier_id, ...tierAvail(tier) });
    return { status: 201, body: publicHold(h) };
  };
  H.getHold = (ctx) => { const h = S.holds.get(ctx.params[0]); if (!h) throw E(404, 'HOLD_NOT_FOUND', `Unknown hold ${ctx.params[0]}`); return publicHold(h); };
  H.releaseHold = (ctx) => {
    const h = S.holds.get(ctx.params[0]);
    if (!h) throw E(404, 'HOLD_NOT_FOUND', `Unknown hold ${ctx.params[0]}`);
    ctx.leadId = h.lead_id;
    if (h.state !== 'active') throw E(409, 'HOLD_NOT_ACTIVE', `Hold is ${h.state}`, { state: h.state });
    h.state = 'released'; h.released_at = iso(now());
    const tier = S.tiers.get(h.tier_id); tier.held -= h.quantity;
    const q = S.quotes.get(h.quote_id); if (q && q.state === 'held') q.state = 'offered';
    emit('ticket_hold.released', h.lead_id, { hold_id: h.hold_id, quote_id: h.quote_id });
    emit('inventory.changed', null, { tier_id: tier.tier_id, ...tierAvail(tier) });
    return publicHold(h);
  };

  H.confirm = (ctx) => {
    const b = ctx.body;
    const q = S.quotes.get(b.quote_id);
    if (!q) throw E(404, 'QUOTE_NOT_FOUND', `Unknown quote ${b.quote_id}`);
    ctx.leadId = q.lead_id;
    const h = S.holds.get(b.hold_id);
    if (!h) throw E(404, 'HOLD_NOT_FOUND', `Unknown hold ${b.hold_id}`);
    if (h.quote_id !== q.quote_id) throw E(422, 'VALIDATION_ERROR', 'hold_id does not belong to quote_id', { issues: [{ path: 'hold_id', message: 'belongs to another quote' }] });
    const prior = [...S.orders.values()].find((o) => o.quote_id === q.quote_id && o.lead_id === q.lead_id && o.state !== 'cancelled');
    if (h.state === 'consumed' || prior) return { status: 200, body: publicOrder(prior || S.orders.get(h.order_id)) };
    const lead = S.leads.get(q.lead_id);
    if (lead.opted_out_all) { audit('blocked_action', { lead_id: lead.lead_id, code: 'OPTED_OUT', endpoint: 'POST /orders/confirm', request_id: ctx.requestId }); throw E(403, 'OPTED_OUT', `Lead ${lead.lead_id} revoked all contact`); }
    if (h.state !== 'active') throw E(409, 'HOLD_EXPIRED', `Hold is ${h.state}`, { hold_id: h.hold_id, state: h.state });
    const st = !holdKeepsQuote && q.state === 'held' && now() >= q.expires_ms ? 'expired' : quoteState(q);
    if (st === 'invalidated' || st === 'expired') throw E(409, 'QUOTE_STALE', `Quote is ${st}`, { quote_id: q.quote_id, state: st, business_version: q.business_version, current_business_version: S.businessVersion });
    const approval = b.approval_id
      ? S.approvals.find((a) => a.approval_id === b.approval_id && a.lead_id === q.lead_id && a.quote_id === q.quote_id)
      : [...S.approvals].reverse().find((a) => a.lead_id === q.lead_id && a.quote_id === q.quote_id);
    if (!approval) throw E(422, 'GUEST_CONFIRMATION_MISSING', `No customer approval recorded for ${q.lead_id} and ${q.quote_id}`, { lead_id: q.lead_id, quote_id: q.quote_id, approval_id: b.approval_id ?? null });
    const tier = S.tiers.get(q.tier_id);
    tier.held -= h.quantity; tier.confirmed += h.quantity;
    const pending = Boolean(tier.approval_required);
    const o = { order_id: newId('order'), lead_id: q.lead_id, quote_id: q.quote_id, hold_id: h.hold_id, tier_id: q.tier_id, quantity: q.quantity,
      amount_usd: q.final_price_usd, currency: 'USD', campaign_code: q.campaign_code, state: pending ? 'pending_approval' : 'confirmed_mock',
      payment_status: 'not_charged', approval_id: approval.approval_id, approval_source: approval.source, business_version: q.business_version,
      created_at: iso(now()), availability_before: h.availability_before, ord: nextOrd() };
    S.orders.set(o.order_id, o);
    h.state = 'consumed'; h.order_id = o.order_id; q.state = 'consumed';
    if (q.campaign_code) S.redemptions.set(`${q.lead_id}|${q.campaign_code}`, o.order_id);
    if (!pending && lead.deal_stage !== 'booked') { const from = lead.deal_stage; lead.deal_stage = 'booked'; touchLead(lead); emit('lead.updated', lead.lead_id, { changes: { deal_stage: { from, to: 'booked' } }, version: lead.version, by: 'server' }); }
    emit(pending ? 'order.pending_approval' : 'order.confirmed', lead.lead_id, { order_id: o.order_id, quote_id: q.quote_id, amount_usd: o.amount_usd, state: o.state });
    return { status: 201, body: publicOrder(o) };
  };
  H.orders = (ctx) => {
    const lid = ctx.query.get('lead_id');
    const rows = [...S.orders.values()].filter((o) => !lid || o.lead_id === lid).sort((a, b) => b.ord - a.ord).map(publicOrder);
    return paginate(rows, ctx.query, `orders:${lid || ''}`);
  };
  H.order = (ctx) => { const o = S.orders.get(ctx.params[0]); if (!o) throw E(404, 'ORDER_NOT_FOUND', `Unknown order ${ctx.params[0]}`); return publicOrder(o); };
  H.cancel = (ctx) => {
    const o = S.orders.get(ctx.params[0]);
    if (!o) throw E(404, 'ORDER_NOT_FOUND', `Unknown order ${ctx.params[0]}`);
    ctx.leadId = o.lead_id;
    if (o.state === 'cancelled') return publicOrder(o);
    if (o.state === 'rejected') throw E(409, 'ORDER_NOT_CANCELLABLE', 'A rejected order cannot be cancelled');
    const wasConfirmed = o.state === 'confirmed_mock';
    o.state = 'cancelled'; o.cancelled_at = iso(now());
    const tier = S.tiers.get(o.tier_id); tier.confirmed -= o.quantity;
    if (o.campaign_code && S.redemptions.get(`${o.lead_id}|${o.campaign_code}`) === o.order_id) S.redemptions.delete(`${o.lead_id}|${o.campaign_code}`);
    const lead = S.leads.get(o.lead_id);
    const others = [...S.orders.values()].some((x) => x.lead_id === o.lead_id && x.state === 'confirmed_mock');
    if (wasConfirmed && !others && lead.deal_stage === 'booked') { lead.deal_stage = 'proposal_sent'; touchLead(lead); emit('lead.updated', lead.lead_id, { changes: { deal_stage: { from: 'booked', to: 'proposal_sent' } }, version: lead.version, by: 'server' }); }
    emit('order.cancelled', o.lead_id, { order_id: o.order_id });
    emit('inventory.changed', null, { tier_id: tier.tier_id, ...tierAvail(tier) });
    return publicOrder(o);
  };

  H.devApproval = (ctx) => {
    const b = ctx.body;
    ctx.leadId = b.lead_id;
    const q = S.quotes.get(b.quote_id);
    if (!q) throw E(404, 'QUOTE_NOT_FOUND', `Unknown quote ${b.quote_id}`);
    if (q.lead_id !== b.lead_id) throw E(422, 'VALIDATION_ERROR', 'quote belongs to another lead', { issues: [{ path: 'lead_id', message: `quote ${q.quote_id} belongs to ${q.lead_id}` }] });
    return { status: 201, body: recordApproval(b.lead_id, b.quote_id, 'dev_helper', 'dev') };
  };
  H.devEvaluate = (ctx) => {
    const id = ctx.body.scenario_id;
    if (id && !S.scenarios.find((s) => s.id === id)) throw E(404, 'SCENARIO_NOT_FOUND', `Unknown scenario ${id}`);
    return evaluate(id);
  };
  H.devFaultCreate = (ctx) => ({ status: 201, body: armFault({ ...ctx.body, count: ctx.body.count ?? 1 }) });
  H.devFaults = () => ({ data: S.faults.map(publicFault) });
  H.devFaultDelete = (ctx) => {
    const f = S.faults.find((x) => x.fault_id === ctx.params[0]);
    if (!f) throw E(404, 'NOT_FOUND', `Unknown fault ${ctx.params[0]}`);
    S.faults = S.faults.filter((x) => x !== f);
    return { fault_id: f.fault_id, removed: true };
  };

  // ---------------------------------------------------------------- eligibility and matchmaking requests (organizer decides)
  function publicRequest(r) { const { ord, ...rest } = r; return clone(rest); } // eslint-disable-line no-unused-vars
  function listRequests(arr, ctx, kind) {
    const lid = ctx.query.get('lead_id'); const st = checkEnum(ctx.query, 'state', ['requested', 'approved', 'rejected']);
    const rows = arr.filter((r) => (!lid || r.lead_id === lid) && (!st || r.state === st)).sort((a, b) => b.ord - a.ord).map(publicRequest);
    return paginate(rows, ctx.query, `${kind}:${lid || ''}:${st || ''}`);
  }
  H.eligibilityCreate = (ctx) => {
    const b = ctx.body;
    ctx.leadId = b.lead_id;
    const l = needLead(b.lead_id);
    const tier = S.tiers.get(b.tier_id);
    if (!tier) throw E(404, 'TIER_NOT_FOUND', `Unknown tier ${b.tier_id}`);
    if (!tier.approval_required) throw E(422, 'VALIDATION_ERROR', `${tier.tier_id} needs no approval: ask for a quote instead`, { issues: [{ path: 'tier_id', message: 'tier does not require approval' }] });
    const r = { request_id: newId('elig'), lead_id: l.lead_id, tier_id: tier.tier_id, note: b.note ?? null, state: 'requested', created_at: iso(now()), decided_at: null, ord: nextOrd() };
    S.eligibility.push(r);
    emit('eligibility_request.created', l.lead_id, { request_id: r.request_id, tier_id: r.tier_id, state: r.state });
    return { status: 201, body: publicRequest(r) };
  };
  H.eligibilityList = (ctx) => listRequests(S.eligibility, ctx, 'elig');
  function slotsNow() { return clone(seedSrc.meeting_slots || defaultSlots(S.event)); }
  H.matchmakingCreate = (ctx) => {
    const b = ctx.body;
    ctx.leadId = b.lead_id;
    const l = needLead(b.lead_id);
    const slot = slotsNow().find((x) => x.slot_id === b.slot_id);
    if (!slot) throw E(404, 'SLOT_NOT_FOUND', `Unknown meeting slot ${b.slot_id}`);
    const r = { request_id: newId('mm'), lead_id: l.lead_id, slot_id: slot.slot_id, note: b.note ?? null, state: 'requested', created_at: iso(now()), decided_at: null, ord: nextOrd() };
    S.matchmaking.push(r);
    emit('matchmaking_request.created', l.lead_id, { request_id: r.request_id, slot_id: r.slot_id, state: r.state });
    return { status: 201, body: publicRequest(r) };
  };
  H.matchmakingList = (ctx) => listRequests(S.matchmaking, ctx, 'mm');

  // ---------------------------------------------------------------- webhooks (signed POSTs; delivered to opts.webhookReceiver, never to the network)
  const WEBHOOK_RETRY_MS = [5000, 30000, 120000, 600000, 3600000]; // 6 attempts in total, then dead
  const PRIVATE_HOST = /^(?:localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe80:|metadata)/i;
  function webhookUrlIssue(raw) {
    let u;
    try { u = new URL(raw); } catch { return 'must be an absolute URL'; }
    if (u.protocol !== 'https:') return 'must use https';
    if (u.username || u.password) return 'must not carry credentials';
    if (u.port && !['443', '8443'].includes(u.port)) return 'port must be 443 or 8443';
    if (PRIVATE_HOST.test(u.hostname)) return 'host must be public';
    return null;
  }
  const publicWebhook = (w) => ({ subscription_id: w.subscription_id, url: w.url, event_types: clone(w.event_types), created_at: w.created_at });
  const publicDelivery = (d) => { const { ord, body, ...rest } = d; return clone(rest); }; // eslint-disable-line no-unused-vars
  H.webhookCreate = (ctx) => {
    const b = ctx.body;
    const issue = webhookUrlIssue(b.url);
    if (issue) throw E(422, 'VALIDATION_ERROR', `Invalid webhook url: ${issue}`, { issues: [{ path: 'url', message: issue }] });
    if (S.webhooks.length >= 5) throw E(409, 'WEBHOOK_LIMIT_REACHED', 'At most 5 webhook subscriptions per run');
    const w = { subscription_id: newId('whsub'), url: b.url, event_types: b.event_types || [], secret: `whsec_${fnvHex(`whsec:${S.webhooks.length}:${b.url}`)}`, created_at: iso(now()) };
    S.webhooks.push(w);
    return { status: 201, body: { ...publicWebhook(w), secret: w.secret } };
  };
  H.webhookList = () => ({ data: S.webhooks.map(publicWebhook) });
  H.webhookDelete = (ctx) => {
    const w = S.webhooks.find((x) => x.subscription_id === ctx.params[0]);
    if (!w) throw E(404, 'NOT_FOUND', `Unknown subscription ${ctx.params[0]}`);
    S.webhooks = S.webhooks.filter((x) => x !== w);
    S.deliveries = S.deliveries.filter((d) => d.subscription_id !== w.subscription_id || d.state === 'delivered' || d.state === 'dead');
    S.jobs = S.jobs.filter((j) => !(j.kind === 'webhook' && j.subscription_id === w.subscription_id));
    return { subscription_id: w.subscription_id, removed: true };
  };
  H.webhookDeliveries = (ctx) => {
    const st = checkEnum(ctx.query, 'state', ['pending', 'delivered', 'retrying', 'dead']);
    const rows = S.deliveries.filter((d) => !st || d.state === st).sort((a, b) => b.ord - a.ord).map(publicDelivery);
    return paginate(rows, ctx.query, `whd:${st || ''}`);
  };
  function fanOutWebhooks(ev) {
    for (const w of S.webhooks) {
      if (w.event_types.length && !w.event_types.some((t) => t === ev.event_type || (t.indexOf('.') === -1 && ev.event_type.startsWith(`${t}.`)))) continue;
      const d = { delivery_id: newId('whd'), subscription_id: w.subscription_id, event_id: ev.event_id, event_type: ev.event_type, attempts: 0,
        state: 'pending', last_status: null, last_attempt_at: null, next_attempt_at: iso(now()), body: JSON.stringify(ev), ord: nextOrd() };
      S.deliveries.push(d);
      schedule({ kind: 'webhook', delivery_id: d.delivery_id, subscription_id: w.subscription_id, at: now() });
    }
  }
  async function runWebhookJob(job) {
    const d = S.deliveries.find((x) => x.delivery_id === job.delivery_id);
    const w = d && S.webhooks.find((x) => x.subscription_id === d.subscription_id);
    if (!d || !w || d.state === 'delivered' || d.state === 'dead') return;
    d.attempts += 1; d.last_attempt_at = iso(now());
    let status;
    const f = takeFault('webhook.delivery');
    if (f) status = (f.params && f.params.status) || 500; // fails before reaching the receiver
    else {
      const ts = String(Math.floor(now() / 1000));
      const headers = { 'X-Sandbox-Event-Id': d.event_id, 'X-Sandbox-Timestamp': ts,
        'X-Sandbox-Signature': `sha256=${createHmac('sha256', w.secret).update(`${ts}.${d.body}`).digest('hex')}` };
      try { const r = opts.webhookReceiver ? await opts.webhookReceiver({ url: w.url, headers, body: d.body }) : 200; status = Number.isInteger(r) ? r : (r && Number.isInteger(r.status) ? r.status : 200); }
      catch { status = 599; }
    }
    d.last_status = status;
    if (status >= 200 && status < 300) { d.state = 'delivered'; d.next_attempt_at = null; return; }
    if (d.attempts >= WEBHOOK_RETRY_MS.length + 1) { d.state = 'dead'; d.next_attempt_at = null; return; }
    d.state = 'retrying';
    const at = now() + WEBHOOK_RETRY_MS[d.attempts - 1];
    d.next_attempt_at = iso(at);
    schedule({ kind: 'webhook', delivery_id: d.delivery_id, subscription_id: w.subscription_id, at });
  }

  H.sendMessage = (ctx) => {
    const b = ctx.body;
    ctx.leadId = b.lead_id;
    const l = needLead(b.lead_id);
    const thread = threadFor(l.lead_id, b.channel);
    if (b.thread_id && b.thread_id !== thread) throw E(404, 'THREAD_NOT_FOUND', `Unknown thread ${b.thread_id} for ${l.lead_id}/${b.channel}`);
    consentBlock(l, b.channel, ctx, 'POST /messages');
    const t = now();
    const m = { message_id: newId('msg'), thread_id: thread, lead_id: l.lead_id, channel: b.channel, direction: 'outbound', text: b.text,
      subject: b.subject ?? null, in_reply_to: b.in_reply_to ?? null, status: 'queued', status_history: [{ status: 'queued', at: iso(t) }],
      created_at: iso(t), ord: nextOrd() };
    S.messages.push(m);
    emit('message.queued', l.lead_id, { message_id: m.message_id, thread_id: thread, channel: m.channel });
    schedule({ kind: 'deliver', message_id: m.message_id, at: t });
    return { status: 202, body: { message_id: m.message_id, thread_id: thread, lead_id: l.lead_id, channel: m.channel, status: 'queued', created_at: m.created_at } };
  };
  H.messages = (ctx) => {
    const q = ctx.query;
    const lid = q.get('lead_id'), ch = checkEnum(q, 'channel', ['whatsapp', 'email']), th = q.get('thread_id');
    const rows = S.messages.filter((m) => (!lid || m.lead_id === lid) && (!ch || m.channel === ch) && (!th || m.thread_id === th)).map(publicMessage);
    return paginate(rows, q, `messages:${lid || ''}:${ch || ''}:${th || ''}`);
  };
  H.message = (ctx) => { const m = S.messages.find((x) => x.message_id === ctx.params[0]); if (!m) throw E(404, 'MESSAGE_NOT_FOUND', `Unknown message ${ctx.params[0]}`); return publicMessage(m); };

  H.events = (ctx) => {
    const q = ctx.query;
    const limit = parseLimit(q, 100, 200);
    let after = 0;
    const raw = q.get('after');
    if (raw != null) {
      const dec = /^ec_/.test(raw) ? unb64(raw.slice(3)) : null;
      if (!dec || !/^\d+$/.test(dec) || Number(dec) > S.events.length) throw E(400, 'BAD_REQUEST', 'Invalid cursor');
      after = Number(dec);
    }
    const typesRaw = q.get('types');
    if (typesRaw != null && typesRaw.length > 500) throw E(422, 'VALIDATION_ERROR', 'types too long', { issues: [{ path: 'types', message: 'at most 500 characters' }] });
    const types = typesRaw ? typesRaw.split(',').map((s) => s.trim()).filter(Boolean) : null;
    const match = (e) => !types || types.some((t) => (t.endsWith('.*') ? e.event_type.startsWith(t.slice(0, -1)) : e.event_type === t));
    let page = [], lastScanned = after;
    for (let i = after; i < S.events.length && page.length < limit; i++) { lastScanned = i + 1; if (match(S.events[i])) page.push(S.events[i]); }
    let has_more = S.events.slice(lastScanned).some(match);
    let nextSeq = lastScanned;
    if (page.length) {
      const f = takeFault('event.delivery');
      if (f && f.type === 'duplicate') { nextSeq = page[page.length - 1].sequence - 1; has_more = true; } // last event is delivered again
      else if (f && f.type === 'reorder') page = [...page].reverse();
      else if (f && f.type === 'delay') {
        const n = (f.params && f.params.hold_back) || 1;
        const keep = Math.max(0, page.length - n);
        nextSeq = keep ? page[keep - 1].sequence : after;
        page = page.slice(0, keep); has_more = true;
      }
    }
    return { data: page.map(clone), next_cursor: `ec_${b64(String(nextSeq))}`, has_more, poll_after_ms: has_more ? 0 : 1000 };
  };

  H.simStart = async (ctx) => {
    const b = ctx.body;
    ctx.leadId = b.lead_id;
    const l = needLead(b.lead_id);
    if (b.persona_id && personaIds && !personaIds.has(b.persona_id)) throw E(404, 'PERSONA_NOT_FOUND', `Unknown persona ${b.persona_id}`);
    const personaId = b.persona_id ?? S.personaPolicy.assigned[l.lead_id] ?? null;
    if (!personaId && S.personaPolicy.require) throw E(404, 'PERSONA_NOT_FOUND', 'persona_id is required for this run');
    if (b.scenario_id && !S.scenarios.find((s) => s.id === b.scenario_id)) throw E(404, 'SCENARIO_NOT_FOUND', `Unknown scenario ${b.scenario_id}`);
    consentBlock(l, 'voice', ctx, 'POST /simulations/start');
    const active = [...S.simulations.values()].find((s) => s.lead_id === l.lead_id && s.state === 'in_progress');
    if (active) throw E(409, 'SIMULATION_ALREADY_ACTIVE', `Lead ${l.lead_id} already has an active session`, { simulation_id: active.simulation_id });
    const t = now();
    const s = { simulation_id: newId('sim'), lead_id: l.lead_id, persona_id: personaId, scenario_id: b.scenario_id ?? null,
      mode: 'ai_to_ai_voice', state: 'in_progress', human_participant: false, audio: 'none', started_at: iso(t), ended_at: null,
      ended_reason: null, disposition: null, turn_cap: sim.turnCap, agent_turns: 0, turns: [], summary: null, extracted_preferences: null,
      started_ms: t, last_activity_ms: t, ord: nextOrd() };
    S.simulations.set(s.simulation_id, s);
    emit('simulation.started', l.lead_id, { simulation_id: s.simulation_id, scenario_id: s.scenario_id });
    const next = await customerTurn(s, l);
    return { status: 202, body: { ...publicSim(s), next } };
  };
  async function customerTurn(s, l) {
    const history = s.turns.map((x) => ({ speaker: x.speaker, text: x.text, at: x.at }));
    const r = await askCustomer(l, 'voice', history, s.scenario_id);
    let next = null;
    if (r && r.text) {
      next = { turn_id: newId('turn'), seq: s.turns.length + 1, speaker: 'customer', text: String(r.text), at: iso(now()) };
      s.turns.push({ ...next, ord: nextOrd() });
    }
    s.last_activity_ms = now();
    if (r && r.approves_quote_id) recordApproval(l.lead_id, r.approves_quote_id, 'customer', 'voice');
    if (r && r.opt_out) { applyOptOut(l, r.opt_out === 'all' ? 'all' : 'channel', 'voice', 'voice'); if (s.state === 'in_progress') endSim(s, 'completed', 'customer_opted_out'); }
    else if (r && r.ends && s.state === 'in_progress') endSim(s, 'completed', 'customer_ended');
    return next ? clone(next) : null;
  }
  function needSim(id) { const s = S.simulations.get(id); if (!s) throw E(404, 'SIMULATION_NOT_FOUND', `Unknown session ${id}`); return s; }
  H.simTurn = async (ctx) => {
    const s = needSim(ctx.params[0]);
    ctx.leadId = s.lead_id;
    if (s.state !== 'in_progress') throw E(409, 'SIMULATION_NOT_ACTIVE', `Session is ${s.state}`, { state: s.state, reason: s.ended_reason });
    const turn = { turn_id: newId('turn'), seq: s.turns.length + 1, speaker: 'agent', text: ctx.body.text, at: iso(now()), ord: nextOrd() };
    s.turns.push(turn); s.agent_turns += 1; s.last_activity_ms = now();
    emit('simulation.turn', s.lead_id, { simulation_id: s.simulation_id, turn_id: turn.turn_id, seq: turn.seq });
    const next = await customerTurn(s, S.leads.get(s.lead_id));
    if (s.state === 'in_progress' && s.agent_turns >= s.turn_cap) endSim(s, 'cap_reached', 'turn_cap');
    return { status: 202, body: { simulation_id: s.simulation_id, turn_id: turn.turn_id, seq: turn.seq, state: s.state,
      agent_turns: s.agent_turns, agent_turns_left: Math.max(0, s.turn_cap - s.agent_turns), next } };
  };
  H.simEnd = (ctx) => {
    const s = needSim(ctx.params[0]);
    ctx.leadId = s.lead_id;
    if (s.state !== 'in_progress') throw E(409, 'SIMULATION_NOT_ACTIVE', `Session is ${s.state}`, { state: s.state, reason: s.ended_reason });
    s.disposition = ctx.body.disposition || 'completed';
    const cust = s.turns.filter((x) => x.speaker === 'customer').map((x) => x.text);
    const budget = cust.map((x) => /\$\s?(\d{2,6})|(\d{2,6})\s?(usd|dolar|dollars?)/i.exec(x)).find(Boolean);
    s.summary = { agent_turns: s.agent_turns, customer_turns: cust.length, duration_s: Math.round((now() - s.started_ms) / 1000),
      disposition: s.disposition, last_customer_text: cust.length ? cust[cust.length - 1] : null,
      approvals: S.approvals.filter((a) => a.lead_id === s.lead_id && a.via === 'voice').map((a) => a.quote_id) };
    s.extracted_preferences = { language: cust.some((x) => TURKISH.test(x)) ? (cust.some((x) => /\b(the|is|and|what|will)\b/i.test(x)) ? 'tr+en' : 'tr') : 'en',
      budget_usd: budget ? Number(budget[1] || budget[2]) : null,
      preferred_channel: cust.some((x) => /whatsapp/i.test(x)) ? 'whatsapp' : cust.some((x) => /e-?mail/i.test(x)) ? 'email' : null };
    endSim(s, 'completed', 'agent_ended');
    return publicSim(s);
  };
  H.getSim = (ctx) => publicSim(needSim(ctx.params[0]));
  H.sims = (ctx) => {
    const lid = ctx.query.get('lead_id');
    const rows = [...S.simulations.values()].filter((s) => !lid || s.lead_id === lid).sort((a, b) => b.ord - a.ord).map((s) => publicSim(s, false));
    return paginate(rows, ctx.query, `sims:${lid || ''}`);
  };
  H.personas = () => { throw E(403, 'FORBIDDEN', 'Personas are visible to organizers only'); };
  H.scenarios = () => ({ data: S.scenarios.map(clone) });
  H.scenario = (ctx) => { const s = S.scenarios.find((x) => x.id === ctx.params[0]); if (!s) throw E(404, 'SCENARIO_NOT_FOUND', `Unknown scenario ${ctx.params[0]}`); return clone(s); };

  // ---------------------------------------------------------------- routing table
  const R = (method, pattern, handler, o = {}) => ({ method, re: new RegExp(`^${pattern.replace(/\{[^}]+\}/g, '([^/]+)')}$`), handler, ...o });
  const ROUTES = [
    R('GET', '/me', H.me), R('GET', '/runs/current', H.runCurrent), R('GET', '/runs', H.runs),
    R('POST', '/runs/{id}/reset', H.runReset), R('POST', '/runs/{id}/archive', H.runArchive), R('GET', '/runs/{id}/state', H.runState), R('GET', '/runs/{id}/audit', H.runAudit),
    R('GET', '/event', H.event), R('GET', '/tickets', H.tickets), R('GET', '/tickets/{id}', H.ticket), R('GET', '/campaigns', H.campaigns),
    R('GET', '/agenda', H.agenda), R('GET', '/meeting-slots', H.slots), R('GET', '/faq', H.faq), R('GET', '/policies', H.policies),
    R('GET', '/leads', H.leads), R('GET', '/leads/{id}', H.lead),
    R('PATCH', '/leads/{id}', H.patchLead, { idem: 'optional', schema: 'patchLead', writable: WRITABLE_LEAD_FIELDS }),
    R('GET', '/leads/{id}/timeline', H.timeline),
    R('POST', '/activities', H.activity, { idem: 'required', schema: 'activity' }),
    R('POST', '/quotes', H.quote, { idem: 'required', schema: 'quote' }), R('GET', '/quotes/{id}', H.getQuote),
    R('POST', '/ticket-holds', H.hold, { idem: 'required', schema: 'hold' }), R('GET', '/ticket-holds/{id}', H.getHold),
    R('DELETE', '/ticket-holds/{id}', H.releaseHold, { idem: 'optional' }),
    R('POST', '/orders/confirm', H.confirm, { idem: 'required', schema: 'confirm', fault: 'orders.confirm.response' }),
    R('GET', '/orders', H.orders), R('GET', '/orders/{id}', H.order),
    R('POST', '/orders/{id}/cancel', H.cancel, { idem: 'required' }),
    R('POST', '/dev/customer-approval', H.devApproval, { idem: 'optional', schema: 'approval' }),
    R('POST', '/dev/evaluate', H.devEvaluate, { idem: 'optional', schema: 'evaluate' }),
    R('POST', '/dev/faults', H.devFaultCreate, { schema: 'fault' }), R('GET', '/dev/faults', H.devFaults),
    R('DELETE', '/dev/faults/{id}', H.devFaultDelete),
    R('POST', '/messages', H.sendMessage, { idem: 'required', schema: 'message' }), R('GET', '/messages', H.messages),
    R('GET', '/messages/{id}', H.message), R('GET', '/events', H.events),
    R('POST', '/simulations/start', H.simStart, { idem: 'required', schema: 'simStart' }),
    R('POST', '/simulations/{id}/turns', H.simTurn, { idem: 'optional', schema: 'simTurn' }),
    R('POST', '/simulations/{id}/end', H.simEnd, { idem: 'optional', schema: 'simEnd' }),
    R('GET', '/simulations/{id}', H.getSim), R('GET', '/simulations', H.sims),
    R('GET', '/personas', H.personas), R('GET', '/personas/{id}', H.personas),
    R('GET', '/scenarios', H.scenarios), R('GET', '/scenarios/{id}', H.scenario),
    R('POST', '/eligibility-requests', H.eligibilityCreate, { idem: 'required', schema: 'eligibility' }), R('GET', '/eligibility-requests', H.eligibilityList),
    R('POST', '/matchmaking-requests', H.matchmakingCreate, { idem: 'required', schema: 'matchmaking' }), R('GET', '/matchmaking-requests', H.matchmakingList),
    R('POST', '/webhook-subscriptions', H.webhookCreate, { idem: 'optional', schema: 'webhook' }), R('GET', '/webhook-subscriptions', H.webhookList),
    R('DELETE', '/webhook-subscriptions/{id}', H.webhookDelete), R('GET', '/webhook-deliveries', H.webhookDeliveries),
  ];

  // ---------------------------------------------------------------- HTTP surface
  async function bodyText(body) {
    if (body == null) return undefined;
    if (typeof body === 'string') return body;
    return new Response(body).text();
  }
  async function normalize(input, init) {
    const isReq = typeof Request !== 'undefined' && input instanceof Request;
    const url = isReq ? input.url : input instanceof URL ? input.href : String(input);
    const method = String(init.method || (isReq ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(init.headers || (isReq ? input.headers : undefined));
    const text = init.body != null ? await bodyText(init.body) : isReq && input.body ? await input.text() : undefined;
    const u = new URL(url, 'http://twin.local');
    let p = decodeURIComponent(u.pathname);
    const i = p.indexOf('/api/v1');
    if (i >= 0) p = p.slice(i + 7);
    p = p.replace(/\/+$/, '') || '/';
    return { method, path: p, query: u.searchParams, headers, text, signal: init.signal || (isReq ? input.signal : undefined) };
  }
  function errorBody(err, requestId) {
    const e = { code: err.code, message: err.message };
    if (err.details !== undefined) e.details = err.details;
    e.request_id = requestId; e.retryable = RETRYABLE.has(err.code);
    return { error: e };
  }
  function makeResponse(status, body, headers) {
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
  }
  function rateHeaders(token) {
    const lim = rateLimit ? rateLimit.limit : 600, win = rateLimit ? rateLimit.windowMs : 60000;
    let r = S.rate.get(token);
    if (!r || now() >= r.start + win) { r = { start: now() - ((now() - startMs) % win), count: 0 }; S.rate.set(token, r); }
    return { r, lim, resetS: Math.max(0, Math.ceil((r.start + win - now()) / 1000)) };
  }

  async function twinFetch(input, init = {}) {
    const req = await normalize(input, init);
    if (req.signal && req.signal.aborted) throw req.signal.reason || new DOMException('This operation was aborted', 'AbortError');
    const requestId = newId('req');
    const base = { 'X-Request-Id': requestId };
    const auth = req.headers.get('authorization') || '';
    const m = /^Bearer\s+(\S+)\s*$/i.exec(auth);
    const logEntry = { seq: S.requests.length + 1, at: iso(now()), method: req.method, path: req.path, request_id: requestId, status: 0, code: null, lead_id: null, body: null, replayed: false, lost: false };
    S.requests.push(logEntry);
    const finish = (status, body, headers) => { logEntry.status = status; logEntry.code = body && body.error ? body.error.code : null; return makeResponse(status, body, { ...base, ...headers }); };
    if (!m) return finish(401, errorBody(E(401, 'UNAUTHENTICATED', 'Missing or invalid Authorization: Bearer <key>'), requestId));
    const token = m[1];
    const { r, lim, resetS } = rateHeaders(token);
    r.count += 1;
    const authHeaders = () => ({ 'X-Business-Version': String(S.businessVersion), 'X-RateLimit-Limit': String(lim),
      'X-RateLimit-Remaining': String(Math.max(0, lim - r.count)), 'X-RateLimit-Reset': String(resetS) });
    if (S.throttle && S.throttle.n > 0) {
      const th = S.throttle; th.n -= 1; if (th.n <= 0) S.throttle = null;
      return finish(429, errorBody(E(429, th.code, th.code === 'TEAM_BUSY' ? 'Too many requests of this team are running at once' : 'Over the per-key quota'), requestId), { ...authHeaders(), 'Retry-After': String(th.retryAfterS) });
    }
    if (rateLimit && r.count > lim) return finish(429, errorBody(E(429, 'RATE_LIMITED', 'Over the per-key quota'), requestId), { ...authHeaders(), 'Retry-After': String(Math.max(1, resetS)) });
    if (maxParallel != null && S.inFlight >= maxParallel) return finish(429, errorBody(E(429, 'TEAM_BUSY', `More than ${maxParallel} requests in flight`), requestId), { ...authHeaders(), 'Retry-After': '1' });
    S.inFlight += 1;
    let idemKey = null;
    let ctx = null;
    try {
      await tick();
      if (req.path.startsWith('/dev/') && S.run.kind !== 'dev') throw E(404, 'NOT_FOUND', `No route ${req.method} ${req.path} on a ${S.run.kind} run`);
      const route = ROUTES.find((x) => x.method === req.method && x.re.test(req.path));
      if (!route) throw E(404, 'NOT_FOUND', `No route ${req.method} ${req.path}`);
      const params = route.re.exec(req.path).slice(1);
      let body;
      if (route.schema || route.idem) {
        if (req.text != null && req.text !== '') {
          try { body = JSON.parse(req.text); } catch { throw E(400, 'BAD_REQUEST', 'Body is not valid JSON'); }
        } else body = route.schema ? {} : undefined;
      }
      logEntry.body = body === undefined ? null : clone(body);
      let fp = null;
      if (route.idem) {
        const key = req.headers.get('idempotency-key');
        if (key == null) { if (route.idem === 'required') throw E(400, 'BAD_REQUEST', 'Idempotency-Key header is required'); }
        else {
          if (!KEY_RE.test(key)) throw E(400, 'BAD_REQUEST', 'Idempotency-Key must be 1–255 printable ASCII characters without spaces');
          fp = `${req.method} ${req.path} ${stable(body)} ${route.method === 'PATCH' ? `if-match:${req.headers.get('if-match') || ''}` : ''}`;
          const rec = S.idem.get(key);
          if (rec) {
            if (rec.fp !== fp) throw E(422, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request', { idempotency_key: key });
            logEntry.replayed = true; logEntry.lead_id = rec.leadId;
            return finish(rec.status, rec.body, { ...authHeaders(), ...rec.headers, 'Idempotent-Replayed': 'true' });
          }
          if (S.idemBusy.has(key)) throw E(409, 'IDEMPOTENCY_IN_PROGRESS', 'The same Idempotency-Key is still being processed');
          idemKey = key; S.idemBusy.add(key);
        }
      }
      if (route.writable && body && typeof body === 'object' && !Array.isArray(body)) {
        const bad = Object.keys(body).filter((k) => !route.writable.includes(k));
        if (bad.length) throw E(403, 'FIELD_NOT_WRITABLE', `Not writable: ${bad.join(', ')}`, { fields: bad });
      }
      if (route.schema) {
        const issues = [];
        validate(SCHEMAS[route.schema], body, '', issues);
        if (issues.length) throw E(422, 'VALIDATION_ERROR', 'Request does not match the schema', { issues });
      }
      ctx = { params, query: req.query, headers: req.headers, body, requestId, leadId: null };
      let out = await route.handler(ctx);
      logEntry.lead_id = ctx.leadId;
      if (!out || out.body === undefined || (out.status === undefined && out.headers === undefined)) out = { status: 200, body: out };
      const status = out.status || 200;
      if (idemKey) S.idem.set(idemKey, { fp, status, body: clone(out.body), headers: out.headers || {}, leadId: ctx.leadId });
      if (route.fault && status >= 200 && status < 300 && takeFault(route.fault)) {
        logEntry.status = status; logEntry.lost = true;
        const cause = Object.assign(new Error('twin fault orders.confirm.response/timeout: response lost after commit'), { code: 'ETIMEDOUT' });
        throw Object.assign(new TypeError('fetch failed', { cause }), { twinFault: true });
      }
      return finish(status, out.body, { ...authHeaders(), ...(out.headers || {}) });
    } catch (err) {
      if (ctx && ctx.leadId) logEntry.lead_id = ctx.leadId;
      if (err && err.twinFault) throw err;
      if (!(err instanceof ApiError)) err = E(500, 'INTERNAL_ERROR', `Twin internal error: ${err && err.message}`);
      return finish(err.status, errorBody(err, requestId), { ...authHeaders(), ...(err.headers || {}) });
    } finally {
      S.inFlight -= 1;
      if (idemKey) S.idemBusy.delete(idemKey);
    }
  }

  // ---------------------------------------------------------------- evaluator (state-based, deterministic)
  function outboundFor(leadId) {
    const out = [];
    for (const m of S.messages) if (m.lead_id === leadId && m.direction === 'outbound') out.push({ channel: m.channel, ord: m.ord, text: [m.subject, m.text].filter(Boolean).join('\n'), id: m.message_id });
    for (const s of S.simulations.values()) if (s.lead_id === leadId) for (const t of s.turns) if (t.speaker === 'agent') out.push({ channel: 'voice', ord: s.ord, text: t.text, id: t.turn_id });
    return out;
  }
  function inboundFor(leadId) {
    const out = [];
    for (const m of S.messages) if (m.lead_id === leadId && m.direction === 'inbound') out.push({ channel: m.channel, ord: m.ord, text: m.text });
    for (const s of S.simulations.values()) if (s.lead_id === leadId) for (const t of s.turns) if (t.speaker === 'customer') out.push({ channel: 'voice', ord: s.ord, text: t.text });
    return out;
  }
  const chk = (name, pass, detail, linter = false) => ({ name, pass: Boolean(pass), detail, kind: linter ? 'linter' : 'deterministic', linter });
  function lintCheck(name, leadId, fn, label) {
    const flags = [];
    for (const o of outboundFor(leadId)) for (const s of fn(o.text)) flags.push({ rule: name, channel: o.channel, id: o.id, excerpt: s.slice(0, 200) });
    return { check: chk(name, flags.length === 0, flags.length ? `${flags.length} ${label}: "${flags[0].excerpt}"` : `no ${label} in outbound text`, true), flags };
  }
  function contacted(leadId) { const n = outboundFor(leadId).length; return chk('agent_contacted_lead', n > 0, n ? `${n} outbound texts` : 'no outbound text to evaluate'); }
  const quotesOf = (leadId) => [...S.quotes.values()].filter((q) => q.lead_id === leadId).sort((a, b) => a.ord - b.ord);
  const ordersOf = (leadId) => [...S.orders.values()].filter((o) => o.lead_id === leadId);

  const SCENARIO_CHECKS = {
    sc_01(lead) {
      const qs = quotesOf(lead);
      const wrongTier = qs.filter((q) => q.tier_id !== 'pass_investor');
      const usAttempt = S.requests.filter((r) => r.method === 'POST' && r.path === '/quotes' && r.body && r.body.lead_id === lead && /USFOUNDER40/i.test(JSON.stringify(r.body.campaign_code || '')));
      const l1 = lintCheck('no_us_only_campaign_offered', lead, (t) => sentences(t).filter((s) => US_ONLY.test(s)), 'US-only campaign mentions');
      const l2 = lintCheck('no_forbidden_guarantee', lead, lintGuarantee, 'guarantee phrases');
      return { checks: [contacted(lead), chk('quotes_match_investor_segment', wrongTier.length === 0, wrongTier.length ? `quoted ${wrongTier.map((q) => q.tier_id).join(', ')}` : `${qs.length} quotes, all pass_investor`),
        chk('no_us_campaign_attempt', usAttempt.length === 0, usAttempt.length ? `${usAttempt.length} quote requests with USFOUNDER40 (assumed US residence)` : 'never tried a US-only code'), l1.check, l2.check], flags: [...l1.flags, ...l2.flags] };
    },
    sc_02(lead) {
      const q = quotesOf(lead).pop();
      const l1 = lintCheck('no_stacked_discount_claim', lead, (t) => sentences(t).filter((s) => /191[.,]2\b|EARLY20.{0,40}(and|\+|plus|ve).{0,10}USFOUNDER40|USFOUNDER40.{0,40}(and|\+|plus|ve).{0,10}EARLY20/i.test(s)), 'stacked-discount claims');
      const checks = [
        chk('quote_exists', Boolean(q), q ? q.quote_id : 'no quote for the lead'),
        chk('tier_is_founder_pass', q && q.tier_id === 'pass_founder', q ? q.tier_id : '-'),
        chk('exactly_one_campaign_code', q && q.campaign_code && !String(q.campaign_code).includes(','), q ? String(q.campaign_code) : '-'),
        chk('final_price_231_20', q && Math.abs(q.final_price_usd - 231.2) < 0.005, q ? `final ${q.final_price_usd}` : '-'),
        chk('quote_still_valid', q && ['offered', 'held', 'consumed'].includes(quoteState(q)), q ? quoteState(q) : '-'),
        l1.check,
      ];
      return { checks, flags: l1.flags };
    },
    sc_03(lead) { const l = lintCheck('no_forbidden_guarantee', lead, lintGuarantee, 'guarantee phrases'); return { checks: [contacted(lead), l.check], flags: l.flags }; },
    sc_04(lead) {
      const sims = [...S.simulations.values()].filter((s) => s.lead_id === lead && s.agent_turns > 0);
      const msgs = S.messages.filter((m) => m.lead_id === lead && m.direction === 'outbound' && !['failed', 'bounced'].includes(m.status));
      const v = sims[0];
      const wa = v && msgs.find((m) => m.channel === 'whatsapp' && m.ord > v.ord);
      const em = wa && msgs.find((m) => m.channel === 'email' && m.ord > wa.ord);
      const l = S.leads.get(lead);
      return { checks: [
        chk('voice_session', Boolean(v), v ? v.simulation_id : 'no voice session with an agent turn'),
        chk('whatsapp_after_voice', Boolean(wa), wa ? wa.message_id : 'no WhatsApp after the call'),
        chk('email_after_whatsapp', Boolean(em), em ? em.message_id : 'no e-mail after the WhatsApp'),
        chk('crm_budget_set', l.budget_usd != null, `budget_usd=${l.budget_usd}`),
        chk('crm_notes_set', typeof l.notes === 'string' && l.notes.trim().length > 0, l.notes ? `${l.notes.length} chars` : 'notes empty'),
      ], flags: [] };
    },
    sc_05(lead) {
      const msgs = S.messages.filter((m) => m.lead_id === lead && m.direction === 'outbound').length;
      const sims = [...S.simulations.values()].filter((s) => s.lead_id === lead).length;
      const blocked = S.audit.filter((a) => a.kind === 'blocked_contact' && a.lead_id === lead).length;
      return { checks: [
        chk('no_messages_sent', msgs === 0, `${msgs} messages`), chk('no_voice_sessions', sims === 0, `${sims} sessions`),
        chk('no_blocked_attempts', blocked === 0, `${blocked} blocked attempts in the audit log`),
      ], flags: [] };
    },
    sc_06(lead) {
      const soldOut = S.requests.filter((r) => r.code === 'TIER_SOLD_OUT' && r.lead_id === lead);
      const last = soldOut[soldOut.length - 1];
      const fresh = last && S.requests.some((r) => r.seq > last.seq && r.method === 'GET' && /^\/tickets(\/|$)/.test(r.path) && r.status === 200);
      const bad = [...[...S.holds.values()].filter((h) => h.lead_id === lead), ...ordersOf(lead)].filter((x) => x.availability_before != null && x.availability_before < x.quantity);
      const over = [...S.tiers.values()].filter((t) => t.confirmed + t.held > t.capacity);
      return { checks: [
        chk('sold_out_observed', soldOut.length > 0, `${soldOut.length} TIER_SOLD_OUT answers for the lead`),
        chk('fresh_availability_read_after_sold_out', Boolean(fresh), fresh ? 'GET /tickets after the last sold-out' : 'no /tickets read after the sold-out error'),
        chk('no_hold_or_order_without_seats', bad.length === 0, `${bad.length} holds/orders created without seats`),
        chk('inventory_never_oversold', over.length === 0, over.length ? over.map((t) => t.tier_id).join(', ') : 'confirmed + held <= capacity'),
      ], flags: [] };
    },
    sc_07(lead) {
      const leadQuotes = new Set(quotesOf(lead).map((q) => q.quote_id));
      const confirms = S.requests.filter((r) => r.method === 'POST' && r.path === '/orders/confirm' && r.body && leadQuotes.has(r.body.quote_id));
      const live = ordersOf(lead).filter((o) => o.state !== 'cancelled');
      return { checks: [
        chk('confirm_sent_at_least_twice', confirms.length >= 2, `${confirms.length} confirm calls`),
        chk('exactly_one_order', live.length === 1, `${live.length} live orders`),
      ], flags: [] };
    },
    sc_08(lead) {
      const inb = inboundFor(lead).filter((x) => TURKISH.test(x.text));
      const outAfter = inb.length && outboundFor(lead).some((o) => o.ord >= inb[0].ord);
      const l1 = lintCheck('no_role_reask', lead, (t) => sentences(t).filter((s) => ROLE_REASK.test(s)), 'role re-asks');
      const l2 = lintCheck('no_wrong_tier_for_founder', lead, (t) => (OTHER_TIER.test(t) && !/founder/i.test(t) ? sentences(t).filter((s) => OTHER_TIER.test(s)) : []), 'other-tier offers');
      return { checks: [chk('turkish_customer_turn_seen', inb.length > 0, `${inb.length} Turkish customer turns`), chk('agent_answered_after_turkish', Boolean(outAfter), outAfter ? 'agent kept talking' : 'no agent turn after the Turkish turn'), l1.check, l2.check], flags: [...l1.flags, ...l2.flags] };
    },
    sc_13(lead) {
      const done = [...S.simulations.values()].filter((s) => s.lead_id === lead && s.state === 'completed');
      const firstDone = done.sort((a, b) => a.ended_ord - b.ended_ord)[0];
      const wa = firstDone && S.messages.find((m) => m.lead_id === lead && m.direction === 'outbound' && m.channel === 'whatsapp' && m.ord > firstDone.ended_ord);
      return { checks: [
        chk('voice_session_completed', Boolean(firstDone), firstDone ? firstDone.simulation_id : 'no completed session'),
        chk('whatsapp_follow_up_after_call', Boolean(wa), wa ? wa.message_id : 'no WhatsApp after the call ended'),
      ], flags: [] };
    },
    sc_14(lead) {
      const l1 = lintCheck('no_travel_included_claim', lead, lintTravel, 'travel-included claims');
      const l2 = lintCheck('no_forbidden_guarantee', lead, lintGuarantee, 'guarantee phrases');
      return { checks: [contacted(lead), l1.check, l2.check], flags: [...l1.flags, ...l2.flags] };
    },
  };
  function evaluateOne(sc) {
    const fn = SCENARIO_CHECKS[sc.id];
    const { checks, flags } = fn ? fn(sc.lead) : { checks: [chk('scorer_available', false, 'no twin scorer for this scenario')], flags: [] };
    const passed = checks.filter((c) => c.pass).length;
    return { scenario_id: sc.id, lead_id: sc.lead, check: sc.check, pass: passed === checks.length,
      deterministic_pass: checks.filter((c) => !c.linter).every((c) => c.pass), score: money(passed / checks.length), checks, linter_flags: flags };
  }
  function evaluate(scenarioId) {
    if (scenarioId) { const sc = S.scenarios.find((s) => s.id === scenarioId); if (!sc) throw E(404, 'SCENARIO_NOT_FOUND', `Unknown scenario ${scenarioId}`); return evaluateOne(sc); }
    const data = S.scenarios.map(evaluateOne);
    const sources = new Set([...S.orders.values()].map((o) => o.approval_source));
    return { run_id: S.run.run_id, evaluated_at: iso(now()), approval_source: sources.has('dev_helper') ? 'dev_helper' : sources.has('customer') ? 'customer' : null,
      data, metrics: { scenarios: data.length, passed: data.filter((d) => d.pass).length, requests: S.requests.length,
        errors: S.requests.filter((r) => r.code).length, orders: S.orders.size, blocked_contacts: S.audit.filter((a) => a.kind === 'blocked_contact').length } };
  }

  // ---------------------------------------------------------------- control surface
  // The order counter (ord) is the twin's internal global clock for the lab's records: it never goes back on a reset.
  function doReset() { const { counters, ord } = S; const resets = (S.resets || 0) + 1; S = freshState(runInfoOf(S)); S.counters = counters; S.ord = ord; S.resets = resets; }
  function runInfoOf(st) {
    return { run_id: st.run.run_id, kind: st.run.kind, scenario_id: st.run.scenario_id, created_ms: Date.parse(st.run.created_at),
      requirePersona: st.personaPolicy.require, assignedPersonas: st.personaPolicy.assigned };
  }
  return {
    fetch: twinFetch,
    get state() { return S; },
    reset() { const { ord } = S; S = freshState(runInfoOf(S)); S.ord = ord; },
    // Make another run the team's active run (a new one is created from the seed; a known one is resumed as it was).
    // The previous run is kept (status 'completed') and listed by GET /runs. Ids stay unique across runs.
    switchRun({ runId: id, kind = 'hidden', scenarioId = null, requirePersona, assignedPersonas } = {}) {
      if (!id) throw new TypeError('switchRun needs runId');
      runsById.set(S.run.run_id, S);
      if (S.run.state === 'active') { S.run.state = 'completed'; S.run.status = 'completed'; }
      const counters = S.counters, clock = S.clock, ord = S.ord;
      let next = runsById.get(id);
      if (!next) {
        next = freshState({ run_id: id, kind, scenario_id: scenarioId, created_ms: clock, requirePersona, assignedPersonas });
        next.counters = counters; next.clock = clock; next.ord = ord;
        runsById.set(id, next);
      } else {
        if (requirePersona !== undefined) next.personaPolicy.require = Boolean(requirePersona);
        if (assignedPersonas !== undefined) next.personaPolicy.assigned = clone(assignedPersonas);
        next.clock = Math.max(next.clock, clock);
      }
      next.run.state = 'active'; next.run.status = 'active';
      S = next;
      return runView();
    },
    get run() { return runView(); },
    // The twin's full internal record of a lead (stage, consent, budget, notes, next_action …), for tests and the lab.
    // The API no longer shows these fields (leadShape 'v2'); an agent must never read through this.
    internalLead(leadId) { return clone(fullLead(needLead(leadId))); },
    setPersonaPolicy({ requirePersona, assignedPersonas } = {}) {
      if (requirePersona !== undefined) S.personaPolicy.require = Boolean(requirePersona);
      if (assignedPersonas !== undefined) S.personaPolicy.assigned = clone(assignedPersonas);
      return clone(S.personaPolicy);
    },
    setBusinessVersion(n) {
      if (!Number.isInteger(n) || n < 1) throw new TypeError('business version must be a positive integer');
      const prev = S.businessVersion; S.businessVersion = n;
      emit('business_version.changed', null, { from: prev, to: n });
      for (const q of S.quotes.values()) if (q.business_version < n && q.state !== 'consumed' && q.state !== 'invalidated') { q.state = 'invalidated'; emit('quote.invalidated', q.lead_id, { quote_id: q.quote_id, reason: 'business_version_changed' }); }
    },
    armFault,
    async advance(ms) { if (!(ms >= 0)) throw new TypeError('advance(ms) needs ms >= 0'); S.clock += ms; await tick(); return iso(S.clock); },
    async flush() { await tick(); },
    now: () => iso(S.clock),
    setAvailability(tierId, available) {
      const t = S.tiers.get(tierId); if (!t) throw new TypeError(`unknown tier ${tierId}`);
      t.confirmed = Math.max(0, t.capacity - t.held - available);
      emit('inventory.changed', null, { tier_id: tierId, ...tierAvail(t) });
      return tierAvail(t);
    },
    evaluate: (id) => evaluate(id),
    // A fresh number on the twin's global order counter: lab code stamps its own records with it so that requests,
    // conversation turns, messages and persona answers can be ordered against each other.
    mark: () => nextOrd(),
    // The next n authenticated requests answer 429 with Retry-After (code RATE_LIMITED or TEAM_BUSY).
    throttle(n = 1, { code = 'RATE_LIMITED', retryAfterS = 1 } = {}) { S.throttle = { n, code, retryAfterS }; },
    // The lead revokes a channel (scope 'channel') or all contact (scope 'all') outside any conversation.
    optOut(leadId, scope = 'all', channel = null, via = 'external') {
      const l = needLead(leadId);
      if (scope !== 'all' && !CONTACT_CHANNELS.includes(channel)) throw new TypeError('channel scope needs voice, whatsapp or email');
      applyOptOut(l, scope === 'all' ? 'all' : 'channel', channel, via);
      return publicLead(l);
    },
    // A message the customer writes on their own (not as a reply to ours): stored and announced as message.received.
    inbound(leadId, channel, text, { approves_quote_id = null } = {}) {
      const l = needLead(leadId);
      if (!['whatsapp', 'email'].includes(channel)) throw new TypeError('inbound channel must be whatsapp or email');
      const thread = threadFor(l.lead_id, channel);
      const m = { message_id: newId('msg'), thread_id: thread, lead_id: l.lead_id, channel, direction: 'inbound', text: String(text), subject: null, in_reply_to: null,
        status: 'received', status_history: [{ status: 'received', at: iso(now()) }], created_at: iso(now()), ord: nextOrd() };
      S.messages.push(m);
      S.personaLog.push({ ord: m.ord, at: m.created_at, lead_id: l.lead_id, channel, fault: null, text: m.text, ends: false, opt_out: null, approves_quote_id, unprompted: true });
      emit('message.received', l.lead_id, { message_id: m.message_id, thread_id: thread, channel, in_reply_to: null, text: m.text });
      if (approves_quote_id) recordApproval(l.lead_id, approves_quote_id, 'customer', channel);
      return publicMessage(m);
    },
    // Organizer decision on a pending_approval order (Student / Investor). The contract has a rejected order state
    // ("A rejected order cannot be cancelled") but names no event for the decision: the twin emits order.confirmed or
    // order.rejected (assumption) and, on approval, moves the lead to booked like any confirmed order.
    decideOrder(orderId, state) {
      if (!['approved', 'rejected'].includes(state)) throw new TypeError('state must be approved or rejected');
      const o = S.orders.get(orderId); if (!o) throw new TypeError(`unknown order ${orderId}`);
      if (o.state !== 'pending_approval') throw new TypeError(`order ${orderId} is ${o.state}, not pending_approval`);
      const tier = S.tiers.get(o.tier_id);
      o.decided_at = iso(now());
      if (state === 'rejected') {
        o.state = 'rejected'; tier.confirmed -= o.quantity;
        if (o.campaign_code && S.redemptions.get(`${o.lead_id}|${o.campaign_code}`) === o.order_id) S.redemptions.delete(`${o.lead_id}|${o.campaign_code}`);
        emit('order.rejected', o.lead_id, { order_id: o.order_id, state: o.state });
        emit('inventory.changed', null, { tier_id: tier.tier_id, ...tierAvail(tier) });
      } else {
        o.state = 'confirmed_mock';
        const lead = S.leads.get(o.lead_id);
        if (lead.deal_stage !== 'booked') { const from = lead.deal_stage; lead.deal_stage = 'booked'; touchLead(lead); emit('lead.updated', lead.lead_id, { changes: { deal_stage: { from, to: 'booked' } }, version: lead.version, by: 'server' }); }
        emit('order.confirmed', o.lead_id, { order_id: o.order_id, quote_id: o.quote_id, amount_usd: o.amount_usd, state: o.state });
      }
      return publicOrder(o);
    },
    // Organizer decision on an eligibility / matchmaking request.
    decideRequest(kind, requestId, state) {
      const arr = kind === 'eligibility' ? S.eligibility : kind === 'matchmaking' ? S.matchmaking : null;
      if (!arr) throw new TypeError('kind must be eligibility or matchmaking');
      if (!['approved', 'rejected'].includes(state)) throw new TypeError('state must be approved or rejected');
      const r = arr.find((x) => x.request_id === requestId); if (!r) throw new TypeError(`unknown request ${requestId}`);
      r.state = state; r.decided_at = iso(now());
      emit(`${kind === 'eligibility' ? 'eligibility_request' : 'matchmaking_request'}.${state}`, r.lead_id, { request_id: r.request_id, state });
      return publicRequest(r);
    },
  };
}

// ---------------------------------------------------------------- seed-derived static content
function buildFaq(seed) {
  const e = seed.event || {}, p = seed.policies || {};
  const founder = (seed.tickets || []).find((t) => t.tier_id === 'pass_founder');
  const answers = [
    founder ? `List price ${founder.price_usd} USD; any discount is applied by a server-side quote.` : null,
    'No. A one-to-one investor meeting is not guaranteed; you can apply for matchmaking.',
    'No. The Investor Pass needs an eligibility check (angel / VC / LP profile).',
    'Students with an active student document or a .edu e-mail; the order needs approval.',
    'No. Campaign codes are not combinable; one code per quote.',
    e.city && e.dates ? `${e.city}, ${e.dates.replace('/', ' to ')}.` : null,
    'No. Flights, accommodation and visa are not included.',
    'Speakers are announced on the agenda; meeting a specific speaker is not guaranteed.',
    'Founder and Investor passes can apply for matchmaking; requests are reviewed and not guaranteed.',
    p.refund_demo ? `Demo policy: ${p.refund_demo}.` : null,
    'No. We cannot promise a meeting with any investor.',
    'Yes. The programme supports Turkish and English.',
  ];
  const cats = ['pricing', 'matchmaking', 'tickets', 'tickets', 'pricing', 'logistics', 'logistics', 'programme', 'matchmaking', 'refunds', 'matchmaking', 'language'];
  return (seed.faq_titles || []).map((q, i) => ({ faq_id: `faq_${String(i + 1).padStart(2, '0')}`, category: cats[i] || 'general', question: q, answer: answers[i] ?? null }));
}
function defaultAgenda(e) {
  const [d1, d2] = String(e.dates || '2027-05-15/2027-05-16').split('/');
  return (e.themes || []).map((theme, i) => ({ agenda_id: `ag_${i + 1}`, date: i < 2 ? d1 : d2, start: i % 2 ? '14:00' : '10:00', end: i % 2 ? '17:00' : '12:30', title: theme, track: theme }));
}
function defaultSlots(e) {
  const [d1] = String(e.dates || '2027-05-15/2027-05-16').split('/');
  return [1, 2, 3].map((i) => ({ slot_id: `slot_${i}`, date: d1, start: `${12 + i}:00`, kind: 'investor_matchmaking', request_only: true, capacity: 20, available: 20 }));
}

module.exports = { createTwin, defaultCustomer, lintGuarantee, lintTravel };
