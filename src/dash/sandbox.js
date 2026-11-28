'use strict';
// Read-only window onto the organizers' sandbox for the mission-control dashboard.
//
// Safety contract (covered by test/dash-sandbox.test.js):
//  - the only way out to the network is guardedFetch(); it throws on every method except GET,
//  - the single exception is POST /dev/evaluate, and only when called through evaluate() below,
//    which holds a module-private token (nothing else in the process can produce it),
//  - /auth is never touched, the API key travels only in the Authorization header and is never
//    put in a URL, a log line or an error message.
// Politeness: every read is cached for at least 5 s, a token bucket caps the average at 27 requests
// per minute (the sandbox allows 600/min per key and our agent needs the rest), 429/Retry-After pauses
// all traffic and repeated 429s double the pause (up to 5 min), a network failure backs off (5 s → 60 s).

const EVALUATE_TOKEN = Symbol('dash.evaluate');
const DEFAULT_BASE_URL = 'https://hackathon.girisimciler.co/api/v1';

class ReadOnlyError extends Error {
  constructor(msg) { super(msg); this.name = 'ReadOnlyError'; this.code = 'READ_ONLY'; }
}

// Wraps a fetch implementation so that only GET can ever leave this process.
function guardedFetch(fetchImpl, { apiKey } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation required');
  return function readOnlyFetch(url, init = {}) {
    const method = String(init.method || 'GET').toUpperCase();
    const u = new URL(String(url));
    if (/\/auth(\/|$)/.test(u.pathname)) throw new ReadOnlyError('the dashboard never touches /auth');
    if (apiKey && String(url).includes(apiKey)) throw new ReadOnlyError('refusing to put a key in a URL');
    for (const k of u.searchParams.keys()) if (/key|token|secret|password/i.test(k)) throw new ReadOnlyError(`refusing URL parameter ${k}`);
    if (method === 'GET') {
      const { body: _drop, method: _m, ...rest } = init;
      return fetchImpl(u.href, { ...rest, method: 'GET' });
    }
    if (method === 'POST' && init[EVALUATE_TOKEN] === true && /\/dev\/evaluate$/.test(u.pathname)) {
      const { [EVALUATE_TOKEN]: _t, ...rest } = init;
      return fetchImpl(u.href, { ...rest, method: 'POST' });
    }
    throw new ReadOnlyError(`${method} ${u.pathname} refused: the dashboard is read-only`);
  };
}

function parseRetryAfter(value, now) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}

function scrub(text, apiKey) {
  let s = String(text || '');
  if (apiKey) s = s.split(apiKey).join('[key]');
  return s.replace(/Bearer\s+\S+/gi, 'Bearer [key]').slice(0, 300);
}

function createSandbox({
  baseUrl = DEFAULT_BASE_URL, apiKey = '', fetchImpl = globalThis.fetch, now = Date.now,
  minTtlMs = 5000, ratePerSec = 0.45, burst = 3, timeoutMs = 12000,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const base = String(baseUrl).replace(/\/+$/, '');
  const doFetch = guardedFetch(fetchImpl, { apiKey });
  const cache = new Map(); // key → { at, data, ttl }
  const inflight = new Map();
  let tokens = burst;
  let refilledAt = now();
  let pausedUntil = 0;
  let netFailures = 0;
  let rateStrikes = 0;
  const sentAt = []; // timestamps of the last minute of requests
  const st = { reachable: null, downSince: null, lastOkAt: null, lastError: null, lastErrorAt: null,
    requests: 0, cacheHits: 0, rateLimited: 0, pausedUntil: 0 };

  function refill() {
    const t = now();
    tokens = Math.min(burst, tokens + ((t - refilledAt) / 1000) * ratePerSec);
    refilledAt = t;
  }
  async function takeToken() {
    for (let i = 0; i < 50; i++) {
      refill();
      if (tokens >= 1) { tokens -= 1; return; }
      await sleep(Math.ceil(((1 - tokens) / ratePerSec) * 1000));
    }
    throw Object.assign(new Error('rate limiter wait exceeded'), { code: 'LOCAL_RATE' });
  }

  function headers() {
    const h = { accept: 'application/json' };
    if (apiKey) h.authorization = `Bearer ${apiKey}`;
    return h;
  }

  function markOk() {
    st.reachable = true; st.downSince = null; st.lastOkAt = now(); netFailures = 0;
  }
  function markFail(err, { network }) {
    st.lastError = scrub(err.message, apiKey); st.lastErrorAt = now();
    if (network) {
      if (st.reachable !== false) st.downSince = now();
      st.reachable = false;
      netFailures += 1;
      pausedUntil = Math.max(pausedUntil, now() + Math.min(60000, 5000 * 2 ** Math.min(4, netFailures - 1)));
      st.pausedUntil = pausedUntil;
    }
  }

  async function send(url, init) {
    st.requests += 1;
    const t = now();
    sentAt.push(t);
    while (sentAt.length && sentAt[0] < t - 60000) sentAt.shift();
    let res;
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (cause) {
      if (cause instanceof ReadOnlyError) throw cause;
      const err = Object.assign(new Error(`sandbox unreachable: ${scrub(cause && cause.message, apiKey)}`), { code: 'NETWORK', status: 0 });
      markFail(err, { network: true });
      throw err;
    }
    const text = await res.text().catch(() => '');
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.status === 429) {
      rateStrikes += 1;
      const asked = parseRetryAfter(res.headers.get('retry-after'), now()) ?? 15000;
      const wait = Math.min(300000, Math.max(1000, asked) * 2 ** Math.min(4, rateStrikes - 1));
      pausedUntil = Math.max(pausedUntil, now() + wait);
      st.pausedUntil = pausedUntil; st.rateLimited += 1;
      markOk(); // the server answered, so it is reachable
      const err = Object.assign(new Error('sandbox asked us to slow down (429)'), { code: 'RATE_LIMITED', status: 429 });
      st.lastError = err.message; st.lastErrorAt = now();
      throw err;
    }
    markOk();
    rateStrikes = 0;
    if (!res.ok) {
      const e = data && data.error && typeof data.error === 'object' ? data.error : {};
      const err = Object.assign(new Error(scrub(e.message || `HTTP ${res.status}`, apiKey)), { code: e.code || `HTTP_${res.status}`, status: res.status });
      st.lastError = `${err.code}: ${err.message}`; st.lastErrorAt = now();
      throw err;
    }
    return data;
  }

  function cacheKey(path, query) {
    const q = Object.entries(query || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')
      .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('&');
    return q ? `${path}?${q}` : path;
  }

  // GET with cache. A failure returns the last good copy when there is one (marked via lastResult).
  async function get(path, query = {}, { ttlMs = minTtlMs } = {}) {
    if (!String(path).startsWith('/')) throw new TypeError('path must start with /');
    const key = cacheKey(path, query);
    const ttl = Math.max(minTtlMs, ttlMs);
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) { st.cacheHits += 1; return hit.data; }
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      if (now() < pausedUntil) {
        if (hit) { st.cacheHits += 1; return hit.data; }
        throw Object.assign(new Error('sandbox paused (backing off)'), { code: 'PAUSED' });
      }
      await takeToken();
      const url = new URL(base + path);
      for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
      try {
        const data = await send(url.href, { method: 'GET', headers: headers() });
        cache.set(key, { at: now(), data });
        if (cache.size > 500) cache.delete(cache.keys().next().value);
        return data;
      } catch (err) {
        if (err instanceof ReadOnlyError) throw err;
        if (hit) return hit.data;
        throw err;
      }
    })();
    inflight.set(key, p);
    try { return await p; } finally { inflight.delete(key); }
  }

  // The one write-shaped call: POST /dev/evaluate. It only reads run state and returns scores.
  async function evaluate(body = {}) {
    if (now() < pausedUntil) throw Object.assign(new Error('sandbox paused (backing off), try again shortly'), { code: 'PAUSED' });
    await takeToken();
    const payload = JSON.stringify(body || {});
    return send(`${base}/dev/evaluate`, { method: 'POST', [EVALUATE_TOKEN]: true,
      headers: { ...headers(), 'content-type': 'application/json' }, body: payload });
  }

  return {
    get, evaluate,
    status: () => {
      const t = now();
      while (sentAt.length && sentAt[0] < t - 60000) sentAt.shift();
      return { ...st, pausedUntil, lastMinute: sentAt.length, ratePerMin: Math.round(ratePerSec * 60) };
    },
    clearCache: () => cache.clear(),
  };
}

module.exports = { createSandbox, guardedFetch, ReadOnlyError, parseRetryAfter, scrub, DEFAULT_BASE_URL };
