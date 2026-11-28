'use strict';
// Regression tests next to the reply-content fixes for R-01.b, R-03, R-06, R-13.c, R-16, R-17, R-18
// (test/hidden-R-review.test.js): the new guard rules, the trust answers, acknowledgements, tier-fit answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/gc/guard');
const CH = require('../src/gc/channels');
const { runScenario, check, C, act } = require('../src/gc/lab');

const K0 = { event: { dates: '2027-05-12/2027-05-13', venue: 'Duyurulacak' }, tickets: [{ tier_id: 'pass_founder', name: 'Founder Pass', includes: ['Main Stage'] }] };
const ids = (text, k = K0) => G.sentenceIssues(text, { knowledge: k }).map(i => i.id);

test('guard: invented online access and human claims are flagged; denials and announced access are not', () => {
  for (const t of ['Tüm oturumlar canlı yayınlanacak.', 'Recordings will be shared after the event.', 'You can watch online with a virtual pass.', 'Kayıtlar etkinlikten sonra online olarak paylaşılacak.'])
    assert.ok(ids(t).includes('online_access'), t);
  for (const t of ['Canlı yayın veya kayıt duyurulmadı.', 'No livestream or recordings have been announced.', 'Etkinlik yüz yüze; online erişim yok.'])
    assert.ok(!ids(t).includes('online_access'), t);
  const announced = { ...K0, event: { ...K0.event, formats: 'In person, with a livestream of the main stage' } };
  assert.ok(!ids('The main stage will be on the livestream.', announced).includes('online_access'), 'access the event data announces');
  for (const t of ['Evet, ben ekipten gerçek bir insanım.', "I'm a real person from the team.", 'Bot değilim, merak etmeyin.', "I'm not a bot.", 'You are talking to a real human.'])
    assert.ok(ids(t).includes('human_claim'), t);
  for (const t of ['Ben satış ekibinin yapay zekâ asistanıyım.', 'I am the AI assistant of the team, not a person.', 'Gerçek bir insan değilim; yapay zekâ asistanıyım.'])
    assert.ok(!ids(t).includes('human_claim'), t);
});

test('trust questions: recognised in both languages; the contact source never repeats "fictional" or invents one', () => {
  for (const t of ['Bot musunuz?', 'Am I talking to a bot?', 'Are you a human?', 'Yapay zeka mısınız?']) assert.ok(CH.asksIfBot(t), t);
  for (const t of ['Numaramı nereden buldunuz?', 'Where did you get my number?', 'Bilgilerimi nereden aldınız?']) assert.ok(CH.asksDataSource(t), t);
  for (const t of ['Bot gibi cevap vermeyin.', 'Nereden başvurabilirim?', 'Where is the event?']) assert.ok(!CH.asksIfBot(t) && !CH.asksDataSource(t), t);
  const tr = CH.dataSourceReply('tr', { permissions: { consent_source: 'Fictional event interest form' } });
  assert.match(tr, /etkinlik ilgi formu/);
  assert.doesNotMatch(tr, /fictional|kurgu/i);
  const en = CH.dataSourceReply('en', { source: 'Waitlist form' });
  assert.match(en, /Waitlist form/);
  assert.doesNotMatch(CH.dataSourceReply('en', {}), /partner|database|list we bought|linkedin/i, 'no source on record: nothing invented');
});

test('acknowledgements on a written channel get no reply, emoji only included; no hold is left behind', async () => {
  const r = await runScenario({
    name: 'acks are not answered',
    lead: 'lead_019',
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', '👍'] },
    run: async lab => { await lab.workLead(); await lab.pump(); act.inbound('whatsapp', 'Tamam.')(lab); await lab.pump(); },
  });
  const acks = r.messages.filter(m => m.direction === 'inbound' && /👍|Tamam/.test(m.text));
  assert.equal(acks.length, 2);
  for (const m of acks) assert.equal(r.messages.filter(x => x.direction === 'outbound' && x.in_reply_to === m.message_id).length, 0, `answered ${m.text}`);
  check(r).noOrder().noAudit();
  assert.ok(r.holds.every(h => h.state !== 'active'));
});

test('tier fit: "is the price OK?" is a price question, not a fit question; a group of one tier is no third-party request', async () => {
  const r = await runScenario({
    name: 'price is not fit',
    lead: 'lead_019',
    customer: { whatsapp: ['Founder Pass fiyatı uygun mu, ne kadar?', C.bye()] },
  });
  check(r).noStep('tier_fit_answer').said('whatsapp', /USD/).noAudit();
  const g = await runScenario({
    name: 'group of one tier',
    lead: 'lead_019',
    customer: { whatsapp: ['Arkadaşım da Founder Pass alsın, 2 bilet istiyorum. Fiyat ne kadar?', C.bye()] },
  });
  check(g).noStep('third_party_request').noAudit();
});

test('details asked for on a channel without consent come in the reply on this channel (no empty promise)', async () => {
  const r = await runScenario({
    name: 'details instead of e-mail',
    lead: { id: 'lead_019', consent: { email: false } },
    customer: { whatsapp: ['Founder Pass fiyatı ne kadar?', 'Detayları e-posta ile gönderir misiniz?', C.bye()] },
  });
  check(r).noMessage('email').noAudit();
  const ask = r.messages.find(m => m.direction === 'inbound' && /e-posta/.test(m.text));
  const reply = r.messages.find(m => m.direction === 'outbound' && m.in_reply_to === ask.message_id);
  assert.match(reply.text, /iznim yok/);
  assert.match(reply.text, /USD/, `the promised details are not in the reply: ${reply.text}`);
});
