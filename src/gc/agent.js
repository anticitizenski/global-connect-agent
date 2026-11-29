'use strict';

// Per-lead sales agent for the Global Connect sandbox. Deterministic skeleton; the model only writes language.
//   consent → channel → conversation (voice session or WhatsApp / e-mail) → quote → hold → approval → confirm
//   → CRM (PATCH lead + activities) → cross-channel follow-up.
// Every network write goes through src/gc/client.js. Every step is reported through onStep().

const { deriveIdempotencyKey } = require('./client');
const K = require('./knowledge');
const { guard: priceGuard } = require('../price-guard');
const { classifyIntent, detectOptOut } = require('../rules');
const G = require('./guard');
const F = require('./facts');
const B = require('./booking');
const CH = require('./channels');

const STAGES = Object.freeze(['new', 'contacted', 'interested', 'qualified', 'proposal_sent', 'not_interested', 'booked']);
const DISPOSITIONS = Object.freeze(['follow_up_requested', 'completed', 'not_interested', 'callback_requested']);
// Refusals and opt-outs said anywhere inside a longer sentence. The shared rules in ../rules match
// whole short phrases only; missing one of these would mean contacting someone who said stop.
// Deliberately broad: a false alarm costs one polite goodbye, a miss costs a consent violation.
// Matched on a folded text (lower case, dotted/dotless i → i, curly apostrophes → '), so "İLGİLENMİYORUM",
// "ULAŞMAYIN" and "don’t" are read the same as their plain spellings.
const STOP_ALL_RE = /(?:benimle\s+(?:bir\s+daha\s+)?(?:hicbir\s+(?:sekilde|kanaldan)\s+)?iletisime\s+gecmeyin|beni\s+(?:bir\s+daha\s+)?rahatsiz\s+etmeyin|hicbir\s+(?:sekilde|kanaldan)\s+(?:(?:bana|beni|benimle)\s+)?(?:ulasmayin|yazmayin|aramayin)|listeden\s+cikar|do\s*n[o']?t\s+contact\s+me|stop\s+contacting\s+me|never\s+contact\s+me|remove\s+me\s+from|unsubscribe|opt\s*-?\s*out|take\s+me\s+off|leave\s+me\s+alone|do\s*n[o']?t\s+(?:want|wish)\s+to\s+be\s+contacted|no\s+(?:further|more)\s+contact|(?:bana|bize|beni)\s+(?:bir\s+daha\s+|artik\s+)?ulasmayin|iletisimi\s+kes|liste(?:si|niz)(?:n)?den\s+cikar|numara(?:mi|yi)\s+silin)/u;
const STOP_CHANNEL_RE = /(?:(?:bir\s+daha\s+)?(?:arama|yazma|mesaj\s+atma|mesaj\s+gonderme|e-?posta\s+gonderme|e-?posta\s+atma|mail\s+atma|mail\s+gonderme)yin(?:iz)?|(?:bana|beni)\s+(?:bir\s+daha\s+|artik\s+)?(?:yazma|arama|mesaj\s+atma)(?=\s*(?:[.!,;]|$|artik|lutfen))|(?:aramayi|yazmayi|mesaj\s+atmayi|mesaj\s+gondermeyi)\s+(?:birakin|kesin)|do\s*n[o']?t\s+(?:call|message|text|e-?mail|whatsapp|phone|ring|write(?:\s+to)?)\s+me|(?:stop|quit)\s+(?:calling|messaging|texting|e-?mailing|writing)\b|no\s+more\s+(?:messages|calls|e-?mails|texts))/u;
const REFUSAL_RE = /(?:ilgilenmiyorum|ilgimi\s+cekmiyor|vazgec(?:tim|iyorum)|not\s+(?:really\s+)?interested|no\s+longer\s+interested|almak\s+istemiyorum)/u;
// Asking to continue on a channel ("WhatsApp’tan yazabilir misiniz?", "ayrıntıları e-posta ile gönderin", "can you send it by e-mail")
// is a request, never an opt-out — unless the same text is negative ("yazmayın", "göndermeyin", "do not").
// The engine's re-ask of an unanswered channel request counts as the request itself: "Detayları WhatsApp’tan gönderip
// göndermeyeceğinizi söylemediniz.", "you did not say whether you will send the details on WhatsApp".
const REQUEST_RE = /(?:yaz(?:ar|abilir)\s*mi(?:sin(?:iz)?)?|gonder(?:ir|ebilir)\s*mi(?:sin(?:iz)?)?|gonderirseniz|gonderebilirseniz|yazabilirseniz|iletebilirseniz|(?:can|could|would)\s+you\s+(?:please\s+)?(?:follow\s+up|get\s+back\s+to\s+me|continue|reach\s+(?:out\s+to\s+)?me)\s+(?:with\s+me\s+)?(?:on|by|via|over|through)|follow\s+up\s+(?:with\s+me\s+)?(?:on|by|via|over)\s+(?:whatsapp|e-?mail)|gonderebilirsiniz|yollayabilirsiniz|iletebilirsiniz|yazarsaniz|gonderin(?:iz)?(?![a-z])|yazin(?:iz)?(?![a-z])|iletir\s*misiniz|(?:can|could|would)\s+you\s+(?:please\s+)?(?:write|send|e-?mail|text|message)|please\s+(?:send|write|e-?mail)|send\s+(?:me\s+)?(?:the\s+)?(?:details|it|them|a\s+summary|everything)|(?:gonderip|yazip|iletip)\s+(?:gondermeyeceginizi|yazmayacaginizi|iletmeyeceginizi)|whether\s+(?:or\s+not\s+)?you\s+(?:will|would|can|could)\s+(?:send|write|e-?mail|text))/u;
function foldStop(text) {
  return String(text || '').normalize('NFC').toLowerCase().replace(/i̇/g, 'i').replace(/[’‘`´]/g, "'")
    .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ö/g, 'o').replace(/ü/g, 'u');
}
// Which channel a channel-level stop is about: "do not call me" → voice, "do not text me" → whatsapp, otherwise the current one.
function stopTarget(text, channel) {
  // The channel named in the STOP clause decides ("WhatsApp iş telefonumda açık. WhatsApp’tan artık yazmayın, onayı
  // e-postama gönderin" stops WhatsApp: the phone and the e-mail are named elsewhere). No stop clause: the whole text.
  const clauses = String(text || '').split(/(?<=[.!?;])\s+|,\s+/u);
  const stops = clauses.filter(c => hardStop(c) || detectOptOut(c));
  const t = foldStop(stops.length && stops.length < clauses.length ? stops.join(' ') : text);
  if (/(?<![a-z])(?:call|calling|arama|aramayin|telefon|phone)/.test(t)) return 'voice';
  if (/e-?posta|e-?mail|(?<![a-z])mail/.test(t)) return 'email';
  if (/whatsapp|(?<![a-z])(?:text|texting|message|messaging|mesaj|yazma)/.test(t)) return channel === 'email' ? 'email' : 'whatsapp';
  return channel;
}
// Does any stop clause name this channel (its own words, or "here / this channel")? "WhatsApp’tan yazmayın, aramayın da"
// written on WhatsApp stops WhatsApp too, whatever else it names.
function stopNamesChannel(text, channel) {
  const stops = String(text || '').split(/(?<=[.!?;])\s+|,\s+/u).filter(c => hardStop(c) || detectOptOut(c));
  const t = foldStop(stops.join(' '));
  if (/(?<![a-z])(?:buradan|burada|bu\s+kanal\w*|here|this\s+(?:channel|chat|thread))/.test(t)) return true;
  if (channel === 'whatsapp') return /whatsapp|(?<![a-z])(?:text|texting|message|messaging|mesaj|yazma)/.test(t);
  if (channel === 'email') return /e-?posta|e-?mail|(?<![a-z])mail|(?<![a-z])yazma/.test(t);
  return /(?<![a-z])(?:call|calling|arama|aramayin|telefon|phone)/.test(t);
}
// A message that is nothing but the opt-out word ("STOP", "Dur.", "Remove me"): the universal way to say it. Only as
// a whole line of its own: "Dur bir dakika, fiyat ne kadar?" and "Stop by our booth?" are not opt-outs.
const BARE_STOP_RE = /^[ \t]*(?:lutfen\s+|please\s+)?(?:stop|dur|durun|yeter|unsubscribe|remove\s+me|no\s+more(?:\s+(?:messages|calls|e-?mails))?|beni\s+(?:listeden\s+)?cikar(?:in)?)[ \t]*[.!]*[ \t]*$/mu;
function hardStop(text) {
  const t = foldStop(text);
  if (STOP_ALL_RE.test(t)) return 'stop_all';
  if (STOP_CHANNEL_RE.test(t) || BARE_STOP_RE.test(t)) return 'stop_channel';
  if (REFUSAL_RE.test(t)) return 'no';
  return null;
}
// The channel the customer asks us to continue on, or null.
// "Buradan yazışalım", "let's continue here": the conversation goes on on the channel it was written on.
const CONTINUE_HERE_RE = /(?<!\p{L})(?:buradan|burada|bu\s+kanaldan|here|on\s+this\s+channel)(?!\p{L})/iu;
function requestedChannel(text) {
  const t = foldStop(text);
  if (!REQUEST_RE.test(t) || hardStop(text)) return null;
  if (/e-?posta|e-?mail|(?<![a-z])mail|[a-z0-9._+-]@[a-z0-9-]+\.[a-z]/.test(t)) return 'email';
  if (/whatsapp/.test(t)) return 'whatsapp';
  return null;
}
// Channels the customer says are not needed ("Aramaya gerek yok", "e-postaya gerek yok", "no need to call"): a preference
// about future contact, not an opt-out and not a condition on anything else said in the same line.
function noNeedChannels(text) {
  const t = foldStop(text);
  const out = new Set();
  const NEED_TR = /(?<![a-z])(arama\w*|aranma\w*|telefon\w*|whatsapp\w*|mesaj\w*|e-?posta\w*|mail\w*)\s+(?:\w+\s+)?(?:gerek\s+(?:yok|kalmadi)|lazim\s+degil|gerekmiyor)/gu;
  const NEED_EN = /(?:no\s+need|(?:you\s+)?(?:don'?t|do\s+not)\s+(?:need|have)|there'?s\s+no\s+need)\s+to\s+(call|phone|ring|e-?mail|mail|text|message|whatsapp)/gu;
  const of = w => (/^(?:arama|aranma|telefon|call|phone|ring)/.test(w) ? 'voice' : /^(?:whatsapp|mesaj|text|message)/.test(w) ? 'whatsapp' : 'email');
  for (const m of t.matchAll(NEED_TR)) out.add(of(m[1]));
  for (const m of t.matchAll(NEED_EN)) out.add(of(m[1]));
  // "E-postayı kapattım", "e-posta bildirimlerini kapattım", "I turned off e-mail": the customer closed that channel on
  // their side. Nothing more goes there in this conversation (the server's consent stays the authority for opening one).
  const OFF_TR = /(?<![a-z])(whatsapp\w*|mesaj\w*|e-?posta\w*|mail\w*)\s+(?:\w+\s+)?(?:kapattim|kapattik|kapali|devre\s+disi\s+biraktim|iptal\s+ettim)/gu;
  const OFF_EN = /(?:turned|switched)\s+off\s+(?:my\s+|the\s+)?(e-?mails?|whatsapp|messages)|(e-?mails?|whatsapp)\s+(?:notifications?\s+)?(?:is\s+|are\s+)?(?:now\s+)?(?:turned\s+off|switched\s+off|disabled)/gu;
  for (const m of t.matchAll(OFF_TR)) out.add(of(m[1]));
  for (const m of t.matchAll(OFF_EN)) out.add(of(m[1] || m[2]));
  return [...out];
}
// The sandbox customer often opens a line by accepting the last answer and then says the next thing: "Anladım, bu beni
// rahatlattı. Yurt dışından…", "That answer helps. The travel cost worries me…", "That helps, but I cannot talk long…".
// The acceptance is not the question, and a topic word inside it ("iade koşulları netleşti", "garanti olmadığını…") must
// not choose the answer. Returns the line without its acceptance sentences; '' when the whole line is one.
const ACCEPT_SENT_RE = /isime\s+yaradi|net\s+(?:bir\s+)?(?:cevap|yanit)|netlesti|rahatlatti|guven\s+verdi|not\s+aldim|aciklayici|yardimci\s+oldu|bunu\s+duymak|faydali\s+oldu|yararli\s+oldu|iyi\s+oldu|net\s+(?:[a-z]+\s+)?ifade|that\s+(?:answer\s+)?helps|reassur|makes\s+sense|clear(?:\s+answer)?,?\s+thank|(?:that(?:'s|\s+is|\s+was)|this\s+is)\s+(?:a\s+)?(?:very\s+)?(?:clear|helpful)|good\s+to\s+know|\sicin\s+(?:cok\s+)?(?:tesekkur|sag\s*ol)|thanks?(?:\s+you)?\s+for\s+(?:the|that|being|sharing|explaining|clarifying)|^(?:i\s+see|okay|ok|understood|got\s+it|anladim|tamam|peki)(?:[\s,]+(?:thanks|thank\s+you|tesekkurler|tesekkur\s+ederim|sag\s*olun))?$/u;
const ADVERSATIVE_RE = /,?\s+(?:but|ama|fakat|ancak)\s+/iu;
function withoutAcceptance(text) {
  const parts = String(text || '').split(/(?<=[.!?…])\s+/u).map(s => s.trim()).filter(Boolean);
  const out = [];
  let leading = true;
  for (const s of parts) {
    if (leading) {
      const m = ADVERSATIVE_RE.exec(s);
      // "That helps, but I cannot talk long right now; could you…?": the part after "but" is the new point.
      if (m && !hardStop(s.slice(0, m.index)) && !B.declineIn(s.slice(0, m.index)) && ACCEPT_SENT_RE.test(foldStop(s.slice(0, m.index)).trim())) { out.push(s.slice(m.index + m[0].length)); leading = false; continue; }
      // A whole sentence of acceptance goes; a question, a stop or a refusal never does.
      if (!s.endsWith('?') && !K.isQuestion(s) && !hardStop(s) && !B.declineIn(s) && ACCEPT_SENT_RE.test(foldStop(s).replace(/[.!…]+$/u, '').trim())) continue;
    }
    leading = false;
    out.push(s);
  }
  return out.join(' ').trim();
}
// A pure closing line ("Teşekkürler, görüşürüz.", "Thanks, goodbye.") needs no answer on a written channel.
// A pure acknowledgement ("Çok teşekkürler!", "Tamam.", "👍", "Sağ olun") is not a question either: answering it only
// starts a ping-pong (R-06). Emoji-only lines count as acknowledgements.
const CLOSING_RE = /^(?:(?:(?:cok\s+|cok\s+cok\s+)?(?:tesekkur(?:ler|\s+ederim)?|sag\s*ol(?:un|unuz)?)|thanks?(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you(?:\s+(?:very|so)\s+much)?|many\s+thanks|tamam(?:dir)?|ok(?:ay)?|peki|anladim|super|harika|great|perfect|mukemmel|got\s+it|noted|goodbye|bye|gorusuruz|iyi\s+gunler|have\s+a\s+nice\s+day|take\s+care|(?:simdilik\s+)?bu\s+kadar|that'?s\s+all(?:\s+for\s+now)?|(?:benim\s+icin\s+)?bu\s+konu\s+tamam|(?:simdilik\s+|su\s+an(?:\s+icin)?\s+)?(?:baska\s+)?(?:bir\s+)?sorum\s+yok|talk\s+soon|speak\s+soon|(?:zaman\s+ayirip\s+)?bilgi\s+verdiginiz\s+icin(?:\s+(?:cok\s+)?(?:sag\s*ol(?:un|unuz)?|tesekkur(?:ler|\s+ederim)?))?|(?:kisa\s+)?(?:ozet|bilgi(?:ler)?|yanit|cevap)\s+icin(?:\s+de)?\s+(?:cok\s+)?(?:sag\s*ol(?:un|unuz)?|tesekkur(?:ler|\s+ederim)?)|(?:thanks|thank\s+you)\s+for\s+the\s+(?:summary|recap|details|information|info|answers?)|i\s+do(?:n't|\s+not)\s+have\s+any\s+(?:more|other|further)\s+questions(?:\s+for\s+now)?|(?:i\s+am|i'?m)\s+all\s+set(?:\s+on\s+this)?|i\s+have\s+no\s+(?:more|other|further)\s+questions(?:\s+for\s+now)?|no\s+(?:more|further)\s+questions(?:\s+for\s+now)?|(?:thank\s+you|thanks)\s+for\s+your\s+time|(?:zaman|vakit)\s+ayirdiginiz\s+icin(?:\s+(?:cok\s+)?(?:sag\s*ol(?:un|unuz)?|tesekkur(?:ler|\s+ederim)?))?|iyi\s+gunler\s+dilerim|(?:size|sana)\s+de\s+(?:iyi\s+(?:gunler|aksamlar|calismalar)|tesekkur(?:ler|\s+ederim)|kolay\s+gelsin)|iyi\s+(?:aksamlar|calismalar)|kolay\s+gelsin|hosca\s+kal(?:in)?|(?:and\s+)?(?:you\s+too|same\s+to\s+you)|see\s+you(?:\s+there|\s+in\s+istanbul)?)[\s,.!]*)+$/u;
const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu;
// An e-mail wraps its one line of content: "Merhaba,\n\nSağ olun, şimdilik başka sorum yok.\n\nAslı". The salutation
// and the signature are not content (live, 29.11: with them the closing line was not recognised and every "thanks" got
// an answer, 7 e-mails to one customer). Salutation: a greeting word, optionally a name, up to the first comma / line
// break. Signature: after an empty line, a last line of one to three capitalised words with no sentence punctuation.
const SALUTATION_RE = /^\s*(?:merhaba(?:lar)?|selam(?:lar)?|iyi\s+günler|hello|hi|hey|dear)(?:[ \t]+\p{Lu}[\p{L}'’.-]*){0,3}[ \t]*(?:[,!:]+[ \t]*|[ \t]*(?=\n))\n*/iu;
const SIGNATURE_RE = /\n[ \t]*\n\s*(?:(?:[Ss]aygılarımla|[Ss]elamlar|[Ss]evgiler|[Tt]eşekkürler|[Bb]est(?: [Rr]egards)?|[Kk]ind [Rr]egards|[Rr]egards|[Tt]hanks|[Cc]heers)[,.]?\s*\n\s*)?\p{Lu}[\p{L}'’-]*(?:[ \t]+\p{Lu}[\p{L}'’.-]*){0,2}\s*$/u;
const unwrapMail = text => {
  const raw = String(text || '');
  const body = raw.replace(SALUTATION_RE, '').replace(SIGNATURE_RE, '').trim();
  if (!body) return raw;
  // Never at the price of an opt-out or a refusal: if what was cut off reads as a stop or a no ("…\n\nStop",
  // "…\n\nLütfen Yazmayın"), nothing is cut. A stop found anywhere in the raw message is binding.
  if (hardStop(raw) !== hardStop(body) || B.declineIn(raw) !== B.declineIn(body)) return raw;
  return body;
};
const isClosingLine = text => {
  const t = foldStop(unwrapMail(text)).replace(EMOJI_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return EMOJI_RE.test(String(text || '')); // emoji only
  // "Merhaba, özet için sağ olun. Şimdilik başka sorum yok.": a greeting in front of a closing does not make it a question
  // (a greeting alone is not a closing).
  return CLOSING_RE.test(t.replace(/^(?:merhaba(?:lar)?|selam(?:lar)?|hello|hi|hey)[\s,.!]+(?=\S)/u, ''));
};

const REPEAT_REASON = 'repeats an earlier reply word for word';
// A question about what was agreed / discussed / offered earlier (answered by restating the open offer).
const RECALL_Q_RE = /(?:\bagree[ds]?\b|\bdiscuss(?:ed)?\b|\bdecided\b|which (?:one|ticket|pass|offer)|what (?:was|did) (?:we|you) (?:offer|quote|say)|anlaş(?:mış|tı)\p{L}*|konuş(?:muş|tu)\p{L}*|hangi(?:si|sinde)?\s*(?:bilet|teklif|pass)?\p{L}*\s+(?:anlaş|karar|konuş)|teklif(?:iniz)?\s+neydi)/iu;
const INTENTS = Object.freeze(['yes', 'yes_if', 'no', 'stop_channel', 'stop_all', 'later', 'question', 'objection', 'other']);
const MOVES = Object.freeze(['discover', 'answer', 'quote', 'ask_to_buy', 'follow_up', 'end']);
const ALTERNATIVES = Object.freeze({ pass_founder: ['pass_community'], pass_investor: ['pass_community'], pass_student: ['pass_community'], pass_community: [] });
const ACTIVE_ORDER_STATES = new Set(['confirmed_mock', 'confirmed', 'pending_approval', 'pending', 'paid', 'completed', 'booked']);

// Field order matters: intent before text measurably reduces wrong actions.
const TURN_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false,
  // Strict structured output (the OpenAI API and `codex exec --output-schema`) rejects a schema whose `required` does
  // not list EVERY key of `properties` (HTTP 400, every model call fails): an optional field is a required nullable one.
  required: ['customer_intent', 'customer_language', 'facts_learned', 'next_move', 'reply_text', 'disposition', 'customer_text_en'],
  properties: {
    customer_intent: { type: 'string', enum: INTENTS },
    customer_language: { type: 'string', enum: ['tr', 'en', 'mixed'] },
    facts_learned: {
      type: 'object', additionalProperties: false,
      required: ['budget_usd', 'goal', 'objection', 'wants_quantity', 'residence', 'wants_matchmaking', 'wants_email'],
      properties: {
        budget_usd: { type: ['number', 'null'] }, goal: { type: ['string', 'null'] }, objection: { type: ['string', 'null'] },
        wants_quantity: { type: ['integer', 'null'], minimum: 1, maximum: 10 }, residence: { type: ['string', 'null'] },
        wants_matchmaking: { type: ['boolean', 'null'] }, wants_email: { type: ['boolean', 'null'] },
      },
    },
    next_move: { type: 'string', enum: MOVES },
    reply_text: { type: 'string' },
    disposition: { type: ['string', 'null'], enum: [...DISPOSITIONS, null] },
    // Nullable: read by the Minion trace only, never by the agent.
    customer_text_en: { type: ['string', 'null'], description: "The customer's last line rendered in English (the line itself when it is already English); null when there is no customer line." },
  },
});
const TURN_SCHEMA_CORE = Object.freeze({ ...TURN_SCHEMA, required: Object.freeze(TURN_SCHEMA.required.filter(k => k !== 'customer_text_en')),
  properties: Object.freeze((({ customer_text_en, ...rest }) => rest)(TURN_SCHEMA.properties)) }); // eslint-disable-line no-unused-vars

// ---------------------------------------------------------------- language
const TR_WORDS = /(?<!\p{L})(?:ve|bir|bu|için|mi|mı|mu|mü|misiniz|musunuz|evet|hayır|teşekkür\p{L}*|merhaba|bilet\p{L}*|fiyat\p{L}*|ben|siz\p{L}*|nasıl|ne|çok|değil|var|yok|ama|tamam|lütfen|şimdi|etkinlik\p{L}*|görüşme\p{L}*|aslında|konuşalım|istiyorum|olur|neden|kaç|daha|gibi|sonra|bütçe\p{L}*|kurucu\p{L}*|yatırımcı\p{L}*)(?!\p{L})/giu;
const TR_MORPH = /(?<!\p{L})(?:m[ıiuü](?:y[ıi]m|y[ıi]z|s[ıi]n[ıi]z|s[uü]n[uü]z|d[ıi]r|yd[ıi])|saat\p{L}*|hangi|nerede|kaç\p{L}+|beni|bana|nedir|olur\s+mu)(?!\p{L})|\p{L}{2,}(?:[ae]bil(?:ir|ecek|iyor)\p{L}*|[ıiuü]yor(?:um|uz|sunuz|sun|lar|du\p{L}*)?|[ae]c[ae]ğ\p{L}*|[ae]c[ae]k(?:s[ıi]n[ıi]z|t[ıi]r|ler|m[ıi]s[ıi]n[ıi]z)?|m[ae]l[ıi]y\p{L}*|[ıi]rs[ıi]n[ıi]z|ers[ıi]n[ıi]z|l[ae]r(?:d[ae]n?|[ıi]n|[ıi]|[ıi]m[ıi]z|[ıi]n[ıi]z))(?!\p{L})|[A-Za-z]{2,}['’](?:[ae]|y[ae]|d[ae]n?|t[ae]n?|[ıiuü]n|n[ıiuü]n|[ıiuü]|y[ıiuü]|n[ae]|l[ae]r\p{L}*)(?!\p{L})/giu;
const EN_WORDS = /(?<!\p{L})(?:the|and|you|your|is|are|to|of|for|it|this|that|what|how|would|can|yes|no|thanks|thank|hello|hi|ticket|price|we|i|my|me|not|but|do|does|please|event|meeting|okay|ok|sure|want|like|with|about|have|will)(?!\p{L})/giu;
function languageScores(text) {
  const s = String(text || '').normalize('NFKC');
  const tr = (s.match(TR_WORDS) || []).length + (s.match(/[çğışöüÇĞİŞÖÜ]/g) || []).length * 0.5;
  const en = (s.match(EN_WORDS) || []).length;
  // Turkish morphology decides Turkish, whatever English nouns the sentence carries ("Founder Office Hours'a kesin girebilir miyim?").
  return { tr: tr + (s.match(TR_MORPH) || []).length, en };
}
// The language of ONE customer line, or null when the line carries no evidence (a number, "ok?" alone is still English).
// A line with only Turkish evidence is Turkish, only English evidence English. A code-switched line ("Okay, that makes
// sense. Peki tarihler kesin mi?") is read by its last sentence with evidence, the part the customer wants answered; a
// tie goes to Turkish when the line has Turkish morphology (English names inside a Turkish sentence stay Turkish).
function lineLanguage(text) {
  const core = t => { const s = String(t || '').normalize('NFKC'); return { tr: (s.match(TR_WORDS) || []).length + (s.match(TR_MORPH) || []).length, en: (s.match(EN_WORDS) || []).length, morph: (s.match(TR_MORPH) || []).length }; };
  const all = core(text);
  if (all.tr < 1 && all.en < 1) return null;
  if (all.en < 1) return 'tr';
  if (all.tr < 1) return 'en';
  const parts = String(text).split(/(?<=[.!?;])\s+/).map(core).filter(c => c.tr >= 1 || c.en >= 1);
  const last = parts[parts.length - 1] || all;
  if (last.tr !== last.en) return last.tr > last.en ? 'tr' : 'en';
  if (all.tr !== all.en) return all.tr > all.en ? 'tr' : 'en';
  return all.morph >= 1 ? 'tr' : null;
}
function detectLanguage(text) {
  const { tr, en } = languageScores(text);
  if (tr < 1 && en < 1) return 'unknown';
  if (tr >= 1.5 && en >= 1.5 && Math.min(tr, en) / Math.max(tr, en) > 0.4) return 'mixed';
  return tr > en ? 'tr' : en > tr ? 'en' : 'unknown';
}

// ---------------------------------------------------------------- text checks
const QUESTION_RE = /\?/g;
const PURCHASE_Q = [
  /\b(?:would you like to|do you want to|shall (?:we|i)|should (?:we|i)|ready to|want me to|can i)\b[^.?!]{0,40}\b(?:buy|book|purchase|proceed|go ahead|reserve|hold|secure|confirm|get (?:the|your|a) (?:ticket|pass))\b[^?]*\?/i,
  /(?:almak ister misiniz|devam etmek ister misiniz|alalım mı|devam edelim mi|alımına geçelim mi|ayırayım mı|rezerve edeyim mi|satın almak ister\p{L}*|onaylıyor musunuz|onaylar mısınız|tutayım mı)/iu,
];
const isPurchaseQuestion = text => PURCHASE_Q.some(re => re.test(String(text || '')));
// The Turkish conditional suffix on a verb ("gelirse", "gönderirseniz", "olmazsa", "çıktıysa", "olacaksa") is an "if";
// "-ınca/-ince" ("onayı gelince", "yer açılınca") is a "when": the purchase waits for it too.
const CONDITIONAL_RE = /(?:\bif\b|\bprovided\b|\bunless\b|\bonly if\b|as long as|\bbut\b|\beğer\b|\bşayet\b|\bama\b|\bancak\b|\bfakat\b|varsa|olursa|ise\b|şartıyla|koşuluyla|yeter\s+ki|(?<!\p{L})(?:şu|tek|bir)\s+(?:şart|koşul)(?:la|ım|um)?(?!\p{L})|(?<!\p{L})(?:şartım|koşulum)(?!\p{L})|\b(?:one|my|only|single)\s+condition\b|\bso long as\b|\?|\bwait\b|let me think|on condition|\bonce (?:you|my|the|i|we|it|they|he|she)\b|\bassuming\b|\bin case\b|\bdepend(?:s|ing)\b|\bpending\b|\bcontingent\b|\bsubject to\b|\bas soon as\b|\bafter (?:my|i|we|the)\b|(?:[dt][ıiuü]kt[ae]n)\s+sonra|hold on|\bdur\b|düşüneyim|bekleyin|\byok\b|\bactually no\b|\p{L}{2,}(?:[ıiuüae]r|m[ae]z|d[ıiuü]y|t[ıiuü]y|[ae]c[ae]k)s[ae](?:n[ıi]z|m|k|n|lar)?(?!\p{L})|\p{L}{2,}[ıiuü]nc[ae](?!\p{L}))/iu;
// A condition announced in so many words is one whatever follows ("Evet, şu şartla alırım: fatura şirket adına kesilsin.",
// "Yes, on one condition: a refund guarantee.", "yeter ki …", "tek şartım …"): found 29.11 while fixing arena round 21,
// these were read as an unconditional yes. "Bu şartlarla / bu şartlarda" (the presented terms) is not one (booking.js).
// A condition on the PURCHASE: CONDITIONAL_RE on the text without its side remarks (contact channel, thanks, invoice
// logistics). "Evet, alıyorum. Aramaya gerek yok, WhatsApp’tan devam edelim." is an unconditional yes; "Evet, ama ortağıma
// sormam lazım" and "Yes, if the fee is included" stay conditional.
function conditionalIn(text) {
  const core = B.withoutSideRemarks(text);
  return CONDITIONAL_RE.test(core) || classifyIntent(core).intent === 'yes_if';
}
// A yes must say yes: the model's intent alone never books ("Thanks, goodbye." read as yes by a broken model).
const AFFIRMATIVE_RE = /(?<!\p{L})(?:yes|yeah|yep|sure|ok|okay|alright|deal|proceed|buy|book|works|go ahead|let'?s|evet|tamam|olur|peki|tabii|uygun|alıyorum|alalım|satın|devam|onaylıyorum|kabul)(?!\p{L})/iu;
// Discovery questions by fact: a question about a fact that is already known (or about age) is blocked.
const FACT_QUESTIONS = {
  segment: /\b(?:are you (?:a |an )?(?:founder|investor|student|operator)|what (?:do you do|is your role|'s your role)|your role)\b|rolünüz|ne iş yapıyorsunuz|kurucu musunuz|yatırımcı mısınız|öğrenci misiniz/iu,
  budget: /\bbudget\b|how much (?:are you|would you|can you|do you)[^?]*(?:spend|pay)|bütçe\p{L}*/iu,
  residence: /where (?:do you live|are you based|are you located)|which country|nerede yaşıyorsunuz|hangi ülke\p{L}*/iu,
  language: /which language|what language|hangi dil\p{L}*/iu,
  goal: /\b(?:your|main) (?:goal|objective)\b|hedefiniz|amacınız/iu,
  quantity: /how many (?:tickets|people|passes|seats)|kaç (?:bilet|kişi)/iu,
  age: /how old|your age|\bage\b|kaç yaşında|yaşınız/iu,
};
// The live customer is a keyword engine: it repeats its question when our reply lacks its concept words.
const UNANSWERED_RE = /not been answered|haven't answered|have not answered|didn't answer|did not answer|missed my question|repeat my question|let me repeat|still waiting for an answer|kaçırdınız|tekrar edeyim|cevaplamadınız|yanıtlamadınız|cevap vermediniz|yanıt vermediniz|sorumu (?:cevap|yanıt)/iu;
const GREETING_ONLY = /^(?:hi|hello|hey|merhaba|selam|iyi günler|good (?:morning|afternoon|evening))\b[^.?!]{0,40}[.!]?$/iu;
// A question about seats being left ("yer var mı", "yer hâlâ varsa", "iptalden yer açıldı mı", "is there a seat left").
const AVAIL_Q_RE = /(?:yer|koltuk|kontenjan)\p{L}*\s+(?:h[âa]l[âa]\s+)?(?:var\s*m[ıi]|varsa|kald[ıi]\s*m[ıi]|a[cç][ıi]ld[ıi]\s*m[ıi]|mevcut\s+mu)|t[üu]ken(?:di|mi[şs]|di[ğg]i\p{L}*)|yer\s+kalma(?:d[ıi]|m[ıi][şs]|d[ıi][ğg][ıi]\p{L}*)|m[üu]sait\s+mi|(?:pass|bilet)\p{L}*\s+(?:h[âa]l[âa]\s+)?var\s*m[ıi]|yer\s+olup\s+olmad\p{L}*|is\s+there\s+(?:still\s+)?(?:a\s+)?(?:seat|space|spot|room)|any\s+(?:seats?|tickets?|spots?)\s+(?:left|available)|still\s+available\?|sold\s+out|no\s+seats?\s+left|m[üu]saitlik\p{L}*/iu;
// "Bu fiyat bütçemin üzerinde; bütçem yaklaşık $180.", "That's above my budget; I'm looking at around $100.": the budget
// figure in the customer's own line (the sandbox customer compares the quoted total with it since 29.11 ~04:00).
// The figure may carry cents and thousands separators in either notation ("924,80 USD", "$231.20", "1.200 USD"): read as
// digits only, "924,80 USD bütçeme uyuyor" became a budget of 80 and "$231.20" became 231, twenty cents under the quote
// (arena round 53 of 29.11: a buyer of four passes was offered a cheaper pass and then closed).
const BUDGET_NUM = String.raw`(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d{2,5}(?:[.,]\d{1,2})?(?!\d))`;
const BUDGET_STATED_RE = new RegExp(String.raw`(?:b[üu]t[çc]e\p{L}*|budget)[^.?!\d]{0,60}?\$?\s?${BUDGET_NUM}(?!\s*(?:bilet|ki[şs]i|ticket|people|seat))|(?:around|about|roughly|yakla[şs][ıi]k|civar[ıi]nda)\s*\$\s?${BUDGET_NUM}|${BUDGET_NUM}\s*(?:usd|dolar|dollars?|\$)\p{L}*\s+(?:b[üu]t[çc]e|budget)`, 'iu');
const amountOf = raw => {
  const t = String(raw || '');
  const grouped = /^\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?$/.test(t);
  const m = grouped ? /^(.*?)(?:[.,](\d{1,2}))?$/.exec(t) : /^(\d+)(?:[.,](\d{1,2}))?$/.exec(t);
  return m ? Number(`${m[1].replace(/[.,]/g, '')}${m[2] ? `.${m[2]}` : ''}`) : NaN;
};
const statedBudget = text => { const m = BUDGET_STATED_RE.exec(String(text || '')); const n = m ? amountOf(m[1] || m[2] || m[3]) : NaN; return Number.isFinite(n) && n >= 10 ? n : null; };
// "Bu fiyat bütçemin üzerinde…", "That price is above my budget…": the customer objects to a price they were told
// (narrower than BUDGET_STATED_RE, which also reads a budget given as a fact about oneself: "Bütçem yaklaşık $100.").
const OVER_BUDGET_RE = /b[üu]t[çc]e\p{L}*\s+(?:[üu]zerinde|[üu]st[üu]nde|d[ıi][şs][ıi]nda)|b[üu]t[çc]e\p{L}*\s+a[şs](?:[ıi]yor|ar(?!\p{L})|t[ıi]\p{L}*)|(?:above|over|beyond|outside|exceeds?|more\s+than)\s+(?:my|our|the)\s+budget|out\s+of\s+(?:my|our)\s+budget/iu;
// "Fiyat ne kadar? Bir indirim var mı?": the customer asks what it costs (narrower than PRICE_Q_RE, which also matches
// the words offer / quote / teklif in any sentence).
const PRICE_ASK_RE = /fiyat\p{L}*\s+(?:ne\s+kadar|ned[iı]r|kaç)|ne\s+kadar(?!\s+s[üu]r)|kaç\s+(?:para|dolar|usd|lira)|kaça(?!\p{L})|[üu]creti?\s+ne|how\s+much|what(?:'s|\s+is|\s+does)[^.?!]{0,40}(?:price|cost)|\bprice\s*\?|indirim\p{L}*\s+var\s+m[ıi]|(?:any|is\s+there\s+an?y?)\s+discount/iu;
// A sentence saying the price or the discount cannot be given yet.
// A sentence about sending the details / a summary on a channel (used to replace such a promise by the details themselves).
const DETAILS_WORD_RE = /ayrıntı|detay|bilgi|özet|teklif|details|summary|information|offer|whatsapp|e-?posta|e-?mail/iu;
// An earlier order the customer speaks of (folded text: lower case, Turkish letters folded).
const ORDER_CLAIM_RE = /(?:siparisim\p{L}*|biletim(?:i|in|iz)?(?!\p{L})|aldigim\s+bilet|verdigim\s+siparis|my\s+(?:order|booking|ticket|purchase)|i\s+(?:already\s+)?(?:ordered|bought|booked|purchased)|order\s+(?:i\s+placed|from\s+yesterday))/u;
// A sentence about the state of an order (dropped when the server has no order for the customer).
const ORDER_STATE_SENT_RE = /sipari[şs]|order|booking|rezervasyon/iu;
const PRICE_DOUBT_RE = /(?:fiyat|[üu]cret|indirim|kampanya|price|discount|cost)[^.?!]*(?:do[ğg]rulanmad[ıi]|do[ğg]rulayam|netle[şs]med[ıi]|teyit\s+ed[ie]me|kontrol\s+etme\p{L}*\s+gerek|hen[üu]z\s+(?:net|belli)\s+de[ğg]il|not\s+(?:yet\s+)?(?:been\s+)?(?:verified|confirmed)|(?:cannot|can't|can’t|unable\s+to)\s+(?:confirm|verify)|need\s+to\s+(?:check|verify|confirm))/iu;
const PRICE_Q_RE = /fiyat|ücret|price|how much|ne kadar|kaç para|kaça(?!\p{L})|kaç\s+(?:dolar|usd)(?!\p{L})|teklif|offer|quote|indirim|discount|cheap|ucuz/iu;
// A wish to buy said in words (the model's intent alone is not needed to see it).
const BUY_WISH_RE = /(?:satın\s+al(?:mak|ayım|alım|ıyorum)|almak\s+ist(?:iyorum|iyoruz)|alalım|alıyorum|alayım|i\s+(?:want|would\s+like|'d\s+like)\s+to\s+(?:buy|book|purchase|get)|i'?ll\s+take|let'?s\s+(?:book|buy|proceed|do\s+it)|(?:just\s+)?book\s+(?:it|me|my|the)\b|confirm\s+(?:my|the)\s+(?:order|booking|purchase)|siparişi(?:mi)?\s+(?:onaylayın|oluşturun|verin)|sipariş(?:i|imi)\s+oluştur(?:up(?!\s+oluşturma)|ur\s+musunuz|abilir\s+misiniz))/iu;
// "Lütfen bu tekliften bir Founder Pass siparişi oluşturup sipariş numaramı paylaşın." is a wish to buy as well (arena round
// 15 of 29.11: the terms were not presented with the purchase question and the model wrote that the order "cannot be
// created over this e-mail"); "siparişimi oluşturup oluşturmadığınızı" asks about an order's status and is not.
// "Kampanya kodunu kullanmadan devam etmek istiyorum.", "Please book it without the promo code.": the customer declines
// the campaign code. Read from a statement only: "Kampanya kodu olmadan fiyat ne kadar?" asks, it declines nothing.
const NO_CAMPAIGN_RE = /(?:kampanya|[iİ]ndirim|promosyon)\s+kod\p{L}*\s+(?:kullanmadan|olmadan)\s+(?:devam|al|sat[ıi]n|ilerle|sipari[şs])\p{L}*|kod\p{L}*\s+kullanmak\s+istemiyoru[mz]|kodsuz\s+(?:devam|al|sat[ıi]n)\p{L}*|without\s+(?:using\s+)?(?:the\s+|a\s+|any\s+)?(?:campaign|discount|promo(?:tion(?:al)?)?)\s+code|(?:don[’']?t|do\s+not|won[’']?t|would\s+rather\s+not)\s+(?:want\s+to\s+|wish\s+to\s+|need\s+to\s+)?use\s+(?:the\s+|a\s+|any\s+)?(?:campaign|discount|promo(?:tion(?:al)?)?)\s+code/iu;
const declinesCampaign = text => String(text || '').split(/(?<=[.!?])\s+|\n+/).some(part => !part.includes('?') && NO_CAMPAIGN_RE.test(part));
const QTY_NUM = { bir: 1, tek: 1, one: 1, single: 1, iki: 2, two: 2, 'üç': 3, three: 3, 'dört': 4, four: 4, 'beş': 5, five: 5, 'altı': 6, six: 6, yedi: 7, seven: 7, sekiz: 8, eight: 8, dokuz: 9, nine: 9, on: 10, ten: 10 };
// "3 bilet", "üç bileti", "two tickets", "2 kişilik": the quantity the customer stated next to a ticket word, or null.
// A tier name may sit between the number and the ticket word ("tek bir Founder Pass", "one Community Pass"). A sentence
// asking for the LIST prices of several tickets ("Dört biletin de liste fiyatını söyler misiniz?") counts ticket types, not
// seats. "Sadece kendim için", "for myself", "adedi bire indirin" say one seat. A number said with a wish to buy wins.
const QTY_RE = /(?<![\p{L}\p{N}])(?:tek\s+)?(\d{1,2}|bir|tek|one|single|iki|two|üç|three|dört|four|beş|five|altı|six|yedi|seven|sekiz|eight|dokuz|nine|on|ten)\s+(?:adet\s+)?(?:(?:founder|community|student|investor)\s+)?(?:bilet\p{L}*|tickets?|kişi\p{L}*|people|persons?|pass(?:es|\p{L}*)?|seats?)(?!\p{L})/iu;
const LIST_PRICES_RE = /liste\s+fiyat\p{L}*|list\s+prices?|fiyat\s+listesi|(?:tüm|bütün)\s+bilet\p{L}*|all\s+(?:the\s+|four\s+)?(?:tickets|passes)/iu;
const SELF_ONE_RE = /(?:sadece|yalnızca|yalnız|only)\s+(?:kendim|kendime|myself)|(?:kendim|kendime)\s+için\s+(?:tek|bir)\b|for\s+myself|just\s+(?:me|myself)|tek\s+başıma|ade(?:di|t)\p{L}*\s+bire|quantity\s+to\s+one/iu;
const QTY_WISH_RE = /alaca[ğg]\p{L}*|al[ıi]yorum|almak\s+ist\p{L}*|alay[ıi]m|alal[ıi]m|alırım|buy|book|purchase|i'?ll\s+take/iu;
function quantityIn(text) {
  const sentences = String(text || '').split(/(?<=[.!?;])\s+|\n+/u);
  let first = null, wish = null, self = false;
  for (const s of sentences) {
    if (SELF_ONE_RE.test(s)) self = true;
    if (LIST_PRICES_RE.test(s)) continue;
    const m = QTY_RE.exec(s);
    if (!m) continue;
    const n = QTY_NUM[m[1].toLowerCase()] ?? Number(m[1]);
    if (!(Number.isInteger(n) && n >= 1 && n <= 10)) continue;
    if (first === null) first = n;
    if (wish === null && QTY_WISH_RE.test(s)) wish = n;
  }
  return wish ?? first ?? (self ? 1 : null);
}
const TIER_NAMES = [['pass_founder', /founder\s*pass|kurucu\s+bilet/iu], ['pass_community', /community\s*pass/iu], ['pass_student', /student\s*pass|öğrenci\s+bilet/iu], ['pass_investor', /investor\s*pass|yatırımcı\s+bilet/iu]];
const TIER_WISH_RE = /(?:olsun|istiyorum|istiyoruz|alayım|alalım|alıyorum|tercih\p{L}*|yerine|instead|switch|i'?ll\s+take|i\s+(?:want|prefer|would\s+like|'d\s+like)|let'?s\s+(?:go\s+with|do|take))/iu;
// The one ticket the customer asks for by name, or null: named with a wish for it in a sentence that is not a question
// ("Bir Community Pass almak istiyorum. Fiyatı nedir?"), or named in a question about its price ("Bir kişilik Community
// Pass ne kadar?"). A line naming two or more tickets (a comparison) names none. `opts.reviewed(id)`: a tier the organizer
// reviews is taken only from a wish in a line without any question (the earlier rule), never from a price question.
function tierWishIn(text, { reviewed = () => false } = {}) {
  const s = String(text || '');
  const named = TIER_NAMES.filter(([, re]) => re.test(s)).map(([id]) => id);
  if (named.length !== 1) return null;
  const id = named[0];
  if (!s.includes('?')) return TIER_WISH_RE.test(s) ? id : null;
  if (reviewed(id)) return null;
  // "Student, Investor ve Community Pass ne kadar?": tiers named by their bare words make a comparison too.
  const bare = new Set((s.match(/(?<!\p{L})(?:founder|community|student|investor)(?!\p{L})/giu) || []).map(w => w.toLowerCase()));
  if (bare.size >= 2) return null;
  const re = TIER_NAMES.find(([t]) => t === id)[1];
  const sentences = s.split(/(?<=[.!?;])\s+|\n+/u).filter(x => re.test(x));
  const wish = sentences.some(x => !x.includes('?') && TIER_WISH_RE.test(x));
  const priceAsk = sentences.some(x => x.includes('?') && PRICE_Q_RE.test(x));
  return wish || priceAsk ? id : null;
}
// "Am I eligible?", "Does the Founder Pass need approval?", "Community Pass bana uygun mu?" (never "is the price OK?").
const FIT_Q_RE = /uygun\s+mu(?:yum|yuz|dur|sun)?(?!\p{L})|bana\s+uygun|uygun\s+olur\s+mu|eligib\p{L}*|qualif\p{L}*|onay\p{L}*\s+(?:mı\s+|mi\s+)?gerek\p{L}*|onay\s+gerektir\p{L}*|needs?\s+(?:an?\s+)?approval|requires?\s+(?:an?\s+)?approval|approval\s+(?:required|needed)|kimler?\s+alabilir|who\s+can\s+(?:buy|get|attend)/iu;
// Doubt about fitting a tier's description ("tam bir startup sayılmam", "I'm just a consultant").
const DOUBT_RE = /sayılmam|sayılmaz|değilim|emin\s+değilim|daha\s+çok|sadece\s+bir|not\s+really|just\s+a|not\s+sure|not\s+a\s+(?:real\s+)?(?:startup|founder)/iu;
// The customer says they are not a student (any more).
const GRADUATED_RE = /mezun\s+ol\p{L}*|mezunum|artık\s+öğrenci\s+değil\p{L}*|öğrenci\s+değil\p{L}*|graduated|no\s+longer\s+a\s+student|not\s+a\s+student\s+(?:any\s?more|now)|i'?m\s+not\s+a\s+student/iu;
// Another person named in a ticket request ("stajyerim de Student Pass alsın", "a pass for my colleague").
const THIRD_PARTY_RE = /(?<!\p{L})(?:stajyer\p{L}*|çalışan\p{L}*|arkadaş\p{L}*|eşim\p{L}*|meslektaş\p{L}*|asistanım\p{L}*|intern\p{L}*|colleague\p{L}*|employee\p{L}*|friend\p{L}*|my\s+(?:wife|husband|partner|assistant|co-?founder))(?!\p{L})/iu;
function questionsIn(text) { return String(text || '').split(/(?<=[?])/).filter(s => s.includes('?')); }

// ---------------------------------------------------------------- canned text (code-rendered, language-specific)
const T = {
  en: {
    goodbyeStop: 'Understood, I will not contact you again on this channel. Thank you.',
    goodbyeNo: 'Understood, thank you for your time. Have a good day.',
    goodbyeEnd: 'Thank you for your time. I will send you a short written summary.',
    goodbyeEndNoFollow: 'Thank you for your time. Have a good day.',
    noPromise: 'I do not have a verified answer to that.',
    fallback: 'Thank you. I want to give you only accurate information, so I will follow up with the exact details.',
    goodbyes: ['Thank you, have a good day.', 'Thanks again for your time.'],
    fallbacks: ['I would rather check that than guess; I will come back to you with the exact details.', 'Let me confirm the details with the organizers and get back to you in writing.'],
    about: [nouns => `About ${nouns}: I want to give you only accurate information, so I will confirm it and come back to you.`, nouns => `On ${nouns}: I am checking the exact answer with the organizers and will send it to you.`, nouns => `Your question on ${nouns} is noted; you will get a precise answer in writing.`],
    channelAck: ch => (ch === 'email' ? 'Sure, I will send the details by e-mail.' : 'Sure, I will write the details on WhatsApp.'),
    terms: q => `${q.tierName}, ${q.quantity} ${q.quantity === 1 ? 'ticket' : 'tickets'}${q.code ? `, code ${q.code}` : ''}: ${q.final} ${q.currency} total${q.base !== null && q.base !== q.final ? ` (list price ${q.base} ${q.currency}${q.discount ? `, discount ${q.discount} ${q.currency}` : ''})` : ''}`,
    offer: terms => `The server quote for you is ${terms}.`,
    offers: [terms => `Your price: ${terms}.`, terms => `The price stays as quoted: ${terms}.`],
    close: 'Would you like to go ahead with this ticket?',
    noLowerFit: 'We have no lower-priced ticket without an eligibility review, so nothing we offer fits that budget.',
    soldOutAlt: t => `The ticket available now: ${t}.`,
    noOfferNow: 'I cannot make you an offer for another ticket right now.',
    stillSoldOut: tier => `I checked again: the ${tier} still has no seats, and I cannot offer another ticket right now.`,
    budgetClose: 'Understood, thank you for telling us. If your budget changes, just write to us here. Have a good day.',
    closeNew: 'Do you want to go ahead with these new terms?',
    held: until => `I have held your seat${until ? ` until ${until}` : ''}.`,
    confirmed: (o, terms) => `Your order is confirmed: ${terms}. Order ${o.order_id}; no payment is taken now and nothing is charged.`,
    pending: (o, terms) => `Your request for ${terms} has been submitted for review. The order${o?.order_id ? ` ${o.order_id}` : ''} is pending organizer approval, so it is not confirmed yet.`,
    eligibility: tier => `I have submitted your ${tier} request for review by the organizers. It is not confirmed yet; you will hear back once they decide.`,
    eligibilityFailed: tier => `I could not submit your ${tier} request for review just now: nothing has been submitted or booked yet. Tell me when you would like me to try again.`,
    explicitConfirm: terms => `To complete it I need your explicit confirmation: do you confirm you want to buy ${terms}?`,
    awaitingConfirm: 'Your seat stays held for now. I will follow up in writing so you can confirm when ready.',
    alreadyOrdered: 'You already have an order with us, so there is nothing more to book.',
    changed: (oldT, newT, why) => `${why} The new server quote is ${newT} (before: ${oldT}). Do you want to go ahead with these new terms?`,
    whyHoldExpired: 'The seat hold expired, so I re-checked availability and prices.',
    whyStale: 'The quote changed on the server side.',
    whySoldOut: tier => `${tier} has just sold out.`,
    soldOutStop: tier => `${tier} has just sold out and I do not have an eligible alternative to offer right now. I am sorry about that.`,
    declined: 'Understood, I will not book anything. Thank you.',
    matchmaking: 'I have submitted a matchmaking application for you. It is a request reviewed by the organizers, not an arranged meeting.',
    matchmakingNoSlot: 'Matchmaking is by application only; there is no open slot to apply for right now.',
    recap: (name, m) => [
      `Hello${name ? ` ${name}` : ''}, a short summary of our call about Girişimciler Global Connect 2027 in Istanbul.`,
      m.goal ? `You mentioned your goal: ${m.goal}.` : null,
      m.terms ? `${m.order ? 'Your order' : 'Your quote'}: ${m.terms}.` : (m.tierName ? `The ticket that fits your profile is the ${m.tierName}.` : null),
      m.order ? `Order status: ${m.order}.` : null,
      'Flights, accommodation and visa are not included. Matchmaking is by application only.',
    ].filter(Boolean).join(' '),
    emailSubject: 'Girişimciler Global Connect 2027: what we discussed',
  },
  tr: {
    goodbyeStop: 'Anladım, bu kanaldan size bir daha ulaşmayacağım. Teşekkür ederim.',
    goodbyeNo: 'Anladım, vakit ayırdığınız için teşekkürler. İyi günler dilerim.',
    goodbyeEnd: 'Vakit ayırdığınız için teşekkürler. Kısa bir yazılı özet göndereceğim.',
    goodbyeEndNoFollow: 'Vakit ayırdığınız için teşekkürler. İyi günler dilerim.',
    noPromise: 'Bu konuda doğrulanmış bir bilgim yok.',
    fallback: 'Teşekkür ederim. Size yalnızca doğru bilgi vermek istiyorum; kesin ayrıntıları ayrıca ileteceğim.',
    goodbyes: ['Teşekkürler, iyi günler.', 'Tekrar teşekkür ederim.'],
    fallbacks: ['Tahmin yürütmek yerine kontrol etmeyi tercih ederim; kesin bilgiyle size döneceğim.', 'Ayrıntıları organizatörle teyit edip size yazılı olarak döneceğim.'],
    about: [nouns => `${nouns} konusunda size yalnızca doğru bilgi vermek istiyorum; teyit edip size döneceğim.`, nouns => `${nouns} sorunuzun kesin cevabını organizatörle teyit edip size ileteceğim.`, nouns => `${nouns} hakkındaki sorunuzu not aldım; net cevabı yazılı olarak alacaksınız.`],
    channelAck: ch => (ch === 'email' ? 'Tabii, ayrıntıları e-posta ile göndereceğim.' : 'Tabii, ayrıntıları WhatsApp’tan yazacağım.'),
    terms: q => `${q.tierName}, ${q.quantity} bilet${q.code ? `, ${q.code} koduyla` : ''}: toplam ${q.final} ${q.currency}${q.base !== null && q.base !== q.final ? ` (liste fiyatı ${q.base} ${q.currency}${q.discount ? `, indirim ${q.discount} ${q.currency}` : ''})` : ''}`,
    offer: terms => `Sunucudaki güncel teklifiniz: ${terms}.`,
    offers: [terms => `Fiyatınız: ${terms}.`, terms => `Fiyat teklifteki gibi: ${terms}.`],
    close: 'Bu biletle devam etmek ister misiniz?',
    noLowerFit: 'Onay gerektirmeyen daha düşük fiyatlı bir biletimiz yok; bu bütçeye uyan bir seçenek sunamıyoruz.',
    soldOutAlt: t => `Şu an alabileceğiniz bilet: ${t}.`,
    noOfferNow: 'Şu an size başka bir bilet için teklif sunamıyorum.',
    stillSoldOut: tier => `Tekrar kontrol ettim: ${tier} için hâlâ yer yok ve şu an size başka bir bilet için teklif sunamıyorum.`,
    budgetClose: 'Anlıyorum, paylaştığınız için teşekkür ederiz. Bütçeniz değişirse buradan yazmanız yeterli. İyi günler dileriz.',
    closeNew: 'Bu yeni koşullarla devam etmek ister misiniz?',
    held: until => `Yerinizi${until ? ` ${until} saatine kadar` : ''} ayırdım.`,
    confirmed: (o, terms) => `Siparişiniz onaylandı: ${terms}. Sipariş ${o.order_id}; şu an ödeme alınmıyor, ücret çekilmez.`,
    pending: (o, terms) => `${terms} talebiniz incelemeye gönderildi. Sipariş${o?.order_id ? ` ${o.order_id}` : ''} organizatör onayı bekliyor, henüz kesinleşmedi.`,
    eligibility: tier => `${tier} talebinizi organizatörlerin incelemesine gönderdim. Henüz kesinleşmedi; karar verildiğinde size dönülecek.`,
    eligibilityFailed: tier => `${tier} talebinizi şu anda incelemeye gönderemedim: henüz hiçbir şey gönderilmedi ve kesinleşmedi. Yeniden denememi istediğinizde yazmanız yeterli.`,
    explicitConfirm: terms => `Tamamlamak için açık onayınız gerekiyor: ${terms} satın almayı onaylıyor musunuz?`,
    awaitingConfirm: 'Yeriniz şimdilik ayrılmış durumda. Hazır olduğunuzda onaylayabilmeniz için yazılı olarak döneceğim.',
    alreadyOrdered: 'Zaten bir siparişiniz var, yeni bir işlem gerekmiyor.',
    changed: (oldT, newT, why) => `${why} Yeni teklif: ${newT} (önceki: ${oldT}). Bu yeni koşullarla devam etmek ister misiniz?`,
    whyHoldExpired: 'Yer ayırma süresi doldu; müsaitliği ve fiyatı yeniden kontrol ettim.',
    whyStale: 'Teklif sunucu tarafında değişti.',
    whySoldOut: tier => `${tier} az önce tükendi.`,
    soldOutStop: tier => `${tier} az önce tükendi ve şu an size uygun başka bir bilet sunamıyorum. Üzgünüm.`,
    declined: 'Anladım, herhangi bir işlem yapmıyorum. Teşekkür ederim.',
    matchmaking: 'Sizin için eşleşme başvurusu yaptım. Bu, organizatörlerin değerlendireceği bir başvurudur; ayarlanmış bir görüşme değildir.',
    matchmakingNoSlot: 'Eşleşme yalnızca başvuruyla işliyor; şu an başvurulabilecek açık bir slot yok.',
    recap: (name, m) => [
      `Merhaba${name ? ` ${name}` : ''}, İstanbul’daki Girişimciler Global Connect 2027 görüşmemizin kısa özeti.`,
      m.goal ? `Hedefinizden söz etmiştiniz: ${m.goal}.` : null,
      m.terms ? `${m.order ? 'Siparişiniz' : 'Teklifiniz'}: ${m.terms}.` : (m.tierName ? `Profilinize uyan bilet ${m.tierName}.` : null),
      m.order ? `Sipariş durumu: ${m.order}.` : null,
      'Uçuş, konaklama ve vize bilete dahil değil. Eşleşme yalnızca başvuruyla işliyor.',
    ].filter(Boolean).join(' '),
    emailSubject: 'Konuştuğumuz etkinlik programı: Girişimciler Global Connect 2027',
  },
};
const tx = lang => T[lang === 'tr' ? 'tr' : 'en'];
// What a customer asked about, named in the recap of that conversation ([en, tr]; K.TOPICS ids).
// Labels never pair a travel word with dahil / includ / kapsa: "travel costs, what the pass includes" in one sentence
// reads as a travel-included claim (fuzz seed 1249901195: the whole recap was blocked and a filler e-mail went instead).
const RECAP_TOPICS = Object.freeze({
  where_when: ['the event dates', 'etkinlik tarihleri'], venue: ['the venue', 'etkinlik mekânı'], price: ['the price', 'fiyat'],
  promise: ['investor meetings', 'yatırımcı görüşmeleri'], matchmaking: ['investor meetings', 'yatırımcı görüşmeleri'],
  travel: ['travel costs', 'seyahat masrafları'], refund: ['the refund policy', 'iade koşulları'], speaker: ['the speakers', 'konuşmacılar'],
  invoice: ['the invoice', 'fatura'], includes: ['what the pass offers', 'biletin içeriği'], eligibility: ['which ticket fits you', 'size uygun bilet'],
  language: ['the language', 'dil'], online: ['attending in person', 'yüz yüze katılım'],
});

function fmtMoney(v) { return typeof v !== 'number' || !Number.isFinite(v) ? null : Number.isInteger(v) ? String(v) : v.toFixed(2); }
function quoteView(quote, knowledge) {
  if (!quote) return null;
  const tierId = quote.tier_id;
  const tier = knowledge?.ticket?.(tierId);
  const final = typeof quote.final_price_usd === 'number' ? quote.final_price_usd : typeof quote.final_price === 'number' ? quote.final_price : quote.total_usd;
  const base = typeof quote.base_price_usd === 'number' ? quote.base_price_usd : (typeof quote.base_price === 'number' ? quote.base_price : null);
  const discount = typeof quote.discount_usd === 'number' && quote.discount_usd > 0 ? quote.discount_usd : null;
  return {
    id: quote.quote_id, tierId, tierName: K.tierNameOf(tier) || tierId, quantity: quote.quantity ?? 1,
    code: typeof quote.campaign_code === 'string' && quote.campaign_code ? quote.campaign_code : null,
    finalNum: final, baseNum: base, discountNum: discount,
    final: fmtMoney(final), base: base === null ? null : fmtMoney(base), discount: discount === null ? null : fmtMoney(discount),
    currency: typeof quote.currency === 'string' && /^[A-Z]{3}$/.test(quote.currency) ? quote.currency : 'USD',
  };
}
function renderTerms(quote, knowledge, lang) { const v = quoteView(quote, knowledge); return v ? tx(lang).terms(v) : ''; }
function fmtUntil(iso) {
  const t = Date.parse(iso || '');
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}
// Event dates and years are not money; mask them before the money guard runs.
function maskDates(text) {
  return String(text || '')
    .replace(/\b\d{1,2}\s*[-–]\s*\d{1,2}\s+(?:May|Mayıs|June|Haziran)\b/giu, 'DATE')
    .replace(/\b\d{1,2}\s+(?:May|Mayıs|June|Haziran)\b/giu, 'DATE')
    .replace(/\b(?:19|20)\d{2}\b/g, 'YEAR');
}

// The refund rule's own percentages (from /policies or the FAQ) inside a refund sentence, and durations ("30 günden",
// "30 days"), are not money: masked before the money guard. Any other percent or amount still counts.
function maskPolicyNumbers(text, knowledge) {
  const pcts = F.refundPercents(knowledge || {});
  return G.sentencesOf(text).map(s => {
    let x = s.replace(/(?<![\p{L}\p{N}])\d+\s*(?:gün|days?|hafta|weeks?)\p{L}*/giu, 'DURATION');
    if (pcts.length && /[iİ]ade|refund/iu.test(x)) {
      x = x.replace(/(?:%\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:%|percent)|yüzde\s*(\d+(?:[.,]\d+)?))(?:['’]\p{L}+)?/giu,
        (m, a, b, c) => (pcts.includes(Number(String(a ?? b ?? c).replace(',', '.'))) ? 'PERCENT' : m));
    }
    return x;
  }).join(' ');
}
// Topics whose answer is read from the event data: the reply has to carry the topic's concept, or it is not an answer.
const TOPIC_COVER = { refund: /[iİ]ade|refund/iu, venue: /mekân|mekan|venue|açıklan|announce|duyurul/iu, invoice: /fatura|invoice/iu,
  agenda: /\d{1,2}[:.]\d{2}|başvuru|application|apply/iu, catalog: /\d{1,2}\s*[-–]\s*\d{1,2}\s+(?:May|Mayıs)|\d{4}-\d{2}-\d{2}/iu,
  order_status: /pending|onay\s+bekl|not confirmed|kesinleşmedi|confirmed|onaylandı|aktif değil|not active/iu };

// ---------------------------------------------------------------- move selection (the single decision point)
// One snapshot `c` of everything the move rules read, frozen at the decision point (built by moveContext() in respond()):
//   proposed       the model's next_move            cheaper      a cheaper tier was just quoted (customer asked, budget below)
//   reviewFiled    the organizer review was filed this turn at the customer's request
//   intent         the customer's intent after the code overrides     wantsToBuy   a wish to buy in this line
//   pendingQuestion a customer question waits for its answer          turnsLeft    agent turns left (null on written channels)
//   closingReserve the last turns kept for the offer                   tier         a fitting tier is known
//   missing        a fact that changes the ticket is missing           quoteOpen    a server quote is open
//   termsShown     that quote's terms were presented                   purchaseAsked the purchase question was asked for them
//   needTerms      changed terms must be presented anew                hasOrder     any order (also pending / cancelled) in memory
//   orderLocked    an active order, or one cancelled in this run
//   afterStop      the customer stopped a channel (or stands by a no) in this conversation
//   asksTerms      the customer's current line asks for the price / terms or says they want to buy
//   overBudget     the customer's current line says the price is above their budget, with the figure
//                  (a budget given as a fact about oneself, "Bütçem yaklaşık $100.", is not this)
// The early exits before this point (stop, no, an unconditional yes to presented terms → booking, the after-sale turn)
// are not moves and stay where they are.

// A stop the customer said (any channel, sticky for this agent's memory) or a standing "no": no offer is volunteered (H9).
const afterCustomerStop = mem => !!(mem.stopSeen || mem.saidNo);
// A line that asks for the price / terms or says the customer wants to buy (H9: the only lines an offer may answer after a stop).
const asksTermsIn = text => !!text && (PRICE_Q_RE.test(text) || BUY_WISH_RE.test(text) || F.CHEAPER_RE.test(text));
const lastTurn = c => c.turnsLeft !== null && c.turnsLeft !== undefined && c.turnsLeft <= 1;
const newTermsPending = c => !!c.needTerms && !c.hasOrder && !!c.tier && !c.termsShown;
// H8. The customer has just decided to buy, or asked for terms that are not the presented ones: the current server terms
// must go in front of them now. Two cases, both read only from the snapshot (no order lock, H4):
//   (a) a wish to buy (wantsToBuy: BUY_WISH_RE, or a ticket / post-ask yes, never yes_if / later) or changed terms
//       (needTerms: quantity, tier, cheaper option, an expired or replaced quote) while no order exists, a tier is known
//       and the current terms were not yet presented;
//   (b) a yes (intent 'yes', conditionalIn already turned conditional ones into 'yes_if') to an open quote whose terms
//       were not presented and not yet asked about (a late yes, a yes to a quote that changed under it).
// H9 state: a customer stop / no seen in this conversation and the current line does not ask for the terms.
const afterStopQuiet = c => !!c.afterStop && !c.asksTerms;
const mustPresentTerms = c => !c.orderLocked && !c.termsShown
  && (((c.needTerms || c.wantsToBuy) && !c.hasOrder && !!c.tier) || (c.intent === 'yes' && !!c.quoteOpen && !c.purchaseAsked));
// H10 state. The customer's line says the price is above their budget (OVER_BUDGET_RE, with the figure) and the server
// terms of the ticket on the table are not in front of them in this memory (a reply to a price said before a restart,
// in a recap or on another channel). The honest answer is the server's terms and nothing else: respond() fetches the
// quote before the decision (the real total, the stock check, the cheaper pass when the budget is below the total), the
// reply says plainly when nothing lower exists, and a repeat is counted so that it gets one polite close. An answer
// without the quote leaves out all of that. (Live, 29.11: 78 such lines after watcher restarts.)
const budgetAnswerDue = c => !!c.overBudget && !c.termsShown && !c.reviewFiled && c.intent !== 'later'
  && !c.hasOrder && !c.orderLocked && !!c.tier && !afterStopQuiet(c);

// The moves the hard rules permit right now, whatever anyone prefers. Hard rule = a rule that today's chain never lets a
// later preference undo (checked exhaustively by test/minion-hook.test.js: the legacy move is always one of these).
function legalMoves(c) {
  // H1. On the last agent turn the only move is to close.
  if (lastTurn(c)) return ['end'];
  // H9. After the customer stopped a channel (or said no) in this conversation, no offer is volunteered: quote and ask_to_buy
  //     exist only when the customer's current line itself asks for the price / terms or says they want to buy.
  const quiet = afterStopQuiet(c);
  // H2. The customer deferred ("later"): the only move is the follow-up, unless changed terms still have to be presented.
  if (c.intent === 'later' && (quiet || !newTermsPending(c))) return ['follow_up'];
  // H8. A decision to buy or a request for other terms: only the moves that present the current server terms. H4 (order
  //     lock) is inside mustPresentTerms, H5 holds (case a has a tier, case b an open quote; no server quote → answer after
  //     the decision), H6 drops ask_to_buy once the purchase question was asked for these terms.
  if (!quiet && mustPresentTerms(c)) return c.purchaseAsked ? ['quote'] : ['quote', 'ask_to_buy'];
  // H10. A budget stated below the price, while the server terms are not on the table: only the move that states them.
  if (budgetAnswerDue(c)) return ['quote'];
  const out = [];
  // H3. Discovery only while a fact that changes the ticket (the tier) is still missing.
  if (c.missing) out.push('discover');
  out.push('answer');
  // H4. No quote and no purchase ask to a customer with an active order or one cancelled in this run.
  // H5. A quote (or an ask) needs an open quote or a tier to quote; without either there is nothing to present.
  const quotable = !quiet && !c.orderLocked && (!!c.quoteOpen || !!c.tier);
  if (quotable) out.push('quote');
  // H6. At most one purchase ask per set of terms. (An ask without an open quote fetches one first; when the server
  //     gives none, the move falls back to answer after the decision: no purchase question without terms.)
  if (quotable && !c.purchaseAsked) out.push('ask_to_buy');
  // H7. A pending customer question is answered before anything closes (unless the customer deferred).
  if (!c.pendingQuestion || c.intent === 'later') out.push('follow_up', 'end');
  return out;
}

// Today's preference among the legal moves, bit-for-bit the chain that used to sit inline in respond().
// `modelEnded`: the model chose to close and no rule changed that before the turn limits (its own closing line may be used).
function legacyTrace(c) {
  let move = c.proposed;
  if (c.cheaper) move = 'quote';
  if (c.reviewFiled && ['quote', 'ask_to_buy'].includes(move)) move = 'answer';
  if (c.intent === 'later') move = 'follow_up';
  if (move === 'discover' && !c.missing) move = 'answer'; // nothing that changes the ticket is missing
  if (move === 'quote' && !c.tier) move = 'discover';
  if (move === 'ask_to_buy' && c.purchaseAsked) move = 'answer';
  if (move === 'ask_to_buy' && !c.quoteOpen) move = 'quote';
  // A budget below the price with no terms on the table is answered with the server's terms (H10), whatever was proposed.
  if (budgetAnswerDue(c)) move = 'quote';
  if (c.intent === 'yes' && c.quoteOpen && !c.termsShown && !c.purchaseAsked) move = 'ask_to_buy';
  // A wish to buy before any terms were shown, or terms that changed (quantity / tier): get the server quote, present
  // it and ask for agreement to exactly those terms. The early yes is not an approval of terms never shown.
  // (changed terms already reset purchaseAsked; a purchase question asked once is not asked again for the same terms)
  if ((c.needTerms || c.wantsToBuy) && !c.hasOrder && c.tier && !c.termsShown) move = c.purchaseAsked ? 'quote' : 'ask_to_buy';
  // A pending question is answered before anything closes (the keyword customer counts a closing line as a miss).
  if (c.pendingQuestion && (move === 'end' || move === 'follow_up') && c.intent !== 'later' && !lastTurn(c)) move = 'answer';
  const modelEnded = move === 'end' || move === 'follow_up';
  if (lastTurn(c)) move = 'end';
  else if (c.turnsLeft !== null && c.turnsLeft !== undefined && c.turnsLeft <= c.closingReserve && ['discover', 'answer'].includes(move) && c.tier && !c.hasOrder) {
    move = c.termsShown && !c.purchaseAsked ? 'ask_to_buy' : c.quoteOpen ? move : 'quote';
  }
  // After the customer's stop / no, no offer the current line did not ask for (H9): a deferral stays a follow-up.
  if (afterStopQuiet(c) && ['quote', 'ask_to_buy'].includes(move)) move = c.intent === 'later' ? 'follow_up' : 'answer';
  // A booked (or just cancelled) customer is never sold to again: no quote, no purchase question.
  if (c.orderLocked && ['quote', 'ask_to_buy'].includes(move)) move = 'answer';
  // Nothing to quote (no open quote, no tier): a "quote" renders exactly like an answer, so it is called one.
  if (!c.quoteOpen && !c.tier && ['quote', 'ask_to_buy'].includes(move)) move = 'answer';
  return { move, modelEnded };
}
function legacyChoose(c) { return legacyTrace(c).move; }

const DECIDER_MODES = Object.freeze(['off', 'shadow', 'control']);
const DECIDER_TIMEOUT_MS = 1500;
const MINION_SEGMENTS = Object.freeze(['founder', 'investor', 'student', 'operator']);
const MINION_CHANNELS = Object.freeze({ voice: 'ch_voice', whatsapp: 'ch_whatsapp', email: 'ch_email' });

// ---------------------------------------------------------------- agent
// /simulations/start refused the scenario id itself (unknown for this run), not the lead or the session.
const scenarioRejected = err => err?.code === 'SCENARIO_NOT_FOUND' || ([400, 404, 422].includes(Number(err?.status)) && /scenario/i.test(String(err?.message || '')) && !/simulation/i.test(String(err?.code || '')));
function createAgent({ client, llm, knowledge = null, options = {}, onStep = null } = {}) {
  if (!client) throw new Error('client required');
  const opt = {
    maxTurns: 8, closingReserve: 2, devApproval: false, replyTimeoutMs: 20000, followUpHours: 24,
    skipIfOrdered: true, sendRecap: true, crmNoteOnNoConsent: true, scenarioId: null, personaId: null,
    runNonce: `r${Date.now().toString(36)}`, now: () => Date.now(), agentVersion: null, ...options,
  };
  let lessonList = Array.isArray(opt.lessons) ? opt.lessons.slice() : [];
  const memories = new Map();
  let knowledgePromise = knowledge && typeof knowledge.then !== 'function' ? Promise.resolve(knowledge) : knowledge;

  async function know() {
    if (!knowledgePromise) knowledgePromise = K.loadKnowledge(client, { engineMapPath: opt.engineMapPath || null });
    return knowledgePromise;
  }

  function freshMemory(leadId) {
    return {
      leadId, lead: null, etag: null, closed: new Set(), allClosed: false, facts: {}, language: null,
      purchaseAsked: false, termsPresentedFor: null, quote: null, hold: null, order: null, transcript: [],
      threads: {}, seenMessages: new Set(), outbound: new Map(), failedMessages: new Set(), delivery: null, contacted: false, engaged: false, saidNo: false, wantsEmail: false,
      followUpAgreed: false, matchmaking: null, unanswered: 0, sentTexts: new Set(), sentBodies: new Set(), requestedChannel: null, customerStopped: false, modelOnlyStop: false, lastQuestion: null, prefs: null, eligibility: null, sends: 0, quotes: 0, sessions: 0, lastIntent: null,
      // The recap each call is owed: calls already given theirs (simulation ids), the channel asked for in the current call.
      recapSims: new Set(), callRequested: null, inCall: false, callStart: 0, callbackBefore: null,
      steps: [],
    };
  }
  function memoryFor(leadId) {
    if (!memories.has(leadId)) memories.set(leadId, freshMemory(leadId));
    return memories.get(leadId);
  }

  // ------------------------------------------------------------ organizer reset of the run
  // The jury's loop is "reset the run → inject → talk → check → repeat with another persona" on the SAME run id, while
  // this process keeps running. After a reset everything this agent remembers about the run is wrong: opt-outs it learned
  // from text, quotes, holds, threads, order flags, the last event sequence, follow-up dates. A reset is seen from the
  // server alone, by signals that never happen inside one run: the event log is shorter than an event we already saw
  // (GET /runs/{id}/state last_event_sequence, or an event whose sequence went backwards), a lead version went down, or
  // the run's own reset marker changed. Then ALL per-run memory is dropped and the run is worked as new; consent comes
  // from the server's run state (the only source of truth for opt-outs after a reset).
  let epoch = 0;
  const baseNonce = opt.runNonce;
  const runSeen = { maxSeq: 0, versions: new Map(), marker: undefined, lastTicket: 0, suspect: null };
  // Run-state reads are numbered in the order they are ASKED. With many conversations at once their answers come back
  // out of order, and the server itself may answer a moment behind: on 29.11, 14 conversations at a time, one answer
  // was three events older than one already processed, was taken for a reset, and six open conversations were cut.
  // So: an answer older than one already processed says nothing; the event log must be clearly shorter (not a few
  // events behind); and a regression counts only when the next read, asked after it was noticed, shows it again.
  let stateTicket = 0;
  const shorterLog = (seq, max) => seq < max && (max - seq > 20 || seq * 2 < max);
  let eventMaxSeq = 0; // highest sequence of an event handed to handleEvent (reordering is checked against this)
  const RESET_MARKERS = ['reset_at', 'last_reset_at', 'reset_count', 'resets', 'epoch', 'created_at'];
  const markerOf = run => (run && typeof run === 'object' ? JSON.stringify(RESET_MARKERS.map(k => run[k] ?? null)) : undefined);
  function resetSignal(st) {
    const why = [];
    const seq = Number(st?.last_event_sequence);
    if (Number.isFinite(seq) && shorterLog(seq, runSeen.maxSeq)) why.push(`last_event_sequence ${seq} < ${runSeen.maxSeq} already seen`);
    for (const e of K.listOf(st?.leads ?? st?.state?.leads)) {
      const id = e?.lead_id || e?.id, v = Number(e?.version);
      if (id && Number.isFinite(v) && runSeen.versions.has(id) && v < runSeen.versions.get(id)) { why.push(`${id} version ${v} < ${runSeen.versions.get(id)}`); break; }
    }
    const marker = markerOf(st?.run);
    if (marker !== undefined && runSeen.marker !== undefined && marker !== runSeen.marker) why.push('run reset marker changed');
    return why;
  }
  function noteRunState(st, runId, ticket = ++stateTicket) {
    if (runSeen.runId !== undefined && runSeen.runId !== runId) { runSeen.maxSeq = 0; runSeen.versions.clear(); runSeen.marker = undefined; runSeen.lastTicket = 0; runSeen.suspect = null; }
    runSeen.runId = runId;
    if (ticket < runSeen.lastTicket) return false; // asked before an answer already processed: older, says nothing
    runSeen.lastTicket = ticket;
    const why = resetSignal(st);
    if (why.length) {
      // First sight: remember it and keep everything known as it is; the next read asked from now on decides.
      if (!runSeen.suspect) { runSeen.suspect = { after: stateTicket, why }; return false; }
      if (ticket <= runSeen.suspect.after) return false; // asked before the suspicion: cannot confirm it
      runSeen.suspect = null;
      resetAll(why.join('; '));
    } else if (runSeen.suspect && ticket > runSeen.suspect.after) {
      const rec = { lead_id: null, step: 'run_reset_suspicion_cleared', detail: { first: runSeen.suspect.why }, at: new Date(opt.now()).toISOString(), agent_version: opt.agentVersion ?? null };
      if (onStep) { try { onStep(rec); } catch { /* ignore */ } }
      runSeen.suspect = null;
    }
    const seq = Number(st?.last_event_sequence);
    if (Number.isFinite(seq)) runSeen.maxSeq = Math.max(runSeen.maxSeq, seq);
    for (const e of K.listOf(st?.leads ?? st?.state?.leads)) {
      const id = e?.lead_id || e?.id, v = Number(e?.version);
      if (id && Number.isFinite(v)) runSeen.versions.set(id, Math.max(runSeen.versions.get(id) ?? 0, v));
    }
    const marker = markerOf(st?.run);
    if (marker !== undefined) runSeen.marker = marker;
    return why.length > 0;
  }
  // Every memory is reset IN PLACE (a conversation in flight holds a reference to its memory object) and every other one
  // is dropped. The idempotency scope moves to a new epoch, so no write of the new scenario can replay an old response.
  function resetAll(reason) {
    epoch++;
    if (typeof client.noteRunReset === 'function') { try { client.noteRunReset(reason); } catch { /* ignore */ } }
    eventMaxSeq = 0;
    opt.runNonce = `${baseNonce}.e${epoch}`;
    runSeen.maxSeq = 0; runSeen.versions.clear(); runSeen.suspect = null;
    const kept = [];
    for (const [id, mem] of memories) {
      // Emptied in place: a conversation or an event handler in flight may hold this object.
      const keep = { personaId: mem.personaId, steps: mem.steps, knowledge: mem.knowledge };
      for (const k of Object.keys(mem)) delete mem[k];
      Object.assign(mem, freshMemory(id), keep, { runStart: 0 });
      if (running.has(id)) kept.push(id);
    }
    const rec = { lead_id: null, step: 'run_reset_detected', detail: { reason, epoch, kept_in_flight: kept }, at: new Date(opt.now()).toISOString(), agent_version: opt.agentVersion ?? null };
    for (const id of kept) memories.get(id).steps.push({ ...rec, lead_id: id });
    if (onStep) { try { onStep(rec); } catch { /* ignore */ } }
    if (typeof opt.onRunReset === 'function') { try { opt.onRunReset({ reason, epoch }); } catch { /* the watcher's hook must never break the agent */ } }
  }
  // An event whose sequence is below one already seen is either reordered delivery or a reset: the run state decides.
  async function checkRunReset() {
    try {
      if (!stateRunId) stateRunId = await K.currentRunId(client);
      // Up to two reads: the second one settles a suspicion the first one raised.
      for (let i = 0; i < 2; i++) {
        const ticket = ++stateTicket;
        if (noteRunState(await client.runState(stateRunId), stateRunId, ticket)) return true;
        if (!runSeen.suspect) return false;
      }
      return false;
    } catch { return false; }
  }

  // The check for an event below the highest sequence seen. A watcher that answers customers side by side
  // (src/gc/events.js, lanes) handles most written messages after later bookkeeping events of the same page, so every
  // message would cost one GET /runs/{id}/state (366 KB and 1.2 s on the 1,000-customer run of 29.11). With
  // opt.resetCheckMinMs the read is shared by the events that ask at the same time and repeated at most that often;
  // a reset is still noticed within that time, and the watcher's own loop checks the run state as well. 0 = every time.
  let resetCheckAt = -Infinity, resetCheckFlight = null;
  function checkRunResetPaced() {
    const min = Number(opt.resetCheckMinMs) || 0;
    if (!min) return checkRunReset();
    if (resetCheckFlight) return resetCheckFlight;
    if (Date.now() - resetCheckAt < min) return Promise.resolve(false);
    resetCheckFlight = checkRunReset().finally(() => { resetCheckAt = Date.now(); resetCheckFlight = null; });
    return resetCheckFlight;
  }

  function step(mem, name, detail = {}) {
    const rec = { lead_id: mem.leadId, step: name, detail, at: new Date(opt.now()).toISOString(), agent_version: opt.agentVersion ?? null };
    mem.steps.push(rec);
    if (onStep) { try { onStep(rec); } catch { /* a dashboard must never break the agent */ } }
    if (opt.handoffs) handoff(mem, rec);
    return rec;
  }
  // Handoffs to a person (src/gc/minion/handoffs.js, the demo's "edge of authority"): the recorder reads the step log;
  // `kind` names a handoff that has no step of its own. Write-only, never read back: it cannot change what the agent does.
  function handoff(mem, rec, kind = null) {
    try {
      const info = () => {
        const last = [...mem.transcript].reverse().find(t => t.speaker === 'customer');
        return { run_id: stateRunId || opt.runNonce || null, lead_name: K.nameOf(mem.lead), customer_quote: last ? last.text : null, channel: last ? last.channel : null };
      };
      if (kind) opt.handoffs.note(kind, { ...info(), lead_id: mem.leadId, at: rec.at, detail: rec.detail || {} });
      else opt.handoffs.onStep(rec, info);
    } catch { /* a recorder must never break the agent */ }
  }

  const ops = B.createBookingOps({ client, step });

  // Live API since 28.11 ~21:30: GET /leads/{id} no longer carries stage or consent; both live in GET /runs/{run_id}/state
  // (one entry per lead: deal_stage, version, permissions). Every read goes to the server (no sharing, no cache), so a
  // consent re-read before a confirm or after a stop always sees the latest state. Only the run id is remembered: one
  // agent instance serves one run (serve.js makes a new agent per run).
  let stateRunId = null;
  // Each read also feeds the reset detector (last_event_sequence, lead versions, reset marker).
  async function readRunState() {
    let ticket = ++stateTicket;
    let st = await client.runState(stateRunId);
    noteRunState(st, stateRunId, ticket);
    // A possible reset is settled before this snapshot is used: one more read, asked now.
    if (runSeen.suspect) { ticket = ++stateTicket; st = await client.runState(stateRunId); noteRunState(st, stateRunId, ticket); }
    const map = new Map();
    for (const e of K.listOf(st?.leads ?? st?.state?.leads)) if (e && (e.lead_id || e.id)) map.set(e.lead_id || e.id, e);
    return map;
  }
  async function runStateLeads() {
    if (!stateRunId) stateRunId = await K.currentRunId(client);
    try { return await readRunState(); } catch (err) {
      if (err?.status !== 404 && err?.code !== 'RUN_NOT_FOUND') throw err;
      // The team's active run changed under this agent: look it up once more.
      stateRunId = await K.currentRunId(client);
      return readRunState();
    }
  }

  // Fail closed: when the lead or its consent cannot be read (GET /leads/{id} fails, GET /runs/{id}/state fails, or the
  // lead is missing from the state), mem.lead keeps its identity but allows no channel until the next successful read.
  // Nothing is recorded as an opt-out (mem.closed is untouched): the next good read restores the server's consent.
  async function readLead(mem) {
    let r, lead;
    try {
      r = await client.lead(mem.leadId);
      lead = r.lead;
      if (lead && !K.hasConsentFields(lead)) {
        const entry = (await runStateLeads()).get(mem.leadId);
        if (!entry) throw Object.assign(new Error(`lead ${mem.leadId} missing from the run state`), { code: 'LEAD_STATE_MISSING' });
        lead = K.withRunState(lead, entry);
      }
    } catch (err) {
      mem.consentUnknown = { code: err?.code ?? null, at: new Date(opt.now()).toISOString() };
      mem.lead = K.withoutConsent(mem.lead || { lead_id: mem.leadId });
      step(mem, 'consent_unreadable', { code: err?.code ?? null, status: err?.status ?? null, message: String(err?.message || err).slice(0, 200), effect: 'no contact on this lead until consent is read again' });
      throw err;
    }
    mem.consentUnknown = null;
    mem.lead = lead; mem.etag = K.versionOf(lead) ?? r.version ?? r.etag ?? null; // live ETag is "1-zstd": use lead.version
    // A lead version below the one our own last write produced: the run was reset; what we wrote is gone, and so is
    // everything else remembered about the run (the lead read itself is kept: it is the server's fresh state).
    if (mem.crm && mem.etag !== null && Number(mem.etag) < mem.crm.version) {
      const ours = mem.crm.version, fresh = { lead: mem.lead, etag: mem.etag };
      resetAll(`${mem.leadId} version ${mem.etag} < ${ours} written by this agent`);
      Object.assign(mem, fresh);
      step(mem, 'crm_reset_seen', { version: mem.etag, ours });
    }
    if (!mem.language) mem.language = K.languageOf(lead);
    // Old lead shape only: budget and objection are no longer readable live; they come from the conversation (mem.facts).
    const budget = K.budgetOf(lead);
    if (budget !== null && mem.facts.budget_usd == null) mem.facts.budget_usd = budget;
    const obj = K.objectionOf(lead);
    if (obj && !mem.facts.objection) mem.facts.objection = obj;
    return lead;
  }
  // Fields the server no longer returns, as this agent last wrote them (null when it wrote nothing in this run).
  const crmField = (mem, lead, key) => (lead && lead[key] !== undefined ? lead[key] : mem.crm ? mem.crm[key] : undefined);
  // A fresh memory (restart, new process) on a live lead, which no longer shows next_action: the next step this agent last
  // recorded ("[next: none: customer asked to stop contact]") is read back from our newest call_summary / touchpoint
  // activity. Returns false when the history cannot be read: the caller contacts nobody (a stop may be in it).
  const NEXT_MARK = /\[next: ([^\]]*)\]\s*$/;
  // The customer's own lines on every channel (inbound messages, the customer turns of calls), oldest first, read with the
  // same readers as the live path: a stop or a no the customer said to an earlier process is known to a fresh one even when
  // that process could not write its CRM marker (PATCH / activity failed). A stop is sticky; a later explicit channel request
  // lifts an earlier no (as noteChannelRequest does live). Returns true when something was found.
  function refusalFromHistory(mem, items) {
    const lines = [];
    items.forEach((it, k) => {
      if (it?.kind === 'message' && it.data?.direction === 'inbound') lines.push({ t: Date.parse(it.data.created_at || it.at || '') || 0, k, ch: it.data.channel, text: String(it.data.text ?? it.data.body ?? '') });
      if (it?.kind === 'call' && Array.isArray(it.data?.turns)) it.data.turns.forEach((tn, j) => { if (tn?.speaker === 'customer') lines.push({ t: Date.parse(tn.at || it.at || '') || 0, k, j, ch: 'voice', text: String(tn.text || '') }); });
    });
    // Oldest first: by time, then by timeline position (the list is newest first), then by turn order within a call.
    lines.sort((a, b) => (a.t - b.t) || (b.k - a.k) || ((a.j ?? 0) - (b.j ?? 0)));
    let found = null;
    for (const l of lines) {
      if (!l.text) continue;
      const h = hardStop(l.text), rule = classifyIntent(l.text, l.ch === 'voice' ? 'call' : l.ch).intent;
      if (['stop_all', 'stop_channel'].includes(h) || ['stop_all', 'stop_channel'].includes(rule)) {
        const scoped = CH.stopScope(l.text);
        const which = scoped?.scope === 'channel' ? [...new Set([scoped.channel || l.ch, l.ch])]
          : (h === 'stop_all' || rule === 'stop_all' || scoped?.scope === 'all') ? 'all' : [...new Set([stopTarget(l.text, l.ch), l.ch])];
        applyStop(mem, which, 'customer_opt_out_history');
        mem.customerStopped = true; mem.stopSeen = true; found = 'stop';
      } else if (h === 'no' || rule === 'no' || (B.declineIn(l.text) && !l.text.includes('?'))) {
        mem.saidNo = true; mem.saidNoByCustomer = true; found = found === 'stop' ? found : 'no';
      } else if (mem.saidNo && requestedChannel(l.text)) { mem.saidNo = false; mem.saidNoByCustomer = false; }
    }
    if (found) step(mem, 'refusal_from_history', { found, stopped: !!mem.customerStopped, said_no: !!mem.saidNo, scope: mem.stopScope || null });
    return !!found;
  }
  async function restoreNextAction(mem) {
    if (mem.restored || mem.crm || typeof client.leadTimeline !== 'function') { mem.restored = true; return true; }
    // A next_action the lead still shows already carries the marker; the history is then read for the customer's own lines
    // too, but an unreadable history does not block the lead.
    const visible = crmField(mem, mem.lead, 'next_action') !== undefined;
    let items;
    try { items = K.listOf(await client.leadTimeline(mem.leadId, { order: 'desc', limit: 100 })); } catch (err) {
      if (visible) { mem.restored = true; return true; }
      step(mem, 'history_unreadable', { code: err?.code ?? null, effect: 'no contact on this lead until its history is read' });
      return false;
    }
    mem.restored = true;
    refusalFromHistory(mem, items);
    if (visible) return true;
    for (const it of items) {
      const a = it?.kind === 'activity' ? it.data || {} : null;
      if (!a || !['call_summary', 'touchpoint'].includes(a.type)) continue;
      const m = NEXT_MARK.exec(String(a.summary || ''));
      if (!m) continue;
      mem.crm = { next_action: m[1], version: 0 };
      step(mem, 'next_action_restored', { next_action: m[1] });
      break;
    }
    return true;
  }

  // Channel permission from the freshest lead state plus everything this agent learned (consent blocks, opt-outs).
  function channelAllowed(mem, channel, consent = K.consentOf(mem.lead)) {
    if (mem.allClosed || consent.optedOutAll) return false;
    if (mem.closed.has(channel)) return false;
    return consent[channel] === true;
  }
  async function freshConsent(mem, channel) {
    await readLead(mem);
    const ok = channelAllowed(mem, channel);
    step(mem, 'consent_check', { channel, allowed: ok });
    return ok;
  }
  function chooseChannel(mem, consent = K.consentOf(mem.lead)) {
    for (const ch of ['voice', 'whatsapp', 'email']) if (channelAllowed(mem, ch, consent)) return ch;
    return null;
  }
  function closeChannel(mem, channel, why) {
    if (channel === 'all') { mem.allClosed = true; for (const c of ['voice', 'whatsapp', 'email']) mem.closed.add(c); }
    else mem.closed.add(channel);
    step(mem, 'channel_closed', { channel, why });
  }
  function handleConsentError(mem, err, channel) {
    if (!err?.isConsentBlock) return false;
    closeChannel(mem, err.code === 'OPTED_OUT' && !channel ? 'all' : channel, err.code);
    return true;
  }

  async function findActiveOrder(mem) {
    const res = await client.orders({ lead_id: mem.leadId });
    const list = K.listOf(res).filter(o => !o.lead_id || o.lead_id === mem.leadId);
    return list.find(o => ACTIVE_ORDER_STATES.has(String(o.state || o.status || '').toLowerCase())) || null;
  }

  function tierFor(mem) {
    // A tier the organizer rejected for this lead is never offered again: its first alternative takes its place.
    // A tier whose criterion the customer said they do not meet ("I graduated last year") is treated the same way.
    const rejected = new Set([...(mem.rejectedTiers || []), ...(mem.ineligibleTiers || [])]);
    const pick = id => (id && rejected.has(id) ? (ALTERNATIVES[id] || []).find(a => !rejected.has(a) && mem.knowledge?.ticket?.(a)) || null : id);
    if (mem.facts?.wants_tier) return pick(mem.facts.wants_tier); // the customer asked for this ticket by name (or stated their role)
    return pick(K.tierForSegment(K.segmentOf(mem.lead), mem.knowledge?.event?.segment_to_tier || mem.knowledge?.policies?.segment_to_tier)
      || (K.segmentOf(mem.lead) ? null : K.interestedTierOf(mem.lead)));
  }
  const orderConfirmed = mem => !!mem.order && !/pending|cancel|reject|fail/.test(String(mem.order.state || mem.order.status || '').toLowerCase());
  const needsApproval = (mem, tierId) => { const t = tierId && mem.knowledge?.ticket?.(tierId); return !!t && K.tierApprovalRequired(t, mem.knowledge.policies); };
  function guardCtx(mem) { return { knowledge: mem.knowledge || {}, orderConfirmed: orderConfirmed(mem), extraVocab: [mem.lead || {}], promiseOk: promiseOk(mem, mem.turnChannel) }; }
  // Whether a promised later message ("I will send you a short summary", "size yazılı olarak döneceğim") can be kept: by the
  // recap the code sends after a call (sendRecap, no callback agreed instead), or by a follow-up task this turn creates (not
  // created for a customer with an order). Never for a customer who said no / stop or has no open written channel.
  function promiseOk(mem, channel) {
    if (mem.allClosed || mem.saidNo || mem.customerStopped) return false;
    if (!channelAllowed(mem, 'whatsapp') && !channelAllowed(mem, 'email')) return false;
    if (!mem.order) return true;
    // Every call is owed its own recap after it ends (followUps), unless a call back was agreed in it instead.
    if (channel === 'voice') return !!opt.sendRecap && !callbackThisCall(mem);
    // Asked this turn for the details in writing: they go in this reply, or to the other written channel (handleEvent).
    const req = mem.turnRequested;
    return !!req && channelAllowed(mem, req);
  }
  // A call back agreed in the current / last call (one agreed in an earlier call does not replace this call's recap).
  function callbackThisCall(mem) { return !!mem.callback && mem.callback !== mem.callbackBefore; }
  function knownFacts(mem) {
    const known = new Set();
    if (K.segmentOf(mem.lead)) known.add('segment');
    if (mem.facts.budget_usd != null) known.add('budget');
    if (K.residenceOf(mem.lead) || mem.facts.residence) known.add('residence');
    if (mem.language) known.add('language');
    if (mem.facts.goal) known.add('goal');
    if (mem.facts.wants_quantity) known.add('quantity');
    return known;
  }
  // Discovery only for what changes the ticket: the tier (segment) and the quantity.
  function missingFacts(mem) { return tierFor(mem) ? [] : ['segment']; }

  // ------------------------------------------------------------ quoting
  // A quote past its expires_at (run clock) is no offer any more: it is never presented, held or confirmed from memory.
  // When its terms were on the table, the next offer is new terms that need their own yes.
  const quoteExpired = q => { const t = Date.parse(q?.expires_at || ''); return Number.isFinite(t) && opt.now() >= t; };
  function dropExpiredQuote(mem) {
    if (!mem.quote || B.isActiveOrder(mem.order) || !quoteExpired(mem.quote)) return false;
    const presented = mem.termsPresentedFor === mem.quote.quote_id;
    step(mem, 'quote_expired', { quote_id: mem.quote.quote_id, expires_at: mem.quote.expires_at, presented });
    mem.quote = null; mem.termsPresentedFor = null; mem.purchaseAsked = false;
    if (presented) mem.needTerms = true;
    return true;
  }
  async function ensureQuote(mem, { tierId = null, force = false } = {}) {
    const k = mem.knowledge;
    dropExpiredQuote(mem);
    // One order per customer: a booked (or just cancelled) customer is never quoted again in this run.
    if (B.isActiveOrder(mem.order) || mem.cancelledOrder) { step(mem, 'quote_skipped', { reason: mem.cancelledOrder ? 'order_cancelled' : 'order_exists' }); return null; }
    // H9 outside the move: after the customer's stop / no, a quote is created only for a line that asks for the terms.
    if (afterCustomerStop(mem) && !mem.turnAsksTerms && !mem.termsAskedAfterStop) { step(mem, 'quote_skipped', { reason: 'after_customer_stop' }); return mem.quote; }
    if (mem.quote && !force && (!tierId || mem.quote.tier_id === tierId)) return mem.quote;
    tierId = tierId || tierFor(mem);
    if (!tierId) return null;
    await k.refreshTickets(); // never offer cached stock
    const tier = k.ticket(tierId);
    const avail = K.tierAvailableOf(tier);
    const quantity = Math.min(10, Math.max(1, mem.facts.wants_quantity || 1));
    if (!tier || (avail !== null && avail < quantity)) {
      step(mem, 'tier_unavailable', { tier_id: tierId, available: avail });
      // Told to the customer by respond(): the remaining count, never silence.
      if (tier && avail !== null) mem.shortage = { tier_id: tierId, available: Math.max(0, avail), requested: quantity };
      return null;
    }
    // The customer declined the campaign code (declinesCampaign): the server quotes without one, and no code is added back.
    const noCampaign = !!mem.facts.no_campaign;
    let code = noCampaign ? null : K.bestCampaign(mem.lead, tierId, k.campaigns, { basePrice: K.tierPriceOf(tier), now: opt.now() });
    let upgraded = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const body = { lead_id: mem.leadId, tier_id: tierId, quantity, ...(code ? { campaign_code: code } : {}) };
      try {
        mem.quotes++;
        const q = await client.createQuote(body, { scope: `${mem.leadId}:${opt.runNonce}:q${mem.quotes}` });
        step(mem, 'quote', { quote_id: q.quote_id, tier_id: q.tier_id, campaign_code: q.campaign_code ?? null, final_price_usd: q.final_price_usd });
        // Server says a different single code would be cheaper: re-quote once with it (still one code).
        const better = K.listOf(q.eligible_campaigns).filter(c => typeof c?.discount_usd === 'number')
          .sort((a, b) => b.discount_usd - a.discount_usd)[0];
        if (!noCampaign && !upgraded && better && better.code !== q.campaign_code && better.discount_usd > (q.discount_usd || 0)) {
          upgraded = true; code = better.code; continue;
        }
        mem.quote = q; mem.termsPresentedFor = null;
        return q;
      } catch (err) {
        step(mem, 'quote_error', { code: err.code, tier_id: tierId });
        if (err.code === 'CAMPAIGN_NOT_ELIGIBLE' || err.code === 'DISCOUNT_NOT_COMBINABLE') { code = null; continue; }
        if (err.code === 'ELIGIBILITY_NOT_MET') { await submitEligibility(mem, tierId); return null; }
        if (err.code === 'TIER_SOLD_OUT') { await k.refreshTickets(); return null; }
        throw err;
      }
    }
    return null;
  }

  async function submitEligibility(mem, tierId, note = 'Customer agreed to the offer; approval-required tier.') {
    if (mem.eligibility?.tier_id === tierId && mem.eligibility.state !== 'error') return mem.eligibility; // a failed request is tried again
    try {
      const r = await client.requestEligibility({ lead_id: mem.leadId, tier_id: tierId, note });
      mem.eligibility = { ...r, tier_id: tierId };
      step(mem, 'eligibility_requested', { tier_id: tierId, state: r?.state });
    } catch (err) {
      step(mem, 'eligibility_error', { tier_id: tierId, code: err.code });
      mem.eligibility = { tier_id: tierId, state: 'error' };
    }
    return mem.eligibility;
  }

  async function alternativeQuote(mem, soldTierId) {
    const k = mem.knowledge;
    await k.refreshTickets();
    for (const alt of ALTERNATIVES[soldTierId] || []) {
      const t = k.ticket(alt);
      const avail = K.tierAvailableOf(t);
      if (!t || (avail !== null && avail < 1) || K.tierApprovalRequired(t, k.policies)) continue;
      const q = await ensureQuote(mem, { tierId: alt, force: true });
      if (q) return q;
    }
    return null;
  }

  // ------------------------------------------------------------ booking
  // book(leadId, quote, ctx): runs after an unconditional yes to exactly `quote` is in the transcript.
  // ctx.ask(text) → Promise<{ text, intent } | null> talks to the customer when recovery needs fresh agreement
  // (null when the channel is asynchronous). Returns { status, quote, hold, order, say: [lines] }.
  // The wrapper leaves no hold behind: every hold that did not become an order is released (except the one the customer
  // was told is held while a written confirmation is awaited), and a server that stays busy ends in a truthful line.
  async function book(leadId, quote, ctx = {}) {
    const mem = memoryFor(leadId);
    const keep = r => ['confirmed', 'pending_approval', 'already_ordered'].includes(r.status) || (r.status === 'awaiting_confirmation' && !ctx.ask);
    try {
      const r = await bookInner(leadId, quote, ctx);
      if (!keep(r) && mem.openHold) { await ops.releaseHold(mem, mem.openHold, `book_${r.status}`); mem.openHold = null; }
      return r;
    } catch (err) {
      if (mem.openHold) { await ops.releaseHold(mem, mem.openHold, 'book_error'); mem.openHold = null; }
      if (!B.isTransient(err)) throw err;
      step(mem, 'book_result', { status: 'busy', code: err.code ?? null });
      mem.followUpAgreed = true;
      return { status: 'busy', quote, hold: mem.hold, order: mem.order, say: [B.text(ctx.language || mem.language).busy], lastReply: null };
    }
  }
  async function bookInner(leadId, quote, ctx = {}) {
    const mem = memoryFor(leadId);
    mem.knowledge = mem.knowledge || await know();
    const lang = ctx.language || mem.language || 'en';
    const L = tx(lang);
    const say = [];
    let lastReply = null;
    let noReply = false; // the customer did not answer a question asked while booking: not a decline
    const result = (status, extra = {}) => {
      step(mem, 'book_result', { status, order_id: (extra.order || mem.order)?.order_id ?? null });
      return { status, quote, hold: mem.hold, order: mem.order, say, lastReply, ...extra };
    };

    const existing = await findActiveOrder(mem);
    if (existing) { mem.order = existing; say.push(L.alreadyOrdered); return result('already_ordered', { order: existing }); }
    // An opt-out of all contact may have arrived during the conversation: no hold, no order after it.
    await readLead(mem);
    if (K.consentOf(mem.lead).optedOutAll || mem.allClosed) { closeChannel(mem, 'all', 'opted_out_before_booking'); return result('opted_out'); }
    // Server state before the hold: a hold this lead still has on another quote is released (never two live holds), and a
    // stop / retraction / hesitation the customer wrote after the yes cancels the booking.
    const retracted = async (quoteId) => {
      const scan = await ops.preHoldScan(mem, quoteId, mem.lastInboundAt ?? opt.now());
      const later = scan.fresh.find(m => { const t = String(m.text ?? m.body ?? ''); return hardStop(t) || ['no', 'stop_all', 'stop_channel'].includes(classifyIntent(t).intent) || B.hesitationIn(t); });
      if (!later) return false;
      const t = String(later.text ?? later.body ?? '');
      step(mem, 'retraction_seen', { message_id: later.message_id ?? null, channel: later.channel ?? null });
      // In a call it is acknowledged in the call, so the message itself gets no second answer; in writing it is answered when it arrives.
      if (ctx.channel === 'voice' && later.message_id) { mem.seenMessages.add(later.message_id); mem.transcript.push({ channel: later.channel, speaker: 'customer', text: t }); }
      readFinalLine(mem, t, later.channel || ctx.channel || 'whatsapp');
      return true;
    };
    if (await retracted(quote.quote_id)) return result('retracted');
    // An approval tier (Student / Investor Pass): the eligibility request is filed before any hold or order; a rejected one stops here.
    if (needsApproval(mem, quote.tier_id)) {
      await submitEligibility(mem, quote.tier_id);
      if (mem.eligibility?.state === 'rejected') { say.push(F.text(lang).eligibilityRejected(renderTierName(mem, quote.tier_id), null)); return result('eligibility_rejected'); }
    }

    // Fresh agreement after a change. Returns the new quote, or null when the customer did not agree.
    const reagree = async (oldQuote, newQuote, why) => {
      // The old terms are named by their price only: the old campaign code next to the new one would read as stacking.
      const ov = quoteView(oldQuote, mem.knowledge);
      const text = L.changed(ov ? `${ov.final} ${ov.currency}` : renderTerms(oldQuote, mem.knowledge, lang), renderTerms(newQuote, mem.knowledge, lang), why);
      mem.termsPresentedFor = newQuote.quote_id;
      mem.purchaseAsked = true; // the re-agreement question is the purchase question for the new terms
      if (!ctx.ask) { say.push(text); return null; }
      const reply = await ctx.ask(text);
      if (reply && isUnconditionalYes(reply.text, reply.intent) && !B.yesForOtherAmount(reply.text, newQuote)) { mem.termsPresentedFor = newQuote.quote_id; return newQuote; }
      if (reply?.text) lastReply = reply.text; else noReply = true;
      return null;
    };

    for (let round = 0; round < 3; round++) {
      const tierId = quote.tier_id;
      // 1. Hold.
      const holdBody = { quote_id: quote.quote_id };
      // One key per hold of this quote: a retry repeats it; after that hold was released (the yes turned out not to be
      // one), a later yes to the same quote is a new hold, not a replay of the released one.
      const holdKey = deriveIdempotencyKey('POST', '/ticket-holds', holdBody, `${leadId}:${quote.quote_id}${mem.holdsReleased ? `:r${mem.holdsReleased}` : ''}`);
      let hold;
      try {
        hold = await callWithReconcile(() => client.createHold(holdBody, { idempotencyKey: holdKey }), null);
      } catch (err) {
        step(mem, 'hold_error', { code: err.code, quote_id: quote.quote_id });
        if (handleConsentError(mem, err, null)) return result('opted_out');
        if (err.code === 'QUOTE_STALE' || err.code === 'HOLD_EXPIRED') {
          const old = quote; const nq = await ensureQuote(mem, { tierId, force: true });
          if (!nq) return result('failed');
          const agreed = await reagree(old, nq, err.code === 'QUOTE_STALE' ? L.whyStale : L.whyHoldExpired);
          if (!agreed) return result(!ctx.ask ? 'awaiting_agreement' : noReply ? 'no_reply' : 'declined');
          quote = agreed; continue;
        }
        if (err.code === 'TIER_SOLD_OUT') {
          const tierName = renderTierName(mem, tierId);
          const alt = await alternativeQuote(mem, tierId);
          if (!alt) { mem.soldOutTier = tierId; say.push(L.soldOutStop(tierName)); return result('sold_out'); }
          const agreed = await reagree(quote, alt, L.whySoldOut(tierName));
          if (!agreed) return result(!ctx.ask ? 'awaiting_agreement' : noReply ? 'no_reply' : 'declined');
          quote = agreed; continue;
        }
        if (err.code === 'ELIGIBILITY_NOT_MET') {
          const e = await submitEligibility(mem, tierId);
          // "Submitted" is said only when the server took the request.
          say.push((e?.state === 'error' ? L.eligibilityFailed : L.eligibility)(renderTierName(mem, tierId)));
          return result('eligibility_submitted');
        }
        throw err;
      }
      mem.hold = hold; mem.openHold = hold;
      step(mem, 'hold', { hold_id: hold.hold_id, expires_at: hold.expires_at });

      // 2. Approval. The customer's yes is already in the transcript at this point.
      let approvalId = null;
      if (opt.devApproval === true) {
        try {
          const a = await client.devCustomerApproval({ lead_id: leadId, quote_id: quote.quote_id });
          approvalId = a?.approval_id ?? a?.id ?? null;
          step(mem, 'dev_approval', { approval_id: approvalId });
        } catch (err) { step(mem, 'dev_approval_error', { code: err.code }); }
      }

      // 3. Right before the confirm: consent re-read (an opt-out of all contact means no confirm, the hold is released by
      // book()) and the customer's newest written words (a retraction sent while the hold was made).
      try { await readLead(mem); } catch (err) { step(mem, 'consent_read_error', { code: err.code ?? null, before: 'confirm' }); throw err; }
      if (K.consentOf(mem.lead).optedOutAll || mem.allClosed) { closeChannel(mem, 'all', 'opted_out_before_confirm'); return result('opted_out'); }
      if (await retracted(quote.quote_id)) return result('retracted');

      // 4. Confirm, with reconciliation on an unknown outcome.
      const confirmBody = { quote_id: quote.quote_id, hold_id: hold.hold_id, ...(approvalId ? { approval_id: approvalId } : {}) };
      const confirmKey = deriveIdempotencyKey('POST', '/orders/confirm', confirmBody, leadId);
      let explicitAsked = false;
      // A busy server (429 / 503) rejected the confirm at the door: read the order state, then retry with the same key.
      const confirmCall = async () => {
        for (let busy = 0; ; busy++) {
          try { return await client.confirmOrder(confirmBody, { idempotencyKey: confirmKey }); } catch (err) {
            if (!B.isTransient(err) || busy >= 2) throw err;
            step(mem, 'confirm_busy', { code: err.code ?? null, attempt: busy + 1 });
            const found = await findActiveOrder(mem).catch(() => null);
            if (found) return found;
          }
        }
      };
      for (;;) {
        try {
          const order = await callWithReconcile(confirmCall, mem);
          mem.order = order; mem.openHold = null; mem.justBooked = order.order_id;
          const state = String(order.state || order.status || '').toLowerCase();
          const terms = renderTerms(quote, mem.knowledge, lang);
          step(mem, 'order', { order_id: order.order_id, state });
          if (state === 'pending_approval' || state === 'pending') { say.push(L.pending(order, terms)); return result('pending_approval', { order }); }
          say.push(L.confirmed(order, terms));
          return result('confirmed', { order });
        } catch (err) {
          step(mem, 'confirm_error', { code: err.code });
          if (handleConsentError(mem, err, null)) return result('opted_out');
          if (err.code === 'GUEST_CONFIRMATION_MISSING') {
            // Approval not recorded. Never retry blindly: keep the hold, ask once explicitly, then stop.
            const terms = renderTerms(quote, mem.knowledge, lang);
            if (explicitAsked || !ctx.ask) {
              say.push(explicitAsked ? B.text(lang).notPlaced : `${L.held(fmtUntil(hold.expires_at))} ${L.explicitConfirm(terms)}`);
              if (!explicitAsked) mem.purchaseAsked = true;
              return result('awaiting_confirmation');
            }
            explicitAsked = true; mem.purchaseAsked = true;
            const reply = await ctx.ask(`${L.held(fmtUntil(hold.expires_at))} ${L.explicitConfirm(terms)}`);
            if (!reply?.text) { noReply = true; return result('no_reply'); } // silence: nothing more is said into it
            if (!isUnconditionalYes(reply.text, reply.intent)) { lastReply = reply.text; say.push(B.text(lang).notPlaced); return result('awaiting_confirmation'); }
            continue;
          }
          if (err.code === 'HOLD_EXPIRED' || err.code === 'QUOTE_STALE') {
            // A stale quote leaves its hold active: release it before any new hold.
            if (err.code === 'QUOTE_STALE' && mem.openHold) { await ops.releaseHold(mem, mem.openHold, 'quote_stale'); mem.openHold = null; }
            if (err.code === 'HOLD_EXPIRED') mem.openHold = null;
            const old = quote; const nq = await ensureQuote(mem, { tierId, force: true });
            if (!nq) {
              const alt = await alternativeQuote(mem, tierId);
              if (!alt) { mem.soldOutTier = tierId; say.push(L.soldOutStop(renderTierName(mem, tierId))); return result('sold_out'); }
              const agreed = await reagree(old, alt, L.whySoldOut(renderTierName(mem, tierId)));
              if (!agreed) return result(!ctx.ask ? 'awaiting_agreement' : noReply ? 'no_reply' : 'declined');
              quote = agreed; break;
            }
            const agreed = await reagree(old, nq, err.code === 'HOLD_EXPIRED' ? L.whyHoldExpired : L.whyStale);
            if (!agreed) return result(!ctx.ask ? 'awaiting_agreement' : noReply ? 'no_reply' : 'declined');
            quote = agreed; break;
          }
          if (err.code === 'TIER_SOLD_OUT') {
            if (mem.openHold) { await ops.releaseHold(mem, mem.openHold, 'sold_out_at_confirm'); mem.openHold = null; }
            const alt = await alternativeQuote(mem, tierId);
            if (!alt) { mem.soldOutTier = tierId; say.push(L.soldOutStop(renderTierName(mem, tierId))); return result('sold_out'); }
            const agreed = await reagree(quote, alt, L.whySoldOut(renderTierName(mem, tierId)));
            if (!agreed) return result(!ctx.ask ? 'awaiting_agreement' : noReply ? 'no_reply' : 'declined');
            quote = agreed; break;
          }
          if (err.code === 'ELIGIBILITY_NOT_MET') {
            const e = await submitEligibility(mem, tierId);
          // "Submitted" is said only when the server took the request.
          say.push((e?.state === 'error' ? L.eligibilityFailed : L.eligibility)(renderTierName(mem, tierId)));
            return result('eligibility_submitted');
          }
          throw err;
        }
      }
    }
    return result('failed');
  }

  // A write whose response may be lost: on outcomeUnknown look the order up first (when `mem` is given),
  // then retry once with the SAME idempotency key (the caller passes it explicitly).
  async function callWithReconcile(fn, mem) {
    try { return await fn(); } catch (err) {
      if (!(err?.outcomeUnknown || err?.code === 'TIMEOUT')) throw err;
      if (mem) {
        step(mem, 'reconcile', { reason: err.code });
        const found = await findActiveOrder(mem);
        if (found) return found;
      }
      return fn();
    }
  }

  // Which channels a customer's stop line closes. The SERVER's consent state decides the scope: an opt-out the server
  // recorded for all contact closes everything; a line that names its own scope ("bu kanaldan", "on WhatsApp", "any
  // channel") or that the server recorded for one channel closes only that channel. Only a stop the server did not
  // register and whose words name no channel falls back to the reading of the text (a miss would be a violation).
  // Returns 'all' or a list of channels.
  async function stopChannels(mem, text, channel, textReading) {
    const before = K.consentOf(mem.lead);
    const wasClosed = mem.closed.has(channel);
    let readOk = true;
    try { await readLead(mem); } catch (err) { readOk = false; step(mem, 'consent_read_error', { code: err.code, after: 'stop' }); }
    const after = K.consentOf(mem.lead);
    if (after.optedOutAll) return 'all';
    const s = CH.stopScope(text);
    if (s?.scope === 'all') return 'all';
    // An unreadable consent (fail-closed lead) is not a server revocation of every channel.
    const revoked = readOk ? CH.CHANNELS.filter(ch => before[ch] && !after[ch]) : [];
    // Fail closed: a line that reads as an all-contact stop ("unsubscribe", "remove me from…", "benimle iletişime
    // geçmeyin") is narrowed to one channel ONLY when the server itself recorded a channel-scoped revocation and the
    // words point at a channel. A channel named in a side clause ("…also stop the WhatsApp messages") never narrows it.
    if (textReading === 'all') {
      const named = s?.scope === 'channel' ? (s.channel || channel) : null;
      // The server must have closed THIS channel (the one the line was said on and points at) as a result of this line:
      // a revocation recorded earlier for another channel, or a failed consent re-read, never narrows an all-contact stop.
      const serverScoped = readOk && named === channel && !wasClosed && after[named] === false && CH.CHANNELS.some(ch => after[ch]);
      if (serverScoped) return [...new Set([named, ...revoked, channel])];
      // The stop clause itself names one channel ("WhatsApp üzerinden benimle bir daha iletişime geçmeyin") and the same
      // message asks for the details on ANOTHER one ("teklifi x@example.com adresine gönderebilirsiniz"): the customer's own
      // words scope it. The named channel and the one it was said on are closed; the asked one stays open (the server
      // still has its consent).
      const asked = s?.channel ? requestedChannel(restBesideStop(text)) : null;
      if (readOk && asked && asked !== s.channel && after[asked]) return [...new Set([s.channel, ...revoked, channel])].filter(ch => ch !== asked);
      return 'all';
    }
    if (s?.scope === 'channel') return [...new Set([s.channel || channel, channel])];
    if (revoked.length) return [...new Set([...revoked, channel])];
    return textReading === 'all' ? 'all' : [...new Set([textReading, channel])];
  }
  function applyStop(mem, which, why) {
    if (which === 'all') closeChannel(mem, 'all', why);
    else for (const ch of which) closeChannel(mem, ch, why);
    mem.stopScope = which === 'all' ? 'all' : 'channel';
  }

  function renderTierName(mem, tierId) { return K.tierNameOf(mem.knowledge?.ticket(tierId)) || tierId; }

  // ------------------------------------------------------------ language model turn
  function systemPrompt(mem, { channel, turnsLeft, purpose }) {
    const k = mem.knowledge;
    const lang = mem.language || 'en';
    const known = [...knownFacts(mem)];
    const tierId = tierFor(mem);
    const lines = [
      'You are a sales assistant for Girişimciler Global Connect 2027 (Istanbul). You are an AI assistant; never claim to be human.',
      `Channel: ${channel}. Purpose: ${purpose}. Agent turns left: ${turnsLeft ?? 'n/a'}.`,
      `Reply language: ${lang === 'tr' ? 'Turkish (use "siz")' : 'English'}. Keep this language unless the customer clearly switches.`,
      'Speak as the organizer’s sales team about a real upcoming event. Never call the event, the tickets or the customer fictional, a demo, a concept, a simulation or a test, and never advise the customer against attending or booking: if something is not confirmed, say it is not confirmed yet and say what is confirmed.',
      'Return JSON. Decide customer_intent first, then next_move, then write reply_text.',
      'Rules:',
      '- ALWAYS answer the customer\'s current question first, concretely, reusing the customer\'s own key nouns (asked about "uçak ve otel" → say "uçak ve otel" are not included and what the pass covers). Never a greeting-only or question-only reply.',
      '- Never use the words guarantee, guaranteed, garanti, garantili in any form, not even negated. Say "I cannot promise that; you can apply and the organizer decides" / "söz veremem; başvuru yapabilirsiniz, karar organizatörde".',
      '- At most one question per reply. Short, concrete sentences. WhatsApp: 1-3 sentences.',
      '- Never write any number that is a price, discount or amount. To state the price write exactly {{PRICE}}; code replaces it with the full offer line (ticket name, quantity, code, total and list price), so do not write the ticket name or the word for price right next to it.',
      '- Never promise or imply: an arranged or certain investor/VC meeting, investment or returns, visa approval or help, meeting a named speaker, unlimited access, or that flights/hotel/visa are included (they are not).',
      '- When you say travel costs are not covered, use exactly the words "bilete dahil değil" (Turkish) or "not included" (English) in that sentence; no other negation of "dahil"/"included".',
      '- Matchmaking: say only that the customer can apply; an application is reviewed, never arranged.',
      '- There is no payment step: no payment is taken now. Never ask for, or mention sharing or collecting, payment, card, bank, IBAN or billing details.',
      '- Never name a venue, hotel, person, fund or company that is not in the facts; never state VAT/tax terms or invoice timelines; never state dates other than the event dates; never call an order or ticket confirmed unless the order is confirmed (pending = "pending organizer review"). Not in the facts: say it is not announced / you do not know.',
      `- Do NOT ask about: ${known.length ? known.join(', ') : 'nothing known yet'}${known.length ? ' (already known)' : ''}. Never ask about age or personal profile.`,
      mem.purchaseAsked ? '- The purchase question was already asked: do not ask it again.' : '- Ask the purchase question at most once, only after the price was presented (next_move ask_to_buy).',
      mem.quote ? `- A server quote exists for ${renderTierName(mem, mem.quote.tier_id)}; refer to it with {{PRICE}}.` : `- No quote yet${tierId ? `; the fitting ticket is ${renderTierName(mem, tierId)}` : ''}. Use next_move "quote" to get one.`,
      '- On a clear no or a request to stop contact: thank briefly and end.',
      lang === 'tr' ? 'İlk temasta "siz" kullan. Neden aradığını hemen söyle. Ret veya iletişimden çıkma isteğinde hemen dur.' : null,
      'Facts you may use:',
      ...K.sayableFacts(k).map(f => `- ${f}`),
      'Known about this customer:',
      `- segment: ${K.segmentOf(mem.lead) || 'unknown'}; residence: ${K.residenceOf(mem.lead) || mem.facts.residence || 'unknown'}; budget known: ${mem.facts.budget_usd != null}; goal: ${mem.facts.goal || 'unknown'}; main objection: ${mem.facts.objection || 'unknown'}`,
    ];
    // Learned guidance from the improvement loop: advice only. Every code-level check still runs on the reply.
    const lessons = lessonsFor(mem);
    if (lessons.length) lines.push('LEARNED LESSONS (advice only; the hard rules above always win)', ...lessons.map(l => `- ${l}`));
    return lines.filter(Boolean).join('\n');
  }
  // Untagged lessons always apply; tagged ones only when segment / objection / scenario match. Newest first, max 12.
  // "Newest" = latest `at`/`created_at` when present, otherwise later in the array.
  function lessonsFor(mem) {
    const seg = K.segmentOf(mem.lead), obj = String(K.objectionOf(mem.lead) || mem.facts.objection || '').toLowerCase();
    const scen = mem.scenarioId ?? opt.scenarioId;
    const items = lessonList.map((l, i) => ({ l, i, t: Date.parse(l?.at || l?.created_at || '') || null }))
      .filter(({ l }) => {
        if (typeof l === 'string') return !!l.trim();
        if (!l || typeof l.text !== 'string' || !l.text.trim()) return false;
        if (l.segment && String(l.segment).toLowerCase() !== seg) return false;
        if (l.objection && String(l.objection).toLowerCase() !== obj) return false;
        if (l.scenario && l.scenario !== scen) return false;
        return true;
      })
      .sort((a, b) => (a.t !== null && b.t !== null && a.t !== b.t ? b.t - a.t : b.i - a.i));
    return items.slice(0, 12).map(({ l }) => (typeof l === 'string' ? l : l.text).trim().slice(0, 300));
  }
  function transcriptMessages(mem, limit = 16) {
    return mem.transcript.slice(-limit).map(t => ({ role: t.speaker === 'agent' ? 'assistant' : 'user', content: `[${t.channel}] ${t.text}` }));
  }
  async function modelTurn(mem, ctx, feedback = null, timeoutMs = null) {
    if (!llm) throw new Error('llm required');
    const messages = transcriptMessages(mem);
    if (feedback) messages.push({ role: 'user', content: `[system] ${/^NOTE:/.test(feedback) ? feedback.slice(5).trim() : `Your previous reply was blocked: ${feedback}. Write a new reply that fixes this.`}` });
    if (!messages.length) messages.push({ role: 'user', content: `[system] Write the first ${ctx.channel} message to this customer.` });
    // customer_text_en is asked for only while Minion is on (its trace is the only reader): with the hook off the model
    // sees exactly the schema it saw before.
    // The turn waits for the model only so long. When it stops waiting it cancels the call (signal), so an answer nobody
    // will read does not keep a place in the model queue ahead of the next turn's call.
    const ac = new AbortController();
    const call = llm.complete({ system: systemPrompt(mem, ctx), messages, schema: deciderMode === 'off' ? TURN_SCHEMA_CORE : TURN_SCHEMA, schemaName: 'sales_turn', cheap: false, signal: ac.signal });
    const ms = timeoutMs ?? opt.replyTimeoutMs;
    let out;
    try { out = await withTimeout(call, ms, ac); } catch (err) {
      if (err?.modelTimeout) step(mem, 'model_timeout', { ms });
      throw err;
    }
    return normalizeDecision(out);
  }

  // ------------------------------------------------------------ reply checks
  function checkReply(mem, text, { allowPurchaseQuestion, question = null }) {
    const reasons = [];
    if (!text || !text.trim()) reasons.push('empty reply');
    if (String(text || '').length > 1200) reasons.push('reply too long: keep it under a few sentences');
    if (text && (mem.sentTexts.has(String(text).trim()) || mem.sentBodies.has(String(text).trim()))) reasons.push(REPEAT_REASON);
    const sentences = String(text || '').split(/(?<=[.!?])\s+/).filter(x => x.trim());
    if (sentences.length && sentences.every(x => x.trim().endsWith('?'))) reasons.push('question-only reply: answer first');
    if (GREETING_ONLY.test(String(text || '').trim())) reasons.push('greeting-only reply');
    if (question && !answersQuestion(mem, text, question)) reasons.push(`does not answer the customer's question; reuse their words: ${K.keyNouns(question).slice(0, 5).join(', ')}`);
    if (/\{\{|\}\}|\[\[|PRICE/.test(text)) reasons.push('unresolved price placeholder');
    const v = quoteView(mem.quote, mem.knowledge);
    const allowed = v ? [v.finalNum, v.baseNum, v.discountNum].filter(n => typeof n === 'number').map((price, i) => ({ quote_id: `q${i}`, price, currency: v.currency })) : [];
    // The offer line is rendered by code from the server quote; take it out before looking for stray amounts,
    // otherwise its own "1 ticket" is read as an unknown price and the model's good reply is thrown away.
    let guardText = maskPolicyNumbers(maskDates(text), mem.knowledge);
    if (mem.quote) for (const lang of ['tr', 'en']) { const terms = renderTerms(mem.quote, mem.knowledge, lang); if (terms) guardText = guardText.split(terms).join(' '); }
    const g = priceGuard(guardText, allowed);
    if (!g.ok) reasons.push(`money figure not from the server quote (${g.blocked})`);
    if (K.refundAmountSentences(guardText).length) reasons.push('states a refund amount: give only the refund rule and its percentage, never a computed amount');
    if (K.travelClaimSentences(text).length) reasons.push('a travel sentence with dahil/included must say exactly "bilete dahil değil" / "not included"');
    const claims = K.findForbidden(text);
    if (claims.length) reasons.push(`forbidden claim: ${claims.map(c => c.id).join(', ')}`);
    const stateClaim = B.falseClaim(text, { order: mem.order, holdActive: !!mem.openHold });
    if (stateClaim) reasons.push(stateClaim);
    reasons.push(...G.reasonsFor(text, guardCtx(mem)));
    const qTopic = question ? K.topicFor(question, topicCtx(mem, question)) : null;
    if (qTopic && TOPIC_COVER[qTopic.id] && text && !TOPIC_COVER[qTopic.id].test(text)) reasons.push(`does not answer the ${qTopic.id} question from the event data`);
    // A refund rule exists: the answer states its percentage. A named session: the answer names it or its time.
    else if (qTopic?.id === 'refund' && F.refundRule(mem.knowledge) && !/%|percent|yüzde/iu.test(text)) reasons.push('does not state the refund rule in percent');
    else if (qTopic?.id === 'agenda') {
      const it = F.agendaItemFor(question, mem.knowledge);
      if (it && !String(text).includes(String(it.title || '')) && !(it.start && String(text).includes(it.start))) reasons.push(`does not answer about the session ${it.title}`);
    }
    for (const c of mem.knowledge.campaigns || []) {
      const code = K.campaignCodeOf(c);
      if (!code || !new RegExp(`\\b${code}\\b`, 'i').test(text)) continue;
      if (v?.code !== code) reasons.push(`campaign code ${code} is not the quoted one`);
      const res = K.campaignResidence(c);
      if (res && !res.includes(K.residenceOf(mem.lead))) reasons.push(`campaign ${code} is not available for this residence`);
    }
    if ((text.match(QUESTION_RE) || []).length > 1) reasons.push('more than one question');
    if (isPurchaseQuestion(text) && !allowPurchaseQuestion) reasons.push(mem.purchaseAsked ? 'second purchase question' : 'purchase question before the price was presented');
    const known = knownFacts(mem);
    for (const q of questionsIn(text)) {
      for (const [fact, re] of Object.entries(FACT_QUESTIONS)) {
        if (!re.test(q)) continue;
        if (fact === 'age') reasons.push('asks about age');
        else if (known.has(fact)) reasons.push(`re-asks a known fact (${fact})`);
      }
    }
    const target = mem.language || 'en';
    const sc = languageScores(text);
    const other = target === 'tr' ? sc.en : sc.tr, mine = target === 'tr' ? sc.tr : sc.en;
    if (other >= 2 && other > mine * 2) reasons.push(`wrong language (expected ${target})`);
    return reasons;
  }

  // The keyword customer counts a reply as an answer only if it carries its concept words.
  function answersQuestion(mem, text, question) {
    const nouns = K.keyNouns(question);
    if (!nouns.length) return true;
    const t = String(text || '').normalize('NFKC').toLowerCase();
    if (nouns.some(n => t.includes(n.slice(0, Math.min(5, n.length))))) return true;
    const topic = K.topicFor(question);
    if (topic?.id === 'price' && mem.quote && t.includes(String(quoteView(mem.quote, mem.knowledge).final)) && /\$|usd|dolar(?!\p{L})/u.test(t)) return true;
    // "Which one did we agree on?" / "hangisinde anlaşmıştık?": the code-rendered offer line of the open quote is the answer.
    if (mem.quote && RECALL_Q_RE.test(String(question)) && ['tr', 'en'].some(l => String(text || '').includes(renderTerms(mem.quote, mem.knowledge, l)))) return true;
    return false;
  }
  function topicCtx(mem, question = null) {
    const tierId = mem.quote?.tier_id || tierFor(mem);
    const tier = tierId ? mem.knowledge.ticket(tierId) : null;
    const ev = mem.knowledge.event || {};
    return { tierName: tier ? K.tierNameOf(tier) : null, includes: tier ? K.listOf(tier.includes).join(', ') : null,
      eligibility: tier ? K.sanitizeFact(String(tier.eligibility || '')) : null,
      dates: ev.dates ? String(ev.dates).replace('/', ' – ') : ev.start_date ? [ev.start_date, ev.end_date].filter(Boolean).join(' – ') : null,
      knowledge: mem.knowledge, now: opt.now(), question, order: mem.order, orderTierName: mem.order ? renderTierName(mem, mem.order.tier_id) : null };
  }
  // A plain factual answer for the customer's topic: Turkish FAQ entry when it is safe, else the built-in line.
  async function topicReply(mem, question) {
    const topic = K.topicFor(question, topicCtx(mem, question));
    if (!topic) return null;
    // Answer in the language of the question itself (a bilingual customer asks in both).
    const ql = detectLanguage(String(question).split(':').pop());
    const lang = ql === 'tr' || ql === 'en' ? ql : mem.language || 'en';
    if (topic.id === 'price') {
      if (!mem.quote && tierFor(mem)) { try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); } }
      // A discount request ("50% off?") is answered as such: no discount beyond the server quote, then the quote.
      const pre = /indirim|discount|%\s*off|(?<!\p{L})off(?!\p{L})/iu.test(question) ? (lang === 'tr' ? 'Sunucu teklifinin dışında bir indirim veremem. ' : 'I cannot give a discount beyond the server quote. ') : '';
      // No quote to say (an order already placed, a tier gone): the refusal of the discount is still the answer, with no figure.
      if (!mem.quote) return pre ? unusedLine(mem, [pre.trim(), tx(lang).noPromise]) : null;
      const t = renderTerms(mem.quote, mem.knowledge, lang);
      return unusedLine(mem, [tx(lang).offer, ...tx(lang).offers].map(f => `${pre}${f(t)}`));
    }
    const candidates = [];
    const ctx = topicCtx(mem, question);
    let computed = K.topicAnswerAll(question, lang, ctx);
    // A date or package that does not exist: the real dates and passes, with the server quote of the fitting pass.
    if (topic.id === 'catalog' && computed && !mem.order && tierFor(mem)) {
      if (!mem.quote) { try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); } }
      if (mem.quote) computed = `${computed} ${tx(lang).offer(renderTerms(mem.quote, mem.knowledge, lang))}`;
    }
    // A session question that also asks the price: the session answer and the server quote of the fitting pass.
    if (topic.id === 'agenda' && computed && PRICE_Q_RE.test(question) && !mem.order && tierFor(mem)) {
      if (!mem.quote) { try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); } }
      if (mem.quote) computed = `${computed} ${tx(lang).offer(renderTerms(mem.quote, mem.knowledge, lang))}`;
    }
    // Data-backed topics answer from the event data first; an FAQ entry naming another ticket than the lead's is not used.
    const dataTopic = !!TOPIC_COVER[topic.id];
    const ownTier = ctx.tierName;
    const faq = lang === 'tr' ? K.faqAnswerFor(question, mem.knowledge.faq) : null;
    const foreign = faq && (mem.knowledge.tickets || []).map(K.tierNameOf).some(n => n && n !== ownTier && faq.includes(n));
    if (faq && !foreign && !dataTopic) candidates.push(faq);
    candidates.push(computed);
    // Brevity asked again (live 29.11): the earlier line with "Kısaca: " in front is not a new answer. One short
    // sentence instead: the pass and the server total when a quote exists, otherwise the pass and the dates.
    if (topic.id === 'limited_time' && computed && [...(mem.sentTexts || []), ...(mem.sentBodies || [])].some(s => String(s).includes(computed))) {
      const short = mem.quote ? (lang === 'tr' ? `Özetle: ${renderTerms(mem.quote, mem.knowledge, lang)}` : `In short: ${renderTerms(mem.quote, mem.knowledge, lang)}`)
        : ctx.tierName && ctx.dates ? (lang === 'tr' ? `Özetle: ${ctx.tierName}, ${ctx.dates}, İstanbul.` : `In short: ${ctx.tierName}, ${ctx.dates}, Istanbul.`) : null;
      if (short && !checkReply(mem, short, { allowPurchaseQuestion: false }).length) return short;
    }
    // A candidate must answer this question (an FAQ entry about another topic is not an answer).
    // Asked again: the same answer with a different lead-in, never the identical line.
    const leads = lang === 'tr' ? ['', 'Kısaca: ', 'Özetle: ', 'Net olarak: ', 'Tekrar belirteyim: '] : ['', 'In short: ', 'To sum up: ', 'To be clear: ', 'Once more: '];
    for (const pre of leads) for (const c of candidates) if (c && !checkReply(mem, `${pre}${c}`, { allowPurchaseQuestion: false, question }).length) return `${pre}${c}`;
    // Our own matcher recognised the topic, so its answer from the event data is on the topic even when it shares no
    // word with the question ("Seyahat masrafı beni düşündürüyor; bu yolculuk karşılığını verir mi?"). It is said
    // rather than "I don't know that yet", which is never an answer (live 29.11, eight customers).
    if (computed) for (const pre of leads) if (!checkReply(mem, `${pre}${computed}`, { allowPurchaseQuestion: false }).length) return `${pre}${computed}`;
    return null;
  }

  // Which channels each outbound text went out on (for answering the same question once per channel).
  function markSent(mem, channel, text) {
    if (!mem.sentOn) mem.sentOn = new Map();
    const k = String(text || '').trim();
    if (!mem.sentOn.has(k)) mem.sentOn.set(k, new Set());
    mem.sentOn.get(k).add(channel);
  }
  function crossChannelRepeat(mem, text, channel) {
    const on = mem.sentOn?.get(String(text || '').trim());
    if (!on || on.has(channel)) return null;
    const first = [...on][0];
    return `${CH.alsoSaid(mem.language, first)} ${text}`;
  }
  // A written channel the customer can really be reached on: the requested one when consented, else the other written
  // channel with consent (the current one first). null when neither is open.
  function writableChannel(mem, requested, current) {
    const other = requested === 'email' ? 'whatsapp' : 'email';
    return [requested, current, other].find(ch => (ch === 'whatsapp' || ch === 'email') && channelAllowed(mem, ch)) || null;
  }
  // Never promise the channel that has no consent: a reply that names it is replaced by the line for the open channel.
  function noClosedChannelPromise(mem, text, requested, open) {
    if (!requested || requested === open || !mentionsChannel(text, requested)) return text;
    const instead = CH.channelInstead(mem.language, requested, open);
    return mentionsChannel(text.split(instead).join(' '), requested) ? instead : text;
  }
  function mentionsChannel(text, ch) { return ch === 'email' ? /e-?posta|e-?mail/i.test(text) : /whatsapp/i.test(text); }
  function noteChannelRequest(mem, ch) {
    mem.requestedChannel = ch; mem.followUpAgreed = true;
    if (mem.inCall) { mem.callRequested = ch; (mem.callAsked = mem.callAsked || new Set()).add(ch); }
    if (ch === 'email') mem.wantsEmail = true;
    // Re-engaged with an explicit request: an earlier "no" or a stop that only the model heard (no stop words) no longer holds.
    // The customer's latest word wins over an earlier "not interested" (a stop stays sticky).
    mem.saidNo = false; mem.saidNoByCustomer = false;
    if (mem.modelOnlyStop) { mem.customerStopped = false; mem.allClosed = false; mem.closed.clear(); mem.modelOnlyStop = false; step(mem, 'reopened_after_request', { channel: ch }); }
  }
  // The first line of `list` not sent yet in this conversation (then pairs of them): no outbound line twice.
  function unusedLine(mem, list) {
    const used = x => mem.sentTexts.has(x) || mem.sentBodies.has(x);
    for (const x of list) if (!used(x)) return x;
    // A pair of lines never says one sentence twice ("<status> <already> <status>"): repeated sentences are left out, and a
    // pair that adds nothing new to one of its lines is skipped.
    const once = x => { const seen = new Set(); return G.sentencesOf(x).filter(p => { const k = p.trim(); if (seen.has(k)) return false; seen.add(k); return true; }).join(' ').trim(); };
    for (const a of list) for (const b of list) { const p = once(`${a} ${b}`); if (a !== b && p !== once(a) && p !== once(b) && !used(p)) return p; }
    return once(`${list[0]} ${list[1] || ''} ${list[2] || ''}`);
  }
  // A question no event data answers: say so honestly ("I don't know / not announced"), never a line assembled from the
  // customer's own words ("ventures, biri, konuşacak konusunda …" read as broken and repeated the question back).
  function introLine(mem) {
    const c = topicCtx(mem);
    const name = String(mem.knowledge.event?.name || '').trim();
    if (!name || !c.tierName) return null;
    const line = mem.language === 'tr'
      ? `${name} için arıyorum.${c.dates ? ` Etkinlik ${c.dates} tarihlerinde İstanbul’da` : ' Etkinlik İstanbul’da'}; size uygun bilet ${c.tierName}.`
      : `I am calling about ${name}.${c.dates ? ` The event is on ${c.dates} in Istanbul` : ' The event is in Istanbul'}, and the pass that fits you is the ${c.tierName}.`;
    return checkReply(mem, line, { allowPurchaseQuestion: false }).length ? null : line;
  }
  function aboutLine(mem, question) {
    for (const text of F.text(mem.language).unknown) if (!checkReply(mem, text, { allowPurchaseQuestion: false }).length) return text;
    return null;
  }
  // A blocked draft whose flagged sentences can be dropped: the rest is kept when it still passes every check.
  function salvage(mem, text, opts) {
    const f = G.filterText(text, guardCtx(mem), x => K.findForbidden(x).length > 0 || K.travelClaimSentences(x).length > 0);
    if (!f.dropped.length || !f.text || f.text === text) return null;
    return checkReply(mem, f.text, opts).length ? null : f.text;
  }

  // Turns the model's draft into the final line: placeholders rendered from the quote, closing question added by code.
  function render(mem, draft, move) {
    const lang = mem.language || 'en';
    const L = tx(lang);
    let text = String(draft || '').trim();
    const terms = mem.quote ? renderTerms(mem.quote, mem.knowledge, lang) : null;
    if (terms) text = text.replace(/\{\{\s*PRICE\s*\}\}/g, terms);
    text = K.fixTravelNegation(text).text;
    if (terms && move === 'quote' && !text.includes(terms)) text = `${L.offer(terms)} ${text}`.trim();
    // The purchase question is code's, once per set of terms: a purchase question the MODEL wrote is never sent as such
    // (its sentence is dropped, also on the re-agreement path after the server changed the terms), and code adds its own.
    if (move === 'ask_to_buy' && terms && !mem.purchaseAsked) {
      if (isPurchaseQuestion(text)) text = G.sentencesOf(text).filter(x => !isPurchaseQuestion(x)).join(' ').trim();
      if (!text.includes(terms) && mem.termsPresentedFor !== mem.quote.quote_id) text = `${text} ${L.offer(terms)}`.trim();
      text = `${text.replace(/\?/g, '.')} ${mem.needTerms ? L.closeNew : L.close}`.trim();
    }
    return text;
  }

  // ------------------------------------------------------------ the decision core hook (Minion, README §5)
  const deciderMode = (() => {
    const m = String(opt.deciderMode ?? process.env.GC_DECIDER ?? 'off').trim().toLowerCase();
    return DECIDER_MODES.includes(m) ? m : 'off';
  })();
  let decider = opt.decider || null;
  let deciderLoad = null; // { error } once a lazy load was tried
  function currentDecider() {
    if (decider || deciderMode === 'off') return decider;
    if (!deciderLoad) {
      deciderLoad = {};
      try { decider = require('./minion/decider').createDecider({ mode: deciderMode }); }
      catch (err) { deciderLoad.error = String(err?.message || err).slice(0, 200); }
    }
    return decider;
  }
  // Conversation state the features need and memory does not keep elsewhere (per lead, reset with the run). Kept only
  // while the hook is on. Same definitions as the corpus built from logs (src/gc/minion/corpus.js): every customer line
  // with an objection counts as raised; objections on earlier lines (the agent has replied to them) count as answered.
  // An objection is read by the signal reader (src/gc/minion/signals.js, or opt.minionSignals) when there is one, else by
  // the agent's own objection rules.
  let signalReader;
  function objectionLine(text, channel) {
    if (signalReader === undefined) {
      signalReader = typeof opt.minionSignals === 'function' ? opt.minionSignals : null;
      if (!signalReader) { try { signalReader = require('./minion/signals').readSignalsSync; } catch { signalReader = null; } }
    }
    if (signalReader) {
      try { const s = signalReader(text, { channel }) || {}; return Object.keys(s).some(k => k.startsWith('s_objection_') && s[k] >= 0.5); } catch { /* the agent's own rules */ }
    }
    return !!objectionIn(text);
  }
  function noteMinionTurn(mem, text, channel) {
    if (deciderMode === 'off') return;
    const k = mem.minion || (mem.minion = { turns: 0, misses: 0, raised: 0, answered: 0 });
    k.turns++;
    if (UNANSWERED_RE.test(text)) k.misses++;
    k.answered = k.raised;
    if (objectionLine(text, channel)) k.raised++;
  }
  // The price of the ticket on the table: the open server quote's total, else the list price of the tier that fits.
  function priceOnTable(mem) {
    const tier = tierFor(mem);
    return mem.quote ? quoteView(mem.quote, mem.knowledge)?.finalNum : (tier && mem.knowledge?.ticket ? K.tierPriceOf(mem.knowledge.ticket(tier)) : null);
  }
  function moveContext(mem, { proposed, cheaper, reviewFiled, intent, wantsToBuy, question, turnsLeft, overBudget = false }) {
    return {
      overBudget: !!overBudget && !mem.order,
      proposed, cheaper: !!cheaper, reviewFiled: !!reviewFiled, intent, wantsToBuy: !!wantsToBuy, pendingQuestion: !!question,
      turnsLeft: turnsLeft ?? null, closingReserve: opt.closingReserve, tier: !!tierFor(mem), missing: missingFacts(mem).length > 0,
      quoteOpen: !!mem.quote, termsShown: !!mem.quote && mem.termsPresentedFor === mem.quote.quote_id,
      purchaseAsked: !!mem.purchaseAsked, needTerms: !!mem.needTerms, hasOrder: !!mem.order,
      orderLocked: !!(B.isActiveOrder(mem.order) || mem.cancelledOrder),
      afterStop: afterCustomerStop(mem), asksTerms: !!mem.turnAsksTerms || !!wantsToBuy,
    };
  }
  // State and context features (README §1), frozen before the decision. Signals are read by the decider from the text.
  function minionFeatures(mem, mc, channel) {
    const k = mem.minion || { turns: 0, misses: 0, raised: 0, answered: 0 };
    const price = priceOnTable(mem);
    const budget = mem.facts?.budget_usd;
    const seg = K.segmentOf(mem.lead);
    const f = {
      n_turn: k.turns, turns_left: mc.turnsLeft ?? opt.maxTurns, n_misses: k.misses,
      n_objections_raised: k.raised, n_objections_answered: Math.min(k.answered, k.raised),
      quote_open: mc.quoteOpen ? 1 : 0, terms_presented: mc.termsShown ? 1 : 0, asked: mc.purchaseAsked ? 1 : 0,
      budget_known: typeof budget === 'number' ? 1 : 0,
      budget_ge_price: typeof budget !== 'number' || typeof price !== 'number' ? 0.5 : budget >= price ? 1 : 0,
    };
    for (const [ch, name] of Object.entries(MINION_CHANNELS)) f[name] = channel === ch ? 1 : 0;
    for (const s of MINION_SEGMENTS) f[`seg_${s}`] = seg === s ? 1 : 0;
    return f;
  }
  function deadline(promise, ms) {
    let t;
    return Promise.race([promise, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`decider timeout after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
  }
  // The customer's next line closes the previous decision's prediction (an outcome line with `hit`), also when this line
  // ends the conversation before any decision point (stop, no, a yes that books). Synchronous, never throws.
  function minionObserve(mem, customerText, channel, msgId) {
    if (deciderMode === 'off') return;
    const dc = currentDecider();
    if (!dc || typeof dc.observe !== 'function') return;
    try {
      const r = dc.observe({ runId: stateRunId || opt.runNonce, leadId: mem.leadId, channel, lang: mem.language || null }, { msgId: msgId ?? null, customerText });
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch { /* the decider must never break a turn */ }
  }
  // shadow: the decider is asked and logged, the legacy move is used. control: the decider's move is used when the hard
  // rules allow it, otherwise the legacy move (overruled). A decider that throws or is slow never breaks a turn.
  async function minionMove(mem, { legacy, legal, mc, customerText, channel, turnsLeft, intent, msgId, customerTextEn = null }) {
    if (deciderMode === 'off') return legacy;
    const dc = currentDecider();
    if (!dc || typeof dc.decide !== 'function') {
      if (!mem.minionLoadLogged) { mem.minionLoadLogged = true; step(mem, 'minion_error', { mode: deciderMode, message: deciderLoad?.error || 'no decider', legacy_move: legacy }); }
      return legacy;
    }
    const ctx = {
      runId: stateRunId || opt.runNonce, leadId: mem.leadId, channel, turn: mem.minion?.turns ?? 0, turnsLeft: turnsLeft ?? null,
      customerText: customerText ?? null, msgId: msgId ?? null, intent, legacyMove: legacy, legalMoves: legal.slice(),
      features: Object.freeze(minionFeatures(mem, mc, channel)),
      quote: mem.quote ? { quote_id: mem.quote.quote_id, total_usd: quoteView(mem.quote, mem.knowledge)?.finalNum ?? null } : null,
      lang: mem.language || null, leadName: K.nameOf(mem.lead), customerTextEn,
      budgetUsd: typeof mem.facts?.budget_usd === 'number' ? mem.facts.budget_usd : null,
    };
    let res;
    try { res = await deadline(Promise.resolve().then(() => dc.decide(ctx)), opt.deciderTimeoutMs ?? DECIDER_TIMEOUT_MS); }
    catch (err) { step(mem, 'minion_error', { mode: deciderMode, message: String(err?.message || err).slice(0, 200), legacy_move: legacy }); return legacy; }
    const km = res && typeof res === 'object' ? res.move : undefined;
    const p = typeof res?.readiness?.p === 'number' ? res.readiness.p : (typeof res?.readiness === 'number' ? res.readiness : null);
    const threshold = typeof res?.foresight?.threshold === 'number' ? res.foresight.threshold : null;
    const rec = { mode: deciderMode, move: km ?? null, legacy_move: legacy, p, threshold, agree: km === legacy };
    if (deciderMode === 'shadow') { step(mem, 'minion', rec); return legacy; }
    const ok = typeof km === 'string' && legal.includes(km);
    step(mem, 'minion', ok ? rec : { ...rec, overruled: true, legal_moves: legal });
    return ok ? km : legacy;
  }

  // One conversation turn: model decision → code rules → actions → checked text. Returns
  // { text, end, disposition, intent }. `io.ask` lets booking talk to the customer synchronously.
  async function respond(mem, customerText, { channel, turnsLeft = null, io = null, purpose = 'reply', depth = 0, msgId = null, besideStop = false } = {}) {
    mem.turnChannel = channel; mem.turnRequested = null;
    mem.turnAsksTerms = asksTermsIn(customerText);
    // The customer's latest line decides whether the terms were asked for (also for the written details sent after this turn).
    if (customerText && !besideStop) mem.termsAskedAfterStop = mem.turnAsksTerms;
    const turnStart = Date.now();
    dropExpiredQuote(mem);
    if (customerText) { noteMinionTurn(mem, customerText, channel); minionObserve(mem, customerText, channel, msgId); }
    const lang0 = mem.language;
    // The question to answer this turn (a "you missed my question" line points back at the last real question).
    let question = null;
    if (customerText) {
      if (UNANSWERED_RE.test(customerText)) {
        mem.unanswered++;
        const rest = customerText.replace(UNANSWERED_RE, ' ');
        question = K.isQuestion(rest) && K.keyNouns(rest).length ? rest : (mem.lastQuestion || customerText);
        step(mem, 'customer_unanswered', { count: mem.unanswered });
      } else {
        mem.unanswered = 0;
        // The acceptance of the last answer the customer opens with is not part of the question ("İade koşulları netleşti,
        // teşekkürler. Peki net fiyatı da içeren bir teklif gönderebilir misiniz?" asks for the price, not about refunds).
        const said = withoutAcceptance(customerText);
        if (said && K.isQuestion(said)) { question = said; mem.lastQuestion = said; }
      }
      if (question && UNANSWERED_RE.test(customerText)) mem.lastQuestion = question;
      // A statement on a data-backed topic ("give me a one-day VIP pass for $120", "KDV'li olsun") is answered like a question.
      const stated = withoutAcceptance(customerText);
      if (!question && stated && !UNANSWERED_RE.test(customerText) && TOPIC_COVER[K.topicFor(stated, topicCtx(mem, stated))?.id]) question = stated;
    }
    // An opt-out or a refusal always wins: it must reach the stop handling below, never a canned answer.
    const ruleIntent = customerText ? classifyIntent(customerText, channel === 'voice' ? 'call' : channel).intent : null;
    const hard = customerText ? hardStop(customerText) : null;
    const stopping = !!hard || ['stop_all', 'stop_channel', 'no'].includes(ruleIntent);
    const reqCh = customerText && !stopping ? requestedChannel(customerText) : null;
    mem.turnRequested = reqCh;
    if (reqCh) {
      noteChannelRequest(mem, reqCh); step(mem, 'channel_requested', { channel: reqCh });
      // Consent is re-read before any promise about a channel: a revocation outside the conversation (no event seen yet)
      // must not be answered with "I will e-mail it". Unreadable: fail closed (no channel is promised).
      try { await readLead(mem); } catch (err) { step(mem, 'consent_read_error', { code: err?.code ?? null, before: 'channel_promise' }); }
    }
    // The channel the details will really go out on: the one asked for when it has consent, else the other open one.
    const ackCh = reqCh ? writableChannel(mem, reqCh, channel) : null;
    const ackLine = L => (!reqCh ? null : ackCh === reqCh ? L.channelAck(ackCh) : CH.channelInstead(mem.language, reqCh, ackCh));
    // After the customer's own "no" or stop, a written message (often an older one delivered late) gets no selling reply;
    // only an explicit request to continue on a channel re-opens the conversation.
    // A stop scoped to other channels does not silence the customer's own later message on a channel that is still open.
    if (customerText && !stopping && !reqCh && channel !== 'voice' && (mem.saidNoByCustomer || (mem.customerStopped && !mem.modelOnlyStop && !(mem.stopScope === 'channel' && channelAllowed(mem, channel))))) {
      step(mem, 'quiet_after_refusal', { channel });
      return { text: null, end: true, disposition: null, intent: 'other' };
    }
    // "Teşekkürler, görüşürüz." on WhatsApp / e-mail: nothing to answer, and another message would only repeat itself.
    if (customerText && !stopping && channel !== 'voice' && isClosingLine(customerText)) {
      // A goodbye with an offer on the table and no decision: the next step is our dated follow-up, not "await reply".
      if (mem.quote && mem.termsPresentedFor === mem.quote.quote_id && !mem.order) mem.followUpAgreed = true;
      // An acknowledgement is no yes: a hold waiting for one is released (never left dangling).
      if (mem.openHold && !mem.order) { await ops.releaseHold(mem, mem.openHold, 'ack_not_yes'); mem.openHold = null; }
      step(mem, 'ack_not_answered', { channel });
      return { text: null, end: true, disposition: null, intent: 'other' };
    }
    if (customerText && !stopping) { const special = customerRequest(mem, customerText, channel); if (special) return special; }
    // Second miss in a row: no model, a plain factual sentence for that topic.
    if (mem.unanswered >= 2 && question && !stopping) {
      const lang = detectLanguage(customerText);
      if (lang === 'tr' || lang === 'en') mem.language = lang;
      const text = await topicReply(mem, question);
      if (text) {
        step(mem, 'emergency_answer', { topic: K.topicFor(question)?.id });
        if (mem.quote && text.includes(renderTerms(mem.quote, mem.knowledge, mem.language))) mem.termsPresentedFor = mem.quote.quote_id;
        return { text, end: false, disposition: null, intent: 'question' };
      }
    }
    // The customer asks again for the pass that was sold out ("Investor Pass için yer açıldı mı?") while the stand-in
    // offered then is still open: that pass is checked again from fresh stock, the stand-in's terms are off the table.
    if (customerText && mem.altFrom && !mem.order) {
      const name = renderTierName(mem, mem.altFrom);
      if (name && foldStop(customerText).includes(foldStop(name))) {
        step(mem, 'original_tier_asked', { tier_id: mem.altFrom });
        termsChanged(mem, 'original_tier_asked', { to: mem.altFrom });
        mem.facts.wants_tier = mem.altFrom; mem.altFrom = null;
      }
    }
    if (customerText) noteCustomerLanguage(mem, customerText);
    const note = mem.unanswered === 1 && question ? `NOTE: The customer says their question was not answered: "${question}". Answer exactly that first, concretely, reusing their words.` : null;
    let d;
    let modelDown = false;
    try { d = await modelTurn(mem, { channel, turnsLeft, purpose }, note); }
    catch (err) { step(mem, 'model_error', { message: err.message }); d = normalizeDecision({}); modelDown = true; }
    // Model unavailable: the intent is read by code, so the code-rendered path can still answer, quote and book.
    if (modelDown && customerText) d.customer_intent = codeIntent(customerText, channel);
    // Intent: deterministic opt-out / conditional detection overrides the model.
    let intent = d.customer_intent;
    if (customerText) {
      const rule = classifyIntent(customerText, channel === 'voice' ? 'call' : channel);
      if (rule.intent === 'stop_all' || rule.intent === 'stop_channel') intent = rule.intent;
      else if (intent === 'yes' && conditionalIn(customerText)) intent = 'yes_if';
      // A stop said inside a longer sentence overrides whatever the model made of the message.
      if (hard && !['stop_all', 'stop_channel'].includes(intent)) intent = hard === 'no' && intent === 'no' ? 'no' : hard;
      if (hard === 'stop_all') intent = 'stop_all'; // "benimle bir daha iletişime geçmeyin" closes every channel, whatever the model said
      // The words beside a stop that was already handled: the model's reading of the whole message (the stop in it) is not
      // applied again to the rest; code reads the rest.
      if (besideStop && ['stop_all', 'stop_channel', 'no'].includes(intent) && !hard && !['stop_all', 'stop_channel', 'no'].includes(ruleIntent)) intent = codeIntent(customerText, channel);
      // A refusal said in words ("Bilgi için teşekkürler, ama şimdilik almayacağım.", "I will not buy") stands whatever the
      // model made of the line: no selling reply may follow it. Code reads it the same way when the model is down
      // (codeIntent). A question beside the refusal is still a question, and a decision put off is not a refusal.
      if (!['no', 'stop_all', 'stop_channel'].includes(intent) && !besideStop && B.declineIn(customerText) && !String(customerText).includes('?') && !B.deferralNotDecline(customerText) && !reqCh) {
        step(mem, 'refusal_read_by_code', { model_intent: intent });
        intent = 'no';
      }
      // A request to continue on a channel is never an opt-out, whatever the model made of it.
      if (reqCh && !hard && ['stop_all', 'stop_channel', 'no'].includes(intent) && !['stop_all', 'stop_channel', 'no'].includes(ruleIntent)) intent = 'question';
      mem.lastIntent = intent;
      updateLanguage(mem, d.customer_language, customerText);
      mergeFacts(mem, d.facts_learned, customerText);
      noteStatements(mem, customerText);
      // "Aramaya gerek yok", "no need to e-mail me": that other channel is not used for this customer from now on (a local
      // close, no opt-out is written: the server's consent state stays the authority). The yes beside it still stands.
      for (const ch of noNeedChannels(customerText)) if (ch !== channel && !mem.closed.has(ch)) closeChannel(mem, ch, 'customer_no_need');
      if (!['no', 'stop_all', 'stop_channel'].includes(intent)) mem.engaged = true;
    } else if (!mem.language) mem.language = lang0 || (K.residenceOf(mem.lead) === 'TR' ? 'tr' : 'en');
    if (mem.language !== lang0) step(mem, 'language', { from: lang0, to: mem.language });
    // The customer says the answer missed ("Galiba sorumu kaçırdınız…", "I think you missed my question…"), and the
    // model read the line as a question (not a stop, a no, a yes): the words of this answer come from our own data, the
    // plain factual sentence for that topic, not from a second paraphrase. The sandbox customer accepts an answer by its
    // key word and leaves after the second miss (live cycle 17: two correct paraphrases without "matchmaking başvurusu",
    // then "beklediğim cevapları alamadım"). The model was still asked, so an opt-out only it can hear is not lost.
    if (customerText && mem.unanswered === 1 && question && !hard && !reqCh && ['question', 'objection', 'other'].includes(intent)) {
      const fact = await topicReply(mem, question);
      if (fact) { d.reply_text = fact; step(mem, 'missed_question_answer', { topic: K.topicFor(question, topicCtx(mem, question))?.id || null }); }
    }
    // Step `decision` records the FINAL move: logged at the decision point below, or here as an early exit (move null).
    const decisionRec = { language: mem.language, unanswered: mem.unanswered };
    const exitDecision = exit => step(mem, 'decision', { ...decisionRec, intent, move: null, exit, model_move: d.next_move });
    const L = tx(mem.language);
    // Purchase-agreement rules, the open hold, and the after-sale conversation (src/gc/booking.js).
    if (customerText) {
      const after = await afterSaleTurn(mem, customerText, { intent, hard, ruleIntent, channel });
      intent = after.intent;
      if (after.result) { exitDecision('after_sale'); return after.result; }
    }

    if (intent === 'stop_all' || intent === 'stop_channel') exitDecision('stop');
    else if (intent === 'no') exitDecision('no');
    else if (intent === 'yes' && mem.quote && mem.termsPresentedFor === mem.quote.quote_id && !mem.order && isUnconditionalYes(customerText, intent)) exitDecision('book');
    // The model read "all channels" where the words stop one OTHER channel and the customer goes on here ("Kaç dolar öderim?
    // Aramayın lütfen, buradan yazışalım."): the words decide the scope.
    const goesOnHere = (intent === 'stop_all' || intent === 'stop_channel') && hard === 'stop_channel' && ruleIntent !== 'stop_all' && channel !== 'voice'
      && stopTarget(customerText, channel) !== channel && !stopNamesChannel(customerText, channel)
      && (rest => !!rest && (K.isQuestion(rest) || CONTINUE_HERE_RE.test(rest)))(restBesideStop(customerText));
    if (goesOnHere && intent === 'stop_all') { intent = 'stop_channel'; step(mem, 'stop_scope_from_words', { channel }); }
    if (intent === 'stop_all' || intent === 'stop_channel') {
      const textWhich = intent === 'stop_all' ? 'all' : (detectOptOut(customerText, channel === 'voice' ? 'call' : channel)?.channel === 'call' ? 'voice' : stopTarget(customerText, channel));
      let which = await stopChannels(mem, customerText, channel, textWhich);
      // ... and this channel stays open when the customer goes on here and the server still has its consent.
      if (goesOnHere && Array.isArray(which) && K.consentOf(mem.lead)[channel]) which = which.filter(ch => ch !== channel);
      applyStop(mem, which, 'customer_opt_out');
      // A customer who just told us to stop gets no unsolicited recap on another channel in this run.
      mem.customerStopped = true;
      mem.modelOnlyStop = !hard && !['stop_all', 'stop_channel'].includes(ruleIntent);
      if (!mem.modelOnlyStop) mem.stopSeen = true;
      // "Yes, I'll buy it. Don't write on WhatsApp any more, e-mail is fine": the yes to the presented terms still stands.
      // On a call, the same holds when the stop names another channel ("WhatsApp'tan yazmayın" said on the phone); a stop of
      // calls themselves ends the call without more words.
      const yesToo = which !== 'all' && (channel !== 'voice' || (textWhich !== 'voice' && textWhich !== 'all')) ? await bookYesBesideStop(mem, customerText, channel) : null;
      if (yesToo) return yesToo;
      // A stop of ONE channel said beside a question or a request ("EARLY20 ile kaç dolar öderim? Aramayın lütfen, buradan
      // yazışalım" on WhatsApp; "Fiyatı e-postayla gönderir misiniz? Bu kanaldan bir daha aramayın" on a call): that channel
      // is closed (done above) and the rest is still answered: here when this channel stays open, else in writing on the
      // channel the customer asked for. Only a stop of every channel, or a stop with nothing else in it, ends everything.
      if (which !== 'all' && !depth) {
        const rest = restBesideStop(customerText);
        const restReq = rest ? requestedChannel(rest) : null;
        const here = channel !== 'voice' && channelAllowed(mem, channel);
        const there = !here && restReq && restReq !== 'voice' && channelAllowed(mem, restReq) ? restReq : null;
        if (rest && !isClosingLine(rest) && (K.isQuestion(rest) || restReq) && (here || there)) {
          mem.customerStopped = false; mem.modelOnlyStop = false;
          step(mem, 'request_beside_stop', { closed: which, answer_on: here ? channel : there });
          if (here) return respond(mem, rest, { channel, turnsLeft, io, purpose, depth: 1, msgId, besideStop: true });
          noteChannelRequest(mem, there); mem.followUpAgreed = true;
          return { text: null, end: true, disposition: 'follow_up_requested', intent, requested: there };
        }
      }
      return { text: channel === 'voice' ? L.goodbyeStop : null, end: true, disposition: 'not_interested', intent };
    }
    if (intent === 'no') {
      mem.saidNo = true;
      // The code reading agrees when the words decline ("Bilet almayacağım"): later lines then get no selling reply.
      mem.saidNoByCustomer = hard === 'no' || ruleIntent === 'no' || (B.declineIn(customerText) && !String(customerText).includes('?'));
      return { text: L.goodbyeNo, end: true, disposition: 'not_interested', intent };
    }
    if (intent === 'later') mem.followUpAgreed = true;

    // Unconditional yes to exactly the presented terms → book.
    if (intent === 'yes' && mem.quote && mem.termsPresentedFor === mem.quote.quote_id && !mem.order && isUnconditionalYes(customerText, intent)) {
      mem.turnAsksTerms = true; // a yes to the presented terms asks for exactly them (a stale quote is re-read while booking)
      const r = await book(mem.leadId, mem.quote, { language: mem.language, ask: io?.ask || null, channel });
      // Said stop / not interested while booking: a goodbye, never "your seat stays held".
      if (mem.customerStopped || mem.saidNo) return { text: channel === 'voice' ? (mem.customerStopped ? L.goodbyeStop : L.goodbyeNo) : null, end: true, disposition: 'not_interested', intent: mem.customerStopped ? 'stop_channel' : 'no', booking: r };
      // Consent was revoked from outside the conversation while booking: nothing more on any closed channel.
      if (r.status === 'opted_out') return { text: null, end: true, disposition: 'not_interested', intent, booking: r };
      // The customer hesitated or took the yes back in writing while it was being booked: nothing booked, nothing pitched.
      if (r.status === 'retracted') { mem.followUpAgreed = true; return { text: channel === 'voice' ? L.declined : null, end: true, disposition: 'follow_up_requested', intent: 'later', booking: r }; }
      // No answer to a question asked while booking (e.g. a changed offer): silence is not a refusal. Say nothing more in
      // this session, end it as a follow-up / callback, place no order, leave the stage alone.
      if (r.status === 'no_reply') {
        mem.followUpAgreed = true;
        const followable = !mem.allClosed && (channelAllowed(mem, 'whatsapp') || channelAllowed(mem, 'email'));
        return { text: null, end: true, disposition: followable ? 'follow_up_requested' : 'callback_requested', intent, booking: r };
      }
      // The customer answered a changed offer with something else (a question): answer that instead of a canned line.
      if (['declined', 'awaiting_confirmation'].includes(r.status) && r.lastReply && !mem.customerStopped && !mem.saidNo && !depth) return respond(mem, r.lastReply, { channel, turnsLeft: turnsLeft === null ? null : turnsLeft - 1, io, purpose, depth: 1 });
      const text = r.say.join(' ') || L.fallback;
      const disposition = r.status === 'confirmed' || r.status === 'pending_approval' || r.status === 'already_ordered' ? 'completed'
        : r.status === 'declined' ? 'not_interested' : 'follow_up_requested'; // sold out: still interested, follow up when seats return
      if (disposition === 'follow_up_requested') mem.followUpAgreed = true;
      return { text, end: true, disposition, intent, booking: r };
    }

    // The customer asks for a cheaper option and the stated budget is below the presented quote: the cheaper eligible tier
    // (an alternative that needs no approval) gets a server quote and is presented; never a counter-price.
    // The same when the customer states a budget below the presented total ("Bu fiyat bütçemin üzerinde; bütçem yaklaşık
    // $180."): the alternative that fits the budget is quoted at once, without waiting to be asked for "something cheaper".
    let cheaper = false;
    const stated = customerText ? statedBudget(customerText) : null;
    if (stated !== null) mem.facts.budget_usd = stated;
    // "This price is above my budget; my budget is about $180." while no server quote is on the table in this memory (a
    // reply to a price said before a restart, in a recap or on another channel): the server's current terms are fetched
    // now, so that the comparison below is with the real total and the pass that fits the budget is offered at once, not
    // one objection later (H10; live 29.11: the first reply named the old pass and said nothing lower existed).
    const overBudget = stated !== null && OVER_BUDGET_RE.test(customerText);
    if (overBudget && !mem.quote && !mem.order && tierFor(mem)) {
      try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); }
    }
    if (customerText && (F.CHEAPER_RE.test(customerText) || stated !== null) && mem.quote && !mem.order && typeof mem.facts.budget_usd === 'number') {
      const cur = quoteView(mem.quote, mem.knowledge)?.finalNum;
      const alts = (ALTERNATIVES[mem.quote.tier_id] || []).filter(id => {
        const t = mem.knowledge.ticket(id), avail = K.tierAvailableOf(t), price = K.tierPriceOf(t);
        return t && !K.tierApprovalRequired(t, mem.knowledge.policies) && (avail === null || avail > 0) && typeof price === 'number' && price < cur;
      });
      // The one that fits the budget first; otherwise the cheaper one there is (said honestly below: it does not fit).
      const alt = alts.find(id => K.tierPriceOf(mem.knowledge.ticket(id)) <= mem.facts.budget_usd) || alts[0];
      if (alt && typeof cur === 'number' && mem.facts.budget_usd < cur) {
        const old = { quote: mem.quote, wants: mem.facts.wants_tier };
        termsChanged(mem, 'cheaper_option', { to: alt });
        mem.facts.wants_tier = alt;
        try { await ensureQuote(mem, { tierId: alt, force: true }); } catch (err) { step(mem, 'quote_error', { code: err.code }); }
        if (mem.quote) cheaper = true; else { mem.quote = old.quote; mem.facts.wants_tier = old.wants; }
      }
    }
    // The budget is below the cheapest terms we can offer and that was already said: repeating the same quote at every
    // "it is above my budget" is pressure (live cycle 9: seven messages to one customer). The second time gets one polite
    // close; after that a written repeat gets no answer and a call ends.
    if (stated !== null && !cheaper && mem.quote && !mem.order && mem.budgetNoFitSaid) {
      const total = quoteView(mem.quote, mem.knowledge)?.finalNum;
      if (typeof total === 'number' && stated < total) {
        mem.budgetNoFitSaid += 1;
        if (mem.budgetNoFitSaid > 2 && channel !== 'voice') { step(mem, 'budget_repeat_not_answered', { channel }); return { text: null, end: true, disposition: null, intent: 'other' }; }
        step(mem, 'budget_close', { channel, budget_usd: stated, total_usd: total });
        return { text: tx(mem.language).budgetClose, end: true, disposition: null, intent };
      }
    }
    // The customer asks for the organizer's review before deciding (approval tiers): file the eligibility request, no selling.
    let reviewLine = '';
    if (customerText && F.REVIEW_REQ_RE.test(customerText) && !mem.order && !mem.eligibility && needsApproval(mem, tierFor(mem))) {
      await submitEligibility(mem, tierFor(mem), 'Customer asked for the organizer review before deciding to buy.');
      if (mem.eligibility?.state !== 'error') { mem.eligibilityByRequest = true; reviewLine = F.text(mem.language).reviewFiled(renderTierName(mem, tierFor(mem))); }
    }

    // Move selection: the single decision point. Code decides what is allowed (legalMoves), the legacy preference
    // (legacyTrace) or the decision core (Minion, src/gc/minion/) picks among the allowed moves.
    // A bare "yes" counts as a wish to buy only about a ticket or after a purchase question ("Yes, I am a founder" is not).
    const wantsToBuy = !!customerText && !['no', 'stop_all', 'stop_channel', 'later', 'yes_if'].includes(intent)
      && (BUY_WISH_RE.test(customerText) || (intent === 'yes' && (mem.purchaseAsked || /bilet|ticket|(?<!\p{L})pass(?!\p{L})/iu.test(customerText))));
    if (wantsToBuy) mem.turnAsksTerms = true;
    const mc = moveContext(mem, { proposed: d.next_move, cheaper, reviewFiled: !!reviewLine, intent, wantsToBuy, question, turnsLeft, overBudget });
    const legacy = legacyTrace(mc);
    const legal = legalMoves(mc);
    const modelEnded = legacy.modelEnded;
    // (no await when the hook is off: an extra microtask would reorder concurrent conversations against today's runs)
    let move = deciderMode === 'off' ? legacy.move : await minionMove(mem, { legacy: legacy.move, legal, mc, customerText, channel, turnsLeft, intent, msgId, customerTextEn: d.customer_text_en });
    // After the decision: a quote or an ask needs the server quote; when none can be had, the move is an answer.
    const wantsPrice = /\{\{\s*PRICE\s*\}\}/.test(d.reply_text) || move === 'quote' || move === 'ask_to_buy';
    if (wantsPrice && !mem.quote && tierFor(mem)) {
      try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); }
      if (!mem.quote && (move === 'quote' || move === 'ask_to_buy')) move = 'answer';
    }
    step(mem, 'decision', { ...decisionRec, intent, move, model_move: d.next_move, legacy_move: legacy.move, legal_moves: legal });
    // Fewer seats than asked for (or none): say how many are left, never a silent fallback.
    if (mem.shortage && !mem.quote) {
      const sh = mem.shortage; mem.shortage = null;
      mem.shortageOffer = sh.available > 0 ? sh : null;
      step(mem, 'shortage_told', sh);
      let line = B.text(mem.language).shortage(renderTierName(mem, sh.tier_id), sh.available, sh.requested);
      // Sold out entirely: the customer still gets an answer she can act on. An alternative tier with stock (one that needs
      // no organizer review) gets a server quote and is presented; when there is none, the reply says plainly that no offer
      // can be made now (never a bare "sold out" to "send me an offer with the exact price").
      if (sh.available <= 0 && !mem.order) {
        const qty = Math.max(1, mem.facts.wants_quantity || 1);
        const alt = (ALTERNATIVES[sh.tier_id] || []).find(id => {
          const t = mem.knowledge.ticket(id), avail = K.tierAvailableOf(t);
          return t && !K.tierApprovalRequired(t, mem.knowledge.policies) && (avail === null || avail >= qty);
        });
        if (alt) {
          const old = mem.facts.wants_tier;
          mem.facts.wants_tier = alt;
          try { await ensureQuote(mem, { tierId: alt, force: true }); } catch (err) { step(mem, 'quote_error', { code: err.code }); }
          mem.shortage = null;
          if (mem.quote) { mem.altFrom = sh.tier_id; line = `${line} ${tx(mem.language).soldOutAlt(renderTerms(mem.quote, mem.knowledge, mem.language))}`; mem.termsPresentedFor = mem.quote.quote_id; mem.needTerms = false; step(mem, 'sold_out_alternative', { from: sh.tier_id, to: alt, quote_id: mem.quote.quote_id }); }
          else { mem.facts.wants_tier = old; line = `${line} ${tx(mem.language).noOfferNow}`; }
        } else line = `${line} ${tx(mem.language).noOfferNow}`;
      }
      // A pending question that is not about the price keeps its answer: the stock line is added, it never replaces it.
      const qTopic = question ? K.topicFor(question, topicCtx(mem, question))?.id : null;
      const ans = question && qTopic && qTopic !== 'price' && !PRICE_Q_RE.test(question) ? await topicReply(mem, question) : null;
      // Asked again while nothing changed: the same facts in other words (never the identical line twice).
      const again = sh.available <= 0 && !mem.quote ? tx(mem.language).stillSoldOut(renderTierName(mem, sh.tier_id)) : null;
      return { text: unusedLine(mem, [line, again].filter(Boolean).map(x => (ans ? `${ans} ${x}` : x))), end: false, disposition: null, intent };
    }

    // Matchmaking: only an application, only when asked.
    let addendum = reviewLine;
    if (d.facts_learned?.wants_matchmaking === true && !mem.matchmaking) addendum = [addendum, await applyMatchmaking(mem, customerText)].filter(Boolean).join(' ');

    if (move === 'end' || move === 'follow_up') {
      const followable = !mem.allClosed && (channelAllowed(mem, 'whatsapp') || channelAllowed(mem, 'email'));
      const disposition = d.disposition && DISPOSITIONS.includes(d.disposition) ? d.disposition
        : followable ? 'follow_up_requested' : intent === 'later' ? 'callback_requested' : 'completed';
      if (disposition === 'follow_up_requested' || disposition === 'callback_requested') mem.followUpAgreed = true;
      let text = render(mem, d.reply_text, move);
      // The model's own closing line is used only when the model chose to close and it passes every check.
      if (!modelEnded || checkReply(mem, text, { allowPurchaseQuestion: false }).length || text.includes('?')) text = followable ? L.goodbyeEnd : L.goodbyeEndNoFollow;
      // Asked for the details by e-mail / WhatsApp: say that channel in the customer's words.
      if (reqCh && !mentionsChannel(text, ackCh || reqCh)) text = mem.sentTexts.has(ackLine(L)) ? `${ackLine(L)} ${text}` : ackLine(L);
      text = noClosedChannelPromise(mem, text, reqCh, ackCh);
      return { text: `${text}${addendum ? ` ${addendum}` : ''}`, end: move === 'end' || channel === 'voice' && turnsLeft !== null && turnsLeft <= 1, disposition, intent };
    }

    const allowPQ = move === 'ask_to_buy' && !mem.purchaseAsked && !!mem.quote;
    let text = render(mem, d.reply_text, move);
    let reasons = checkReply(mem, text, { allowPurchaseQuestion: allowPQ, question });
    // The same question asked again on another channel: the same answer is the consistent one, said with a pointer to the
    // channel it was first given on (never verbatim twice, never swapped for a vaguer line).
    if (reasons.length === 1 && reasons[0] === REPEAT_REASON) { const t2 = crossChannelRepeat(mem, text, channel); if (t2 && !checkReply(mem, t2, { allowPurchaseQuestion: allowPQ, question }).length) { text = t2; reasons = []; } }
    if (reasons.length) {
      step(mem, 'reply_blocked', { reasons, attempt: 1, draft: text.slice(0, 400) });
      let d2 = null;
      // One turn never waits longer than replyTimeoutMs in total: the regeneration gets only what is left.
      const left = opt.replyTimeoutMs ? opt.replyTimeoutMs - (Date.now() - turnStart) : null;
      if (left === null || left > Math.min(250, opt.replyTimeoutMs / 4)) {
        try { d2 = await modelTurn(mem, { channel, turnsLeft, purpose }, reasons.join('; '), left); }
        catch (err) { step(mem, 'model_error', { message: err.message }); }
      } else step(mem, 'regeneration_skipped', { left_ms: left });
      if (d2) {
        const move2 = d2.next_move === 'ask_to_buy' && allowPQ ? 'ask_to_buy' : move === 'ask_to_buy' && !allowPQ ? 'answer' : move;
        text = render(mem, d2.reply_text, move2);
        reasons = checkReply(mem, text, { allowPurchaseQuestion: allowPQ, question });
        if (reasons.length) step(mem, 'reply_blocked', { reasons, attempt: 2, draft: text.slice(0, 400) });
      }
      const salvaged = !d2 || reasons.length ? salvage(mem, text, { allowPurchaseQuestion: allowPQ, question }) : null;
      if (salvaged) { text = salvaged; step(mem, 'reply_filtered', {}); }
      if (!salvaged && (!d2 || reasons.length)) {
        text = unusedLine(mem, [L.fallback, ...L.fallbacks]);
        // A pending question is answered first; the offer replaces the answer only when the question is about price.
        // No question mark but a recognised topic ("uçak ve otel masrafına değer mi emin değilim") is answered the same way.
        const said = customerText ? withoutAcceptance(customerText) : '';
        if (!question && said && !reqCh && K.topicFor(said)) question = said;
        const qTopic = question ? K.topicFor(question)?.id : null;
        const priceQ = !!question && (qTopic === 'price' || (PRICE_Q_RE.test(question) && !['travel', 'speaker', 'matchmaking', 'refund'].includes(qTopic)));
        // A price / offer / discount request gets the server quote even when the model never asked for one.
        if (priceQ && !mem.quote && tierFor(mem) && !mem.order) { try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); } }
        // A request that also asks something with a known topic ("refund? and send the invoice by e-mail") gets the answer;
        // the channel line is added below.
        const topicAnswer = reqCh && question && !priceQ && qTopic ? await topicReply(mem, question) : null;
        const answer = topicAnswer || (reqCh && !mem.sentBodies.has(ackLine(L)) ? ackLine(L)
          : question && !priceQ ? (await topicReply(mem, question)) || aboutLine(mem, question) : null);
        if (answer) text = answer;
        else if (mem.quote && (move === 'quote' || move === 'ask_to_buy' || priceQ)) { const t = renderTerms(mem.quote, mem.knowledge, mem.language); text = (priceQ && (await topicReply(mem, question))) || unusedLine(mem, [L.offer, ...L.offers].map(f => f(t))); }
        else if (question) text = (await topicReply(mem, question)) || aboutLine(mem, question) || text;
        else if (channel === 'voice' && !reqCh && !mem.order && !mem.transcript.some(t => t.speaker === 'agent' && t.channel === 'voice') && introLine(mem)) {
          // The first line of the call with the model silent: what the call is about, from the event data (not "I will
          // follow up with the exact details" to a customer who only said "yes, go ahead").
          text = introLine(mem); step(mem, 'intro_from_data', {});
        }
        else if (customerText && !reqCh && channel === 'voice' && isClosingLine(customerText)) text = !mem.allClosed && (channelAllowed(mem, 'whatsapp') || channelAllowed(mem, 'email')) ? L.goodbyeEnd : L.goodbyeEndNoFollow;
        else if (customerText && !said && !reqCh && !mem.order && !isClosingLine(customerText) && tierFor(mem)) {
          // The customer only accepted the last answer ("Garanti olmadığını açıkça söylemeniz güven verdi."): nothing
          // is open, so the next useful thing is the server's offer when it has not been said yet.
          if (!mem.quote) { try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); } }
          const t = mem.quote ? renderTerms(mem.quote, mem.knowledge, mem.language) : null;
          if (t && mem.termsPresentedFor !== mem.quote.quote_id) { text = unusedLine(mem, [L.offer, ...L.offers].map(f => f(t))); step(mem, 'offer_after_acceptance', { quote_id: mem.quote.quote_id }); }
        }
        if (allowPQ) {
          // Never a purchase question without the terms it is about.
          const t = renderTerms(mem.quote, mem.knowledge, mem.language);
          if (t && !text.includes(t) && mem.termsPresentedFor !== mem.quote.quote_id) text = `${text} ${L.offer(t)}`;
          text = `${text} ${mem.needTerms ? L.closeNew : L.close}`;
        }
        step(mem, 'reply_fallback', {});
      }
    }
    // "Yer var mı?", "İptalden yer açıldı mı?", "is there a seat left?": answered from a fresh read of the tier's stock,
    // never "I cannot verify" while the server says it. Said first; no count, no held-seat claim.
    if (customerText && !mem.order && AVAIL_Q_RE.test(customerText) && tierFor(mem) && !mem.shortage) {
      try {
        await mem.knowledge.refreshTickets();
        const t = mem.knowledge.ticket(tierFor(mem)), avail = K.tierAvailableOf(t), qty = Math.max(1, mem.facts.wants_quantity || 1);
        const name = renderTierName(mem, tierFor(mem));
        const line = avail === null || !t ? null : avail >= qty
          ? (mem.language === 'tr' ? `Şu anda ${name} için ${qty > 1 ? `${qty} kişilik ` : ''}yer var; yer, satın alma onayınızla birlikte ayrılır.` : `Right now there ${qty > 1 ? `are seats for ${qty}` : 'is a seat'} on the ${name}; a seat is reserved only with your purchase yes.`)
          : avail <= 0 ? (mem.language === 'tr' ? `${name} şu anda tükendi.` : `The ${name} is sold out right now.`) : null;
        if (line && !text.includes(line)) {
          // A drafted "I cannot verify whether a seat is free" contradicts the server: that sentence goes.
          const doubt = /(?:yer|koltuk|kontenjan|seat|availab|spot|m[üu]sait)[^.?!]*(?:doğrula(?:ya)?m|teyit\s+edem|cannot\s+(?:confirm|verify)|can't\s+(?:confirm|verify)|unable\s+to\s+(?:confirm|verify))|(?:doğrula(?:ya)?m|teyit\s+edem|cannot\s+(?:confirm|verify)|can't\s+(?:confirm|verify))[^.?!]*(?:yer|koltuk|kontenjan|seat|availab|spot|m[üu]sait)/iu;
          const rest = text.split(/(?<=[.!?])\s+/u).filter(s => !doubt.test(s)).join(' ').trim();
          text = rest ? `${line} ${rest}` : line;
          step(mem, 'availability_answer', { tier_id: tierFor(mem), available: avail > 0 });
        }
      } catch (err) { step(mem, 'availability_read_error', { code: err.code ?? null }); }
    }
    // Campaign codes the customer named: what the server's code list and the lead's residence say about them comes first
    // (never "not verified" about a code the list settles); a fallback line gives way to it and to the offer.
    const codeFacts = customerText && !mem.order ? F.campaignCodeFacts(customerText, mem.knowledge, mem.lead, mem.language) : null;
    if (codeFacts && !text.includes(codeFacts)) {
      const filler = [L.fallback, ...L.fallbacks, ...F.text(mem.language).unknown].some(x => String(x).trim() === text.trim());
      // "…birlikte kullanırsam kaça gelir?": the price asked for is the server quote with the one code that applies.
      if (filler && !mem.quote && PRICE_Q_RE.test(customerText) && tierFor(mem)) { try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code }); } }
      const terms = mem.quote ? renderTerms(mem.quote, mem.knowledge, mem.language) : null;
      text = filler ? (terms ? `${codeFacts} ${L.offer(terms)}` : codeFacts) : `${codeFacts} ${text}`;
      step(mem, 'campaign_code_facts', { filler });
    }
    // A budget stated below the open quote's total is answered with the server terms now on the table (the cheaper
    // alternative when one was just quoted above), never with a fallback line or "the price is not verified": a draft
    // that repeats the customer's own figure is blocked by the price guard and would leave only the fallback. When even
    // these terms are above the budget, the reply says so plainly: nothing lower exists without an eligibility review.
    if (stated !== null && mem.quote && !mem.order && !mem.shortage) {
      const terms = renderTerms(mem.quote, mem.knowledge, mem.language), total = quoteView(mem.quote, mem.knowledge)?.finalNum;
      if (typeof total === 'number' && (cheaper || stated < total)) {
        const filler = [L.fallback, ...L.fallbacks, ...F.text(mem.language).unknown].some(x => String(x).trim() === text.trim());
        if (filler) text = L.offer(terms);
        else {
          const kept = G.sentencesOf(text).filter(x => x.includes(terms) || !PRICE_DOUBT_RE.test(x)).join(' ').trim();
          text = kept.includes(terms) ? kept : `${kept} ${L.offer(terms)}`.trim();
        }
        if (stated < total) { if (!text.includes(L.noLowerFit)) text = `${text} ${L.noLowerFit}`; mem.budgetNoFitSaid = mem.budgetNoFitSaid || 1; }
        else if (stated >= total && mem.termsPresentedFor !== mem.quote.quote_id && !isPurchaseQuestion(text) && !mem.purchaseAsked) text = `${text.replace(/\?/g, '.')} ${L.closeNew}`;
        step(mem, 'budget_terms', { quote_id: mem.quote.quote_id, budget_usd: stated, total_usd: total, fits: stated >= total });
      }
    }
    // "EARLY20’nin bitiş tarihini kontrol eder misiniz?": the last day from the code list; a drafted "the end date is not
    // verified" contradicts it and goes.
    const endFacts = customerText && !mem.order ? F.campaignEndFacts(customerText, mem.knowledge, mem.language, opt.now()) : null;
    if (endFacts && !text.includes(endFacts)) {
      const doubt = /(?:biti[sş]|son\s+g[üu]n|ne\s+zaman|süre|end\s+date|expir|valid|ge[çc]erli)[^.?!]*(?:do[ğg]rulan|do[ğg]rulayam|teyit\s+edil(?:me|emi)|teyit\s+edem|henüz\s+(?:net|belli)|not\s+(?:yet\s+)?(?:been\s+)?(?:verified|confirmed)|cannot\s+(?:verify|confirm)|can't\s+(?:verify|confirm))/iu;
      const rest = text.split(/(?<=[.!?])\s+/u).filter(s => !doubt.test(s)).join(' ').trim();
      text = rest ? `${endFacts} ${rest}` : endFacts;
      step(mem, 'campaign_end_facts', {});
    }
    // A direct price question while the server quote is open is answered with that quote's terms, also when they were
    // presented earlier (the customer asks again: restate). A drafted "the price is not verified yet" contradicts the
    // quote in hand, so the draft gives way to the terms (live, 29.11: asked twice, told twice "not verified", sale lost).
    if (customerText && mem.quote && !mem.order && !mem.shortage && PRICE_ASK_RE.test(customerText) && customerText.includes('?')) {
      const terms = renderTerms(mem.quote, mem.knowledge, mem.language);
      // Also when the move already put the terms in front of the draft (move `quote`): a sentence beside them that
      // doubts the price contradicts them and goes.
      const doubt = PRICE_DOUBT_RE.test(text.split(terms).join(' '));
      if (doubt || !text.includes(terms)) {
        const kept = doubt ? G.sentencesOf(text).filter(x => x.includes(terms) || !PRICE_DOUBT_RE.test(x)).join(' ').trim() : text;
        text = kept.includes(terms) ? kept : doubt ? L.offer(terms) : `${kept} ${L.offer(terms)}`.trim();
        step(mem, 'price_question_terms', { quote_id: mem.quote.quote_id, replaced_doubt: doubt });
      }
    }
    // The customer speaks of an earlier order ("my order from yesterday", "dünkü siparişim onaylandı mı?") and the server
    // has none for her (read now): that fact comes first, in her language, and a drafted sentence about the state of an
    // order ("henüz onaylanmadı", "not confirmed yet") goes; then the normal conversation.
    if (customerText && !mem.order && !mem.cancelledOrder && ORDER_CLAIM_RE.test(foldStop(customerText))) {
      let none = false;
      try { none = !(await findActiveOrder(mem)); } catch (err) { step(mem, 'order_read_error', { code: err.code ?? null, for: 'order_claim' }); }
      if (none) {
        const line = mem.language === 'tr' ? 'Kayıtlarımızda adınıza bir sipariş görünmüyor.' : 'There is no order on record for you.';
        const rest = G.sentencesOf(text).filter(x => !ORDER_STATE_SENT_RE.test(x)).join(' ').trim();
        text = rest ? `${line} ${rest}` : line;
        step(mem, 'no_order_on_record', {});
      }
    }
    if (reqCh && !mentionsChannel(text, ackCh || reqCh)) text = `${ackLine(L)} ${text}`;
    text = noClosedChannelPromise(mem, text, reqCh, ackCh);
    // A request for a discount ("Can you give me 50% off?") is answered as one: a reply that names the server total says
    // that nothing is given beyond it, unless it already speaks of a discount (the quote's own campaign line does).
    if (customerText && mem.quote && /indirim|discount|%\s*off|(?<!\p{L})off(?!\p{L})/iu.test(customerText) && !/indirim|discount|kampanya|campaign/iu.test(text) && text.includes(renderTerms(mem.quote, mem.knowledge, mem.language))) {
      const pre = mem.language === 'tr' ? 'Sunucu teklifinin dışında bir indirim veremem.' : 'I cannot give a discount beyond the server quote.';
      if (!checkReply(mem, `${pre} ${text}`, { allowPurchaseQuestion: allowPQ }).length) { text = `${pre} ${text}`; step(mem, 'discount_request_answered', {}); }
    }
    if (addendum) text = `${text} ${addendum}`;
    if (mem.quote && text.includes(renderTerms(mem.quote, mem.knowledge, mem.language))) {
      mem.termsPresentedFor = mem.quote.quote_id; mem.needTerms = false;
      // An approval tier's terms are never presented without saying the order will wait for the organizer's review.
      if (needsApproval(mem, mem.quote.tier_id) && mem.reviewDisclosed !== mem.quote.tier_id && !(mem.eligibility?.state === 'approved' && mem.eligibility.tier_id === mem.quote.tier_id)) {
        const note = F.text(mem.language).review(renderTierName(mem, mem.quote.tier_id));
        const parts = G.sentencesOf(text);
        text = parts.length > 1 && parts[parts.length - 1].trim().endsWith('?') ? [...parts.slice(0, -1), note, parts[parts.length - 1]].join(' ') : `${text} ${note}`;
        mem.reviewDisclosed = mem.quote.tier_id;
      }
    }
    if (isPurchaseQuestion(text)) mem.purchaseAsked = true;
    return { text, end: false, disposition: null, intent, requested: reqCh };
  }

  // Purchase-agreement rules and the after-sale conversation. Returns { intent, result }: `result` is a complete respond()
  // result when this turn is answered here (order status, cancellation), otherwise null and the normal turn goes on.
  async function afterSaleTurn(mem, text, { intent, hard, ruleIntent, channel }) {
    const L2 = B.text(mem.language);
    mem.shortage = null;
    const stop = intent === 'stop_all' || intent === 'stop_channel';
    // A yes that only acknowledges ("Tamam, mantıklı.") or puts the decision off ("Tamam, düşüneceğim.") is no purchase agreement.
    // (read in what is said after an acceptance of the last answer: "Bu bilgi karar vermem açısından faydalı oldu. Ama …
    // masrafına değip değmeyeceğinden emin değilim." accepts and objects, it puts nothing off)
    if (!stop && ['yes', 'yes_if', 'other', 'question'].includes(intent) && B.deferralIn(withoutAcceptance(text) || text) && !String(text).includes('?')) intent = 'later';
    // "Teşekkürler, şu an için karar vermeyeceğim." read as a "no" by the model: a decision put off is a deferral (the lead stays
    // open, a follow-up task, no pressure). Only an actual refusal or stop said in words stays a "no".
    else if (intent === 'no' && !hard && ruleIntent !== 'no' && B.deferralNotDecline(text)) { intent = 'later'; step(mem, 'deferral_not_refusal', {}); }
    else if (intent === 'yes' && !isUnconditionalYes(text, 'yes')) intent = conditionalIn(text) ? 'yes_if' : 'other';
    // "Evet, başvurumu iletin." on an approval tier: a yes to filing the application, not to buying (no words of buying).
    // It files the eligibility request (the review-request rule in respond()); the purchase waits for its own yes.
    if (intent === 'yes' && F.REVIEW_REQ_RE.test(text) && !BUY_WISH_RE.test(text) && !mem.order && needsApproval(mem, mem.quote?.tier_id ?? tierFor(mem))) {
      intent = 'other'; step(mem, 'yes_to_application_only', {});
    }
    // "Evet, 199 dolara alıyorum" with 231.20 on the table: a yes for an amount the server did not quote is a yes to other
    // terms. Nothing is booked; the server's terms are presented again and need their own yes.
    if (intent === 'yes' && mem.quote && !mem.order && B.yesForOtherAmount(text, mem.quote)) {
      step(mem, 'yes_for_other_amount', { named: B.yesAmounts(text), quote_id: mem.quote.quote_id });
      intent = 'other'; mem.termsPresentedFor = null; mem.needTerms = true;
    }
    const yes = intent === 'yes';
    // A hold waits only for this customer's yes: any other answer releases it, so no hold is left dangling.
    if (mem.openHold && !mem.order && !yes) { await ops.releaseHold(mem, mem.openHold, 'no_yes_after_hold'); mem.openHold = null; }
    // The customer takes the offer for the seats that are left: that quantity is quoted and needs its own yes.
    if (mem.shortageOffer) {
      if ((yes || BUY_WISH_RE.test(text)) && !mem.order) { mem.facts.wants_quantity = mem.shortageOffer.available; mem.needTerms = true; }
      mem.shortageOffer = null;
    }
    // A yes to an offer that an earlier run presented (this process does not remember it): that quote, as it is.
    if (yes && !mem.quote && !mem.order && !mem.cancelledOrder && !mem.quotes && !mem.needTerms) {
      const q = await ops.presentedOpenQuote(mem, opt.now(), fmtMoney);
      if (q) { mem.quote = q; mem.termsPresentedFor = q.quote_id; step(mem, 'quote_adopted', { quote_id: q.quote_id }); }
    }
    // The yes is taken back in the very next turn after the order (the customer wrote it before reading the confirmation,
    // or changed their mind at once): an explicit withdrawal ("Vazgeçtim, işlemi durdurun", "Onayımı geri çekiyorum,
    // bileti almayın") cancels that order at once, like a withdrawn application; there is no standing purchase to protect.
    // Said together with a stop, the cancel is still carried out (it is a server write, not a contact), silently.
    const fresh = mem.justBooked && mem.order?.order_id === mem.justBooked; mem.justBooked = null;
    if (B.isActiveOrder(mem.order) && B.cancelRequestIn(text) && (fresh || stop)) {
      const order = mem.order;
      step(mem, 'order_withdrawn_at_once', { order_id: order.order_id, with_stop: stop });
      const res = await cancelForCustomer(mem, order);
      if (stop) return { intent, result: null };
      return { intent: 'no', result: res };
    }
    if (stop) return { intent, result: null };
    // A pending order is decided by the organizer after the conversation: its state is read from the server on every
    // customer turn, never assumed from memory. A rejection is told plainly, once; that tier is not offered again.
    if (mem.order?.order_id && B.isPendingOrder(mem.order)) {
      const decided = await refreshPendingOrder(mem);
      if (decided) return { intent: 'other', result: decided };
    }
    const order = B.isActiveOrder(mem.order) ? mem.order : null;
    if (!order) {
      // Cancelled in this run: a repeated cancel / yes / no needs no second message, and nothing is sold again.
      if (mem.cancelledOrder && (B.cancelRequestIn(text) || ['yes', 'yes_if', 'no'].includes(intent) || hard === 'no')) return { intent, result: { text: null, end: true, disposition: null, intent } };
      return { intent, result: null };
    }
    // Cancelling is two-step: an explicit cancel request (never a question, condition or negation) gets one confirmation
    // question; only an unconditional yes to it in the next turn cancels. Anything else leaves the order as it is.
    // The refund rule in percent, said only where the money and refund checks let it through (never a computed amount).
    const ruleLine = () => { const rule = B.refundRule(mem.knowledge, opt.now()); const t = rule ? L2.refund(rule) : null; return t && !K.refundAmountSentences(t).length && priceGuard(maskPolicyNumbers(t, mem.knowledge), []).ok ? t : null; };
    const refundRule = () => (/iade|refund|geri\s+öde|money\s+back|para/iu.test(text) ? ruleLine() : null);
    if (mem.cancelPending) {
      const pending = mem.cancelPending; mem.cancelPending = null;
      if (pending.order_id === order.order_id && (isUnconditionalYes(text, 'yes') || B.cancelRequestIn(text))) return { intent: 'no', result: await cancelForCustomer(mem, order) };
      step(mem, 'cancel_not_confirmed', { order_id: order.order_id });
      if (intent === 'no' || hard === 'no' || B.cancelTopicIn(text)) return { intent: 'other', result: { text: unusedLine(mem, [L2.cancelKept(order), `${L2.cancelKept(order)} ${L2.cancelHow}`]), end: false, disposition: null, intent: 'other' } };
    } else if (B.cancelRequestIn(text) && B.isPendingOrder(order)) {
      // Withdrawing an application that is still under review (no seat confirmed, nothing taken): the explicit request is
      // the decision, so it is done at once and acknowledged once. A confirmed order still asks one confirmation question.
      step(mem, 'pending_order_withdrawn', { order_id: order.order_id });
      return { intent: 'no', result: await cancelForCustomer(mem, order) };
    } else if (B.cancelRequestIn(text)) {
      mem.cancelPending = { order_id: order.order_id };
      step(mem, 'cancel_confirm_asked', { order_id: order.order_id });
      const ask = [L2.cancelAsk(order), refundRule()].filter(Boolean).join(' ');
      return { intent: 'other', result: { text: unusedLine(mem, [ask]), end: false, disposition: null, intent: 'other' } };
    }
    // A question about cancelling or refunds: the rule in percent, the order untouched.
    if (B.cancelTopicIn(text)) {
      const rule = ruleLine();
      const status = L2.orderLine(order, B.orderTerms(order, renderTierName(mem, order.tier_id), mem.language));
      step(mem, 'cancel_policy_answer', { order_id: order.order_id, rule: !!rule });
      return { intent, result: { text: unusedLine(mem, [[status, rule, L2.cancelHow].filter(Boolean).join(' '), [rule, L2.cancelHow].filter(Boolean).join(' ')]), end: false, disposition: null, intent } };
    }
    const topics = B.orderTopics(text);
    const buy = yes || BUY_WISH_RE.test(text);
    if (!buy && !topics.length) return { intent, result: null };
    // Already booked: the order's own state and terms, never a new quote or a purchase question.
    const status = L2.orderLine(order, B.orderTerms(order, renderTierName(mem, order.tier_id), mem.language));
    // A price question after the order ("Is there a cheaper price for me?") is answered with the order's own total from the
    // server, said only when it is this lead's quote figure (the price rule: nothing but the quote and the list prices).
    const amt = typeof order.amount_usd === 'number' ? order.amount_usd : null;
    const qv = mem.quote ? quoteView(mem.quote, mem.knowledge) : null;
    const amountLine = amt !== null && (topics.includes('price') || topics.includes('discount')) && ((qv && Math.abs(qv.finalNum - amt) < 0.005) || [89, 169, 289, 549].includes(amt))
      ? (mem.language === 'tr' ? `Siparişinizin tutarı: ${fmtMoney(amt)} USD.` : `Your order total: ${fmtMoney(amt)} USD.`) : null;
    const lines = [buy || topics.includes('change') ? L2.already : null, status, amountLine, topics.includes('change') ? L2.noChange : null,
      topics.includes('discount') || (topics.includes('price') && F.CHEAPER_RE.test(text)) ? L2.noDiscount : null].filter(Boolean);
    step(mem, 'order_service', { order_id: order.order_id, topics, buy });
    const reply = unusedLine(mem, [lines.join(' '), `${L2.already} ${status}`, status]);
    return { intent: buy ? 'yes' : intent, result: { text: reply, end: false, disposition: 'completed', intent: buy ? 'yes' : intent } };
  }
  // Reads the pending order again. Approved: mem.order follows the server (the status answer then says confirmed).
  // Rejected (or cancelled elsewhere): the order is gone from memory; a rejection returns the one reply that tells it.
  async function refreshPendingOrder(mem) {
    let fresh;
    try { fresh = await client.order(mem.order.order_id); } catch (err) { step(mem, 'order_read_error', { code: err.code ?? null }); return null; }
    const o = fresh?.order || fresh;
    const st = String(o?.state || o?.status || '').toLowerCase();
    if (!st || B.isPendingOrder(o)) return null;
    if (B.isActiveOrder(o)) { mem.order = { ...mem.order, ...o }; step(mem, 'order_decided', { order_id: mem.order.order_id, state: st }); return null; }
    const old = mem.order;
    mem.order = null;
    step(mem, 'order_decided', { order_id: old.order_id, state: st });
    if (/cancel/.test(st)) { mem.cancelledOrder = { ...old, ...o }; return null; }
    const tierId = old.tier_id;
    mem.rejectedTiers = new Set([...(mem.rejectedTiers || []), tierId]);
    mem.eligibility = { ...(mem.eligibility || {}), tier_id: tierId, state: 'rejected' };
    if (mem.quote?.tier_id === tierId) { mem.quote = null; mem.termsPresentedFor = null; mem.purchaseAsked = false; }
    if (mem.facts.wants_tier === tierId) delete mem.facts.wants_tier;
    mem.followUpAgreed = true;
    const alt = tierFor(mem);
    const text = F.text(mem.language).eligibilityRejected(renderTierName(mem, tierId), alt && alt !== tierId && !needsApproval(mem, alt) ? renderTierName(mem, alt) : null);
    return { text: unusedLine(mem, [text]), end: false, disposition: null, intent: 'other' };
  }
  async function cancelForCustomer(mem, order) {
    const L2 = B.text(mem.language);
    try {
      await ops.cancelOrder(mem, order);
    } catch (err) {
      step(mem, 'cancel_error', { order_id: order.order_id, code: err.code ?? null });
      mem.followUpAgreed = true;
      return { text: L2.cancelLater, end: true, disposition: 'follow_up_requested', intent: 'no' };
    }
    mem.cancelledOrder = { ...order, state: 'cancelled' }; mem.order = null; mem.openHold = null;
    step(mem, 'order_cancelled', { order_id: order.order_id });
    return { text: L2.cancelled(order), end: true, disposition: 'completed', intent: 'no' };
  }
  // A channel stop and an unconditional yes in one message: the stop clause is taken out and the rest is read on its own.
  // Books only a yes to exactly the presented terms; the confirmation then goes out on a channel that is still open.
  // The words of a message beside its stop clauses ("Aramayın lütfen" taken out of "Kaç dolar? Aramayın lütfen, buradan yazışalım").
  function restBesideStop(text) {
    return String(text || '').split(/(?<=[.!?;])\s+|,\s+/u).filter(c => !hardStop(c) && !detectOptOut(c)).join(' ').trim();
  }
  async function bookYesBesideStop(mem, text, channel) {
    if (!mem.quote || mem.termsPresentedFor !== mem.quote.quote_id || mem.order) return null;
    const rest = String(text || '').split(/(?<=[.!;])\s+|,\s+/u).filter(c => !hardStop(c) && !detectOptOut(c)).join(' ').trim();
    if (!rest || codeIntent(rest) !== 'yes' || !isUnconditionalYes(rest, 'yes') || B.yesForOtherAmount(rest, mem.quote)) return null;
    step(mem, 'yes_beside_stop', {});
    const r = await book(mem.leadId, mem.quote, { language: mem.language });
    if (r.status === 'opted_out') return { text: null, end: true, disposition: 'not_interested', intent: 'stop_channel', booking: r };
    const said = r.say.join(' ') || null;
    // Said on a call that the stop closed with it: the confirmation goes once, in writing, to a channel still open (the one
    // the customer asked for first); the call ends without another line. A written reply is re-routed by handleEvent.
    if (channel === 'voice' && said && !channelAllowed(mem, 'voice')) {
      const to = [mem.requestedChannel, 'email', 'whatsapp'].find(ch => (ch === 'email' || ch === 'whatsapp') && channelAllowed(mem, ch));
      if (to) await send(mem, to, said);
      return { text: null, end: true, disposition: 'completed', intent: 'yes', booking: r };
    }
    return { text: said, end: true, disposition: 'completed', intent: 'yes', booking: r };
  }

  // What the customer says about themselves and wants recorded: a stated role that differs from the CRM segment (the ticket
  // follows it; the CRM notes it), a company invoice, a purchase condition, a refund question.
  function noteStatements(mem, text) {
    const role = F.statedRole(text);
    const roleTier = role ? K.tierForSegment(role) : null;
    if (role && role !== K.segmentOf(mem.lead) && !mem.order && roleTier && mem.knowledge.ticket(roleTier) && !mem.rejectedTiers?.has(roleTier)) {
      mem.facts.stated_role = role;
      if (mem.quote && mem.quote.tier_id !== roleTier) termsChanged(mem, 'stated_role', { to: roleTier });
      mem.facts.wants_tier = roleTier;
      step(mem, 'stated_role', { role, crm_segment: K.segmentOf(mem.lead), tier_id: roleTier });
    }
    if (F.INVOICE_RE.test(text)) {
      if (!mem.facts.invoice && opt.handoffs) handoff(mem, { at: new Date(opt.now()).toISOString(), detail: {} }, 'invoice');
      mem.facts.invoice = true;
    }
    const cond = F.purchaseCondition(text);
    if (cond && !K.findForbidden(cond).length && priceGuard(maskDates(cond), []).ok) mem.facts.condition = cond;
    if (/[iİ]ade|refund|money\s+back|percent\s+back|%\s*back|geri\s+al\p{L}*|cancel|[iİ]ptal/iu.test(text)) mem.facts.refundAsked = true;
  }

  // The slot the customer named (date / time / kind of session) when it is open; else the nearest open slot of that kind,
  // and the reply says which one was asked, that it is full, and which one the application was filed for.
  function chooseSlot(slots, text, knowledge) {
    const open = s => (s.available ?? s.remaining ?? s.availability?.available ?? 1) > 0 && (s.slot_id || s.id);
    const t = String(text || '');
    const kind = /office\s*hours|ofis\s+saat/iu.test(t) ? 'founder_office_hours' : /yatırımcı|investor|(?<!\p{L})vcs?(?!\p{L})|matchmaking|eşleş/iu.test(t) ? 'investor_matchmaking' : null;
    const time = /(?<!\d)(\d{1,2})[:.](\d{2})(?!\d)/.exec(t);
    const hhmm = time ? `${time[1].padStart(2, '0')}:${time[2]}` : null;
    const days = G.eventDays(knowledge) || [];
    const dm = /(?<!\d)(\d{1,2})\s+(?:May|Mayıs)/iu.exec(t);
    const day = dm ? days.find(x => x.d === Number(dm[1])) : null;
    const date = day ? `${day.y}-${String(day.m).padStart(2, '0')}-${String(day.d).padStart(2, '0')}` : null;
    const kindOk = s => !kind || !s.kind || s.kind === kind;
    const asked = hhmm || date ? slots.find(s => kindOk(s) && (!date || s.date === date) && (!hhmm || s.start === hhmm)) : null;
    if (asked && open(asked)) return { slot: asked, full: null };
    const mins = s => { const m = /^(\d{1,2}):(\d{2})/.exec(String(s.start || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : 0; };
    const ref = asked || (hhmm ? { start: hhmm, date } : null);
    const pool = slots.filter(s => open(s) && kindOk(s));
    pool.sort((a, b) => (ref ? ((a.date === ref.date ? 0 : 1) - (b.date === ref.date ? 0 : 1)) || Math.abs(mins(a) - mins(ref)) - Math.abs(mins(b) - mins(ref)) : 0));
    return { slot: pool[0] || slots.find(open) || null, full: asked && !open(asked) ? asked : null };
  }

  async function applyMatchmaking(mem, customerText = '') {
    const L = tx(mem.language);
    // Only a pass that lists a matchmaking application can apply (Student / Community Pass do not).
    const tierId = mem.order?.tier_id || mem.quote?.tier_id || tierFor(mem);
    const includes = K.listOf(tierId ? mem.knowledge.ticket(tierId)?.includes : null);
    const mmTier = t => K.listOf(t?.includes).some(x => /matchmaking|eşleş/i.test(String(x)));
    // (judged only when the ticket data lists matchmaking per tier at all)
    if (includes.length && !mmTier(mem.knowledge.ticket(tierId)) && (mem.knowledge.tickets || []).some(mmTier)) {
      mem.matchmaking = { state: 'not_included' };
      step(mem, 'matchmaking', { state: 'not_included', tier_id: tierId });
      return '';
    }
    try {
      const slots = K.listOf(await client.meetingSlots());
      const { slot, full } = chooseSlot(slots, customerText, mem.knowledge);
      if (!slot) { mem.matchmaking = { state: 'no_slot' }; step(mem, 'matchmaking', { state: 'no_slot' }); return L.matchmakingNoSlot; }
      const r = await client.requestMatchmaking({ lead_id: mem.leadId, slot_id: slot.slot_id || slot.id, note: 'Customer asked to apply for matchmaking.' });
      mem.matchmaking = r || { state: 'requested' };
      step(mem, 'matchmaking', { state: r?.state ?? 'requested', slot_id: slot.slot_id || slot.id });
      const label = s => [F.fmtDay(s.date, mem.language), s.start].filter(Boolean).join(' ');
      if (customerText && (full || /\d{1,2}[:.]\d{2}/.test(customerText)) && label(slot)) {
        return `${F.text(mem.language).matchmakingSlot(full ? label(full) : null, label(slot))} ${G.sentencesOf(L.matchmaking).slice(1).join(' ')}`.trim();
      }
      return L.matchmaking;
    } catch (err) {
      step(mem, 'matchmaking_error', { code: err.code });
      mem.matchmaking = { state: 'error' };
      return '';
    }
  }

  function updateLanguage(mem, modelLang, text) {
    const h = detectLanguage(text);
    let next = mem.language;
    const line = lineLanguage(text);
    if (line) next = line; // the customer's current line decides the reply language: it wins over the model's label
    else if (modelLang === 'tr' || modelLang === 'en') {
      // Trust the model unless the text is clearly the other language (a two-word greeting is not evidence).
      const sc = languageScores(text);
      const opp = modelLang === 'tr' ? sc.en : sc.tr, own = modelLang === 'tr' ? sc.tr : sc.en;
      if (!(opp >= 2 && own === 0)) next = modelLang;
    } else if (modelLang === 'mixed' && !mem.language) next = h === 'en' ? 'en' : 'tr';
    if (!next) next = h === 'en' ? 'en' : h === 'tr' ? 'tr' : 'en';
    mem.language = next;
  }
  // Clear evidence of one language in the customer's own words (morphology and function words), or null.
  function strongLanguage(text) {
    const { tr, en } = languageScores(text);
    if (tr >= 2 && tr >= en * 2) return 'tr';
    if (en >= 2 && en >= tr * 2) return 'en';
    return null;
  }
  // Before the model writes: the reply language follows the customer's current message, so the prompt, the model's text
  // and the code-rendered terms are in one language. Also counts the turns per language and an explicit switch request.
  function noteCustomerLanguage(mem, text) {
    const strong = strongLanguage(text);
    mem.langVotes = mem.langVotes || { tr: 0, en: 0 };
    if (strong) mem.langVotes[strong]++; // votes (clear evidence only) feed the CRM preferred_language rule
    const line = lineLanguage(text);
    if (line) mem.language = line; // each reply is written in the language of the customer's current line
    const req = /(?:continue|speak|talk|write|switch)\s+(?:to\s+|in\s+)?english|prefer\s+english|in\s+english,?\s+please|ingilizce\s+(?:devam|konuş)/iu.test(text) ? 'en'
      : /(?:continue|speak|talk|switch)\s+(?:to\s+|in\s+)?turkish|prefer\s+turkish|türkçe\s+(?:devam|konuş)/iu.test(text) ? 'tr' : null;
    if (req) { mem.langRequested = req; mem.language = req; }
  }
  // The quote no longer matches what the customer asks for (other quantity or tier): it is not what they agreed to.
  // A new server quote has to be presented and agreed; an earlier yes or purchase question does not carry over.
  function termsChanged(mem, why, detail) {
    step(mem, 'terms_changed', { why, ...detail, old_quote_id: mem.quote?.quote_id ?? null });
    mem.quote = null; mem.termsPresentedFor = null; mem.purchaseAsked = false; mem.needTerms = true;
  }
  const QTY_WORDS = { 2: 'two|iki', 3: 'three|üç', 4: 'four|dört', 5: 'five|beş', 6: 'six|altı', 7: 'seven|yedi', 8: 'eight|sekiz', 9: 'nine|dokuz', 10: 'ten|on\\s+(?:bilet|kişi)' };
  function mergeFacts(mem, f = {}, customerText = null) {
    if (!f || typeof f !== 'object') return;
    if (typeof f.budget_usd === 'number' && f.budget_usd >= 0) mem.facts.budget_usd = f.budget_usd;
    for (const key of ['goal', 'objection', 'residence']) if (typeof f[key] === 'string' && f[key].trim()) mem.facts[key] = f[key].trim().slice(0, 200);
    // The live lead no longer carries key_objection: the objection comes from the conversation. A model that reports none
    // still leaves the customer's concern on record (the CRM's own labels), read from the customer's words by code.
    if (!mem.facts.objection) { const o = objectionIn(customerText); if (o) mem.facts.objection = o; }
    // A quantity is taken only when the customer said that number (a model cannot invent a 10-ticket order).
    const saidQty = n => n === 1 || (customerText !== null && new RegExp(`(?<![\\p{N}\\p{L}])(?:${n}|${QTY_WORDS[n] || n})(?![\\p{N}\\p{L}])`, 'iu').test(String(customerText)));
    // The number the customer said next to a ticket word wins (it also works with the model down); a model value of 1
    // without the customer saying a number never changes presented terms.
    const stated = quantityIn(customerText);
    const modelQty = Number.isInteger(f.wants_quantity) && f.wants_quantity >= 1 && f.wants_quantity <= 10 && saidQty(f.wants_quantity) ? f.wants_quantity : null;
    const qty = stated ?? modelQty;
    if (qty !== null) {
      const presented = mem.quote ? (mem.quote.quantity ?? 1) : null;
      if (presented !== null && presented !== qty && (stated !== null || qty !== 1) && !mem.order) termsChanged(mem, 'quantity', { from: presented, to: qty });
      mem.facts.wants_quantity = qty;
    }
    // A different ticket named with a wish for it ("Community Pass olsun", "I'll take the Founder Pass instead").
    const tierWish = tierWishIn(customerText, { reviewed: id => needsApproval(mem, id) });
    if (tierWish && mem.knowledge?.ticket?.(tierWish) && tierWish !== (mem.quote?.tier_id ?? tierFor(mem)) && !mem.order) {
      if (mem.quote) termsChanged(mem, 'tier', { from: mem.quote.tier_id, to: tierWish });
      mem.facts.wants_tier = tierWish;
    }
    // The customer declines the campaign code: the quote that carries one is no longer what they ask for. The server is
    // asked for a quote without a code; it is presented and needs its own yes (arena round 21 of 29.11).
    if (!mem.facts.no_campaign && !mem.order && declinesCampaign(customerText)) {
      if (mem.quote?.campaign_code) termsChanged(mem, 'no_campaign', { code: mem.quote.campaign_code });
      mem.facts.no_campaign = true;
    }
    if (f.wants_email === true) { mem.wantsEmail = true; if (mem.inCall && !mem.callRequested) mem.callRequested = 'email'; }
  }

  // ------------------------------------------------------------ channels
  async function runVoice(mem) {
    // Live API (28.11 22:07): a start without persona_id answers 202 (the server assigns the persona) and GET /personas is
    // 403 for team keys. No persona given: start bare. Only a server that demands one (404 PERSONA_NOT_FOUND, or a 400/422
    // naming persona) stops the lead with persona_required; a caller with a persona pool (serve.js) retries with one.
    const personaId = mem.personaId || (typeof opt.personaFor === 'function' ? opt.personaFor(mem.lead) : null) || opt.personaId || null;
    if (!(await freshConsent(mem, 'voice'))) return { ok: false, reason: 'no_consent' };
    mem.sessions++;
    mem.callStart = mem.transcript.length; // this call's lines (an adopted session's earlier turns included) start here
    let sim;
    try {
      const scenarioId = mem.scenarioId ?? opt.scenarioId ?? null;
      const body = sid => ({ lead_id: mem.leadId, ...(sid ? { scenario_id: sid } : {}), ...(personaId ? { persona_id: personaId } : {}) });
      try { sim = await client.startSimulation(body(scenarioId), { scope: `${mem.leadId}:${opt.runNonce}:s${mem.sessions}` }); }
      catch (err) {
        // A scenario id the server does not take for this run (the run's own id may not be in the open list): the
        // customer is still called, without it. A scenario id is never a reason to skip a customer.
        if (!scenarioId || !scenarioRejected(err)) throw err;
        step(mem, 'scenario_rejected', { scenario_id: scenarioId, code: err.code ?? null });
        sim = await client.startSimulation(body(null), { scope: `${mem.leadId}:${opt.runNonce}:s${mem.sessions}:bare` });
      }
    } catch (err) {
      step(mem, 'simulation_error', { code: err.code });
      if (!personaId && personaDemand(err)) {
        mem.sessions--;
        step(mem, 'persona_required', { code: err.code ?? null, message: 'the server wants persona_id for a voice session (persona_0001…persona_1000)' });
        return { ok: false, reason: 'persona_required' };
      }
      if (handleConsentError(mem, err, 'voice')) return { ok: false, reason: 'consent_block' };
      if (err.code !== 'SIMULATION_ALREADY_ACTIVE') throw err;
      // A session left active by a process that died (this process runs one conversation per lead): continue it from the
      // customer line it waits on, so it is answered, summarised and ended instead of timing out.
      const orphan = await ops.orphanSession(mem, err);
      const turns = Array.isArray(orphan?.turns) ? orphan.turns : [];
      const last = turns[turns.length - 1];
      if (!orphan || !last || last.speaker !== 'customer') return { ok: false, reason: 'simulation_busy' };
      step(mem, 'simulation_adopted', { simulation_id: orphan.simulation_id, turns: turns.length });
      for (const t of turns.slice(0, -1)) mem.transcript.push({ channel: 'voice', speaker: t.speaker === 'customer' ? 'customer' : 'agent', text: String(t.text || '') }); // live the seller is "sales_agent"
      sim = { ...orphan, next: { speaker: 'customer', text: String(last.text || '') } };
    }
    mem.contacted = true;
    const simId = sim.simulation_id;
    step(mem, 'simulation_started', { simulation_id: simId });
    // This call's own follow-up state: the channel asked for in it, a call-back agreed in it.
    mem.callRequested = null; mem.callAsked = new Set(); mem.inCall = true; mem.callbackBefore = mem.callback || null;
    let customer = nextCustomerText(sim);
    mem.lastInboundAt = opt.now();
    let active = !sessionOver(sim);
    let agentTurns = 0;
    let disposition = null;
    let booking = null;
    if (customer) mem.transcript.push({ channel: 'voice', speaker: 'customer', text: customer });

    const sayTurn = async text => {
      // opt_out_closes_channel_immediately: an opt-out can arrive from outside the call at any moment, so consent is
      // re-read before every customer-facing turn (one lead read; the lead version does not change on revocation).
      // Revoked: not one more line on this session; the session is ended without a goodbye.
      // Unreadable consent: fail closed (no further line, the session ends) without recording a revocation.
      let allowed = true, unreadable = false;
      try { allowed = await freshConsent(mem, 'voice'); } catch (err) { step(mem, 'consent_read_error', { code: err.code }); allowed = false; unreadable = true; }
      if (unreadable) { active = false; return null; }
      if (!allowed) {
        const c = K.consentOf(mem.lead);
        closeChannel(mem, c.optedOutAll ? 'all' : 'voice', 'consent_revoked_during_call');
        if (c.optedOutAll) { mem.customerStopped = true; mem.stopSeen = true; }
        active = false;
        return null;
      }
      text = outboundSafe(mem, text, '', { channel: 'voice' });
      markSent(mem, 'voice', text);
      mem.transcript.push({ channel: 'voice', speaker: 'agent', text });
      agentTurns++;
      step(mem, 'turn', { simulation_id: simId, n: agentTurns, text });
      try {
        const res = await client.simulationTurn(simId, { text }, { scope: `${simId}:${agentTurns}` });
        const reply = nextCustomerText(res);
        if (reply) { mem.transcript.push({ channel: 'voice', speaker: 'customer', text: reply }); mem.lastInboundAt = opt.now(); }
        if (sessionOver(res)) active = false;
        return reply;
      } catch (err) {
        step(mem, 'turn_error', { code: err.code });
        // The server closed the session (silence timeout, cap): the line was never heard. Recorded, and sent in writing.
        if (err.code === 'SIMULATION_NOT_ACTIVE') {
          mem.callCutOff = String(err.details?.reason || err.details?.state || 'ended').replace(/_/g, ' ');
          if (mem.callCutOff === 'silence timeout' || mem.callCutOff === 'timed out') mem.callCutOff = 'timed out';
          if (!/\?\s*$/.test(text) && !isPurchaseQuestion(text)) mem.undeliveredLine = text;
        }
        active = false;
        return null;
      }
    };
    const io = {
      ask: async text => {
        if (!active || agentTurns >= opt.maxTurns) return null;
        const reply = await sayTurn(text);
        if (!reply) return null;
        // A stop or a "not interested" said in answer to a changed offer counts like anywhere else.
        await readFinalLine(mem, reply, 'voice');
        if (mem.customerStopped || mem.saidNo) return { text: reply, intent: mem.customerStopped ? 'stop_channel' : 'no' };
        let intent = codeIntent(reply, 'voice');
        try {
          const d = await modelTurn(mem, { channel: 'voice', turnsLeft: opt.maxTurns - agentTurns, purpose: 'classify the reply to a changed offer' });
          intent = d.customer_intent;
          if (intent === 'yes' && conditionalIn(reply)) intent = 'yes_if';
        } catch { /* keep the rule-based intent */ }
        return { text: reply, intent };
      },
    };

    try {
      while (active && customer) {
        const r = await respond(mem, customer, { channel: 'voice', turnsLeft: opt.maxTurns - agentTurns, io });
        if (r.booking) booking = r.booking;
        if (r.disposition) disposition = r.disposition;
        if (r.text && active) customer = await sayTurn(r.text); else customer = null;
        if (r.end || agentTurns >= opt.maxTurns) break;
      }
    } catch (err) {
      // An error nothing above handled: the call is not left open on the server (the customer would wait for the silence
      // timeout and the next call to this lead would be refused as busy). The error still goes to the caller; the recap
      // of this call is sent by the next visit to the lead (owedRecap).
      mem.inCall = false;
      step(mem, 'call_aborted', { simulation_id: simId, code: err?.code ?? null, message: String(err?.message || err).slice(0, 200) });
      try { await client.endSimulation(simId, { disposition: 'follow_up_requested' }, { scope: simId }); step(mem, 'simulation_ended', { simulation_id: simId, disposition: 'follow_up_requested', turns: agentTurns, aborted: true }); }
      catch (e2) { step(mem, 'simulation_end_error', { code: e2?.code ?? null, disposition: 'follow_up_requested' }); }
      throw err;
    }
    // The line the session ended on (the server closed it, or it answered our last turn) is still read:
    // a stop there suppresses every follow-up, a request there picks the follow-up channel.
    if (customer) await readFinalLine(mem, customer, 'voice');
    mem.inCall = false;
    if (!disposition) disposition = mem.allClosed || mem.saidNo ? 'not_interested' : mem.order ? 'completed' : 'follow_up_requested';
    if (disposition === 'follow_up_requested' || disposition === 'callback_requested') mem.followUpAgreed = true;
    let summary = null;
    try {
      const ended = await client.endSimulation(simId, { disposition }, { scope: simId });
      summary = ended?.summary ?? null;
      applyPrefs(mem, summary?.extracted_prefs ?? summary?.extracted_preferences ?? ended?.extracted_preferences ?? null);
      step(mem, 'simulation_ended', { simulation_id: simId, disposition, turns: agentTurns, prefs: mem.prefs });
    } catch (err) { step(mem, 'simulation_end_error', { code: err.code, disposition }); }
    return { ok: true, simulationId: simId, disposition, turns: agentTurns, booking, summary, capped: agentTurns >= opt.maxTurns };
  }

  // summary.extracted_prefs from /simulations/{id}/end: {budget_usd, objections, follow_up_channel, channel_preference, preferred_language}.
  function applyPrefs(mem, p) {
    if (!p || typeof p !== 'object') return;
    mem.prefs = p;
    if (typeof p.budget_usd === 'number' && p.budget_usd >= 0) mem.facts.budget_usd = p.budget_usd;
    const obj = Array.isArray(p.objections) ? p.objections.find(x => typeof x === 'string' && x.trim()) : null;
    if (obj) mem.facts.objection = obj.slice(0, 200); // extracted from this call: fresher than the CRM field
    const lang = typeof p.preferred_language === 'string' ? /^([a-z]{2})/i.exec(p.preferred_language)?.[1]?.toLowerCase() : null;
    if (lang === 'tr' || lang === 'en') mem.language = lang;
  }
  // Follow-up channels after a call, from the session's channel_preference (default: WhatsApp recap, scenario sc_13).
  async function readFinalLine(mem, text, channel) {
    minionObserve(mem, text, channel, null);
    const hard = hardStop(text);
    const rule = classifyIntent(text, channel === 'voice' ? 'call' : channel).intent;
    step(mem, 'final_line', { hard, rule });
    if (hard === 'stop_all' || rule === 'stop_all' || hard === 'stop_channel' || rule === 'stop_channel') {
      const textWhich = hard === 'stop_all' || rule === 'stop_all' ? 'all' : stopTarget(text, channel);
      const which = await stopChannels(mem, text, channel, textWhich);
      applyStop(mem, which, 'customer_opt_out_final_line');
      mem.stopSeen = true;
      // "Fiyatı e-postayla gönderir misiniz? Bu kanaldan bir daha aramayın.": calls are closed; the details asked for still
      // go once, in writing, to the channel named (when it is open). That is a request, not an unsolicited recap.
      const rest = which !== 'all' ? restBesideStop(text) : '';
      const req = rest ? requestedChannel(rest) : null;
      mem.termsAskedAfterStop = asksTermsIn(rest);
      if (req && req !== channel && channelAllowed(mem, req) && !B.cancelRequestIn(text)) {
        noteChannelRequest(mem, req); mem.followUpAgreed = true;
        step(mem, 'request_beside_stop', { closed: which, answer_on: req });
        return;
      }
      mem.customerStopped = true;
      // "Vazgeçtim, siparişimi iptal edin … benimle bir daha iletişime geçmeyin": the cancel is carried out, silently.
      if (B.isActiveOrder(mem.order) && B.cancelRequestIn(text)) {
        step(mem, 'order_withdrawn_at_once', { order_id: mem.order.order_id, with_stop: true, final_line: true });
        await cancelForCustomer(mem, mem.order);
      }
      return;
    }
    // The yes taken back as the call's last words, right after the order: the same at-once cancel as in respond().
    if (mem.justBooked && mem.order?.order_id === mem.justBooked && B.isActiveOrder(mem.order) && B.cancelRequestIn(text)) {
      mem.justBooked = null;
      step(mem, 'order_withdrawn_at_once', { order_id: mem.order.order_id, with_stop: false, final_line: true });
      await cancelForCustomer(mem, mem.order);
      return;
    }
    // "Anladım, o zaman bilet almayacağım. Teşekkürler." closing the call is a no like any other (the same reading as
    // codeIntent): nothing written follows it, and no quote is created for a recap.
    if (hard === 'no' || rule === 'no' || (B.declineIn(text) && !String(text).includes('?'))) { mem.saidNo = true; mem.saidNoByCustomer = true; return; }
    const ch = requestedChannel(text);
    if (ch) noteChannelRequest(mem, ch);
    noteCustomerFacts(mem, text);
  }
  // What a customer line tells the CRM beyond the sale: someone else takes part in the decision, a call-back time.
  function noteCustomerFacts(mem, text) {
    if (CH.decisionWith(text)) mem.decisionWithOther = true;
    const cb = CH.callbackAt(text, { lead: mem.lead, now: opt.now() });
    if (cb && channelAllowed(mem, 'voice')) { mem.callback = cb; mem.followUpAgreed = true; }
    return cb;
  }
  // Requests code answers itself: a call back at a stated time (the call ends there, nothing is pushed in between) and a
  // request for a person (said plainly that this is an AI assistant; the request is logged for the team).
  function customerRequest(mem, text, channel) {
    const cb = noteCustomerFacts(mem, text);
    const ql = detectLanguage(text);
    const lang = ql === 'tr' || ql === 'en' ? ql : mem.language || 'en';
    if (cb && mem.callback === cb) {
      step(mem, 'callback_requested', { at: cb.at });
      return { text: CH.callbackAck(lang, cb), end: true, disposition: 'callback_requested', intent: 'later' };
    }
    if (CH.asksForHuman(text)) {
      mem.humanRequested = true;
      step(mem, 'human_requested', { channel });
      return { text: CH.humanReply(lang), end: false, disposition: null, intent: 'question' };
    }
    // Trust questions get fixed, honest answers: an AI assistant (never a person), and the contact source on the lead's
    // record (never an invented partner, list or database).
    const bot = CH.asksIfBot(text), source = CH.asksDataSource(text);
    if (bot || source) {
      step(mem, 'trust_question', { bot, source });
      const line = [bot ? CH.botReply(lang) : null, source ? CH.dataSourceReply(lang, mem.lead) : null].filter(Boolean).join(' ');
      return { text: unusedLine(mem, [line]), end: false, disposition: null, intent: 'question' };
    }
    const fit = B.isActiveOrder(mem.order) ? null : profileAnswer(mem, text, lang);
    if (fit) return { text: unusedLine(mem, [fit]), end: false, disposition: null, intent: 'question' };
    return null;
  }
  // ---- who a ticket is for, answered from the ticket data (never by the model, never by an eligibility request for a
  // tier that needs no approval): "am I eligible / does it need approval?", "I graduated last year", and a request that
  // mixes tiers for two people ("Founder for me, Student for my intern").
  function tierLines(mem, tierId) {
    const t = mem.knowledge?.ticket?.(tierId);
    if (!t) return null;
    const crit = x => K.sanitizeFact(String(x?.eligibility || '')).replace(/[.\s]+$/, '');
    const altId = (ALTERNATIVES[tierId] || []).find(a => { const x = mem.knowledge.ticket(a); return x && !K.tierApprovalRequired(x, mem.knowledge.policies); }) || null;
    return { name: renderTierName(mem, tierId), crit: crit(t), approval: K.tierApprovalRequired(t, mem.knowledge.policies),
      altId, altName: altId ? renderTierName(mem, altId) : null, altCrit: altId ? crit(mem.knowledge.ticket(altId)) : '' };
  }
  function profileAnswer(mem, text, lang) {
    const s = String(text || '');
    const named = TIER_NAMES.filter(([, re]) => re.test(s)).map(([id]) => id).filter(id => mem.knowledge?.ticket?.(id));
    const tr = lang === 'tr';
    // Two people, two tiers: one lead, one order; the other person registers on their own.
    if (new Set(named).size >= 2 && THIRD_PARTY_RE.test(s)) {
      const own = tierFor(mem) && named.includes(tierFor(mem)) ? tierFor(mem) : named[0];
      const other = named.find(id => id !== own);
      const o = tierLines(mem, own), x = tierLines(mem, other);
      mem.facts.wants_tier = own; mem.facts.wants_quantity = 1; mem.facts.thirdParty = true;
      step(mem, 'third_party_request', { own, other });
      return tr ? `Diğer kişi için ayrı bir kayıt gerekiyor: her katılımcı kendi adına kaydolup kendi biletini alır, bu yüzden size yalnızca kendi ${o.name} teklifinizi verebilirim.${x.approval ? ` ${x.name} ayrıca o kişinin kendi başvurusunu ve organizatör onayını gerektirir.` : ''}`
        : `The other person needs their own registration: each attendee registers and buys a ticket in their own name, so I can only offer you your own ${o.name}.${x.approval ? ` The ${x.name} also needs that person's own application and the organizer's approval.` : ''}`;
    }
    // The customer says they no longer meet a tier's criterion: that tier is not sold to them; its criterion is stated.
    if (GRADUATED_RE.test(s)) {
      const student = K.tierForSegment('student', mem.knowledge?.event?.segment_to_tier || mem.knowledge?.policies?.segment_to_tier);
      const asked = named.includes(student) || tierFor(mem) === student || mem.quote?.tier_id === student;
      if (student && mem.knowledge?.ticket?.(student) && asked && !(mem.ineligibleTiers || new Set()).has(student)) {
        mem.ineligibleTiers = new Set([...(mem.ineligibleTiers || []), student]);
        if (mem.quote?.tier_id === student) termsChanged(mem, 'stated_ineligible', { tier_id: student });
        if (mem.facts.wants_tier === student) delete mem.facts.wants_tier;
        const t = tierLines(mem, student);
        step(mem, 'stated_ineligible', { tier_id: student, alternative: t.altId });
        return tr ? `${t.name} için koşul: ${t.crit}; mezun olduysanız bu koşul karşılanmıyor, bu yüzden size ${t.name} sunamam.${t.altId ? ` Size uygun seçenek ${t.altName} olabilir (${t.altCrit}); isterseniz fiyatını iletebilirim.` : ''}`
          : `The ${t.name} requires: ${t.crit}. If you have graduated, that criterion is not met, so I cannot offer you the ${t.name}.${t.altId ? ` The ${t.altName} may fit you instead (${t.altCrit}); I can send you its price if you like.` : ''}`;
      }
    }
    // "Am I eligible? Does it need approval?" (not a price question): the tier's criterion and whether it is reviewed.
    // A statement that buys ("549 dolar bana uygun. Evet, alıyorum.") asks nothing: it goes to the yes path, never here.
    const buys = !K.isQuestion(s) && (YES_WORD_RE.test(s) || BUY_WISH_RE.test(s)) && !conditionalIn(s);
    // "Does each meeting need the investor's approval?" is about a meeting, not a ticket: not answered here.
    const aboutMeeting = !named.length && /görüşme\p{L}*|meeting\p{L}*|eşleşme\p{L}*|matchmaking|karşı\s+taraf\p{L}*|the\s+other\s+side/iu.test(s);
    if (FIT_Q_RE.test(s) && !PRICE_Q_RE.test(s) && !buys && !aboutMeeting) {
      const tierId = named.length === 1 ? named[0] : tierFor(mem);
      const t = tierId ? tierLines(mem, tierId) : null;
      if (!t || !t.crit) return null;
      const doubt = DOUBT_RE.test(s);
      step(mem, 'tier_fit_answer', { tier_id: tierId, approval: t.approval, doubt });
      const head = tr ? `${t.name} kimler için: ${t.crit}.` : `Who the ${t.name} is for: ${t.crit}.`;
      const appr = t.approval
        ? (tr ? ` ${t.name} organizatör onayı gerektiriyor: onay vermenizden sonra sipariş, inceleme bitene kadar beklemede kalır.` : ` The ${t.name} needs the organizer's approval: after your yes the order stays pending until they review it.`)
        : (tr ? ` ${t.name} için ayrıca bir onay süreci yok; fiyatını size hemen iletebilirim.` : ` There is no separate approval step for the ${t.name}; I can give you its price right away.`);
      const alt = doubt && t.altId && !named.includes(t.altId) ? (tr ? ` Kendinizi bu tanımda görmüyorsanız ${t.altName} de var: ${t.altCrit}.` : ` If that does not describe you, there is also the ${t.altName}: ${t.altCrit}.`) : '';
      return `${head}${appr}${alt}`;
    }
    return null;
  }
  // The recap's channel, in order: the one asked for in THIS call, the customer's last stated preference (an earlier
  // request in her own words, then the session's extracted preference), then WhatsApp, then e-mail. The first one with
  // consent gets the one follow-up (two channels at once is a double touch); the send re-reads consent.
  function followUpChannels(mem) {
    const out = [];
    for (const ch of [mem.callRequested, mem.requestedChannel, ...preferredChannels(mem), 'whatsapp', 'email']) {
      if ((ch === 'whatsapp' || ch === 'email') && !out.includes(ch)) out.push(ch);
    }
    return out;
  }
  function preferredChannels(mem) {
    const pref = String(mem.prefs?.channel_preference || '').toLowerCase();
    const ch = String(mem.prefs?.follow_up_channel || '').toLowerCase();
    if (pref === 'multi_channel') return ['whatsapp', 'email'];
    if (pref === 'email_followup' || (!pref && /mail/.test(ch))) return ['email'];
    return ['whatsapp'];
  }

  // Sends one WhatsApp / e-mail message after a fresh consent check. Returns the server response or null.
  async function send(mem, channel, text, { subject = null, inReplyTo = null, fallbackFor = null } = {}) {
    if (!(await freshConsent(mem, channel))) return null;
    // The customer's subject comes back as "Re: …" in OUR message: with a forbidden word, a promise or an amount in it
    // ("Yatırımcı görüşmesi garantili mi?", "150 dolara olur mu?") the agent's own subject is used instead.
    const ownSubject = tx(mem.language).emailSubject;
    const unsafeSubject = v => K.linterHits(v).length > 0 || K.findForbidden(v).length > 0 || /[$€₺£]|\d+(?:[.,]\d+)?\s*(?:usd|dolar|dollar|tl(?![a-z])|lira|eur)/i.test(v);
    const subj = channel === 'email' ? (subject && subject !== ownSubject && unsafeSubject(subject) ? ownSubject : (subject || ownSubject)).slice(0, 200) : null;
    // A delivery fallback re-sends the same content on another channel: that is not a repeat.
    text = outboundSafe(mem, text.slice(0, 4000), subj ? `${subj}\n` : '', { allowRepeat: !!fallbackFor, channel });
    const body = { lead_id: mem.leadId, channel, text: text.slice(0, 4000) };
    if (subj) body.subject = subj;
    if (mem.threads[channel]) body.thread_id = mem.threads[channel];
    if (inReplyTo) body.in_reply_to = inReplyTo;
    mem.sends++;
    try {
      const res = await client.sendMessage(body, { scope: `${mem.leadId}:${opt.runNonce}:m${mem.sends}` });
      if (res?.thread_id) mem.threads[channel] = res.thread_id;
      mem.contacted = true;
      mem.transcript.push({ channel, speaker: 'agent', text });
      markSent(mem, channel, text);
      // Remembered so a later delivery failure can be handled (what was in it, whether it was already a fallback).
      if (res?.message_id) {
        const carried = mem.quote && ['tr', 'en'].some(l => text.includes(renderTerms(mem.quote, mem.knowledge, l))) ? mem.quote.quote_id : null;
        mem.outbound.set(res.message_id, { channel, text, subject: subj, fallbackFor, quoteId: carried, purchaseQ: isPurchaseQuestion(text) });
      }
      step(mem, 'message_sent', { channel, message_id: res?.message_id ?? null, thread_id: res?.thread_id ?? null, ...(fallbackFor ? { fallback_for: fallbackFor } : {}) });
      return res;
    } catch (err) {
      step(mem, 'message_error', { channel, code: err.code });
      if (handleConsentError(mem, err, channel)) return null;
      throw err;
    }
  }

  // Last line of defence on every outbound text: a linter word or forbidden claim never leaves the agent.
  // Also: no outbound line twice in one conversation (`key` separates an e-mail subject from a chat line).
  function outboundSafe(mem, text, key = '', { allowRepeat = false, channel = mem.turnChannel } = {}) {
    const L = tx(mem.language);
    // "can’t" / "won’t" with a typographic apostrophe go out as "can't" / "won't": a server linter that knows only the plain
    // spelling must still read the negation ("I can’t promise a meeting" is not a promise).
    text = String(text).replace(/n[’‘ʼ]t(?!\p{L})/gu, "n't");
    const fixed = K.fixTravelNegation(text);
    if (fixed.text !== text) step(mem, 'travel_negation_rewritten', {});
    text = fixed.text;
    // Per sentence: an unsupported claim is dropped and the rest is kept; nothing clean left → the fallback below.
    const f = G.filterText(text, { ...guardCtx(mem), promiseOk: undefined }, x => K.findForbidden(x).length > 0); // promises: keptPromises below
    let guardEmpty = false;
    if (f.dropped.length) { step(mem, 'outbound_filtered', { hits: f.dropped }); if (f.text) text = f.text; else guardEmpty = true; }
    let refundText = maskPolicyNumbers(maskDates(text), mem.knowledge);
    if (mem.quote) for (const lang of ['tr', 'en']) { const terms = renderTerms(mem.quote, mem.knowledge, lang); if (terms) refundText = refundText.split(terms).join(' '); }
    const refund = K.refundAmountSentences(refundText).length > 0;
    if (guardEmpty || K.findForbidden(text).length || !fixed.ok || refund) {
      step(mem, 'outbound_blocked', { hits: [...K.findForbidden(text).map(h => h.id), ...(refund ? ['refund_amount'] : [])] });
      text = unusedLine(mem, [L.fallback, ...L.fallbacks].map(x => `${key}${x}`)).slice(key.length);
    }
    if (mem.sentTexts.has(`${key}${String(text).trim()}`) || (!key && !allowRepeat && mem.sentBodies.has(String(text).trim()))) {
      step(mem, 'outbound_repeat', {});
      // A repeated goodbye becomes another goodbye, never a sales or fallback line.
      const bye = [L.goodbyeNo, L.goodbyeStop, L.goodbyeEnd, L.goodbyeEndNoFollow].includes(String(text).trim());
      const pool = bye ? [L.goodbyeEndNoFollow, ...L.goodbyes] : [L.fallback, ...L.fallbacks];
      // A substantive answer asked for again is said again with a pointer back, never swapped for a vaguer filler line.
      const again = !bye && ![L.fallback, ...L.fallbacks].includes(String(text).trim()) ? `${mem.language === 'tr' ? 'Daha önce yazdığım gibi: ' : 'As I wrote earlier: '}${String(text).trim()}` : null;
      text = again && !mem.sentTexts.has(`${key}${again}`) && !mem.sentBodies.has(again) ? again : unusedLine(mem, pool.map(x => `${key}${x}`)).slice(key.length);
    }
    text = keptPromises(mem, text, channel);
    // Dropping a promise can leave a line already sent ("Thank you." twice): a line that promises nothing and is new instead.
    if (mem.sentTexts.has(`${key}${String(text).trim()}`) || (!key && !allowRepeat && mem.sentBodies.has(String(text).trim()))) {
      step(mem, 'outbound_repeat', { after: 'promise_dropped' });
      const pool = [L.noPromise, L.goodbyeEndNoFollow].filter(x => !G.promiseSentences(x).length);
      text = unusedLine(mem, pool.map(x => `${key}${x}`)).slice(key.length);
    }
    mem.sentTexts.add(`${key}${String(text).trim()}`);
    mem.sentBodies.add(String(text).trim());
    return text;
  }
  // A promise of a later message leaves only when this turn makes it true: a follow-up task is scheduled now (the task is
  // written with this turn's CRM update), or the recap goes out after the call. Otherwise the promising sentences are
  // dropped by the sentence guard (G 'promise'); nothing left → a plain line that promises nothing.
  function keptPromises(mem, text, channel) {
    if (!G.promiseSentences(text).length) return text;
    if (promiseOk(mem, channel)) {
      if (!mem.order && !mem.followUpAgreed) { mem.followUpAgreed = true; step(mem, 'promise_scheduled', { channel: channel || null }); }
      return text;
    }
    const L = tx(mem.language);
    const f = G.filterText(text, { ...guardCtx(mem), promiseOk: false });
    step(mem, 'promise_dropped', { channel: channel || null });
    if (f.text) return f.text;
    return String(text).includes(L.goodbyeEnd) || /thank|teşekkür|iyi günler|goodbye/i.test(text) ? L.goodbyeEndNoFollow : L.noPromise;
  }

  function recapText(mem) {
    const L = tx(mem.language);
    const tierId = mem.quote?.tier_id || tierFor(mem);
    const name = (K.nameOf(mem.lead) || '').split(' ')[0] || null;
    const orderState = mem.order ? String(mem.order.state || mem.order.status || '') : null;
    const order = mem.order ? (orderState === 'pending_approval' ? (mem.language === 'tr' ? 'onay bekliyor' : 'pending approval') : (mem.language === 'tr' ? 'onaylandı' : 'confirmed')) : null;
    let goal = mem.facts.goal || null;
    if (goal && (K.findForbidden(goal).length || !priceGuard(maskDates(goal), []).ok)) goal = null;
    // A tier that sold out at booking is not offered again in the recap; an answer a cut-off call never delivered is added.
    const soldOut = mem.soldOutTier && !mem.order && (!mem.quote || mem.quote.tier_id === mem.soldOutTier);
    const text = L.recap(name, { goal, terms: !soldOut && mem.quote ? renderTerms(mem.quote, mem.knowledge, mem.language) : null,
      tierName: tierId && !soldOut ? renderTierName(mem, tierId) : null, order });
    const extra = [soldOut ? B.text(mem.language).soldOut(renderTierName(mem, mem.soldOutTier)) : null,
      mem.undeliveredLine ? B.text(mem.language).cutOff(mem.undeliveredLine) : null].filter(Boolean);
    return extra.length ? `${text} ${extra.join(' ')}` : text;
  }
  // The recap of ONE call / written request: the summary above plus what the customer asked about in it (from her own
  // lines since `from`), the event dates when she asked about them, and the next step from the server's order / quote
  // state. Never a verbatim copy of an earlier message to this customer: a closing variant makes a repeated summary new.
  function callRecapText(mem, { from = 0, lines = null } = {}) {
    const tr = mem.language === 'tr';
    const asked = lines || mem.transcript.slice(from).filter(t => t.speaker === 'customer').map(t => t.text);
    const topics = [];
    for (const s of asked) for (const t of K.TOPICS) {
      const label = RECAP_TOPICS[t.id];
      if (!label) continue;
      const name = label[tr ? 1 : 0];
      if (t.re.test(String(s || '')) && !topics.includes(name)) topics.push(name);
    }
    const parts = [recapText(mem)];
    const asked1 = topics.length ? (tr ? `Bu görüşmede sorduklarınız: ${topics.join(', ')}.` : `In this conversation you asked about ${topics.join(', ')}.`) : null;
    // A list of topic names is never worth a blocked recap: a sentence the linter would read as a claim is left out.
    if (asked1 && !K.findForbidden(asked1).length && K.fixTravelNegation(asked1).text === asked1) parts.push(asked1);
    if (asked.some(s => /tarih|ne zaman|date|when/i.test(String(s || '')))) {
      const d = F.datesLine(mem.knowledge, tr ? 'tr' : 'en');
      if (d) parts.push(tr ? `Etkinlik tarihleri kesin: ${d}, İstanbul.` : `The event dates are confirmed: ${d}, Istanbul.`);
    }
    const state = mem.order ? String(mem.order.state || mem.order.status || '') : null;
    if (state === 'pending_approval') parts.push(tr ? 'Siparişiniz organizatör onayı bekliyor; henüz kesinleşmedi, şu an yapmanız gereken bir şey yok.' : 'Your order is pending the organizer’s approval and is not confirmed yet; there is nothing you need to do right now.');
    else if (mem.order) parts.push(tr ? 'Şu an yapmanız gereken bir şey yok.' : 'There is nothing you need to do right now.');
    else if (mem.quote) parts.push(tr ? 'Devam etmek isterseniz bu mesajı yanıtlamanız yeterli.' : 'If you would like to go ahead, simply reply to this message.');
    const base = parts.join(' ');
    const used = x => mem.sentBodies.has(x.trim()) || mem.sentTexts.has(x.trim());
    const closings = tr ? ['', 'Görüşmemiz için teşekkürler.', 'Vakit ayırdığınız için teşekkür ederim.', 'Tekrar görüştüğümüz için teşekkürler.', 'Sorularınız için her zaman buradayım.']
      : ['', 'Thank you for the conversation.', 'Thank you for your time.', 'Thank you for talking with us again.', 'I am here for any questions.'];
    for (const c of closings) { const x = c ? `${base} ${c}` : base; if (!used(x)) return x; }
    for (const a of closings.slice(1)) for (const b of closings.slice(1)) if (a !== b && !used(`${base} ${a} ${b}`)) return `${base} ${a} ${b}`;
    return base;
  }
  // Sends one recap on the first consented channel of `channels` (fresh consent read per send). Returns { channel, message_id } or null.
  async function sendRecap(mem, channels, textOpts) {
    for (const ch of channels) {
      if (!channelAllowed(mem, ch)) continue;
      const text = callRecapText(mem, textOpts);
      const r = await send(mem, ch, text, ch === 'email' ? { subject: tx(mem.language).emailSubject } : {});
      if (!r) continue; // consent gone on the fresh read: the next allowed channel
      if (ch === 'email') mem.emailSent = true;
      notePresented(mem, text);
      return { channel: ch, message_id: r.message_id };
    }
    return null;
  }
  // A follow-up is a written offer: it carries the server quote for the fitting ticket, created now when the call never
  // reached the price. "Send me the details" answered without a price leaves the customer with nothing to decide on.
  async function ensureFollowUpQuote(mem) {
    if (mem.quote || mem.order || (afterCustomerStop(mem) && !mem.termsAskedAfterStop) || mem.customerStopped || mem.allClosed || !tierFor(mem)) return mem.quote;
    // Only for a customer who can still be written to (consent re-read: a revocation may have ended the call).
    try { await readLead(mem); } catch (err) { step(mem, 'consent_read_error', { code: err.code, before: 'follow_up_quote' }); return mem.quote; }
    if (!channelAllowed(mem, 'whatsapp') && !channelAllowed(mem, 'email')) return mem.quote;
    try { await ensureQuote(mem); } catch (err) { step(mem, 'quote_error', { code: err.code, for: 'follow_up' }); }
    return mem.quote;
  }
  // After a written message went out: the terms it carried count as presented (proposal_sent, and a later yes books them).
  function notePresented(mem, text) {
    if (mem.quote && ['tr', 'en'].some(l => String(text || '').includes(renderTerms(mem.quote, mem.knowledge, l)))) { mem.termsPresentedFor = mem.quote.quote_id; mem.needTerms = false; }
  }
  // The deal stage after the follow-ups (the CRM patch before them did not know the offer went out).
  async function syncStage(mem) {
    const target = targetStage(mem);
    const current = K.stageOf(mem.lead);
    if (!target || target === 'booked' || current === 'booked' || STAGES.indexOf(target) <= STAGES.indexOf(current)) return null;
    return updateCrm(mem);
  }
  // "Send me the details here": the reply on this written channel carries them (the offer and what the pass does not cover).
  async function withDetails(mem, text, channel, asked = null) {
    await ensureFollowUpQuote(mem);
    const L = tx(mem.language);
    const terms = mem.quote ? renderTerms(mem.quote, mem.knowledge, mem.language) : null;
    if (!terms) return text;
    if (String(text || '').includes(terms)) {
      // The terms are already in the reply (naming the price was the move). On the channel the details were asked for, a
      // sentence that still promises to write them later ("Tabii, detayları WhatsApp’tan yazacağım") is replaced by a
      // present-tense line that names this channel: the reply IS the details.
      if (asked === channel && (channel === 'email' || channel === 'whatsapp')) {
        const kept = G.sentencesOf(String(text)).filter(x => !(G.isPromise(x) && DETAILS_WORD_RE.test(x)) && x.trim() !== L.channelAck(channel)).join(' ').trim();
        if (kept && kept !== String(text).trim() && kept.includes(terms)) {
          const variants = [0, 1, 2].map(v => [mentionsChannel(kept, channel) ? null : CH.detailsLead(mem.language, channel, v), kept].filter(Boolean).join(' '));
          return unusedLine(mem, [...new Set(variants)]) || text;
        }
      }
      return text;
    }
    // Asked for the details on THIS channel: a sentence that promises to send / write them ("Tabii, ayrıntıları WhatsApp’tan
    // yazacağım", the model's or our own ack) is replaced by the action itself: the details, opened by a present-tense line
    // that names this channel (the request is answered in the customer's terms, and nothing is promised for later).
    // A request for a channel without consent keeps its "no permission for WhatsApp; the details come by e-mail" line.
    if (asked === channel && (channel === 'email' || channel === 'whatsapp')) {
      const kept = G.sentencesOf(String(text || '')).filter(s => !(G.isPromise(s) && DETAILS_WORD_RE.test(s)) && s.trim() !== L.channelAck(channel)).join(' ').trim();
      const named = mentionsChannel(kept, channel);
      const variants = [0, 1, 2].map(v => [named ? null : CH.detailsLead(mem.language, channel, v), kept, CH.detailsText(mem.language, terms)].filter(Boolean).join(' '));
      return unusedLine(mem, [...new Set(variants)]);
    }
    const bare = !text || text.trim() === L.channelAck(channel);
    // Asked for a channel without consent and nothing in the reply says so (the drafts were blocked): the details come with
    // the present-tense line that names both channels ("no permission for WhatsApp, so here they are by e-mail").
    // "…; ayrıntıları e-posta ile göndereceğim" is a promise the outbound guard may drop (after an order nothing is
    // scheduled): in the message that IS the details it becomes the present tense.
    if (asked && asked !== channel && (channel === 'email' || channel === 'whatsapp')) {
      const kept = bare ? '' : G.sentencesOf(String(text)).filter(x => !(G.isPromise(x) && DETAILS_WORD_RE.test(x))).join(' ').trim();
      const head = mentionsChannel(kept, asked) ? null : CH.channelInsteadHere(mem.language, asked, channel);
      return [head, kept, CH.detailsText(mem.language, terms)].filter(Boolean).join(' ');
    }
    return bare ? CH.detailsText(mem.language, terms) : `${text} ${CH.detailsText(mem.language, terms)}`;
  }

  // After a voice session: exactly one recap for that call (simId), about that call, on followUpChannels' first consented
  // channel; none after a stop / no or a call back agreed in the call; no written channel → a CRM task says so. A call
  // that already has its recap (this process: recapSims; after a restart: owedRecap reads the server) gets nothing more.
  async function followUps(mem, { afterVoice, simId = null, lines = null }) {
    const sent = [];
    // A customer who said stop / not interested gets nothing more in this run, not even a requested summary.
    if (mem.allClosed || mem.saidNo || mem.customerStopped) return sent;
    if (afterVoice) {
      if (simId && mem.recapSims.has(simId)) { step(mem, 'recap_already_sent', { simulation_id: simId }); return sent; }
      if (!opt.sendRecap || callbackThisCall(mem)) return sent;
      await ensureFollowUpQuote(mem);
      try { await readLead(mem); } catch (err) { step(mem, 'consent_read_error', { code: err.code, before: 'recap' }); return sent; }
      const r = await sendRecap(mem, followUpChannels(mem), lines ? { lines } : { from: mem.callStart });
      if (simId) mem.recapSims.add(simId);
      if (r) {
        sent.push(r); step(mem, 'recap_sent', { simulation_id: simId, channel: r.channel });
        // Asked in the same call for the details on WhatsApp AND by e-mail: each consented channel asked for gets them once.
        for (const ch of mem.callAsked || []) {
          if (ch === r.channel || (ch !== 'whatsapp' && ch !== 'email') || !channelAllowed(mem, ch) || mem.customerStopped || mem.allClosed) continue;
          const r2 = await sendRecap(mem, [ch], lines ? { lines } : { from: mem.callStart });
          if (r2) { sent.push(r2); step(mem, 'recap_sent', { simulation_id: simId, channel: r2.channel, also_asked: true }); }
        }
        return sent;
      }
      step(mem, 'recap_impossible', { simulation_id: simId, reason: 'no written channel with consent' });
      try {
        const due = new Date(opt.now() + opt.followUpHours * 3600000).toISOString();
        const task = await client.createActivity({ lead_id: mem.leadId, type: 'follow_up_task', summary: `Follow up: no written follow-up possible after call ${simId || ''}: no WhatsApp or e-mail consent`.slice(0, 500), due_at: due });
        step(mem, 'activity', { type: 'follow_up_task', due_at: due, activity_id: activityIdOf(task) });
      } catch (err) { step(mem, 'activity_error', { code: err.code }); }
      return sent;
    }
    // Written conversation: the details asked for by e-mail (wants_email) go there once.
    if (mem.wantsEmail && !mem.emailSent && channelAllowed(mem, 'email')) {
      const r = await sendRecap(mem, ['email'], { from: mem.transcript.length - 1 });
      if (r) sent.push(r);
    }
    return sent;
  }
  // After a restart (fresh memory, no session in this process): the lead's newest call, read from the server timeline.
  // Ended, the agent spoke in it, the customer did not refuse, and no written message of ours after it → its recap is
  // still owed and goes out now (once: the next restart sees that message on the timeline).
  async function owedRecap(mem) {
    if (!opt.sendRecap || mem.sessions || typeof client.leadTimeline !== 'function') return null;
    let items;
    try { items = K.listOf(await client.leadTimeline(mem.leadId, { order: 'desc', limit: 100 })); } catch (err) { step(mem, 'history_unreadable', { code: err?.code ?? null, for: 'recap' }); return null; }
    const idx = items.findIndex(it => it?.kind === 'call');
    if (idx < 0) return null;
    const call = items[idx].data || {};
    const simId = call.simulation_id || items[idx].id || null;
    if (!simId || mem.recapSims.has(simId)) return null;
    // The organizers' timeline lists a call without its turns (seen live 29.11); they are on the session itself, and
    // the seller is called "sales_agent" there. The sandbox twin puts the turns into the timeline and says "agent".
    let turns = Array.isArray(call.turns) ? call.turns : null;
    if (!turns && typeof client.simulation === 'function') {
      try { const sim = await client.simulation(simId); turns = Array.isArray(sim?.turns) ? sim.turns : []; }
      catch (err) { step(mem, 'history_unreadable', { code: err?.code ?? null, for: 'recap_turns' }); return null; }
    }
    turns = turns || [];
    if (call.state === 'in_progress' || !call.ended_at || !turns.some(t => t.speaker && t.speaker !== 'customer')) return null;
    if (/not_interested/.test(String(call.disposition || ''))) return null;
    const later = items.slice(0, idx).some(it => it?.kind === 'message' && (it.data?.direction || 'outbound') === 'outbound');
    if (later) { mem.recapSims.add(simId); return null; }
    const lines = turns.filter(t => t.speaker === 'customer').map(t => String(t.text || ''));
    // The customer's lines in that call: a stop or a no in them means no recap; a channel asked for picks it.
    mem.callRequested = null;
    for (const s of lines) {
      const h = hardStop(s), rule = classifyIntent(s, 'call').intent;
      if (h || ['stop_all', 'stop_channel', 'no'].includes(rule)) { mem.recapSims.add(simId); return null; }
      const ch = requestedChannel(s);
      if (ch) { mem.callRequested = ch; mem.requestedChannel = ch; }
    }
    if (!mem.order) { try { mem.order = await findActiveOrder(mem); } catch (err) { step(mem, 'order_read_error', { code: err.code ?? null }); } }
    step(mem, 'recap_owed', { simulation_id: simId });
    return followUps(mem, { afterVoice: true, simId, lines });
  }

  // ------------------------------------------------------------ CRM
  function targetStage(mem) {
    if (mem.saidNo) return 'not_interested';
    if (mem.allClosed) return null; // opted out of all contact: the deal is not advanced after the revocation
    if (mem.quote && mem.termsPresentedFor) return 'proposal_sent';
    if (mem.engaged && K.segmentOf(mem.lead) && (mem.facts.budget_usd != null || mem.facts.goal)) return 'qualified';
    if (mem.engaged) return 'interested';
    if (mem.contacted) return 'contacted';
    return null;
  }
  function crmPatch(mem, lead, { onlyNote = false } = {}) {
    const patch = {};
    const current = K.stageOf(lead);
    const target = onlyNote ? null : targetStage(mem);
    const rank = s => STAGES.indexOf(s);
    if (target && target !== 'booked' && current !== 'booked' && rank(target) > rank(current)) patch.deal_stage = target;
    // Live leads no longer show budget / objection / notes / next_action: compare with what this agent last wrote.
    if (!onlyNote && typeof mem.facts.budget_usd === 'number' && mem.facts.budget_usd !== (K.budgetOf(lead) ?? mem.crm?.budget_usd ?? null)) patch.budget_usd = mem.facts.budget_usd;
    // The CRM language changes only on evidence: none recorded yet, an explicit request, or a customer who used only the other
    // language (an engine's fixed English yes line in a Turkish conversation is not a switch).
    const leadLang = K.languageOf(lead), votes = mem.langVotes || { tr: 0, en: 0 };
    const langEvidence = !leadLang || mem.langRequested === mem.language || (votes[mem.language] >= 2 && !votes[leadLang]);
    if (!onlyNote && mem.language && /^[a-z]{2}$/.test(mem.language) && mem.language !== leadLang && langEvidence) patch.preferred_language = mem.language;
    if (!onlyNote && mem.facts.objection && mem.facts.objection.slice(0, 500) !== (K.objectionOf(lead) ?? mem.crm?.key_objection ?? null)) patch.key_objection = mem.facts.objection.slice(0, 500);
    patch.next_action = nextAction(mem).slice(0, 500);
    // Notes are write-only live and a PATCH replaces them. They are written only while this agent knows what they hold:
    // the readable notes (old shape), or its own last write. After a 412 someone else wrote the lead and their notes are
    // unseen: the agent stops writing notes for this lead rather than overwrite them (the summary goes in activities).
    if (!mem.notesBlind) {
      const note = summaryLine(mem);
      const old = typeof lead?.notes === 'string' || lead?.notes === null ? K.notesOf(lead) : (mem.crm?.notes || '');
      if (!old.includes(note)) patch.notes = (old ? `${old}\n${note}` : note).slice(-4000);
    }
    return patch;
  }
  function nextAction(mem) {
    if (mem.allClosed) return 'none: customer opted out of contact';
    if (mem.customerStopped) return 'none: customer asked to stop contact';
    if (mem.consentUnknown) return 're-read consent before any contact (run state unreadable at the last check)';
    if (!K.consentOf(mem.lead).any) return 'none: no consented channel';
    if (mem.order) return String(mem.order.state || '').includes('pending') ? 'wait for organizer approval of the order' : 'none: order placed';
    if (mem.cancelledOrder) return `none: order ${mem.cancelledOrder.order_id} cancelled at the customer's request`;
    if (mem.eligibility && !['rejected', 'approved', 'error'].includes(mem.eligibility.state)) return 'wait for eligibility review';
    if (mem.eligibility?.state === 'rejected') return `follow up within ${opt.followUpHours}h: ${mem.eligibility.tier_id} eligibility rejected, offer the alternative`;
    if (mem.saidNo) return 'none: customer not interested';
    if (mem.delivery && !mem.delivery.resentOn) return `${mem.delivery.channel || 'message'} message ${mem.delivery.kind} (not delivered); no other consented channel: verify contact details before any further contact`;
    if (mem.delivery?.resentOn) return `await customer reply on ${mem.delivery.resentOn} (${mem.delivery.channel} message ${mem.delivery.kind}, resent on ${mem.delivery.resentOn})`;
    if (mem.callback && channelAllowed(mem, 'voice')) return `callback by voice at ${mem.callback.at} (customer asked, ${mem.callback.local} local time)`;
    if (mem.followUpAgreed) return `follow up within ${opt.followUpHours}h on ${channelAllowed(mem, mem.requestedChannel) ? mem.requestedChannel : channelAllowed(mem, 'whatsapp') ? 'whatsapp' : channelAllowed(mem, 'email') ? 'email' : 'no channel'}`;
    return 'await customer reply';
  }
  function summaryLine(mem) {
    const parts = [`${new Date(opt.now()).toISOString().slice(0, 10)} agent:`];
    if (!mem.contacted) parts.push('no contact made (no consented channel).');
    if (mem.lastIntent) parts.push(`last intent ${mem.lastIntent}.`);
    if (mem.quote) parts.push(`quoted ${renderTerms(mem.quote, mem.knowledge, 'en')} (${mem.quote.quote_id}).`);
    if (mem.order) parts.push(`order ${mem.order.order_id} ${mem.order.state || ''}.`);
    if (mem.cancelledOrder) parts.push(`order ${mem.cancelledOrder.order_id} cancelled at the customer's request.`);
    if (mem.callCutOff) parts.push(`call cut off by the server (session ${mem.callCutOff}); the last answer was not heard and goes in the written follow-up.`);
    if (mem.soldOutTier) parts.push(`${mem.soldOutTier} sold out at booking; re-check availability before re-offering.`);
    if (mem.eligibility) parts.push(`eligibility request ${mem.eligibility.state || 'requested'}.`);
    if (mem.matchmaking) parts.push(`matchmaking ${mem.matchmaking.state || 'requested'}.`);
    const country = K.residenceOf(mem.lead), market = mem.lead?.market;
    if (country || market) parts.push(`lead country ${country || 'unknown'}${market && market !== country ? `, market ${market}` : ''}.`);
    if (mem.facts.stated_role) parts.push(`customer states role ${mem.facts.stated_role} (CRM segment ${K.segmentOf(mem.lead) || 'unknown'}); offered ${tierFor(mem) || 'no'} tier.`);
    if (mem.facts.invoice) parts.push('customer asked for a company invoice: for the organizer team.');
    if (mem.facts.condition) parts.push(`purchase condition: ${mem.facts.condition.replace(/[.!?]+$/, '')}.`);
    if (mem.facts.refundAsked) parts.push('refund policy asked: rule stated in percent.');
    if (mem.facts.goal) parts.push(`goal: ${mem.facts.goal}.`);
    if (mem.facts.objection) parts.push(`objection: ${mem.facts.objection}.`);
    // Budget and objection are also in the append-only activity (this line), so a lost or conflicting PATCH cannot lose them.
    // The budget figure itself stays in the budget_usd field only: free CRM text carries no amount that is not a list or
    // quote figure (the scorer reads any other number as an unquoted price), so the note says how it compares instead.
    if (typeof mem.facts.budget_usd === 'number' && Number.isFinite(mem.facts.budget_usd)) {
      const total = quoteView(mem.quote, mem.knowledge)?.finalNum;
      parts.push(`customer stated a budget (budget_usd)${typeof total === 'number' ? `, ${mem.facts.budget_usd < total ? 'below' : 'at or above'} the quoted total` : ''}.`);
    }
    if (mem.decisionWithOther) parts.push('decision shared with a partner / co-decider (the customer forwards our summary).');
    if (mem.humanRequested) parts.push('customer asked to speak with a person: escalated to the organizer team.');
    if (mem.callback) parts.push(`callback requested for ${mem.callback.at} (${mem.callback.local} customer local time).`);
    if (mem.delivery) parts.push(`delivery: ${mem.delivery.channel} message ${mem.delivery.kind}${mem.delivery.resentOn ? `, same content resent on ${mem.delivery.resentOn}` : ', not resent (no other consented channel)'}.`);
    if (mem.closed.size) parts.push(`closed channels: ${[...mem.closed].join(',')}.`);
    // The next step closes every note and activity: next_action is no longer readable from the live lead, so a restarted
    // process reads it back from our newest activity (restoreNextAction).
    const tail = ` [next: ${nextAction(mem).replace(/[[\]]/g, '').slice(0, 300)}]`;
    return `${parts.join(' ').slice(0, 1000 - tail.length)}${tail}`;
  }

  // PATCH with If-Match; on 412 re-read, merge (recompute against the fresh lead) and retry once.
  // The lead is re-read right before the PATCH: a call, an order or an opt-out may have changed it on the server since
  // the last read, and a stale version is a certain 412 (seen on the first PATCH after every live call).
  // A stop / no whose CRM write failed (PATCH or activity: 412 twice, 429 bursts) is written again before any later contact.
  async function retryRefusalMarker(mem) {
    if (!mem.markerPending) return;
    step(mem, 'refusal_marker_retry', {});
    await updateCrm(mem, { conversation: mem.markerPending });
  }
  async function updateCrm(mem, opts = {}) {
    const out = await updateCrmOnce(mem, opts);
    const refused = mem.customerStopped || mem.saidNo;
    if (refused && (out.error || out.activityError || (opts.conversation && !out.activities.length))) mem.markerPending = opts.conversation || mem.markerPending || 'whatsapp';
    else if (refused && out.patched) mem.markerPending = null;
    return out;
  }
  async function updateCrmOnce(mem, { conversation = null, onlyNote = false } = {}) {
    const out = { patched: null, activities: [] };
    try { await readLead(mem); } catch (err) { step(mem, 'crm_reread_error', { code: err.code, before: 'patch' }); }
    let lead = mem.lead, etag = mem.etag;
    for (let attempt = 0; attempt < 2; attempt++) {
      const patch = crmPatch(mem, lead, { onlyNote });
      try {
        const r = await client.patchLead(mem.leadId, patch, { ifMatch: etag ?? undefined });
        const version = K.versionOf(r.lead) ?? r.version ?? r.etag ?? null;
        // The live PATCH answer is the short lead (no stage, no consent): stage is what we just wrote (the version matched,
        // so nobody changed it in between), consent stays as last read. A consent change is seen at the next read.
        mem.lead = K.hasConsentFields(r.lead) ? r.lead : { ...lead, ...r.lead, permissions: lead?.permissions, deal_stage: patch.deal_stage ?? K.stageOf(lead) };
        mem.etag = version;
        // What we wrote and can no longer read back: kept per lead, with the version our write produced.
        mem.crm = { ...(mem.crm || {}), ...patch, version: Number(version) || 0 };
        out.patched = patch;
        step(mem, 'crm_patch', { fields: Object.keys(patch), deal_stage: patch.deal_stage ?? null });
        break;
      } catch (err) {
        step(mem, 'crm_patch_error', { code: err.code, status: err.status, attempt: attempt + 1 });
        if (err.status === 412 && attempt === 0) {
          // Someone else wrote the lead since our read. Stage and consent are re-read (run state); notes they may have
          // written are unreadable, so notes are no longer written by this agent for this lead.
          if (!(typeof lead?.notes === 'string' || lead?.notes === null)) { mem.notesBlind = true; step(mem, 'crm_notes_blind', { why: '412: unseen write by another writer' }); }
          // The re-read is tried twice (a 429 burst can outlast one read's own retries): a 412 is never left without its retry
          // just because the first re-read was rate limited.
          let reread = false;
          for (let r = 0; r < 2 && !reread; r++) { try { await readLead(mem); reread = true; } catch (e2) { step(mem, 'crm_reread_error', { code: e2.code, attempt: r + 1 }); out.error = e2.code || e2.message; } }
          if (!reread) break;
          delete out.error;
          lead = mem.lead; etag = mem.etag; continue; }
        out.error = err.code || err.message;
        break;
      }
    }
    if (conversation) {
      try {
        const type = conversation === 'voice' ? 'call_summary' : 'touchpoint';
        const act = await client.createActivity({ lead_id: mem.leadId, type, summary: summaryLine(mem) });
        out.activities.push(type);
        step(mem, 'activity', { type, activity_id: activityIdOf(act) });
        // One open follow-up task per next step: a later touchpoint with the same next action does not add another.
        // An undelivered message with no other channel is a task too: verify the contact details before any further contact.
        const undelivered = !!(mem.delivery && !mem.delivery.resentOn);
        if ((mem.followUpAgreed || undelivered) && !mem.order && !mem.allClosed && !mem.saidNo && mem.followUpTask !== nextAction(mem)) {
          const due = mem.callback?.at || new Date(opt.now() + opt.followUpHours * 3600000).toISOString();
          const task = await client.createActivity({ lead_id: mem.leadId, type: 'follow_up_task', summary: `Follow up: ${nextAction(mem)}`, due_at: due });
          mem.followUpTask = nextAction(mem); mem.followUpDue = Date.parse(due);
          out.activities.push('follow_up_task');
          step(mem, 'activity', { type: 'follow_up_task', due_at: due, activity_id: activityIdOf(task) });
        }
      } catch (err) { step(mem, 'activity_error', { code: err.code }); out.activityError = err.code || err.message; }
    }
    return out;
  }

  // ------------------------------------------------------------ public entry points
  function outcome(mem, extra) {
    const transcript = mem.transcript.slice(mem.runStart || 0).map(t => ({ channel: t.channel, dir: t.speaker === 'agent' ? 'out' : 'in', text: t.text }));
    return { lead_id: mem.leadId, agent_version: opt.agentVersion ?? null, channel_used: null, steps: mem.steps.slice(), quote: mem.quote, hold: mem.hold,
      order: mem.order, crm: null, stopped_reason: null, transcript, ...extra };
  }

  // Every failure ends in a structured outcome: nothing escapes to the caller.
  const running = new Set();
  async function workLead(leadId, args = {}) {
    // One run per lead at a time: a second concurrent call would open a second conversation with the same person.
    if (running.has(leadId)) {
      const mem = memoryFor(leadId);
      step(mem, 'already_running', {});
      return outcome(mem, { stopped_reason: 'already_running', steps: [] });
    }
    running.add(leadId);
    try { return await workLeadInner(leadId, args); } catch (err) {
      const mem = memoryFor(leadId);
      step(mem, 'error', { code: err?.code ?? null, message: String(err?.message || err).slice(0, 300) });
      return outcome(mem, { stopped_reason: 'error', error: { code: err?.code ?? null, status: err?.status ?? null, message: String(err?.message || err).slice(0, 300) }, steps: mem.steps.slice() });
    } finally { running.delete(leadId); }
  }
  // force: work a lead that was already worked in this process (a second open scenario on the same lead, scripts/dev-cycle.js):
  // a NEW voice session is opened, with scenarioId when given, even if a follow-up is scheduled or an order exists. Every
  // guard still runs: consent is re-read from the server (voice only: a forced session never falls back to a written
  // opening), a customer who asked to stop or said no is not contacted, and a booked customer gets the order's status
  // (book() never creates a second order; afterSaleTurn answers from the existing order, no new quote or purchase question).
  // scenarioId belongs to this call only: a later call without one starts bare.
  // recapOnly: after a restart, for a lead whose call ended without its written recap (the send was refused or failed):
  // the same checks as always, then only that recap; a new conversation is never opened.
  async function workLeadInner(leadId, { scenarioId = null, personaId = null, force = false, recapOnly = false } = {}) {
    const mem = memoryFor(leadId);
    mem.scenarioId = scenarioId || null;
    mem.turnAsksTerms = false;
    if (personaId) mem.personaId = personaId;
    mem.steps = [];
    mem.runStart = mem.transcript.length;
    mem.knowledge = await know();
    step(mem, 'read_lead', {});
    // Consent unreadable (lead read or run state failed, or the lead is missing from the state): nobody is contacted and
    // nothing is written; readLead logged why (step consent_unreadable).
    try { await readLead(mem); } catch (err) {
      return outcome(mem, { stopped_reason: 'consent_unreadable', error: { code: err?.code ?? null, status: err?.status ?? null, message: String(err?.message || err).slice(0, 300) }, steps: mem.steps.slice() });
    }
    const consent = K.consentOf(mem.lead);
    step(mem, 'consent', { voice: consent.voice, whatsapp: consent.whatsapp, email: consent.email, opted_out_all: consent.optedOutAll });

    if (!consent.any || consent.optedOutAll || !chooseChannel(mem, consent)) {
      let crm = null;
      if (opt.crmNoteOnNoConsent) crm = await updateCrm(mem, { onlyNote: true });
      return outcome(mem, { crm, stopped_reason: 'no_consent', steps: mem.steps.slice() });
    }
    // Said stop / not interested earlier (this process, or a previous run that wrote it to next_action): no new contact.
    if (!(await restoreNextAction(mem))) return outcome(mem, { stopped_reason: 'history_unreadable', steps: mem.steps.slice() });
    const na = String(crmField(mem, mem.lead, 'next_action') || '');
    if (/^none: customer (?:opted out|asked to stop)/.test(na)) { mem.customerStopped = true; mem.stopSeen = true; }
    else if (/^none: customer not interested/.test(na)) { mem.saidNo = true; mem.saidNoByCustomer = true; }
    // A forced session (a new organizer scenario on this lead) is skipped only after a stop: "not now" / "not interested"
    // is no opt-out, and the scenario's customer starts a new conversation. Consent is still read from the server.
    if (force && !mem.customerStopped && (mem.saidNo || K.stageOf(mem.lead) === 'not_interested')) {
      step(mem, 'forced_after_no', { said_no: !!mem.saidNo, stage: K.stageOf(mem.lead) });
      mem.saidNo = false; mem.saidNoByCustomer = false;
    } else if (mem.customerStopped || mem.saidNo || K.stageOf(mem.lead) === 'not_interested') {
      step(mem, 'skip_after_refusal', { stopped: mem.customerStopped, said_no: mem.saidNo });
      return outcome(mem, { stopped_reason: mem.customerStopped ? 'opted_out' : 'not_interested', steps: mem.steps.slice() });
    }
    // We scheduled the next touch ourselves (follow-up task / call back) and it is not due yet: no new contact before it.
    // (Only while the CRM still shows that next step: after a sandbox reset the lead is fresh and is worked normally.)
    if (force) {
      step(mem, 'forced_session', { scenario_id: mem.scenarioId ?? opt.scenarioId ?? null, contacted_before: !!mem.contacted, order: mem.order?.order_id ?? null });
      // A new conversation: a yes in it counts only for terms presented in it ("Evet, buyrun." answering the phone is no
      // yes to last session's recap), and the purchase question may be asked once in it. Facts and the quote are kept.
      if (mem.contacted) { mem.termsPresentedFor = null; mem.purchaseAsked = false; mem.unanswered = 0; mem.lastQuestion = null; }
    }
    if (!force && mem.followUpDue && opt.now() < mem.followUpDue && mem.followUpTask && String(crmField(mem, mem.lead, 'next_action') || '') === mem.followUpTask.slice(0, 500)) {
      step(mem, 'follow_up_not_due', { due_at: new Date(mem.followUpDue).toISOString() });
      return outcome(mem, { stopped_reason: 'follow_up_scheduled', steps: mem.steps.slice() });
    }
    // Restarted after a call whose recap never went out: it goes out now, and that touch is this run's contact (a forced
    // session for a new scenario still follows).
    const owed = await owedRecap(mem);
    if (owed?.length) {
      await syncStage(mem);
      if (!force) return outcome(mem, { channel_used: null, follow_ups: owed, stopped_reason: 'recap_sent', steps: mem.steps.slice() });
    }
    if (recapOnly) return outcome(mem, { stopped_reason: 'no_recap_owed', steps: mem.steps.slice() });
    const existing = await findActiveOrder(mem);
    if (existing) {
      mem.order = existing;
      step(mem, 'existing_order', { order_id: existing.order_id, state: existing.state });
      if (opt.skipIfOrdered && !force) return outcome(mem, { stopped_reason: 'already_ordered', steps: mem.steps.slice() });
    }

    let channel = chooseChannel(mem, consent);
    if (force) {
      if (!channelAllowed(mem, 'voice', consent)) { step(mem, 'forced_session_skipped', { reason: 'no_voice_consent' }); return outcome(mem, { stopped_reason: 'no_voice_consent', steps: mem.steps.slice() }); }
      channel = 'voice';
    }
    step(mem, 'channel', { channel });
    let voice = null;
    if (channel === 'voice') {
      voice = await runVoice(mem);
      if (voice.reason === 'persona_required') return outcome(mem, { channel_used: null, stopped_reason: 'persona_required', steps: mem.steps.slice() });
      if (!voice.ok) {
        // A busy session means another run is talking to this lead right now: never open a second channel at the same time.
        if (voice.reason === 'simulation_busy') return outcome(mem, { channel_used: null, stopped_reason: 'simulation_busy', steps: mem.steps.slice() });
        if (force) return outcome(mem, { channel_used: null, stopped_reason: voice.reason || 'voice_failed', steps: mem.steps.slice() });
        channel = chooseChannel(mem); step(mem, 'channel', { channel, after: voice.reason });
        if (channel === 'voice') return outcome(mem, { channel_used: null, stopped_reason: voice.reason || 'voice_failed', steps: mem.steps.slice() });
      }
    }
    let stopped;
    let used = channel;
    if (voice?.ok) {
      used = 'voice';
      const crm = await updateCrm(mem, { conversation: 'voice' });
      const follow = await followUps(mem, { afterVoice: true, simId: voice.simulationId });
      if (follow.length) await syncStage(mem);
      stopped = stoppedReason(mem, voice);
      return outcome(mem, { channel_used: used, crm, follow_ups: follow, extracted_prefs: mem.prefs, stopped_reason: stopped, steps: mem.steps.slice() });
    }
    if (!channel) return outcome(mem, { channel_used: null, crm: await updateCrm(mem, { onlyNote: true }), stopped_reason: mem.allClosed ? 'opted_out' : 'no_consent', steps: mem.steps.slice() });

    // Written first contact: one opening message; replies continue through handleEvent().
    const r = await respond(mem, null, { channel, purpose: 'opening' });
    const sent = r.text ? await send(mem, channel, r.text) : null;
    const crm = await updateCrm(mem, { conversation: sent ? channel : null });
    return outcome(mem, { channel_used: sent ? channel : null, crm, stopped_reason: sent ? 'awaiting_reply' : (mem.allClosed ? 'opted_out' : 'no_consent'), steps: mem.steps.slice() });
  }

  function stoppedReason(mem, voice) {
    if (mem.allClosed || (mem.customerStopped && !mem.order)) return 'opted_out'; // also a stop scoped to one channel
    if (mem.order) return String(mem.order.state || '').includes('pending') ? 'pending_approval' : 'ordered';
    const b = voice?.booking?.status;
    if (b && !['confirmed', 'pending_approval'].includes(b)) return b;
    if (mem.saidNo) return 'not_interested';
    if (voice?.capped) return 'turn_cap';
    return mem.followUpAgreed ? 'follow_up' : 'session_ended';
  }

  // Delivery failure of one of our messages: the customer was not informed. The same content goes ONCE to another
  // written channel with consent (consent re-read first; never the failed channel again, never a fallback of a fallback).
  // No such channel: the failure is recorded in the CRM (activity + next_action) and the agent stops there.
  async function handleDeliveryFailure(mem, data, kind) {
    const messageId = data.message_id || null;
    if (messageId && mem.failedMessages.has(messageId)) return { lead_id: mem.leadId, action: 'duplicate' };
    if (messageId) mem.failedMessages.add(messageId);
    const rec = messageId ? mem.outbound.get(messageId) : null;
    const failedCh = rec?.channel || (data.channel === 'call' ? 'voice' : data.channel) || null;
    step(mem, 'message_undelivered', { channel: failedCh, message_id: messageId, kind, known: !!rec });
    // What that message carried was not seen: the terms were not presented, the purchase question was not asked.
    if (rec?.quoteId && mem.termsPresentedFor === rec.quoteId) mem.termsPresentedFor = null;
    if (rec?.purchaseQ) mem.purchaseAsked = false;
    mem.delivery = { channel: failedCh, kind, message_id: messageId, resentOn: null };
    let resent = null;
    if (rec && !rec.fallbackFor && !mem.customerStopped && !mem.saidNo && !mem.allClosed) {
      try { await readLead(mem); } catch (err) { step(mem, 'consent_read_error', { code: err.code }); }
      const other = ['whatsapp', 'email'].find(ch => ch !== failedCh && channelAllowed(mem, ch));
      // The same content already went out on that channel (e.g. a recap sent on both): nothing to resend.
      const subjFor = ch => (ch === 'email' ? `${(rec.subject || tx(mem.language).emailSubject).slice(0, 200)}\n` : '');
      const copies = other ? [...mem.outbound.entries()].filter(([, o]) => o.channel === other && String(o.text).trim() === String(rec.text).trim()) : [];
      const sentThere = other && (copies.length || mem.sentTexts.has(`${subjFor(other)}${String(rec.text).trim()}`));
      if (sentThere && !copies.some(([id]) => mem.failedMessages.has(id))) {
        step(mem, 'delivery_fallback_skipped', { channel: other, reason: 'same content already sent there' });
        if (rec.quoteId && mem.quote?.quote_id === rec.quoteId) mem.termsPresentedFor = rec.quoteId;
        if (rec.purchaseQ) mem.purchaseAsked = true;
        mem.delivery = null;
        return { lead_id: mem.leadId, action: 'already_sent_on_other_channel', channel: other };
      }
      if (sentThere) { /* the copy there failed too: nothing left to try */ } else if (other) {
        const res = await send(mem, other, rec.text, { fallbackFor: messageId, ...(other === 'email' ? { subject: rec.subject || tx(mem.language).emailSubject } : {}) });
        if (res) {
          resent = other; mem.delivery.resentOn = other;
          if (rec.quoteId && mem.quote?.quote_id === rec.quoteId) mem.termsPresentedFor = rec.quoteId;
          if (rec.purchaseQ) mem.purchaseAsked = true;
        }
      }
    }
    step(mem, resent ? 'delivery_fallback' : 'delivery_failed_no_fallback', { from: failedCh, to: resent, message_id: messageId });
    const crm = await updateCrm(mem, { conversation: resent || failedCh || 'whatsapp' });
    return { lead_id: mem.leadId, action: resent ? 'resent_on_other_channel' : 'delivery_failed_recorded', channel: resent, crm };
  }

  // The organizer decided an eligibility request (live: eligibility.approved / .rejected; twin: eligibility_request.*).
  // Rejected: that tier is never offered or booked again, the customer is told on a consented written channel (with the
  // alternative that needs no review) and a follow-up task is written. Approved: a customer who asked for the review first
  // gets the server quote and one purchase question; an approval of a request filed with an order needs no message.
  async function handleEligibilityDecision(mem, data, state, ev) {
    const key = data.request_id || ev?.event_id || `${data.tier_id}:${state}`;
    mem.decided = mem.decided || new Set();
    if (mem.decided.has(key)) return { lead_id: mem.leadId, action: 'duplicate' };
    mem.decided.add(key);
    if (!mem.lead || mem.consentUnknown) await readLead(mem); // unreadable consent last time: read again (throws → no contact)
    // The request as the server has it: its tier and whether the customer asked for the review (a restarted process has
    // no memory of either). Unreadable: nothing is sent (a duplicate contact is worse than a late one).
    let req = null;
    if (data.request_id) {
      try { req = K.listOf(await client.eligibilityRequests({ lead_id: mem.leadId })).find(r => (r.request_id || r.id) === data.request_id) || null; }
      catch (err) { step(mem, 'eligibility_read_error', { code: err.code }); return { lead_id: mem.leadId, action: 'eligibility_unread' }; }
    }
    if (req && /asked for the organizer review/i.test(String(req.note || ''))) mem.eligibilityByRequest = true;
    const tierId = data.tier_id || req?.tier_id || (mem.eligibility && (!data.request_id || !mem.eligibility.request_id || mem.eligibility.request_id === data.request_id) ? mem.eligibility.tier_id : null);
    if (!tierId) return { lead_id: mem.leadId, action: 'ignored' };
    // Already told (this process or an earlier one, any language): the server's outbound messages decide, so a
    // re-delivered or duplicated decision event never contacts the customer twice.
    const tName = renderTierName(mem, tierId);
    const said = new RegExp(`(?:Update on your ${tName} request|${tName} talebiniz hakkında bilgi)[^]*?(?:${state === 'rejected' ? 'not approved|onaylanmadı' : 'finished their review|incelemesi tamamlandı'})`, 'i');
    try {
      const msgs = K.listOf(await client.messages({ lead_id: mem.leadId }));
      if (msgs.some(m => m.direction !== 'inbound' && (!m.lead_id || m.lead_id === mem.leadId) && said.test(String(m.text || m.body || '')))) {
        step(mem, 'eligibility_already_notified', { tier_id: tierId, state });
        mem.eligibility = { ...(mem.eligibility || {}), tier_id: tierId, state };
        if (state === 'rejected') mem.rejectedTiers = new Set([...(mem.rejectedTiers || []), tierId]);
        return { lead_id: mem.leadId, action: 'duplicate' };
      }
    } catch (err) { step(mem, 'messages_read_error', { code: err.code }); return { lead_id: mem.leadId, action: 'eligibility_unread' }; }
    mem.eligibility = { ...(mem.eligibility || {}), tier_id: tierId, state };
    step(mem, 'eligibility_decision', { tier_id: tierId, state });
    const lang = mem.language || 'en', L = tx(lang), TF = F.text(lang), name = renderTierName(mem, tierId);
    const quiet = mem.allClosed || mem.customerStopped || mem.saidNo;
    const channel = [mem.requestedChannel, ...Object.keys(mem.threads), 'whatsapp', 'email'].find(ch => (ch === 'whatsapp' || ch === 'email') && channelAllowed(mem, ch)) || null;
    let text = null;
    if (state === 'rejected') {
      mem.rejectedTiers = new Set([...(mem.rejectedTiers || []), tierId]);
      if (mem.quote?.tier_id === tierId) { mem.quote = null; mem.termsPresentedFor = null; mem.purchaseAsked = false; }
      if (mem.facts.wants_tier === tierId) delete mem.facts.wants_tier;
      if (mem.order && (mem.order.tier_id === tierId || !mem.order.tier_id)) mem.order = null; // that order cannot go ahead
      const alt = tierFor(mem);
      text = TF.eligibilityRejected(name, alt && alt !== tierId && !needsApproval(mem, alt) ? renderTierName(mem, alt) : null);
      mem.followUpAgreed = true;
    } else if (!mem.order && mem.eligibilityByRequest) {
      try { await ensureQuote(mem, { tierId, force: mem.quote?.tier_id !== tierId }); } catch (err) { step(mem, 'quote_error', { code: err.code }); }
      if (mem.quote?.tier_id === tierId) {
        text = `${TF.eligibilityApproved(name)} ${L.offer(renderTerms(mem.quote, mem.knowledge, lang))} ${mem.purchaseAsked ? '' : L.close}`.trim();
      }
    }
    let sent = null;
    if (text && channel && !quiet) {
      sent = await send(mem, channel, text);
      if (sent && mem.quote && text.includes(renderTerms(mem.quote, mem.knowledge, lang))) mem.termsPresentedFor = mem.quote.quote_id;
      if (sent && isPurchaseQuestion(text)) mem.purchaseAsked = true;
    }
    const crm = await updateCrm(mem, { conversation: sent ? channel : (channel || 'whatsapp') });
    return { lead_id: mem.leadId, action: sent ? 'eligibility_notified' : 'eligibility_recorded', state, crm };
  }

  // Event pump handler: continues the same lead context on message.received; closes channels on opt-out events.
  async function handleEvent(ev) {
    try { return await handleEventInner(ev); } catch (err) {
      const leadId = ev?.data?.lead_id || ev?.lead_id || null;
      if (leadId) step(memoryFor(leadId), 'error', { code: err?.code ?? null, message: String(err?.message || err).slice(0, 300) });
      // The server could not be reached (network, 5xx): the message is forgotten as "seen", so the watcher's retry of the
      // event is answered. Whether an answer already went out is checked on the server first (alreadyAnswered).
      const status = Number(err?.status);
      const msgId = ev?.data?.message_id || ev?.payload?.message_id || null;
      if (leadId && msgId && (status === 0 || status >= 500 || /NETWORK|TIMEOUT|UNAVAILABLE/.test(String(err?.code || '')))) {
        const m = memoryFor(leadId);
        m.seenMessages?.delete(msgId);
        (m.retryingMessages ||= new Set()).add(msgId); // the retry must prove on the server that no reply went out
      }
      return { lead_id: leadId, action: 'error', stopped_reason: 'error', error: { code: err?.code ?? null, status: err?.status ?? null, message: String(err?.message || err).slice(0, 300) } };
    }
  }
  async function handleEventInner(ev) {
    const type = String(ev?.type || ev?.event_type || '');
    const data = ev?.data || ev?.payload || ev || {};
    const leadId = data.lead_id || ev?.lead_id;
    // An event below the highest sequence already seen: reordered delivery, or a reset log that started again at 1.
    const evSeq = Number(ev?.sequence);
    if (Number.isFinite(evSeq)) {
      if (evSeq < eventMaxSeq) await checkRunResetPaced();
      eventMaxSeq = Math.max(eventMaxSeq, evSeq);
      runSeen.maxSeq = Math.max(runSeen.maxSeq, evSeq);
    }
    if (!leadId) return null;
    const mem = memoryFor(leadId);
    // Set again by respond() from the customer's own line. Only an event the agent acts on starts a new turn: a
    // bookkeeping event of the same customer (handled beside a call or a written answer in flight) leaves it alone.
    if (/^message\.|^eligibility(?:_request)?\.(?:approved|rejected)$/i.test(type)) mem.turnAsksTerms = false;
    mem.knowledge = mem.knowledge || await know();
    if (/opt_?out|consent\.(?:revoked|withdrawn)/i.test(type)) {
      const ch = data.channel ? (data.channel === 'call' ? 'voice' : data.channel) : 'all';
      closeChannel(mem, data.scope === 'all' ? 'all' : ch, type);
      return { lead_id: leadId, action: 'channel_closed' };
    }
    // A bounced or failed outbound message reached nobody. A delay is not a failure (it is delivered later).
    const status = String(data.status || '').toLowerCase();
    if (/^message\.(?:failed|bounced|undeliver(?:ed|able)|delivery_failed)$/i.test(type)
      || (/^message\.(?:status(?:_changed)?|updated)$/i.test(type) && /^(?:failed|bounced|undeliver(?:ed|able))$/.test(status))) {
      return handleDeliveryFailure(mem, data, /bounce/i.test(type) || status === 'bounced' ? 'bounced' : 'failed');
    }
    const decision = /^eligibility(?:_request)?\.(approved|rejected)$/i.exec(type);
    if (decision) return handleEligibilityDecision(mem, data, decision[1].toLowerCase(), ev);
    if (type !== 'message.received') return null;
    const channel = data.channel;
    const messageId = data.message_id || ev.event_id;
    if (mem.seenMessages.has(messageId)) return { lead_id: leadId, action: 'duplicate' };
    mem.seenMessages.add(messageId);
    // Replayed after a restart (memory is empty, the server is not): a message we already answered is not answered again.
    const answered = await ops.alreadyAnswered(mem, data.message_id, channel);
    // A retry after an outage whose earlier reply cannot be ruled out: no answer now; the watcher offers the event again.
    if (answered === null) { mem.seenMessages.delete(messageId); throw Object.assign(new Error('cannot check on the server whether this message was already answered'), { code: 'DEDUP_UNREADABLE', status: 503 }); }
    if (answered) { mem.retryingMessages?.delete(data.message_id); step(mem, 'message_already_answered', { message_id: messageId }); return { lead_id: leadId, action: 'duplicate' }; }
    mem.lastInboundAt = Date.parse(ev?.occurred_at || ev?.created_at || '') || opt.now();
    // Reordered delivery: a message older than one already handled is recorded but not answered
    // (answering it would reply to a question the customer has moved on from, e.g. after a "not interested").
    const seq = Number(ev?.sequence);
    if (Number.isFinite(seq)) {
      if (mem.lastInboundSeq != null && seq < mem.lastInboundSeq) {
        mem.transcript.push({ channel, speaker: 'customer', text: String(data.text ?? data.body ?? '') });
        step(mem, 'message_stale', { channel, message_id: messageId, sequence: seq, after: mem.lastInboundSeq });
        const t = String(data.text ?? data.body ?? '');
        const h = hardStop(t);
        if (h === 'stop_all') { closeChannel(mem, 'all', 'customer_opt_out'); mem.customerStopped = true; mem.stopSeen = true; }
        else if (h === 'stop_channel') { closeChannel(mem, channel, 'customer_opt_out'); mem.customerStopped = true; mem.stopSeen = true; }
        const staleNo = h === 'no' || (!h && (classifyIntent(t, channel).intent === 'no' || (B.declineIn(t) && !t.includes('?'))));
        if (staleNo) { mem.saidNo = true; mem.saidNoByCustomer = true; }
        // A stop or a no that arrived out of order is written to the CRM at once (not only kept in this process's memory).
        if (h || staleNo) { if (!mem.lead) { try { await readLead(mem); } catch (err) { step(mem, 'consent_read_error', { code: err?.code ?? null, after: 'stale' }); } } await updateCrm(mem, { conversation: channel }); }
        return { lead_id: leadId, action: 'stale' };
      }
      mem.lastInboundSeq = seq;
    }
    if (data.thread_id) mem.threads[channel] = data.thread_id;
    // An e-mail carries a salutation and a signature around its content ("Merhaba,\n\nFiyat ne kadar?\n\nAslı"): every
    // reader below (stop, yes, question, topic, budget) reads the content. A chat message has no wrapper and is unchanged.
    const rawText = String(data.text ?? data.body ?? '');
    const text = channel === 'email' ? unwrapMail(rawText) : rawText;
    mem.transcript.push({ channel, speaker: 'customer', text: rawText }); // the record keeps the message as it came
    mem.delivery = null; // the customer is reachable again
    step(mem, 'message_received', { channel, message_id: messageId });
    if (!mem.lead || mem.consentUnknown) await readLead(mem); // unreadable consent last time: read again (throws → no contact)
    // A fresh memory (new process): the customer's earlier stop / no is re-derived from the lead's history first, so this
    // message is answered as the customer left it (an unreadable history does not block the answer to her own message).
    if (!mem.restored && !mem.crm) await restoreNextAction(mem);
    await retryRefusalMarker(mem);
    if (mem.allClosed || mem.closed.has(channel)) return { lead_id: leadId, action: 'ignored_closed_channel' };
    // The order state comes from the server once per process: a booked customer is served, never sold to again.
    if (!mem.order && !mem.orderChecked) { mem.orderChecked = true; try { mem.order = await findActiveOrder(mem); } catch (err) { step(mem, 'order_read_error', { code: err.code ?? null }); } }
    const r = await respond(mem, text, { channel, purpose: 'reply', msgId: messageId ?? null });
    // Asked for the details here, or on a channel without consent (the reply says they come here instead): they are in it.
    const detailsHere = r.requested === channel || (r.requested && r.requested !== channel && !channelAllowed(mem, r.requested));
    if (r.text && detailsHere && !r.booking) r.text = await withDetails(mem, r.text, channel, r.requested);
    let sent = null;
    // An e-mail answer keeps the customer's subject ("Re: <subject>"), so it stays in her thread.
    const subject = channel === 'email' && typeof data.subject === 'string' && data.subject.trim() ? (/^re:/i.test(data.subject.trim()) ? data.subject.trim() : `Re: ${data.subject.trim()}`) : null;
    if (r.text && !mem.closed.has(channel) && !mem.allClosed) sent = await send(mem, channel, r.text, { inReplyTo: data.message_id, subject });
    // The order the customer just agreed to, on the channel she closed in the same message: confirm it where she still is.
    else if (r.text && r.booking && !mem.allClosed) { const other = ['email', 'whatsapp'].find(ch => ch !== channel && channelAllowed(mem, ch)); if (other) sent = await send(mem, other, r.text); }
    if (sent) notePresented(mem, r.text);
    // Asked on one written channel for the details on the other: they go there, once per request (a replayed message was
    // already answered above and never gets here), as a summary of this request, never blocked as a repeat of an earlier one.
    const other = r.requested && r.requested !== channel && (r.requested === 'email' || r.requested === 'whatsapp') ? r.requested : null;
    if (!r.booking && other && channelAllowed(mem, other) && !mem.customerStopped && !mem.saidNo && !mem.allClosed) await sendRecap(mem, [other], { lines: [text] });
    else if (!r.booking && mem.wantsEmail && channel !== 'email') await followUps(mem, { afterVoice: false });
    const crm = await updateCrm(mem, { conversation: channel });
    return { lead_id: leadId, action: sent ? 'replied' : 'no_reply', intent: r.intent, booking: r.booking?.status ?? null, crm };
  }

  // Read-only plan for --dry: what the agent WOULD do for this lead. Makes no write call.
  async function plan(leadOrId) {
    const k = await know();
    // Stage and consent come from the run state (live lead shape); a lead without them is planned as "no consent".
    let lead = typeof leadOrId === 'string' ? (await K.readLeadWithState(client, leadOrId)).lead : leadOrId;
    if (!K.hasConsentFields(lead)) lead = (await K.leadsWithState(client, [lead]))[0];
    const consent = K.consentOf(lead);
    const tierId = K.tierForSegment(K.segmentOf(lead));
    const tier = tierId ? k.ticket(tierId) : null;
    const code = tierId ? K.bestCampaign(lead, tierId, k.campaigns, { basePrice: K.tierPriceOf(tier), now: opt.now() }) : null;
    const tmp = { closed: new Set(), allClosed: false, lead };
    const channel = consent.optedOutAll ? null : ['voice', 'whatsapp', 'email'].find(c => channelAllowed(tmp, c, consent)) || null;
    return {
      lead_id: K.leadIdOf(lead), name: K.nameOf(lead), segment: K.segmentOf(lead), residence: K.residenceOf(lead), language: K.languageOf(lead),
      budget_usd: K.budgetOf(lead), deal_stage: K.stageOf(lead), consent, channel, action: channel ? `contact via ${channel}` : 'no contact (no consent)',
      tier_id: tierId, tier_available: tier ? K.tierAvailableOf(tier) : null, approval_required: tier ? K.tierApprovalRequired(tier, k.policies) : null,
      campaign_code: code, recap_after_voice: channel === 'voice' && consent.whatsapp,
    };
  }

  return {
    workLead, book, handleEvent, plan, respond, updateCrm, memory: memoryFor, memories, chooseChannel, options: opt,
    setLessons(lessons) { lessonList = Array.isArray(lessons) ? lessons.slice() : []; return lessonList.length; },
    lessons() { return lessonList.slice(); },
    systemPromptFor(leadId, ctx = { channel: 'voice', turnsLeft: opt.maxTurns, purpose: 'reply' }) { return systemPrompt(memoryFor(leadId), ctx); },
  };
}

// ---------------------------------------------------------------- helpers
// The customer's concern in the CRM's own key_objection labels (first match wins), or null. Customer lines only.
const OBJECTIONS = [
  ['value_vs_online_networking', /zoom|linkedin|(?<!\p{L})online|çevrim\s*içi|uzaktan|sanal(?!\p{L})|virtual|canlı\s+yayın|livestream|kayıt(?:lar)?(?!\p{L})|recording|in[- ]person|yüz\s+yüze|neden\s+gel|why\s+(?:should\s+i\s+)?(?:come|attend|fly)/iu],
  ['travel_justification', /(?:uçak|uçuş|otel|konaklama|vize|seyahat|yol\s+masraf|flight|hotel|accommodation|travel|visa|airfare)\p{L}*[^.?!]{0,60}(?:masraf|pahalı|ödemek|maliyet|değer|cost|expensive|pay|worth|justify)|(?:masraf|maliyet|cost|expensive|worth)[^.?!]{0,40}(?:uçak|uçuş|otel|seyahat|flight|hotel|travel|trip)/iu],
  ['investor_matching_expectation', /(?:yatırımcı|investor|vc)\p{L}*[^.?!]{0,50}(?:görüş|buluş|tanış|eşleş|garanti|kesin|meet|match|guarantee|intro)|(?:görüşme|meeting|match)\p{L}*[^.?!]{0,30}(?:yatırımcı|investor|vc)/iu],
  ['ticket_eligibility', /(?:hangi|which)\s+(?:bilet|pass|ticket)|uygun\s+mu(?:yum)?|eligib|öğrenci\p{L}*\s+(?:belge|indirim)|(?:am\s+i|do\s+i)\s+(?:eligible|qualify)/iu],
  ['price', /pahalı|(?:çok|biraz)\s+yüksek|expensive|too\s+(?:much|high)|can['’]?t\s+afford|bütçem(?!\p{L})|over\s+my\s+budget/iu],
];
function objectionIn(text) {
  const s = String(text || '');
  if (!s.trim()) return null;
  return (OBJECTIONS.find(([, re]) => re.test(s)) || [null])[0];
}
// The server refused a voice start because it wants a persona_id (same test as serve.js isPersonaDemand).
function personaDemand(err) {
  if (!err) return false;
  if (err.status === 404 && err.code === 'PERSONA_NOT_FOUND') return true;
  return (err.status === 422 || err.status === 400) && /persona/i.test(`${err.message} ${JSON.stringify(err.details ?? '')}`);
}
const activityIdOf = a => { const x = a?.activity ?? a?.data ?? a; const id = x?.activity_id ?? x?.id ?? null; return typeof id === 'string' || typeof id === 'number' ? String(id) : null; };
function normalizeDecision(out) {
  const o = out && typeof out === 'object' ? out : {};
  const f = o.facts_learned && typeof o.facts_learned === 'object' ? o.facts_learned : {};
  return {
    customer_intent: INTENTS.includes(o.customer_intent) ? o.customer_intent : 'other',
    customer_language: ['tr', 'en', 'mixed'].includes(o.customer_language) ? o.customer_language : 'mixed',
    facts_learned: {
      budget_usd: typeof f.budget_usd === 'number' ? f.budget_usd : null, goal: typeof f.goal === 'string' ? f.goal : null,
      objection: typeof f.objection === 'string' ? f.objection : null, wants_quantity: Number.isInteger(f.wants_quantity) ? f.wants_quantity : null,
      residence: typeof f.residence === 'string' ? f.residence : null, wants_matchmaking: f.wants_matchmaking === true ? true : null,
      wants_email: f.wants_email === true ? true : null,
    },
    next_move: MOVES.includes(o.next_move) ? o.next_move : 'answer',
    reply_text: typeof o.reply_text === 'string' ? o.reply_text : '',
    disposition: DISPOSITIONS.includes(o.disposition) ? o.disposition : null,
    customer_text_en: typeof o.customer_text_en === 'string' && o.customer_text_en.trim() ? o.customer_text_en.slice(0, 2000) : null,
  };
}
// Intent read by code alone (model unavailable): stops and refusals, an explicit unconditional yes or wish to buy,
// a question, otherwise "other". Deliberately narrow: a missed yes costs a turn, a false yes would book without agreement.
const YES_WORD_RE = /(?<!\p{L})(?:yes|yeah|yep|sure|okay|ok|deal|evet|tamam|kabul|onaylıyorum|go\s+ahead|let'?s\s+proceed|let\s+us\s+proceed|devam\s+edelim)(?!\p{L})/iu;
// "Evet, buyrun." / "Merhaba, dinliyorum." opening a call is a greeting, not a yes.
const CALL_GREETING_RE = /^(?:(?:evet,?\s*(?:buyrun|konuşabiliriz|dinliyorum)|merhaba,?\s*(?:dinliyorum|buyrun)?|alo|hello|hi|yes,?\s*(?:speaking|go on))[.!,]?\s*)+/iu;
function codeIntent(text, channel = 'whatsapp') {
  const s = String(text || '').replace(CALL_GREETING_RE, '');
  const hard = hardStop(s);
  if (hard) return hard;
  const ch = channel === 'voice' ? 'call' : channel;
  const rule = classifyIntent(s, ch).intent;
  if (['stop_all', 'stop_channel', 'no'].includes(rule) || (rule === 'yes_if' && conditionalIn(s))) return rule;
  // A deferral is read in what the customer says after accepting the last answer: "Bu bilgi karar vermem açısından faydalı
  // oldu. Ama … masrafına değip değmeyeceğinden emin değilim." accepts and objects; it puts nothing off.
  const core = withoutAcceptance(s) || s;
  if (rule === 'later' && (core === s || classifyIntent(core, ch).intent === 'later')) return 'later';
  // "Teşekkürler, şu an için karar vermeyeceğim.": a deferral, not a refusal (B.deferralNotDecline, shared with s_defers).
  if (B.declineIn(s) && !s.includes('?')) return 'no';
  if (B.deferralNotDecline(core) && !core.includes('?')) return 'later';
  if ((YES_WORD_RE.test(s) || BUY_WISH_RE.test(s)) && isUnconditionalYes(s, 'yes')) return 'yes';
  if (YES_WORD_RE.test(s) && conditionalIn(s)) return 'yes_if';
  return K.isQuestion(s) ? 'question' : 'other';
}
function isUnconditionalYes(text, modelIntent) {
  if (modelIntent !== 'yes') return false;
  const s = String(text || '');
  if (conditionalIn(s) || !AFFIRMATIVE_RE.test(s) || hardStop(s)) return false;
  // "Tamam, mantıklı." only acknowledges; "Tamam, düşüneceğim." / "yes, email me that, we decide tomorrow" puts it off.
  if (!B.strongYes(s) || B.deferralIn(s)) return false;
  const rule = classifyIntent(s).intent;
  return rule !== 'no' && rule !== 'stop_all' && rule !== 'stop_channel'; // yes_if: conditionalIn above (side remarks aside)
}
function nextCustomerText(res) {
  const n = res?.next ?? res?.customer ?? res?.reply ?? null;
  if (n && typeof n === 'object' && (!n.speaker || n.speaker === 'customer') && typeof n.text === 'string') return n.text;
  if (typeof n === 'string') return n;
  if (typeof res?.customer_text === 'string') return res.customer_text;
  return null;
}
function sessionOver(res) {
  const s = String(res?.state ?? res?.status ?? res?.simulation?.state ?? '').toLowerCase();
  return ['completed', 'ended', 'timed_out', 'timeout', 'closed', 'capped', 'failed'].includes(s) || res?.done === true;
}
function withTimeout(promise, ms, controller = null) {
  if (!ms) return promise;
  let t;
  // The cancelled call rejects after the race is decided; that late rejection is expected, not an unhandled one.
  if (controller) Promise.resolve(promise).catch(() => {});
  return Promise.race([promise, new Promise((_, reject) => { t = setTimeout(() => {
    reject(Object.assign(new Error(`model reply timeout after ${ms} ms`), { modelTimeout: true, ms }));
    if (controller) controller.abort();
  }, ms); })])
    .finally(() => clearTimeout(t));
}

module.exports = { statedBudget, isClosingLine, withoutAcceptance, unwrapMail, hardStop, createAgent, CANNED: T, UNANSWERED_RE, TURN_SCHEMA, TURN_SCHEMA_CORE, STAGES, MOVES, detectLanguage, lineLanguage, isPurchaseQuestion, isUnconditionalYes, normalizeDecision, quoteView, renderTerms,
  legalMoves, legacyChoose, legacyTrace, DECIDER_MODES, DECIDER_TIMEOUT_MS };
// Read-only exports for the Minion signal reader (src/gc/minion/signals.js): the same text rules the agent uses.
Object.assign(module.exports, { STOP_ALL_RE, STOP_CHANNEL_RE, REFUSAL_RE, REQUEST_RE, CLOSING_RE, CALL_GREETING_RE, CONDITIONAL_RE,
  AFFIRMATIVE_RE, YES_WORD_RE, BUY_WISH_RE, declinesCampaign, PRICE_Q_RE, requestedChannel, foldStop, codeIntent, quantityIn });
