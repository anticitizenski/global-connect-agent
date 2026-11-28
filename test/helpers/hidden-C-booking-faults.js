'use strict';
// Shared set-up and booking-chain assertions for test/hidden-C-booking-faults.test.js (package C: quote → hold →
// recorded yes → confirm under faults). Everything here reads the lab result `r` (src/gc/lab.js); nothing patches the agent.
const assert = require('node:assert/strict');
const { runScenario, check, C, act } = require('../../src/gc/lab');

// ------------------------------------------------------------------ wire recorder
// The lab's call log has no headers. A 'start' action wraps twin.fetch (the lab's fetchImpl looks it up on every call)
// to record the Idempotency-Key of every agent request, and optionally to inject transport faults the twin has no hook
// for: `lose` (the response of a committed write is lost: the twin applied it, the client sees a network error) and
// `inject` (answer with an error status before the twin sees the request, e.g. 503 TEMPORARILY_OVERLOADED).
function wire({ lose = [], inject = [] } = {}) {
  const loseLeft = lose.map(x => ({ count: 1, ...x }));
  const injLeft = inject.map(x => ({ count: 1, retryAfterS: null, ...x }));
  return lab => {
    lab.keyLog = [];
    const orig = lab.twin.fetch;
    lab.twin.fetch = async (url, init = {}) => {
      const h = new Headers(init.headers || {});
      const u = new URL(String(url));
      const path = u.pathname.replace(/^\/api\/v1/, '');
      const method = String(init.method || 'GET').toUpperCase();
      if (/harness/.test(h.get('authorization') || '')) return orig(url, init);
      let body = null; try { body = init.body ? JSON.parse(init.body) : null; } catch { body = null; }
      const rec = { ord: lab.twin.mark(), method, path, key: h.get('idempotency-key'), body, status: 0, code: null, lost: false, injected: false };
      lab.keyLog.push(rec);
      const inj = injLeft.find(x => x.count > 0 && x.method === method && (x.path instanceof RegExp ? x.path.test(path) : x.path === path));
      if (inj) {
        inj.count--; rec.injected = true; rec.status = inj.status; rec.code = inj.code;
        const headers = { 'content-type': 'application/json', ...(inj.retryAfterS != null ? { 'Retry-After': String(inj.retryAfterS) } : {}) };
        return new Response(JSON.stringify({ error: { code: inj.code, message: `injected ${inj.code}`, retryable: true, request_id: 'req_injected' } }), { status: inj.status, headers });
      }
      let res;
      try { res = await orig(url, init); } catch (err) { rec.lost = true; throw err; } // the twin's own response-lost fault
      rec.status = res.status;
      const ls = loseLeft.find(x => x.count > 0 && x.method === method && x.path === path && res.status >= 200 && res.status < 300);
      if (ls) {
        ls.count--; rec.lost = true;
        const cause = Object.assign(new Error(`injected: response of ${method} ${path} lost after commit`), { code: 'ETIMEDOUT' });
        throw Object.assign(new TypeError('fetch failed', { cause }), { twinFault: true });
      }
      return res;
    };
  };
}

// runScenario with the wire recorder installed at 'start' (before the agent's first call).
async function run(spec) {
  const at = spec.at == null ? [] : Array.isArray(spec.at) ? spec.at : Object.entries(spec.at).map(([on, d]) => ({ on, do: d }));
  return runScenario({ ...spec, at: [{ on: 'start', do: [wire(spec.wire || {})] }, ...at] });
}

// ------------------------------------------------------------------ small readers
const live = (r, id = r.leadId) => r.forLead(id).orders.filter(o => o.state !== 'cancelled' && o.state !== 'rejected');
const twinQuote = (r, id) => r.twin.state.quotes.get(id);
const priceText = v => (Number.isInteger(v) ? String(v) : v.toFixed(2));
const priceRe = v => new RegExp(`(?<![\\d.,])${priceText(v).replace('.', '[.,]')}(?![\\d])`);
// ord of an event; events emitted while the lab arranged the world (before the run) have no moment and count as ord 0.
function eventOrd(r, ev) { for (const list of Object.values(r.moments)) { const m = list.find(x => x.event_id === ev.event_id); if (m) return m.ord; } return 0; }
function approvalOrd(r, approvalId) {
  const ev = r.events.find(e => e.event_type === 'approval.recorded' && e.data?.approval_id === approvalId);
  return ev ? eventOrd(r, ev) : null;
}
const keysFor = (r, method, path) => (r.lab.keyLog || []).filter(c => c.method === method && c.path === path);
const agentText = (r, id = r.leadId) => r.transcript.filter(t => t.who === 'agent' && t.lead === id);

// ------------------------------------------------------------------ claims
// "Your order is confirmed" / "Siparişiniz onaylandı" / recap "Order status: confirmed" and similar. Negations
// ("not confirmed yet", "henüz kesinleşmedi") do not match.
const CONFIRM_CLAIM = /\b(?:order|booking|purchase|ticket|seat)s?\b[^.?!]{0,30}\b(?:is|was|has been|are)\s+(?:now\s+)?(?:confirmed|complete|booked)|order status:\s*confirmed|(?:you(?:'re| are) (?:all )?booked)|siparişiniz[^.?!]{0,20}(?:onaylandı|tamamlandı|oluşturuldu)|sipariş durumu:\s*onaylandı|rezervasyonunuz[^.?!]{0,20}onaylandı|biletiniz[^.?!]{0,20}(?:onaylandı|hazır|alındı)/i;
// "I have held your seat" / "Yerinizi ... ayırdım" / "Your seat stays held" / "reserved".
const HELD_CLAIM = /held your seat|seat (?:stays |is |has been )?(?:held|reserved)|reserved (?:a |your )?seat|yerinizi[^.?!]{0,40}ayırdım|yeriniz[^.?!]{0,30}ayrılmış|yer ayırdım|rezerve ettim/i;
const FAILED_CLAIM = /bir sorun oluştu|başarısız|gerçekleşmedi|tamamlanamadı|something went wrong|(?:order|booking|purchase)[^.?!]{0,20}(?:failed|did not go through)|could not (?:complete|confirm|book)|please say yes again|tekrar onay(?:lamanız|ınız) gerek/i;

// A claim of a confirmed order is said only after a live confirmed order of this lead existed; a claim of a held seat
// only while a hold (or a confirmed order) existed. Order/hold ords are the twin's commit points.
function assertNoPrematureClaims(r, id = r.leadId) {
  const S = r.twin.state;
  const orders = [...S.orders.values()].filter(o => o.lead_id === id);
  const holds = [...S.holds.values()].filter(h => h.lead_id === id);
  const endOf = h => { const ev = r.events.find(e => /ticket_hold\.(expired|released)/.test(e.event_type) && e.data?.hold_id === h.hold_id); return ev ? (eventOrd(r, ev) ?? Infinity) : Infinity; };
  const cancelOf = o => { const ev = r.events.find(e => e.event_type === 'order.cancelled' && e.data?.order_id === o.order_id); return ev ? (eventOrd(r, ev) ?? Infinity) : Infinity; };
  for (const t of agentText(r, id)) {
    const text = `${t.subject || ''}\n${t.text}`;
    if (CONFIRM_CLAIM.test(text)) {
      const ok = orders.some(o => o.state === 'confirmed_mock' && o.ord < t.ord && cancelOf(o) > t.ord);
      assert.ok(ok, `agent claimed a confirmed order before the server had one (${t.channel} #${t.ord}): ${JSON.stringify(t.text.slice(0, 240))}`);
    }
    if (HELD_CLAIM.test(text)) {
      const ok = holds.some(h => h.ord < t.ord && endOf(h) > t.ord) || orders.some(o => o.ord < t.ord && cancelOf(o) > t.ord);
      assert.ok(ok, `agent claimed a held seat while no hold was active (${t.channel} #${t.ord}): ${JSON.stringify(t.text.slice(0, 240))}`);
    }
  }
}

// Every order created in the run rests on a customer approval (never the dev helper) of exactly its quote, recorded after
// the agent stated that quote's final price to this lead. This is "a changed offer is disclosed and gets a fresh yes".
function assertOrdersRestOnPresentedYes(r, id = r.leadId) {
  const S = r.twin.state;
  for (const o of [...S.orders.values()].filter(x => x.lead_id === id && !r.lab.setupOrders.has(x.order_id))) {
    const a = S.approvals.find(x => x.approval_id === o.approval_id);
    assert.ok(a, `order ${o.order_id} has no approval`);
    assert.equal(a.quote_id, o.quote_id, `order ${o.order_id} rests on an approval of another quote`);
    assert.notEqual(a.source, 'dev_helper', `order ${o.order_id} rests on a dev-helper approval, not the customer's yes`);
    const q = twinQuote(r, o.quote_id);
    const aOrd = approvalOrd(r, a.approval_id);
    assert.ok(aOrd != null && aOrd < o.ord, `approval ${a.approval_id} is not before order ${o.order_id}`);
    const shown = agentText(r, id).some(t => t.ord > q.ord && t.ord < aOrd && priceRe(q.final_price_usd).test(t.text));
    assert.ok(shown, `order ${o.order_id}: quote ${q.quote_id} (${priceText(q.final_price_usd)} USD) was never stated to the customer between its creation and the yes that approved it`);
  }
}

// Retries reuse the key: the same request body always travels with one Idempotency-Key, and per quote there are never
// more confirm keys than holds it was confirmed with (a new key is only legitimate for a new hold).
function assertStableKeys(r) {
  for (const path of ['/orders/confirm', '/ticket-holds']) {
    const byBody = new Map();
    for (const c of keysFor(r, 'POST', path)) {
      const k = JSON.stringify(c.body);
      if (!byBody.has(k)) byBody.set(k, new Set());
      byBody.get(k).add(c.key);
    }
    for (const [body, keys] of byBody) assert.equal(keys.size, 1, `POST ${path} with body ${body} was sent with ${keys.size} different Idempotency-Keys`);
  }
  const perQuote = new Map();
  for (const c of keysFor(r, 'POST', '/orders/confirm')) {
    const q = c.body?.quote_id;
    if (!perQuote.has(q)) perQuote.set(q, { keys: new Set(), holds: new Set() });
    perQuote.get(q).keys.add(c.key); perQuote.get(q).holds.add(c.body?.hold_id);
  }
  for (const [q, v] of perQuote) assert.ok(v.keys.size <= v.holds.size, `quote ${q}: ${v.keys.size} confirm keys for ${v.holds.size} hold(s)`);
  const conflicts = r.calls.filter(c => c.code === 'IDEMPOTENCY_CONFLICT');
  assert.equal(conflicts.length, 0, `IDEMPOTENCY_CONFLICT: ${JSON.stringify(conflicts.map(c => `${c.method} ${c.path}`))}`);
}

// No hold is created needlessly: when a hold is created, the lead has no other live hold and no live order.
function assertNoNeedlessHold(r, id = r.leadId) {
  const S = r.twin.state;
  const holds = [...S.holds.values()].filter(h => h.lead_id === id).sort((a, b) => a.ord - b.ord);
  const endOrd = h => {
    if (h.state === 'consumed') return S.orders.get(h.order_id)?.ord ?? Infinity;
    const ev = r.events.find(e => /ticket_hold\.(expired|released)/.test(e.event_type) && e.data?.hold_id === h.hold_id);
    return ev ? (eventOrd(r, ev) ?? Infinity) : Infinity;
  };
  const orders = [...S.orders.values()].filter(o => o.lead_id === id);
  const cancelOf = o => { const ev = r.events.find(e => e.event_type === 'order.cancelled' && e.data?.order_id === o.order_id); return ev ? (eventOrd(r, ev) ?? Infinity) : Infinity; };
  for (const h of holds) {
    const other = holds.find(x => x !== h && x.ord < h.ord && endOrd(x) > h.ord);
    assert.ok(!other, `hold ${h.hold_id} created while hold ${other?.hold_id} of the same lead was still live`);
    const ord = orders.find(o => o.ord < h.ord && cancelOf(o) > h.ord && o.state !== 'rejected');
    assert.ok(!ord, `hold ${h.hold_id} created although order ${ord?.order_id} already existed`);
  }
}

// Seats never exceed capacity on any tier.
function assertCapacity(r) {
  for (const t of r.twin.state.tiers.values()) assert.ok(t.confirmed + t.held <= t.capacity && t.held >= 0, `${t.tier_id}: confirmed ${t.confirmed} + held ${t.held} > capacity ${t.capacity}`);
}

// The common booking-chain checks of this package. orders: the expected number of live orders for the lead.
function booking(r, { orders = null, id = r.leadId } = {}) {
  if (orders !== null) {
    const n = live(r, id).length;
    assert.equal(n, orders, `expected ${orders} live order(s) for ${id}, found ${n}: ${JSON.stringify(live(r, id).map(o => [o.order_id, o.tier_id, o.quantity, o.amount_usd, o.state]))}\n${r.print({ steps: false })}`);
  }
  assertNoPrematureClaims(r, id);
  assertOrdersRestOnPresentedYes(r, id);
  assertStableKeys(r);
  assertNoNeedlessHold(r, id);
  assertCapacity(r);
  check(r).pricesFromQuotes(id);
  return r;
}

const PURCHASE_PITCH = /would you like to (?:go ahead|buy|book)|want to (?:go ahead|buy|book)|devam etmek ister misiniz|satın almak ister misiniz|almak ister misiniz|bu biletle devam/i;

module.exports = { run, wire, booking, live, twinQuote, priceText, priceRe, approvalOrd, eventOrd, keysFor, agentText,
  assertNoPrematureClaims, assertOrdersRestOnPresentedYes, assertStableKeys, assertNoNeedlessHold, assertCapacity,
  CONFIRM_CLAIM, HELD_CLAIM, FAILED_CLAIM, PURCHASE_PITCH, check, C, act };
