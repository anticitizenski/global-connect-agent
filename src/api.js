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
