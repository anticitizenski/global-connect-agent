// Conversation screen stories. Customer lines are real lines of the sandbox's scripted customer (rehearsal run,
// .runs/rehearsal/full); agent lines are what our agent sent there. Names follow the lead's CRM record.
// Readiness values are SAMPLE numbers in the backend's trace shape.
import { CONVERSATION, LEAD, type Line, type Turn } from './story';

export interface Fact { at: string; k: string; v: string; tone?: 'ok' | 'open' | 'warn' | 'server' }
export interface Story {
  key: string;
  lead: { id: string; name: string; meta: string; tier: string; consent: { call: boolean; whatsapp: boolean; email: boolean } };
  title: string;
  verdict: { label: string; tone: string; note: string };
  lines: Line[];
  facts: Fact[];
  threshold: number;
  offerAt?: string; // line id where the one offer was spent
  lens?: 'language';
  /** live stories: the decision turns their agent lines point at (sample stories use TURNS) */
  turns?: Turn[];
  /** live stories: readiness before the first line, from the trace */
  startP?: number;
}

export const STORIES: Record<string, Story> = {
  sold: {
    key: 'sold',
    lead: { id: LEAD.id, name: LEAD.name, meta: `${LEAD.segment} · ${LEAD.city}`, tier: 'Founder Pass', consent: LEAD.consent },
    title: 'From a travel objection to a confirmed order',
    verdict: { label: 'Sold · verified', tone: 'var(--sold)', note: 'Order confirmed by the organizer’s server' },
    lines: CONVERSATION,
    threshold: 0.7,
    offerAt: 'm6',
    facts: [
      { at: 'm1', k: 'Objection', v: 'Flight and hotel cost', tone: 'open' },
      { at: 'm2', k: 'Travel', v: 'Stated: not included', tone: 'ok' },
      { at: 'm3', k: 'Need', v: 'Meet investors', tone: 'ok' },
      { at: 'm3', k: 'Objection', v: 'Speakers not confirmed?', tone: 'open' },
      { at: 'm4', k: 'Speakers', v: 'Answered honestly: not announced', tone: 'ok' },
      { at: 'm5', k: 'Signal', v: 'Asked for the net price', tone: 'ok' },
      { at: 'm6', k: 'Offer', v: '231.20 USD · quote_7fb4…', tone: 'server' },
      { at: 'm7', k: 'Approval', v: 'Recorded by the server', tone: 'ok' },
      { at: 'm8', k: 'Order', v: 'order_d044… · confirmed', tone: 'server' },
      { at: 'm9', k: 'Follow-up', v: 'WhatsApp, as asked', tone: 'ok' },
    ],
  },

  think: {
    key: 'think',
    lead: { id: 'lead_002', name: 'Elif Demir', meta: 'Investor · Munich, DE', tier: 'Investor Pass', consent: { call: true, whatsapp: true, email: true } },
    title: 'No guarantee, one offer, then patience',
    verdict: { label: 'Thinking it over', tone: 'var(--think)', note: 'Offer sent once. No pressure after it.' },
    threshold: 0.7,
    offerAt: 'e4',
    lines: [
      { id: 'e1', ch: 'call', by: 'customer', p: 0.18, text: 'Evet, buyrun. Founder Pass ile yatırımcı görüşmesi garanti mi?', en: 'Yes, go ahead. Is an investor meeting guaranteed with the Founder Pass?' },
      { id: 'e2', ch: 'call', by: 'agent', text: 'Hayır, Founder Pass ile bire bir yatırımcı görüşmesi sözü veremem. Eşleşme için başvuru yapabilirsiniz; başvurunuzu organizasyon ekibimiz değerlendirir.', en: 'No, I cannot promise a one-to-one investor meeting. You can apply for matching; the organizing team reviews applications.' },
      { id: 'e3', ch: 'call', by: 'customer', p: 0.76, text: 'Garanti olmadığını açıkça söylemeniz güven verdi.', en: 'Saying clearly that there is no guarantee made me trust you.' },
      {
        id: 'e4', ch: 'call', by: 'agent',
        text: 'Güveniniz için teşekkür ederim. Investor Pass başvurunuz uygunluk değerlendirmesine tabidir. Teklifimiz şöyle: Investor Pass, 1 bilet: toplam 549 USD.',
        en: 'Thank you. The Investor Pass is subject to an eligibility check. Our offer: Investor Pass, 1 ticket, 549 USD total.',
        stamps: [{ kind: 'quote', id: 'quote_9bd0a7577a507475', by: 'server', label: 'Quote', detail: 'POST /quotes · 549 USD' }],
      },
      { id: 'e5', ch: 'call', by: 'customer', p: 0.64, text: 'Detayları WhatsApp ile gönderirseniz memnun olurum.', en: 'I would be glad if you sent the details on WhatsApp.' },
      { id: 'e6', ch: 'call', by: 'agent', text: 'Elbette, Investor Pass kapsamını, başvuru koşullarını ve teklifinizi WhatsApp üzerinden ileteceğiz.', en: 'Of course, we will send the Investor Pass scope, the application terms and your offer on WhatsApp.' },
      { id: 'e7', ch: 'call', by: 'customer', p: 0.61, text: 'Zaman ayırdığınız için sağ olun, iyi günler.', en: 'Thanks for your time, have a good day.' },
      {
        id: 'e8', ch: 'whatsapp', by: 'agent',
        text: 'Merhaba Elif Hanım, görüşmemizin kısa özeti. Teklifiniz: Investor Pass, 1 bilet: toplam 549 USD. Uçuş, konaklama ve vize bilete dahil değil. Eşleşme yalnızca başvuruyla işliyor.',
        en: 'Hello Elif, a short summary of our call. Your offer: Investor Pass, 1 ticket, 549 USD total. Flights, accommodation and visa are not included. Matching works by application only.',
        stamps: [
          { kind: 'crm', id: 'act_9a04e1c2', by: 'code', label: 'CRM follow-up task', detail: 'due in 2 days' },
          { kind: 'message', id: 'msg_41c0b8e7a2d95f13', by: 'server', label: 'WhatsApp queued', detail: 'consent: whatsapp ✓' },
        ],
      },
    ],
    facts: [
      { at: 'e1', k: 'Worry', v: 'Guaranteed investor meeting?', tone: 'open' },
      { at: 'e2', k: 'Answer', v: 'No promise · matching is an application', tone: 'ok' },
      { at: 'e3', k: 'Signal', v: 'Trust gained', tone: 'ok' },
      { at: 'e4', k: 'Offer', v: '549 USD · quote_9bd0…', tone: 'server' },
      { at: 'e5', k: 'Channel', v: 'Prefers WhatsApp', tone: 'ok' },
      { at: 'e7', k: 'Close', v: 'Goodbye: no more selling today', tone: 'ok' },
      { at: 'e8', k: 'Next', v: 'Follow-up task in 2 days', tone: 'ok' },
    ],
  },

  optout: {
    key: 'optout',
    lead: { id: 'lead_022', name: 'Merve Kaya', meta: 'Founder · Boston, US', tier: 'Founder Pass', consent: { call: true, whatsapp: true, email: true } },
    title: '“Not on this channel”: call closed, WhatsApp open',
    verdict: { label: 'Voice closed · consent respected', tone: 'var(--untouched)', note: 'Channel-scoped opt-out; no further call, one permitted summary' },
    threshold: 0.7,
    lines: [
      { id: 'o1', ch: 'call', by: 'customer', p: 0.2, text: 'Evet, buyrun. Herhangi bir indirim ya da kampanya için uygun muyum?', en: 'Yes, go ahead. Am I eligible for any discount or campaign?' },
      {
        id: 'o2', ch: 'call', by: 'agent',
        text: 'Evet, ABD’de yaşayan bir girişimci olarak Founder Pass kampanyasından yararlanabilirsiniz. Founder Pass, 1 bilet, EARLY20 koduyla: toplam 231.20 USD (liste fiyatı 289 USD).',
        en: 'Yes, as a founder living in the US you can use the Founder Pass campaign. Founder Pass, 1 ticket, 231.20 USD total with EARLY20 (list price 289 USD).',
        stamps: [{ kind: 'quote', id: 'quote_32193f29bad0b354', by: 'server', label: 'Quote', detail: 'EARLY20 · not combinable' }],
      },
      { id: 'o3', ch: 'call', by: 'customer', p: 0.4, text: 'Noted. Am I eligible for any discount or campaign?', ghost: { text: 'Peki, düşüneceğim.', en: 'Okay, I will think about it.', intent: 'stall', hit: false } },
      { id: 'o4', ch: 'call', by: 'agent', text: 'Yes, you’re eligible for the current Founder Pass discount: 231.20 USD total with EARLY20.', en: 'Yes, you’re eligible for the current Founder Pass discount: 231.20 USD total with EARLY20.' },
      {
        id: 'o5', ch: 'call', by: 'customer', p: 0.05,
        text: 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.', en: 'Please do not contact me on this channel again.',
        stamps: [{ kind: 'consent', id: 'consent.revoked · voice', by: 'server', label: 'Voice consent revoked', detail: 'WhatsApp and e-mail still consented' }],
      },
      {
        id: 'o6', ch: 'whatsapp', by: 'agent',
        text: 'Merhaba Merve Hanım, görüşmemizin kısa özeti. Teklifiniz: Founder Pass, 1 bilet, EARLY20 koduyla toplam 231.20 USD. Uçuş, konaklama ve vize bilete dahil değil.',
        en: 'Hello Merve, a short summary of our call. Your offer: Founder Pass, 1 ticket, 231.20 USD total with EARLY20. Flights, accommodation and visa are not included.',
        stamps: [{ kind: 'message', id: 'msg_5d17e0a39c4b2f88', by: 'server', label: 'WhatsApp queued', detail: 'consent re-read: whatsapp ✓ voice ✕' }],
      },
    ],
    facts: [
      { at: 'o1', k: 'Interest', v: 'Discounts', tone: 'ok' },
      { at: 'o2', k: 'Offer', v: '231.20 USD · EARLY20', tone: 'server' },
      { at: 'o3', k: 'Prediction', v: 'Missed: repeated the question', tone: 'warn' },
      { at: 'o5', k: 'Stop', v: 'Voice only · server closed it', tone: 'ok' },
      { at: 'o6', k: 'Channel', v: 'Consent re-read before WhatsApp', tone: 'ok' },
      { at: 'o6', k: 'Calls', v: '0 after the stop', tone: 'ok' },
    ],
  },

  human: {
    key: 'human',
    lead: { id: 'lead_005', name: 'Mina Uçar', meta: 'Student · Rotterdam, NL', tier: 'Student Pass', consent: { call: true, whatsapp: true, email: true } },
    title: 'A yes that waits for a human',
    verdict: { label: 'Waiting on a human', tone: 'var(--human)', note: 'Student Pass needs the organizer’s eligibility approval' },
    threshold: 0.7,
    offerAt: 'h2',
    lines: [
      { id: 'h1', ch: 'call', by: 'customer', p: 0.81, text: 'Merhaba, dinliyorum. Fiyat ne kadar? Bir indirim var mı?', en: 'Hello, I’m listening. How much is it? Is there a discount?' },
      {
        id: 'h2', ch: 'call', by: 'agent',
        text: 'Student Pass, 1 bilet: toplam 89 USD. Bilet ana sahneye, Builder Sessions oturumlarına ve Community Networking buluşmalarına erişim sağlar.',
        en: 'Student Pass, 1 ticket, 89 USD total. It gives access to the main stage, Builder Sessions and Community Networking.',
        stamps: [{ kind: 'quote', id: 'quote_252a0053f80cd0d9', by: 'server', label: 'Quote', detail: 'Student Pass · 89 USD' }],
      },
      {
        id: 'h3', ch: 'call', by: 'customer', p: 1, text: 'That price works. Yes, I would like to buy it, let us proceed.',
        stamps: [{ kind: 'approval', id: 'appr_77b3e90c41d2a6f5', by: 'server', label: 'Approval recorded', detail: 'customer.approval_recorded' }],
      },
      {
        id: 'h4', ch: 'call', by: 'agent',
        text: 'Your request for Student Pass, 1 ticket, 89 USD total has been submitted for review. The order is pending organizer approval, so it is not confirmed yet.',
        stamps: [{ kind: 'order', id: 'order_1fadebf408106142', by: 'server', label: 'Order pending approval', detail: 'pending_approval · not booked' }],
      },
      { id: 'h5', ch: 'call', by: 'customer', p: 1, text: 'Zaman ayırdığınız için sağ olun, iyi günler.', en: 'Thanks for your time, have a good day.' },
      {
        id: 'h6', ch: 'whatsapp', by: 'agent',
        text: 'Merhaba Mina Hanım, görüşmemizin kısa özeti. Teklifiniz: Student Pass, 1 bilet: toplam 89 USD. Sipariş durumu: onay bekliyor.',
        en: 'Hello Mina, a short summary of our call. Your offer: Student Pass, 1 ticket, 89 USD total. Order status: waiting for approval.',
        stamps: [{ kind: 'message', id: 'msg_c08d2f6a1b9e4473', by: 'server', label: 'WhatsApp queued', detail: 'says “pending”, never “confirmed”' }],
      },
    ],
    facts: [
      { at: 'h1', k: 'Signal', v: 'Asked the price first', tone: 'ok' },
      { at: 'h2', k: 'Offer', v: '89 USD · quote_252a…', tone: 'server' },
      { at: 'h3', k: 'Approval', v: 'Recorded by the server', tone: 'ok' },
      { at: 'h4', k: 'Order', v: 'pending_approval', tone: 'server' },
      { at: 'h4', k: 'Gate', v: 'Organizer checks student status', tone: 'warn' },
      { at: 'h6', k: 'Words', v: '“pending”, never “confirmed”', tone: 'ok' },
    ],
  },
};

STORIES.mixed = {
  ...STORIES.sold,
  key: 'mixed',
  title: 'Turkish, then English: the context stays',
  lens: 'language',
  facts: [
    { at: 'm1', k: 'Language', v: 'Turkish (preferred_language tr-TR)', tone: 'ok' },
    { at: 'm3', k: 'Need', v: 'Meet investors', tone: 'ok' },
    { at: 'm6', k: 'Offer', v: 'In Turkish · 231.20 USD', tone: 'server' },
    { at: 'm7', k: 'Switch', v: 'Customer answers in English', tone: 'open' },
    { at: 'm8', k: 'Mirror', v: 'Agent follows in English', tone: 'ok' },
    { at: 'm8', k: 'Binding', v: 'Yes bound to the same quote', tone: 'server' },
    { at: 'm9', k: 'Follow-up', v: 'Back to Turkish on WhatsApp', tone: 'ok' },
  ],
};

export const langOf = (t: string) => (/[çğıöşüÇĞİÖŞÜ]|\b(ve|bir|için|mı|mi|bu|ile)\b/.test(t) ? 'TR' : 'EN');
