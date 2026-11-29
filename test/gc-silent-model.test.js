'use strict';
// The model is silent (timeout) and the customer raises one of the sandbox customer's standard objections, in Turkish or
// in the English paraphrase the engine uses since 29.11. The agent must still answer from its own data: the customer
// engine leaves after a missed answer ("Beklediğim cevapları alamadım…"). Found on 29.11 by 103,000 fuzzed
// conversations (I10 missed_question) and live (lead_018, three cycles): "short on time" and "why should I choose
// yours" had no deterministic answer, so "I don't know that yet, I will check with the organizers" went out.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, C } = require('../src/gc/lab');

const Q = ["Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi?", "Konuşmacılar kesinleşti mi? Belli değilse karar vermem zor.", "Herhangi bir indirim ya da kampanya için uygun muyum?",
  "İade politikası nedir? Katılamazsam ne olur?", "Yatırımcılarla görüşmek istiyorum ama bu garanti mi?", "O tarihlerde başka bir programım olabilir; tarihler kesin mi?", "Bunu e-posta ile ayrıntılı gönderebilir misiniz?",
  "Networking benim sektörüme gerçekten uygun olacak mı?", "Bazen İngilizceye geçebilirim, sizin için sorun olur mu?", "Şirket adına fatura gerekir; bu mümkün mü?", "Bilet fiyatı bana biraz yüksek geliyor.",
  "Programın detayları net değil gibi; neler planlanıyor?", "Çok vaktim yok, kısa tutabilir miyiz?", "Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?", "Founder Pass ile yatırımcı görüşmesi garanti mi?",
  "Fiyat ne kadar? Bir indirim var mı?", "Başka etkinliklerle kıyaslıyorum, sizin farkınız ne?", "Birkaç etkinliğe daha bakıyorum; sizinkini neden seçmeliyim?",
  "I do not have much time, can we keep it short?", "The agenda seems unclear; what is planned?", "Will the networking really fit my sector?", "The ticket price feels a bit high to me.",
  "I may switch to English sometimes, is that a problem for you?", "I need an invoice in my company's name; is that possible?", "I might have another commitment on those dates; are the dates fixed?",
  "Are the speakers confirmed? If not, it is hard for me to decide.", "Am I eligible for any discount or campaign?", "What is the refund policy? What happens if I cannot attend?",
  "I want to meet investors, but is that guaranteed?", "Coming to Istanbul from abroad is expensive; is it worth the flight and hotel cost?", "I am comparing a few events; why should I choose yours?"];
const UNKNOWN_RE = /I don't know that yet|would rather (?:check|not guess)|follow up with the exact details|Let me con|doğrulanmış (?:bir )?bilgim yok|Tahmin yürütmek yerine|kesin ayrıntıları ayrıca ileteceğim|henüz bilmiyorum/i;

test('every standard objection gets an answer from data when the model is silent, never "I don\'t know that yet"', async () => {
  const silent = { async complete() { throw Object.assign(new Error('model timed out'), { code: 'LLM_TIMEOUT' }); } };
  const misses = [];
  for (const q of Q) {
    const r = await runScenario({ name: q, lead: 'lead_014', llm: silent, customer: { voice: ['Evet, buyrun.', q, C.bye()] } });
    const reply = r.transcript[r.transcript.findIndex(t => t.who === 'customer' && t.text === q) + 1]?.text || '';
    if (!reply || UNKNOWN_RE.test(reply)) misses.push(`${q} → ${reply || '(no reply)'}`);
  }
  assert.deepEqual(misses, []);
});
