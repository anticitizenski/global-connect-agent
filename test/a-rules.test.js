'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rules');
const { openStore } = require('../src/store');

test('EN/TR/RU whole-phrase opt-out resolves the target channel', () => {
  for (const [text, current, target] of [
    ["don't text me on WhatsApp", 'email', 'whatsapp'], ['e-posta göndermeyin', 'whatsapp', 'email'],
    ['yazmayın', 'whatsapp', 'whatsapp'], ['не пишите на почту', 'call', 'email'],
    [' STOP! ', 'call', 'call'], ['unsubscribe', 'email', 'email'], ['Lütfen, aramayın.', 'email', 'call'],
  ]) assert.deepEqual(R.detectOptOut(text, current), { intent: 'stop_channel', channel: target }, text);
  assert.deepEqual(R.detectOptOut('stop all'), { intent: 'stop_all' });
  for (const text of [...R.FALSE_POSITIVES, 'No thanks', null, {}, '', 'unstoppable']) assert.equal(R.isOptOut(text), false, String(text));
});

test('intent yes/conditional yes/refusal and exact pause days', () => {
  for (const text of ['evet', 'YES!', 'Да.']) assert.equal(R.classifyIntent(text).intent, 'yes');
  for (const text of ['yes if my partner agrees', 'yes but only with a discount', 'evet ama indirim varsa', 'да, если будет скидка']) assert.equal(R.classifyIntent(text).intent, 'yes_if');
  for (const text of ['yes?', 'evet?', 'I confirm?']) assert.equal(R.classifyIntent(text).intent, 'question');
  assert.equal(R.classifyIntent('hayır').intent, 'no');
  assert.equal(R.classifyIntent('yazmayın').intent, 'stop_channel');
  for (const text of ['write in 4 days', '4 gün sonra yazın', 'напишите через 4 дня']) {
    assert.deepEqual(R.classifyIntent(text), { intent: 'later_days', days: 4 });
    assert.equal(R.pauseUntil(3, R.classifyIntent(text)), 7);
  }
  assert.equal(R.pauseUntil(3, 'later'), 5);
  assert.equal(R.pauseUntil(3, 'question'), null);
});

test('no investor, meeting or result promises; disclaimers allowed', () => {
  for (const text of ['We guarantee an investor', 'Kesin yatırımcı görüşmesi', 'Yatırımcı garantisi veriyoruz',
    'Обещаем встречу с инвестором', 'Guaranteed results', 'We cannot guarantee investors, but we guarantee meetings']) {
    assert.equal(R.promiseFilter(text).ok, false, text);
  }
  for (const text of ['Investor matching is an application.', 'We cannot guarantee an investor or meetings.',
    'Yatırımcı görüşmesi garanti edemeyiz.', 'Мы не обещаем встречу с инвестором.']) assert.equal(R.promiseFilter(text).ok, true, text);
});

test('all stop valves are deterministic', () => {
  assert.equal(R.stopValve({ day: 3, paused_until_day: 4 }), 'paused');
  assert.equal(R.stopValve({ day: 4, paused_until_day: 4 }), null);
  assert.equal(R.stopValve({ day: 2, stage: 'ordered' }), 'ordered');
  assert.equal(R.stopValve({ day: 2, client_intent: 'no' }), 'no');
  assert.equal(R.stopValve({ day: 2, channel: 'call', client_intent: 'stop_channel', intent_detail: { channel: 'email' } }), null);
});

test('inbound stops immediately persist; later messages never reopen channels or lost leads', t => {
  const s = openStore(); t.after(() => s.close()); s.upsertLead({ id: 'L1' });
  const inbound = text => s.addMessage({ lead_id: 'L1', day: 2, channel: 'whatsapp', dir: 'in', text });
  inbound('yazmayın'); inbound('evet'); assert.equal(s.isOptedOut('L1', 'whatsapp'), true);
  assert.equal(s.lastInbound('L1').intent, 'yes');
  inbound('e-posta göndermeyin'); assert.equal(s.isOptedOut('L1', 'email'), true);
  assert.equal(s.lastInbound('L1').meta.intent_detail.channel, 'email');
  inbound('4 gün sonra yazın'); assert.equal(s.getLead('L1').paused_until_day, 6);
  inbound('hayır'); inbound('evet'); assert.equal(s.getLead('L1').stage, 'lost');
});
