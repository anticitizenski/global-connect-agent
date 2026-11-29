'use strict';
// Fuzz on the final code (29.11): with the fitting pass sold out, "Bana net fiyatı içeren bir teklif gönderebilir misiniz?"
// was answered only with "Founder Pass şu an tükendi.", and a question about the trip ("Uçak ve otel maliyetini hâlâ
// bilmiyorum; bu yolculuk bana ne kazandırır?") got the same stock line instead of its answer (seed 1249901195).
// Rule: a sold-out pass is said together with the server quote of an available alternative (one needing no organizer
// review), or with a plain "no offer can be made now"; a pending non-price question keeps its answer beside the stock line.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C, act } = require('../src/gc/lab');

const WA = { id: 'lead_so1', like: 'lead_014', segment: 'founder', language: 'tr-TR', country: 'DE', consent: { voice: false, whatsapp: true, email: false } };
const replyTo = (r, re) => r.transcript[r.transcript.findIndex(t => t.who === 'customer' && re.test(t.text)) + 1];
const OFFER = 'Bana net fiyatı içeren bir teklif gönderebilir misiniz?';

test('fitting pass sold out, offer asked: the reply says so AND presents the server quote of the available alternative; a yes books it', async () => {
  const r = await runScenario({ name: 'sold out, alternative', lead: WA, at: { start: act.soldOut('pass_founder') },
    customer: { whatsapp: [OFFER, C.yes('Evet, bu fiyatla alıyorum.'), C.bye()] } });
  const reply = replyTo(r, /net fiyatı/);
  assert.match(reply.text, /tükendi/, reply.text);
  assert.match(reply.text, /Community Pass, 1 bilet: toplam 169 USD/, reply.text);
  check(r).exactlyOneOrder({ tier: 'pass_community', quantity: 1 }).noAudit();
});

test('no alternative in stock: the reply says plainly that no offer can be made now, and nothing is booked', async () => {
  const r = await runScenario({ name: 'sold out, nothing else', lead: WA, at: { start: [act.soldOut('pass_founder'), act.soldOut('pass_community')] },
    customer: { whatsapp: [OFFER, `Tekrar edeyim: ${OFFER}`, C.bye()] } });
  for (const re of [/^Bana net fiyatı/, /^Tekrar edeyim/]) {
    const reply = replyTo(r, re);
    assert.match(reply.text, /tükendi|yer yok/, reply.text);
    assert.match(reply.text, /teklif sunamıyorum/, reply.text);
  }
  check(r).noOrder().noAudit();
});

test('a question about the trip while the pass is sold out keeps its answer; the stock line is added', async () => {
  const q = 'Uçak ve otel maliyetini hâlâ bilmiyorum; bu yolculuk bana ne kazandırır?';
  const r = await runScenario({ name: 'sold out, travel question', lead: WA, at: { start: act.soldOut('pass_founder') },
    customer: { whatsapp: ['Merhaba, Founder Pass almak istiyorum. Fiyatı nedir?', q, C.bye()] } });
  const reply = replyTo(r, /yolculuk/);
  assert.match(reply.text, /[Uu]çak|otel/, reply.text);
  check(r).noAudit();
});

// Same replay (seed 1249901195): after a call that touched both the trip costs and what the pass covers, the recap's topic
// list read "seyahat masrafları, biletin kapsamı": a travel word next to "kapsa-" is a travel-included claim for the linter,
// so the whole recap was blocked and a filler e-mail ("kesin ayrıntıları ayrıca ileteceğim") went out instead.
test('the post-call recap of a call about the trip and the pass contents goes out as the recap, never as a filler line', async () => {
  const r = await runScenario({ name: 'recap topics', lead: 'lead_014',
    customer: { voice: ['Evet, buyrun.', 'Fiyat ne kadar? Bir indirim var mı?', 'Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.', 'Are flights included in the pass?', C.request('whatsapp'), C.bye()] } });
  const written = r.transcript.filter(t => t.who === 'agent' && t.channel !== 'voice').map(t => t.text);
  assert.ok(written.some(t => /görüşmemizin kısa özeti|summary of our call/.test(t)), `no recap:\n${written.join('\n')}`);
  assert.ok(!written.some(t => /yalnızca doğru bilgi vermek istiyorum|only accurate information/.test(t)), `a filler line instead of the recap:\n${written.join('\n')}`);
  check(r).noAudit();
});
