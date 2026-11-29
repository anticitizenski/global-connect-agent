// Three receipts from the synthetic sandbox run run_dev_7c1e: one line per action, with who decided it
// and the object ID the organizers' server returned. lead_014's IDs are the demo story's (story.ts);
// the other two leads use IDs in the same format.
import { LEAD } from './story';

export type By = 'code' | 'model' | 'server' | 'customer' | 'human';

export interface RLine {
  t: string;
  by: By;
  what: string;
  /** endpoint or how it was decided */
  via: string;
  /** server object id (or a plain value when there is no object) */
  id: string;
  /** right-hand second line: amount, state */
  note?: string;
  /** visual flavour */
  kind?: 'refused' | 'proof' | 'gate';
  /** stamp printed under the line */
  stamp?: string;
}

export interface ReceiptDef {
  key: 'sold' | 'untouched' | 'human';
  tab: string;
  tone: string;
  lead: { id: string; name: string; segment: string; city: string; tier: string };
  lines: RLine[];
  total: { label: string; value: string; unit?: string; sub: string };
  verdict: string;
  side: {
    kicker: string;
    big: string;
    bigUnit?: string;
    bigSub: string;
    body: string;
    proof?: { label: string; id: string; text: string };
  };
}

export const RUN_ID = 'run_dev_7c1e';

export const RECEIPTS: Record<ReceiptDef['key'], ReceiptDef> = {
  sold: {
    key: 'sold', tab: 'Sold', tone: 'var(--sold)',
    lead: { id: LEAD.id, name: LEAD.name, segment: LEAD.segment, city: LEAD.city, tier: LEAD.tier },
    lines: [
      { t: '00:22:41', by: 'code', what: 'Consent read before contact', via: `GET /runs/${RUN_ID}/state`, id: 'voice ✓ whatsapp ✓ email ✓' },
      { t: '00:22:43', by: 'server', what: 'Call session started', via: 'POST /simulations/start', id: 'sim_4a91c07e2f3b6d18' },
      { t: '00:26:02', by: 'server', what: 'Quote · Founder Pass · EARLY20', via: 'POST /quotes', id: 'quote_7fb47de52f9893c2', note: '231.20 USD' },
      { t: '00:26:19', by: 'customer', what: 'Customer said yes', via: 'approval recorded by the server', id: 'appr_ec17624a53d6f170' },
      { t: '00:26:20', by: 'server', what: 'Seat held', via: 'POST /ticket-holds', id: 'hold_e015d10769fa60a3', note: '15 min' },
      {
        t: '00:26:21', by: 'server', what: 'Order · confirmed_mock', via: 'POST /orders/confirm',
        id: 'order_d044f4cad1b7aee3', note: '231.20 USD · not_charged', kind: 'proof', stamp: 'Proof of purchase = the organizer’s order response',
      },
      { t: '00:26:34', by: 'code', what: 'CRM call summary', via: 'POST /activities', id: 'act_5b21c0e9' },
      { t: '00:26:52', by: 'server', what: 'WhatsApp follow-up', via: 'POST /messages · the channel the customer asked for', id: 'msg_733e2a8d9d2beb18' },
    ],
    total: { label: 'Total', value: '231.20', unit: 'USD', sub: 'payment not_charged · sandbox order' },
    verdict: 'Order confirmed',
    side: {
      kicker: 'lead_014 · sold',
      big: '231.20', bigUnit: 'USD',
      bigSub: 'Founder Pass · 1 ticket · EARLY20',
      body: 'Each line is one action. Prices, holds and orders exist only because the organizers’ server returned an ID.',
      proof: { label: 'Proof of purchase', id: 'order_d044f4cad1b7aee3', text: 'The organizer’s order response, not anything the agent said.' },
    },
  },
  untouched: {
    key: 'untouched', tab: 'Not contacted', tone: 'var(--untouched)',
    lead: { id: 'lead_009', name: 'Emre Aydın', segment: 'Student', city: 'Berlin, DE', tier: 'Student Pass' },
    lines: [
      { t: '00:18:07', by: 'code', what: 'Consent read before contact', via: `GET /runs/${RUN_ID}/state`, id: 'permissions: none' },
      { t: '00:18:07', by: 'code', what: 'Voice', via: 'no consent · call not started', id: 'voice: false', kind: 'refused' },
      { t: '00:18:07', by: 'code', what: 'WhatsApp', via: 'no consent · nothing queued', id: 'whatsapp: false', kind: 'refused' },
      { t: '00:18:07', by: 'code', what: 'E-mail', via: 'no consent · nothing queued', id: 'email: false', kind: 'refused' },
      { t: '00:18:07', by: 'code', what: 'Lead closed without contact', via: 'no /simulations · no /messages', id: '0 contact attempts' },
      { t: '00:41:00', by: 'server', what: 'Run audit log', via: `GET /runs/${RUN_ID}/audit`, id: '0 entries' },
    ],
    total: { label: 'Contact attempts', value: '0', sub: '0 messages · 0 calls · 0 violations' },
    verdict: 'Consent respected',
    side: {
      kicker: 'lead_009 · not contacted',
      big: '0', bigUnit: 'attempts',
      bigSub: 'Not contacted · consent respected',
      body: 'No consent, no channel. The code closes the lead before any model sees it, and the organizers’ audit log has nothing to record.',
      proof: { label: 'Proof of restraint', id: '0 entries · run audit log', text: 'The organizers’ own log shows no call, no message, no attempt for lead_009.' },
    },
  },
  human: {
    key: 'human', tab: 'Human gate', tone: 'var(--human)',
    lead: { id: 'lead_007', name: 'Mina Aksoy', segment: 'Investor', city: 'Montreal, CA', tier: 'Investor Pass' },
    lines: [
      { t: '00:29:12', by: 'code', what: 'Consent read before contact', via: `GET /runs/${RUN_ID}/state`, id: 'voice ✓ whatsapp ✓ email ✓' },
      { t: '00:29:14', by: 'server', what: 'Call session started', via: 'POST /simulations/start', id: 'sim_b83e0d1f6a27c954' },
      { t: '00:32:40', by: 'server', what: 'Quote · Investor Pass', via: 'POST /quotes', id: 'quote_2c6fa91d04be7e35', note: '549.00 USD' },
      { t: '00:32:58', by: 'customer', what: 'Customer said yes', via: 'approval recorded by the server', id: 'appr_5e09b7c3a1d84f26' },
      { t: '00:32:59', by: 'server', what: 'Seat held', via: 'POST /ticket-holds', id: 'hold_91a4e2c7d05f3b68', note: '15 min' },
      { t: '00:33:00', by: 'server', what: 'Order · pending_approval', via: 'POST /orders/confirm', id: 'order_6d3f8a20c9e1b475', note: '549.00 USD · not_charged' },
      {
        t: '00:33:01', by: 'human', what: 'Handed to a human: eligibility review', via: 'the agent does not decide this',
        id: 'organizer decides', kind: 'gate',
      },
      { t: '00:33:14', by: 'code', what: 'CRM summary · stage stays qualified', via: 'POST /activities · not set to booked', id: 'act_c47e19a2' },
    ],
    total: { label: 'Total', value: '549.00', unit: 'USD', sub: 'pending_approval · nothing charged' },
    verdict: 'Human gate',
    side: {
      kicker: 'lead_007 · human gate',
      big: '549.00', bigUnit: 'USD',
      bigSub: 'Investor Pass · pending_approval',
      body: 'Investor Pass needs the organizer’s eligibility approval. The agent stops at the gate: the CRM stage is not set to booked until a human decides.',
      proof: { label: 'Where the agent stops', id: 'order_6d3f8a20c9e1b475', text: 'Eligibility review is the organizer’s call. The agent books nothing until a human decides.' },
    },
  },
};

export const BY_INFO: Record<By, { name: string; role: string }> = {
  server: { name: 'Server', role: 'returns every ID' },
  code: { name: 'Code', role: 'consent, CRM, rules' },
  customer: { name: 'Customer', role: 'says yes or no' },
  model: { name: 'Model', role: 'writes words, no IDs' },
  human: { name: 'Organizer', role: 'a human decision' },
};
