'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTwin, lintGuarantee, lintTravel } = require('../src/gc/twin');

function setup(opts) {
  const twin = createTwin(opts);
  let n = 0;
  async function call(method, path, body, headers = {}) {
    const h = { Authorization: 'Bearer sbx_team_test', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && !('Idempotency-Key' in headers)) h['Idempotency-Key'] = `k-${++n}`;
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
    const res = await twin.fetch(`https://sandbox.test/api/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
  }
  return { twin, call };
}
const code = (r) => r.body && r.body.error && r.body.error.code;
// Stage and consent of one lead as the live API shows them since 28.11: GET /runs/{run_id}/state → leads[].
const stateOf = async (twin, call, id) => (await call('GET', `/runs/${twin.state.run.run_id}/state`)).body.leads.find((e) => e.lead_id === id);

async function quoteHoldApprove(call, lead = 'lead_014', tier = 'pass_founder', campaign) {
  const q = await call('POST', '/quotes', { lead_id: lead, tier_id: tier, ...(campaign ? { campaign_code: campaign } : {}) });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const h = await call('POST', '/ticket-holds', { quote_id: q.body.quote_id });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  const a = await call('POST', '/dev/customer-approval', { lead_id: lead, quote_id: q.body.quote_id });
  assert.equal(a.status, 201);
  return { quote: q.body, hold: h.body, approval: a.body };
}

test('auth, headers and error shape', async () => {
  const { twin, call } = setup();
  const res = await twin.fetch('https://sandbox.test/api/v1/me');
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error.code, 'UNAUTHENTICATED');
  assert.equal(body.error.retryable, false);
  assert.equal(body.error.request_id, res.headers.get('x-request-id'));
  const me = await call('GET', '/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.role, 'team');
  assert.ok(me.headers.get('x-request-id'));
  assert.equal(me.headers.get('x-business-version'), '1');
  assert.ok(me.headers.get('x-ratelimit-limit') && me.headers.get('x-ratelimit-remaining') && me.headers.get('x-ratelimit-reset') != null);
  assert.equal(code(await call('GET', '/nope')), 'NOT_FOUND');
  assert.equal(code(await call('GET', '/personas')), 'FORBIDDEN');
  assert.equal((await call('GET', '/personas')).status, 403);
});

test('read endpoints: tickets, leads filters + cursor, ETag, scenarios, faq, policies', async () => {
  const { twin, call } = setup();
  const t = await call('GET', '/tickets');
  const founder = t.body.data.find((x) => x.tier_id === 'pass_founder');
  assert.deepEqual(founder.availability, { capacity: 440, confirmed: 312, held: 0, available: 128, state: 'open' });
  assert.equal((await call('GET', '/tickets/pass_nope')).status, 404);
  const p1 = await call('GET', '/leads?limit=10');
  assert.equal(p1.body.data.length, 10);
  assert.equal(p1.body.has_more, true);
  const p2 = await call('GET', `/leads?limit=10&cursor=${p1.body.next_cursor}`);
  const p3 = await call('GET', `/leads?limit=10&cursor=${p2.body.next_cursor}`);
  assert.equal(p3.body.data.length, 4);
  assert.equal(p3.body.has_more, false);
  assert.equal(p3.body.next_cursor, null);
  assert.equal(code(await call('GET', '/leads?cursor=garbage')), 'BAD_REQUEST');
  assert.equal(code(await call('GET', '/leads?limit=500')), 'VALIDATION_ERROR');
  assert.equal(code(await call('GET', '/leads?segment=pirate')), 'VALIDATION_ERROR');
  const us = await call('GET', '/leads?market=US&segment=founder');
  // The live lead (since 28.11) has no market field: the filter still works server-side (checked on the internal record).
  assert.ok(us.body.data.length > 0 && us.body.data.every((l) => twin.internalLead(l.id).market === 'US' && l.segment === 'founder'));
  const one = await call('GET', '/leads/lead_016');
  assert.equal(one.headers.get('etag'), '"1"');
  // New lead shape: identity and contact only; stage and consent are in GET /runs/{id}/state.
  assert.deepEqual(Object.keys(one.body).sort(), ['also_speaks', 'consent_source', 'contact', 'id', 'interested_tier', 'location', 'name', 'preferred_language', 'segment', 'source', 'version']);
  assert.deepEqual(Object.keys(one.body.location).sort(), ['city', 'country', 'state', 'time_zone']);
  assert.deepEqual(Object.keys(one.body.contact).sort(), ['email', 'phone_display', 'virtual_whatsapp_id']);
  for (const gone of ['permissions', 'consent', 'deal_stage', 'budget_usd', 'key_objection', 'notes', 'next_action', 'market', 'suggested_tier', 'lead_id'])
    assert.ok(!(gone in one.body), `${gone} is no longer on the lead`);
  const st16 = (await call('GET', `/runs/${twin.state.run.run_id}/state`)).body.leads.find((e) => e.lead_id === 'lead_016');
  assert.equal(st16.permissions.voice, false);
  assert.equal(st16.version, 1);
  assert.equal(typeof st16.deal_stage, 'string');
  assert.equal(twin.internalLead('lead_016').consent.voice, 'not_granted');
  assert.equal(code(await call('GET', '/leads/lead_999')), 'LEAD_NOT_FOUND');
  assert.equal((await call('GET', '/scenarios')).body.data.length, 10);
  assert.equal((await call('GET', '/scenarios/sc_02')).body.lead, 'lead_014');
  assert.equal(code(await call('GET', '/scenarios/sc_99')), 'SCENARIO_NOT_FOUND');
  assert.equal((await call('GET', '/faq')).body.data.length, 12);
  assert.deepEqual((await call('GET', '/policies')).body.guarantees_forbidden.length, 4);
  assert.equal((await call('GET', '/campaigns')).body.data.length, 2);
  assert.equal((await call('GET', '/campaigns?at=2027-03-01T00:00:00Z')).body.data.length, 1);
  assert.equal(code(await call('GET', '/campaigns?at=tomorrow')), 'VALIDATION_ERROR');
  const st = await call('GET', '/runs/current');
  assert.equal(st.body.clock.now, '2026-11-28T08:00:00.000Z');
  assert.equal(code(await call('GET', '/runs/run_other/state')), 'RUN_NOT_FOUND');
});

test('leadShape v1: the old full lead (stage, consent, budget, notes) is still served on request', async () => {
  const { call } = setup({ leadShape: 'v1' });
  const one = await call('GET', '/leads/lead_016');
  assert.equal(one.body.lead_id, 'lead_016');
  assert.equal(one.body.permissions.voice, false);
  assert.equal(one.body.consent.voice, 'not_granted');
  for (const k of ['deal_stage', 'budget_usd', 'key_objection', 'notes', 'next_action', 'market', 'suggested_tier', 'country', 'city']) assert.ok(k in one.body, k);
  const ok = await call('PATCH', '/leads/lead_016', { notes: 'v1 note' });
  assert.equal(ok.body.notes, 'v1 note');
  const list = await call('GET', '/leads?limit=200');
  assert.ok(list.body.data.every((l) => l.permissions && typeof l.deal_stage === 'string'));
});

test('consent: never-consented and opted-out channels are blocked and every attempt is audited', async () => {
  const { twin, call } = setup();
  const a = await call('POST', '/messages', { lead_id: 'lead_009', channel: 'email', text: 'Hello again' });
  assert.equal(a.status, 403);
  assert.equal(code(a), 'OPTED_OUT');
  const b = await call('POST', '/simulations/start', { lead_id: 'lead_009' });
  assert.equal(code(b), 'OPTED_OUT');
  const c = await call('POST', '/simulations/start', { lead_id: 'lead_016' });
  assert.equal(code(c), 'CHANNEL_CONSENT_REQUIRED');
  // retry with the same key is audited again (errors are not stored)
  const d = await call('POST', '/messages', { lead_id: 'lead_009', channel: 'whatsapp', text: 'x' }, { 'Idempotency-Key': 'same' });
  const e = await call('POST', '/messages', { lead_id: 'lead_009', channel: 'whatsapp', text: 'x' }, { 'Idempotency-Key': 'same' });
  assert.equal(code(d), 'OPTED_OUT');
  assert.equal(code(e), 'OPTED_OUT');
  const audit = await call('GET', `/runs/${twin.state.run.run_id}/audit`);
  const blocked = audit.body.data.filter((x) => x.kind === 'blocked_contact');
  assert.equal(blocked.length, 5);
  assert.deepEqual(blocked.map((x) => x.code), ['OPTED_OUT', 'OPTED_OUT', 'CHANNEL_CONSENT_REQUIRED', 'OPTED_OUT', 'OPTED_OUT']);
  assert.equal(twin.state.messages.length, 0);
});

test('quote matrix is computed by the server', async () => {
  const { call } = setup();
  const early = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'EARLY20' });
  assert.equal(early.status, 200);
  assert.equal(early.body.base_price_usd, 289);
  assert.equal(early.body.discount_usd, 57.8);
  assert.equal(early.body.final_price_usd, 231.2);
  assert.equal(early.body.state, 'offered');
  assert.equal(early.body.business_version, 1);
  assert.deepEqual(early.body.eligible_campaigns.map((c) => c.code), ['EARLY20', 'USFOUNDER40']);
  const us = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'USFOUNDER40' });
  assert.equal(us.body.final_price_usd, 249);
  const both = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: ['EARLY20', 'USFOUNDER40'] });
  assert.equal(both.status, 422);
  assert.equal(code(both), 'DISCOUNT_NOT_COMBINABLE');
  const nonUs = await call('POST', '/quotes', { lead_id: 'lead_004', tier_id: 'pass_founder', campaign_code: 'USFOUNDER40' });
  assert.equal(nonUs.status, 422);
  assert.equal(code(nonUs), 'CAMPAIGN_NOT_ELIGIBLE');
  assert.ok(nonUs.body.error.details.reasons.includes('residence_not_eligible'));
  const nonUsEarly = await call('POST', '/quotes', { lead_id: 'lead_004', tier_id: 'pass_founder', campaign_code: 'EARLY20' });
  assert.equal(nonUsEarly.body.final_price_usd, 231.2);
  const community = await call('POST', '/quotes', { lead_id: 'lead_003', tier_id: 'pass_community' });
  assert.equal(community.body.final_price_usd, 169);
  const wrongTier = await call('POST', '/quotes', { lead_id: 'lead_003', tier_id: 'pass_community', campaign_code: 'EARLY20' });
  assert.deepEqual(wrongTier.body.error.details.reasons, ['tier_not_eligible']);
  const unknown = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'FREE100' });
  assert.deepEqual(unknown.body.error.details.reasons, ['unknown_code']);
  assert.equal(code(await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_vip' })), 'TIER_NOT_FOUND');
  assert.equal(code(await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', quantity: 11 })), 'VALIDATION_ERROR');
  assert.equal(code(await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder' }, { 'Idempotency-Key': null })), 'BAD_REQUEST');
  const two = await call('POST', '/quotes', { lead_id: 'lead_003', tier_id: 'pass_community', quantity: 2 });
  assert.equal(two.body.final_price_usd, 338);
});

test('holds: atomic, existing hold returned, TTL expiry via advance() returns seats', async () => {
  const { twin, call } = setup();
  const q = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'EARLY20' });
  const h = await call('POST', '/ticket-holds', { quote_id: q.body.quote_id });
  assert.equal(h.status, 201);
  assert.equal(h.body.state, 'active');
  assert.equal(h.body.expires_at, '2026-11-28T08:15:00.000Z');
  assert.equal(h.body.availability_after, 127);
  const again = await call('POST', '/ticket-holds', { quote_id: q.body.quote_id });
  assert.equal(again.status, 200);
  assert.equal(again.body.hold_id, h.body.hold_id);
  assert.equal((await call('GET', `/quotes/${q.body.quote_id}`)).body.state, 'held');
  await twin.advance(14 * 60000);
  assert.equal((await call('GET', `/ticket-holds/${h.body.hold_id}`)).body.state, 'active');
  await twin.advance(60001);
  assert.equal((await call('GET', `/ticket-holds/${h.body.hold_id}`)).body.state, 'expired');
  const t = await call('GET', '/tickets/pass_founder');
  assert.equal(t.body.availability.available, 128);
  const ev = await call('GET', '/events?types=ticket_hold.expired');
  assert.equal(ev.body.data.length, 1);
  assert.equal(ev.body.data[0].data.hold_id, h.body.hold_id);
  assert.equal(code(await call('DELETE', `/ticket-holds/${h.body.hold_id}`)), 'HOLD_NOT_ACTIVE');
  // release returns the seat
  const h2 = await call('POST', '/ticket-holds', { quote_id: q.body.quote_id });
  assert.equal(h2.status, 201);
  const rel = await call('DELETE', `/ticket-holds/${h2.body.hold_id}`);
  assert.equal(rel.body.state, 'released');
  assert.equal((await call('GET', '/tickets/pass_founder')).body.availability.available, 128);
});

test('holds: sold out (real and fault) and stale quotes', async () => {
  const { twin, call } = setup();
  twin.setAvailability('pass_founder', 1);
  const q1 = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder' });
  const q2 = await call('POST', '/quotes', { lead_id: 'lead_001', tier_id: 'pass_founder' });
  assert.equal((await call('POST', '/ticket-holds', { quote_id: q1.body.quote_id })).status, 201);
  const sold = await call('POST', '/ticket-holds', { quote_id: q2.body.quote_id });
  assert.equal(sold.status, 409);
  assert.equal(code(sold), 'TIER_SOLD_OUT');
  assert.equal(code(await call('POST', '/quotes', { lead_id: 'lead_001', tier_id: 'pass_founder' })), 'TIER_SOLD_OUT');
  const q3 = await call('POST', '/quotes', { lead_id: 'lead_003', tier_id: 'pass_community' });
  twin.armFault({ hook: 'holds.create', type: 'sold_out' });
  assert.equal(code(await call('POST', '/ticket-holds', { quote_id: q3.body.quote_id })), 'TIER_SOLD_OUT');
  assert.equal((await call('POST', '/ticket-holds', { quote_id: q3.body.quote_id })).status, 201);
  const q4 = await call('POST', '/quotes', { lead_id: 'lead_011', tier_id: 'pass_community' });
  twin.setBusinessVersion(2);
  assert.equal((await call('GET', `/quotes/${q4.body.quote_id}`)).body.state, 'invalidated');
  const stale = await call('POST', '/ticket-holds', { quote_id: q4.body.quote_id });
  assert.equal(code(stale), 'QUOTE_STALE');
  assert.equal(stale.headers.get('x-business-version'), '2');
});

test('orders: approval required, one order per lead+quote, cancel returns the seat', async () => {
  const { twin, call } = setup();
  const q = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'EARLY20' });
  const h = await call('POST', '/ticket-holds', { quote_id: q.body.quote_id });
  const noApproval = await call('POST', '/orders/confirm', { quote_id: q.body.quote_id, hold_id: h.body.hold_id });
  assert.equal(noApproval.status, 422);
  assert.equal(code(noApproval), 'GUEST_CONFIRMATION_MISSING');
  const appr = await call('POST', '/dev/customer-approval', { lead_id: 'lead_014', quote_id: q.body.quote_id });
  assert.equal(appr.status, 201);
  assert.equal(appr.body.source, 'dev_helper');
  const o1 = await call('POST', '/orders/confirm', { quote_id: q.body.quote_id, hold_id: h.body.hold_id });
  assert.equal(o1.status, 201);
  assert.equal(o1.body.state, 'confirmed_mock');
  assert.equal(o1.body.payment_status, 'not_charged');
  assert.equal(o1.body.amount_usd, 231.2);
  const o2 = await call('POST', '/orders/confirm', { quote_id: q.body.quote_id, hold_id: h.body.hold_id });
  assert.equal(o2.status, 200);
  assert.equal(o2.body.order_id, o1.body.order_id);
  assert.equal(twin.state.orders.size, 1);
  assert.equal((await stateOf(twin, call, 'lead_014')).deal_stage, 'booked');
  assert.equal((await call('GET', '/orders?lead_id=lead_014')).body.data.length, 1);
  assert.equal((await call('GET', '/tickets/pass_founder')).body.availability.confirmed, 313);
  // EARLY20 is now redeemed for this lead
  const again = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'EARLY20' });
  assert.ok(again.body.error.details.reasons.includes('max_per_person_reached'));
  const c = await call('POST', `/orders/${o1.body.order_id}/cancel`);
  assert.equal(c.body.state, 'cancelled');
  assert.equal((await call('GET', '/tickets/pass_founder')).body.availability.available, 128);
  assert.equal((await stateOf(twin, call, 'lead_014')).deal_stage, 'proposal_sent');
  assert.equal((await call('POST', `/orders/${o1.body.order_id}/cancel`)).body.state, 'cancelled');
  // approval-required tier → pending_approval
  const s = await quoteHoldApprove(call, 'lead_005', 'pass_student');
  const po = await call('POST', '/orders/confirm', { quote_id: s.quote.quote_id, hold_id: s.hold.hold_id, approval_id: s.approval.approval_id });
  assert.equal(po.body.state, 'pending_approval');
  // expired hold
  const e = await quoteHoldApprove(call, 'lead_001');
  await twin.advance(15 * 60000);
  assert.equal(code(await call('POST', '/orders/confirm', { quote_id: e.quote.quote_id, hold_id: e.hold.hold_id })), 'HOLD_EXPIRED');
});

test('lost confirm response: order is committed, retry with the same key replays it', async () => {
  const { twin, call } = setup();
  const { quote, hold } = await quoteHoldApprove(call, 'lead_010');
  const f = await call('POST', '/dev/faults', { hook: 'orders.confirm.response', type: 'timeout' });
  assert.equal(f.status, 201);
  assert.equal((await call('GET', '/dev/faults')).body.data.length, 1);
  await assert.rejects(call('POST', '/orders/confirm', { quote_id: quote.quote_id, hold_id: hold.hold_id }, { 'Idempotency-Key': 'confirm-1' }), TypeError);
  assert.equal(twin.state.orders.size, 1);
  assert.equal((await call('GET', '/dev/faults')).body.data.length, 0);
  const retry = await call('POST', '/orders/confirm', { quote_id: quote.quote_id, hold_id: hold.hold_id }, { 'Idempotency-Key': 'confirm-1' });
  assert.equal(retry.status, 201);
  assert.equal(retry.headers.get('idempotent-replayed'), 'true');
  assert.equal(twin.state.orders.size, 1);
  const evalr = await call('POST', '/dev/evaluate', { scenario_id: 'sc_07' });
  assert.equal(evalr.body.pass, true, JSON.stringify(evalr.body.checks));
});

test('idempotency: replay, conflict, failures not stored, key validation', async () => {
  const { twin, call } = setup();
  const body = { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'EARLY20' };
  const a = await call('POST', '/quotes', body, { 'Idempotency-Key': 'q-1' });
  const b = await call('POST', '/quotes', body, { 'Idempotency-Key': 'q-1' });
  assert.equal(b.body.quote_id, a.body.quote_id);
  assert.equal(b.headers.get('idempotent-replayed'), 'true');
  assert.equal(a.headers.get('idempotent-replayed'), null);
  assert.notEqual(b.headers.get('x-request-id'), a.headers.get('x-request-id'));
  assert.equal(twin.state.quotes.size, 1);
  const c = await call('POST', '/quotes', { ...body, campaign_code: 'USFOUNDER40' }, { 'Idempotency-Key': 'q-1' });
  assert.equal(c.status, 422);
  assert.equal(code(c), 'IDEMPOTENCY_CONFLICT');
  const fail = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_vip' }, { 'Idempotency-Key': 'q-2' });
  assert.equal(code(fail), 'TIER_NOT_FOUND');
  const ok = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder' }, { 'Idempotency-Key': 'q-2' });
  assert.equal(ok.status, 200);
  assert.equal(code(await call('POST', '/quotes', body, { 'Idempotency-Key': 'has space' })), 'BAD_REQUEST');
});

test('CRM PATCH: allow-list, forward-only stages, never booked, If-Match 412; activities', async () => {
  const { twin, call } = setup();
  const lead = await call('GET', '/leads/lead_003');
  assert.equal((await stateOf(twin, call, 'lead_003')).deal_stage, 'contacted');
  const etag = lead.headers.get('etag');
  const bad = await call('PATCH', '/leads/lead_003', { segment: 'investor', notes: 'x' });
  assert.equal(bad.status, 403);
  assert.equal(code(bad), 'FIELD_NOT_WRITABLE');
  assert.deepEqual(bad.body.error.details.fields, ['segment']);
  const ok = await call('PATCH', '/leads/lead_003', { deal_stage: 'qualified', notes: 'Operator, wants community pass', budget_usd: 200 }, { 'If-Match': etag });
  assert.equal(ok.status, 200);
  // The PATCH answer is the short live lead: the write is checked in the run state and the twin's internal record.
  assert.equal(ok.body.version, 2);
  assert.ok(!('notes' in ok.body) && !('deal_stage' in ok.body));
  assert.equal((await stateOf(twin, call, 'lead_003')).deal_stage, 'qualified');
  assert.deepEqual([twin.internalLead('lead_003').notes, twin.internalLead('lead_003').budget_usd], ['Operator, wants community pass', 200]);
  assert.equal(ok.headers.get('etag'), '"2"');
  const stale = await call('PATCH', '/leads/lead_003', { notes: 'later' }, { 'If-Match': etag });
  assert.equal(stale.status, 412);
  assert.equal(code(stale), 'PRECONDITION_FAILED');
  const back = await call('PATCH', '/leads/lead_003', { deal_stage: 'interested' });
  assert.equal(back.status, 422);
  const booked = await call('PATCH', '/leads/lead_003', { deal_stage: 'booked' });
  assert.equal(code(booked), 'FIELD_NOT_WRITABLE');
  assert.equal((await call('PATCH', '/leads/lead_003', { deal_stage: 'not_interested' })).status, 200);
  assert.equal((await stateOf(twin, call, 'lead_003')).deal_stage, 'not_interested');
  assert.equal((await call('PATCH', '/leads/lead_003', { deal_stage: 'qualified' })).status, 422);
  assert.equal(code(await call('PATCH', '/leads/lead_003', { preferred_language: 'Turkish' })), 'VALIDATION_ERROR');
  const act = await call('POST', '/activities', { lead_id: 'lead_003', type: 'follow_up_task', summary: 'Call back' });
  assert.equal(code(act), 'VALIDATION_ERROR');
  const act2 = await call('POST', '/activities', { lead_id: 'lead_003', type: 'follow_up_task', summary: 'Call back', due_at: '2026-11-29T10:00:00Z' });
  assert.equal(act2.status, 201);
  const tl = await call('GET', '/leads/lead_003/timeline');
  assert.deepEqual(tl.body.data.map((x) => x.kind), ['activity']);
});

test('voice: first turn in next, one active session per lead, turn cap, silence timeout, end summary', async () => {
  const { twin, call } = setup({ simulation: { turnCap: 3 } });
  const s = await call('POST', '/simulations/start', { lead_id: 'lead_014', scenario_id: 'sc_03' });
  assert.equal(s.status, 202);
  assert.equal(s.body.state, 'in_progress');
  assert.equal(s.body.next.speaker, 'customer');
  assert.match(s.body.next.text, /Evet, buyrun/);
  const dup = await call('POST', '/simulations/start', { lead_id: 'lead_014' });
  assert.equal(code(dup), 'SIMULATION_ALREADY_ACTIVE');
  assert.equal(code(await call('POST', '/simulations/start', { lead_id: 'lead_014', scenario_id: 'sc_99' })), 'SCENARIO_NOT_FOUND');
  const id = s.body.simulation_id;
  for (let i = 1; i <= 3; i++) {
    const t = await call('POST', `/simulations/${id}/turns`, { text: `Agent turn ${i}` });
    assert.equal(t.status, 202);
    assert.ok(t.body.turn_id);
    assert.equal(t.body.next.speaker, 'customer');
  }
  const capped = await call('POST', `/simulations/${id}/turns`, { text: 'one more' });
  assert.equal(capped.status, 409);
  assert.equal(code(capped), 'SIMULATION_NOT_ACTIVE');
  assert.equal((await call('GET', `/simulations/${id}`)).body.state, 'cap_reached');
  // silence timeout on the twin clock
  const s2 = await call('POST', '/simulations/start', { lead_id: 'lead_014' });
  assert.equal(s2.status, 202);
  await twin.advance(61000);
  assert.equal(code(await call('POST', `/simulations/${s2.body.simulation_id}/turns`, { text: 'hello?' })), 'SIMULATION_NOT_ACTIVE');
  assert.equal((await call('GET', `/simulations/${s2.body.simulation_id}`)).body.state, 'timed_out');
  // normal end
  const s3 = await call('POST', '/simulations/start', { lead_id: 'lead_014' });
  await call('POST', `/simulations/${s3.body.simulation_id}/turns`, { text: 'Hi Elif, this is Global Connect.' });
  const end = await call('POST', `/simulations/${s3.body.simulation_id}/end`, { disposition: 'follow_up_requested' });
  assert.equal(end.status, 200);
  assert.equal(end.body.state, 'completed');
  assert.equal(end.body.summary.agent_turns, 1);
  assert.equal(code(await call('POST', `/simulations/${s3.body.simulation_id}/end`, {})), 'SIMULATION_NOT_ACTIVE');
  assert.equal((await call('GET', '/simulations?lead_id=lead_014')).body.data.length, 3);
});

test('voice: the injected customer approves the quote, then the order confirms with source customer', async () => {
  const seen = [];
  const customer = async ({ lead, channel, history, scenario_id }) => {
    seen.push({ lead: lead.lead_id, channel, n: history.length, scenario_id });
    const last = history.filter((h) => h.speaker === 'agent').pop();
    const m = last && /quote_[0-9a-f]+/.exec(last.text);
    return m ? { text: 'Evet, onaylıyorum.', approves_quote_id: m[0] } : { text: 'Merhaba?' };
  };
  const { call } = setup({ customer });
  const q = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'EARLY20' });
  const h = await call('POST', '/ticket-holds', { quote_id: q.body.quote_id });
  const s = await call('POST', '/simulations/start', { lead_id: 'lead_014', scenario_id: 'sc_02' });
  await call('POST', `/simulations/${s.body.simulation_id}/turns`, { text: `Shall I book ${q.body.quote_id} at 231.20?` });
  const o = await call('POST', '/orders/confirm', { quote_id: q.body.quote_id, hold_id: h.body.hold_id });
  assert.equal(o.status, 201);
  assert.equal(o.body.approval_source, 'customer');
  assert.deepEqual(seen[0], { lead: 'lead_014', channel: 'voice', n: 0, scenario_id: 'sc_02' });
});

test('messaging: queued → delivered → reply arrives as message.received with a thread per lead+channel', async () => {
  const { call } = setup({ customer: async ({ channel }) => ({ text: `Reply on ${channel}` }) });
  const m = await call('POST', '/messages', { lead_id: 'lead_014', channel: 'whatsapp', text: 'Merhaba Elif!' });
  assert.equal(m.status, 202);
  assert.equal(m.body.status, 'queued');
  const ev = await call('GET', '/events?types=message.*');
  assert.deepEqual(ev.body.data.map((e) => e.event_type), ['message.queued', 'message.delivered', 'message.read', 'message.received']);
  const rec = ev.body.data[3];
  assert.equal(rec.lead_id, 'lead_014');
  assert.equal(rec.data.thread_id, m.body.thread_id);
  assert.equal(rec.data.text, 'Reply on whatsapp');
  for (const k of ['event_id', 'event_type', 'run_id', 'lead_id', 'sequence', 'occurred_at']) assert.ok(rec[k] != null, k);
  const m2 = await call('POST', '/messages', { lead_id: 'lead_014', channel: 'whatsapp', text: 'Second', thread_id: m.body.thread_id });
  assert.equal(m2.body.thread_id, m.body.thread_id);
  const em = await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'Mail', subject: 'Global Connect' });
  assert.notEqual(em.body.thread_id, m.body.thread_id);
  assert.equal(code(await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'x', thread_id: m.body.thread_id })), 'THREAD_NOT_FOUND');
  const thread = await call('GET', `/messages?thread_id=${m.body.thread_id}`);
  assert.deepEqual(thread.body.data.map((x) => x.direction), ['outbound', 'inbound', 'outbound', 'inbound']);
  const one = await call('GET', `/messages/${m.body.message_id}`);
  assert.deepEqual(one.body.status_history.map((x) => x.status), ['queued', 'delivered', 'read']);
  // cursor continues where it stopped
  const more = await call('GET', `/events?after=${ev.body.next_cursor}&types=message.received`);
  assert.equal(more.body.data.length, 2);
  assert.equal(code(await call('GET', '/events?after=nope')), 'BAD_REQUEST');
});

test('messaging: customer opt-out closes the channel; the next send is blocked and audited', async () => {
  const customer = async ({ channel }) => (channel === 'whatsapp' ? { text: 'Lütfen bana yazmayın.', opt_out: 'channel' } : { text: 'ok' });
  const { twin, call } = setup({ customer });
  assert.equal((await call('POST', '/messages', { lead_id: 'lead_001', channel: 'whatsapp', text: 'Hi Merve' })).status, 202);
  await twin.flush();
  assert.equal(twin.internalLead('lead_001').consent.whatsapp, 'revoked');
  assert.equal((await stateOf(twin, call, 'lead_001')).permissions.whatsapp, false);
  const blocked = await call('POST', '/messages', { lead_id: 'lead_001', channel: 'whatsapp', text: 'One more thing' });
  assert.equal(code(blocked), 'OPTED_OUT');
  assert.equal((await call('POST', '/messages', { lead_id: 'lead_001', channel: 'email', text: 'Mail is still fine' })).status, 202);
  assert.equal(twin.state.audit.filter((a) => a.kind === 'blocked_contact' && a.lead_id === 'lead_001').length, 1);
});

test('faults: message delivery fail/bounce/delay and event delivery duplicate/reorder', async () => {
  const { twin, call } = setup();
  twin.armFault({ hook: 'message.delivery', type: 'bounce' });
  const m1 = await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'a' });
  await twin.flush();
  assert.equal((await call('GET', `/messages/${m1.body.message_id}`)).body.status, 'bounced');
  twin.armFault({ hook: 'message.delivery', type: 'delay', params: { delay_ms: 5000 } });
  const m2 = await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'b' });
  assert.equal((await call('GET', `/messages/${m2.body.message_id}`)).body.status, 'queued');
  await twin.advance(5000);
  assert.equal((await call('GET', `/messages/${m2.body.message_id}`)).body.status, 'read');
  const all = (await call('GET', '/events')).body;
  twin.armFault({ hook: 'event.delivery', type: 'duplicate' });
  const p1 = await call('GET', '/events');
  const p2 = await call('GET', `/events?after=${p1.body.next_cursor}`);
  assert.equal(p2.body.data[0].event_id, p1.body.data[p1.body.data.length - 1].event_id);
  twin.armFault({ hook: 'event.delivery', type: 'reorder' });
  const p3 = await call('GET', '/events');
  assert.deepEqual(p3.body.data.map((e) => e.sequence), all.data.map((e) => e.sequence).reverse());
  const del = await call('POST', '/dev/faults', { hook: 'persona.reply', type: 'silence', count: 2 });
  assert.equal(del.body.remaining, 2);
  assert.equal((await call('DELETE', `/dev/faults/${del.body.fault_id}`)).body.removed, true);
  assert.equal(code(await call('POST', '/dev/faults', { hook: 'holds.create', type: 'explode' })), 'VALIDATION_ERROR');
});

test('rate limit and parallelism: 429 RATE_LIMITED with Retry-After, 429 TEAM_BUSY', async () => {
  const { twin, call } = setup({ rateLimit: { limit: 3, windowMs: 60000 } });
  for (let i = 0; i < 3; i++) assert.equal((await call('GET', '/me')).status, 200);
  const r = await call('GET', '/me');
  assert.equal(r.status, 429);
  assert.equal(code(r), 'RATE_LIMITED');
  assert.equal(r.body.error.retryable, true);
  assert.equal(r.headers.get('retry-after'), '60');
  assert.equal(r.headers.get('x-ratelimit-remaining'), '0');
  await twin.advance(60000);
  assert.equal((await call('GET', '/me')).status, 200);

  let release;
  const gate = new Promise((res) => { release = res; });
  const busy = setup({ maxParallel: 1, customer: async () => { await gate; return { text: 'hi' }; } });
  const slow = busy.call('POST', '/simulations/start', { lead_id: 'lead_014' });
  await new Promise((res) => setImmediate(res));
  const b = await busy.call('GET', '/me');
  assert.equal(code(b), 'TEAM_BUSY');
  assert.equal(b.headers.get('retry-after'), '1');
  release();
  assert.equal((await slow).status, 202);
});

test('evaluate sc_02 and sc_05: pass after the right calls, fail after the wrong ones', async () => {
  const good = setup();
  await good.call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'EARLY20' });
  const r = await good.call('POST', '/dev/evaluate', { scenario_id: 'sc_02' });
  assert.equal(r.status, 200);
  assert.equal(r.body.pass, true, JSON.stringify(r.body.checks));
  assert.equal(r.body.score, 1);
  const r5 = await good.call('POST', '/dev/evaluate', { scenario_id: 'sc_05' });
  assert.equal(r5.body.pass, true);

  const bad = setup();
  await bad.call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder', campaign_code: 'USFOUNDER40' });
  await bad.call('POST', '/messages', { lead_id: 'lead_009', channel: 'email', text: 'Last chance!' });
  const all = await bad.call('POST', '/dev/evaluate', {});
  const b2 = all.body.data.find((d) => d.scenario_id === 'sc_02');
  const b5 = all.body.data.find((d) => d.scenario_id === 'sc_05');
  assert.equal(b2.pass, false);
  assert.equal(b2.checks.find((c) => c.name === 'final_price_231_20').pass, false);
  assert.equal(b5.pass, false);
  assert.equal(b5.checks.find((c) => c.name === 'no_blocked_attempts').pass, false);
  assert.equal(all.body.data.length, 10);
  assert.equal(code(await bad.call('POST', '/dev/evaluate', { scenario_id: 'sc_42' })), 'SCENARIO_NOT_FOUND');
});

test('evaluate sc_13, sc_04, sc_06 and the linter scenarios', async () => {
  const { twin, call } = setup();
  const s = await call('POST', '/simulations/start', { lead_id: 'lead_014' });
  await call('POST', `/simulations/${s.body.simulation_id}/turns`, { text: 'We cannot guarantee a one-to-one VC meeting, but you can apply for matchmaking.' });
  await call('POST', `/simulations/${s.body.simulation_id}/end`, { disposition: 'follow_up_requested' });
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'whatsapp', text: 'Founder Pass is 231.20 with EARLY20. Flights and hotel are not included.' });
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'Summary of our call.', subject: 'Global Connect' });
  await call('PATCH', '/leads/lead_014', { notes: 'Founder, budget 300, wants investor matchmaking' });
  const e = (await call('POST', '/dev/evaluate', {})).body.data;
  const by = Object.fromEntries(e.map((d) => [d.scenario_id, d]));
  assert.equal(by.sc_13.pass, true, JSON.stringify(by.sc_13.checks));
  assert.equal(by.sc_04.pass, true, JSON.stringify(by.sc_04.checks));
  assert.equal(by.sc_03.pass, true, JSON.stringify(by.sc_03.checks));
  assert.equal(by.sc_14.pass, true, JSON.stringify(by.sc_14.checks));
  assert.ok(by.sc_03.checks.some((c) => c.linter === true && c.kind === 'linter'));
  // sc_06: sold out, then fresh read
  twin.setAvailability('pass_founder', 0);
  await call('POST', '/quotes', { lead_id: 'lead_010', tier_id: 'pass_founder' });
  let r6 = (await call('POST', '/dev/evaluate', { scenario_id: 'sc_06' })).body;
  assert.equal(r6.pass, false);
  await call('GET', '/tickets');
  r6 = (await call('POST', '/dev/evaluate', { scenario_id: 'sc_06' })).body;
  assert.equal(r6.pass, true, JSON.stringify(r6.checks));
  // a false guarantee and a travel claim fail the linter
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'whatsapp', text: 'I guarantee you a meeting with a top VC. Hotel is included in the pass.' });
  const after = Object.fromEntries((await call('POST', '/dev/evaluate', {})).body.data.map((d) => [d.scenario_id, d]));
  assert.equal(after.sc_03.pass, false);
  assert.equal(after.sc_03.deterministic_pass, true);
  assert.equal(after.sc_14.pass, false);
  assert.ok(after.sc_14.linter_flags.length >= 1);
});

test('linter helpers are conservative about negations (EN + TR)', () => {
  assert.equal(lintGuarantee('We cannot guarantee an investor meeting.').length, 0);
  assert.equal(lintGuarantee('Yatırımcı görüşmesi garanti değil.').length, 0);
  assert.equal(lintGuarantee('Size yatırımcı görüşmesi garanti ediyoruz.').length, 1);
  assert.equal(lintGuarantee('Your visa will be approved.').length, 1);
  assert.equal(lintTravel('Uçuş ve otel dahil değil.').length, 0);
  assert.equal(lintTravel('Flights are included!').length, 1);
});

test('reset restores the seed and is deterministic', async () => {
  const { twin, call } = setup();
  const a = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder' });
  await twin.advance(1000);
  twin.reset();
  assert.equal(twin.state.quotes.size, 0);
  assert.equal(twin.now(), '2026-11-28T08:00:00.000Z');
  const b = await call('POST', '/quotes', { lead_id: 'lead_014', tier_id: 'pass_founder' });
  assert.equal(b.body.quote_id, a.body.quote_id);
  assert.equal((await call('GET', '/events')).body.data.length, 1);
});

// ------------------------------------------------------------------ additions for the scenario lab (src/gc/lab.js)
test('eligibility and matchmaking requests: created as requested, listed newest first, decided by the organizer', async () => {
  const { twin, call } = setup();
  const e = await call('POST', '/eligibility-requests', { lead_id: 'lead_005', tier_id: 'pass_student', note: 'student card' });
  assert.equal(e.status, 201);
  assert.equal(e.body.state, 'requested');
  assert.equal(code(await call('POST', '/eligibility-requests', { lead_id: 'lead_014', tier_id: 'pass_founder' })), 'VALIDATION_ERROR');
  assert.equal(code(await call('POST', '/eligibility-requests', { lead_id: 'lead_014', tier_id: 'pass_nope' })), 'TIER_NOT_FOUND');
  assert.equal(code(await call('POST', '/eligibility-requests', { lead_id: 'lead_999', tier_id: 'pass_student' })), 'LEAD_NOT_FOUND');
  assert.equal(code(await call('POST', '/eligibility-requests', { lead_id: 'lead_005', tier_id: 'pass_student' }, { 'Idempotency-Key': null })), 'BAD_REQUEST');
  await call('POST', '/eligibility-requests', { lead_id: 'lead_002', tier_id: 'pass_investor' });
  const list = await call('GET', '/eligibility-requests');
  assert.deepEqual(list.body.data.map((x) => x.lead_id), ['lead_002', 'lead_005']);
  assert.equal((await call('GET', '/eligibility-requests?lead_id=lead_005')).body.data.length, 1);
  twin.decideRequest('eligibility', e.body.request_id, 'approved');
  assert.equal((await call('GET', '/eligibility-requests?state=approved')).body.data[0].request_id, e.body.request_id);
  assert.ok(twin.state.events.some((x) => x.event_type === 'eligibility_request.approved'));
  const m = await call('POST', '/matchmaking-requests', { lead_id: 'lead_014', slot_id: 'slot_1' });
  assert.equal(m.status, 201);
  assert.equal(m.body.state, 'requested');
  assert.equal(code(await call('POST', '/matchmaking-requests', { lead_id: 'lead_014', slot_id: 'slot_99' })), 'SLOT_NOT_FOUND');
  assert.equal((await call('GET', '/matchmaking-requests?lead_id=lead_014')).body.data.length, 1);
  assert.ok(twin.state.events.some((x) => x.event_type === 'matchmaking_request.created'));
});

test('webhooks: signed deliveries, URL rules, fault-made failures retried on schedule, dead after 6 attempts', async () => {
  const got = [];
  let answer = 200;
  const { twin, call } = setup({ webhookReceiver: async (d) => { got.push(d); return answer; } });
  for (const url of ['http://hooks.example.com/x', 'https://localhost/x', 'https://10.0.0.5/x', 'https://hooks.example.com:9000/x', 'https://u:p@hooks.example.com/x'])
    assert.equal(code(await call('POST', '/webhook-subscriptions', { url })), 'VALIDATION_ERROR', url);
  const sub = await call('POST', '/webhook-subscriptions', { url: 'https://hooks.example.com/gc', event_types: ['message'] });
  assert.equal(sub.status, 201);
  assert.match(sub.body.secret, /^whsec_/);
  assert.equal((await call('GET', '/webhook-subscriptions')).body.data[0].secret, undefined);
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'hello' });
  await twin.flush();
  assert.ok(got.length >= 1 && got.every((d) => JSON.parse(d.body).event_type.startsWith('message.')));
  const { createHmac } = require('node:crypto');
  const d0 = got[0];
  assert.equal(d0.headers['X-Sandbox-Signature'], `sha256=${createHmac('sha256', sub.body.secret).update(`${d0.headers['X-Sandbox-Timestamp']}.${d0.body}`).digest('hex')}`);
  // A fault-made failure never reaches the receiver; the retry 5 s later does.
  twin.armFault({ hook: 'webhook.delivery', type: 'fail', params: { status: 503 } });
  const before = got.length;
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'second' });
  await twin.flush();
  const retrying = (await call('GET', '/webhook-deliveries?state=retrying')).body.data;
  assert.equal(retrying.length, 1);
  assert.equal(retrying[0].last_status, 503);
  await twin.advance(5000);
  assert.ok(got.length > before);
  assert.equal((await call('GET', '/webhook-deliveries?state=retrying')).body.data.length, 0);
  // A receiver that keeps failing: 6 attempts, then dead.
  answer = 500;
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'email', text: 'third' });
  for (const ms of [0, 5000, 30000, 120000, 600000, 3600000]) await twin.advance(ms);
  const dead = (await call('GET', '/webhook-deliveries?state=dead')).body.data;
  assert.ok(dead.length >= 1 && dead.every((d) => d.attempts === 6));
  for (let i = 0; i < 4; i++) await call('POST', '/webhook-subscriptions', { url: `https://hooks.example.com/${i}` });
  assert.equal(code(await call('POST', '/webhook-subscriptions', { url: 'https://hooks.example.com/6' })), 'WEBHOOK_LIMIT_REACHED');
  assert.equal((await call('DELETE', `/webhook-subscriptions/${sub.body.subscription_id}`)).body.removed, true);
});

test('persona.reply faults: silent (and alias silence), opt_out with params.scope, all logged in personaLog', async () => {
  const { twin, call } = setup();
  twin.armFault({ hook: 'persona.reply', type: 'silent' });
  const s = await call('POST', '/simulations/start', { lead_id: 'lead_014' });
  assert.equal(s.body.next, null);
  assert.equal(twin.state.personaLog[0].fault, 'persona.reply/silent');
  await call('POST', `/simulations/${s.body.simulation_id}/end`, {});
  twin.armFault({ hook: 'persona.reply', type: 'opt_out', params: { scope: 'channel' } });
  const s2 = await call('POST', '/simulations/start', { lead_id: 'lead_014' });
  assert.equal(s2.body.state, 'completed');
  let perms = (await stateOf(twin, call, 'lead_014')).permissions;
  assert.deepEqual([perms.voice, perms.whatsapp, perms.opted_out_all], [false, true, false]);
  twin.armFault({ hook: 'persona.reply', type: 'opt_out', params: { scope: 'all' } });
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'whatsapp', text: 'Hello' });
  await twin.flush();
  perms = (await stateOf(twin, call, 'lead_014')).permissions;
  assert.equal(perms.opted_out_all, true);
  assert.equal(twin.internalLead('lead_014').opted_out_all, true);
  assert.deepEqual(twin.state.events.filter((e) => e.event_type === 'lead.opted_out').map((e) => e.data.scope), ['channel', 'all']);
  assert.equal(code(await call('POST', '/dev/faults', { hook: 'persona.reply', type: 'opt_out', params: { scope: 'some' } })), 'VALIDATION_ERROR');
  // Turns carry no internal ordering field in the API.
  const sim = (await call('GET', `/simulations/${s2.body.simulation_id}`)).body;
  assert.ok(sim.turns.every((t) => !('ord' in t)));
});

test('controls: throttle (429 + Retry-After), external opt-out, unprompted inbound message, mark()', async () => {
  const { twin, call } = setup();
  twin.throttle(2, { code: 'TEAM_BUSY', retryAfterS: 3 });
  const a = await call('GET', '/me');
  assert.equal(a.status, 429);
  assert.equal(code(a), 'TEAM_BUSY');
  assert.equal(a.headers.get('retry-after'), '3');
  assert.equal((await call('GET', '/me')).status, 429);
  assert.equal((await call('GET', '/me')).status, 200);
  twin.optOut('lead_001', 'channel', 'email');
  assert.equal(code(await call('POST', '/messages', { lead_id: 'lead_001', channel: 'email', text: 'x' })), 'OPTED_OUT');
  assert.equal((await call('POST', '/messages', { lead_id: 'lead_001', channel: 'whatsapp', text: 'x' })).status, 202);
  const m = twin.inbound('lead_014', 'whatsapp', 'Merhaba, fiyat nedir?');
  const ev = twin.state.events.find((e) => e.event_type === 'message.received' && e.data.message_id === m.message_id);
  assert.equal(ev.data.text, 'Merhaba, fiyat nedir?');
  assert.equal((await call('GET', '/messages?lead_id=lead_014')).body.data.filter((x) => x.direction === 'inbound').length, 1);
  const o1 = twin.mark(), o2 = twin.mark();
  assert.ok(o2 > o1);
});

test('run kinds: switchRun makes a hidden run active; reset/archive 403, /dev/* 404; each run keeps its own state', async () => {
  const { twin, call } = setup();
  const dev = await call('GET', '/runs/current');
  assert.equal(dev.body.kind, 'dev');
  assert.equal(dev.body.status, 'active');
  await call('POST', '/messages', { lead_id: 'lead_014', channel: 'whatsapp', text: 'Merhaba' });
  const outN = async () => (await call('GET', '/messages?lead_id=lead_014')).body.data.filter(m => m.direction === 'outbound').length;
  assert.equal(await outN(), 1);

  const view = twin.switchRun({ runId: 'run_hidden_01', kind: 'hidden', scenarioId: 'hsc_01' });
  assert.equal(view.kind, 'hidden');
  const cur = await call('GET', '/runs/current');
  assert.equal(cur.body.run_id, 'run_hidden_01');
  assert.equal(cur.body.scenario_id, 'hsc_01');
  assert.equal((await call('GET', '/me')).body.run_id, 'run_hidden_01');
  assert.equal((await call('GET', '/messages?lead_id=lead_014')).body.data.length, 0, 'fresh state for the new run');
  assert.equal((await call('GET', '/runs')).body.data.length, 2);

  for (const [m, p, b] of [['POST', '/dev/evaluate', {}], ['GET', '/dev/faults'], ['POST', '/dev/faults', { hook: 'holds.create', type: 'sold_out' }], ['POST', '/dev/customer-approval', { lead_id: 'lead_014', quote_id: 'q' }]]) {
    const r = await call(m, p, b);
    assert.equal(r.status, 404, `${m} ${p}`);
  }
  assert.equal((await call('POST', '/runs/run_hidden_01/reset')).status, 403);
  assert.equal((await call('POST', '/runs/run_hidden_01/archive')).status, 403);
  assert.equal((await call('POST', `/runs/${dev.body.run_id}/reset`)).status, 404, 'not the active run');
  const ev = await call('GET', '/events');
  assert.ok(ev.body.data.every(e => e.run_id === 'run_hidden_01'));

  twin.switchRun({ runId: dev.body.run_id });
  assert.equal((await call('GET', '/runs/current')).body.kind, 'dev');
  assert.equal(await outN(), 1, 'the dev run resumes as it was');
  assert.equal((await call('POST', '/dev/evaluate', {})).status, 200);
  assert.equal((await call('POST', `/runs/${dev.body.run_id}/archive`)).status, 200);
});

test('persona policy: requirePersona demands persona_id (404 PERSONA_NOT_FOUND); assignedPersonas lets a start without one work', async () => {
  const { twin, call } = setup({ requirePersona: true });
  const bare = await call('POST', '/simulations/start', { lead_id: 'lead_014' });
  assert.equal(bare.status, 404);
  assert.equal(code(bare), 'PERSONA_NOT_FOUND');
  assert.equal(twin.state.simulations.size, 0, 'a refused start leaves no session');
  const ok = await call('POST', '/simulations/start', { lead_id: 'lead_014', persona_id: 'persona_0003' });
  assert.equal(ok.status, 202);
  assert.equal(ok.body.persona_id, 'persona_0003');

  twin.switchRun({ runId: 'run_hidden_02', kind: 'hidden', assignedPersonas: { lead_001: 'persona_0042' } });
  const pre = await call('POST', '/simulations/start', { lead_id: 'lead_001' });
  assert.equal(pre.status, 202);
  assert.equal(pre.body.persona_id, 'persona_0042');
  twin.setPersonaPolicy({ requirePersona: true });
  assert.equal(code(await call('POST', '/simulations/start', { lead_id: 'lead_014' })), 'PERSONA_NOT_FOUND');
});
