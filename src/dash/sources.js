'use strict';
// Where the sandbox data comes from: a gentle live poller (GET only, through sandbox.js) or the
// offline demo source built from saved fixtures. Both expose the same interface:
//   snapshot() → { mode, run, state, audit (array | null), leads, tickets, orders, events, simulations, scenarios, refreshed, errors }
//   simulation(id) → Promise<session with turns | null>,  messages(leadId) → Promise<Message[] | null>
//   status() → sandbox reachability,  firstPermissions: Map lead → permissions when first seen
//   evaluate() → Promise<report>  (live only: the single POST, /dev/evaluate)

const fs = require('node:fs');
const path = require('node:path');
const { arr } = require('./data');

const MAX_EVENTS = 6000;
// On first start, read only this many of the newest events instead of paging the whole run.
const TAIL_EVENTS = 1000;

// The sandbox cursor is base64url of {"seq":N} (seen in live responses). Used only to skip
// straight to the tail on first start; if the server rejects it we fall back to the beginning.
function cursorForSeq(seq) {
  return Buffer.from(JSON.stringify({ seq })).toString('base64url');
}

function createEventLog() {
  const byId = new Map();
  let list = [];
  let dirty = false;
  return {
    add(events) {
      let added = 0;
      for (const e of events || []) {
        if (!e || !e.event_id || byId.has(e.event_id)) continue; // at-least-once delivery: dedupe by event_id
        byId.set(e.event_id, e);
        list.push(e);
        added += 1;
      }
      if (added) dirty = true;
      return added;
    },
    all() {
      if (dirty) {
        list.sort((a, b) => (Number(a.sequence) || 0) - (Number(b.sequence) || 0));
        if (list.length > MAX_EVENTS) { for (const e of list.splice(0, list.length - MAX_EVENTS)) byId.delete(e.event_id); }
        dirty = false;
      }
      return list;
    },
    clear() { byId.clear(); list = []; dirty = false; },
    size: () => byId.size,
    maxSeq: () => { let m = 0; for (const e of list) { const s = Number(e.sequence); if (s > m) m = s; } return m; },
  };
}

function rememberPermissions(map, leads) {
  for (const l of arr(leads)) {
    const id = l.id || l.lead_id;
    if (id && l.permissions && !map.has(id)) map.set(id, { ...l.permissions });
  }
}

// ---------------------------------------------------------------- live

function createLiveSource({ sandbox, now = Date.now, tickMs = 1000, log = () => {} }) {
  const events = createEventLog();
  const firstPermissions = new Map();
  const finishedSims = new Map();
  const data = { run: null, state: null, audit: null, leads: null, tickets: null, orders: null, simulations: null, scenarios: null };
  const refreshed = {};
  const errors = {};
  let cursor = null;
  let tailTried = false;
  let eventsMore = false;
  let catchUpPages = 0;
  let timer = null;
  let running = false;

  const runId = () => data.run && (data.run.run_id || data.run.id);
  function startOver() {
    events.clear(); cursor = null; tailTried = false; eventsMore = false; catchUpPages = 0;
    firstPermissions.clear(); data.audit = null; finishedSims.clear(); failures.clear();
    if (data.state) rememberPermissions(firstPermissions, data.state.leads);
    due.set('events', 0); due.set('audit', 0);
  }

  async function pullEvents() {
    if (!cursor && !tailTried) {
      tailTried = true;
      const last = Number(data.state && data.state.last_event_sequence);
      if (Number.isFinite(last) && last > TAIL_EVENTS) cursor = cursorForSeq(last - TAIL_EVENTS);
    }
    let page;
    try {
      page = await sandbox.get('/events', { after: cursor || undefined, limit: 200 }, { ttlMs: 5000 });
    } catch (err) {
      if (cursor && err.status >= 400 && err.status < 500 && err.status !== 429 && catchUpPages === 0 && !events.size()) { cursor = null; } // crafted tail cursor refused
      throw err;
    }
    events.add(arr(page));
    const next = page && page.next_cursor;
    eventsMore = Boolean(page && page.has_more && next && next !== cursor);
    catchUpPages = eventsMore ? catchUpPages + 1 : 0;
    if (next) cursor = next;
    // The sandbox's own hint: never poll faster than poll_after_ms.
    const hint = Number(page && page.poll_after_ms);
    if (Number.isFinite(hint) && hint > 0) {
      const t = tasks.find((x) => x.name === 'events');
      due.set('events', Math.max(due.get('events'), now() + Math.min(60000, Math.max(hint, eventsMore ? 0 : t.every))));
    }
  }

  async function pullAudit() {
    const id = runId();
    if (!id) return;
    const out = [];
    let c;
    for (let i = 0; i < 3; i++) {
      const page = await sandbox.get(`/runs/${encodeURIComponent(id)}/audit`, { limit: 200, cursor: c }, { ttlMs: 60000 });
      out.push(...arr(page));
      if (!page || !page.has_more || !page.next_cursor || page.next_cursor === c) break;
      c = page.next_cursor;
    }
    data.audit = out;
  }

  const tasks = [
    { name: 'run', every: 60000, fn: async () => {
      const r = await sandbox.get('/runs/current', {}, { ttlMs: 60000 });
      const before = runId();
      data.run = r;
      if (before && runId() && before !== runId()) { startOver(); log(`run changed ${before} → ${runId()}`); }
    } },
    { name: 'state', every: 10000, needsRun: true, fn: async () => {
      data.state = await sandbox.get(`/runs/${encodeURIComponent(runId())}/state`, {}, { ttlMs: 10000 });
      // POST /runs/{id}/reset keeps the run id but restarts the event sequence: start the feed over.
      const last = Number(data.state && data.state.last_event_sequence);
      if (Number.isFinite(last) && events.size() && events.maxSeq() > last) { startOver(); log(`run ${runId()} was reset (event sequence ${last})`); }
      rememberPermissions(firstPermissions, data.state && data.state.leads);
    } },
    { name: 'events', every: 10000, fn: pullEvents },
    { name: 'audit', every: 60000, needsRun: true, fn: pullAudit },
    { name: 'leads', every: 60000, fn: async () => {
      data.leads = arr(await sandbox.get('/leads', { limit: 200 }, { ttlMs: 60000 }));
      rememberPermissions(firstPermissions, data.leads);
    } },
    { name: 'orders', every: 60000, fn: async () => { data.orders = arr(await sandbox.get('/orders', { limit: 200 }, { ttlMs: 60000 })); } },
    { name: 'tickets', every: 120000, fn: async () => { data.tickets = arr(await sandbox.get('/tickets', {}, { ttlMs: 120000 })); } },
    { name: 'simulations', every: 30000, fn: async () => { data.simulations = arr(await sandbox.get('/simulations', { limit: 50 }, { ttlMs: 30000 })); } },
    { name: 'scenarios', every: 600000, fn: async () => { data.scenarios = arr(await sandbox.get('/scenarios', {}, { ttlMs: 600000 })); } },
  ];
  const due = new Map(tasks.map((t) => [t.name, 0]));

  async function tick() {
    if (running) return;
    running = true;
    try {
      for (const t of tasks) {
        const t0 = now();
        const forceEvents = t.name === 'events' && eventsMore && catchUpPages < 30;
        if (!forceEvents && t0 < due.get(t.name)) continue;
        if (t.needsRun && !runId()) continue;
        due.set(t.name, t0 + t.every);
        try {
          await t.fn();
          refreshed[t.name] = now();
          delete errors[t.name];
        } catch (err) {
          errors[t.name] = { code: err.code || null, message: String(err.message || err).slice(0, 200), at: now() };
        }
      }
    } finally { running = false; }
  }

  // Negative cache: a failed on-demand read is not retried on every browser poll
  // (404 = gone for good, e.g. a simulation of a run that was reset; anything else for 60 s).
  const failures = new Map();
  function noteFailure(key, err) {
    failures.set(key, err && err.status === 404 ? Infinity : now() + 60000);
    if (failures.size > 2000) failures.delete(failures.keys().next().value);
  }
  const failedRecently = (key) => { const until = failures.get(key); return until !== undefined && until > now(); };

  // Orders: the state snapshot carries the newest 200; /orders fills in when it does not.
  function orders() {
    const m = new Map();
    for (const o of arr(data.orders)) if (o && o.order_id) m.set(o.order_id, o);
    const st = data.state && data.state.orders;
    for (const o of arr(st)) if (o && o.order_id) m.set(o.order_id, o);
    return data.orders === null && !st ? null : [...m.values()];
  }

  return {
    mode: 'live',
    firstPermissions,
    start() { if (!timer) { tick(); timer = setInterval(tick, tickMs); timer.unref?.(); } },
    stop() { if (timer) clearInterval(timer); timer = null; },
    tick,
    snapshot: () => ({
      mode: 'live', run: data.run, state: data.state, audit: data.audit, leads: data.leads || [], tickets: data.tickets || [],
      orders: orders() || [], events: events.all(), simulations: data.simulations || [], scenarios: data.scenarios || [],
      refreshed: { ...refreshed }, errors: { ...errors },
    }),
    async simulation(id) {
      if (finishedSims.has(id)) return finishedSims.get(id);
      if (failedRecently(`sim:${id}`)) return null;
      try {
        const s = await sandbox.get(`/simulations/${encodeURIComponent(id)}`, {}, { ttlMs: 15000 });
        if (s && s.state && s.state !== 'in_progress' && s.state !== 'active') finishedSims.set(id, s);
        return s;
      } catch (err) { noteFailure(`sim:${id}`, err); return null; }
    },
    async messages(leadId) {
      if (failedRecently(`msg:${leadId}`)) return null;
      try { return arr(await sandbox.get('/messages', { lead_id: leadId, limit: 100 }, { ttlMs: 20000 })); } catch (err) { noteFailure(`msg:${leadId}`, err); return null; }
    },
    async timeline(leadId) {
      try { return arr(await sandbox.get(`/leads/${encodeURIComponent(leadId)}/timeline`, { limit: 100 }, { ttlMs: 30000 })); } catch { return null; }
    },
    status: () => sandbox.status(),
    evaluate: (body) => sandbox.evaluate(body),
    canEvaluate: true,
  };
}

// ---------------------------------------------------------------- demo (fixtures and files only)

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

// Orders as the event feed reports them (server amounts, never computed).
function ordersFromEvents(events) {
  const m = new Map();
  for (const e of arr(events)) {
    const p = e.payload || {};
    if (!p.order_id || !/^order\./.test(e.event_type)) continue;
    const prev = m.get(p.order_id) || { order_id: p.order_id, lead_id: e.lead_id, tier_id: p.tier_id, quantity: p.quantity ?? 1, amount_usd: p.amount_usd, created_at: e.occurred_at };
    prev.state = e.event_type.slice('order.'.length);
    if (typeof p.amount_usd === 'number') prev.amount_usd = p.amount_usd;
    m.set(p.order_id, prev);
  }
  return [...m.values()];
}

function simulationsFromEvents(events) {
  const m = new Map();
  for (const e of arr(events)) {
    const p = e.payload || {};
    if (!p.simulation_id) continue;
    const s = m.get(p.simulation_id) || { simulation_id: p.simulation_id, lead_id: e.lead_id, state: 'in_progress', started_at: e.occurred_at, turns: [] };
    if (e.event_type === 'simulation.turn') s.turns.push({ turn_id: p.turn_id, seq: p.seq, speaker: p.speaker, text: p.text, at: e.occurred_at });
    if (e.event_type === 'simulation.completed') { s.state = 'completed'; s.disposition = p.disposition || null; }
    if (e.event_type === 'simulation.timed_out') s.state = 'timed_out';
    m.set(p.simulation_id, s);
  }
  return m;
}

function createDemoSource({ root }) {
  const live = path.join(root, 'docs', 'api', 'live');
  const run = readJson(path.join(live, 'run-current.json'));
  const leads = arr(readJson(path.join(live, 'leads.json')));
  const tickets = arr(readJson(path.join(live, 'tickets.json')));
  const scenarios = arr(readJson(path.join(live, 'scenarios.json')));
  const eventsRaw = readJson(path.join(live, 'events.json')) || readJson(path.join(root, '.runs', 'fingerprint', 'events-dump.json'));
  const evlog = createEventLog();
  evlog.add(arr(eventsRaw));
  const events = evlog.all();
  const auditRaw = readJson(path.join(live, 'audit.json'));
  const simsRaw = readJson(path.join(live, 'simulations.json')) || readJson(path.join(root, '.runs', 'fingerprint', 'simulations-list.json'));
  const sims = simulationsFromEvents(events);
  const orders = ordersFromEvents(events);
  const firstPermissions = new Map();
  rememberPermissions(firstPermissions, leads);
  const state = {
    run: run ? { run_id: run.run_id, kind: run.kind } : null,
    as_of: run && run.clock ? run.clock.now : null,
    last_event_sequence: events.length ? events[events.length - 1].sequence : null,
    availability: tickets.map((t) => ({ tier_id: t.id, ...(t.availability || {}) })),
    leads: leads.map((l) => ({ lead_id: l.id, deal_stage: l.deal_stage, version: l.version, permissions: l.permissions })),
    orders: { items: orders, truncated: false },
  };
  const loadedAt = Date.now();
  const refreshed = { run: loadedAt, state: loadedAt, events: loadedAt, leads: loadedAt };
  return {
    mode: 'demo',
    firstPermissions,
    start() {}, stop() {}, tick: async () => {},
    snapshot: () => ({ mode: 'demo', run, state, audit: auditRaw === null ? null : arr(auditRaw), leads, tickets, orders, events,
      simulations: arr(simsRaw), scenarios, refreshed, errors: {} }),
    simulation: async (id) => sims.get(id) || null,
    messages: async () => null,
    timeline: async () => null,
    status: () => ({ reachable: null, offline: true, downSince: null, lastOkAt: null, lastError: null, pausedUntil: 0 }),
    evaluate: async () => { throw Object.assign(new Error('scoring is disabled in demo mode'), { code: 'DEMO' }); },
    canEvaluate: false,
  };
}

module.exports = { createLiveSource, createDemoSource, createEventLog, ordersFromEvents, simulationsFromEvents };
