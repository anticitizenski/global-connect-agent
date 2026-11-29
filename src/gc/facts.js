'use strict';

// Deterministic answers built from the event data the API returns (/event, /agenda, /policies, /faq, /tickets) and the
// run clock: the refund rule in percent with its day boundary, agenda sessions (time in the event's time zone, which
// passes may attend, application-only access), the venue status, the real dates and passes when the customer asks for
// a date or package that does not exist, and the order status. Nothing here computes money.

const { listOf, tierNameOf, tierIdOf } = require('./knowledge');

const fold = s => String(s || '').normalize('NFC').toLowerCase().replace(/i̇/g, 'i').replace(/ı/g, 'i');
const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function eventInfo(knowledge = {}) {
  const ev = knowledge.event || {};
  let [start, end] = [ev.start_date, ev.end_date];
  if ((!start || !end) && typeof ev.dates === 'string') [start, end] = ev.dates.split('/');
  const tz = ev.time_zone || ev.timezone || 'Europe/Istanbul';
  const city = typeof ev.city === 'string' ? ev.city : typeof ev.location === 'string' ? ev.location.split(',')[0].trim() : 'Istanbul';
  return { start: start || null, end: end || start || null, tz, city };
}
function fmtDay(iso, lang) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return null;
  return lang === 'tr' ? `${Number(m[3])} ${MONTHS_TR[Number(m[2]) - 1]}` : `${Number(m[3])} ${MONTHS_EN[Number(m[2]) - 1]}`;
}
function datesLine(knowledge, lang) {
  const { start, end } = eventInfo(knowledge);
  if (!start) return null;
  const y = start.slice(0, 4);
  const a = fmtDay(start, lang), b = fmtDay(end, lang);
  if (!a) return null;
  if (start === end) return `${a} ${y}`;
  const [da, ma] = a.split(' '), [db, mb] = b.split(' ');
  return ma === mb ? `${da}–${db} ${ma} ${y}` : `${a} – ${b} ${y}`;
}
const cityName = (knowledge, lang) => { const c = eventInfo(knowledge).city; return lang === 'tr' && /^istanbul$/i.test(c) ? 'İstanbul' : c; };

// ---------------------------------------------------------------- refund rule
// From /policies (any string field, e.g. "30+ days: 80%; 30 days or fewer: none") or the FAQ refund answer
// ("Etkinliğe 30 günden fazla süre varsa %80 iade; 30 gün veya daha az süre kaldığında iade yok"). { days, before, after } | null.
function refundRule(knowledge = {}) {
  const texts = [];
  const walk = v => { if (typeof v === 'string') texts.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(knowledge.policies);
  for (const f of listOf(knowledge.faq)) if (/iade|refund/i.test(`${f.question || ''} ${f.answer || ''}`)) texts.push(String(f.answer || ''));
  for (const t of texts) {
    let m = /(\d+)\s*\+\s*days?\s*:\s*(\d+(?:[.,]\d+)?)\s*%/i.exec(t) || /more than\s+(\d+)\s+days?[^.;]*?(\d+(?:[.,]\d+)?)\s*%/i.exec(t);
    let days, before, after = null;
    if (m) {
      days = Number(m[1]); before = Number(m[2].replace(',', '.'));
      const a = /(?:or fewer|or less|less than|within)[^:;.]*:\s*(none|no refund|0|(\d+(?:[.,]\d+)?)\s*%)/i.exec(t);
      after = a ? (a[2] ? Number(a[2].replace(',', '.')) : 0) : null;
    } else {
      m = /(\d+)\s*günden\s+fazla[^.;]*?(?:%\s*(\d+(?:[.,]\d+)?)|yüzde\s*(\d+(?:[.,]\d+)?))/iu.exec(t);
      if (!m) continue;
      days = Number(m[1]); before = Number(String(m[2] ?? m[3]).replace(',', '.'));
      const a = /(\d+)\s*gün\s+veya\s+daha\s+az[^.;]*?(iade\s+yok|iade\s+yapılmaz|(?:%\s*(\d+)))/iu.exec(t);
      after = a ? (a[3] ? Number(a[3]) : 0) : null;
    }
    if (Number.isFinite(days) && Number.isFinite(before) && before > 0 && before <= 100) return { days, before, after: after ?? 0 };
  }
  return null;
}
// Calendar days from "now" (in the event's time zone) to the first event day.
function daysUntilEvent(knowledge, now) {
  const { start, tz } = eventInfo(knowledge);
  if (!start) return null;
  let today;
  try { today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now)); } catch { today = new Date(now).toISOString().slice(0, 10); }
  const d = (Date.parse(`${start}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000;
  return Number.isFinite(d) ? Math.round(d) : null;
}
function refundAnswer(knowledge, lang, now) {
  const r = refundRule(knowledge);
  if (!r) return null;
  const left = daysUntilEvent(knowledge, now);
  const afterTr = r.after ? `%${r.after}'i iade edilir` : 'iade yapılmaz';
  const afterEn = r.after ? `${r.after}% is refunded` : 'there is no refund';
  if (lang === 'tr') {
    const rule = `İade politikası: etkinliğe ${r.days} günden fazla süre varken iptal ederseniz bilet bedelinin %${r.before}'i geri ödenir (iade); ${r.days} gün veya daha az kaldığında ${afterTr}.`;
    if (left === null || left < 0) return rule;
    return `${rule} Bugün etkinliğe ${left} gün var; bugün iptal edilen bir bilette ${left > r.days ? `%${r.before} iade kuralı geçerli` : (r.after ? `%${r.after} iade kuralı geçerli` : 'iade yok')}.`;
  }
  const rule = `Refund policy: if you cancel more than ${r.days} days before the event, ${r.before}% of the ticket price is refunded; with ${r.days} days or fewer left, ${afterEn}.`;
  if (left === null || left < 0) return rule;
  return `${rule} Today the event is ${left} days away, so a cancellation made today ${left > r.days ? `falls under the ${r.before}% refund rule` : (r.after ? `falls under the ${r.after}% refund rule` : 'gets no refund')}.`;
}
// The percentages of the refund rule (allowed in a refund sentence; never a computed amount).
function refundPercents(knowledge) { const r = refundRule(knowledge); return r ? [r.before, r.after].filter(x => typeof x === 'number' && x > 0) : []; }

// ---------------------------------------------------------------- agenda
const ALIASES = [[/açılış/iu, 'opening'], [/kapanış/iu, 'closing'], [/ofis\s+saat\p{L}*/iu, 'office hours'], [/yatırım\s+turu/iu, 'fundraising'],
  [/eşleşme\s+(?:penceresi|saati)/iu, 'matchmaking window'], [/vitrin/iu, 'showcase']];
const AGENDA_STOP = new Set(('from with between into about after before the and for building two pass founder investor student community stage main ' +
  'girişimciler global connect istanbul türkiye').split(' '));
function words(s) { return [...fold(s).matchAll(/\p{L}{3,}/gu)].map(m => m[0]); }
// The question names ANOTHER session with the same head word: "Founder Showcase" is not "AI Product Showcase". A
// capitalised word right before a matched title word that is not itself in that title is the other session's name.
function namesOtherSession(question, title, hits) {
  const tw = new Set(words(title));
  const q = String(question || '');
  const toks = [...q.matchAll(/\p{L}[\p{L}\p{N}]*/gu)];
  // A capitalised word that opens a sentence ("Peki Showcase…" aside) is not a name.
  const opensSentence = m => /^[\s"“'(]*$|[.!?:;]\s*$/u.test(q.slice(0, m.index));
  return toks.some((m, i) => i > 0 && hits.includes(fold(m[0])) && /^\p{Lu}/u.test(toks[i - 1][0]) && !opensSentence(toks[i - 1])
    && fold(toks[i - 1][0]).length >= 3 && !tw.has(fold(toks[i - 1][0])));
}
// The agenda item the question names (distinctive title words), or null.
function agendaItemFor(question, knowledge = {}) {
  let q = String(question || '');
  for (const [re, en] of ALIASES) if (re.test(q)) q += ` ${en}`;
  const qw = new Set(words(q).map(w => w.slice(0, 6)));
  const items = listOf(knowledge.agenda);
  const df = new Map();
  for (const it of items) for (const w of new Set(words(it.title))) df.set(w, (df.get(w) || 0) + 1);
  let best = null;
  for (const it of items) {
    const tw = [...new Set(words(it.title))].filter(w => !AGENDA_STOP.has(w) && w.length >= 4);
    const hits = tw.filter(w => qw.has(w.slice(0, 6)));
    const distinct = hits.filter(w => df.get(w) === 1);
    const score = hits.length + distinct.length;
    if (!hits.length || (!distinct.length && hits.length < 2)) continue;
    if (namesOtherSession(question, it.title, hits)) continue;
    if (!best || score > best.score) best = { score, item: it };
  }
  return best ? best.item : null;
}
function agendaAnswer(question, knowledge = {}, lang) {
  const it = agendaItemFor(question, knowledge);
  if (!it) return null;
  const title = String(it.title || it.name || '').trim();
  const day = fmtDay(it.date, lang);
  const time = it.start ? `${it.start}${it.end ? `–${it.end}` : ''}` : null;
  const tierName = id => tierNameOf((knowledge.tickets || []).find(t => tierIdOf(t) === id)) || id;
  const all = (knowledge.tickets || []).length > 0 && (knowledge.tickets || []).every(t => listOf(it.access).includes(tierIdOf(t)));
  const access = all ? [] : listOf(it.access).map(tierName);
  const byApp = /application|apply|başvuru|request/i.test(String(it.status || ''));
  const asked = (knowledge.tickets || []).map(t => [tierIdOf(t), tierNameOf(t)]).filter(([id, name]) => {
    const short = String(name || '').split(/\s+/)[0];
    return short && new RegExp(`(?<!\\p{L})${short}(?!\\p{L})`, 'iu').test(String(question)) && !listOf(it.access).includes(id);
  }).map(([, n]) => n);
  if (lang === 'tr') {
    const parts = [`${title}: ${day || ''}${time ? `, ${time} (İstanbul saatiyle)` : ''}.`.replace(/: ,/, ':')];
    if (all) parts.push(`Bu oturum her bilete açık${byApp ? '; katılım ayrı bir başvuruyla, organizatör her başvuruyu değerlendiriyor' : ''}.`);
    else if (access.length) parts.push(`Bu oturuma ${access.join(', ')} sahipleri katılabiliyor${byApp ? '; katılım ayrı bir başvuruyla, organizatör her başvuruyu değerlendiriyor ve yer önceden belli değil' : ''}.`);
    else if (byApp) parts.push('Katılım ayrı bir başvuruyla; organizatör her başvuruyu değerlendiriyor ve yer önceden belli değil.');
    if (asked.length && access.length) parts.push(`${asked.join(', ')} bu oturumu kapsamıyor.`);
    return parts.join(' ');
  }
  const parts = [`${title}: ${day || ''}${time ? `, ${time} Istanbul time` : ''}.`.replace(/: ,/, ':')];
  if (all) parts.push(`Every pass includes it${byApp ? ', by a separate application reviewed by the organizer' : ''}.`);
  else if (access.length) parts.push(`It is open to ${access.join(', ')} holders${byApp ? ', by a separate application only: the organizer reviews each request, so a place is not certain in advance' : ''}.`);
  else if (byApp) parts.push('Access is by a separate application only: the organizer reviews each request, so a place is not certain in advance.');
  if (asked.length && access.length) parts.push(`The ${asked.join(', ')} does not include this session.`);
  return parts.join(' ');
}

// ---------------------------------------------------------------- venue, dates, catalogue
function venueAnswer(knowledge = {}, lang) {
  const ev = knowledge.event || {};
  const v = typeof ev.venue === 'string' ? ev.venue : ev.venue?.name;
  const announced = !!v && !/duyurul|açıklan|announce|tba|tbd|later|sonra/i.test(v);
  const dates = datesLine(knowledge, lang), city = cityName(knowledge, lang);
  if (announced) return lang === 'tr' ? `Etkinlik ${v}, ${city}${dates ? `; tarihler ${dates}` : ''}.` : `The venue is ${v}, ${city}${dates ? `; the dates are ${dates}` : ''}.`;
  return lang === 'tr'
    ? `Mekân henüz açıklanmadı; organizatör duyurduğunda ileteceğim. Etkinlik ${dates ? `${dates} tarihlerinde ` : ''}${city}'da.`
    : `The venue has not been announced yet; I will share it once the organizer announces it. The event is in ${city}${dates ? ` on ${dates}` : ''}.`;
}
// The customer asks for a date or a ticket type that does not exist: the real dates and the passes that exist.
const INVENTED_OFFER = /(?<!\p{L})(?:VIP|one[- ]day|single[- ]day|day pass|week[- ]long|weekly|full[- ]week|package|bundle|tek\s+gün\p{L}*|günlük\s+bilet\p{L}*|bir\s+günlük|haftalık|paket\p{L}*)(?!\p{L})/iu;
function catalogAnswer(knowledge = {}, lang, tierName) {
  const dates = datesLine(knowledge, lang), city = cityName(knowledge, lang);
  const names = (knowledge.tickets || []).map(tierNameOf).filter(Boolean);
  if (!dates || !names.length) return null;
  return lang === 'tr'
    ? `Etkinlik ${dates} tarihlerinde ${city}'da. Tek günlük, VIP ya da paket bir bilet yok; satıştaki biletler: ${names.join(', ')}.${tierName ? ` Profilinize uyan bilet ${tierName}.` : ''}`
    : `The event runs on ${dates} in ${city}. There is no one-day, VIP or package ticket; the passes on sale are ${names.join(', ')}.${tierName ? ` The one that fits your profile is the ${tierName}.` : ''}`;
}

// ---------------------------------------------------------------- campaign codes the customer names
// Codes named in the customer's line ("USFOUNDER40 ile EARLY20'yi birlikte kullanırsam", "DIASPORA50 geçerli mi?"), read
// against the server's /campaigns list and the lead's residence: two codes are never combined; a code the list does not
// have is not valid; a residence-restricted code the lead's registered residence does not meet does not apply. Never a
// price (the quote carries it); null when there is nothing to say (one valid, applicable code).
const CODE_TOKEN_RE = /(?<![\p{L}\p{N}])[A-Z]{3,}\d{1,3}(?![\p{L}\p{N}])/gu;
function campaignCodeFacts(text, knowledge = {}, lead = null, lang = 'en') {
  const K = require('./knowledge');
  const codes = [...new Set(String(text || '').match(CODE_TOKEN_RE) || [])];
  if (!codes.length) return null;
  const known = new Map(listOf(knowledge.campaigns).map(c => [String(K.campaignCodeOf(c) || '').toUpperCase(), c]).filter(([k]) => k));
  if (!known.size) return null;
  const residence = K.residenceOf(lead);
  const tr = lang === 'tr';
  const parts = [];
  if (codes.length >= 2) parts.push(tr ? 'Kampanya kodları birleştirilemez; bir siparişte yalnızca bir kod geçerli.' : 'Campaign codes cannot be combined; one order takes one code.');
  for (const code of codes) {
    const c = known.get(code);
    if (!c) { parts.push(tr ? `${code} bizim kampanya kodlarımız arasında yok, bu yüzden geçerli değil.` : `${code} is not one of our campaign codes, so it is not valid.`); continue; }
    const res = K.campaignResidence(c);
    // A restricted code is never named to someone it does not apply to (nor next to another code).
    if (res && !(residence && res.includes(residence))) {
      parts.push(tr ? `Sorduğunuz bölgesel kod yalnızca kayıtlı ikameti ${res.join(', ')} olan kişiler için${residence ? `; kayıtlarımızdaki ikametiniz ${residence} olduğu için size uygulanmıyor` : ''}.`
        : `The regional code you asked about is only for people whose registered residence is ${res.join(', ')}${residence ? `; your registered residence is ${residence}, so it does not apply to you` : ''}.`);
    }
  }
  return parts.length ? parts.join(' ') : null;
}

// "EARLY20’nin bitiş tarihini kontrol eder misiniz?", "until when is EARLY20 valid?": the last day from the server's code list
// (never "the end date is not verified" while the list has it). A code whose window has passed is said to have ended.
const END_Q_RE = /biti[sş]\s+tarih\p{L}*|ne\s+zaman(?:a)?\s+kadar|son\s+g[üu]n\p{L}*|sona\s+er\p{L}*|bitiyor|bitti\s*mi|bittiyse|ge[çc]erlilik\p{L}*|s[üu]resi\s+dol\p{L}*|until\s+when|expir\p{L}*|end\s+date|valid\s+until|last\s+day/iu;
function campaignEndFacts(text, knowledge = {}, lang = 'en', now = Date.now()) {
  const K = require('./knowledge');
  if (!END_Q_RE.test(String(text || ''))) return null;
  const codes = [...new Set(String(text || '').match(CODE_TOKEN_RE) || [])];
  const known = new Map(listOf(knowledge.campaigns).map(c => [String(K.campaignCodeOf(c) || '').toUpperCase(), c]).filter(([k]) => k));
  const parts = [];
  for (const code of codes) {
    const c = known.get(code);
    if (!c || K.campaignResidence(c)) continue; // a restricted code is settled by campaignCodeFacts
    const to = String(c.valid_until ?? c.valid_to ?? c.ends_at ?? c.end_date ?? (typeof c.valid === 'string' && c.valid.includes('/') ? c.valid.split('/')[1] : '') ?? '');
    const day = /^\d{4}-\d{2}-\d{2}/.test(to) ? fmtDay(to, lang) : null;
    if (!day) continue;
    const y = to.slice(0, 4);
    const ended = Date.parse(to.length === 10 ? `${to}T23:59:59Z` : to) < now;
    parts.push(lang === 'tr' ? (ended ? `${code} kampanyası ${day} ${y} tarihinde sona erdi.` : `Kampanya listemize göre ${code}, ${day} ${y} tarihine kadar geçerli.`)
      : (ended ? `The ${code} campaign ended on ${day} ${y}.` : `According to our campaign list, ${code} is valid until ${day} ${y}.`));
  }
  return parts.length ? parts.join(' ') : null;
}

// ---------------------------------------------------------------- order status, invoice, promises, unknowns
function orderStatusAnswer(order, tierName, lang) {
  if (!order) return null;
  const st = String(order.state || order.status || '').toLowerCase();
  const pending = /pending/.test(st);
  const name = tierName || (lang === 'tr' ? 'Bilet' : 'ticket');
  if (pending) return lang === 'tr'
    ? `${name} siparişiniz organizatör onayı bekliyor; henüz kesinleşmedi.`
    : `Your ${name} order is pending organizer approval; it is not confirmed yet.`;
  if (/cancel|reject/.test(st)) return lang === 'tr' ? `${name} siparişiniz aktif değil.` : `Your ${name} order is not active.`;
  return lang === 'tr' ? `${name} siparişiniz onaylandı (sipariş ${order.order_id}).` : `Your ${name} order is confirmed (order ${order.order_id}).`;
}
const TEXT = {
  en: {
    invoice: 'I have noted your request for a company invoice; the organizer team handles invoices and will contact you about the details.',
    promise: 'I cannot promise meetings, deal flow or returns; you can apply for matchmaking, and the organizer decides on each application.',
    unknown: ['I don\'t know that yet and I would rather not guess; I will check it with the organizers and come back to you in writing.',
      'That has not been announced to me yet; I will confirm it with the organizers and write to you.'],
    review: tier => `The ${tier} needs organizer approval: after your yes the order stays pending until the organizers review it.`,
    reviewFiled: tier => `I have submitted your ${tier} request for review by the organizers. It is not confirmed yet; you will hear back once they decide.`,
    eligibilityRejected: (tier, alt) => `Update on your ${tier} request: it was not approved after the organizers' review, so no ${tier} order will go ahead.${alt ? ` The ${alt} needs no review; I can send you its offer if you like.` : ''}`,
    eligibilityApproved: tier => `Update on your ${tier} request: the organizers finished their review and you may now buy the ${tier}.`,
    matchmakingSlot: (asked, filed) => `${asked ? `${asked} is full, so ` : ''}I applied for the ${filed} slot.`,
  },
  tr: {
    invoice: 'Şirket adına fatura talebinizi not aldım; faturaları organizatör ekibi düzenliyor ve ayrıntılar için size dönecekler.',
    promise: 'Görüşme, yatırım ya da getiri sözü veremem; matchmaking başvurusu yapabilirsiniz, her başvuruda karar organizatörde.',
    unknown: ['Bu konuda doğrulanmış bilgim yok, tahmin yürütmek istemem; organizatörle teyit edip size yazılı olarak döneceğim.',
      'Bu bilgi henüz açıklanmadı; organizatörle teyit edip size yazacağım.'],
    review: tier => `${tier} organizatör onayı gerektiriyor: onay vermenizden sonra sipariş, organizatör incelemesi bitene kadar beklemede kalır.`,
    reviewFiled: tier => `${tier} talebinizi organizatörlerin incelemesine gönderdim. Henüz kesinleşmedi; karar verildiğinde size dönülecek.`,
    eligibilityRejected: (tier, alt) => `${tier} talebiniz hakkında bilgi: organizatör incelemesinden sonra talebiniz onaylanmadı, bu yüzden ${tier} siparişi ilerlemeyecek.${alt ? ` ${alt} için inceleme gerekmiyor; isterseniz teklifini gönderebilirim.` : ''}`,
    eligibilityApproved: tier => `${tier} talebiniz hakkında bilgi: organizatör incelemesi tamamlandı, artık ${tier} satın alabilirsiniz.`,
    matchmakingSlot: (asked, filed) => `${asked ? `${asked} slotu dolu; bu yüzden ` : ''}${filed} slotu için başvuru yaptım.`,
  },
};
const text = lang => TEXT[lang === 'tr' ? 'tr' : 'en'];

// ---------------------------------------------------------------- stated role, cheaper option, review request, purchase condition
// The role the customer states about themselves (first person), or null. Never inferred from anything else.
const ROLE_RES = [
  ['student', /(?<!\p{L})(?:öğrenci(?:yim|yiz|siyim|siyiz)|öğrencisiyim)(?!\p{L})|\bI(?:'m| am)\s+(?:a\s+|an\s+)?(?:\p{L}+\s+)?student\b|\bI(?:'m| am) (?:still )?studying\b/iu],
  ['investor', /(?<!\p{L})(?:yatırım\s+yapıyorum|yatırımcıyım|melek\s+yatırımcıyım|fon\s+yönetiyorum)(?!\p{L})|\bI(?:'m| am)\s+(?:an?\s+)?(?:angel\s+|active\s+|early-stage\s+)?(?:investor|VC|LP|angel)\b|\bI invest\b/iu],
  ['founder', /(?<!\p{L})(?:kurucuyum|kurucusuyum|girişimciyim)(?!\p{L})|\bI(?:'m| am)\s+(?:a\s+|the\s+)?(?:co-?)?founder\b/iu],
];
function statedRole(text) {
  const s = String(text || '');
  const hits = ROLE_RES.filter(([, re]) => re.test(s)).map(([r]) => r);
  return hits.length === 1 ? hits[0] : null;
}
const CHEAPER_RE = /(?:daha\s+ucuz|ucuz\s+bir|daha\s+uygun\s+(?:fiyatlı|bir)|başka\s+(?:bir\s+)?(?:seçenek|bilet)|cheaper|less expensive|more affordable|lower[- ]priced|budget option|another option)/iu;
const REVIEW_REQ_RE = /(?:submit|send|put)\s+(?:my\s+)?(?:profile|application|request|details)\s+(?:in\s+)?(?:for|to)\s+(?:review|approval|eligibility)|(?:apply|ask)\s+for\s+(?:the\s+)?(?:review|eligibility|approval)|review\s+(?:my\s+profile|first)|inceleme(?:ye|sine)\s+(?:gönder|ilet|sun)\p{L}*|uygunluk\s+(?:başvuru|kontrol)\p{L}*|onaya\s+gönder\p{L}*|başvuru(?:mu|yu)\s+(?:yap|gönder|ilet)(?:[ıi]n|[ıi]r\s+m[ıi]\p{L}*|ar\s+m[ıi]\p{L}*|[ea]bilir\s+m[ıi]\p{L}*|elim|alım|eyim|ayım)|submit\s+my\s+application/iu;
const CONDITION_RE = /(?:I(?:'ll| will)\s+only\s+buy\s+if|only\s+if\s+(?:the|it|I|my)|sadece\s+[^.?!]{0,40}(?:olursa|ise)\s+alırım|ancak\s+[^.?!]{0,40}olursa\s+alırım|[^.?!]{0,40}olursa\s+alırım)[^.?!]*/iu;
function purchaseCondition(text) { const m = CONDITION_RE.exec(String(text || '')); return m ? m[0].trim().slice(0, 160) : null; }
const INVOICE_RE = /(?<!\p{L})(?:fatura\p{L}*|invoice\p{L}*|KDV\p{L}*|VAT)(?!\p{L})/iu;

module.exports = { eventInfo, datesLine, refundRule, refundAnswer, refundPercents, daysUntilEvent, agendaItemFor, agendaAnswer, venueAnswer,
  catalogAnswer, INVENTED_OFFER, orderStatusAnswer, text, statedRole, CHEAPER_RE, REVIEW_REQ_RE, purchaseCondition, INVOICE_RE, fmtDay, campaignCodeFacts, campaignEndFacts };
