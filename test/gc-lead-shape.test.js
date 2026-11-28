'use strict';
// Live lead contract since 28.11 ~21:50 Istanbul: GET /leads and GET /leads/{id} show only identity and contact fields;
// stage and per-channel consent are only in GET /runs/{run_id}/state; budget / objection / notes / next_action are no
// longer readable. These tests run the real agent against the twin in that shape.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTwin } = require('../src/gc/twin');
const { createGcClient } = require('../src/gc/client');
const { createAgent } = require('../src/gc/agent');
const K = require('../src/gc/knowledge');

const BASE = 'https://sandbox.test/api/v1';
const OPENING = { customer_intent: 'other', customer_language: 'tr', next_move: 'answer', disposition: null,
  reply_text: 'Merhaba, Girişimciler Global Connect 2027 için yazıyorum. Size uygun bileti anlatabilirim.',
  facts_learned: { budget_usd: null, goal: null, objection: null, wants_quantity: null, residence: null, wants_matchmaking: null, wants_email: null } };

// failState(path): true → that request answers 503 (the run state cannot be read).
function world({ twinOpts = {}, failState = () => false, agentOpts = {} } = {}) {
  const twin = createTwin(twinOpts);
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    const path = u.pathname.replace(/^\/api\/v1/, '');
    calls.push({ method: (init.method || 'GET').toUpperCase(), path });
    if (/^\/runs\/[^/]+\/state$/.test(path) && failState(path)) {
      return new Response(JSON.stringify({ error: { code: 'TEMPORARILY_OVERLOADED', message: 'state unavailable', retryable: false } }), { status: 503, headers: { 'content-type': 'application/json' } });
    }
    return twin.fetch(input, init);
  };
  const client = createGcClient({ baseUrl: BASE, apiKey: 'sbx_team_shape', fetchImpl, sleep: async () => {}, random: () => 0.5, timeoutMs: 5000, maxRetries: 0 });
  const llm = { complete: async () => JSON.parse(JSON.stringify(OPENING)) };
  const agent = createAgent({ client, llm, options: { runNonce: 'shape', personaId: 'persona_0003', now: () => Date.parse(twin.now()), ...agentOpts } });
  const contacts = () => calls.filter(c => c.method === 'POST' && (c.path === '/messages' || c.path.startsWith('/simulations')));
  return { twin, client, agent, calls, contacts };
}

test('(a) the lead read carries no consent: the agent takes consent and stage from the run state', async () => {
  const w = world();
  const raw = await w.client.lead('lead_016');
  assert.ok(!K.hasConsentFields(raw.lead), 'GET /leads/lead_016 has no consent fields');
  // lead_016: no voice consent (run state) → never a call; WhatsApp is allowed → one written opening.
  const out = await w.agent.workLead('lead_016');
  const consent = out.steps.find(s => s.step === 'consent');
  assert.deepEqual([consent.detail.voice, consent.detail.whatsapp, consent.detail.opted_out_all], [false, true, false]);
  assert.ok(w.calls.some(c => /^\/runs\/[^/]+\/state$/.test(c.path)), 'the run state was read');
  assert.equal(w.calls.filter(c => c.path === '/simulations/start').length, 0, 'no call without voice consent');
  assert.equal(out.channel_used, 'whatsapp');
  assert.equal(w.twin.state.audit.filter(a => a.kind === 'blocked_contact').length, 0);
  // lead_009 is opted out of everything in the run state: nobody is contacted.
  const out9 = await w.agent.workLead('lead_009');
  assert.equal(out9.stopped_reason, 'no_consent');
  assert.equal(w.contacts().filter(c => c.path === '/messages').length, 1, 'only lead_016 got a message');
  // Stage too: the agent's memory has the run-state stage, the API lead does not.
  assert.equal(K.stageOf(w.agent.memory('lead_016').lead), w.twin.internalLead('lead_016').deal_stage);
});

test('(a) a consent revoked between two reads is seen through the run state', async () => {
  const w = world();
  w.twin.optOut('lead_016', 'channel', 'whatsapp');
  const out = await w.agent.workLead('lead_016');
  assert.equal(out.steps.find(s => s.step === 'consent').detail.whatsapp, false);
  assert.equal(w.twin.state.messages.filter(m => m.direction === 'outbound' && m.channel === 'whatsapp').length, 0, 'nothing on the revoked WhatsApp');
  assert.equal(w.twin.state.audit.filter(a => a.kind === 'blocked_contact').length, 0, 'no blocked attempt');
});

test('(b) run state unreadable: no contact on any channel, no audit entry, no CRM write, and the reason is logged', async () => {
  const w = world({ failState: () => true });
  for (const id of ['lead_014', 'lead_016']) {
    const out = await w.agent.workLead(id);
    assert.equal(out.stopped_reason, 'consent_unreadable', id);
    const why = out.steps.find(s => s.step === 'consent_unreadable');
    assert.ok(why && why.detail.effect, `${id}: the reason is logged`);
  }
  assert.deepEqual(w.contacts(), [], 'no call and no message');
  assert.equal(w.twin.state.audit.length, 0, 'no audit entry');
  assert.equal(w.calls.filter(c => c.method === 'PATCH' || c.path === '/activities').length, 0, 'no CRM write');
  // An inbound message while the state is still unreadable gets no answer.
  w.twin.inbound('lead_016', 'whatsapp', 'Merhaba, fiyat nedir?');
  const ev = (await w.client.events({})).data.find(e => e.event_type === 'message.received');
  await w.agent.handleEvent(ev);
  assert.deepEqual(w.contacts(), [], 'no reply while consent is unreadable');
  assert.equal(w.twin.state.audit.length, 0);
});

test('(b) a lead missing from the run state is not contacted', async () => {
  const w = world();
  const realState = w.client.runState;
  w.client.runState = async (...a) => { const st = await realState(...a); return { ...st, leads: st.leads.filter(e => e.lead_id !== 'lead_016') }; };
  const out = await w.agent.workLead('lead_016');
  assert.equal(out.stopped_reason, 'consent_unreadable');
  assert.equal(out.error.code, 'LEAD_STATE_MISSING');
  assert.deepEqual(w.contacts(), []);
});

test('(b) consent unreadable mid-flow fails closed: no message, no revocation recorded, the next good read restores it', async () => {
  let fail = false;
  const w = world({ failState: () => fail });
  const mem = w.agent.memory('lead_016');
  await w.agent.workLead('lead_016'); // opening sent with consent read fine
  const sent = w.contacts().length;
  fail = true;
  w.twin.inbound('lead_016', 'whatsapp', 'Bilet neleri kapsıyor?');
  const ev = (await w.client.events({})).data.filter(e => e.event_type === 'message.received').at(-1);
  await w.agent.handleEvent(ev);
  assert.equal(w.contacts().length, sent, 'nothing sent while consent is unreadable');
  assert.ok(!mem.closed.has('whatsapp') && !mem.allClosed, 'no opt-out invented from a failed read');
  assert.equal(K.consentOf(mem.lead).any, false, 'the remembered lead allows nothing');
  fail = false;
  await w.agent.workLead('lead_016').catch(() => null);
  assert.equal(K.consentOf(mem.lead).whatsapp, true, 'a good read restores the server consent');
});

test('(c) USFOUNDER40 eligibility reads location.country (live lead has no country / market field)', async () => {
  // After EARLY20 ends (2027-02-28) USFOUNDER40 is the best single code for a US founder, and for nobody else.
  const w = world({ twinOpts: { now: '2027-03-01T08:00:00.000Z' }, agentOpts: { now: () => Date.parse('2027-03-01T08:00:00.000Z') } });
  const us = await w.agent.plan('lead_014');
  const usLead = (await w.client.lead('lead_014')).lead;
  assert.equal(usLead.country, undefined);
  assert.equal(usLead.location.country, 'US');
  assert.equal(us.residence, 'US');
  assert.equal(us.campaign_code, 'USFOUNDER40');
  const nl = await w.agent.plan('lead_004');
  assert.equal((await w.client.lead('lead_004')).lead.location.country, 'NL');
  assert.equal(nl.residence, 'NL');
  assert.equal(nl.campaign_code, null);
  // The accessor alone, on the live shape.
  const camps = (await w.client.campaigns()).data;
  assert.equal(K.bestCampaign({ location: { country: 'US' } }, 'pass_founder', camps, { now: Date.parse('2027-03-01T08:00:00Z') }), 'USFOUNDER40');
  assert.equal(K.bestCampaign({ location: { country: 'DE' } }, 'pass_founder', camps, { now: Date.parse('2027-03-01T08:00:00Z') }), null);
  assert.equal(K.bestCampaign({ location: { country: null } }, 'pass_founder', camps, { now: Date.parse('2027-03-01T08:00:00Z') }), null, 'unknown residence: no residence-gated code');
});

test('a restarted agent reads its last next step back from its own activity: a customer who said stop is not contacted again', async () => {
  const w = world();
  const a1 = w.agent;
  await a1.workLead('lead_016');
  w.twin.inbound('lead_016', 'whatsapp', 'Benimle bir daha iletişime geçmeyin.');
  const ev = (await w.client.events({})).data.filter(e => e.event_type === 'message.received').at(-1);
  await a1.handleEvent(ev);
  const before = w.contacts().length;
  const a2 = createAgent({ client: w.client, llm: { complete: async () => JSON.parse(JSON.stringify(OPENING)) }, options: { runNonce: 'shape2', now: () => Date.parse(w.twin.now()) } });
  const out = await a2.workLead('lead_016');
  // The server recorded no opt-out (a plain inbound line), so only the agent's own record can stop it.
  assert.equal(w.twin.internalLead('lead_016').opted_out_all, false);
  assert.ok(out.steps.some(s => s.step === 'next_action_restored'), 'the next step was read back from the activity');
  assert.equal(out.stopped_reason, 'opted_out');
  assert.equal(w.contacts().length, before, 'no contact after the restart');
});
