'use strict';
const { randomUUID } = require('node:crypto');

// Guessed organizer contract. Override this object in one place when docs arrive.
const API_PATHS = Object.freeze({
  simulate: '/simulations', sendMessage: '/messages', quote: '/quotes', confirmOrder: '/orders/confirm',
  upsertLead: '/leads', events: '/events', policies: '/policies',
});

class ApiError extends Error {
  constructor(status, body) { super(body?.error || `API HTTP ${status}`); this.name = 'ApiError'; this.status = status; this.body = body; }
}

function createApiClient({ baseUrl, apiKey, fetchImpl = globalThis.fetch, paths = API_PATHS, timeoutMs = 60000 } = {}) {
  if (!baseUrl) throw new Error('API baseUrl required');
  const config = { ...API_PATHS, ...paths };
  async function request(name, method, data, options = {}) {
    const key = method === 'GET' ? null : options.idempotencyKey || data?.idempotency_key || randomUUID();
    const url = new URL(baseUrl.replace(/\/$/, '') + config[name]);
    if (method === 'GET') for (const [k, v] of Object.entries(data || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    let timer;
    let httpStatus;
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url.href, { method, signal,
            headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
              ...(key ? { 'content-type': 'application/json', 'Idempotency-Key': key } : {}) },
            ...(method === 'GET' ? {} : { body: JSON.stringify(data || {}) }) });
          httpStatus = response.status;
          if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null));
          const body = await response.json();
          return body;
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => {
          controller.abort(); const error = new Error('API timeout'); error.name = 'TimeoutError'; reject(error);
        }, timeoutMs); }),
      ]);
    } catch (error) {
      if (httpStatus >= 400 && !error.status) error.status = httpStatus;
      // Expose the key even on timeout so a caller can explicitly reuse it. Never retry writes here.
      if (key) error.idempotencyKey = key;
      throw error;
    } finally { clearTimeout(timer); }
  }
  return {
    paths: Object.freeze(config),
    simulate: (body, opts) => request('simulate', 'POST', body, opts),
    sendMessage: (body, opts) => request('sendMessage', 'POST', body, opts),
    quote: (body, opts) => request('quote', 'POST', body, opts),
    confirmOrder: (body, opts) => request('confirmOrder', 'POST', body, opts),
    upsertLead: (body, opts) => request('upsertLead', 'POST', body, opts),
    getLead: (id, opts) => request('upsertLead', 'GET', { id }, opts),
    events: since => request('events', 'GET', { since }),
    policies: () => request('policies', 'GET'),
  };
}
// Serialize write/read pairs, including concurrent gateway actions. The outbox
// survives process restarts; retries reuse the saved key and exact snapshot.
const crmFlushes = new WeakMap();
function flushLeadTrail(store, api) {
  const previous = crmFlushes.get(store) || Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    let verified = 0;
    let entry;
    while ((entry = store.pendingCrm()[0])) {
      const detail = { action: entry.action, outbox_id: entry.id, key: entry.idem_key };
      try {
        if (!api?.upsertLead || !api?.getLead) throw new Error('CRM transport requires upsertLead and getLead');
        await api.upsertLead(entry.payload, { idempotencyKey: entry.idem_key });
        const response = await api.getLead(entry.lead_id);
        const stored = response?.lead ?? response;
        const fields = Object.keys(entry.payload).filter(key =>
          require('./store').digest({ value: stored?.[key] }) !== require('./store').digest({ value: entry.payload[key] }));
        if (fields.length) {
          store.appendLog({ lead_id: entry.lead_id, day: entry.day, kind: 'violation',
            detail: { ...detail, reason: 'crm_readback_mismatch', fields, expected: entry.payload, stored } });
          return { ok: false, reason: 'crm_readback_mismatch', verified, pending: store.pendingCrm().length };
        }
        store.verifyCrm(entry.id);
        store.appendLog({ lead_id: entry.lead_id, day: entry.day, kind: 'crm_verified', detail });
        verified++;
      } catch (error) {
        store.appendLog({ lead_id: entry.lead_id, day: entry.day, kind: 'violation',
          detail: { ...detail, reason: 'crm_sync_failed', error: error.message, status: error.status ?? null } });
        return { ok: false, reason: 'crm_sync_failed', verified, pending: store.pendingCrm().length };
      }
    }
    return { ok: true, verified, pending: 0 };
  });
  crmFlushes.set(store, pending);
  return pending;
}
module.exports = { createApiClient, API_PATHS, ApiError, flushLeadTrail };

// Organizer API v1. Legacy exports above remain compatible with the local simulator.
const LIVE_API_PATHS = Object.freeze({
  event: '/event', tickets: '/tickets', campaigns: '/campaigns', agenda: '/agenda', faq: '/faq',
  policies: '/policies', meetingSlots: '/meeting-slots', currentRun: '/runs/current',
  leads: '/leads', lead: '/leads/{id}', timeline: '/leads/{id}/timeline', activities: '/activities',
  events: '/events', messages: '/messages', message: '/messages/{id}',
  startSimulation: '/simulations/start', simulations: '/simulations', simulation: '/simulations/{id}',
  turn: '/simulations/{id}/turns', endSimulation: '/simulations/{id}/end',
  quote: '/quotes', hold: '/ticket-holds', confirmOrder: '/orders/confirm', orders: '/orders',
  eligibility: '/eligibility-requests', matchmaking: '/matchmaking-requests', evaluate: '/dev/evaluate',
});
class LiveApiError extends Error {
  constructor(status, body, headers) {
    const e = body?.error || {};
    super(e.message || `API HTTP ${status}`); this.name = 'LiveApiError';
    Object.assign(this, { status, code: e.code || 'HTTP_ERROR', retryable: !!e.retryable, details: e.details,
      requestId: e.request_id, retryAfterMs: null });
    const retry = headers?.get('retry-after');
    if (retry != null) this.retryAfterMs = /^\d+(\.\d+)?$/.test(retry)
      ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now());
  }
}
function createLiveApiClient({ baseUrl = process.env.GC_API_BASE_URL, apiKey = process.env.GC_API_KEY,
  fetchImpl = globalThis.fetch, paths = {}, timeoutMs = 15000, maxRetries = 2,
  concurrency = Number(process.env.GC_API_CONCURRENCY || 4), sleep = ms => new Promise(r => setTimeout(r, ms)), dryRun = false } = {}) {
  if (!baseUrl) throw new Error('GC_API_BASE_URL required');
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Invalid GC_API_CONCURRENCY');
  const config = Object.freeze({ ...LIVE_API_PATHS, ...paths });
  let active = 0; const queue = [];
  async function slot(fn) {
    if (active >= concurrency) await new Promise(resolve => queue.push(resolve)); else active++;
    try { return await fn(); } finally { if (queue.length) queue.shift()(); else active--; }
  }
  const stats = { requests: 0, rateLimit: null, remaining: null };
  async function request(name, method = 'GET', data, opts = {}) {
    if (!config[name]) throw new Error(`Unknown API route: ${name}`);
    if (dryRun && method !== 'GET') throw new Error('Dry run forbids writes');
    const key = method === 'GET' ? null : opts.idempotencyKey || randomUUID();
    if (key && !/^[\x21-\x7e]{1,255}$/.test(key)) throw new Error('Invalid Idempotency-Key');
    const path = config[name].replace('{id}', encodeURIComponent(opts.id || ''));
    const url = new URL(baseUrl.replace(/\/$/, '') + path);
    if (method === 'GET') for (const [k, v] of Object.entries(data || {})) if (v != null) url.searchParams.set(k, String(v));
    const started = performance.now();
    for (let attempt = 0; ; attempt++) {
      try {
        await opts.beforeAttempt?.();
        return await slot(async () => {
          // Permission callback runs AFTER queue admission, immediately before fetch.
          opts.beforeDispatch?.();
          const controller = new AbortController(); let timer;
          try {
            return await Promise.race([(async () => {
              stats.requests++;
              const response = await fetchImpl(url.href, { method,
                signal: opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal,
                headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
                  ...(key ? { 'content-type': 'application/json', 'Idempotency-Key': key } : {}),
                  ...(opts.version != null ? { 'If-Match': `"${opts.version}"` } : {}) },
                ...(method === 'GET' ? {} : { body: JSON.stringify(data || {}) }) });
              stats.rateLimit = response.headers.get('x-ratelimit-limit');
              stats.remaining = response.headers.get('x-ratelimit-remaining');
              const body = await response.json().catch(() => null);
              if (!response.ok) throw new LiveApiError(response.status, body, response.headers);
              return body;
            })(), new Promise((_, reject) => { timer = setTimeout(() => {
              controller.abort(); const e = new Error('API timeout'); e.name = 'TimeoutError'; reject(e);
            }, opts.timeoutMs ?? timeoutMs); })]);
          } finally { clearTimeout(timer); }
        });
      } catch (caught) {
        let error=caught;
        if(!caught.status&&!caught.local) {
          error=new LiveApiError(0,{error:{code:caught.name==='TimeoutError'?'API_TIMEOUT':'TRANSPORT_ERROR',message:caught.message,retryable:false}});
          error.name=caught.name==='TimeoutError'?'TimeoutError':'LiveApiError';
          error.cause=caught;
        }
        error.idempotencyKey = key;
        if (key && !error.status && !error.local) error.uncertain = true;
        const retry = error.status === 429 || error.status === 503 || error.code === 'IDEMPOTENCY_IN_PROGRESS';
        if (!retry || attempt >= maxRetries || !Number.isFinite(error.retryAfterMs)) throw error;
        if(opts.maxElapsedMs!=null&&performance.now()-started+error.retryAfterMs>=opts.maxElapsedMs)throw error;
        await sleep(error.retryAfterMs); // never change key/payload; other errors are caller-owned
      }
    }
  }
  const api = { paths: config, request, stats };
  for (const name of ['event','tickets','campaigns','agenda','faq','policies','meetingSlots','currentRun','leads','events','messages','simulations','orders'])
    api[name] = (query, opts) => request(name, 'GET', query, opts);
  for (const [name, route] of Object.entries({ getLead: 'lead', getSimulation: 'simulation', getMessage: 'message', timeline: 'timeline' }))
    api[name] = (id, query, opts = {}) => request(route, 'GET', query, { ...opts, id });
  for (const name of ['startSimulation','quote','hold','confirmOrder','eligibility','matchmaking','evaluate'])
    api[name] = (body, opts) => request(name, 'POST', body, opts);
  api.sendMessage = (body, opts) => request('messages', 'POST', body, opts);
  api.activity = (body, opts) => request('activities', 'POST', body, opts);
  api.patchLead = (id, body, opts) => request('lead', 'PATCH', body, { ...opts, id });
  api.turn = (id, body, opts) => request('turn', 'POST', body, { ...opts, id });
  api.endSimulation = (id, body, opts) => request('endSimulation', 'POST', body, { ...opts, id });
  api.all = async (name, query = {}) => {
    const result = []; let cursor;
    do { const page = await api[name]({ ...query, limit: 200, cursor }); result.push(...page.data);
      if (page.has_more && (!page.next_cursor || page.next_cursor === cursor)) throw new Error('Nonadvancing pagination');
      cursor = page.has_more ? page.next_cursor : null;
    } while (cursor);
    return result;
  };
  return api;
}
Object.assign(module.exports, { createLegacyApiClient: createApiClient, LEGACY_API_PATHS: API_PATHS,
  createLiveApiClient, LIVE_API_PATHS, LiveApiError });
