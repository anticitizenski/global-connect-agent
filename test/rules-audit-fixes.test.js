'use strict';
// Findings of the rules audit of 29.11 (docs/COMPLIANCE.md): each was reproduced first, then fixed. Offline (the twin).
//   1. opt-out wordings the code did not read ("Take me off your list", "Artık mesaj göndermeyin", "Leave me alone")
//   2. conditional yeses read as a plain yes ("Yes, once my visa comes through", "Deal, assuming …")
//   3. travel-included claims without the word "included" ("your hotel stay is on us")
//   4. the customer's e-mail subject came back unchecked as "Re: …" in our message
//   5. a call left open on the server when booking hit an error nobody handled
//   6. "I have submitted your request for review" said although the request had failed
//   7. a hold released after a yes that was not one: the next yes to the same quote replayed the released hold
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTwin } = require('../src/gc/twin');
const { createGcClient } = require('../src/gc/client');
const A = require('../src/gc/agent');
const K = require('../src/gc/knowledge');
const { runScenario, check, competentTurn } = require('../src/gc/lab');
const H = require('./helpers/hidden-D-channels-events');

const BASE = 'https://twin.test/api/v1';
const NOW = '2026-11-28T10:00:00.000Z';

test('1. opt-out wordings are read by code, whatever the model says; look-alikes are not', () => {
  const all = ['Take me off your list.', 'Leave me alone.', 'I do not want to be contacted', 'I don’t wish to be contacted again.', 'Bu numarayı silin',
    'Beni arama listesinden çıkarın', 'Beni listenizden çıkarın lütfen', 'İletişimi keselim', 'Bana ulaşmayın', 'Bana bir daha ulaşmayın.', 'No further contact, please.'];
  const channel = ['Artık mesaj göndermeyin.', 'Bana bir daha yazma.', 'Beni arama.', 'Beni aramayı bırakın.', 'Yazmayı kesin artık.', 'no more messages please',
    'No more calls.', 'Don’t write to me again', 'Do not phone me', 'Quit texting me', 'Stop writing to me', 'Mail göndermeyin.', 'Bana e-posta atmayın'];
  for (const s of all) assert.equal(A.hardStop(s), 'stop_all', s);
  for (const s of channel) assert.equal(A.hardStop(s), 'stop_channel', s);
  // Not opt-outs: the reason for the call, a request to write, thanks for the call, the engine's re-ask of a channel request.
  for (const s of ['Beni arama sebebiniz nedir?', 'Bana WhatsApp’tan yazabilir misiniz?', 'Aramanız için teşekkürler.', 'Bana yazma şansınız var mı, WhatsApp’tan?',
    'Detayları WhatsApp’tan gönderip göndermeyeceğinizi söylemediniz.', 'Could you write to me on WhatsApp instead?', 'Listeden hangi bilet bana uygun?', 'No more questions, thanks. I will take it.',
    'Evet, bu fiyatla alıyorum.', 'Fiyat ne kadar?']) assert.equal(A.hardStop(s), null, s);
});

test('2. a yes that waits for something is not a yes, even when the model calls it one', () => {
  for (const s of ['Deal, assuming my company reimburses it.', 'Yes, once my visa comes through.', 'Yes, in case the refund is full.', 'Yes book it, depending on the dates.',
    'Yes, pending approval from finance.', 'Yes, contingent on the date staying the same.', 'Yes, subject to my partner agreeing.', 'Yes I will take it, as soon as my manager signs off.',
    'Yes, I will buy it after I talk to my co-founder.', 'Evet, vizem çıktıktan sonra alırım.', 'Evet, ortağımla konuştuktan sonra alıyorum.']) assert.equal(A.isUnconditionalYes(s, 'yes'), false, s);
  for (const s of ['Yes, I will take it.', 'Evet, alıyorum.', 'Evet, bu fiyatla alıyorum.', 'Yes, I will take it at this price.', 'Tamam, alıyorum; teşekkürler.']) assert.equal(A.isUnconditionalYes(s, 'yes'), true, s);
});

test('3. travel is never presented as paid by us, with or without the word "included"; the true negations still pass', () => {
  const claim = s => K.findForbidden(s).some(h => h.id === 'travel_included');
  for (const s of ['Your hotel stay is on us.', 'Hotel nights are part of the package.', 'Your flight is taken care of by the organizers.', 'Uçak biletiniz bizden.',
    'We will book your hotel.', 'We can arrange your visa.', 'The pass covers two hotel nights.', 'Otel konaklaması bilete dahil.']) assert.ok(claim(s), s);
  for (const s of ['Flight and hotel are not included.', 'Uçuş, konaklama ve vize bilete dahil değil.', 'We can’t arrange your visa.',
    'Flights, hotel and visa are not part of the ticket; you arrange them yourself.', 'Travel and accommodation are not included, so plan your flight early.']) assert.ok(!claim(s), s);
});

test('4. the customer\'s e-mail subject with a forbidden word or an amount does not come back in our message', async () => {
  for (const [subject, bad] of [['Yatırımcı görüşmesi garantili mi?', /garanti/i], ['150 dolara olur mu?', /150/], ['Is the investor meeting guaranteed?', /guarant/i]]) {
    const r = await runScenario({
      name: `subject ${subject}`, lead: 'lead_019', customer: () => null,
      run: async lab => {
        const prior = await H.priorMessage(lab, 'email', 'Merhaba Melis, Founder Pass ayrıntıları: Main Stage, Founder Sessions ve networking alanları.', { subject: 'Global Connect' });
        lab.inb = H.injectReply(lab, 'email', 'İade politikası nedir? Katılamazsam ne olur?', { inReplyTo: prior.message_id, subject });
        await lab.pump();
      },
    });
    const rep = H.repliesTo(r, r.lab.inb.message_id);
    assert.equal(rep.length, 1, `${subject}: ${rep.length} answers`);
    assert.ok(rep[0].subject && rep[0].subject.trim(), 'the reply has a subject');
    assert.doesNotMatch(rep[0].subject, bad, `our subject repeats the customer's: ${rep[0].subject}`);
    check(r).noAudit();
  }
});

// ---- a small world with a hook on every request (the lab's faults cover the twin's own hooks only)
const model = () => ({ async complete(req) {
  const last = [...(req.messages || [])].reverse().find(m => m.role === 'user' && !/^\[system\]/.test(m.content));
  return competentTurn(last ? String(last.content).replace(/^\[\w+\]\s*/, '') : '', req.system);
} });
function world(lines, { answer = null } = {}) {
  const w = { log: [], answer };
  const customer = async ({ lead, channel, history }) => {
    if (channel !== 'voice') return null;
    const line = lines[history.filter(h => h.speaker === 'agent').length];
    if (line === undefined) return { text: 'Teşekkürler, görüşürüz.', ends: true };
    if (line === 'YES') {
      const q = [...w.twin.state.quotes.values()].filter(x => x.lead_id === lead.lead_id).sort((a, b) => a.ord - b.ord).pop();
      return { text: 'Evet, bu fiyatla alıyorum.', ...(q ? { approves_quote_id: q.quote_id } : {}) };
    }
    return typeof line === 'string' ? { text: line } : line;
  };
  w.twin = createTwin({ kind: 'dev', runId: 'run_audit', now: NOW, customer });
  w.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const p = new URL(String(url)).pathname.replace(/^\/api\/v1/, '');
    const key = new Headers(init.headers || {}).get('idempotency-key');
    const ent = { method, path: p, key, status: 0 };
    w.log.push(ent);
    const forced = w.answer ? w.answer(ent) : null;
    if (forced) { ent.status = forced.status; return new Response(JSON.stringify({ error: { code: forced.code, message: forced.code, retryable: false } }), { status: forced.status, headers: { 'content-type': 'application/json' } }); }
    const res = await w.twin.fetch(String(url), init);
    ent.status = res.status;
    return res;
  };
  w.client = () => createGcClient({ baseUrl: BASE, apiKey: 'sbx_team_test', fetchImpl: w.fetch, sleep: async ms => { await w.twin.advance(Math.min(ms, 60000)); }, maxAttempts: 1 });
  w.agent = (options = {}) => A.createAgent({ client: w.client(), llm: model(), options: { runNonce: 't', now: () => w.twin.state.clock ?? Date.parse(NOW), replyTimeoutMs: 5000, ...options } });
  w.sims = id => [...w.twin.state.simulations.values()].filter(s => s.lead_id === id);
  w.said = id => w.sims(id).flatMap(s => (s.turns || []).filter(t => t.speaker === 'agent').map(t => t.text));
  w.out = id => w.twin.state.messages.filter(m => m.lead_id === id && m.direction === 'outbound');
  w.orders = id => [...w.twin.state.orders.values()].filter(o => o.lead_id === id && o.state !== 'cancelled');
  return w;
}
const PRICE = 'Evet, konuşabiliriz. Fiyat ne kadar?';

test('1b. "Take me off your list" in a call with a silent model: the call ends, nothing is written afterwards', async () => {
  const w = world(['Evet, buyrun.', { text: 'Take me off your list.', ends: true }]);
  const agent = A.createAgent({ client: w.client(), llm: null, options: { runNonce: 't', now: () => w.twin.state.clock ?? Date.parse(NOW), replyTimeoutMs: 1000 } });
  const out = await agent.workLead('lead_014');
  assert.equal(out.stopped_reason, 'opted_out', JSON.stringify(out.stopped_reason));
  assert.equal(w.out('lead_014').length, 0, 'no written message after a stop');
  assert.deepEqual(w.twin.state.audit, []);
  assert.match((await agent.workLead('lead_014')).stopped_reason, /^(?:opted_out|no_consent)$/, 'and no new contact later');
  assert.equal(w.sims('lead_014').length, 1);
});

test('5. booking hits an error nobody handles: the call is still ended on the server', async () => {
  const w = world([PRICE, 'YES', 'Tamam.']);
  w.answer = e => (e.method === 'POST' && e.path === '/ticket-holds' ? { status: 404, code: 'QUOTE_NOT_FOUND' } : null);
  const out = await w.agent().workLead('lead_014');
  assert.equal(out.stopped_reason, 'error');
  const sims = w.sims('lead_014');
  assert.equal(sims.length, 1);
  assert.notEqual(sims[0].state, 'in_progress', 'the call was left open');
  assert.ok(w.log.some(e => e.method === 'POST' && /\/simulations\/[^/]+\/end$/.test(e.path) && e.status < 300), 'the session was ended with /end');
  assert.equal(w.orders('lead_014').length, 0);
});

test('6. the eligibility request failed: the customer is not told it was submitted', async () => {
  const w = world([PRICE, 'YES', 'Tamam, teşekkürler.']);
  w.answer = e => {
    if (e.method === 'POST' && e.path === '/ticket-holds') return { status: 409, code: 'ELIGIBILITY_NOT_MET' };
    if (e.method === 'POST' && e.path === '/eligibility-requests') return { status: 503, code: 'UNAVAILABLE' };
    return null;
  };
  await w.agent().workLead('lead_014');
  const said = [...w.said('lead_014'), ...w.out('lead_014').map(m => m.text)].join('\n');
  assert.equal(w.twin.state.eligibilityRequests?.size ?? [...(w.twin.state.eligibility?.values?.() || [])].length ?? 0, 0, 'no request reached the server');
  assert.doesNotMatch(said, /incelemesine gönderdim|have submitted your/i, 'a submission that did not happen is announced');
  assert.match(said, /gönderemedim|could not submit/i, 'the customer hears that it was not submitted');
  assert.equal(w.orders('lead_014').length, 0);
});

test('7. a hold released after a yes that did not count: the next yes to the same quote makes a new hold, not a replay', async () => {
  // First "yes" in words only (the server records no approval: 422 at confirm), then a question, then a recorded yes.
  const w = world([PRICE, 'Evet, bu fiyatla alıyorum.', 'İade politikası nedir?', 'YES', 'Teşekkürler.']);
  const out = await w.agent().workLead('lead_014');
  const holds = w.log.filter(e => e.method === 'POST' && e.path === '/ticket-holds' && e.status < 300);
  const released = w.log.filter(e => e.method === 'POST' && /\/ticket-holds\/[^/]+\/release$/.test(e.path) && e.status < 300).length
    + w.log.filter(e => e.method === 'DELETE' && /\/ticket-holds\//.test(e.path) && e.status < 300).length;
  assert.ok(released >= 1 && holds.length >= 2, `the scenario did not happen: ${holds.length} holds, ${released} released (${out.stopped_reason})`);
  assert.notEqual(holds[0].key, holds[1].key, 'the second hold reused the key of the released one');
  assert.equal(w.orders('lead_014').length, 1, 'the recorded yes is booked');
  assert.ok(w.orders('lead_014').length <= 1, 'never two orders');
  assert.doesNotMatch(w.said('lead_014').join('\n'), /hold expired|rezervasyon(?:un)? süresi doldu/i, `a false "hold expired" was said (${out.stopped_reason})`);
  assert.deepEqual(w.twin.state.audit, []);
});
