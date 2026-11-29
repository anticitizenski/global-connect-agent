// What the Launch path shows: the campaign and the lead base from the organizers' API while the live link answers
// (src/lib/live.ts), the sample files otherwise. A judges' run with other leads, passes or codes shows up here as is.
import { useEffect, useState } from 'react';
import { useLive, useMode } from './live';
import event from '../data/event.json';
import leadsData from '../data/leads.json';

interface SampleLead { market: string; consent: { voice: boolean; whatsapp: boolean; email: boolean; all: boolean } }
const SAMPLE = leadsData as SampleLead[];
const SAMPLE_CODES = ['EARLY20 · −20% Founder', 'USFOUNDER40 · −40 USD, US only'];
const EU = new Set(['GB', 'UK', 'DE', 'FR', 'NL', 'BE', 'AT', 'CH', 'SE', 'NO', 'DK', 'FI', 'IE', 'ES', 'IT', 'PT', 'PL', 'CZ', 'GR', 'HU', 'RO', 'BG', 'LU', 'EE', 'LV', 'LT', 'SK', 'SI', 'HR', 'CY', 'MT', 'IS']);

export interface LaunchData {
  live: boolean;
  event: { name: string; city: string; dates: string };
  tiers: { id: string; name: string; price: number }[];
  codes: string[];
  leads: { n: number; reachable: number; none: number; markets: { m: string; n: number }[] };
}

interface Campaign {
  event: { name: string; location: string | null; start_date: string | null; end_date: string | null } | null;
  tiers: { id: string; name: string; price_usd: number }[];
  campaigns: { code: string; type: string; value: number; tiers: string[]; countries: string[] }[];
}

const fmtDates = (a: string | null, b: string | null) => {
  if (!a) return '';
  const d = (s: string) => new Date(`${s}T12:00:00Z`);
  const A = d(a), B = b ? d(b) : A;
  const mon = A.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  return A.getUTCMonth() === B.getUTCMonth() && b && a !== b ? `${A.getUTCDate()}–${B.getUTCDate()} ${mon} ${A.getUTCFullYear()}` : `${A.getUTCDate()} ${mon} ${A.getUTCFullYear()}`;
};
const TIER_SHORT: Record<string, string> = { pass_founder: 'Founder', pass_community: 'Community', pass_investor: 'Investor', pass_student: 'Student' };

export function useLaunchData(): LaunchData {
  const mode = useMode();
  const { board } = useLive();
  const [camp, setCamp] = useState<Campaign | null>(null);
  useEffect(() => {
    if (mode !== 'live') return;
    let alive = true;
    const load = () => fetch('/api/live/campaign', { cache: 'no-store' }).then((r) => r.json()).then((j: Campaign) => { if (alive && j.tiers?.length) setCamp(j); }).catch(() => {});
    load();
    const t = window.setInterval(load, 60000);
    return () => { alive = false; window.clearInterval(t); };
  }, [mode]);

  if (mode === 'live' && board?.leads.length && camp?.event) {
    const leads = board.leads;
    const reach = (l: (typeof leads)[number]) => !!l.consent && !l.consent.opted_out_all && (l.consent.voice || l.consent.whatsapp || l.consent.email);
    const reachable = leads.filter(reach).length;
    const cc = (m: string | null) => (m ?? '').split(',').pop()!.trim().toUpperCase();
    const bucket = (m: string | null) => (cc(m) === 'US' ? 'US' : EU.has(cc(m)) ? 'EU/UK' : 'Other');
    return {
      live: true,
      event: { name: camp.event.name, city: (camp.event.location ?? '').split(',')[0], dates: fmtDates(camp.event.start_date, camp.event.end_date) },
      tiers: camp.tiers.map((t) => ({ id: t.id, name: t.name, price: t.price_usd })),
      codes: camp.campaigns.map((c) => `${c.code} · ${c.type === 'percentage' ? `−${c.value}%` : `−${c.value} USD`} ${c.tiers.map((t) => TIER_SHORT[t] ?? t).join(', ')}${c.countries.length ? `, ${c.countries.join('/')} only` : ''}`),
      leads: { n: leads.length, reachable, none: leads.length - reachable, markets: ['US', 'EU/UK', 'Other'].map((m) => ({ m, n: leads.filter((l) => bucket(l.market) === m).length })) },
    };
  }
  const none = SAMPLE.filter((l) => !l.consent.all || !(l.consent.voice || l.consent.whatsapp || l.consent.email)).length;
  return {
    live: false,
    event: { name: event.name, city: event.city, dates: event.dates },
    tiers: event.tiers.map((t) => ({ id: t.id, name: t.name, price: t.price })),
    codes: SAMPLE_CODES,
    leads: { n: SAMPLE.length, reachable: SAMPLE.length - none, none, markets: ['US', 'EU/UK', 'Other'].map((m) => ({ m, n: SAMPLE.filter((l) => l.market === m).length })) },
  };
}
