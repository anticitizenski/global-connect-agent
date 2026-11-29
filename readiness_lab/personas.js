/* Persona simulator: the people side only. It generates populations and decides how each person reacts to a message
 * or an offer. It knows nothing about the sales agent's strategy; the agent (engine.js) only sees what the persona says.
 * Two worlds:
 *  - classic: rebuilt from the sandbox customer engine (budget by id mod 7, channel by id mod 4, opt-out on the 2nd message
 *    for id ≡ 14 mod 20, 14 objection codes). Kept byte-identical so older results reproduce.
 *  - rich: cities with flight costs, four temperaments, occupations and incomes, families, motives, decision styles.
 * Offline only; works in the browser (global RLP), in a Web Worker and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RLP = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

/* ---------------- deterministic randomness (same functions as engine.js) ---------------- */
function hash32(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
function mix(a, b) { let h = Math.imul((a ^ b) >>> 0, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h + 0x9e3779b9, 0xc2b2ae35); h ^= h >>> 16; return h >>> 0; }
function U(seed, ...parts) { let h = mix(seed >>> 0, 0x2545f491); for (const p of parts) h = mix(h, typeof p === 'number' ? (p * 2654435761) >>> 0 : hash32(String(p))); return h / 4294967296; }
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const sig = x => 1 / (1 + Math.exp(-x));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
function pick(list, u) { let s = 0; for (const [v, w] of list) { s += w; if (u < s) return v; } return list[list.length - 1][0]; }
function norm(list) { const t = list.reduce((a, [, w]) => a + w, 0); return list.map(([v, w]) => [v, w / t]); }
const DAYS = 21;

/* ---------------- shared catalogue: what people ask and how they talk ---------------- */
const TIER_INFO = { pass_founder: { segment: 'founder', price: 289 }, pass_investor: { segment: 'investor', price: 549 }, pass_community: { segment: 'operator', price: 169 }, pass_student: { segment: 'student', price: 89 } };
const SEG_TIER = { founder: 'pass_founder', investor: 'pass_investor', operator: 'pass_community', student: 'pass_student' };
/* 14 objection codes of the sandbox customer engine (docs/api/customer-engine.md §3); `ans` is the agent's grounded answer */
const OBJ = {
  international_travel_cost: { sev: 0.45, label: 'Дорого лететь и жить', ask: 'Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi?', ans: 'Uçak ve otel bilete dahil değil; bilet Main Stage, Founder Sessions ve networking alanlarını kapsıyor.' },
  speakers_unconfirmed: { sev: 0.3, label: 'Спикеры не подтверждены', ask: 'Konuşmacılar kesinleşti mi?', ans: 'Konuşmacı listesi henüz açıklanmadı; program temaları belli.' },
  discount_eligibility: { sev: 0.25, label: 'Есть ли скидка', ask: 'Herhangi bir indirim ya da kampanya için uygun muyum?', ans: 'Founder Pass için EARLY20 kodu ile yüzde 20 indirim var.', revealsDiscount: true },
  wants_refund_policy: { sev: 0.3, label: 'Условия возврата', ask: 'İade politikası nedir? Katılamazsam ne olur?', ans: 'Etkinliğe 30 günden fazla süre varsa yüzde 80 iade yapılıyor.' },
  investor_access_not_guaranteed: { sev: 0.5, label: 'Встреча с инвестором гарантирована?', ask: 'Yatırımcılarla görüşmek istiyorum ama bu kesin mi?', ans: 'Matchmaking bir başvurudur; eşleşmeyi organizatör belirler, söz veremem.' },
  schedule_conflict: { sev: 0.4, label: 'Конфликт дат', ask: 'O tarihlerde başka bir programım olabilir; tarihler kesin mi?', ans: 'Tarihler kesin: 15–16 Mayıs 2027, İstanbul.' },
  wants_email_details: { sev: 0.15, label: 'Пришлите детали на e-mail', ask: 'Bunu e-posta ile ayrıntılı gönderebilir misiniz?', ans: 'Detayları e-posta ile gönderiyorum.', channel: 'email' },
  networking_relevance: { sev: 0.35, label: 'Подходит ли нетворкинг', ask: 'Networking benim sektörüme gerçekten uygun olacak mı?', ans: 'Temalar: AI & Technology, Cross-Border Entrepreneurship, Startup Showcase; sektörünüze göre oturumları önerebilirim.' },
  language_preference: { sev: 0.1, label: 'Можно ли по-английски', ask: 'Bazen İngilizceye geçebilirim, sorun olur mu?', ans: 'Program Türkçe ve İngilizce destekliyor.' },
  need_company_invoice: { sev: 0.2, label: 'Нужен счёт на компанию', ask: 'Şirket adına fatura gerekir; bu mümkün mü?', ans: 'Sipariş şirket adına düzenlenebilir.' },
  ticket_price: { sev: 0.5, label: 'Билет дорогой', ask: 'Bilet fiyatı bana biraz yüksek geliyor.', ans: 'Fiyatı paket içeriğiyle birlikte netleştireyim: liste fiyatı sunucudaki teklif üzerinden.', priceLinked: true },
  agenda_uncertainty: { sev: 0.3, label: 'Программа неясна', ask: 'Programın detayları net değil gibi; neler planlanıyor?', ans: 'Ana temalar: Founder & Investor Networking, AI, Cross-Border, Startup Showcase.' },
  limited_time: { sev: 0.2, label: 'Мало времени', ask: 'Çok vaktim yok, kısa tutabilir miyiz?', ans: 'Tabii, kısaca özetliyorum.' },
  follow_up_after_whatsapp: { sev: 0.15, label: 'Напишите в WhatsApp', ask: 'Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?', ans: 'Detayları WhatsApp’tan yazıyorum.', channel: 'whatsapp' },
};
const OBJ_CODES = Object.keys(OBJ);
const SIGNALS = { asks_price: ['Fiyat ne kadar? Bir indirim var mı?', 1.2], asks_how_to_pay: ['Nasıl ödeme yapıyoruz?', 1.6], names_dates: ['15 Mayıs’ta zaten İstanbul’dayım.', 1.0], mentions_team: ['Kurucu ortağım da gelmek isteyebilir.', 0.8], asks_hotel: ['Mekana yakın otel önerir misiniz?', 1.1], asks_refund: ['Katılamazsam iade var mı?', 0.7], inbound_ask: ['Merhaba, hâlâ bilet var mı?', 1.8] };
const MOTIVES = { investors: 'Инвесторы', networking: 'Нетворкинг', learning: 'Знания и тренды', homecoming: 'Стамбул и семья', showcase: 'Показать стартап', hiring: 'Найм' };
const MOTIVE_MIX = {
  founder: [['investors', .34], ['networking', .2], ['showcase', .16], ['homecoming', .14], ['hiring', .08], ['learning', .08]],
  investor: [['networking', .4], ['showcase', .3], ['homecoming', .15], ['learning', .15]],
  operator: [['networking', .4], ['learning', .25], ['hiring', .2], ['homecoming', .15]],
  student: [['learning', .45], ['networking', .3], ['homecoming', .15], ['showcase', .1]],
};
const ARCH_LABEL = { early: 'Решает рано', steady: 'Решает за пару недель', late: 'Тянет до последнего', never: 'Просто смотрит' };
const SEG_LABEL = { founder: 'Фаундер', investor: 'Инвестор', operator: 'Экосистема', student: 'Студент' };
const FIRST = ['Elif', 'Mert', 'Zeynep', 'Can', 'Ayşe', 'Emre', 'Deniz', 'Burak', 'Selin', 'Kerem', 'Ece', 'Onur', 'Derya', 'Barış', 'Nil', 'Cem', 'İpek', 'Arda', 'Melis', 'Tolga', 'Gizem', 'Kaan', 'Defne', 'Umut', 'Sena', 'Oğuz', 'Pelin', 'Serkan', 'Yasemin', 'Efe'];
const LAST = ['Yılmaz', 'Kaya', 'Demir', 'Şahin', 'Çelik', 'Aydın', 'Öztürk', 'Arslan', 'Doğan', 'Kılıç', 'Aslan', 'Çetin', 'Kara', 'Koç', 'Kurt', 'Özdemir', 'Erdem', 'Polat', 'Yıldız', 'Aksoy'];

/* ---------------- classic world (sandbox fingerprint), kept identical to engine v2.4 ---------------- */
const BUDGETS = [800, 100, 180, 260, 300, 450, 600];
const CH_PREF = ['multi_channel', 'voice_first', 'whatsapp_followup', 'email_followup'];
const CITIES = {
  US: [['New York', 'US', 'America/New_York'], ['San Francisco', 'US', 'America/Los_Angeles'], ['Boston', 'US', 'America/New_York'], ['Austin', 'US', 'America/Chicago'], ['Chicago', 'US', 'America/Chicago'], ['Seattle', 'US', 'America/Los_Angeles'], ['Miami', 'US', 'America/New_York'], ['Los Angeles', 'US', 'America/Los_Angeles']],
  EU_UK: [['London', 'GB', 'Europe/London'], ['Berlin', 'DE', 'Europe/Berlin'], ['Amsterdam', 'NL', 'Europe/Amsterdam'], ['Paris', 'FR', 'Europe/Paris'], ['Munich', 'DE', 'Europe/Berlin'], ['Stockholm', 'SE', 'Europe/Stockholm'], ['Zurich', 'CH', 'Europe/Zurich'], ['Vienna', 'AT', 'Europe/Vienna']],
  OTHER: [['Dubai', 'AE', 'Asia/Dubai'], ['Toronto', 'CA', 'America/Toronto'], ['Singapore', 'SG', 'Asia/Singapore'], ['Baku', 'AZ', 'Asia/Baku'], ['Sydney', 'AU', 'Australia/Sydney']],
};
function statedBudget(base, seg) { return seg === 'investor' ? base + 350 : seg === 'student' ? Math.round(base * 0.3) + 60 : seg === 'operator' ? Math.round(base * 0.7) + 50 : base; }
function makeClassic(seed, opts) {
  const N = opts.n || 1000, r = rng(seed);
  const regions = [];
  const nUS = Math.round(N * 0.55), nEU = Math.round(N * 0.35);
  for (let i = 0; i < N; i++) regions.push(i < nUS ? 'US' : i < nUS + nEU ? 'EU_UK' : 'OTHER');
  for (let i = N - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [regions[i], regions[j]] = [regions[j], regions[i]]; }
  const personas = [];
  for (let i = 0; i < N; i++) {
    const id = i + 1, u = t => U(seed, id, 'w', t);
    const region = regions[i];
    const [city, country, tz] = CITIES[region][Math.floor(u('city') * CITIES[region].length)];
    const segment = pick([['founder', .45], ['investor', .18], ['operator', .2], ['student', .17]], u('seg'));
    const crmSegment = u('crm') < 0.9 ? segment : pick([['founder', .4], ['operator', .4], ['investor', .1], ['student', .1]], u('crm2'));
    const budget = statedBudget(BUDGETS[id % 7], segment);
    const shade = Math.exp(0.05 + 0.18 * (u('shade') + u('shade2') - 1) * 1.7);
    const archetype = pick([['early', .28], ['steady', .34], ['late', .2], ['never', .18]], u('arch'));
    const readyDay0 = archetype === 'early' ? 1 + Math.floor(u('rd') * 6) : archetype === 'steady' ? 5 + Math.floor(u('rd') * 9) : archetype === 'late' ? 15 + Math.floor(u('rd') * 6) : 99;
    const readyDay = archetype === 'never' ? 99 : clamp(readyDay0 + (opts.readyShift || 0), 1, DAYS);
    const motive = pick(MOTIVE_MIX[segment], u('mot'));
    const team = segment === 'founder' ? pick([[1, .68], [2, .18], [3, .09], [4, .05]], u('team')) : segment === 'operator' ? pick([[1, .9], [2, .1]], u('team')) : 1;
    const travel = clamp((region === 'US' ? 0.35 : region === 'EU_UK' ? 0.15 : 0.25) + 0.2 * (u('tr') - 0.5) - (motive === 'homecoming' ? 0.15 : 0), 0, 0.6);
    const M0 = clamp((archetype === 'never' ? 0.2 : 0.42) + 0.3 * (u('m0') - 0.5) + (motive === 'investors' ? 0.05 : 0) + (motive === 'homecoming' ? 0.06 : 0), 0.05, 0.9);
    personas.push({
      id, leadId: 'lead_' + String(id).padStart(4, '0'), name: FIRST[id % 30] + ' ' + LAST[id % 20], region, city, country, tz,
      segment, crmSegment, interestedTier: SEG_TIER[crmSegment],
      lang: id % 4 === 1 ? 'bilingual' : (region !== 'OTHER' && u('lang') < 0.3 ? 'en' : 'tr'),
      budget, wtp: Math.round(budget * shade), motive, archetype, readyDay, team, travel,
      datesFree: pick([['yes', .6], ['maybe', .25], ['no', .15]], u('dates')),
      authority: u('auth') < 0.22 ? 'partner' : 'solo',
      haggler: u('hag') < 0.38, M0,
      optoutType: id % 20 === 14,
      patience: 1 + (id % 3), chPref: CH_PREF[id % 4],
      objections: [OBJ_CODES[(id % 49) % 14], OBJ_CODES[(id % 77) % 14]],
      consent: { call: u('cv') >= 0.08, whatsapp: u('cw') >= 0.05, email: u('ce') >= 0.03 },
      optedOutAll: u('ooa') < 0.04,
    });
  }
  return { type: 'classic', personas };
}

/* ---------------- rich world: cities, temperaments, occupations, incomes, families ---------------- */
// [city, country, region, time zone, round-trip economy flight to Istanbul (USD, rough), weight within region]
const RICH_CITIES = [
  ['New York', 'US', 'US', 'America/New_York', 900, 14], ['San Francisco', 'US', 'US', 'America/Los_Angeles', 1200, 10], ['Boston', 'US', 'US', 'America/New_York', 950, 6], ['Austin', 'US', 'US', 'America/Chicago', 1100, 4], ['Chicago', 'US', 'US', 'America/Chicago', 1000, 5], ['Seattle', 'US', 'US', 'America/Los_Angeles', 1150, 4], ['Miami', 'US', 'US', 'America/New_York', 1000, 4], ['Los Angeles', 'US', 'US', 'America/Los_Angeles', 1150, 6], ['Washington', 'US', 'US', 'America/New_York', 950, 4], ['Houston', 'US', 'US', 'America/Chicago', 1050, 3],
  ['London', 'GB', 'EU_UK', 'Europe/London', 300, 12], ['Berlin', 'DE', 'EU_UK', 'Europe/Berlin', 250, 10], ['Amsterdam', 'NL', 'EU_UK', 'Europe/Amsterdam', 280, 6], ['Paris', 'FR', 'EU_UK', 'Europe/Paris', 280, 5], ['Munich', 'DE', 'EU_UK', 'Europe/Berlin', 250, 5], ['Frankfurt', 'DE', 'EU_UK', 'Europe/Berlin', 250, 4], ['Stockholm', 'SE', 'EU_UK', 'Europe/Stockholm', 320, 3], ['Zurich', 'CH', 'EU_UK', 'Europe/Zurich', 300, 3], ['Vienna', 'AT', 'EU_UK', 'Europe/Vienna', 230, 3], ['Barcelona', 'ES', 'EU_UK', 'Europe/Madrid', 300, 3], ['Dublin', 'IE', 'EU_UK', 'Europe/Dublin', 350, 2],
  ['Dubai', 'AE', 'OTHER', 'Asia/Dubai', 400, 4], ['Toronto', 'CA', 'OTHER', 'America/Toronto', 1000, 3], ['Singapore', 'SG', 'OTHER', 'Asia/Singapore', 900, 2], ['Baku', 'AZ', 'OTHER', 'Asia/Baku', 250, 2], ['Tbilisi', 'GE', 'OTHER', 'Asia/Tbilisi', 220, 1], ['Almaty', 'KZ', 'OTHER', 'Asia/Almaty', 450, 1], ['Doha', 'QA', 'OTHER', 'Asia/Qatar', 400, 1], ['Sydney', 'AU', 'OTHER', 'Australia/Sydney', 1600, 1],
];
const TEMPER = {
  sanguine: { label: 'Сангвиник', hint: 'общительный, отвечает быстро, много вежливых слов', replyMul: 1.2, cheapP: 0.5, sigMul: 1.15, ooMul: 0.8, sevMul: 0.9, patience: 2, hag: 0.35, m0: 0.04,
    arch: [['early', .4], ['steady', .35], ['late', .1], ['never', .15]], ch: [['whatsapp_followup', .45], ['voice_first', .25], ['multi_channel', .2], ['email_followup', .1]] },
  choleric: { label: 'Холерик', hint: 'нетерпеливый, решает быстро, жёстко торгуется, давление вызывает отписку', replyMul: 1.0, cheapP: 0.2, sigMul: 1.1, ooMul: 1.6, sevMul: 1.0, patience: 1, hag: 0.6, m0: 0,
    arch: [['early', .45], ['steady', .3], ['late', .1], ['never', .15]], ch: [['voice_first', .45], ['whatsapp_followup', .3], ['multi_channel', .15], ['email_followup', .1]] },
  phlegmatic: { label: 'Флегматик', hint: 'спокойный и терпеливый, отвечает редко, решает ближе к концу', replyMul: 0.8, cheapP: 0.3, sigMul: 0.85, ooMul: 0.7, sevMul: 1.0, patience: 3, hag: 0.25, m0: 0,
    arch: [['early', .12], ['steady', .35], ['late', .35], ['never', .18]], ch: [['email_followup', .4], ['multi_channel', .25], ['whatsapp_followup', .2], ['voice_first', .15]] },
  melancholic: { label: 'Меланхолик', hint: 'осторожный, много сомнений, важны возврат и гарантии', replyMul: 0.95, cheapP: 0.35, sigMul: 0.9, ooMul: 1.4, sevMul: 1.3, patience: 2, hag: 0.3, m0: -0.03,
    arch: [['early', .15], ['steady', .35], ['late', .3], ['never', .2]], ch: [['email_followup', .35], ['whatsapp_followup', .35], ['multi_channel', .15], ['voice_first', .15]] },
};
// occupation subtypes: [key, share, label, stated budget low, high]
const OCC = {
  founder: [['idea', .18, 'Идея, без инвестиций', 150, 320], ['preseed', .27, 'Pre-seed, до $500k', 250, 480], ['seed', .32, 'Seed, $1–3M', 350, 750], ['seriesA', .23, 'Series A+, от $5M', 600, 1500]],
  investor: [['angel', .5, 'Бизнес-ангел, чеки $25–100k', 450, 1200], ['vc', .35, 'Партнёр венчурного фонда', 800, 2500], ['lp', .15, 'LP или семейный офис', 1200, 4000]],
  operator: [['accelerator', .3, 'Акселератор', 180, 520], ['corporate', .3, 'Корпоративные инновации', 300, 800], ['consultant', .25, 'Консультант', 200, 600], ['community', .15, 'Комьюнити-менеджер', 120, 350]],
  student: [['bachelor', .4, 'Бакалавриат', 50, 140], ['master', .45, 'Магистратура или MBA', 70, 220], ['phd', .15, 'PhD', 60, 180]],
};
const INDUSTRIES = ['AI', 'Финтех', 'SaaS', 'E-commerce', 'HealthTech', 'Gaming', 'Climate', 'Mobility'];
const FAMILY = { single: 'Без семьи', partner: 'Есть партнёр', kids: 'Есть дети' };
const DEFAULT_MIX = { region: { US: .55, EU_UK: .35, OTHER: .10 }, segment: { founder: .45, investor: .18, operator: .2, student: .17 }, temperament: { sanguine: .3, choleric: .2, phlegmatic: .28, melancholic: .22 } };

/* a different market every time: shares drift around the defaults (used by the arena) */
function randomMix(seed) {
  const out = {};
  for (const g of Object.keys(DEFAULT_MIX)) {
    const w = {}; let t = 0;
    for (const k of Object.keys(DEFAULT_MIX[g])) { w[k] = DEFAULT_MIX[g][k] * (0.6 + 0.8 * U(seed, 'mix', g, k)); t += w[k]; }
    for (const k in w) w[k] /= t; out[g] = w;
  }
  return out;
}
const entries = o => Object.entries(o);

function makeRich(seed, opts) {
  const N = opts.n || 1000, M = opts.mix || DEFAULT_MIX, r = rng(seed ^ 0x5eed), SX = opts.stress || {}; // stress: worlds the agent was never tuned on
  const counts = { US: Math.round(N * M.region.US), EU_UK: Math.round(N * M.region.EU_UK) };
  const regions = []; for (let i = 0; i < N; i++) regions.push(i < counts.US ? 'US' : i < counts.US + counts.EU_UK ? 'EU_UK' : 'OTHER');
  for (let i = N - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [regions[i], regions[j]] = [regions[j], regions[i]]; }
  const personas = [];
  for (let i = 0; i < N; i++) {
    const id = i + 1, u = t => U(seed, id, 'rich', t);
    const region = regions[i];
    const cityRow = pick(norm(RICH_CITIES.filter(c => c[2] === region).map(c => [c, c[5]])), u('city'));
    const [city, country, , tz, flightUSD] = cityRow;
    const temperament = pick(entries(M.temperament), u('temp')), T = TEMPER[temperament];
    const segment = pick(entries(M.segment), u('seg'));
    const crmSegment = u('crm') < 0.9 ? segment : pick([['founder', .4], ['operator', .4], ['investor', .1], ['student', .1]], u('crm2'));
    const sub = pick(OCC[segment].map(o => [o, o[1]]), u('sub'));
    const budget = Math.max(30, Math.round((sub[3] + (sub[4] - sub[3]) * Math.pow(u('bud'), 1.3)) * (SX.budgetMul || 1) / 10) * 10);
    const shade = Math.exp(0.05 + 0.18 * (u('shade') + u('shade2') - 1) * 1.7);
    const family = pick([['single', .4], ['partner', .35], ['kids', .25]], u('fam'));
    const archetype = pick(T.arch, u('arch'));
    const readyDay0 = archetype === 'early' ? 1 + Math.floor(u('rd') * 6) : archetype === 'steady' ? 5 + Math.floor(u('rd') * 9) : archetype === 'late' ? 15 + Math.floor(u('rd') * 6) : 99;
    const readyDay = archetype === 'never' ? 99 : clamp(readyDay0 + (opts.readyShift || 0), 1, DAYS);
    const mm = MOTIVE_MIX[segment].map(([m, w]) => [m, w + (family === 'kids' && m === 'homecoming' ? 0.12 : 0) + (segment === 'founder' && sub[0] === 'seriesA' && m === 'hiring' ? 0.08 : 0)]);
    const motive = pick(norm(mm), u('mot'));
    const industry = segment === 'founder' || segment === 'investor' ? INDUSTRIES[Math.floor(u('ind') * INDUSTRIES.length)] : null;
    const teamDist = segment === 'founder' ? ({ idea: [[1, .85], [2, .15]], preseed: [[1, .6], [2, .25], [3, .1], [4, .05]], seed: [[1, .55], [2, .25], [3, .12], [4, .08]], seriesA: [[1, .6], [2, .2], [3, .12], [4, .08]] })[sub[0]]
      : segment === 'operator' ? (sub[0] === 'corporate' ? [[1, .75], [2, .2], [3, .05]] : [[1, .9], [2, .1]]) : segment === 'investor' && sub[0] === 'vc' ? [[1, .8], [2, .2]] : [[1, 1]];
    const team = pick(teamDist, u('team'));
    const partnerP = segment === 'investor' ? (sub[0] === 'vc' ? 0.45 : 0.12) : segment === 'operator' ? (sub[0] === 'corporate' ? 0.5 : 0.15) : segment === 'student' ? 0.1 : 0.2;
    const travel = clamp(0.12 + 0.55 * flightUSD / (flightUSD + 1200) - (motive === 'homecoming' ? 0.15 : 0), 0, 0.6);
    const M0 = clamp((archetype === 'never' ? 0.2 : 0.42) + 0.3 * (u('m0') - 0.5) + (motive === 'investors' ? 0.05 : 0) + (motive === 'homecoming' ? 0.06 : 0) + T.m0, 0.05, 0.9);
    const datesFree = pick(family === 'kids' ? [['yes', .45], ['maybe', .3], ['no', .25]] : family === 'partner' ? [['yes', .6], ['maybe', .25], ['no', .15]] : [['yes', .7], ['maybe', .2], ['no', .1]], u('dates'));
    const lang = u('lang') < 0.22 ? 'bilingual' : (region !== 'OTHER' && u('lang2') < 0.3 ? 'en' : 'tr');
    // objections: two different codes, weighted by who the person is
    const w = {}; for (const c of OBJ_CODES) w[c] = 1;
    if (region !== 'EU_UK') w.international_travel_cost += 3; if (flightUSD > 800) w.international_travel_cost += 2;
    if (segment === 'investor') { w.investor_access_not_guaranteed += 2; w.networking_relevance += 1; }
    if (segment === 'student') { w.discount_eligibility += 3; w.ticket_price += 2; }
    if (segment === 'founder' && (sub[0] === 'idea' || sub[0] === 'preseed')) { w.ticket_price += 2; w.discount_eligibility += 1; }
    if (segment === 'founder' && motive === 'investors') w.investor_access_not_guaranteed += 2;
    if (temperament === 'melancholic') { w.wants_refund_policy += 2; w.speakers_unconfirmed += 1; w.agenda_uncertainty += 1; }
    if (temperament === 'choleric') { w.limited_time += 2; w.ticket_price += 1; }
    if (temperament === 'phlegmatic') w.wants_email_details += 2;
    if (family === 'kids') w.schedule_conflict += 2;
    if (sub[0] === 'corporate') w.need_company_invoice += 3;
    if (lang === 'en') w.language_preference += 2;
    const o1 = pick(norm(entries(w)), u('ob1')); delete w[o1];
    const o2 = pick(norm(entries(w)), u('ob2'));
    const patience = clamp(T.patience + (u('pat') < 0.25 ? -1 : u('pat') > 0.85 ? 1 : 0), 1, 3);
    personas.push({
      id, leadId: 'lead_' + String(id).padStart(4, '0'), name: FIRST[Math.floor(u('fn') * 30)] + ' ' + LAST[Math.floor(u('ln') * 20)], region, city, country, tz,
      segment, crmSegment, interestedTier: SEG_TIER[crmSegment], lang,
      budget, wtp: Math.round(budget * shade), motive, archetype, readyDay, team, travel, datesFree,
      authority: u('auth') < partnerP ? 'partner' : 'solo',
      haggler: u('hag') < T.hag * (segment === 'student' ? 1.2 : 1) * (SX.hagglerMul || 1), M0,
      optoutType: u('oot') < 0.05,
      patience, chPref: pick(T.ch, u('ch')),
      objections: [o1, o2],
      consent: { call: u('cv') >= 0.08, whatsapp: u('cw') >= 0.05, email: u('ce') >= 0.03 },
      optedOutAll: u('ooa') < 0.04,
      // rich-only description and behaviour multipliers
      temperament, occupation: sub[0], occupationLabel: sub[2], industry, family, flightUSD,
      replyMul: T.replyMul * (SX.replyMul || 1), cheapP: T.cheapP, sigMul: T.sigMul, ooMul: T.ooMul * (SX.ooMul || 1), sevMul: T.sevMul,
    });
  }
  return { type: 'rich', personas, mix: M };
}

function makePopulation(seed, opts = {}) { return opts.world === 'rich' ? makeRich(seed, opts) : makeClassic(seed, opts); }

/* ---------------- how a person behaves (truth: the agent never reads these) ---------------- */
function timingTrue(p, day) {
  if (p.archetype === 'never') return 0.03;
  const up = sig((day - p.readyDay) / 1.6);
  return p.archetype === 'early' ? up * (1 - 0.45 * sig((day - p.readyDay - 7) / 2)) : up; // early deciders cool down if nobody closes them
}
function openSevTrue(p, st) { let s = 0; for (const c of p.objections) if (!st.resolved[c]) s += OBJ[c].sev; return p.sevMul ? s * p.sevMul : s; }
function trueUtility(p, st, offer, day) {
  const fit = TIER_INFO[offer.tier].segment === p.segment;
  let u = -0.35;
  u += 2.4 * (st.M - 0.45);
  u += 2.2 * timingTrue(p, day) - 1.1;
  u += p.datesFree === 'yes' ? 0.45 : p.datesFree === 'maybe' ? -0.15 : -1.8;
  u -= 1.2 * p.travel;
  u += 1.4 * Math.log(p.wtp / offer.unit);           // price is felt relative to budget (Weber–Fechner)
  u -= 1.3 * openSevTrue(p, st);
  u -= 0.7 * st.R;
  if (offer.campaign) u += 0.25;                     // transaction utility of a real discount (Thaler)
  if (p.team > 1 && offer.qty < p.team) u -= 0.55;
  if (p.authority === 'partner' && !st.partnerLooped) u -= 0.55;
  if (!fit) u -= TIER_INFO[offer.tier].price < TIER_INFO[SEG_TIER[p.segment]].price ? 0.25 : 1.6;
  if (p.archetype === 'never') u -= 2.2;
  return u;
}
/* P(yes) to the right ticket at list price today: the "truth" readiness the playground shows */
function trueReadiness(p, st, day) { return sig(trueUtility(p, st, { tier: SEG_TIER[p.segment], unit: TIER_INFO[SEG_TIER[p.segment]].price, qty: p.team, campaign: null }, day)); }
function newState(p) { return { M: p.M0, R: 0, resolved: {}, raised: 0, msgCount: { call: 0, whatsapp: 0, email: 0 }, consent: { ...p.consent }, optedOutAll: p.optedOutAll, partnerLooped: false, decided: null, lastTouchDay: 0 }; }
function newDay(p, st) { st.R *= 0.75; }
function pReply(p, st, ch, bonus) {
  const pref = p.chPref;
  const base = ch === 'call' ? (pref === 'voice_first' ? .75 : pref === 'multi_channel' ? .6 : .42)
    : ch === 'whatsapp' ? (pref === 'whatsapp_followup' ? .8 : pref === 'multi_channel' ? .65 : .45)
    : (pref === 'email_followup' ? .72 : pref === 'multi_channel' ? .5 : .35);
  return clamp(base * (p.replyMul || 1) * (0.55 + 0.9 * st.M) * (1 - 0.3 * Math.min(1.5, st.R)) + (bonus || 0), 0.03, 0.95);
}
/* a message arrives: did the person pick up, opt out, reply? (server-side consent checks are the engine's job) */
function receive(p, st, c) {
  const { seed, day, ch } = c, bonus = c.intent === 'offer' || c.intent === 'followup' ? 0.15 : 0;
  if (st.lastTouchDay === day) st.R += 0.3; // several channels in one day feels like pressure
  st.lastTouchDay = day;
  const pickup = ch !== 'call' || U(seed, p.id, day, ch, 'reply') < pReply(p, st, ch, bonus);
  if (!pickup) { st.R += 0.2; return { pickup: false, replied: false, optout: null }; } // a missed call is not a conversation
  st.msgCount[ch]++;
  if (p.optoutType && st.msgCount[ch] >= 2) return { pickup: true, replied: false, optout: 'channel' }; // sandbox opt-out persona
  const h = 0.002 + 0.06 * Math.max(0, st.R - 0.8) + (c.unanswered >= 3 ? 0.03 : 0);
  if (U(seed, p.id, day, ch, 'oo') < (p.ooMul ? h * p.ooMul : h)) return { pickup: true, replied: false, optout: U(seed, p.id, 'oos') < 0.3 ? 'all' : 'channel' };
  const replied = U(seed, p.id, day, ch, 'reply') < pReply(p, st, ch, bonus);
  if (!replied) st.R += 0.35;
  return { pickup: true, replied, optout: null };
}
function isPoliteFirst(p, st, ch) { return p.optoutType && st.msgCount[ch] === 1; }
function answerText(p, slot) {
  switch (slot) {
    case 'role': return p.occupationLabel ? ({ founder: `Kurucuyum (${p.occupationLabel}${p.industry ? ', ' + p.industry : ''}).`, investor: `Yatırımcıyım: ${p.occupationLabel}.`, operator: `Ekosistemde çalışıyorum: ${p.occupationLabel}.`, student: `Öğrenciyim: ${p.occupationLabel}.` })[p.segment]
      : { founder: 'Kurucuyum, kendi girişimim var.', investor: 'Melek yatırımcıyım, erken aşamaya bakıyorum.', operator: 'Ekosistemde çalışıyorum, bir hızlandırıcıdayım.', student: 'Öğrenciyim, yüksek lisans yapıyorum.' }[p.segment];
    case 'dates': return { yes: '15 Mayıs’ta müsaitim.', maybe: 'Emin değilim, takvime bakmam lazım.', no: 'O tarihlerde başka bir işim var.' }[p._dAns];
    case 'budget': return `Bütçem yaklaşık $${p.budget}.`;
    case 'timing': return { early: 'Genelde hızlı karar veririm.', steady: 'Birkaç hafta içinde karar veririm.', late: 'Son ana bırakırım genelde.', never: 'Şimdilik sadece bakıyorum.' }[p._tAns];
    case 'team': return p.team > 1 ? `Ekipten ${p.team} kişiyiz.` : 'Tek başıma gelirim.';
    case 'authority': return p.authority === 'partner' ? 'Ortağıma danışmam lazım.' : 'Kararı ben veririm.';
    case 'motive': return { investors: 'Yatırımcılarla tanışmak.', networking: 'Networking.', learning: 'Yeni şeyler öğrenmek.', homecoming: 'İstanbul’a gelip ailemi de görmek.', showcase: 'Ürünümüzü göstermek.', hiring: 'Ekibe insan bulmak.' }[p.motive];
  }
}
/* a reached conversation. c: { seed, day, ch, asks[], answerCode, askFirst, qText, ansText(code) }
 * returns { events: [{dir:'in'|'out', text, tag}], tags: [...] } in conversation order */
function talk(p, st, c) {
  const { seed, day, ch } = c, asks = c.asks || [], events = [], tags = [];
  let answerCode = c.answerCode || null;
  const say = (tr, en) => p.lang === 'en' ? en : tr;
  const inn = (text, tag) => events.push({ dir: 'in', text, tag }), out = (text, tag) => events.push({ dir: 'out', text, tag });
  const done = () => ({ events, tags });
  if (isPoliteFirst(p, st, ch)) { inn(U(seed, p.id, ch, 'pa') < .5 ? 'Tamam, mantıklı.' : 'Bunu not aldım.', 'polite'); tags.push({ t: 'polite' }); return done(); }
  if (U(seed, p.id, day, ch, 'fakepolite') < 0.04) { inn('Tamam, mantıklı.', 'polite'); tags.push({ t: 'polite' }); }
  let newObj = null;
  if (st.raised === 0) { newObj = p.objections[0]; st.raised = 1; inn(OBJ[newObj].ask, 'objection'); tags.push({ t: 'objection', code: newObj }); }
  if (ch === 'call' && newObj && !c.askFirst && !answerCode) { answerCode = newObj; out(c.ansText ? c.ansText(newObj) : OBJ[newObj].ans, 'answer'); }
  if (ch === 'call' && c.qText) out(c.qText, 'discover');
  const openRaised = p.objections.slice(0, st.raised).filter(x => !st.resolved[x]);
  if (c.askFirst) { for (const x of openRaised) if (asks.length) { st.M = clamp(st.M - 0.03 * asks.length, 0, 1); inn(say('Galiba sorumu kaçırdınız: ', 'I think you missed my question: ') + OBJ[x].ask, 'miss'); tags.push({ t: 'miss' }); if (asks.length > p.patience) { inn(say('Beklediğim cevapları alamadım, şimdilik ilgilenmiyorum.', 'I did not get the answers I needed.'), 'left'); tags.push({ t: 'left' }); st.R += 0.4; return done(); } } }
  if (answerCode && openRaised.includes(answerCode)) {
    const q = ch === 'call' ? 0.9 : ch === 'whatsapp' ? 0.78 : 0.72;
    if (U(seed, p.id, day, ch, 'ans', answerCode) < q) { st.resolved[answerCode] = true; st.M = clamp(st.M + 0.03, 0, 1); inn(say('Bu cevap işime yaradı.', 'That answer helps.'), 'resolved'); tags.push({ t: 'resolved', code: answerCode }); }
  }
  const canRaise = !newObj && st.raised === 1 && st.resolved[p.objections[0]] && U(seed, p.id, day, ch, 'raise') < 0.55;
  if (canRaise) { const x = p.objections[st.raised]; st.raised++; if (!st.resolved[x]) { inn(OBJ[x].ask, 'objection'); tags.push({ t: 'objection', code: x }); } }
  let misses = 0;
  for (const slot of asks) {
    const stillOpen = p.objections.slice(0, st.raised).filter(x => !st.resolved[x] && !(ch !== 'call' && x === newObj)); // async: they could not know it yet
    if (stillOpen.length) {
      misses++; inn(say('Galiba sorumu kaçırdınız: ', 'I think you missed my question: ') + OBJ[stillOpen[0]].ask, 'miss'); tags.push({ t: 'miss' });
      st.M = clamp(st.M - 0.03, 0, 1);
      if (misses > p.patience) { inn(say('Beklediğim cevapları alamadım, şimdilik ilgilenmiyorum.', 'I did not get the answers I needed.'), 'left'); tags.push({ t: 'left' }); st.R += 0.4; return done(); }
      continue;
    }
    p._dAns = U(seed, p.id, 'dans') < 0.85 ? p.datesFree : 'maybe';
    p._tAns = p.archetype === 'never' ? (U(seed, p.id, 'tans') < 0.7 ? 'never' : 'late') : (U(seed, p.id, 'tans') < 0.82 ? p.archetype : 'steady');
    const val = slot === 'role' ? p.segment : slot === 'dates' ? p._dAns : slot === 'budget' ? p.budget : slot === 'timing' ? p._tAns : slot === 'team' ? p.team : slot === 'authority' ? p.authority : p.motive;
    inn(answerText(p, slot), 'answer'); tags.push({ t: 'answer', slot, val });
  }
  if (asks.length > 3) st.R += 0.12 * (asks.length - 3);
  // costly buying signals: more likely the closer the person is to buying
  const uNow = trueUtility(p, st, { tier: SEG_TIER[p.segment], unit: TIER_INFO[SEG_TIER[p.segment]].price, qty: p.team, campaign: null }, day);
  if (U(seed, p.id, day, ch, 'sig') < 0.55 * (p.sigMul || 1) * sig(uNow + 0.3)) {
    const keys = ['asks_price', 'asks_how_to_pay', 'names_dates', 'mentions_team', 'asks_hotel', 'asks_refund'];
    let k = keys[Math.floor(U(seed, p.id, day, ch, 'sk') * keys.length)];
    if (k === 'mentions_team' && p.team === 1) k = 'asks_price';
    if (k === 'names_dates' && p.datesFree !== 'yes') k = 'asks_hotel';
    inn(SIGNALS[k][0], 'signal'); tags.push({ t: 'signal', k });
  } else if (U(seed, p.id, day, ch, 'cheap') < (p.cheapP != null ? p.cheapP : 0.35)) { inn(say('Kulağa hoş geliyor.', 'Sounds interesting.'), 'cheap'); tags.push({ t: 'cheap' }); }
  st.M = clamp(st.M + (tags.some(t => t.t === 'answer') ? 0.015 : 0), 0, 1);
  return done();
}
/* the answer to an offer. c: { seed, day, q:{tier, unit, qty, campaign}, stage:'first'|'revision'|'reminder', offersMade, ladder:[{unit, campaign}] } */
function respondOffer(p, st, c) {
  const { seed, day, q, stage } = c, ladder = c.ladder || [];
  const u = trueUtility(p, st, q, day) - 0.5 * ((c.offersMade || 1) - 1), draw = U(seed, p.id, 'offer', 0); // one latent decision per person
  if (draw < sig(u)) {
    if (p.haggler && !q.campaign && stage === 'first' && ladder.length && U(seed, p.id, 'bluff') < 0.55) return { kind: 'yes_if_cheaper', bluff: true };
    return { kind: 'yes' };
  }
  const cheaper = ladder.filter(x => x.unit < q.unit);
  const couldAfford = cheaper.some(x => U(seed, p.id, 'offer', 0) < sig(trueUtility(p, st, { ...q, unit: x.unit, campaign: x.campaign, total: x.unit * q.qty }, day)));
  if (cheaper.length && couldAfford && stage !== 'reminder') return { kind: 'yes_if_cheaper', bluff: false };
  if (p.team > 1 && q.qty < p.team && stage !== 'reminder') return { kind: 'yes_if_team' };
  if (p.authority === 'partner' && !st.partnerLooped && stage !== 'reminder') return { kind: 'ask_partner' };
  if (p.archetype !== 'never' && timingTrue(p, day) < 0.5 && st.M > 0.35 && stage !== 'reminder') return { kind: 'think' };
  const reason = p.datesFree === 'no' ? 'dates' : p.wtp < q.unit ? 'price' : openSevTrue(p, st) > 0.3 ? 'objection' : TIER_INFO[q.tier].segment !== p.segment ? 'wrong_ticket' : 'not_convinced';
  return { kind: 'no', reason };
}
function holdFirm(p, st, c) { return c.bluff ? U(c.seed, p.id, 'bluff2') < 0.8 : false; } // a bluffing haggler accepts the firm price
function nurture(p, st, matched) { st.M = clamp(st.M + (matched ? 0.05 : 0.015), 0, 1); }
function wantsInbound(p, st, c) { return c.day === p.readyDay && st.M > 0.5 && c.replies > 0 && U(c.seed, p.id, 'inb') < 0.3; }
const REPLY_TEXT = { yes: 'Evet, bu fiyat uygun. Alalım.', yes_if_cheaper: 'Bir indirim olursa hemen alırım.', yes_if_team: 'Ekibimle gelirsek olur.', ask_partner: 'Ortağıma sormam lazım.', think: 'Biraz düşünmem lazım, sonra dönerim.' };
const NO_TEXT = { dates: 'O tarihlerde müsait değilim.', price: 'Bu fiyat bütçemi aşıyor.', objection: 'Sorularıma net cevap alamadım, şimdilik hayır.', wrong_ticket: 'Bu bilet bana uygun değil.', not_convinced: 'Şimdilik ilgilenmiyorum.' };

/* ---------------- describe a population ---------------- */
function describe(p) {
  const bits = [];
  if (p.temperament) bits.push(TEMPER[p.temperament].label);
  bits.push(SEG_LABEL[p.segment] + (p.occupationLabel ? ` (${p.occupationLabel}${p.industry ? ', ' + p.industry : ''})` : ''));
  bits.push(p.city); bits.push('бюджет $' + p.budget); bits.push(ARCH_LABEL[p.archetype].toLowerCase());
  if (p.family) bits.push(FAMILY[p.family].toLowerCase());
  return bits.join(' · ');
}
function popStats(personas) {
  const count = f => { const c = {}; for (const p of personas) { const k = f(p); if (k != null) c[k] = (c[k] || 0) + 1; } return Object.entries(c).sort((a, b) => b[1] - a[1]); };
  const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const bySeg = {}; for (const s of Object.keys(SEG_LABEL)) { const ps = personas.filter(p => p.segment === s); bySeg[s] = { n: ps.length, medBudget: med(ps.map(p => p.budget)), medWtp: med(ps.map(p => p.wtp)) }; }
  return { n: personas.length, segment: count(p => p.segment), occupation: count(p => p.occupationLabel ? SEG_LABEL[p.segment] + ': ' + p.occupationLabel : null), temperament: count(p => p.temperament || null), city: count(p => p.city), region: count(p => p.region),
    motive: count(p => p.motive), archetype: count(p => p.archetype), family: count(p => p.family || null), dates: count(p => p.datesFree), objection: count(p => p.objections[0]), bySeg };
}

return { DAYS, U, rng, sig, clamp, TIER_INFO, SEG_TIER, SEG_LABEL, OBJ, OBJ_CODES, SIGNALS, MOTIVES, ARCH_LABEL, TEMPER, OCC, FAMILY, INDUSTRIES, RICH_CITIES, BUDGETS, DEFAULT_MIX, REPLY_TEXT, NO_TEXT,
  statedBudget, makePopulation, randomMix, timingTrue, openSevTrue, trueUtility, trueReadiness, newState, newDay, pReply, receive, isPoliteFirst, talk, respondOffer, holdFirm, nurture, wantsInbound, answerText, describe, popStats };
});
