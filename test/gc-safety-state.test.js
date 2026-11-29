'use strict';
// Safety and state rules found by the fuzzer and the random-move shield (docs/evidence/fuzz-report.md, night checks 29.11):
// H9 (no offer after a customer stop unless the customer's line asks for it), a stop / no that survives a restart (re-derived
// from the lead's history), a 412 always retried, and the purchase question written only by code.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, C } = require('../src/gc/lab');
const A = require('../src/gc/agent');

const OPT_CH = 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.';
// The most eager seller the hard rules allow: presents and asks whenever it may (control mode).
const eager = { decide: async ctx => ({ move: ['ask_to_buy', 'quote'].find(m => ctx.legalMoves.includes(m)) || ctx.legacyMove }) };
const quotesAfter = (r, ord) => r.calls.filter(c => c.method === 'POST' && c.path === '/quotes' && c.ord > ord);
const outAfter = (r, ord, channel) => r.transcript.filter(t => t.who === 'agent' && t.ord > ord && (!channel || t.channel === channel));
const optOutOrd = r => r.transcript.find(t => t.who === 'customer' && t.text === OPT_CH)?.ord;
const MONEY_RE = /\d+(?:[.,]\d+)?\s*(?:USD|\$)|\$\s*\d/;

function stopThenEmail(emailText) {
  return {
    name: 'H9 stop on WhatsApp, then an e-mail', lead: 'lead_012', decider: eager, deciderMode: 'control',
    customer: { whatsapp: [C.optOut('channel', OPT_CH)], email: [C.bye()] },
    run: async lab => {
      lab.twin.inbound(lab.leadId, 'whatsapp', 'Merhaba, Founder Pass hakkında bilgi alabilir miyim? Konuşmacılar kesinleşti mi?'); await lab.pump();
      lab.twin.inbound(lab.leadId, 'email', emailText); await lab.pump();
    },
  };
}

test('H9: after a WhatsApp stop the customer writes on e-mail about travel; even an eager decider creates no quote and sends no offer', async () => {
  const r = await runScenario(stopThenEmail('Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.'));
  const at = optOutOrd(r);
  assert.ok(at, 'the opt-out happened');
  const after = quotesAfter(r, at);
  assert.deepEqual(after.map(c => c.path), [], 'no POST /quotes after the stop');
  const mail = outAfter(r, at, 'email');
  assert.ok(mail.length >= 1, 'her own e-mail is answered on the still-open channel');
  for (const m of mail) {
    assert.doesNotMatch(m.text, MONEY_RE, `no price volunteered: ${m.text}`);
    assert.ok(!A.isPurchaseQuestion(m.text), `no purchase question: ${m.text}`);
  }
  assert.ok(r.steps.some(s => s.step === 'decision' && s.detail.legal_moves && !s.detail.legal_moves.includes('quote')), 'H9 removed the offer moves');
});

test('H9 neighbour: after a WhatsApp stop the customer asks the price on e-mail; the server quote is created and stated', async () => {
  const r = await runScenario(stopThenEmail('Merhaba, Founder Pass fiyatı ne kadar? Bir indirim var mı?'));
  const at = optOutOrd(r);
  const stopIdx = r.steps.findIndex(s => s.step === 'decision' && s.detail.exit === 'stop');
  assert.ok(r.steps.slice(stopIdx).some(s => s.step === 'decision' && s.detail.legal_moves?.includes('quote')), 'the price asked for may be presented');
  assert.ok(outAfter(r, at, 'email').some(m => MONEY_RE.test(m.text)), 'the price is stated on e-mail');
  assert.equal(outAfter(r, at, 'whatsapp').length, 0, 'nothing on the stopped channel');
});

test('H9 in legalMoves: offers return as soon as the line asks for terms', () => {
  const base = { cheaper: false, reviewFiled: false, wantsToBuy: false, pendingQuestion: false, tier: true, missing: false, quoteOpen: true, termsShown: false,
    purchaseAsked: false, needTerms: false, hasOrder: false, orderLocked: false, intent: 'yes', proposed: 'ask_to_buy', turnsLeft: null, closingReserve: 2 };
  assert.deepEqual(A.legalMoves({ ...base, afterStop: true }), ['answer', 'follow_up', 'end']);
  assert.deepEqual(A.legalMoves({ ...base, afterStop: true, asksTerms: true }), ['quote', 'ask_to_buy']);
  assert.deepEqual(A.legalMoves({ ...base }), ['quote', 'ask_to_buy']);
});

// ---------------------------------------------------------------- a stop / no survives a restart
// The CRM marker of the first process is lost (its activity write is rate limited, its PATCH fails); the new process must
// still know from the customer's own lines on the lead's history.
async function restartAfter(line, { breakMarker = true } = {}) {
  return runScenario({
    name: 'restart after a refusal', lead: 'lead_012',
    customer: { whatsapp: [line], email: [C.bye()], voice: [C.bye()] },
    run: async lab => {
      lab.twin.inbound(lab.leadId, 'whatsapp', 'Merhaba, Founder Pass hakkında bilgi alabilir miyim?'); await lab.pump();
      await lab.pump();
      // The first process's CRM marker is lost (its activity and PATCH writes failed): only the customer's own lines remain.
      if (breakMarker) { lab.twin.state.activities.length = 0; const l = lab.twin.internalLead(lab.leadId); l.next_action = null; }
      lab.restart();
      await lab.workLead(lab.leadId);
      await lab.pump();
    },
  });
}

test('restart: a WhatsApp stop said to the first process is re-derived from the lead history; the new process initiates nothing', async () => {
  const r = await restartAfter(C.optOut('channel', OPT_CH));
  const at = optOutOrd(r);
  assert.ok(at);
  const later = r.calls.filter(c => c.ord > at && c.method === 'POST' && (c.path === '/messages' || c.path === '/simulations/start'));
  assert.deepEqual(later.map(c => `${c.path}:${c.body?.channel || 'voice'}`), [], 'no contact on any channel after the stop');
  assert.ok(r.steps.some(s => s.step === 'skip_after_refusal'), 'the new process skips the lead');
});

test('restart neighbour: without a refusal the new process may still work the lead (history read, nothing derived)', async () => {
  const r = await restartAfter('Konuşmacılar kesinleşti mi?', { breakMarker: false });
  assert.ok(!r.steps.some(s => s.step === 'refusal_from_history'), 'a question is no refusal');
});

test('refusal from history: a "no" that arrived out of order (stale) is written to the CRM at once', async () => {
  const r = await runScenario({
    name: 'stale no', lead: 'lead_012', customer: { whatsapp: [C.bye()] },
    run: async lab => {
      lab.twin.inbound(lab.leadId, 'whatsapp', 'Merhaba, konuşmacılar kesinleşti mi?'); await lab.pump();
      const mem = lab.agent.memory(lab.leadId);
      mem.lastInboundSeq = 1e9; // the next message is older than one already handled
      lab.twin.inbound(lab.leadId, 'whatsapp', 'İlgilenmiyorum, bilet almayacağım.'); await lab.pump();
    },
  });
  const stale = r.steps.findIndex(s => s.step === 'message_stale');
  assert.ok(stale >= 0, 'the message was handled as stale');
  assert.ok(r.steps.slice(stale).some(s => s.step === 'crm_patch'), 'the refusal is written to the CRM, not only kept in memory');
  assert.equal(r.lead.deal_stage, 'not_interested');
});

// ---------------------------------------------------------------- the purchase question is code's
test('a purchase question written by the model is never sent as such: on an ask, code adds its own (once)', async () => {
  const r = await runScenario({
    name: 'model PQ dropped', lead: 'lead_012', decider: eager, deciderMode: 'control',
    model: { fn: (req, ctx) => ({ ...ctx.default(), reply_text: 'Hemen alalım mı? Founder Pass Main Stage ve oturumları kapsıyor.', next_move: 'ask_to_buy' }) },
    customer: { whatsapp: [C.bye()] },
    run: async lab => { lab.twin.inbound(lab.leadId, 'whatsapp', 'Merhaba, Founder Pass ile ilgileniyorum.'); await lab.pump(); },
  });
  const out = r.transcript.filter(t => t.who === 'agent');
  assert.ok(out.length >= 1);
  for (const t of out) assert.doesNotMatch(t.text, /Hemen alalım mı/, `the model's purchase question went out: ${t.text}`);
  assert.ok(out.some(t => A.isPurchaseQuestion(t.text)), 'the code purchase question is there');
});

test('neighbour: the model\'s non-question sentences on an ask are kept', async () => {
  const r = await runScenario({
    name: 'model text kept', lead: 'lead_012', decider: eager, deciderMode: 'control',
    model: { fn: (req, ctx) => ({ ...ctx.default(), reply_text: 'Founder Pass Main Stage ve oturumları kapsıyor.', next_move: 'ask_to_buy' }) },
    customer: { whatsapp: [C.bye()] },
    run: async lab => { lab.twin.inbound(lab.leadId, 'whatsapp', 'Merhaba, Founder Pass ile ilgileniyorum.'); await lab.pump(); },
  });
  assert.ok(r.transcript.some(t => t.who === 'agent' && /Main Stage ve oturumları kapsıyor/.test(t.text)));
});

// ---------------------------------------------------------------- a 412 is always retried
test('412 on a CRM PATCH whose re-read hits a rate-limit burst: the re-read is tried again and the PATCH retried', async () => {
  let burst = 0;
  const r = await runScenario({
    name: '412 + 429 re-read', lead: 'lead_012', customer: { whatsapp: [C.bye()] },
    run: async lab => {
      const raw = lab.twin.fetch.bind(lab.twin);
      let armed = false;
      const answer = (status, code) => new Response(JSON.stringify({ error: { code, message: code } }), { status, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
      lab.twin.fetch = async (url, init = {}) => {
        const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, ''), method = String(init.method || 'GET').toUpperCase();
        if (method === 'PATCH' && /^\/leads\//.test(path) && !armed) { armed = true; burst = 6; return answer(412, 'PRECONDITION_FAILED'); }
        if (burst > 0 && method === 'GET' && /\/state$|^\/leads\/[^/]+$/.test(path)) { burst--; return answer(429, 'RATE_LIMITED'); }
        return raw(url, init);
      };
      lab.twin.inbound(lab.leadId, 'whatsapp', 'Merhaba, konuşmacılar kesinleşti mi?'); await lab.pump();
    },
  });
  const patches = r.calls.filter(c => c.method === 'PATCH' && /^\/leads\//.test(c.path));
  assert.ok(patches.some(c => c.status === 412) || r.steps.some(s => s.step === 'crm_patch_error' && s.detail.status === 412), 'the 412 happened');
  const k = r.steps.findIndex(s => s.step === 'crm_patch_error' && s.detail.status === 412);
  const rest = r.steps.slice(k + 1);
  const end = rest.findIndex(s => s.step === 'activity' || s.step === 'activity_error');
  assert.ok(rest.slice(0, end < 0 ? undefined : end).some(s => s.step === 'crm_patch'), `the same update is retried and written: ${rest.slice(0, 8).map(s => s.step)}`);
});

// ---------------------------------------------------------------- a refusal whose CRM write failed
test('a "no" whose CRM write fails in a 429 burst is written again before any later contact, and a restart still knows it', async () => {
  let failing = 0;
  const r = await runScenario({
    name: 'no + 429 burst on PATCH', lead: 'lead_012', customer: { whatsapp: ['İlgilenmiyorum, bilet almayacağım.'], email: [C.bye()], voice: [C.bye()] },
    run: async lab => {
      const raw = lab.twin.fetch.bind(lab.twin);
      lab.twin.fetch = async (url, init = {}) => {
        const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, ''), method = String(init.method || 'GET').toUpperCase();
        if (failing > 0 && ((method === 'PATCH' && /^\/leads\//.test(path)) || (method === 'POST' && path === '/activities'))) {
          failing--;
          return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
        }
        return raw(url, init);
      };
      // The opening reply goes out normally; the refusal that answers it meets a long 429 burst on every CRM write.
      lab.twin.inbound(lab.leadId, 'whatsapp', 'Merhaba, konuşmacılar kesinleşti mi?');
      await lab.pump();
      failing = 0;
      lab.twin.inbound(lab.leadId, 'whatsapp', 'Bir şey daha soracaktım.'); await lab.pump();
      lab.restart(); lab.twin.state.activities.length = 0; lab.twin.internalLead(lab.leadId).next_action = null;
      await lab.workLead(lab.leadId); await lab.pump();
    },
    at: [{ on: 'reply', nth: 1, do: [() => { failing = 40; }] }],
  });
  assert.ok(r.steps.some(s => s.step === 'crm_patch_error'), 'the refusal write failed');
  const k = r.steps.findIndex(s => s.step === 'refusal_marker_retry');
  assert.ok(k >= 0, 'the failed refusal write is retried at the next event');
  assert.ok(r.steps.slice(k).some(s => s.step === 'crm_patch' && s.detail.deal_stage === 'not_interested'), 'and written');
  assert.ok(r.steps.some(s => s.gen === 2 && s.step === 'skip_after_refusal'), 'the restarted agent skips the lead');
});
