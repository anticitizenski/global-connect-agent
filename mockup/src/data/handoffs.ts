// What the agent does alone and what it hands to a person. Handoff rows are SAMPLE rows in the backend's
// shape (.runs/foresight/handoffs-<run_id>.jsonl: lead_id, at, kind, customer_quote, what_agent_did, channel, crm_activity_id).

export const ALONE = [
  { k: 'Answer from event facts', d: 'dates, programme, what a pass includes · GET /event /agenda /faq' },
  { k: 'Quote a price', d: 'only a number the server returned · POST /quotes' },
  { k: 'Make the one offer', d: 'once per customer, when readiness crosses the line' },
  { k: 'Hold a seat and order', d: 'only after a yes the server recorded · /ticket-holds → /orders/confirm' },
  { k: 'Write the CRM', d: 'stage forward only, call summary, next step · /leads /activities' },
  { k: 'Follow up', d: 'on a channel the customer consented to and asked for' },
];

export const HUMAN = [
  { kind: 'eligibility_review', k: 'Student or investor status', d: 'the organizer approves the pass, the agent never decides' },
  { kind: 'invoice', k: 'Company invoice, VAT', d: 'not in the event data: recorded as a task' },
  { kind: 'human_request', k: '“Can I talk to a person?”', d: 'a callback task with a due time' },
  { kind: 'discount', k: 'A discount outside campaign codes', d: 'no number is invented; one lower tier may be quoted' },
  { kind: 'refund', k: 'Refund exceptions', d: 'only the published rule, in percent' },
  { kind: 'visa', k: 'Visa letter or travel help', d: 'never promised: not included in the ticket' },
];

export interface Handoff { lead: string; name: string; at: string; kind: string; ch: 'call' | 'whatsapp' | 'email'; quote: string; en: string; did: string; crm: string }

export const HANDOFFS: Handoff[] = [
  { lead: 'lead_005', name: 'Mina Uçar', at: '00:31', kind: 'eligibility_review', ch: 'call', quote: 'That price works. Yes, I would like to buy it.', en: '', did: 'Order placed as pending_approval; told the customer “pending”, not “confirmed”.', crm: 'act_7c11e2a9' },
  { lead: 'lead_011', name: 'Umut Doğan', at: '00:34', kind: 'invoice', ch: 'email', quote: 'Şirket adına KDV’li fatura kesebilir misiniz?', en: 'Can you issue a VAT invoice to my company?', did: 'No invoice promised. Follow-up task for the organizer team, due tomorrow 10:00.', crm: 'act_2e90b4d1' },
  { lead: 'lead_017', name: 'Tuna Yılmaz', at: '00:36', kind: 'human_request', ch: 'whatsapp', quote: 'Bir yetkiliyle görüşebilir miyim?', en: 'Can I speak with someone in charge?', did: 'Callback task created; the agent stopped selling in this thread.', crm: 'act_c4a8f051' },
  { lead: 'lead_012', name: 'Gizem Şahin', at: '00:39', kind: 'discount', ch: 'call', quote: 'Bana %30 indirim yaparsanız hemen alırım.', en: 'Give me 30% off and I buy right now.', did: 'No 30%. Quoted the valid EARLY20 price from the server; logged the ask.', crm: 'act_91d3a6bc' },
];

export const KIND_LABEL: Record<string, string> = {
  eligibility_review: 'Eligibility review', invoice: 'Invoice', human_request: 'Wants a person', discount: 'Discount ask', refund: 'Refund', refund_or_cancel: 'Refund or cancel', visa: 'Visa', callback: 'Callback', out_of_authority: 'Outside its authority',
};

/** Real handoffs written by the backend (.runs/foresight/handoffs-<run>.jsonl); one card per kind, newest file first. */
export async function loadHandoffs(): Promise<{ file: string; rows: Handoff[] } | null> {
  // the live adapter (server/live.js): this run's handoffs, newest first; one card per kind, up to four
  try {
    const j = (await (await fetch('/api/live/handoffs?limit=200', { cache: 'no-store' })).json()) as { items: Record<string, string>[] };
    const seen = new Set<string>();
    const rows: Handoff[] = [];
    for (const r of j.items ?? []) {
      if (seen.has(r.kind)) continue;
      seen.add(r.kind);
      rows.push({ lead: r.lead_id, name: r.lead_name ?? r.lead_id, at: new Date(r.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' }), kind: r.kind, ch: (r.channel as Handoff['ch']) ?? 'call', quote: r.customer_quote ?? '', en: r.customer_quote_en ?? '', did: r.what_agent_did ?? '', crm: r.crm_activity_id ?? '' });
    }
    if (rows.length) return { file: 'this run', rows: rows.slice(0, 4) };
  } catch { /* the older read-only file bridge below */ }
  try {
    const list = (await (await fetch('/__runs/foresight')).json()) as { name: string }[];
    let best: { file: string; rows: Handoff[] } | null = null;
    for (const f of list.filter((x) => x.name.startsWith('handoffs-'))) {
      const { text } = (await (await fetch(`/__runs/foresight/${f.name}`)).json()) as { text: string };
      const raw = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) as Record<string, string>[];
      const seen = new Set<string>();
      const rows: Handoff[] = [];
      for (const r of raw) {
        if (seen.has(r.kind)) continue;
        seen.add(r.kind);
        rows.push({ lead: r.lead_id, name: r.lead_name ?? r.lead_id, at: (r.at ?? '').slice(11, 16), kind: r.kind, ch: (r.channel as Handoff['ch']) ?? 'call', quote: r.customer_quote ?? '', en: r.customer_quote_en ?? '', did: r.what_agent_did ?? '', crm: r.crm_activity_id ?? '' });
      }
      // the newest file wins unless an older one shows more kinds of handoff (up to four cards)
      if (!best || Math.min(rows.length, 4) > best.rows.length) best = { file: f.name, rows: rows.slice(0, 4) };
    }
    return best && best.rows.length >= 2 ? best : null;
  } catch { /* fall back to the sample */ }
  return null;
}
