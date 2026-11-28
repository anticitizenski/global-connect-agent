'use strict';
// Unit tests for src/gc/channels.js: stop scope, call-back time, requests for a person, partner decisions.
const test = require('node:test');
const assert = require('node:assert/strict');
const CH = require('../src/gc/channels');

test('stopScope: the live engine line is channel-scoped; "any channel" is all; a named channel is that channel', () => {
  assert.deepEqual(CH.stopScope('Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.'), { scope: 'channel', channel: null });
  assert.deepEqual(CH.stopScope('Benimle hiçbir kanaldan iletişime geçmeyin.'), { scope: 'all' });
  assert.deepEqual(CH.stopScope('Please stop contacting me, on any channel.'), { scope: 'all' });
  assert.deepEqual(CH.stopScope("Evet, satın almak istiyorum. Bundan sonra WhatsApp'tan yazmayın, e-posta yeterli."), { scope: 'channel', channel: 'whatsapp' });
  assert.deepEqual(CH.stopScope('Beni bir daha aramayın lütfen.'), { scope: 'channel', channel: 'voice' });
  assert.equal(CH.stopScope('Vazgeçtim, benimle bir daha iletişime geçmeyin.'), null); // no scope in the words: the caller decides
});

test('callbackAt: "tomorrow 15:00" in the lead\'s local time, from the IANA zone or the city', () => {
  const now = Date.parse('2026-11-28T10:00:00Z');
  assert.deepEqual(CH.callbackAt('Şu an müsait değilim, yarın saat 15:00’te tekrar arayabilir misiniz?', { lead: { city: 'New York', country: 'US' }, now }),
    { at: '2026-11-29T20:00:00.000Z', local: '15:00', days: 1 });
  assert.equal(CH.callbackAt('Call me back tomorrow at 3pm', { lead: { location: { time_zone: 'Europe/Berlin' } }, now }).at, '2026-11-29T14:00:00.000Z');
  assert.equal(CH.callbackAt('Yarın tekrar konuşalım mı?', { now }), null);       // no call-back words
  assert.equal(CH.callbackAt('Beni bir daha aramayın.', { now }), null);          // a stop is not a call-back
});

test('asksForHuman / decisionWith', () => {
  assert.ok(CH.asksForHuman('Bir yetkiliyle görüşmek istiyorum, gerçek bir insanla konuşabilir miyim?'));
  assert.ok(CH.asksForHuman('Can I speak to a real person?'));
  assert.ok(!CH.asksForHuman('Konuşmacılar kesinleşti mi?'));
  assert.ok(CH.decisionWith('Bana bir özet e-posta ile gönderir misiniz? Ortağıma ileteceğim.'));
  assert.ok(!CH.decisionWith('Is there a partnership program?'));
});

test('channelInstead never promises the closed channel', () => {
  assert.doesNotMatch(CH.channelInstead('tr', 'whatsapp', 'email'), /whatsapp\S*\s+(?:göndereceğim|yazacağım)/i);
  assert.match(CH.channelInstead('tr', 'whatsapp', 'email'), /e-posta ile göndereceğim/);
  assert.doesNotMatch(CH.channelInstead('en', 'whatsapp', 'email'), /(?:send|text|message) (?:it |you |the details )?(?:on|via|over|through) whatsapp/i);
});
