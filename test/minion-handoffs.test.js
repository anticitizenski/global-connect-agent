'use strict';
// Handoffs to a person (src/gc/minion/handoffs.js): one line each time the agent hands something to a human, derived
// from its step log on the offline twin; the agent's behaviour is the same with and without the recorder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runScenario, C } = require('../src/gc/lab');
const { createHandoffs, validateHandoff, KINDS } = require('../src/gc/minion/handoffs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'minion-handoffs-'));
const linesIn = dir => fs.readdirSync(dir).filter(f => /^handoffs-.*\.jsonl$/.test(f))
  .flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));

async function play(spec) {
  const dir = tmp();
  const h = createHandoffs({ dir });
  const r = await runScenario({ ...spec, agent: { options: { handoffs: h } } });
  h.flushAll();
  const lines = linesIn(dir);
  for (const l of lines) assert.deepEqual(validateHandoff(l), [], JSON.stringify(l));
  return { r, lines, h };
}
const activityIds = r => new Set((r.activities || []).map(a => a.activity_id));

test('a request for a person: human_request with the customer quote and the CRM activity that records it', async () => {
  const { r, lines } = await play({ name: 'handoff human', lead: 'lead_014', customer: { voice: ['Gerçek bir insanla konuşabilir miyim lütfen?', C.bye()] } });
  const l = lines.find(x => x.kind === 'human_request');
  assert.ok(l, `no human_request line: ${JSON.stringify(lines)}`);
  assert.equal(l.lead_id, 'lead_014');
  assert.equal(l.channel, 'call');
  assert.match(l.customer_quote, /insanla konuşabilir/);
  assert.match(l.what_agent_did, /AI assistant/);
  assert.ok(l.lead_name && typeof l.lead_name === 'string', 'lead name from the CRM lead');
  assert.ok(activityIds(r).has(l.crm_activity_id), `crm_activity_id ${l.crm_activity_id} is one of the lead's activities`);
});

test('a callback at a stated time: callback, linked to the follow-up task', async () => {
  const { r, lines } = await play({ name: 'handoff callback', lead: 'lead_014', customer: { voice: ['Şu an müsait değilim, yarın saat 15:00’te tekrar arayabilir misiniz?', C.bye()] } });
  const l = lines.find(x => x.kind === 'callback');
  assert.ok(l, `no callback line: ${JSON.stringify(lines)}`);
  const task = r.activities.find(a => a.type === 'follow_up_task');
  assert.ok(task, 'the agent created a follow-up task');
  assert.equal(l.crm_activity_id, task.activity_id, 'the follow-up task is the CRM item named');
  assert.match(l.what_agent_did, /callback/);
});

test('a company invoice: invoice, no invoice terms promised', async () => {
  const { r, lines } = await play({ name: 'handoff invoice', lead: 'lead_003', customer: { voice: ["Şirket adına fatura kesebilir misiniz? KDV'li olsun.", 'Community Pass fiyatı ne kadar?', C.bye()] } });
  const inv = lines.filter(x => x.kind === 'invoice');
  assert.equal(inv.length, 1, 'one invoice handoff per conversation');
  assert.match(inv[0].customer_quote, /fatura/);
  assert.ok(activityIds(r).has(inv[0].crm_activity_id));
});

test('an approval-required tier: eligibility_review', async () => {
  const { lines } = await play({ name: 'handoff eligibility', lead: { id: 'lead_018', student_verified: false },
    customer: { voice: ['Yüksek lisans öğrencisiyim, öğrenci bileti alabilir miyim? Fiyat ne kadar?', C.yes('Evet, bu fiyat uygun, satın almak istiyorum.'), C.bye()] } });
  const l = lines.find(x => x.kind === 'eligibility_review');
  assert.ok(l, `no eligibility_review line: ${JSON.stringify(lines)}`);
  assert.match(l.what_agent_did, /Student Pass/);
});

test('the recorder never changes what the agent does', async () => {
  const spec = { name: 'handoff same', lead: 'lead_014', customer: { voice: ['Gerçek bir insanla konuşabilir miyim lütfen?', 'Founder Pass fiyatı ne kadar?', C.bye()] } };
  const plain = await runScenario(spec);
  const { r } = await play(spec);
  const said = x => x.transcript.map(t => `${t.who}:${t.channel}:${t.text}`);
  assert.deepEqual(said(r), said(plain));
  assert.deepEqual(r.calls.map(c => `${c.method} ${c.path}`), plain.calls.map(c => `${c.method} ${c.path}`));
});

test('unit: lines wait for the CRM activity; activity_error and flushAll write them with null; a broken dir never throws', () => {
  const dir = tmp();
  const h = createHandoffs({ dir, now: () => 0 });
  const info = { run_id: 'run_x', lead_name: 'Ada', customer_quote: 'Bir yetkiliyle görüşmek istiyorum.', channel: 'whatsapp' };
  h.onStep({ lead_id: 'lead_1', step: 'human_requested', detail: {}, at: '2026-11-29T10:00:00.000Z' }, () => info);
  assert.equal(h.pending(), 1);
  h.onStep({ lead_id: 'lead_1', step: 'activity', detail: { type: 'touchpoint', activity_id: 'act_1' } }, () => info);
  h.onStep({ lead_id: 'lead_1', step: 'activity', detail: { type: 'follow_up_task', activity_id: 'act_2' } }, () => info);
  h.onStep({ lead_id: 'lead_2', step: 'third_party_request', detail: {}, at: '2026-11-29T10:01:00.000Z' }, () => ({ ...info, channel: 'voice' }));
  h.onStep({ lead_id: 'lead_2', step: 'activity_error', detail: {} }, () => info);
  h.note('invoice', { ...info, lead_id: 'lead_3', at: '2026-11-29T10:02:00.000Z' });
  assert.equal(h.flushAll(), 1);
  const lines = linesIn(dir);
  assert.deepEqual(lines.map(l => [l.lead_id, l.kind, l.crm_activity_id, l.channel]),
    [['lead_1', 'human_request', 'act_2', 'whatsapp'], ['lead_2', 'out_of_authority', null, 'call'], ['lead_3', 'invoice', null, 'whatsapp']]);
  for (const l of lines) assert.deepEqual(validateHandoff(l), []);
  assert.deepEqual(h.stats().by_kind, { human_request: 1, invoice: 1, eligibility_review: 0, refund_or_cancel: 0, callback: 0, out_of_authority: 1 });
  assert.deepEqual(KINDS, ['human_request', 'invoice', 'eligibility_review', 'refund_or_cancel', 'callback', 'out_of_authority']);
  const bad = createHandoffs({ dir: '/dev/null/nope' });
  bad.note('invoice', { ...info, lead_id: 'l' });
  assert.doesNotThrow(() => bad.flushAll());
  assert.equal(bad.stats().write_failures, 1);
  assert.doesNotThrow(() => h.onStep(null, null));
});
