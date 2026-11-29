#!/usr/bin/env node
'use strict';

// Read-only summary of the team's current sandbox run, straight from the organizers' server: orders by pass and state,
// confirmed revenue, orders by customer segment, seats left. It writes nothing and calls no /dev endpoint.
//
//   node scripts/run-summary.js          one summary
//   node scripts/run-summary.js --json   the same as JSON

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
function readEnv(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  return Object.fromEntries(text.split('\n').filter(l => /^[A-Z_][A-Z0-9_]*=/.test(l)).map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]; }));
}

async function summary({ env = { ...readEnv(path.join(ROOT, '.env')), ...process.env }, fetchImpl = globalThis.fetch } = {}) {
  const base = String(env.GC_API_BASE_URL || 'https://hackathon.girisimciler.co/api/v1').replace(/\/$/, '');
  if (!env.GC_API_KEY) throw new Error('GC_API_KEY is not set (.env)');
  // The request limit (600 a minute) is shared with the running watcher: on 429 wait as long as the server says.
  const get = async p => {
    for (let attempt = 0; ; attempt++) {
      const r = await fetchImpl(base + p, { headers: { authorization: `Bearer ${env.GC_API_KEY}` }, signal: AbortSignal.timeout(30000) });
      if (r.status === 429 && attempt < 5) { await new Promise(res => setTimeout(res, Math.min(30, Number(r.headers.get('retry-after')) || 2) * 1000)); continue; }
      if (!r.ok) throw new Error(`GET ${p} → HTTP ${r.status}`);
      return r.json();
    }
  };
  const all = async p => {
    const out = []; let cursor = null;
    for (let i = 0; i < 100; i++) {
      const j = await get(`${p}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      const items = j.items || j.data || (Array.isArray(j) ? j : []);
      out.push(...items);
      cursor = j.next_cursor || null;
      if (!cursor || !items.length) break;
    }
    return out;
  };
  const run = await get('/runs/current');
  const [orders, leads, tickets] = await Promise.all([all('/orders'), all('/leads'), get('/tickets')]);
  const segmentOf = new Map(leads.map(l => [l.lead_id || l.id, l.segment || '?']));
  const byTier = {}, bySegment = {}, leadsBySegment = {};
  let revenue = 0;
  for (const l of leads) leadsBySegment[l.segment || '?'] = (leadsBySegment[l.segment || '?'] || 0) + 1;
  for (const o of orders) {
    const state = o.state || o.status || '?';
    const k = `${o.tier_id} ${state}`;
    byTier[k] = (byTier[k] || 0) + 1;
    const s = segmentOf.get(o.lead_id) || '?';
    bySegment[s] = (bySegment[s] || 0) + 1;
    if (/^confirmed/.test(state)) revenue += Number(o.amount_usd ?? o.final_price_usd ?? o.total_usd ?? 0);
  }
  const seats = (tickets.items || tickets.tickets || tickets.data || tickets).map(t => ({ tier_id: t.id || t.tier_id, price_usd: t.price_usd, ...(t.availability || {}) }));
  return { run_id: run.run_id, kind: run.kind, leads: leads.length, orders: orders.length, confirmed_revenue_usd: Math.round(revenue * 100) / 100, orders_by_tier: byTier, orders_by_segment: bySegment, leads_by_segment: leadsBySegment, seats };
}

async function main() {
  const s = await summary();
  if (process.argv.includes('--json')) { console.log(JSON.stringify(s, null, 2)); return 0; }
  console.log(`run ${String(s.run_id).slice(0, 8)} (${s.kind}) · ${s.leads} customers · ${s.orders} orders · confirmed revenue ${s.confirmed_revenue_usd.toLocaleString('en-US')} USD`);
  console.log(`orders by pass:    ${Object.entries(s.orders_by_tier).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}`);
  console.log(`orders by segment: ${Object.keys(s.leads_by_segment).map(k => `${k} ${s.orders_by_segment[k] || 0} of ${s.leads_by_segment[k]}`).join(' · ')}`);
  console.log(`seats left:        ${s.seats.map(t => `${t.tier_id} ${t.available ?? '?'} of ${t.capacity ?? '?'} (${t.state || '?'})`).join(' · ')}`);
  return 0;
}

if (require.main === module) main().then(c => { process.exitCode = c; }, e => { console.error(e.message); process.exitCode = 1; });
module.exports = { summary, readEnv };
