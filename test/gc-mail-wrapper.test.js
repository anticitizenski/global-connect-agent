'use strict';
// Live, 29.11 02:30 (cycle 5): the sandbox customer's e-mails carry a salutation and a signature
// ("Merhaba,\n\nSağ olun, şimdilik başka sorum yok.\n\nAslı"). The closing-line rule did not recognise them, so the
// agent answered every "thanks": 7 e-mails to one customer, a run that never went quiet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { isClosingLine, unwrapMail } = require('../src/gc/agent');

test('a closing line inside an e-mail wrapper is still a closing line (the exact live lines)', () => {
  for (const t of [
    'Merhaba, sağ olun, şimdilik başka sorum yok.\n\nAslı', 'Merhaba, teşekkürler, benim için bu konu tamam.\n\nAslı',
    'Sağ olun, şimdilik başka sorum yok.\n\nAslı', 'Teşekkürler, benim için bu konu tamam.\n\nAslı',
    'Merhaba,\n\nSağ olun, şimdilik başka sorum yok.\n\nİdil', 'Merhaba,\n\nTeşekkürler, benim için bu konu tamam.\n\nİdil',
    'Teşekkürler, görüşürüz.\n\nİdil', 'Teşekkürler, görüşürüz.', 'Merhaba Selin Hanım,\n\nÇok teşekkürler!\n\nCem Bilgin',
    "Hello,\n\nThanks, that's all for now.\n\nBest,\nJohn Smith", '👍',
  ]) assert.ok(isClosingLine(t), `not recognised as a closing line: ${JSON.stringify(t)}`);
});

test('content inside the wrapper is still content: a yes, a question, a stop, a bare greeting are not closing lines', () => {
  for (const t of [
    'Merhaba,\n\nOrtağım da onayladı; evet, alıyorum, devam edelim.\n\nİdil', 'Merhaba, fiyat ne kadar?\n\nAslı',
    'Merhaba. Founder Pass ile yatırımcı görüşmesi garanti mi?', 'Teşekkürler. Peki tarihler kesin mi?\n\nAslı', 'Merhaba',
    'Tamam, alıyorum.\n\nAslı', 'Lütfen bir daha yazmayın.\n\nAslı', 'Merhaba,\n\nFounder Pass\n\nAslı',
  ]) assert.ok(!isClosingLine(t), `wrongly a closing line: ${JSON.stringify(t)}`);
});

test('unwrapMail removes only the salutation and the signature; a message without them is unchanged', () => {
  assert.equal(unwrapMail('Merhaba,\n\nOrtağım da onayladı; evet, alıyorum, devam edelim.\n\nİdil'), 'Ortağım da onayladı; evet, alıyorum, devam edelim.');
  assert.equal(unwrapMail('Bu fiyat uygun. Evet, almak istiyorum, devam edelim.'), 'Bu fiyat uygun. Evet, almak istiyorum, devam edelim.');
  assert.equal(unwrapMail('Tamam\nFounder Pass'), 'Tamam\nFounder Pass', 'two lines of a chat message are not a letter');
  assert.equal(unwrapMail('Merhaba'), 'Merhaba');
});
