'use strict';

// Event pump for GET /events?after=<cursor>. Delivery is at-least-once and order is not guaranteed
// (`sequence` is only store order), so events are de-duplicated by event_id and handle() runs once per id.
// The cursor is persisted through the injected load()/save(cursor) only after a whole page was handled,
// so a crash re-reads that page instead of skipping it.
//
// load() may return a cursor string (or null), or { cursor, seen: [event_id, …] } to restore de-duplication
// across restarts; save(cursor, { seen }) receives the recent ids as a second argument for that purpose.

function defaultSleep(ms, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(() => { signal?.removeEventListener('abort', done); resolve(); }, ms);
    const done = () => { clearTimeout(t); resolve(); };
    signal?.addEventListener('abort', done, { once: true });
  });
}

// A cursor the server rejects (400 on GET /events?after=…) means the log it pointed into is gone: the organizers reset
// the run and the log restarted at sequence 1. The pump then starts again from the beginning of the new log with an
// empty de-duplication set (event ids of a new log may repeat old ones) and calls onCursorReset({ cursor, error }), so the
// owner can drop its own per-run state. rewind() does the same on the owner's request (a reset seen another way).
function isCursorRejected(err) {
  if (!err || err.status !== 400) return false;
  return ['BAD_REQUEST', 'INVALID_CURSOR', 'CURSOR_INVALID', 'CURSOR_EXPIRED', 'VALIDATION_ERROR'].includes(err.code) || /cursor/i.test(String(err.message || ''));
}

function createEventPump({ client, load = async () => null, save = async () => {}, handle, types, limit = 100,
  defaultPollMs = 2000, errorBackoffMs = 5000, maxSeen = 10000, maxPagesPerDrain = 1000,
  sleep = defaultSleep, onError = null, onCursorReset = null } = {}) {
  if (!client || typeof client.events !== 'function') throw new Error('client with events() required');
  if (typeof handle !== 'function') throw new Error('handle(event) required');
  let cursor = null;
  let loaded = false;
  const seen = new Set();
  const seenOrder = [];
  let running = null;
  let draining = null;
  let controller = null;
  let lastPollAfterMs = null;

  function remember(id) {
    if (seen.has(id)) return;
    seen.add(id); seenOrder.push(id);
    while (seenOrder.length > maxSeen) seen.delete(seenOrder.shift());
  }

  async function ensureLoaded() {
    if (loaded) return;
    const state = await load();
    if (state && typeof state === 'object') {
      cursor = state.cursor ?? null;
      for (const id of state.seen || []) remember(id);
    } else cursor = state ?? null;
    loaded = true;
  }

  async function rewind(why = null) {
    const old = cursor;
    cursor = null; seen.clear(); seenOrder.length = 0;
    await save(cursor, { seen: [] });
    if (onCursorReset) { try { await onCursorReset({ cursor: old, error: why }); } catch { /* the owner's hook must never stop the pump */ } }
  }

  // A reset noted on the shared client by its other users (the agent saw the server's log shrink): start over. A cursor
  // can stay valid across a reset (the new log grew past it) and would silently skip the new scenario's first events.
  const epochOf = () => (typeof client.runEpoch === 'function' ? client.runEpoch() : 0);
  let epoch = epochOf();

  async function drain() {
    await ensureLoaded();
    if (epochOf() !== epoch) { epoch = epochOf(); if (cursor != null || seen.size) await rewind('run reset noted on the client'); }
    const result = { handled: 0, duplicates: 0, pages: 0, cursor, pollAfterMs: null, rewound: false };
    for (let i = 0; i < maxPagesPerDrain; i++) {
      let page;
      try { page = await client.events({ after: cursor ?? undefined, limit, types }); } catch (err) {
        // Rewound once per drain at most: a server that rejects even the start of its log is a real error.
        if (cursor == null || result.rewound || !isCursorRejected(err)) throw err;
        result.rewound = true;
        await rewind(err);
        i--; continue;
      }
      result.pages++;
      if (Number.isFinite(page?.poll_after_ms)) lastPollAfterMs = page.poll_after_ms;
      result.pollAfterMs = lastPollAfterMs;
      let handledHere = 0;
      for (const event of page?.data || []) {
        const id = event?.event_id;
        if (id === undefined || id === null) continue; // not an addressable event: cannot guarantee once-only
        if (seen.has(id)) { result.duplicates++; continue; }
        await handle(event); // a throw stops here: the cursor stays put and this event is redelivered next time
        remember(id);
        handledHere++;
      }
      result.handled += handledHere;
      const next = page?.next_cursor;
      const moved = next && next !== cursor;
      if (moved) cursor = next;
      if (moved || handledHere) await save(cursor, { seen: seenOrder.slice() });
      result.cursor = cursor;
      if (!page?.has_more || !moved) break;
    }
    return result;
  }

  // Drain everything available now. Concurrent calls share one drain.
  function once() {
    if (!draining) draining = drain().finally(() => { draining = null; });
    return draining;
  }

  function start() {
    if (running) return running;
    controller = new AbortController();
    const { signal } = controller;
    running = (async () => {
      while (!signal.aborted) {
        let wait;
        try {
          const r = await once();
          wait = r.pollAfterMs ?? defaultPollMs;
        } catch (err) {
          if (onError) { try { onError(err); } catch { /* ignore */ } }
          wait = err?.retryAfterMs ?? errorBackoffMs;
        }
        if (signal.aborted) break;
        await sleep(wait, signal);
      }
    })().finally(() => { running = null; });
    return running;
  }

  async function stop() {
    controller?.abort();
    await running;
    await draining;
  }

  return {
    once, start, stop,
    // Start again from the beginning of the log (the owner saw a reset of the run). Waits for a drain in progress.
    async rewind(why = 'requested') { await draining?.catch(() => {}); await ensureLoaded(); await rewind(why); },
    cursor: () => cursor,
    pollAfterMs: () => lastPollAfterMs,
    isRunning: () => running !== null,
    hasSeen: id => seen.has(id),
  };
}

module.exports = { createEventPump, isCursorRejected };
