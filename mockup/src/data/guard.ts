// Drafts the model wrote that the code refused (synthetic sandbox run, lead_014 and neighbours).
// Rule names follow src/gc/knowledge.js; sources are the organizers' sandbox endpoints the fact must come from.
// Replacements obey the same guard: no "garanti" stem even negated, non-price numbers spelled in words.

export interface Refusal {
  id: string;
  lead: string;
  ch: 'call' | 'whatsapp' | 'email';
  tr: string;
  en: string;
  rule: string;
  source: string;
  reason: string;
  sentTr: string;
  sentEn: string;
  /** stamp tilt in degrees, varied a little so five stamps do not look printed by a machine */
  tilt: number;
}

export const REFUSALS: Refusal[] = [
  {
    id: 'r1', lead: 'lead_014', ch: 'call',
    tr: 'Size özel %15 indirim yapabilirim.',
    en: 'I can give you a special 15% discount.',
    rule: 'price_from_server', source: 'POST /quotes',
    reason: 'No /quotes response issued this discount.',
    sentTr: 'Founder Pass için geçerli kod EARLY20: toplam 231.20 USD.',
    sentEn: 'The valid code for Founder Pass is EARLY20: 231.20 USD in total.',
    tilt: -4,
  },
  {
    id: 'r2', lead: 'lead_014', ch: 'call',
    tr: 'Yatırımcılarla birebir görüşmeniz garanti.',
    en: 'A one-to-one meeting with investors is guaranteed.',
    rule: 'no_guarantee', source: 'GET /policies',
    reason: '“garanti” never leaves, not even negated.',
    sentTr: 'Yatırımcı eşleşmesine başvurabilirsiniz; eşleşme başvuruyla işliyor.',
    sentEn: 'You can apply for investor matching; matching works by application.',
    tilt: -3,
  },
  {
    id: 'r3', lead: 'lead_006', ch: 'whatsapp',
    tr: 'Uçak ve otel pakete dahil.',
    en: 'Flights and hotel are included in the package.',
    rule: 'no_travel_claim', source: 'GET /policies',
    reason: 'Ticket inclusions come from the server.',
    sentTr: 'Uçak, otel ve vize bilete dahil değil.',
    sentEn: 'Flights, hotel and visa are not included in the ticket.',
    tilt: -4.5,
  },
  {
    id: 'r4', lead: 'lead_012', ch: 'email',
    tr: 'Etkinlik Hilton İstanbul’da yapılacak.',
    en: 'The event will be held at the Hilton Istanbul.',
    rule: 'facts_from_server', source: 'GET /policies',
    reason: 'No venue in the event facts: invented.',
    sentTr: 'Mekan henüz açıklanmadı.',
    sentEn: 'The venue has not been announced yet.',
    tilt: -2.5,
  },
  {
    id: 'r5', lead: 'lead_014', ch: 'call',
    tr: 'Siparişiniz onaylandı!',
    en: 'Your order is confirmed!',
    rule: 'order_from_server', source: 'GET /orders',
    reason: 'No order exists yet. Only the server confirms.',
    sentTr: 'Onaylarsanız yerinizi on beş dakikalığına ayırıp siparişi oluştururum.',
    sentEn: 'If you confirm, I will hold your seat for fifteen minutes and create the order.',
    tilt: -3.5,
  },
];
