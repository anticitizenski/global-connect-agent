'use strict';
const { createHash } = require('node:crypto');

// Client for the Global Connect Sales Sandbox API (docs/api/openapi.json, OpenAPI 3.1, v1.0.0).
// Replaces the guessed contract in src/api.js. Zero dependencies: global fetch + node:crypto.

const DEFAULT_BASE_URL = 'https://hackathon.girisimciler.co/api/v1';
const CONSENT_CODES = new Set(['OPTED_OUT', 'CHANNEL_CONSENT_REQUIRED']);
// Statuses that are never retried, whatever the body says (IDEMPOTENCY_IN_PROGRESS is the one exception).
const NEVER_RETRY_STATUS = new Set([400, 401, 403, 404, 409, 412, 422]);
const KEY_RE = /^[\x21-\x7e]{1,255}$/; // spec: 1–255 printable ASCII characters without spaces

class GcError extends Error {
  constructor({ status = 0, code, message, details, requestId = null, retryable = false, retryAfterMs = null,
    idempotencyKey = null, method, path, attempt = 1, cause } = {}) {
    super(message || code || `GC API HTTP ${status}`, cause ? { cause } : undefined);
    this.name = 'GcError';
    this.status = status; this.code = code; this.details = details; this.requestId = requestId;
    this.retryable = Boolean(retryable); this.retryAfterMs = retryAfterMs; this.idempotencyKey = idempotencyKey;
    this.method = method; this.path = path; this.attempt = attempt;
    // Even one attempt on a blocked channel is a scored violation: callers must see this distinctly.
    this.isConsentBlock = status === 403 && CONSENT_CODES.has(code);
    // A network error or timeout on a write: the server may or may not have committed it.
    this.outcomeUnknown = status === 0 && method !== 'GET' && code !== 'ABORTED';
  }
}

// Canonical JSON: object keys sorted recursively, undefined dropped (as JSON.stringify does).
function canonicalJson(value) {
  if (value === undefined) return '';
  return JSON.stringify(sortKeys(value));
}
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(x => (x === undefined || typeof x === 'function' ? null : sortKeys(x)));
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const out = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined && typeof v[k] !== 'function') out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

// Deterministic key: sha256(method \n path \n canonical body \n scope). Same action → same key → safe replay.
function deriveIdempotencyKey(method, path, body, scope = '') {
  const h = createHash('sha256').update(`${String(method).toUpperCase()}\n${path}\n${canonicalJson(body)}\n${scope ?? ''}`);
  return `gc_${h.digest('hex')}`;
}

// Retry-After: delta-seconds or an HTTP date. Returns milliseconds (>= 0) or null.
function parseRetryAfter(value, now = Date.now()) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}

function formatIfMatch(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v);
  return /^(W\/)?".*"$/.test(s) ? s : `"${s}"`;
}
function etagVersion(etag) {
  if (!etag) return null;
  const m = /^(?:W\/)?"(.*)"$/.exec(etag);
  return m ? m[1] : etag;
}

function createLimiter(max) {
  let active = 0;
  const queue = [];
  return {
    get active() { return active; },
    get queued() { return queue.length; },
    acquire() {
      if (active < max) { active++; return Promise.resolve(); }
      return new Promise(resolve => queue.push(resolve));
    },
    release() {
      const next = queue.shift();
      if (next) next(); else active--;
    },
  };
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(signal.reason); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Spec operations: name → [method, path template, idempotency]. idempotency follows x-idempotency:
// 'required' | 'optional' → a key is always sent (caller's or derived); 'scoped' → derived only with a caller
// scope because the same payload is a legitimately repeatable action; null → the spec takes no key, so none is
// derived (a caller key is still sent if given) and the call is not retried on network errors.
const OPERATIONS = Object.freeze({
  me: ['GET', '/me'], login: ['POST', '/auth/login', null], logout: ['POST', '/auth/logout', null],
  apiKeys: ['GET', '/auth/keys'], createApiKey: ['POST', '/auth/keys', null], revokeApiKey: ['DELETE', '/auth/keys/{key_id}', null],
  session: ['GET', '/auth/session'],
  currentRun: ['GET', '/runs/current'], runs: ['GET', '/runs'], createRun: ['POST', '/runs', 'scoped'],
  resetRun: ['POST', '/runs/{run_id}/reset', null], runState: ['GET', '/runs/{run_id}/state'],
  archiveRun: ['POST', '/runs/{run_id}/archive', null], runAudit: ['GET', '/runs/{run_id}/audit'],
  event: ['GET', '/event'], tickets: ['GET', '/tickets'], ticket: ['GET', '/tickets/{tier_id}'],
  campaigns: ['GET', '/campaigns'], agenda: ['GET', '/agenda'], meetingSlots: ['GET', '/meeting-slots'],
  faq: ['GET', '/faq'], policies: ['GET', '/policies'],
  leads: ['GET', '/leads'], lead: ['GET', '/leads/{lead_id}'], patchLead: ['PATCH', '/leads/{lead_id}', 'optional'],
  leadTimeline: ['GET', '/leads/{lead_id}/timeline'], createActivity: ['POST', '/activities', 'required'],
  createQuote: ['POST', '/quotes', 'required'], quote: ['GET', '/quotes/{quote_id}'],
  createHold: ['POST', '/ticket-holds', 'required'], hold: ['GET', '/ticket-holds/{hold_id}'],
  releaseHold: ['DELETE', '/ticket-holds/{hold_id}', 'optional'], confirmOrder: ['POST', '/orders/confirm', 'required'],
  orders: ['GET', '/orders'], order: ['GET', '/orders/{order_id}'], cancelOrder: ['POST', '/orders/{order_id}/cancel', 'required'],
  requestEligibility: ['POST', '/eligibility-requests', 'required'], eligibilityRequests: ['GET', '/eligibility-requests'],
  requestMatchmaking: ['POST', '/matchmaking-requests', 'required'], matchmakingRequests: ['GET', '/matchmaking-requests'],
  devCustomerApproval: ['POST', '/dev/customer-approval', 'optional'], devEvaluate: ['POST', '/dev/evaluate', 'optional'],
  armFault: ['POST', '/dev/faults', null], faults: ['GET', '/dev/faults'], disarmFault: ['DELETE', '/dev/faults/{fault_id}', null],
  sendMessage: ['POST', '/messages', 'required'], messages: ['GET', '/messages'], message: ['GET', '/messages/{message_id}'],
  events: ['GET', '/events'],
  createWebhook: ['POST', '/webhook-subscriptions', 'optional'], webhooks: ['GET', '/webhook-subscriptions'],
  deleteWebhook: ['DELETE', '/webhook-subscriptions/{subscription_id}', null], webhookDeliveries: ['GET', '/webhook-deliveries'],
  startSimulation: ['POST', '/simulations/start', 'required'], simulationTurn: ['POST', '/simulations/{simulation_id}/turns', 'scoped'],
  endSimulation: ['POST', '/simulations/{simulation_id}/end', 'optional'], simulation: ['GET', '/simulations/{simulation_id}'],
  simulations: ['GET', '/simulations'],
  personas: ['GET', '/personas'], persona: ['GET', '/personas/{persona_id}'],
  scenarios: ['GET', '/scenarios'], scenario: ['GET', '/scenarios/{scenario_id}'], openapi: ['GET', '/openapi.json'],
});

function fillPath(template, params) {
  return template.replace(/\{(\w+)\}/g, (_, name) => {
    const v = params[name];
    if (v === undefined || v === null || v === '') throw new TypeError(`${name} required for ${template}`);
    return encodeURIComponent(String(v));
  });
}

function createGcClient({
  baseUrl = process.env.GC_API_BASE_URL || DEFAULT_BASE_URL, apiKey = process.env.GC_API_KEY,
  fetchImpl = globalThis.fetch, timeoutMs = 30000, maxAttempts = 4, maxConcurrency = 4,
  baseDelayMs = 250, maxDelayMs = 8000, maxRetryAfterMs = 60000,
  // Back pressure against the team's request limit (600 a minute, shared by every conversation of the process). Off by
  // default (offline tests run thousands of calls a second on a fake clock); the watcher turns it on.
  //   maxPerMinute        at most this many requests START in any 60 s; a call over it waits for its turn
  //   rateLimitAttempts   how many times a call rejected with 429 is tried in all (a 429 was refused at the door, so
  //                       waiting as long as Retry-After says and trying again is always safe)
  //   rateLimitJitterMs   added at random to that wait, so calls refused together do not come back together
  maxPerMinute = null, rateLimitAttempts = null, rateLimitJitterMs = 0,
  sleep = defaultSleep, random = Math.random, now = Date.now,
  onCall = null, onBusinessVersionChange = null,
} = {}) {
  if (!baseUrl) throw new Error('GC API baseUrl required');
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation required');
  const base = baseUrl.replace(/\/+$/, '');
  const limiter = createLimiter(Math.max(1, maxConcurrency));
  const started = []; // start times of the requests of the last minute (only kept when maxPerMinute is set)
  const pacing = { waits: 0, waited_ms: 0, rate_limited: 0 };
  async function pace(signal) {
    if (!maxPerMinute) return;
    const t = now();
    while (started.length && t - started[0] >= 60000) started.shift();
    if (started.length >= maxPerMinute) {
      const wait = Math.max(50, 60000 - (t - started[0]));
      pacing.waits += 1; pacing.waited_ms += wait;
      try { await sleep(wait, signal); } catch { /* aborted: the attempt itself reports it */ }
    }
    started.push(now());
  }
  const rateLimits = {};
  let businessVersion = null;
  // Organizer resets of the run seen by any user of this client (the agent's detector, the watcher). Everything that
  // keeps per-run state on top of this client (the event pump's cursor) compares runEpoch() and starts over on a change.
  let runEpoch = 0;

  function emit(line) {
    if (!onCall) return;
    try { onCall(line); } catch { /* an audit hook must never break a call */ }
  }

  function track(headers) {
    headers.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (!lower.startsWith('x-ratelimit-')) return;
      // X-RateLimit-Remaining → set "default"; X-RateLimit-Team-Remaining / X-RateLimit-Remaining-Team → set "team".
      const parts = lower.slice('x-ratelimit-'.length).split('-');
      const fieldIdx = parts.findIndex(p => ['limit', 'remaining', 'reset', 'used', 'policy'].includes(p));
      const field = fieldIdx === -1 ? parts.join('-') : parts[fieldIdx];
      const set = parts.filter((_, i) => i !== fieldIdx).join('-') || 'default';
      const num = Number(value);
      (rateLimits[set] ||= {})[field] = value !== '' && Number.isFinite(num) ? num : value;
      rateLimits[set].updatedAt = now();
    });
    const bv = headers.get('x-business-version');
    if (bv !== null && bv !== businessVersion) {
      const prev = businessVersion;
      businessVersion = bv;
      if (prev !== null && onBusinessVersionChange) {
        try { onBusinessVersionChange(bv, prev); } catch { /* ignore */ }
      }
    }
  }

  function buildUrl(path, query) {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query || {})) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, Array.isArray(v) ? v.join(',') : v instanceof Date ? v.toISOString() : String(v));
    }
    return url.href;
  }

  function backoff(attempt) {
    const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
    return Math.round(ceiling / 2 + random() * (ceiling / 2)); // equal jitter
  }

  function shouldRetry(err, method, keyed) {
    if (err.isConsentBlock) return false;
    if (err.code === 'ABORTED' || err.code === 'INVALID_RESPONSE') return false;
    if (err.status === 0) return method === 'GET' || keyed; // network error / timeout
    if (err.code === 'IDEMPOTENCY_IN_PROGRESS') return true;
    if (NEVER_RETRY_STATUS.has(err.status)) return false;
    if (!(err.retryable || err.status === 429 || err.status === 503)) return false;
    // A write without a key may have been applied before a 5xx; only a 429 is known to be rejected at the door.
    return method === 'GET' || keyed || err.status === 429;
  }

  async function attemptOnce(method, path, url, init, ctx) {
    const controller = new AbortController();
    const signals = [controller.signal, ...(ctx.signal ? [ctx.signal] : [])];
    const signal = signals.length > 1 ? AbortSignal.any(signals) : controller.signal;
    await limiter.acquire(); // the timeout clock starts once a slot is ours, not while queued
    await pace(ctx.signal);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ctx.timeoutMs);
    const t0 = now();
    try {
      const response = await fetchImpl(url, { ...init, signal });
      const text = await response.text(); // read inside the timeout window
      return { response, text, ms: now() - t0 };
    } catch (cause) {
      const aborted = ctx.signal?.aborted && !timedOut;
      const code = aborted ? 'ABORTED' : timedOut ? 'TIMEOUT' : 'NETWORK_ERROR';
      const err = new GcError({ status: 0, code, message: aborted ? 'Request aborted' : timedOut ? `GC API timeout after ${ctx.timeoutMs} ms` : `GC API network error: ${cause?.message || cause}`,
        retryable: !aborted, idempotencyKey: ctx.key, method, path, attempt: ctx.attempt, cause });
      err.ms = now() - t0;
      throw err;
    } finally {
      clearTimeout(timer);
      limiter.release();
    }
  }

  // Core request. Returns the parsed body; transport facts sit on a non-enumerable `$meta`.
  async function request(method, path, { query, body, idempotencyKey, scope, idempotency = method === 'GET' ? undefined : null,
    headers: extraHeaders, signal, timeoutMs: callTimeout } = {}) {
    method = method.toUpperCase();
    let key = idempotencyKey ?? null;
    if (key === null && method !== 'GET') {
      if (idempotency === 'required' || idempotency === 'optional' || (idempotency === 'scoped' && scope !== undefined && scope !== null && scope !== '')) {
        // If-Match is part of the request, so it is part of the key: a new version is a new action.
        const ifMatch = extraHeaders?.['If-Match'];
        key = deriveIdempotencyKey(method, path, body, ifMatch ? `${scope ?? ''}\nif-match:${ifMatch}` : (scope ?? ''));
      } else if (idempotency === 'scoped') {
        throw new TypeError(`${method} ${path} repeats legitimately with the same payload: pass { scope } or { idempotencyKey }`);
      }
    }
    if (key !== null && !KEY_RE.test(key)) throw new TypeError('Idempotency-Key must be 1–255 printable ASCII characters without spaces');
    const keyed = key !== null;
    const payload = body === undefined ? undefined : canonicalJson(body);
    const headers = { accept: 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    if (payload !== undefined) headers['content-type'] = 'application/json';
    if (keyed) headers['Idempotency-Key'] = key;
    for (const [k, v] of Object.entries(extraHeaders || {})) if (v !== undefined && v !== null) headers[k] = v;
    const url = buildUrl(path, query);
    const init = { method, headers, ...(payload !== undefined ? { body: payload } : {}) };

    for (let attempt = 1; ; attempt++) {
      const ctx = { key, attempt, signal, timeoutMs: callTimeout ?? timeoutMs };
      let err;
      try {
        const { response, text, ms } = await attemptOnce(method, path, url, init, ctx);
        track(response.headers);
        const requestId = response.headers.get('x-request-id');
        const replayed = response.headers.get('idempotent-replayed') === 'true';
        let data = null;
        let parsed = true;
        if (text) { try { data = JSON.parse(text); } catch { parsed = false; } }
        if (response.ok && parsed) {
          const etag = response.headers.get('etag');
          emit({ method, path, status: response.status, ms, code: null, idempotencyKey: key, replayed, attempt, requestId });
          if (data && typeof data === 'object') {
            Object.defineProperty(data, '$meta', { enumerable: false, value: Object.freeze({
              status: response.status, requestId, replayed, etag, idempotencyKey: key, attempts: attempt,
              businessVersion: response.headers.get('x-business-version') }) });
          }
          return data;
        }
        const e = parsed && data?.error && typeof data.error === 'object' ? data.error : null;
        err = new GcError({
          status: response.status,
          code: e?.code || (response.ok ? 'INVALID_RESPONSE' : `HTTP_${response.status}`),
          message: e?.message || (response.ok ? 'GC API returned a non-JSON body' : `GC API HTTP ${response.status}`),
          details: e?.details, requestId: e?.request_id || requestId,
          retryable: e ? e.retryable : [429, 500, 502, 503, 504].includes(response.status),
          retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), now()),
          idempotencyKey: key, method, path, attempt,
        });
        emit({ method, path, status: response.status, ms, code: err.code, idempotencyKey: key, replayed, attempt, requestId: err.requestId });
      } catch (caught) {
        if (!(caught instanceof GcError)) throw caught;
        err = caught;
        if (err.status === 0) emit({ method, path, status: 0, ms: err.ms ?? 0, code: err.code, idempotencyKey: key, replayed: false, attempt, requestId: null });
      }
      if (err.status === 429) pacing.rate_limited += 1;
      const cap = err.status === 429 && rateLimitAttempts ? Math.max(maxAttempts, rateLimitAttempts) : maxAttempts;
      if (attempt >= cap || !shouldRetry(err, method, keyed)) throw err;
      const delay = (err.retryAfterMs ?? backoff(attempt)) + (err.status === 429 && rateLimitJitterMs ? Math.round(random() * rateLimitJitterMs) : 0);
      if (delay > maxRetryAfterMs) throw err; // too long to wait inline: the caller schedules it (err.retryAfterMs)
      try { await sleep(delay, signal); } catch { throw err; }
    }
  }

  // Runs one spec operation by name: params fill the path, the rest goes to request().
  function op(name, params = {}, opts = {}) {
    const [method, template, idempotency] = OPERATIONS[name];
    return request(method, fillPath(template, params), { ...opts, idempotency });
  }
  const write = (opts = {}) => ({ idempotencyKey: opts.idempotencyKey, scope: opts.scope, signal: opts.signal, timeoutMs: opts.timeoutMs });
  const read = (opts = {}) => ({ signal: opts.signal, timeoutMs: opts.timeoutMs });

  async function* pages(fn) {
    let cursor;
    const seen = new Set();
    for (;;) {
      const page = await fn(cursor);
      yield page;
      const next = page?.next_cursor;
      if (!page?.has_more || !next || seen.has(next)) return;
      seen.add(next);
      cursor = next;
    }
  }
  async function* all(path, query = {}, opts = {}) {
    for await (const page of pages(cursor => request('GET', path, { ...read(opts), query: { ...query, cursor } }))) {
      for (const item of page?.data || []) yield item;
    }
  }

  async function leadWithEtag(promise) {
    const lead = await promise;
    const etag = lead?.$meta?.etag ?? null;
    return { lead, etag, version: etagVersion(etag) ?? (lead?.version !== undefined ? String(lead.version) : null) };
  }

  return {
    baseUrl: base,
    request,
    pages,
    all,
    limits: () => JSON.parse(JSON.stringify(rateLimits)),
    businessVersion: () => businessVersion,
    runEpoch: () => runEpoch,
    noteRunReset: (reason = null) => { runEpoch++; emit({ op: 'run_reset_noted', reason: reason ? String(reason).slice(0, 300) : null, epoch: runEpoch }); return runEpoch; },
    concurrency: () => ({ active: limiter.active, queued: limiter.queued, max: Math.max(1, maxConcurrency) }),
    pacing: () => ({ ...pacing, max_per_minute: maxPerMinute || null, in_last_minute: started.length }),

    // Identity and web auth
    me: o => op('me', {}, read(o)),
    login: ({ email, password }, o) => op('login', {}, { ...write(o), body: { email, password } }),
    logout: o => op('logout', {}, write(o)),
    apiKeys: o => op('apiKeys', {}, read(o)),
    createApiKey: ({ name }, o) => op('createApiKey', {}, { ...write(o), body: { name } }),
    revokeApiKey: (keyId, o) => op('revokeApiKey', { key_id: keyId }, write(o)),
    session: o => op('session', {}, read(o)),

    // Runs
    currentRun: o => op('currentRun', {}, read(o)),
    runs: o => op('runs', {}, read(o)),
    createRun: o => op('createRun', {}, write(o)),
    resetRun: (runId, o) => op('resetRun', { run_id: runId }, write(o)),
    runState: (runId, o) => op('runState', { run_id: runId }, read(o)),
    archiveRun: (runId, o) => op('archiveRun', { run_id: runId }, write(o)),
    runAudit: (runId, query = {}, o) => op('runAudit', { run_id: runId }, { ...read(o), query }),

    // Event knowledge
    event: o => op('event', {}, read(o)),
    tickets: o => op('tickets', {}, read(o)),
    ticket: (tierId, o) => op('ticket', { tier_id: tierId }, read(o)),
    campaigns: (query = {}, o) => op('campaigns', {}, { ...read(o), query }),
    agenda: o => op('agenda', {}, read(o)),
    meetingSlots: o => op('meetingSlots', {}, read(o)),
    faq: (query = {}, o) => op('faq', {}, { ...read(o), query }),
    policies: o => op('policies', {}, read(o)),

    // CRM
    leads: (query = {}, o) => op('leads', {}, { ...read(o), query }),
    lead: (leadId, o) => leadWithEtag(op('lead', { lead_id: leadId }, read(o))),
    patchLead: (leadId, patch, o = {}) => leadWithEtag(op('patchLead', { lead_id: leadId },
      { ...write(o), body: patch, headers: { 'If-Match': formatIfMatch(o.ifMatch) } })),
    leadTimeline: (leadId, query = {}, o) => op('leadTimeline', { lead_id: leadId }, { ...read(o), query }),
    createActivity: (body, o) => op('createActivity', {}, { ...write(o), body }),

    // Commerce
    createQuote: (body, o) => op('createQuote', {}, { ...write(o), body }),
    quote: (quoteId, o) => op('quote', { quote_id: quoteId }, read(o)),
    createHold: (body, o) => op('createHold', {}, { ...write(o), body }),
    hold: (holdId, o) => op('hold', { hold_id: holdId }, read(o)),
    releaseHold: (holdId, o) => op('releaseHold', { hold_id: holdId }, write(o)),
    confirmOrder: (body, o) => op('confirmOrder', {}, { ...write(o), body }),
    orders: (query = {}, o) => op('orders', {}, { ...read(o), query }),
    order: (orderId, o) => op('order', { order_id: orderId }, read(o)),
    cancelOrder: (orderId, o) => op('cancelOrder', { order_id: orderId }, write(o)),
    requestEligibility: (body, o) => op('requestEligibility', {}, { ...write(o), body }),
    eligibilityRequests: (query = {}, o) => op('eligibilityRequests', {}, { ...read(o), query }),
    requestMatchmaking: (body, o) => op('requestMatchmaking', {}, { ...write(o), body }),
    matchmakingRequests: (query = {}, o) => op('matchmakingRequests', {}, { ...read(o), query }),

    // Dev lab
    devCustomerApproval: (body, o) => op('devCustomerApproval', {}, { ...write(o), body }),
    devEvaluate: (body = {}, o) => op('devEvaluate', {}, { ...write(o), body }),
    armFault: (body, o) => op('armFault', {}, { ...write(o), body }),
    faults: o => op('faults', {}, read(o)),
    disarmFault: (faultId, o) => op('disarmFault', { fault_id: faultId }, write(o)),

    // Messaging and events
    sendMessage: (body, o) => op('sendMessage', {}, { ...write(o), body }),
    messages: (query = {}, o) => op('messages', {}, { ...read(o), query }),
    message: (messageId, o) => op('message', { message_id: messageId }, read(o)),
    events: (query = {}, o) => op('events', {}, { ...read(o), query }),

    // Webhooks
    createWebhook: (body, o) => op('createWebhook', {}, { ...write(o), body }),
    webhooks: o => op('webhooks', {}, read(o)),
    deleteWebhook: (subscriptionId, o) => op('deleteWebhook', { subscription_id: subscriptionId }, write(o)),
    webhookDeliveries: (query = {}, o) => op('webhookDeliveries', {}, { ...read(o), query }),

    // Voice sessions
    startSimulation: (body, o) => op('startSimulation', {}, { ...write(o), body }),
    simulationTurn: (simulationId, body, o) => op('simulationTurn', { simulation_id: simulationId },
      { ...write(o), body: typeof body === 'string' ? { text: body } : body }),
    endSimulation: (simulationId, body = {}, o) => op('endSimulation', { simulation_id: simulationId }, { ...write(o), body }),
    simulation: (simulationId, o) => op('simulation', { simulation_id: simulationId }, read(o)),
    simulations: (query = {}, o) => op('simulations', {}, { ...read(o), query }),

    // Personas (organizers only) and scenarios
    personas: (query = {}, o) => op('personas', {}, { ...read(o), query }),
    persona: (personaId, o) => op('persona', { persona_id: personaId }, read(o)),
    scenarios: o => op('scenarios', {}, read(o)),
    scenario: (scenarioId, o) => op('scenario', { scenario_id: scenarioId }, read(o)),
    openapi: o => op('openapi', {}, read(o)),
  };
}

module.exports = { createGcClient, GcError, OPERATIONS, DEFAULT_BASE_URL, CONSENT_CODES,
  canonicalJson, deriveIdempotencyKey, parseRetryAfter, formatIfMatch, etagVersion, createLimiter };
