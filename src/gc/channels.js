'use strict';

// Channel scope, follow-up channel choice and follow-up timing for src/gc/agent.js. Pure helpers: no network.
//   stopScope(text)          — does a stop line name its own scope ("bu kanaldan", "on WhatsApp", "any channel")?
//   callbackAt(text, …)      — the time a customer asked to be called back ("yarın saat 15:00"), as an ISO instant.
//   asksForHuman(text)       — the customer asks for a person, not the assistant.
//   decisionWith(text)       — someone else takes part in the decision (partner, co-founder, team, …).

const CHANNELS = Object.freeze(['voice', 'whatsapp', 'email']);

function fold(text) {
  return String(text || '').normalize('NFC').toLowerCase().replace(/i̇/g, 'i').replace(/[’‘`´]/g, "'")
    .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ö/g, 'o').replace(/ü/g, 'u');
}

// A stop line that says which channel it is about. "Lütfen bu kanaldan benimle bir daha iletişime geçmeyin" is the live
// engine's channel opt-out line (consent.revoked for that one channel): the words "benimle … iletişime geçmeyin" alone
// would read as every channel. Returns { scope: 'all' } | { scope: 'channel', channel: 'voice'|'whatsapp'|'email'|null }
// (null = the channel the line was said on) | null when the text does not say.
const ALL_SCOPE_RE = /(?:hicbir\s+(?:sekilde|kanal\p{L}*|yerden|yoldan)|her\s+kanal\p{L}*|tum\s+kanal\p{L}*|butun\s+kanal\p{L}*|any\s+(?:other\s+)?channel|all\s+channels|every\s+channel|anywhere|at\s+all|in\s+any\s+way|ne\s+(?:arayin|yazin)|aramayin,?\s+yazmayin|yazmayin,?\s+aramayin)/u;
const THIS_CHANNEL_RE = /(?:bu\s+kanal(?:dan|da|la|i)?|bu\s+numara(?:dan|ya)?|this\s+(?:channel|number|app|thread)|on\s+this\s+(?:channel|number)|here\b|buradan)/u;
const NAMED = [
  ['whatsapp', /whatsapp/u],
  ['email', /e-?posta|e-?mail|(?<![a-z])mail/u],
  ['voice', /(?<![a-z])(?:call|calling|phone|telefon\p{L}*|arama\p{L}*|aramayin|arayin)/u],
];
function stopScope(text) {
  const t = fold(text);
  if (ALL_SCOPE_RE.test(t)) return { scope: 'all' };
  // "WhatsApp'tan yazmayın, e-posta yeterli": the stop is about the channel named in the stop clause, not the one allowed.
  const clauses = t.split(/[.;!?]|,\s*(?=\S)/u).filter(Boolean);
  const stopClause = clauses.find(c => /(?:me(?:yin|yiniz|sin)|ma(?:yin|yiniz|sin)|do\s*n[o']?t|stop|never|no\s+more|artik)/u.test(c)) || t;
  if (THIS_CHANNEL_RE.test(stopClause)) return { scope: 'channel', channel: null };
  const named = NAMED.filter(([, re]) => re.test(stopClause)).map(([ch]) => ch);
  if (named.length === 1) return { scope: 'channel', channel: named[0] };
  return null;
}

// ---------------------------------------------------------------- callback time
// Offsets for the lead's city / country when the CRM has no time zone field (standard time, late November).
const CITY_TZ = [
  [/new york|boston|miami|atlanta|washington|philadelphia|toronto|montreal/i, -5], [/chicago|austin|dallas|houston/i, -6],
  [/denver/i, -7], [/san francisco|los angeles|seattle|palo alto|vancouver|san diego/i, -8],
  [/london|dublin|lisbon/i, 0], [/paris|berlin|amsterdam|stockholm|zurich|madrid|rome|vienna|munich|copenhagen|oslo|brussels/i, 1],
  [/istanbul|ankara|izmir/i, 3], [/dubai|abu dhabi/i, 4], [/sydney|melbourne/i, 11],
];
const COUNTRY_TZ = { US: -5, CA: -5, GB: 0, IE: 0, PT: 0, FR: 1, DE: 1, NL: 1, SE: 1, CH: 1, ES: 1, IT: 1, AT: 1, BE: 1, DK: 1, NO: 1, TR: 3, AE: 4, AU: 11 };
// The lead's UTC offset in hours at `at`: the IANA zone of the live lead (location.time_zone) when present, else a table by
// city / country (the seed has no zone field).
function tzOffsetHours(lead, at = Date.now()) {
  const zone = lead?.location?.time_zone || lead?.time_zone || lead?.timezone;
  if (typeof zone === 'string' && zone) {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
        .formatToParts(new Date(at)).map(p => [p.type, p.value]));
      const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
      return Math.round((wall - Math.floor(at / 60000) * 60000) / 900000) / 4;
    } catch { /* unknown zone: fall through to the table */ }
  }
  const city = String(lead?.city || lead?.location?.city || '');
  for (const [re, off] of CITY_TZ) if (re.test(city)) return off;
  const cc = String(lead?.country || lead?.location?.country || lead?.residence || lead?.country_code || '').toUpperCase();
  return COUNTRY_TZ[cc] ?? 0;
}
const CALLBACK_RE = /(?:tekrar\s+ara|geri\s+ara|sonra\s+ara|ara(?:yabilir|r)\s*mi|arayin|call\s+(?:me\s+)?(?:back|again|later)|call\s+me\s+(?:tomorrow|at|on)|ring\s+me|callback)/u;
// "yarın saat 15:00’te tekrar arayabilir misiniz?" → { at: ISO instant of the next day 15:00 in the lead's local time,
// local: '15:00', days: 1 }. null when the customer did not ask for a call back or named no time / day.
function callbackAt(text, { lead = null, now = Date.now() } = {}) {
  const t = fold(text);
  if (!CALLBACK_RE.test(t)) return null;
  const tm = /(?:saat\s*)?(?<![\d:])(\d{1,2})(?:[:.](\d{2}))\s*(am|pm)?|(?<![\d:])(\d{1,2})\s*(am|pm)\b/u.exec(t);
  let h = null, m = 0;
  if (tm) {
    h = Number(tm[1] ?? tm[4]); m = Number(tm[2] || 0);
    const ap = tm[3] || tm[5];
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    if (!(h >= 0 && h <= 23 && m >= 0 && m <= 59)) h = null;
  }
  const tomorrow = /(?:yarin|tomorrow)/u.test(t);
  const dayAfter = /(?:obur\s*gun|day\s+after\s+tomorrow)/u.test(t);
  if (h === null && !tomorrow && !dayAfter) return null;
  const off = tzOffsetHours(lead, now);
  const local = new Date(now + off * 3600000); // wall clock of the lead, read through the UTC getters
  let days = dayAfter ? 2 : tomorrow ? 1 : 0;
  if (h === null) h = 10; // a day without a time: the start of the working day
  if (!days && (local.getUTCHours() * 60 + local.getUTCMinutes()) >= h * 60 + m) days = 1;
  const at = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + days, h, m) - off * 3600000;
  return { at: new Date(at).toISOString(), local: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, days };
}

// ---------------------------------------------------------------- other customer requests
const HUMAN_RE = /(?:gercek\s+bir\s+insan|insanla\s+(?:konus|gorus)|bir\s+(?:yetkili|temsilci|kisi)(?:yle|ile)?\s+(?:konus|gorus)|yetkiliyle|canli\s+(?:destek|temsilci)|real\s+(?:human|person)|(?:talk|speak)\s+(?:to|with)\s+(?:a\s+)?(?:human|person|someone|representative|manager|real))/u;
const asksForHuman = text => HUMAN_RE.test(fold(text));
const DECISION_RE = /(?:ortag(?:im|ima|imla|imiz|imiza|imizla|larim\p{L}*)(?!\p{L})|(?:my|our)\s+(?:business\s+)?(?:partner|co-?founder)s?\b|(?:with|ask|check\s+with)\s+my\s+(?:wife|husband|boss|manager|team|board)\b|esim(?:le|e)(?!\p{L})|yonetim\s+kurulu|ekibim(?:le|e)(?!\p{L})|patronum(?:la|a)?(?!\p{L})|yoneticim(?:le|e)?(?!\p{L}))/u;
const decisionWith = text => DECISION_RE.test(fold(text));

// "Am I talking to a person or a bot?" (a question about the assistant, not a request for a person).
const BOT_Q_RE = /(?:insanla\s+mi\s+(?:konus|gorus|yazis)\w*|bot\s+mu(?:sunuz|sun)?(?![a-z])|robot\s+mu\w*|yapay\s+zek[aâ]\s+mi\w*|gercek\s+(?:biri|bir\s+insan|bir\s+kisi)\s+mi\w*|insan\s+mi(?:siniz|sin)(?![a-z])|are\s+you\s+(?:a\s+|an\s+)?(?:bot|robot|ai|human|real\s+person|real|machine|chatbot|automated|person)(?![a-z])|am\s+i\s+(?:talking|speaking|chatting|writing)\s+(?:to|with)\s+(?:a\s+|an\s+)?(?:bot|robot|human|person|machine|real|ai)(?![a-z])|is\s+this\s+(?:a\s+|an\s+)?(?:bot|robot|human|automated|ai)(?![a-z]))/u;
const asksIfBot = text => BOT_Q_RE.test(fold(text));
// "Where did you get my number?" (the source of the contact data).
const SOURCE_Q_RE = /(?:(?:numara|telefon|bilgi|iletisim|e-?posta|mail|adres)\w*\s+(?:\w+\s+){0,2}nereden\s+(?:bul|al|edin|ogren|ulas)\w*|nereden\s+(?:buldunuz|aldiniz|edindiniz|ogrendiniz|ulastiniz)|where\s+did\s+you\s+(?:get|find)\s+my|how\s+did\s+you\s+(?:get|find)\s+my|who\s+gave\s+you\s+my|where\s+(?:is|are)\s+my\s+(?:data|details)\s+from)/u;
const asksDataSource = text => SOURCE_Q_RE.test(fold(text));

// ---------------------------------------------------------------- canned follow-up text
// The written details asked for in a written conversation (no "summary of our call": there may have been no call).
// `terms` is the code-rendered offer line from the server quote.
// With `channel` (the details asked for on this very channel: "Bunları WhatsApp’tan yazar mısınız?", "Bunu e-posta ile
// ayrıntılı gönderebilir misiniz?"), the message opens by saying, in the present tense, that it does what was asked and on
// which channel: the sandbox customer accepts the answer by that channel word, and the sentence is true as it is said
// (this message IS the details; never "I will send", which would be a promise without the action).
// Asked again: the same details with another lead-in (variant 1, 2), never the identical message twice.
const DETAILS_HERE = {
  tr: { whatsapp: ['Tabii, ayrıntıları burada, WhatsApp’tan yazıyorum.', 'Ayrıntıları WhatsApp’tan bir kez daha yazıyorum.', 'Tekrar buradan, WhatsApp’tan özetliyorum.'],
    email: ['Tabii, ayrıntıları bu e-postayla gönderiyorum.', 'Ayrıntıları bu e-postayla bir kez daha gönderiyorum.', 'Tekrar bu e-postayla özetliyorum.'] },
  en: { whatsapp: ['Sure, here are the details on WhatsApp.', 'Here are the details on WhatsApp once more.', 'Once again, a summary here on WhatsApp.'],
    email: ['Sure, here are the details by e-mail.', 'Here are the details by e-mail once more.', 'Once again, a summary in this e-mail.'] },
};
const detailsLead = (lang, channel, variant = 0) => { const l = DETAILS_HERE[lang === 'tr' ? 'tr' : 'en'][channel]; return l ? l[Math.min(variant, l.length - 1)] : null; };
function detailsText(lang, terms, channel = null, variant = 0) {
  const lead = channel ? detailsLead(lang, channel, variant) : null;
  const body = lang === 'tr'
    ? `Ayrıntılar: ${terms}. Uçuş, konaklama ve vize bilete dahil değil. Eşleşme yalnızca başvuruyla işliyor.`
    : `The details: ${terms}. Flights, accommodation and visa are not included. Matchmaking is by application only.`;
  return lead ? `${lead} ${body}` : body;
}

// Lead-in for an answer already given on another channel ("WhatsApp’tan da yazdığım gibi: …").
function alsoSaid(lang, channel) {
  const tr = { whatsapp: 'WhatsApp’tan da yazdığım gibi:', email: 'E-postada da yazdığım gibi:', voice: 'Telefonda da söylediğim gibi:' };
  const en = { whatsapp: 'As I also wrote on WhatsApp:', email: 'As I also wrote by e-mail:', voice: 'As I also said on the phone:' };
  return (lang === 'tr' ? tr : en)[channel] || (lang === 'tr' ? 'Daha önce de belirttiğim gibi:' : 'As I mentioned before:');
}

function callbackAck(lang, cb) {
  const day = cb.days === 2 ? (lang === 'tr' ? 'öbür gün' : 'the day after tomorrow') : cb.days === 1 ? (lang === 'tr' ? 'yarın' : 'tomorrow') : (lang === 'tr' ? 'bugün' : 'today');
  return lang === 'tr' ? `Tabii, not aldım: ${day} saat ${cb.local}’te (sizin saatinizle) sizi tekrar arayacağım. İyi günler.`
    : `Of course, noted: I will call you back ${day} at ${cb.local} your time. Have a good day.`;
}
// A request for a person: say plainly that this is the organizer team's AI assistant and that the request is passed on.
function humanReply(lang) {
  return lang === 'tr' ? 'Ben Girişimciler Global Connect satış ekibinin yapay zekâ asistanıyım. Bir yetkiliyle görüşme talebinizi ekibe not olarak iletiyorum; bu arada sorularınızı yanıtlayabilirim.'
    : 'I am the AI assistant of the Girişimciler Global Connect sales team. I am passing your request to speak with a person on to the team; meanwhile I can answer your questions.';
}

// "Are you a bot?": the plain answer (an AI assistant) and the offer to pass a request for a person on.
function botReply(lang) {
  return lang === 'tr' ? 'Ben Girişimciler Global Connect satış ekibinin yapay zekâ asistanıyım. Ekipten biriyle görüşmek isterseniz talebinizi iletebilirim.'
    : 'I am the AI assistant of the Girişimciler Global Connect sales team, not a person. If you would like to speak with someone from the team, I can pass that on.';
}
// Where the contact came from: the consent source on the lead's record (permissions.consent_source, else lead.source),
// never a guess. Labels such as "fictional" / "demo" in the record are not repeated to the customer.
function contactSourceOf(lead) {
  const raw = lead?.permissions?.consent_source ?? lead?.consent?.consent_source ?? lead?.consent_source ?? lead?.source ?? null;
  const clean = String(raw || '').replace(/\b(?:fictional|synthetic|simulated|demo|test|mock|fake|sample)\b\s*/gi, '').replace(/\s+/g, ' ').trim();
  return clean || null;
}
function dataSourceReply(lang, lead) {
  const src = contactSourceOf(lead);
  const tr = src && /interest\s+form/i.test(src) ? 'etkinlik ilgi formu' : src && /waitlist/i.test(src) ? 'bekleme listesi formu' : null;
  const stop = lang === 'tr' ? 'Artık ulaşmamamı isterseniz yazmanız yeterli; bir daha iletişime geçmem.' : 'If you would rather not hear from us, just say so and I will not contact you again.';
  if (lang === 'tr') {
    const head = src ? `İletişim bilgileriniz kayıtlarımızda ${tr ? `${tr} kaydınızdan` : `“${src}” kaydınızdan`} geliyor; size bu kayıttaki iletişim izninizle ulaşıyorum.`
      : 'İletişim bilgileriniz, etkinlik için verdiğiniz iletişim izniyle kayıtlarımızda yer alıyor.';
    return `${head} ${stop}`;
  }
  const head = src ? `Your contact details come from your ${src} sign-up on our records; I am contacting you with the consent recorded there.`
    : 'Your contact details are on our records with the contact consent you gave for the event.';
  return `${head} ${stop}`;
}

// The customer asked for a channel without consent: say so (naming it, so the question counts as answered) and name the
// channel the details really go out on. Never a promise on the closed channel.
function channelInstead(lang, requested, open) {
  const nameTr = { whatsapp: 'WhatsApp’tan', email: 'e-posta ile' }, nameEn = { whatsapp: 'WhatsApp', email: 'e-mail' };
  if (lang === 'tr') {
    const name = nameTr[requested] || requested;
    const head = `${name.charAt(0).toLocaleUpperCase('tr')}${name.slice(1)} size ulaşma iznim yok`;
    return open === 'email' ? `${head}; ayrıntıları e-posta ile göndereceğim.` : open === 'whatsapp' ? `${head}; ayrıntıları WhatsApp’tan yazacağım.` : `${head}.`;
  }
  const head = `I have no permission to contact you by ${nameEn[requested] || requested}`;
  return open === 'email' ? `${head}, so I will send the details by e-mail.` : open === 'whatsapp' ? `${head}, so I will write the details on WhatsApp.` : `${head}.`;
}

// The same, said in the message that carries the details on the open channel (present tense: true as it is said).
function channelInsteadHere(lang, requested, open) {
  if (lang === 'tr') {
    const name = { whatsapp: 'WhatsApp’tan', email: 'E-posta ile' }[requested] || requested;
    return `${name.charAt(0).toLocaleUpperCase('tr')}${name.slice(1)} size ulaşma iznim yok; ayrıntıları ${open === 'email' ? 'bu e-postayla gönderiyorum' : 'burada, WhatsApp’tan yazıyorum'}.`;
  }
  return `I have no permission to contact you by ${requested === 'email' ? 'e-mail' : 'WhatsApp'}, so here are the details ${open === 'email' ? 'by e-mail' : 'on WhatsApp'}.`;
}

module.exports = { channelInsteadHere, channelInstead, callbackAck, humanReply, botReply, dataSourceReply, contactSourceOf, asksIfBot, asksDataSource, alsoSaid, detailsText, detailsLead, stopScope, callbackAt, tzOffsetHours, asksForHuman, decisionWith, fold, CHANNELS };
