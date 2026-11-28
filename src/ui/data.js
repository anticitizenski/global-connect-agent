'use strict';
// Read-only views over the agent's SQLite store (tables per SPEC.md «Store tables»).
// Nothing here writes. Every query tolerates a missing table, so the dashboard can start
// before the agent has created its database and fill in as tables appear.

const { verdict } = require('./health');

const STAGES = ['new', 'called', 'needs_known', 'offered', 'following_up', 'verbal_yes', 'ordered', 'paused', 'lost', 'opted_out'];
const CHANNELS = ['call', 'whatsapp', 'email'];
const TOTAL_DAYS = 21;

function reader(db) {
  const warnings = [];
  const all = (sql, ...params) => {
    try {
      return db.prepare(sql).all(...params);
    } catch (err) {
      const msg = String(err && err.message || err);
      if (!warnings.includes(msg)) warnings.push(msg);
      return [];
    }
  };
  const one = (sql, ...params) => all(sql, ...params)[0] || null;
  return { all, one, warnings };
}

function parse(json, fallback) {
  if (json == null || json === '') return fallback;
  try { return JSON.parse(json); } catch { return fallback; }
}

// Replace the raw meta column with the one field the panel shows: the English version of the text.
function withEnglish(row) {
  const { meta, ...rest } = row;
  const en = parse(meta, {}).en;
  return { ...rest, text_en: typeof en === 'string' && en.trim() ? en : null };
}

function snapshot(db, opts = {}) {
  const feedLimit = opts.feedLimit || 40;
  const r = reader(db);

  const leads = r.all('SELECT id, stage, card, readiness, asked_to_buy FROM leads');
  const byStage = new Map();
  const byRegion = new Map();
  for (const l of leads) {
    byStage.set(l.stage, (byStage.get(l.stage) || 0) + 1);
    const region = parse(l.card, {}).region || 'unknown';
    const row = byRegion.get(region) || { region, leads: 0, ordered: 0 };
    row.leads += 1;
    if (l.stage === 'ordered') row.ordered += 1;
    byRegion.set(region, row);
  }
  const stageOrder = [...STAGES, ...[...byStage.keys()].filter((s) => !STAGES.includes(s))];
  const funnel = stageOrder.map((stage) => ({ stage, count: byStage.get(stage) || 0 }));

  const orders = r.all(
    `SELECT o.lead_id, o.day, o.status, o.quote_id, q.ticket, q.price, q.currency, q.group_size
       FROM orders o LEFT JOIN quotes q ON q.id = o.quote_id`
  );
  const live = orders.filter((o) => o.status !== 'failed');
  const revenue = {};
  const byTicket = {};
  let tickets = 0;
  for (const o of live) {
    const cur = o.currency || 'n/a';
    revenue[cur] = (revenue[cur] || 0) + (Number(o.price) || 0);
    const seats = Number(o.group_size) || 1;
    tickets += seats;
    const t = o.ticket || 'unknown';
    byTicket[t] = (byTicket[t] || 0) + seats;
  }

  const traffic = r.all('SELECT channel, dir, COUNT(*) AS n, MAX(day) AS last_day FROM messages GROUP BY channel, dir');
  const optouts = r.all('SELECT channel, COUNT(*) AS n FROM channel_state WHERE opted_out = 1 GROUP BY channel');
  const channels = CHANNELS.map((channel) => {
    const out = traffic.find((t) => t.channel === channel && t.dir === 'out');
    const inn = traffic.find((t) => t.channel === channel && t.dir === 'in');
    const opt = optouts.find((o) => o.channel === channel);
    return {
      channel,
      out: out ? out.n : 0,
      in: inn ? inn.n : 0,
      lastOutDay: out ? out.last_day : null,
      optedOut: opt ? opt.n : 0,
    };
  });

  const dayRow = r.one('SELECT MAX(day) AS d FROM messages');
  const logDayRow = r.one('SELECT MAX(day) AS d FROM log');
  const currentDay = Math.max(Number(dayRow && dayRow.d) || 0, Number(logDayRow && logDayRow.d) || 0);

  const violationRows = r.all("SELECT at, day, lead_id, detail FROM log WHERE kind = 'violation' ORDER BY id DESC LIMIT 50");
  const violationCount = (r.one("SELECT COUNT(*) AS n FROM log WHERE kind = 'violation'") || { n: 0 }).n;
  const uncertainWrites = (r.one("SELECT COUNT(*) AS n FROM idem WHERE status = 'uncertain'") || { n: 0 }).n;
  const logKinds = r.all('SELECT kind, COUNT(*) AS n FROM log GROUP BY kind ORDER BY n DESC');

  // meta.en is an English gloss written by the agent in the same model call as the reply (no extra calls here).
  const feed = r.all(
    'SELECT id, lead_id, day, channel, dir, text, intent, meta, ts FROM messages ORDER BY id DESC LIMIT ?',
    feedLimit
  ).map(withEnglish);
  const playbooks = r.all('SELECT version, created_day, patch FROM playbooks ORDER BY version DESC LIMIT 12')
    .map((p) => ({ version: p.version, created_day: p.created_day, patch: parse(p.patch, null) }));

  const stats = {
    currentDay,
    totalDays: TOTAL_DAYS,
    leads: leads.length,
    orders: live.length,
    violations: violationCount,
    uncertainWrites,
    channels,
  };

  return {
    generatedAt: new Date().toISOString(),
    waiting: leads.length === 0,
    stats,
    health: verdict(stats),
    kpi: {
      leads: leads.length,
      orders: live.length,
      tickets,
      revenue,
      byTicket,
      conversion: leads.length ? live.length / leads.length : 0,
      askedToBuy: leads.filter((l) => Number(l.asked_to_buy) > 0).length,
    },
    funnel,
    regions: [...byRegion.values()].sort((a, b) => b.leads - a.leads),
    channels,
    violations: violationRows.map((v) => ({ ...v, detail: parse(v.detail, v.detail) })),
    logKinds,
    feed,
    playbooks,
    warnings: r.warnings,
  };
}

function leadCard(db, leadId) {
  const r = reader(db);
  const lead = r.one('SELECT * FROM leads WHERE id = ?', leadId);
  if (!lead) return null;
  return {
    lead: { ...lead, card: parse(lead.card, {}) },
    channels: r.all('SELECT channel, opted_out, reason FROM channel_state WHERE lead_id = ?', leadId),
    messages: r.all('SELECT day, channel, dir, text, intent, meta, ts FROM messages WHERE lead_id = ? ORDER BY id', leadId).map(withEnglish),
    quotes: r.all('SELECT id, day, ticket, price, currency, group_size FROM quotes WHERE lead_id = ? ORDER BY day', leadId),
    order: r.one('SELECT quote_id, day, status FROM orders WHERE lead_id = ?', leadId),
    log: r.all('SELECT at, day, kind, detail FROM log WHERE lead_id = ? ORDER BY id DESC LIMIT 40', leadId)
      .map((l) => ({ ...l, detail: parse(l.detail, l.detail) })),
    warnings: r.warnings,
  };
}

module.exports = { snapshot, leadCard, STAGES, CHANNELS, TOTAL_DAYS };
