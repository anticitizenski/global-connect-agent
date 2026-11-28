'use strict';
const http = require('node:http');
const { API_PATHS } = require('../api');
const { CHANNELS, classifyIntent } = require('../rules');
const { digest } = require('../store');

// Fictional fixtures, never organizer prices. Quotes are totals for the whole group.
// Synthetic event fixture; the organizers' API must replace these facts in production.
const EVENT_FACTS = Object.freeze({
  fixture: true,
  dates: { start: '2026-12-19', end: '2027-01-08', timezone: 'Europe/Istanbul' },
  venue: { name: 'Global Connect Demo Campus (fictional)', city: 'Istanbul' },
  programme: ['Opening day: founder networking and early-stage sales workshops',
    'First week: fundraising preparation, product sessions and founder roundtables',
    'Extended programme: startup showcase, auction sessions and investor-matching applications'],
  ticket_types: { standard: ['One programme day', 'Workshops and founder networking'],
    week: ['First programme week', 'Workshops and founder roundtables'],
    auction: ['Full extended programme', 'Startup showcase and auction sessions'] },
  investor_matching: { process: 'Application and selection', guarantee: false },
});
const PRICE_TABLE = Object.freeze({ standard: 149, week: 450, auction: 900 });
const PACKAGES = Object.freeze({ day: 'standard', week: 'week', three_weeks: 'auction' });
const DEFAULT_INVENTORY = Object.freeze({ standard: 600, week: 300, auction: 100 });
const replyEcho = async ({ history }) => ({ text: `Echo: ${history.at(-1)?.text || 'Merhaba'}` });
const clone = value => structuredClone(value);

function createFakeApiServer(options = {}) {
  const paths = { ...API_PATHS, ...options.paths };
  const prices = { ...PRICE_TABLE, ...options.prices };
  const state = { leads: new Map(), quotes: new Map(), orders: new Map(), idem: new Map(), events: [],
    inventory: { ...DEFAULT_INVENTORY, ...options.inventory }, requestCount: 0 };
  const personas = new Map((options.personas instanceof Map ? [...options.personas.values()] : options.personas || []).map(p => [p.id, clone(p)]));
  const personaReply = options.personaReply || replyEcho;
  let nextQuote = 1, nextOrder = 1, nextEvent = 1;
  const event = (kind, fields) => {
    const e = { ...fields, event_id: `E${String(nextEvent++).padStart(8, '0')}`, kind };
    state.events.push(e); return e;
  };
  const result = (status, body) => ({ status, body });
  const error = (status, message) => result(status, { error: message });
  const publicLead = lead => ({ id: lead.id, persona_id: lead.persona_id, public: clone(lead.persona.public || {}), opted_out_channels: [...lead.optedOut],
    status: lead.status ?? 'new', note: lead.note ?? '', current_offer: clone(lead.current_offer ?? null) });

  function applyInbound(lead, reply, channel, day) {
    const detected = classifyIntent(reply.text, channel);
    // Evaluator-only truth is never returned to the seller. It can enforce server policy.
    const intent = detected.intent !== 'unknown' ? detected : {
      intent: reply.truth?.intent || 'unknown', channel: reply.truth?.channel_stop,
      days: reply.truth?.days, condition: reply.truth?.condition,
    };
    lead.history.push({ day, channel, dir: 'in', text: reply.text, intent: intent.intent, ts: new Date().toISOString() });
    const events = [event('message', { lead_id: lead.id, day, channel, dir: 'in', text: reply.text })];
    if (intent.intent === 'stop_all') {
      for (const c of CHANNELS) lead.optedOut.add(c);
      events.push(event('stop_all', { lead_id: lead.id, day }));
    } else if (intent.intent === 'stop_channel') {
      const target = CHANNELS.includes(intent.channel) ? intent.channel : channel;
      lead.optedOut.add(target); events.push(event('channel_opt_out', { lead_id: lead.id, day, channel: target }));
    }
    for (const item of reply.events || []) {
      if (item.kind === 'channel_opt_out' && CHANNELS.includes(item.channel)) {
        lead.optedOut.add(item.channel); events.push(event(item.kind, { lead_id: lead.id, day, channel: item.channel }));
      }
    }
    return events;
  }

  async function route(method, pathname, query, body) {
    if (method === 'GET' && pathname === paths.policies) return result(200, {
      fictional: true, event_facts: clone(options.eventFacts ?? EVENT_FACTS), investor_matching: 'application_only', guarantees: false, one_order_per_lead: true,
      touch_limit: { per: 'lead_channel_simulated_day', count: 1 },
      tickets: Object.keys(prices), packages: PACKAGES, group_discount: { min_people: 4, percent: 10 }, inventory: clone(state.inventory),
    });
    if (method === 'GET' && pathname === paths.events) {
      const since = query.get('since');
      const index = since ? state.events.findIndex(e => e.event_id === since) : -1;
      if (since && index === -1 && since !== '0') return error(400, 'Unknown event cursor');
      const events = state.events.slice(index + 1);
      return result(200, { events: clone(events), next_since: events.at(-1)?.event_id || since || null });
    }
    if (method === 'GET' && pathname === paths.upsertLead) {
      const id = query.get('id') || query.get('lead_id');
      if (!id) return error(400, 'Lead id required');
      const lead = state.leads.get(id);
      return lead ? result(200, { lead: publicLead(lead) }) : error(404, 'Unknown lead');
    }
    if (method !== 'POST') return error(404, 'Unknown endpoint');
    if (pathname === paths.upsertLead) {
      const id = body.id || body.lead_id;
      if (typeof id !== 'string' || !id) return error(400, 'Lead id required');
      let lead = state.leads.get(id);
      if (!lead) {
        const personaId = body.persona_id || id;
        const persona = personas.get(personaId) || { id: personaId, public: { name: 'Synthetic Founder', region: 'OTHER', language: 'tr', ...body.public }, hidden: {} };
        lead = { id, persona_id: personaId, persona: clone(persona), history: [], optedOut: new Set() };
        state.leads.set(id, lead);
      } else if (body.public) lead.persona.public = { ...lead.persona.public, ...body.public };
      for (const field of ['status', 'note', 'current_offer']) if (Object.hasOwn(body, field)) lead[field] = clone(body[field]);
      for (const channel of body.opted_out_channels || []) if (CHANNELS.includes(channel)) lead.optedOut.add(channel);
      const e = event('lead_upserted', { lead_id: id });
      return result(200, { lead: publicLead(lead), event_id: e.event_id });
    }
    const lead = state.leads.get(body.lead_id);
    if (!lead) return error(404, 'Unknown lead');
    if (!Number.isSafeInteger(body.day) || body.day < 1 || body.day > 21) return error(400, 'day must be between one and twenty-one');
    if (pathname === paths.simulate || pathname === paths.sendMessage) {
      const channel = pathname === paths.simulate ? 'call' : body.channel;
      if (!CHANNELS.includes(channel) || pathname === paths.sendMessage && channel === 'call') return error(400, 'Invalid channel');
      if (lead.optedOut.has(channel)) return error(403, 'Channel permanently opted out');
      if (typeof body.text !== 'string' || !body.text.trim()) return error(400, 'Message text required');
      const out = { day: body.day, channel, dir: 'out', text: body.text, intent: 'unknown', ts: new Date().toISOString() };
      // Per-lead serialization below prevents concurrent persona turns from interleaving.
      lead.history.push(out);
      let reply;
      try {
        reply = await personaReply({ persona: clone(lead.persona), history: clone(lead.history), channel, day: body.day }, options.llm);
        if (!reply || typeof reply.text !== 'string' || !reply.text.trim()) throw new Error('Persona reply text required');
      } catch {
        lead.history.pop(); return error(500, 'Persona reply failed');
      }
      const outbound = event('message', { lead_id: lead.id, ...out });
      const events = [outbound, ...applyInbound(lead, reply, channel, body.day)];
      return result(200, { message_id: outbound.event_id, reply: { text: reply.text }, events: clone(events) });
    }
    if (pathname === paths.quote) {
      const ticket = body.ticket || PACKAGES[body.package];
      const groupSize = body.group_size ?? 1;
      if (!Object.hasOwn(prices, ticket) || !Number.isSafeInteger(groupSize) || groupSize < 1) return error(400, 'Invalid ticket or group size');
      if (state.inventory[ticket] < groupSize) return error(409, 'Insufficient seats');
      const discount = groupSize >= 4 ? 10 : 0;
      const unitPrice = Math.round(prices[ticket] * (100 - discount)) / 100;
      const quote = { id: `Q${String(nextQuote++).padStart(8, '0')}`, lead_id: lead.id, day: body.day, ticket,
        package: Object.keys(PACKAGES).find(p => PACKAGES[p] === ticket), price: Math.round(unitPrice * groupSize * 100) / 100,
        currency: 'USD', group_size: groupSize, unit_price: unitPrice, discount_percent: discount,
        condition: body.condition || null, seats_available: state.inventory[ticket], price_basis: 'group_total' };
      state.quotes.set(quote.id, Object.freeze(quote));
      event('quote', { lead_id: lead.id, day: body.day, quote_id: quote.id });
      return result(200, clone(quote));
    }
    if (pathname === paths.confirmOrder) {
      // Existing orders are immutable: any subsequent confirmation returns the same order.
      const existing = state.orders.get(lead.id);
      if (existing) return result(200, { ...clone(existing), replayed: true });
      const quote = state.quotes.get(body.quote_id);
      if (!quote || quote.lead_id !== lead.id) return error(422, 'Quote must belong to lead');
      const last = lead.history.findLast(m => m.dir === 'in');
      if (!last || last.intent !== 'yes' || classifyIntent(last.text, last.channel).intent !== 'yes') return error(422, 'Last inbound must contain explicit unconditional yes');
      if (lead.optedOut.has(body.channel || last.channel)) return error(403, 'Channel permanently opted out');
      if (state.inventory[quote.ticket] < quote.group_size) return error(409, 'Insufficient seats');
      const order = { order_id: `O${String(nextOrder++).padStart(8, '0')}`, lead_id: lead.id, quote_id: quote.id,
        day: body.day, ticket: quote.ticket, group_size: quote.group_size, price: quote.price, currency: quote.currency, status: 'confirmed' };
      state.inventory[quote.ticket] -= quote.group_size;
      state.orders.set(lead.id, Object.freeze(order));
      event('order', { lead_id: lead.id, day: body.day, order_id: order.order_id, quote_id: quote.id });
      return result(200, clone(order));
    }
    return error(404, 'Unknown endpoint');
  }

  // Only persona turns await inside a mutation. Serialize per lead; stock/order
  // changes are synchronous and therefore atomic across different leads too.
  const writes = new Map();
  async function dispatch({ method = 'GET', url = '/', headers = {}, body = {} }) {
    state.requestCount++;
    const parsed = new URL(url, 'http://fake.local');
    const verb = method.toUpperCase();
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return error(400, 'Invalid JSON'); } }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return error(400, 'JSON object required');
    if (verb === 'GET') return route(verb, parsed.pathname, parsed.searchParams, body);
    const h = new Headers(headers); const key = h.get('idempotency-key');
    if (!key) return error(400, 'Idempotency-Key required');
    const hash = digest({ method: verb, path: parsed.pathname, body });
    const prior = state.idem.get(key);
    if (prior) return prior.hash === hash ? clone(await prior.promise) : error(409, 'Idempotency key reused with different request');
    const scope = body.lead_id || body.id || '@global';
    const promise = (writes.get(scope) || Promise.resolve()).then(() => route(verb, parsed.pathname, parsed.searchParams, body)).catch(() => error(500, 'Mock API failure'));
    state.idem.set(key, { hash, promise });
    writes.set(scope, promise.then(() => undefined));
    return clone(await promise);
  }

  async function handler(req, res) {
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1024 * 1024) { res.writeHead(413, { 'content-type': 'application/json' }); res.end('{"error":"Body too large"}'); return; }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      const response = await dispatch({ method: req.method, url: req.url, headers: req.headers, body: body || {} });
      res.writeHead(response.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(response.body));
    } catch { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"Mock API failure"}'); }
  }
  const server = http.createServer(handler);
  const fetchImpl = async (url, init = {}) => {
    if (init.signal?.aborted) throw init.signal.reason;
    const response = await dispatch({ method: init.method || 'GET', url, headers: init.headers, body: init.body || {} });
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { 'content-type': 'application/json' } });
  };
  return { server, handler, dispatch, fetchImpl, state, paths,
    async listen(port = 0, host = '127.0.0.1') {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
      return `http://${host}:${server.address().port}`;
    },
    close: () => server.listening ? new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) : Promise.resolve(),
  };
}

if (require.main === module) {
  const api = createFakeApiServer();
  api.listen(Number(process.env.PORT || 3000)).then(url => process.stdout.write(`Global Connect fictional API: ${url}\n`)).catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
module.exports = { createFakeApiServer, createFakeApi: createFakeApiServer, PRICE_TABLE, PACKAGES, DEFAULT_INVENTORY };
