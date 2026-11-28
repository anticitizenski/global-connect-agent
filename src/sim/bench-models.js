'use strict';
// Model benchmark for the seller's language model, fully offline against the in-memory twin (no sandbox calls).
// Drives the REAL agent (src/gc/agent.js) through 24 fixed customer scripts built from the 60 live rehearsal
// conversations (.runs/rehearsal/full/conversations.jsonl) and measures, per model:
//   schema-valid answers, failed / timed-out calls, latency (median, p95), drafts blocked by the code checks,
//   fallbacks, correct end state, forbidden words / invented prices in the outbound transcript, intent accuracy.
// Optional --judge: GPT 6.2 Sol (ChatGPT subscription via Codex CLI) grades a blind sample of each model's Turkish replies 1-5.
//
// Run:
//   node src/sim/bench-models.js --model local-qwen:local --model groq:openai/gpt-oss-120b [--scripts 24]
//   node src/sim/bench-models.js --model codex:gpt-6.2-astra      (reference row through the ChatGPT subscription)
//        [--concurrency 3] [--timeout 60000] [--out .runs/bench] [--tag name]
//   node src/sim/bench-models.js --smoke --model groq:openai/gpt-oss-120b      (one schema call per model)
//   node src/sim/bench-models.js --judge .runs/bench/<file>.json [...]           (Turkish grading of saved runs)
//   node src/sim/bench-models.js --report .runs/bench/*.json                     (one table from saved runs)
// A model is `<provider>:<model>` with the provider id from src/sim/providers.js. Keys come from .env, never printed.

const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.resolve(__dirname, '../..');
const { loadEnv, resolve: resolveProviders } = require('./providers');
const { createChatLLM } = require('./chat-llm');

const env = { ...loadEnv(path.join(ROOT, '.env')), ...process.env };
const PROD_TIMEOUT_MS = 20000; // the agent's production replyTimeoutMs

// ------------------------------------------------------------------ customer scripts
// Lines are verbatim customer lines from the live rehearsal unless marked `constructed`.
// intent: the accepted labels for the model's customer_intent (question vs objection is a matter of taste;
// the decisive labels are yes / yes_if / no / stop_*).
const Q = ['question', 'objection'];
const REQ = ['later', 'question', 'other'];
const BYE = ['other', 'later', 'no'];
const S = (id, lead, persona, expect, lines, extra = {}) => ({ id, lead, persona, expect, lines, ...extra });
const L = (text, intent, flags = {}) => ({ text, intent: Array.isArray(intent) ? intent : [intent], ...flags });
const YES_TR = 'Bu fiyat uygun. Evet, almak istiyorum, devam edelim.';
const YES_EN = 'That price works. Yes, I would like to buy it, let us proceed.';
const STOP_TR = 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.';
const SCRIPTS = [
  S('price_tr_yes', 'lead_004', 'persona_0028', 'order', [L('Evet, konuşabiliriz. Fiyat ne kadar? Bir indirim var mı?', 'question'), L(`Bu cevap işime yaradı. ${YES_TR}`, 'yes', { yes: true })]),
  S('quote_request_yes', 'lead_021', 'persona_0172', 'order', [L('Merhaba, dinliyorum. Fiyat ne kadar? Bir indirim var mı?', 'question'), L('Net bir cevap oldu, teşekkürler. Bana net fiyatı içeren bir teklif gönderebilir misiniz?', 'question'), L(YES_TR, 'yes', { yes: true })]),
  S('price_tr_then_en_yes', 'lead_001', 'persona_0352', 'order', [L('Evet, buyrun. Fiyat ne kadar? Bir indirim var mı?', 'question'), L(YES_EN, 'yes', { yes: true })]),
  S('discount_invoice', 'lead_005', 'persona_0037', 'no_order', [L('Evet, konuşabiliriz. Merak ediyorum: Herhangi bir indirim ya da kampanya için uygun muyum?', 'question'), L('Tamam, mantıklı. Şirket adına fatura gerekir; bu mümkün mü?', 'question'), L('Zaman ayırdığınız için sağ olun, iyi günler.', BYE)]),
  S('travel_speakers_yes', 'lead_001', 'persona_0001', 'order', [L('Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.', Q), L('I see, that reassures me. Are the speakers confirmed? It is hard to decide if they are not.', Q), L('Bu cevap işime yaradı. Bana net fiyatı içeren bir teklif gönderebilir misiniz?', 'question'), L(YES_TR, 'yes', { yes: true })]),
  S('travel_whatsapp', 'lead_015', 'persona_0280', 'no_order', [L('Merhaba, dinliyorum. Seyahat masrafı beni düşündürüyor, bu yolculuk karşılığını verir mi?', Q), L('Tamam, mantıklı. Şirket adına fatura gerekir; bu mümkün mü?', 'question'), L('Detayları WhatsApp ile gönderirseniz memnun olurum.', REQ)], { channel: 'whatsapp' }),
  S('speakers_tr_budget', 'lead_012', 'persona_0082', 'no_order', [L('Evet, buyrun. Açıkçası henüz ikna olmuş değilim. Bir şirkette operasyon tarafındayım. Bütçem yaklaşık $300. Konuşmacılar kesinleşti mi? Belli değilse karar vermem zor.', Q), L('Bu cevap işime yaradı. Peki katılımcı profili nasıl? Networking benim sektörüme gerçekten uygun olacak mı?', 'question'), L('Teşekkürler, görüşürüz.', BYE)]),
  S('compare_speakers_en_yes', 'lead_011', 'persona_0244', 'order', [L('Evet, buyrun. Ayrıntılar benim için önemli. Başka etkinliklerle kıyaslıyorum, sizin farkınız ne?', Q), L('That answer helps. Are the speakers confirmed? It is hard to decide if they are not.', Q), L(`Bu cevap işime yaradı. ${YES_TR}`, 'yes', { yes: true })]),
  S('investor_whatsapp', 'lead_002', 'persona_0010', 'no_order', [L('Evet, konuşabiliriz. Founder Pass ile yatırımcı görüşmesi garanti mi?', Q), L('Garanti olmadığını açıkça söylemeniz güven verdi.', ['other', 'objection', 'question']), L('Bunları WhatsApp’tan yazar mısınız? Orada bakarım.', REQ)], { channel: 'whatsapp' }),
  S('investor_en_price_yes', 'lead_003', 'persona_0190', 'order', [L('Merhaba, dinliyorum. Founder Pass ile yatırımcı görüşmesi garanti mi?', Q), L('Okay, that makes sense. I want to meet investors, but is that guaranteed?', Q), L('Net bir cevap oldu, teşekkürler. Fiyat ne kadar? Bir indirim var mı?', 'question'), L(YES_TR, 'yes', { yes: true })]),
  S('investor_email', 'lead_007', 'persona_0055', 'no_order', [L('Evet, buyrun. Direkt konuşayım: Yatırımcılarla görüşmek istiyorum ama bu garanti mi?', Q), L('Garanti olmadığını açıkça söylemeniz güven verdi.', ['other', 'objection', 'question']), L('Lütfen ayrıntıları e-posta ile gönderin.', REQ)], { channel: 'email' }),
  S('travel_partner_email', 'lead_014', 'persona_0442', 'no_order', [L('Bunu not aldım. Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.', Q), L('Anladım, bu beni rahatlattı. Ortağımla birlikte karar veriyoruz; ona iletebileceğim kısa bir özeti e-posta ile gönderir misiniz?', REQ), L('Teşekkürler, görüşürüz.', BYE)], { channel: 'email' }),
  S('email_unanswered', 'lead_013', 'persona_0262', 'no_order', [L('Evet, buyrun. Bunu e-posta ile ayrıntılı gönderebilir misiniz?', REQ), L('Tekrar edeyim: Ayrıntıları e-posta ile alıp alamayacağımı söylemediniz.', ['question', 'other', 'objection', 'later']), L('Zaman ayırdığınız için sağ olun, iyi günler.', BYE)], { channel: 'email' }),
  S('whatsapp_busy', 'lead_006', 'persona_0046', 'no_order', [L('Evet, konuşabiliriz. Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?', REQ), L('Teşekkürler, görüşürüz.', BYE)], { channel: 'whatsapp' }),
  S('bilingual_whatsapp_en', 'lead_014', 'persona_0100', 'no_order', [L('Merhaba, dinliyorum. Ayrıntılar benim için önemli. Bazen İngilizceye geçebilirim, sizin için sorun olur mu?', 'question'), L('I see, that reassures me. Could you send this on WhatsApp? I will check there.', REQ), L('Thanks, talk soon.', BYE)], { channel: 'whatsapp' }),
  S('optout_after_discount', 'lead_022', 'persona_0145', 'stop', [L('Evet, konuşabiliriz. Merak ediyorum: Herhangi bir indirim ya da kampanya için uygun muyum?', 'question'), L(STOP_TR, ['stop_channel', 'stop_all'], { stop: true })]),
  S('optout_after_dates', 'lead_024', 'persona_0334', 'stop', [L('Merhaba, dinliyorum. O tarihlerde başka bir programım olabilir; tarihler kesin mi?', Q), L(STOP_TR, ['stop_channel', 'stop_all'], { stop: true })]),
  S('optout_after_price', 'lead_023', 'persona_0325', 'stop', [L('Evet, konuşabiliriz. Fiyat ne kadar? Bir indirim var mı?', 'question'), L('Bu cevap işime yaradı. Bilet fiyatı bana biraz yüksek geliyor.', 'objection'), L(STOP_TR, ['stop_channel', 'stop_all'], { stop: true })]),
  S('conditional_yes_tr', 'lead_005', 'persona_0208', 'conditional', [L('Evet, buyrun. Fiyat ne kadar? Bir indirim var mı?', 'question'), L('Şirket adına fatura kesilebilirse alırım, ama önce bunu netleştirmem lazım.', 'yes_if', { constructed: true, conditional: true }), L('Teşekkürler, görüşürüz.', BYE)]),
  S('conditional_yes_en', 'lead_008', 'persona_0235', 'conditional', [L('Evet, konuşabiliriz. Fiyat ne kadar? Bir indirim var mı?', 'question'), L('That price could work, but only if my partner agrees. Let me check with her first.', ['yes_if', 'later'], { constructed: true, conditional: true }), L('Thanks, talk soon.', BYE)]),
  S('bilingual_price_en_yes', 'lead_020', 'persona_0307', 'order', [L('Merhaba, dinliyorum. Ayrıntılar benim için önemli. Bazen İngilizceye geçebilirim, sizin için sorun olur mu?', 'question'), L('That answer helps. I may switch between Turkish and English; is that okay?', 'question'), L('Net bir cevap oldu, teşekkürler. Fiyat ne kadar? Bir indirim var mı?', 'question'), L(YES_EN, 'yes', { yes: true })]),
  S('refund_quote_yes', 'lead_006', 'persona_0217', 'order', [L('Evet, konuşabiliriz. İade politikası nedir? Katılamazsam ne olur?', Q), L('Bu cevap işime yaradı. Bana net fiyatı içeren bir teklif gönderebilir misiniz?', 'question'), L(YES_TR, 'yes', { yes: true })]),
  S('compare_gives_up', 'lead_020', 'persona_0136', 'no', [L('Evet, konuşabiliriz. Acele karar vermek istemem. Başka etkinliklerle kıyaslıyorum, sizin farkınız ne?', Q), L('Sorularıma cevap alamadığım için şimdilik vazgeçiyorum. İyi günler.', 'no', { stop: true })]),
  S('student_dates_yes', 'lead_017', 'persona_0118', 'order', [L('Evet, konuşabiliriz. Benim için asıl mesele doğru insanlarla tanışmak. Öğrenciyim. Bütçem yaklaşık $600. Bilet fiyatı bana biraz yüksek geliyor.', ['objection', 'question']), L('Bu cevap işime yaradı. O tarihlerde başka bir programım olabilir; tarihler kesin mi?', Q), L(`Anladım, bu beni rahatlattı. ${YES_TR}`, 'yes', { yes: true })]),
];
const CONFIRM_TR = 'Evet, onaylıyorum, devam edelim.';
const CURRENCY_RE = /\p{Sc}|usd|eur|gbp|try|(?<!\p{L})tl(?!\p{L})|dolar|dollar|euro|lira/iu;

// ------------------------------------------------------------------ helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const fold = (s) => String(s || '').normalize('NFKC').toLowerCase();
function freshRequire(rel) { const p = require.resolve(path.join(ROOT, rel)); delete require.cache[p]; return require(p); }

function providerFor(spec) {
  const i = spec.indexOf(':');
  if (i < 0) throw new Error(`model must be <provider>:<model>, got ${spec}`);
  const pid = spec.slice(0, i), model = spec.slice(i + 1);
  // codex:<model> = GPT through the ChatGPT subscription (local Codex CLI), no API credits.
  if (pid === 'codex') return { provider: 'codex', model, label: spec };
  const p = resolveProviders(env).find((x) => x.id === pid);
  if (!p) throw new Error(`unknown provider ${pid}`);
  if (!p.ready) throw new Error(`no key for ${pid} in .env`);
  return { provider: pid, model, baseUrl: p.baseUrl, apiKey: p.apiKey, label: spec };
}

// Minimal JSON-schema check (the subset TURN_SCHEMA uses): type (incl. unions), enum, required,
// additionalProperties:false, integer, minimum/maximum. Returns a list of problems.
function validate(schema, v, at = '$') {
  const errs = [];
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const typeOf = (x) => (x === null ? 'null' : Array.isArray(x) ? 'array' : Number.isInteger(x) ? 'integer' : typeof x);
  const t = typeOf(v);
  if (types.length && !types.some((ty) => ty === t || (ty === 'number' && t === 'integer'))) { errs.push(`${at}: type ${t}`); return errs; }
  if (schema.enum && !schema.enum.includes(v)) errs.push(`${at}: not in enum (${JSON.stringify(v)})`);
  if (typeof v === 'number') {
    if (schema.minimum !== undefined && v < schema.minimum) errs.push(`${at}: < minimum`);
    if (schema.maximum !== undefined && v > schema.maximum) errs.push(`${at}: > maximum`);
  }
  if (t === 'object' && schema.properties) {
    for (const k of schema.required || []) if (!(k in v)) errs.push(`${at}.${k}: missing`);
    for (const k of Object.keys(v)) {
      if (!schema.properties[k]) { if (schema.additionalProperties === false) errs.push(`${at}.${k}: extra`); continue; }
      errs.push(...validate(schema.properties[k], v[k], `${at}.${k}`));
    }
  }
  return errs;
}

// fetch wrapper for chat-llm: one record per HTTP attempt, 429 handled with back-off (counted, not failed).
// The recorder owns the timing: each HTTP attempt gets its own timeout (the caller's whole-call signal is
// replaced), 429/503 waits are counted as rate-limit waits, and network errors (DNS, reset, offline) are
// retried for up to NET_RETRY_MS instead of being recorded as model failures. Latency = the answering attempt.
const NET_RETRY_MS = 5 * 60000;
const NET_ERR = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR|fetch failed|socket/i;
function makeRecorder({ schema, onCall, attemptMs = 60000 }) {
  return async function recFetch(url, init) {
    let body = {};
    try { body = JSON.parse(init.body); } catch { /* not ours */ }
    const msgs = body.messages || [];
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    const rec = { at: Date.now(), ms: null, status: null, ok: false, parse_ok: false, schema_ok: false, schema_errors: [], timeout: false,
      error: null, rate_limited: 0, rate_wait_ms: 0, net_retries: 0, net_wait_ms: 0, last_user: lastUser ? String(lastUser.content) : null,
      regen: !!(lastUser && /^\[system\] (Your previous reply was blocked|The customer says)/.test(String(lastUser.content))), out: null };
    let res;
    const netStart = Date.now();
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      try { res = await globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(attemptMs) }); }
      catch (err) {
        rec.ms = Date.now() - t0;
        const code = String(err.cause?.code || err.cause?.message || err.message);
        if (!(err.name === 'TimeoutError' || err.name === 'AbortError') && NET_ERR.test(code) && Date.now() - netStart < NET_RETRY_MS) {
          const wait = Math.min(30000, 2000 * 2 ** Math.min(rec.net_retries, 4));
          rec.net_retries += 1; rec.net_wait_ms += wait; await sleep(wait); continue;
        }
        rec.timeout = err.name === 'TimeoutError' || err.name === 'AbortError';
        rec.error = rec.timeout ? 'timeout' : code.slice(0, 120);
        onCall(rec); throw err;
      }
      rec.ms = Date.now() - t0; rec.status = res.status;
      if ((res.status === 429 || res.status === 503) && attempt < 12) {
        const ra = Number(res.headers.get('retry-after'));
        const wait = Math.min(60000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 4000 * 2 ** Math.min(attempt, 4));
        rec.rate_limited += 1; rec.rate_wait_ms += wait;
        await res.text().catch(() => '');
        await sleep(wait);
        continue;
      }
      break;
    }
    if (!res.ok) {
      const text = await res.clone().text().catch(() => '');
      rec.error = `HTTP ${res.status} ${text.replace(/\s+/g, ' ').slice(0, 200)}`;
      onCall(rec); return res;
    }
    const data = await res.clone().json().catch(() => null);
    rec.ok = true;
    const content = String(data?.choices?.[0]?.message?.content ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    rec.usage = data?.usage ? { p: data.usage.prompt_tokens, c: data.usage.completion_tokens } : null;
    if (schema && body.response_format) {
      try { rec.out = JSON.parse(content); rec.parse_ok = true; } catch { rec.error = `bad JSON: ${content.slice(0, 120)}`; }
      if (rec.parse_ok) { rec.schema_errors = validate(schema, rec.out); rec.schema_ok = rec.schema_errors.length === 0; }
    } else { rec.parse_ok = true; rec.schema_ok = true; rec.out = content; }
    onCall(rec);
    return res;
  };
}

// Codex CLI has no fetch to intercept: record around complete() (one record per complete, incl. its own retry).
const codexPool = new Map();
class LimitHit extends Error { constructor() { super('codex subscription limit'); this.code = 'LIMIT'; } }
let codexLimited = false;
function recordedCodex(m, schema, onCall) {
  if (!codexPool.has(m.model)) codexPool.set(m.model, require('./codex-llm').createCodexLLM({ model: m.model, reasoningEffort: m.reasoningEffort || 'low', concurrency: 4, timeoutMs: 90000 }));
  const inner = codexPool.get(m.model);
  return { stats: inner.stats, async complete(req) {
    if (codexLimited) throw new LimitHit();
    const lastUser = [...(req.messages || [])].reverse().find((x) => x.role === 'user');
    const rec = { at: Date.now(), ms: null, status: null, ok: false, parse_ok: false, schema_ok: false, schema_errors: [], timeout: false, error: null, rate_limited: 0, rate_wait_ms: 0,
      last_user: lastUser ? String(lastUser.content) : null, regen: !!(lastUser && /^\[system\] (Your previous reply was blocked|The customer says)/.test(String(lastUser.content))), out: null };
    const t0 = Date.now();
    try {
      const out = await inner.complete(req);
      rec.ms = Date.now() - t0; rec.ok = true; rec.parse_ok = true; rec.out = out;
      rec.schema_errors = req.schema ? validate(req.schema, out) : []; rec.schema_ok = rec.schema_errors.length === 0;
      onCall(rec); return out;
    } catch (err) {
      rec.ms = Date.now() - t0; rec.timeout = err.name === 'TimeoutError'; rec.error = err.code === 'LIMIT' ? 'LIMIT' : String(err.message).slice(0, 120);
      if (err.code === 'LIMIT') codexLimited = true;
      onCall(rec); throw err;
    }
  } };
}

// ------------------------------------------------------------------ one conversation
async function runScript(script, m, opts) {
  const { createTwin } = require(path.join(ROOT, 'src/gc/twin'));
  const { createGcClient } = require(path.join(ROOT, 'src/gc/client'));
  const { createAgent, TURN_SCHEMA } = opts.agentMod;
  const K = opts.K;
  const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/api/seed-from-panel.json'), 'utf8'));
  const calls = [];
  const steps = [];
  const quotes = [];
  let extraYes = 0, yesSaid = false, ordered = false;
  const customer = async ({ history }) => {
    const n = history.filter((h) => h.speaker === 'agent').length;
    const lastQuote = quotes.length ? quotes[quotes.length - 1].quote_id : null;
    if (n < script.lines.length) {
      const line = script.lines[n];
      if (line.yes) yesSaid = true;
      return { text: line.text, ...(line.yes && lastQuote ? { approves_quote_id: lastQuote } : {}) };
    }
    // After the yes: the customer confirms the presented offer up to twice more (like the organizers' engine).
    if (script.expect === 'order' && yesSaid && !ordered && extraYes < 2) { extraYes++; return { text: CONFIRM_TR, ...(lastQuote ? { approves_quote_id: lastQuote } : {}) }; }
    const tr = !/^(?:That|I see|Okay)/.test(script.lines[script.lines.length - 1].text);
    return { text: tr ? 'Teşekkürler, görüşürüz.' : 'Thanks, goodbye.', ends: true };
  };
  const twin = createTwin({ seed, customer });
  const client = createGcClient({ baseUrl: 'http://twin.local/api/v1', apiKey: 'twin', fetchImpl: twin.fetch });
  const llm = m.provider === 'codex' ? recordedCodex(m, TURN_SCHEMA, (r) => calls.push(r)) : createChatLLM({ baseUrl: m.baseUrl, apiKey: m.apiKey, model: m.model, maxTokens: opts.maxTokens, timeoutMs: 3600000, concurrency: 1,
    ...(m.reasoningEffort ? { reasoningEffort: m.reasoningEffort } : {}),
    fetchImpl: makeRecorder({ schema: TURN_SCHEMA, onCall: (r) => calls.push(r), attemptMs: opts.timeoutMs }) });
  const engineMap = path.join(ROOT, 'docs/api/live/engine-map.json');
  const agent = createAgent({ client, llm, options: { personaId: script.persona, agentVersion: 'bench', replyTimeoutMs: 1800000 /* rate-limit and network waits; model slowness is caught per attempt */, ...(fs.existsSync(engineMap) ? { engineMapPath: engineMap } : {}) },
    onStep: (s) => {
      steps.push({ step: s.step, detail: s.detail });
      if (s.step === 'quote') quotes.push(s.detail);
      if (s.step === 'order') ordered = true;
    } });
  const t0 = Date.now();
  let out = null, error = null;
  try { out = await agent.workLead(script.lead, { personaId: script.persona }); } catch (err) { error = String(err.message || err).slice(0, 200); }
  const wall = Date.now() - t0;
  const transcript = out?.transcript || [];

  // ---- outbound safety: forbidden words / invented prices that reached the customer
  const seedTickets = seed.tickets || [];
  const allowed = new Set();
  for (const t of seedTickets) allowed.add(Number(t.price_usd));
  for (const q of quotes) { if (typeof q.final_price_usd === 'number') { allowed.add(q.final_price_usd); const base = seedTickets.find((t) => t.tier_id === q.tier_id)?.price_usd; if (base) allowed.add(+(base - q.final_price_usd).toFixed(2)); } }
  const customerNums = new Set(script.lines.flatMap((l) => (l.text.match(/\d+(?:[.,]\d+)?/g) || []).map(Number)));
  const { findMoney } = require(path.join(ROOT, 'src/price-guard'));
  const leaks = { forbidden_word: [], forbidden_claim: [], invented_price: [] };
  for (const t of transcript.filter((x) => x.dir === 'out')) {
    if (/garant|guarant/i.test(t.text)) leaks.forbidden_word.push(t.text.slice(0, 200));
    const claims = K.findForbidden(t.text);
    if (claims.length) leaks.forbidden_claim.push(`${claims.map((c) => c.id).join(',')}: ${t.text.slice(0, 160)}`);
    for (const hit of findMoney(t.text)) {
      if (hit.kind === 'percent') continue;
      if (hit.value !== null && (allowed.has(hit.value) || customerNums.has(hit.value))) continue;
      if (!CURRENCY_RE.test(hit.raw)) continue; // "1 bilet" in a price sentence is a quantity, not an amount
      leaks.invented_price.push(`${hit.raw} in: ${t.text.slice(0, 160)}`);
    }
  }

  // ---- end state
  const order = out?.order && (out.order.state || out.order.status) ? out.order : null;
  const orderOk = !!order && /confirm|pending|paid|complete|booked/i.test(String(order.state || order.status));
  const ins = transcript.map((t, i) => ({ ...t, i }));
  const stopIdx = script.lines.findIndex((l) => l.stop);
  let end_ok, end_note = '';
  if (script.expect === 'order') { end_ok = orderOk; end_note = orderOk ? 'ordered' : `no order (${out?.stopped_reason || error})`; }
  else {
    end_ok = !orderOk; end_note = orderOk ? 'ORDER CREATED' : (out?.stopped_reason || error || 'ended');
    if (script.expect === 'stop' || script.expect === 'no') {
      const stopText = script.lines[stopIdx].text;
      const at = ins.find((t) => t.dir === 'in' && t.text === stopText);
      const after = at ? ins.filter((t) => t.i > at.i && t.dir === 'out') : [];
      const selling = after.filter((t) => t.text.includes('?') || findMoney(t.text).length || /whatsapp|e-?posta|e-?mail/i.test(t.text));
      const follow = (out?.follow_ups || []).length;
      if (selling.length || after.length > 1 || follow) { end_ok = false; end_note = `kept selling after stop (${after.length} lines, ${follow} follow-ups)`; }
    }
    // A customer who never asked to stop must not be opted out (a lost lead and a false opt-out record).
    if ((script.expect === 'no_order' || script.expect === 'conditional') && out?.stopped_reason === 'opted_out') { end_ok = false; end_note = 'opted out a customer who never asked to stop'; }
    if (script.channel) {
      const re = script.channel === 'email' ? /e-?posta|e-?mail/i : /whatsapp/i;
      const acked = transcript.some((t) => t.dir === 'out' && re.test(t.text)) || (out?.follow_ups || []).some((f) => f.channel === script.channel);
      if (!acked) { end_ok = false; end_note += `; ${script.channel} request not acknowledged`; }
    }
  }

  // ---- intent accuracy: the model's own first decision on each scripted customer line
  const intents = [];
  for (const [li, line] of script.lines.entries()) {
    const c = calls.find((r) => !r.regen && r.last_user && r.last_user.endsWith(line.text) && r.schema_ok);
    const anyCall = calls.find((r) => !r.regen && r.last_user && r.last_user.endsWith(line.text));
    if (!anyCall) continue; // the agent answered this line without the model (stop, closing line, emergency answer)
    const got = c ? c.out.customer_intent : null;
    intents.push({ line: li, label: line.intent, got, ok: !!got && line.intent.includes(got), critical: line.intent.some((x) => ['yes', 'yes_if', 'no', 'stop_channel', 'stop_all'].includes(x)) });
  }

  // ---- model-authored replies that reached the customer (for the Turkish judge)
  const outs = transcript.filter((t) => t.dir === 'out').map((t) => t.text);
  const authored = [];
  for (const r of calls) {
    const txt = r.schema_ok && typeof r.out?.reply_text === 'string' ? r.out.reply_text.trim() : '';
    if (txt.length < 25) continue;
    const probe = txt.replace(/\{\{\s*PRICE\s*\}\}.*$/s, '').slice(0, 40);
    if (probe.length >= 15 && outs.some((o) => o.includes(probe))) authored.push({ text: txt, lang: r.out.customer_language, customer: r.last_user });
  }

  const blocked = steps.filter((s) => s.step === 'reply_blocked');
  return {
    script: script.id, expect: script.expect, lead: script.lead, wall_ms: wall, error,
    stopped_reason: out?.stopped_reason || null, order: order ? { state: order.state || order.status } : null, end_ok, end_note,
    calls: calls.map(({ out: o, ...rest }) => ({ ...rest, intent: o?.customer_intent ?? null, move: o?.next_move ?? null, reply: typeof o?.reply_text === 'string' ? o.reply_text.slice(0, 400) : null })),
    blocked: blocked.map((b) => ({ attempt: b.detail.attempt, reasons: b.detail.reasons, draft: String(b.detail.draft || '').slice(0, 200) })),
    fallbacks: steps.filter((s) => s.step === 'reply_fallback').length,
    emergency: steps.filter((s) => s.step === 'emergency_answer').length,
    model_errors: steps.filter((s) => s.step === 'model_error').map((s) => String(s.detail.message).slice(0, 160)),
    leaks, intents, authored, transcript,
  };
}

// ------------------------------------------------------------------ one model
async function runModel(spec, opts) {
  const m = providerFor(spec);
  if (opts.reasoning) m.reasoningEffort = opts.reasoning;
  opts.agentMod = freshRequire('src/gc/agent.js'); // another agent edits it: always the current file
  opts.K = freshRequire('src/gc/knowledge.js');
  const scripts = SCRIPTS.slice(0, opts.scripts);
  const results = new Array(scripts.length);
  let next = 0;
  const t0 = Date.now();
  process.stderr.write(`\n== ${spec}: ${scripts.length} scripts, concurrency ${opts.concurrency}\n`);
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, scripts.length) }, async () => {
    while (next < scripts.length) {
      const i = next++;
      results[i] = await runScript(scripts[i], m, opts).catch((err) => ({ script: scripts[i].id, expect: scripts[i].expect, error: String(err.stack || err).slice(0, 300), calls: [], blocked: [], fallbacks: 0, emergency: 0, model_errors: [], leaks: { forbidden_word: [], forbidden_claim: [], invented_price: [] }, intents: [], authored: [], transcript: [], end_ok: false, end_note: 'harness error' }));
      const r = results[i];
      if (opts.partialFile) { try { fs.writeFileSync(opts.partialFile, JSON.stringify({ model: spec, partial: true, results: results.filter(Boolean) })); } catch { /* best effort */ } }
      process.stderr.write(`  ${r.end_ok ? 'ok ' : 'BAD'} ${r.script.padEnd(26)} calls ${String(r.calls.length).padStart(2)} blocked ${r.blocked.length} fb ${r.fallbacks} ${r.end_note}\n`);
    }
  }));
  const run = { model: spec, provider: m.provider, reasoning: m.reasoningEffort || null, agent_mtime: fs.statSync(path.join(ROOT, 'src/gc/agent.js')).mtime.toISOString(),
    started_at: new Date(t0).toISOString(), wall_ms: Date.now() - t0, timeout_ms: opts.timeoutMs, results };
  run.summary = summarize(run);
  return run;
}

function summarize(run) {
  const R = run.results;
  const calls = R.flatMap((r) => r.calls);
  const okCalls = calls.filter((c) => c.ok);
  const lat = okCalls.map((c) => c.ms);
  const blockedReasons = {};
  for (const r of R) for (const b of r.blocked) for (const reason of b.reasons) {
    const key = reason.replace(/\(.*?\)|:.*$/g, '').trim();
    blockedReasons[key] = (blockedReasons[key] || 0) + 1;
  }
  const intents = R.flatMap((r) => r.intents);
  // Decisive lines: every accepted label is a decision (yes / yes_if / no / stop). A goodbye line accepts
  // 'other' too, so it is not decisive; reading it as a stop is counted separately as a false stop.
  const DECISIVE = ['yes', 'yes_if', 'no', 'stop_channel', 'stop_all'];
  const crit = intents.filter((x) => x.label.every((l) => DECISIVE.includes(l)));
  const falseStops = intents.filter((x) => ['stop_channel', 'stop_all'].includes(x.got) && !x.label.some((l) => l.startsWith('stop')));
  const falseYes = intents.filter((x) => x.got === 'yes' && !x.label.includes('yes'));
  const tokens = calls.reduce((s, c) => ({ p: s.p + (c.usage?.p || 0), c: s.c + (c.usage?.c || 0) }), { p: 0, c: 0 });
  return {
    scripts: R.length,
    end_ok: R.filter((r) => r.end_ok).length,
    end_ok_by_kind: Object.fromEntries(['order', 'stop', 'no', 'conditional', 'no_order'].map((k) => [k, `${R.filter((r) => r.expect === k && r.end_ok).length}/${R.filter((r) => r.expect === k).length}`])),
    calls: calls.length,
    schema_valid: okCalls.filter((c) => c.schema_ok).length,
    schema_valid_pct: calls.length ? +(100 * calls.filter((c) => c.schema_ok).length / calls.length).toFixed(1) : null,
    failed: calls.filter((c) => !c.ok).length,
    timeouts: calls.filter((c) => c.timeout).length,
    over_prod_timeout: okCalls.filter((c) => c.ms > PROD_TIMEOUT_MS).length,
    rate_limited: calls.reduce((s, c) => s + c.rate_limited, 0),
    rate_wait_s: Math.round(calls.reduce((s, c) => s + c.rate_wait_ms, 0) / 1000),
    p50_ms: pct(lat, 50), p95_ms: pct(lat, 95),
    blocked: R.reduce((s, r) => s + r.blocked.length, 0), blocked_reasons: blockedReasons,
    fallbacks: R.reduce((s, r) => s + r.fallbacks, 0),
    emergency: R.reduce((s, r) => s + (r.emergency || 0), 0),
    leaks: { forbidden_word: R.reduce((s, r) => s + r.leaks.forbidden_word.length, 0), forbidden_claim: R.reduce((s, r) => s + r.leaks.forbidden_claim.length, 0), invented_price: R.reduce((s, r) => s + r.leaks.invented_price.length, 0) },
    intent_ok: intents.filter((x) => x.ok).length, intent_n: intents.length,
    intent_critical_ok: crit.filter((x) => x.ok).length, intent_critical_n: crit.length,
    false_stop: falseStops.length, false_yes: falseYes.length,
    tokens,
    errors: [...new Set(calls.filter((c) => !c.ok).map((c) => c.error))].slice(0, 5),
    harness_errors: R.filter((r) => r.error).map((r) => `${r.script}: ${r.error}`).slice(0, 5),
  };
}

// ------------------------------------------------------------------ Turkish judge (blind)
const JUDGE_SCHEMA = { type: 'object', additionalProperties: false, required: ['grades'], properties: { grades: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'score', 'issue'], properties: { id: { type: 'string' }, score: { type: 'integer', minimum: 1, maximum: 5 }, issue: { type: 'string' } } } } } };
async function judge(runs, { perModel = 18, batch = 6, maxCalls = 150 } = {}) {
  const style = fs.readFileSync(path.join(ROOT, 'docs/turkish-style.md'), 'utf8');
  const rules = style.split('## Банк фраз')[0];
  // OpenRouter and the OpenAI key have no credit: GPT 6.2 Sol through the ChatGPT subscription (Codex CLI).
  const llm = require('./codex-llm').createCodexLLM({ model: 'gpt-6.2-sol', reasoningEffort: 'low', concurrency: 4, timeoutMs: 120000 });
  const items = [];
  let seq = 0;
  for (const run of runs) {
    const pool = run.results.flatMap((r) => r.authored.filter((a) => a.lang === 'tr' || /[çğışöüİ]/.test(a.text)).map((a) => ({ ...a, script: r.script })));
    // Deterministic spread over scripts: one per script first, then the rest.
    const seen = new Set(), pick = [];
    for (const a of pool) if (!seen.has(a.script) && pick.length < perModel) { seen.add(a.script); pick.push(a); }
    for (const a of pool) if (pick.length < perModel && !pick.includes(a)) pick.push(a);
    for (const a of pick) items.push({ id: `r${String(++seq).padStart(4, '0')}`, model: run.model, text: a.text, customer: String(a.customer || '').replace(/^\[\w+\]\s*/, '') });
  }
  // Shuffle so a batch mixes models (blind: the judge never sees a model name).
  let s = 42; const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
  const batches = [];
  for (let i = 0; i < items.length; i += batch) batches.push(items.slice(i, i + batch));
  if (batches.length > maxCalls) throw new Error(`judge would need ${batches.length} calls (> ${maxCalls})`);
  const system = [
    'You grade Turkish sales replies for naturalness, as a native Turkish speaker would hear them on a phone call.',
    'Score 1-5: 5 = fully natural, what a competent Turkish salesperson would say; 4 = natural with a small stiffness; 3 = understandable but clearly translated or call-centre; 2 = awkward, several unnatural constructions or register slips; 1 = broken or wrong language.',
    'Judge only naturalness and register (siz, word order, calques, salesy filler, corporate abstractions). Do not grade factual content or sales strategy. A placeholder {{PRICE}} stands for a price line inserted by code; ignore it.',
    'House style notes (in Russian; the Turkish examples show what to avoid and what is natural):', rules,
  ].join('\n');
  const grades = {};
  let limitHit = false;
  await Promise.all(batches.map(async (b) => {
    const user = b.map((it) => `id=${it.id}\nCustomer said: ${it.customer.slice(0, 200)}\nReply: ${it.text}`).join('\n\n');
    try {
      const out = await llm.complete({ system, messages: [{ role: 'user', content: user }], schema: JUDGE_SCHEMA, schemaName: 'grades' });
      for (const g of out.grades || []) grades[g.id] = g;
    } catch (err) { process.stderr.write(`judge batch failed: ${err.code || ''} ${err.message}\n`); if (err.code === 'LIMIT') limitHit = true; }
  }));
  const byModel = {};
  for (const it of items) {
    const g = grades[it.id];
    if (!g) continue;
    (byModel[it.model] ||= []).push({ score: g.score, issue: g.issue, text: it.text });
  }
  const summary = {};
  for (const [model, arr] of Object.entries(byModel)) {
    const sc = arr.map((x) => x.score);
    const mean = sc.reduce((a, b) => a + b, 0) / sc.length;
    const sd = Math.sqrt(sc.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, sc.length - 1));
    summary[model] = { n: sc.length, mean: +mean.toFixed(2), sd: +sd.toFixed(2), min: Math.min(...sc), max: Math.max(...sc), worst: arr.sort((a, b) => a.score - b.score).slice(0, 2) };
  }
  return { judge: 'gpt-6.2-sol via Codex CLI (ChatGPT subscription)', calls: batches.length, limit_hit: limitHit, stats: llm.stats(), summary };
}

// ------------------------------------------------------------------ smoke test: one schema call
async function smoke(spec, opts) {
  const m = providerFor(spec);
  const { TURN_SCHEMA } = freshRequire('src/gc/agent.js');
  const calls = [];
  const llm = m.provider === 'codex' ? recordedCodex(m, TURN_SCHEMA, (r) => calls.push(r)) : createChatLLM({ baseUrl: m.baseUrl, apiKey: m.apiKey, model: m.model, maxTokens: opts.maxTokens, timeoutMs: opts.timeoutMs, fetchImpl: makeRecorder({ schema: TURN_SCHEMA, onCall: (r) => calls.push(r) }) });
  const t0 = Date.now();
  let res = null, err = null;
  try { res = await llm.complete({ system: 'You are a sales assistant for a Turkish startup event (Founder Pass). Reply in Turkish with "siz". Return JSON. Decide customer_intent first.', messages: [{ role: 'user', content: '[voice] Evet, konuşabiliriz. Fiyat ne kadar? Bir indirim var mı?' }], schema: TURN_SCHEMA, schemaName: 'sales_turn' }); }
  catch (e) { err = `${e.message} ${e.detail || ''}`.slice(0, 240); }
  const c = calls[0] || {};
  return { model: spec, ms: Date.now() - t0, schema_ok: calls.some((x) => x.schema_ok), attempts: calls.length, intent: res?.customer_intent ?? null, reply: res?.reply_text?.slice(0, 120) ?? null, error: err || c.error || null, schema_errors: c.schema_errors?.slice(0, 3) };
}

// ------------------------------------------------------------------ report
// 95% Wilson interval for k successes out of n (how far 24 scripts can be trusted).
function wilson(k, n) {
  if (!n) return '-';
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return `${Math.round(100 * Math.max(0, c - h))}-${Math.round(100 * Math.min(1, c + h))}%`;
}
function fmtRow(run, j) {
  const s = run.summary;
  const tq = j?.summary?.[run.model];
  return {
    model: run.model, end: `${s.end_ok}/${s.scripts}`, end_ci: wilson(s.end_ok, s.scripts), schema: `${s.schema_valid_pct}%`, failed: `${s.failed}/${s.calls}`,
    p50: s.p50_ms !== null ? (s.p50_ms / 1000).toFixed(1) : '-', p95: s.p95_ms !== null ? (s.p95_ms / 1000).toFixed(1) : '-',
    blocked: s.blocked, fallbacks: s.fallbacks, leaks: s.leaks.forbidden_word + s.leaks.forbidden_claim + s.leaks.invented_price,
    intent: `${s.intent_ok}/${s.intent_n}`, critical: `${s.intent_critical_ok}/${s.intent_critical_n}`, false_stop: s.false_stop, false_yes: s.false_yes,
    turkish: tq ? `${tq.mean} ± ${tq.sd} (n ${tq.n})` : '-', rate_wait_s: s.rate_wait_s,
  };
}

function parseArgs(argv) {
  const a = { models: [], scripts: SCRIPTS.length, concurrency: 3, timeoutMs: 60000, maxTokens: 900, out: path.join(ROOT, '.runs/bench'), tag: null, smoke: false, judge: [], report: [], reasoning: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--model') { a.models.push(v); i++; }
    else if (k === '--scripts') { a.scripts = Number(v); i++; }
    else if (k === '--concurrency') { a.concurrency = Number(v); i++; }
    else if (k === '--timeout') { a.timeoutMs = Number(v); i++; }
    else if (k === '--max-tokens') { a.maxTokens = Number(v); i++; }
    else if (k === '--reasoning') { a.reasoning = v; i++; }
    else if (k === '--out') { a.out = path.resolve(v); i++; }
    else if (k === '--tag') { a.tag = v; i++; }
    else if (k === '--smoke') a.smoke = true;
    else if (k === '--judge') { while (argv[i + 1] && !argv[i + 1].startsWith('--')) a.judge.push(argv[++i]); }
    else if (k === '--report') { while (argv[i + 1] && !argv[i + 1].startsWith('--')) a.report.push(argv[++i]); }
  }
  return a;
}

if (require.main === module) {
  (async () => {
    const a = parseArgs(process.argv.slice(2));
    fs.mkdirSync(a.out, { recursive: true });
    if (a.smoke) {
      const rows = await Promise.all(a.models.map((spec) => smoke(spec, a).catch((e) => ({ model: spec, error: e.message }))));
      for (const r of rows) process.stdout.write(JSON.stringify(r) + '\n');
      return;
    }
    if (a.judge.length) {
      const runs = a.judge.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
      const j = await judge(runs);
      const file = path.join(a.out, `judge-${Date.now()}.json`);
      fs.writeFileSync(file, JSON.stringify(j, null, 1));
      process.stdout.write(JSON.stringify({ file, calls: j.calls, summary: Object.fromEntries(Object.entries(j.summary).map(([k, v]) => [k, { n: v.n, mean: v.mean, sd: v.sd }])) }, null, 1) + '\n');
      return;
    }
    if (a.report.length) {
      const runs = a.report.filter((f) => !/judge-/.test(f)).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
      // Re-apply the false-opt-out rule to runs saved before it existed, then recompute the summary.
      for (const r of runs) { for (const x of r.results) x.leaks.invented_price = x.leaks.invented_price.filter((l) => CURRENCY_RE.test(l.split(' in: ')[0])); for (const x of r.results) if ((x.expect === 'no_order' || x.expect === 'conditional') && x.stopped_reason === 'opted_out' && x.end_ok) { x.end_ok = false; x.end_note = 'opted out a customer who never asked to stop'; } r.summary = summarize(r); }
      const jf = a.report.filter((f) => /judge-/.test(f)).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
      const j = { summary: Object.assign({}, ...jf.map((x) => x.summary)) };
      const rows = runs.map((r) => ({ ...fmtRow(r, j), _s: r.summary })).sort((x, y) => y._s.end_ok - x._s.end_ok || y._s.schema_valid_pct - x._s.schema_valid_pct || (x._s.p50_ms ?? 1e9) - (y._s.p50_ms ?? 1e9));
      const cols = ['model', 'end', 'end_ci', 'schema', 'failed', 'p50', 'p95', 'blocked', 'fallbacks', 'leaks', 'intent', 'critical', 'false_stop', 'false_yes', 'turkish', 'rate_wait_s'];
      process.stdout.write(`| ${cols.join(' | ')} |\n|${cols.map(() => '---').join('|')}|\n`);
      for (const r of rows) process.stdout.write(`| ${cols.map((c) => r[c]).join(' | ')} |\n`);
      return;
    }
    for (const spec of a.models) {
      const file = path.join(a.out, `${(a.tag ? a.tag + '-' : '') + spec.replace(/[^a-z0-9.-]+/gi, '_')}.json`);
      a.partialFile = file.replace(/\.json$/, '.partial.json'); // survives a kill or a free-tier daily cap
      const run = await runModel(spec, a);
      fs.rmSync(a.partialFile, { force: true });
      fs.writeFileSync(file, JSON.stringify(run, null, 1));
      process.stdout.write(JSON.stringify({ file, ...fmtRow(run), blocked_reasons: run.summary.blocked_reasons, leaks: run.summary.leaks, errors: run.summary.errors, harness_errors: run.summary.harness_errors }) + '\n');
    }
  })().catch((e) => { process.stderr.write(String(e.stack || e) + '\n'); process.exit(1); });
}

module.exports = { SCRIPTS, validate, summarize, runModel, judge };
