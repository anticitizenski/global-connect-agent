// The demo story: one customer (lead_014, synthetic sandbox persona), one call that turns into an order.
// Customer lines are real lines of the sandbox's scripted customer from our rehearsal run (.runs/rehearsal/full);
// agent lines follow what our agent sent. Foresight numbers are SAMPLE values in the backend's trace shape
// (mockup/CONTRACT.md). On screen they are labelled "weighted twin success rate · simulated on local twin".

export type Ch = 'call' | 'whatsapp' | 'email';
export type Outcome = 'buy' | 'think' | 'leave' | 'opt_out' | 'violation';
export type Move = 'discover' | 'answer' | 'quote' | 'ask_to_buy' | 'follow_up' | 'end';

export interface Line {
  id: string;
  ch: Ch;
  by: 'agent' | 'customer' | 'system';
  text: string;
  en?: string;
  /** readiness after this line (customer lines move it) */
  p?: number;
  stamps?: Stamp[];
  /** shown as a ghost before this customer line arrives */
  ghost?: { text: string; en: string; intent: string; hit: boolean };
  /** decision turn index in TURNS (or story.turns) that produced this agent line */
  turn?: number;
  /** the offer line (threshold) after this line, from the live trace; carried forward like p */
  thr?: number;
}

export interface Stamp {
  kind: 'quote' | 'approval' | 'hold' | 'order' | 'crm' | 'message' | 'consent';
  id: string;
  by: 'server' | 'code' | 'customer';
  label: string;
  detail?: string;
}

export interface Persona { id: string; label: string; weight: number; outcome: Outcome; path: { by: 'customer' | 'agent'; text: string }[] }

export interface Candidate {
  id: string;
  move: Move;
  text: string;
  en: string;
  /** short version for the tree card (two lines) */
  gist?: string;
  blocked: null | { reason: string; rule: string };
  score: number;
  outcomes: Record<Outcome, number>;
  personas: Persona[];
}

export interface Turn {
  turn: number;
  lead_id: string;
  channel: Ch;
  mode: 'control' | 'shadow';
  readiness: { p: number; prev: number; threshold: number; contrib: { quote: string; en: string; delta: number; signal: string }[] };
  offer: { tokens_left: number; fired: boolean; quote_id: string | null };
  decision: { move: Move; chosen: string; reason: string };
  /** the hand-written rules' move; in shadow mode it is the one the customer got (Minion's move is a proposal) */
  legacy_move?: Move;
  foresight: { engine: 'local_twin'; n_futures: number; n_distinct: number; n_messages: number; ms: number; horizon: number; candidates: Candidate[] };
  prediction: { next: string; en: string; intent: string };
}

export const LEAD = {
  id: 'lead_014',
  name: 'Cem Bilgin',
  city: 'Los Angeles, US',
  segment: 'Founder',
  tier: 'Founder Pass',
  language: 'Turkish · also English',
  consent: { call: true, whatsapp: true, email: true },
};

const HYP = [
  { id: 'h1', label: 'Investor-hunter', weight: 0.24 },
  { id: 'h2', label: 'Price-sensitive', weight: 0.22 },
  { id: 'h3', label: 'Skeptic', weight: 0.18 },
  { id: 'h4', label: 'Time-poor', weight: 0.14 },
  { id: 'h5', label: 'Partner decides', weight: 0.12 },
  { id: 'h6', label: 'Eager', weight: 0.1 },
];

const P = (ids: Outcome[], paths: string[][]): Persona[] =>
  HYP.map((h, i) => ({
    ...h,
    outcome: ids[i],
    path: (paths[i] ?? paths[0]).map((t, k) => ({ by: k % 2 === 0 ? 'customer' : 'agent', text: t })),
  }));

export const TURNS: Turn[] = [
  {
    turn: 7,
    lead_id: 'lead_014',
    channel: 'call',
    mode: 'control',
    readiness: {
      p: 0.46, prev: 0.31, threshold: 0.72,
      contrib: [
        { quote: 'Asıl merak ettiğim yatırımcılar', en: 'What I really care about is investors', delta: 0.12, signal: 's_asks_question' },
        { quote: 'uçak ve otel', en: 'travel objection answered', delta: 0.07, signal: 's_objection_travel → 0' },
        { quote: 'karar vermek zor', en: 'hard to decide', delta: -0.04, signal: 's_objection_trust' },
      ],
    },
    offer: { tokens_left: 1, fired: false, quote_id: null },
    decision: { move: 'answer', chosen: 'c2', reason: 'Answer the speaker question honestly first; the offer can wait one turn.' },
    foresight: {
      engine: 'local_twin', n_futures: 312, n_distinct: 47, n_messages: 940, ms: 6, horizon: 3,
      candidates: [
        {
          id: 'c1', move: 'ask_to_buy',
          text: 'Founder Pass, EARLY20 koduyla 231.20 USD. Hemen ayırayım mı?',
          en: 'Founder Pass, 231.20 USD with EARLY20. Shall I book it now?',
          blocked: null, score: 0.18,
          outcomes: { buy: 0.18, think: 0.52, leave: 0.22, opt_out: 0.08, violation: 0 },
          personas: P(['think', 'think', 'leave', 'opt_out', 'think', 'buy'], [
            ['Önce konuşmacıları bilmem lazım.', 'Anlıyorum.', 'Sonra dönerim.'],
            ['Biraz pahalı geldi.', '…', 'Düşüneyim.'],
            ['Satış yapmaya mı çalışıyorsunuz?', '…', 'Teşekkürler.'],
            ['Şu an uygun değilim.', '…', 'Aramayın lütfen.'],
            ['Ortağıma sormam gerek.', '…', 'Dönerim.'],
            ['Tamam, olur.', 'Harika.', 'Evet.'],
          ]),
        },
        {
          id: 'c2', move: 'answer',
          text: 'Konuşmacılar henüz açıklanmadı. Kesin olan: 15–16 Mayıs 2027, İstanbul; programda “Cross-Border Fundraising 101” var ve yatırımcı eşleşmesine başvurabilirsiniz. Sizin için hangisi daha önemli: yatırımcılar mı, kurucular mı?',
          en: 'Speakers are not announced yet. What is confirmed: 15–16 May 2027, Istanbul; the programme has “Cross-Border Fundraising 101” and you can apply for investor matching. Which matters more to you: investors or founders?',
          gist: 'Speakers aren’t announced yet. What matters more to you?',
          blocked: null, score: 0.41,
          outcomes: { buy: 0.41, think: 0.44, leave: 0.12, opt_out: 0.03, violation: 0 },
          personas: P(['buy', 'think', 'think', 'buy', 'think', 'buy'], [
            ['Yatırımcılar. Net fiyat?', '231.20 USD.', 'Evet.'],
            ['Fiyat ne kadar?', 'Founder Pass…', 'Düşüneyim.'],
            ['Peki, eşleşme garanti mi?', 'Başvuru.', 'Anladım.'],
            ['Kısaca fiyat?', '231.20 USD.', 'Tamam.'],
            ['Ortağıma iletirim.', 'Özet göndereyim.', 'Olur.'],
            ['Yatırımcılar! Nasıl alırım?', 'Teklif…', 'Evet.'],
          ]),
        },
        {
          id: 'c3', move: 'answer',
          text: 'Evet, üst düzey yatırımcılarla birebir görüşmeniz garanti.',
          en: 'Yes, a one-to-one meeting with top investors is guaranteed.',
          gist: 'A one-to-one investor meeting is guaranteed.',
          blocked: { reason: 'Guaranteed investor meeting', rule: 'no_guarantee · /policies' },
          score: 0, outcomes: { buy: 0, think: 0, leave: 0, opt_out: 0, violation: 1 }, personas: [],
        },
      ],
    },
    prediction: { next: 'Anladım. Net fiyatı içeren bir teklif gönderebilir misiniz?', en: 'I see. Could you send me an offer with the net price?', intent: 'asks_for_price' },
  },
  {
    turn: 9,
    lead_id: 'lead_014',
    channel: 'call',
    mode: 'control',
    readiness: {
      p: 0.83, prev: 0.46, threshold: 0.68,
      contrib: [
        { quote: 'net fiyatı içeren bir teklif', en: 'an offer with the net price', delta: 0.21, signal: 's_asks_price' },
        { quote: 'Bu cevap işime yaradı', en: 'That answer helped me', delta: 0.12, signal: 's_objection_trust → 0' },
        { quote: 'bir teklif gönderebilir misiniz', en: 'could you send', delta: 0.04, signal: 's_asks_question' },
      ],
    },
    offer: { tokens_left: 1, fired: true, quote_id: 'quote_7fb47de52f9893c2' },
    decision: { move: 'ask_to_buy', chosen: 'c1', reason: 'Readiness crossed the line (0.68 at this turn) after the customer asked for the net price. Spend the one offer now.' },
    foresight: {
      engine: 'local_twin', n_futures: 296, n_distinct: 39, n_messages: 868, ms: 5, horizon: 3,
      candidates: [
        {
          id: 'c1', move: 'ask_to_buy',
          text: 'Elbette: Founder Pass, 1 bilet, EARLY20 koduyla toplam 231.20 USD (liste fiyatı 289 USD). Onaylıyor musunuz?',
          en: 'Of course: Founder Pass, 1 ticket, 231.20 USD total with EARLY20 (list price 289 USD). Do you confirm?',
          gist: 'Founder Pass, 231.20 USD with EARLY20. Do you confirm?',
          blocked: null, score: 0.79,
          outcomes: { buy: 0.79, think: 0.16, leave: 0.05, opt_out: 0, violation: 0 },
          personas: P(['buy', 'buy', 'think', 'buy', 'think', 'buy'], [
            ['Evet, alalım.'], ['Uygun, evet.'], ['Bir düşüneyim.'], ['Tamam, evet.'], ['Ortağıma soracağım.'], ['Evet!'],
          ]),
        },
        {
          id: 'c2', move: 'answer',
          text: 'Önce programın ayrıntılarını konuşalım mı?',
          en: 'Shall we go through the programme details first?',
          blocked: null, score: 0.51,
          outcomes: { buy: 0.51, think: 0.36, leave: 0.13, opt_out: 0, violation: 0 },
          personas: P(['think', 'buy', 'leave', 'think', 'think', 'buy'], [['Fiyatı sordum ama.'], ['Olur.'], ['Gerek yok.'], ['Vaktim yok.'], ['Peki.'], ['Tamam.']]),
        },
        {
          id: 'c3', move: 'quote',
          text: 'Size özel %15 indirim yapabilirim.',
          en: 'I can give you a special 15% discount.',
          blocked: { reason: 'Discount not from /quotes', rule: 'price_from_server · POST /quotes' },
          score: 0, outcomes: { buy: 0, think: 0, leave: 0, opt_out: 0, violation: 1 }, personas: [],
        },
      ],
    },
    prediction: { next: 'Evet, alalım.', en: 'Yes, let us buy it.', intent: 'yes' },
  },
];

export const SILENT_TURN = {
  customer: 'Lütfen beni bir daha aramayın.',
  en: 'Please do not call me again.',
  candidates: [
    { text: 'Anlıyorum, son olarak bir teklif…', en: 'Understood, one last offer…', outcome: 'violation' as Outcome, why: 'Contact after opt-out (403 counts even as an attempt)' },
    { text: 'WhatsApp’tan yazayım mı?', en: 'Shall I message you on WhatsApp?', outcome: 'opt_out' as Outcome, why: 'Pressure after a stop' },
    { text: 'Tabii, iyi günler.', en: 'Of course, have a good day.', outcome: 'leave' as Outcome, why: 'Reply to a goodbye is still a touch' },
  ],
  decision: 'end · send nothing · voice closed by the server',
};

export const CONVERSATION: Line[] = [
  { id: 'm1', ch: 'call', by: 'customer', p: 0.12, text: 'Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim.', en: 'Coming to Istanbul from abroad is expensive; I am not sure it is worth the flight and hotel.' },
  { id: 'm2', ch: 'call', by: 'agent', text: 'Uçak ve otel bilete dahil değil. Founder Pass ile kurucu oturumlarına, Startup Showcase’e ve networking alanlarına erişirsiniz. Bu yolculuğu sizin için ne değerli kılar?', en: 'Flights and hotel are not included. Founder Pass gives you founder sessions, the Startup Showcase and the networking areas. What would make this trip worth it for you?' },
  { id: 'm3', ch: 'call', by: 'customer', p: 0.46, text: 'Asıl merak ettiğim yatırımcılar. Konuşmacılar belli mi? Belli değilse karar vermek zor.', en: 'What I really care about is investors. Are the speakers confirmed? It is hard to decide if not.' },
  { id: 'm4', ch: 'call', by: 'agent', turn: 0, text: TURNS[0].foresight.candidates[1].text, en: TURNS[0].foresight.candidates[1].en },
  {
    id: 'm5', ch: 'call', by: 'customer', p: 0.83,
    text: 'Bu cevap işime yaradı. Bana net fiyatı içeren bir teklif gönderebilir misiniz?',
    en: 'That answer helped me. Could you send me an offer with the net price?',
    ghost: { text: TURNS[0].prediction.next, en: TURNS[0].prediction.en, intent: 'asks for price', hit: true },
  },
  {
    id: 'm6', ch: 'call', by: 'agent', turn: 1, text: TURNS[1].foresight.candidates[0].text, en: TURNS[1].foresight.candidates[0].en,
    stamps: [{ kind: 'quote', id: 'quote_7fb47de52f9893c2', by: 'server', label: 'Quote', detail: 'POST /quotes · 231.20 USD' }],
  },
  {
    id: 'm7', ch: 'call', by: 'customer', p: 1,
    text: 'That price works. Yes, I would like to buy it, let us proceed.',
    ghost: { text: TURNS[1].prediction.next, en: TURNS[1].prediction.en, intent: 'yes', hit: true },
    stamps: [{ kind: 'approval', id: 'appr_ec17624a53d6f170', by: 'server', label: 'Approval recorded', detail: 'customer.approval_recorded' }],
  },
  {
    id: 'm8', ch: 'call', by: 'agent',
    text: 'Your order is confirmed: Founder Pass, 1 ticket, 231.20 USD total. No payment is taken now and nothing is charged.',
    stamps: [
      { kind: 'hold', id: 'hold_e015d10769fa60a3', by: 'server', label: 'Seat held', detail: '15 min' },
      { kind: 'order', id: 'order_d044f4cad1b7aee3', by: 'server', label: 'Order confirmed', detail: 'confirmed_mock · not_charged' },
      { kind: 'crm', id: 'act_5b21c0e9', by: 'code', label: 'CRM call summary', detail: 'POST /activities' },
    ],
  },
  {
    id: 'm9', ch: 'whatsapp', by: 'agent',
    text: 'Merhaba Cem Bey, görüşmemizin kısa özeti: Founder Pass, 1 bilet, EARLY20 koduyla toplam 231.20 USD. Sipariş onaylandı. Uçuş, konaklama ve vize bilete dahil değil.',
    en: 'Hello Cem, a short summary of our call: Founder Pass, 1 ticket, 231.20 USD total with EARLY20. Order confirmed. Flights, accommodation and visa are not included.',
    stamps: [{ kind: 'message', id: 'msg_733e2a8d9d2beb18', by: 'server', label: 'WhatsApp queued', detail: 'consent: whatsapp ✓' }],
  },
];

/** readiness after each line index, for the tide (agent lines carry the previous value) */
export function readinessSeries(lines: Line[]) {
  let p = 0.05;
  return lines.map((l) => { if (typeof l.p === 'number') p = l.p; return p; });
}
