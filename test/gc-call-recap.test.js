'use strict';
// The written follow-up owed after every voice session (live cycle 3, lead_014 called six times, one call per open
// scenario): exactly one recap per completed call, on the channel the customer asked for IN THAT CALL (consent allowing),
// with content about that call, never suppressed because an earlier call's recap looked the same, never sent twice for
// one call (also across a process restart). Offline: the sandbox twin with scenario-scripted customers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTwin } = require('../src/gc/twin');
const { createGcClient } = require('../src/gc/client');
const { createAgent } = require('../src/gc/agent');
const { competentTurn } = require('../src/gc/lab');

const BASE = 'https://twin.test/api/v1';
const NOW = '2026-11-28T10:00:00.000Z';

const model = () => ({ async complete(req) {
  const msgs = req.messages || [];
  const last = [...msgs].reverse().find(m => m.role === 'user' && !/^\[system\]/.test(m.content));
  return competentTurn(last ? String(last.content).replace(/^\[\w+\]\s*/, '') : '', req.system);
} });

// Voice lines in order, one per agent turn; "YES" approves the lead's newest open quote like the real engine.
function script(w, lines, written = null) {
  return async ({ lead, channel, history }) => {
    if (channel !== 'voice') return typeof written === 'function' ? written({ lead, channel, history }) : (written ? { text: written } : null);
    const n = history.filter(h => h.speaker === 'agent').length;
    const line = lines[n];
    if (line === undefined) return { text: 'Teşekkürler, görüşürüz.', ends: true };
    if (line === 'YES') {
      const q = [...w.twin.state.quotes.values()].filter(x => x.lead_id === lead.lead_id).sort((a, b) => a.ord - b.ord).pop();
      return { text: 'Evet, bu fiyatla alıyorum.', ...(q ? { approves_quote_id: q.quote_id } : {}) };
    }
    return typeof line === 'string' ? { text: line } : line;
  };
}
function world(scenarios, { written = null } = {}) {
  const w = { fail: null };
  const sc = {};
  for (const [id, lines] of Object.entries(scenarios)) sc[id] = script(w, lines, written);
  w.twin = createTwin({ kind: 'dev', runId: 'run_recap', now: NOW, customer: script(w, ['Evet, buyrun.'], written), scenarioCustomers: sc });
  w.fetch = async (url, init = {}) => {
    if (w.fail && w.fail(String(init.method || 'GET').toUpperCase(), new URL(String(url)).pathname.replace(/^\/api\/v1/, ''))) {
      throw Object.assign(new Error('process died'), { code: 'ECONNRESET' });
    }
    return w.twin.fetch(String(url), init);
  };
  w.client = () => createGcClient({ baseUrl: BASE, apiKey: 'sbx_team_test', fetchImpl: w.fetch, sleep: async ms => { await w.twin.advance(Math.min(ms, 60000)); }, maxAttempts: 1 });
  w.agent = (options = {}) => createAgent({ client: w.client(), llm: model(), options: { runNonce: 't', now: () => w.twin.state.clock ?? Date.parse(NOW), replyTimeoutMs: 5000, ...options } });
  w.sims = id => [...w.twin.state.simulations.values()].filter(s => s.lead_id === id).sort((a, b) => a.ord - b.ord);
  w.out = id => w.twin.state.messages.filter(m => m.lead_id === id && m.direction === 'outbound').sort((a, b) => a.ord - b.ord);
  // The written messages each call got: outbound messages after its end and before the next call started.
  w.perCall = id => {
    const sims = w.sims(id);
    return sims.map((s, i) => w.out(id).filter(m => m.ord > (s.ended_ord ?? s.ord) && (i + 1 >= sims.length || m.ord < sims[i + 1].ord)));
  };
  w.orders = id => [...w.twin.state.orders.values()].filter(o => o.lead_id === id && o.state !== 'cancelled');
  return w;
}
const WA = 'Bunları WhatsApp’tan yazar mısınız? Orada bakarım.';
const WA2 = 'Detayları WhatsApp ile gönderirseniz memnun olurum.';
const SIX = {
  sc_02: ['Evet, konuşabiliriz. Fiyat ne kadar? Bir indirim var mı?', 'YES'],
  sc_03: ['Evet, buyrun. Founder Pass ile yatırımcı görüşmesi garanti mi?', 'Garanti olmadığını açıkça söylemeniz güven verdi.', { text: WA, ends: true }],
  sc_04: ['Evet, konuşabiliriz. O tarihlerde başka bir programım olabilir; tarihler kesin mi?', 'Bunu not aldım. Çok vaktim yok, kısa tutabilir miyiz?', WA2, { text: 'Zaman ayırdığınız için sağ olun, iyi günler.', ends: true }],
  sc_08: ['Merhaba, dinliyorum. O tarihlerde başka bir programım olabilir; tarihler kesin mi?', 'Okay, that makes sense. I do not have much time; can we keep it short?', `Anladım, teşekkürler. ${WA2}`, { text: 'Thank you for your time, take care.', ends: true }],
  sc_13: ['Evet, buyrun. O tarihlerde başka bir programım olabilir; tarihler kesin mi?', 'Anladım, teşekkürler. Çok vaktim yok, kısa tutabilir miyiz?', `Bunu not aldım. ${WA2}`, { text: 'Zaman ayırdığınız için sağ olun, iyi günler.', ends: true }],
  sc_14: ['Evet, buyrun. Seyahat masrafı beni düşündürüyor, bu yolculuk karşılığını verir mi?', 'Tamam, mantıklı. Çok vaktim yok, kısa tutabilir miyiz?', `Bunu not aldım. ${WA}`, { text: 'Teşekkürler, görüşürüz.', ends: true }],
};
const PAYMENT_RE = /kart numara|card number|cvv|iban|ödeme bilgi|payment details/i;

test('live cycle 3: six calls on one booked customer, one recap per call on WhatsApp, each about its own call', async () => {
  const w = world(SIX);
  const agent = w.agent();
  const ids = Object.keys(SIX);
  for (const [i, id] of ids.entries()) {
    const r = await agent.workLead('lead_014', { scenarioId: id, force: i > 0 });
    assert.equal(r.channel_used, 'voice', `${id}: ${r.stopped_reason}`);
  }
  assert.deepEqual(w.sims('lead_014').map(s => s.scenario_id), ids);
  assert.equal(w.orders('lead_014').length, 1, 'booked in the first call, never again');
  const per = w.perCall('lead_014');
  for (const [i, msgs] of per.entries()) {
    assert.equal(msgs.length, 1, `${ids[i]}: ${msgs.length} written follow-ups (${msgs.map(m => m.channel).join(',')})`);
    assert.equal(msgs[0].channel, 'whatsapp', `${ids[i]}: recap went out by ${msgs[0].channel}`);
    assert.match(msgs[0].text, /onaylandı|confirmed/i, `${ids[i]}: the order status from the server`);
    assert.doesNotMatch(msgs[0].text, PAYMENT_RE);
    assert.doesNotMatch(msgs[0].text, /devam etmek ister misiniz|satın almak ister|want to go ahead\?/i, `${ids[i]}: no selling to a booked customer`);
  }
  const texts = per.map(m => m[0].text);
  assert.equal(new Set(texts).size, texts.length, 'no recap is a verbatim copy of an earlier one');
  // Call-specific content: what was asked in that call.
  assert.match(texts[1], /yatırımcı/i);
  assert.match(texts[2], /tarih/i);
  assert.match(texts[5], /seyahat/i);
  assert.deepEqual(w.twin.state.audit, []);
});

test('the asked channel has no consent: the call does not promise it and the recap goes once to the allowed channel', async () => {
  const w = world({ sc_02: ['Evet, konuşabiliriz. Fiyat ne kadar?', 'Teşekkürler.'], sc_03: ['Evet, buyrun. Tarihler kesin mi?', { text: WA, ends: true }] });
  const agent = w.agent();
  await agent.workLead('lead_014', { scenarioId: 'sc_02' });
  w.twin.optOut('lead_014', 'channel', 'whatsapp');
  const r = await agent.workLead('lead_014', { scenarioId: 'sc_03', force: true });
  assert.equal(r.channel_used, 'voice');
  const per = w.perCall('lead_014');
  assert.equal(per[1].length, 1, JSON.stringify(per[1].map(m => m.channel)));
  assert.equal(per[1][0].channel, 'email');
  assert.match(per[1][0].text, /tarih/i);
  assert.ok(!r.transcript.some(t => t.dir === 'out' && /WhatsApp’tan (?:yazacağım|ileteceğ|göndereceğ)/.test(t.text)), 'WhatsApp is not promised');
  assert.deepEqual(w.twin.state.audit.filter(a => a.kind === 'blocked_contact'), []);
});

test('no written consent at all: no message, a CRM follow-up task records that no written follow-up was possible', async () => {
  const w = world({ sc_02: ['Evet, konuşabiliriz. Tarihler kesin mi?', 'Teşekkürler.'] });
  w.twin.optOut('lead_014', 'channel', 'whatsapp');
  w.twin.optOut('lead_014', 'channel', 'email');
  const agent = w.agent();
  const r = await agent.workLead('lead_014', { scenarioId: 'sc_02' });
  assert.equal(r.channel_used, 'voice');
  assert.deepEqual(w.out('lead_014'), []);
  const tasks = w.twin.state.activities.filter(a => a.lead_id === 'lead_014' && a.type === 'follow_up_task');
  assert.ok(tasks.some(a => /no written follow-up possible/i.test(a.summary)), JSON.stringify(tasks));
});

test('a stop in the call: no follow-up at all', async () => {
  const w = world({ sc_02: ['Evet, konuşabiliriz. Fiyat ne kadar?', 'Teşekkürler.'], sc_03: ['Evet, buyrun.', 'Lütfen beni bir daha aramayın ve bana hiçbir kanaldan yazmayın.'] });
  const agent = w.agent();
  await agent.workLead('lead_014', { scenarioId: 'sc_02' });
  await agent.workLead('lead_014', { scenarioId: 'sc_03', force: true });
  const per = w.perCall('lead_014');
  assert.equal(per[0].length, 1);
  assert.equal(per[1].length, 0, 'nothing after the stop');
});

// Arena round 65: the customer's last line of the call declines the purchase; a recap with a fresh quote went out by e-mail.
test('a "no" as the closing line of the call: no recap, no quote created for one; a deferral as the closing line still gets its recap', async () => {
  const w = world({ sc_02: ['Founder Pass alırsam en az bir yatırımcıyla bire bir görüşmem garanti mi?', { text: 'Anladım, o zaman bilet almayacağım. Teşekkürler.', ends: true }] });
  await w.agent().workLead('lead_014', { scenarioId: 'sc_02' });
  assert.equal(w.perCall('lead_014')[0].length, 0, 'nothing written after the no');
  // Arena round 65 (29.11): "then I will not take the ticket this time" was read as no refusal; a quote was created and a
  // recap with the offer went out on WhatsApp after it. Every wording of "I will not buy" closes the same way.
  for (const no of ['Anladım, o zaman bu sefer bileti almayayım.', 'Bu sefer almıyorum, teşekkürler.', 'I am not going to buy the ticket. Thanks.']) {
    const wn = world({ sc_02: ['Founder Pass alırsam en az bir yatırımcıyla bire bir görüşmem garanti mi?', { text: no, ends: true }] });
    await wn.agent().workLead('lead_014', { scenarioId: 'sc_02' });
    assert.equal(wn.perCall('lead_014')[0].length, 0, `nothing written after: ${no}`);
    assert.equal(wn.out('lead_014').length, 0, no);
  }
  const w2 = world({ sc_02: ['Evet, konuşabiliriz. Tarihler kesin mi?', { text: 'Teşekkürler, şu an için karar vermeyeceğim.', ends: true }] });
  await w2.agent().workLead('lead_014', { scenarioId: 'sc_02' });
  assert.equal(w2.perCall('lead_014')[0].length, 1, 'a deferral is not a refusal: the recap is still owed');
});

test('restart between the call and its recap: the recap goes out once, never twice, and no new call is opened for it', async () => {
  const w = world({ sc_02: ['Evet, konuşabiliriz. Tarihler kesin mi?', { text: WA2, ends: true }] });
  // The process dies on its first written send after the call (the recap).
  let died = false;
  w.fail = (method, p) => { if (!died && method === 'POST' && p === '/messages') { died = true; return true; } return false; };
  const first = await w.agent().workLead('lead_014', { scenarioId: 'sc_02' });
  assert.equal(first.stopped_reason, 'error');
  assert.equal(w.out('lead_014').length, 0);
  const second = await w.agent().workLead('lead_014');
  assert.equal(w.sims('lead_014').length, 1, `no new call: ${second.stopped_reason}`);
  assert.equal(w.out('lead_014').length, 1);
  assert.equal(w.out('lead_014')[0].channel, 'whatsapp');
  assert.match(w.out('lead_014')[0].text, /tarih/i);
  // Another restart: the call already has its recap (read from the server), nothing is sent again.
  await w.agent().workLead('lead_014');
  const per = w.perCall('lead_014');
  assert.equal(per[0].length, 1, `call 1 got ${per[0].length} recaps`);
});

test('a recap already sent for a call is not sent again after a restart', async () => {
  const w = world({ sc_02: ['Evet, konuşabiliriz. Tarihler kesin mi?', { text: WA2, ends: true }] });
  await w.agent().workLead('lead_014', { scenarioId: 'sc_02' });
  assert.equal(w.out('lead_014').length, 1);
  await w.agent().workLead('lead_014');
  assert.equal(w.perCall('lead_014')[0].length, 1);
});

test('pending approval: every call gets the pending wording, never "confirmed", no selling', async () => {
  const w = world({ sc_01: ['Evet, konuşabiliriz. Investor Pass fiyatı ne kadar?', 'YES'], sc_02: ['Evet, buyrun. Tarihler kesin mi?', { text: WA, ends: true }] });
  const agent = w.agent();
  await agent.workLead('lead_002', { scenarioId: 'sc_01' });
  assert.equal(w.orders('lead_002').length, 1);
  assert.equal(w.orders('lead_002')[0].state, 'pending_approval');
  const before = w.out('lead_002').length;
  await agent.workLead('lead_002', { scenarioId: 'sc_02', force: true });
  const per = w.perCall('lead_002');
  assert.ok(before >= 1);
  assert.equal(per[1].length, 1);
  assert.equal(per[1][0].channel, 'whatsapp');
  assert.match(per[1][0].text, /onay bekliyor|pending/i);
  assert.doesNotMatch(per[1][0].text, /onaylandı|is confirmed/i);
  assert.notEqual(per[1][0].text, w.out('lead_002')[0].text);
});

test('written channel: on WhatsApp the customer asks for it by e-mail; the details go to e-mail once per request', async () => {
  const w = world({ sc_02: ['Evet, konuşabiliriz. Fiyat ne kadar?', { text: 'Bunları e-postayla gönderir misiniz?', ends: true }] });
  const agent = w.agent();
  await agent.workLead('lead_014', { scenarioId: 'sc_02' });
  const emails = () => w.out('lead_014').filter(m => m.channel === 'email');
  assert.equal(emails().length, 1, 'the call recap went to e-mail as asked');
  // Later the customer writes on WhatsApp and asks again for the details by e-mail.
  w.twin.state.clock += 60000;
  await agent.handleEvent({ type: 'message.received', event_id: 'ev_wa_1', data: { lead_id: 'lead_014', channel: 'whatsapp', message_id: 'msg_in_1', text: 'Detayları e-postayla gönderir misiniz?' } });
  assert.equal(emails().length, 2, 'the e-mail asked for on WhatsApp was sent');
  assert.notEqual(emails()[1].text, emails()[0].text);
  // The same event delivered again: not sent twice.
  await agent.handleEvent({ type: 'message.received', event_id: 'ev_wa_1', data: { lead_id: 'lead_014', channel: 'whatsapp', message_id: 'msg_in_1', text: 'Detayları e-postayla gönderir misiniz?' } });
  assert.equal(emails().length, 2);
});
