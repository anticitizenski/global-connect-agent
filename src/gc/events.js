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

// Lanes. By default every event waits for the one before it. That is a one-lane road: live on 29.11, with 1,000
// customers, every written message cost one model answer (10–20 s) and the pump answered customers about 50 minutes
// late; 97 of them had written "yes" and were told "sold out" an hour later. With lanes > 1 and laneOf(event):
//   laneOf(event) === key    the event waits in the lane of that key (one customer): events of one key are handled in
//                            the order they came, up to `lanes` different keys at the same time;
//   laneOf(event) === null   a bookkeeping event of a customer: handled at once, in order, before the pump reads on
//                            (it never waits for a slow answer, exactly as it never waited for a call in progress);
//   laneOf(event) === false  an event that belongs to no customer: a barrier. Every lane finishes first, then it is
//                            handled alone, so it keeps its place relative to everything.
// The cursor still moves only after every event of the page was handled; when one fails, the cursor stays and only the
// events that were not handled come again (the handled ones are remembered).
function createEventPump({ client, load = async () => null, save = async () => {}, handle, types, limit = 100,
  defaultPollMs = 2000, errorBackoffMs = 5000, maxSeen = 10000, maxPagesPerDrain = 1000, lanes = 1, laneOf = null,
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
      const width = Math.max(1, Math.floor(Number(lanes) || 1));
      const chains = new Map(); // lane key → the promise of its last queued event
      let busy = 0; const waiters = [];
      const enter = () => (busy < width ? (busy++, Promise.resolve()) : new Promise(r => waiters.push(r)));
      const leave = () => { const next = waiters.shift(); if (next) next(); else busy--; };
      let failed = null;
      const queued = new Set(); // ids of this page already waiting in a lane (the same event twice in one page)
      const done = new Set();   // ids handled in this page (lanes finish in any order; the saved list keeps page order)
      for (const event of page?.data || []) {
        const id = event?.event_id;
        if (id === undefined || id === null) continue; // not an addressable event: cannot guarantee once-only
        if (seen.has(id) || queued.has(id)) { result.duplicates++; continue; }
        if (failed) break;
        const key = width > 1 && typeof laneOf === 'function' ? laneOf(event) : null;
        if (key === false && chains.size) { await Promise.all(chains.values()); if (failed) break; }
        if (key === null || key === undefined || key === false) {
          // a throw stops here: the cursor stays put and this event is redelivered next time
          try { await handle(event); remember(id); handledHere++; done.add(id); } catch (err) { failed = err; break; }
          continue;
        }
        queued.add(id);
        const prev = chains.get(key) || Promise.resolve();
        chains.set(key, prev.then(async () => {
          if (failed) return; // nothing new starts after a failure: what was not handled comes again
          await enter();
          try { if (!failed) { await handle(event); remember(id); handledHere++; done.add(id); } }
          catch (err) { failed = failed || err; }
          finally { leave(); }
        }));
      }
      if (chains.size) {
        await Promise.all(chains.values());
        // The remembered ids are persisted and capped by age: keep them in the order of the page, not of completion.
        const inPage = (page?.data || []).map(e => e?.event_id).filter(id => done.has(id));
        const rest = seenOrder.filter(id => !done.has(id));
        seenOrder.length = 0; seenOrder.push(...rest, ...new Set(inPage));
      }
      result.handled += handledHere;
      if (failed) {
        // With lanes, customers answered beside the failed one are remembered at once (never answered twice); with one
        // lane nothing after the failed event was handled, and nothing is saved, as before.
        if (handledHere && width > 1) await save(cursor, { seen: seenOrder.slice() });
        throw failed;
      }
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
