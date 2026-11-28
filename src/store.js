'use strict';
const { DatabaseSync } = require('node:sqlite');
const { createHash, randomUUID } = require('node:crypto');
const { INITIAL_PLAYBOOK } = require('./seller/playbook');

const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(canonical(value))).digest('hex');
const now = () => new Date().toISOString();
const json = value => JSON.stringify(value ?? null);
function decode(row, fields) {
  if (!row) return null;
  const out = { ...row };
  for (const field of fields) if (typeof out[field] === 'string') out[field] = JSON.parse(out[field]);
  return out;
}

function openStore(path = ':memory:', options = {}) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA recursive_triggers=ON;
    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY, persona_id TEXT, stage TEXT NOT NULL DEFAULT 'new', card TEXT NOT NULL DEFAULT '{}',
      readiness REAL NOT NULL DEFAULT 0, paused_until_day INTEGER, asked_to_buy INTEGER NOT NULL DEFAULT 0, created_day INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS channel_state (
      lead_id TEXT NOT NULL REFERENCES leads(id), channel TEXT NOT NULL, opted_out INTEGER NOT NULL DEFAULT 0,
      reason TEXT, PRIMARY KEY(lead_id,channel)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id TEXT NOT NULL REFERENCES leads(id), day INTEGER NOT NULL,
      channel TEXT NOT NULL, dir TEXT NOT NULL CHECK(dir IN ('in','out')), text TEXT NOT NULL,
      intent TEXT, meta TEXT NOT NULL DEFAULT '{}', ts TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_lead ON messages(lead_id,id);
    CREATE TABLE IF NOT EXISTS quotes (
      id TEXT PRIMARY KEY, lead_id TEXT NOT NULL REFERENCES leads(id), day INTEGER NOT NULL, ticket TEXT NOT NULL,
      price REAL NOT NULL CHECK(price>=0), currency TEXT NOT NULL, group_size INTEGER NOT NULL CHECK(group_size>=1), raw TEXT NOT NULL, sha256 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      lead_id TEXT PRIMARY KEY REFERENCES leads(id), quote_id TEXT NOT NULL REFERENCES quotes(id), day INTEGER NOT NULL,
      idem_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, raw TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS touches (
      lead_id TEXT NOT NULL, channel TEXT NOT NULL, day INTEGER NOT NULL, PRIMARY KEY(lead_id,channel,day)
    );
    CREATE TABLE IF NOT EXISTS idem (
      key TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','accepted','uncertain','failed')),
      request_hash TEXT NOT NULL, response TEXT, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (event_id TEXT PRIMARY KEY, kind TEXT NOT NULL, raw TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, day INTEGER, lead_id TEXT, kind TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS log_lead ON log(lead_id,id);
    CREATE TABLE IF NOT EXISTS playbooks (version INTEGER PRIMARY KEY, text TEXT NOT NULL, patch TEXT NOT NULL, created_day INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS crm_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id TEXT NOT NULL REFERENCES leads(id), day INTEGER,
      action TEXT NOT NULL, idem_key TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0
    );
    CREATE TRIGGER IF NOT EXISTS log_no_update BEFORE UPDATE ON log BEGIN SELECT RAISE(ABORT,'log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS log_no_delete BEFORE DELETE ON log BEGIN SELECT RAISE(ABORT,'log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS quotes_no_update BEFORE UPDATE ON quotes BEGIN SELECT RAISE(ABORT,'quotes are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS quotes_no_delete BEFORE DELETE ON quotes BEGIN SELECT RAISE(ABORT,'quotes are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS channel_no_reopen BEFORE UPDATE ON channel_state
      WHEN OLD.opted_out=1 AND NEW.opted_out<>1 BEGIN SELECT RAISE(ABORT,'channel opt-out is permanent'); END;
    CREATE TRIGGER IF NOT EXISTS channel_no_delete BEFORE DELETE ON channel_state
      WHEN OLD.opted_out=1 BEGIN SELECT RAISE(ABORT,'channel opt-out is permanent'); END;
  `);

  // Additive migrations preserve existing runtime databases.
  if (!db.prepare('PRAGMA table_info(idem)').all().some(c => c.name === 'request')) db.exec('ALTER TABLE idem ADD COLUMN request TEXT');
  if (!db.prepare('PRAGMA table_info(channel_state)').all().some(c => c.name === 'permission')) db.exec("ALTER TABLE channel_state ADD COLUMN permission TEXT NOT NULL DEFAULT 'unknown'");

  const store = {
    db, options: { touchScope: 'lead', ...options },
    prepare: (...args) => db.prepare(...args), exec: sql => db.exec(sql), close: () => db.close(),
    transaction(fn) {
      if (db.isTransaction) return fn();
      db.exec('BEGIN IMMEDIATE');
      try { const result = fn(); if (result?.then) throw new Error('Store transactions must be synchronous'); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    getLead: id => decode(db.prepare('SELECT * FROM leads WHERE id=?').get(id), ['card']),
    upsertLead(lead) {
      if (!lead?.id) throw new Error('Lead id required');
      db.prepare(`INSERT INTO leads(id,persona_id,card,readiness,created_day) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET persona_id=COALESCE(excluded.persona_id,leads.persona_id)`)
        .run(lead.id, lead.persona_id ?? null, json(lead.card || {}), lead.card?.readiness_0_100 ?? 0, lead.created_day ?? 1);
      if (lead.card) store.saveCard(lead.id, lead.card);
      return store.getLead(lead.id);
    },
    saveCard(id, patch) {
      const lead = store.getLead(id);
      if (!lead) throw new Error('Unknown lead');
      const card = { ...lead.card, ...patch };
      db.prepare('UPDATE leads SET card=?,readiness=? WHERE id=?').run(json(card), card.readiness_0_100 ?? lead.readiness, id);
      return card;
    },
    appendLog({ day = null, lead_id = null, kind, detail = {} }) {
      return db.prepare('INSERT INTO log(at,day,lead_id,kind,detail) VALUES(?,?,?,?,?)').run(now(), day, lead_id, kind, json(detail)).lastInsertRowid;
    },
    logs: leadId => (leadId === undefined ? db.prepare('SELECT * FROM log ORDER BY id').all()
      : db.prepare('SELECT * FROM log WHERE lead_id=? ORDER BY id').all(leadId)).map(r => decode(r, ['detail'])),
    setStage(id, stage, day, reason = '') {
      if (!require('./rules').STAGES.includes(stage)) throw new Error('Invalid stage');
      return store.transaction(() => {
        const lead = store.getLead(id);
        if (!lead) throw new Error('Unknown lead');
        if (lead.stage === stage) return false;
        db.prepare('UPDATE leads SET stage=? WHERE id=?').run(stage, id);
        store.appendLog({ lead_id: id, day, kind: 'stage', detail: { from: lead.stage, to: stage, reason } });
        return true;
      });
    },
    setPause(id, untilDay, day, reason = 'later') {
      store.transaction(() => {
        db.prepare('UPDATE leads SET paused_until_day=MAX(COALESCE(paused_until_day,0),?) WHERE id=?').run(untilDay, id);
        store.setStage(id, 'paused', day, reason);
      });
    },
    markAskedToBuy(id) { return db.prepare('UPDATE leads SET asked_to_buy=1 WHERE id=? AND asked_to_buy=0').run(id).changes === 1; },
    optOut(id, channel, reason = 'stop_channel', day = null) {
      db.prepare(`INSERT INTO channel_state(lead_id,channel,opted_out,reason) VALUES(?,?,1,?)
        ON CONFLICT(lead_id,channel) DO UPDATE SET opted_out=1,reason=excluded.reason`).run(id, channel, reason);
      store.appendLog({ lead_id: id, day, kind: 'opt_out', detail: { channel, reason } });
    },
    getChannelState(id, channel) {
      const row = db.prepare('SELECT * FROM channel_state WHERE lead_id=? AND channel=?').get(id, channel);
      return row ? { ...row, permission: row.opted_out ? 'denied' : row.permission } : { lead_id: id, channel, opted_out: 0, permission: 'unknown' };
    },
    grantPermission(id, channel) {
      db.prepare(`INSERT INTO channel_state(lead_id,channel,permission) VALUES(?,?,'granted')
        ON CONFLICT(lead_id,channel) DO UPDATE SET permission='granted' WHERE opted_out=0`).run(id, channel);
    },
    currentOffer(id) {
      const messages = store.getMessages(id);
      const offered = messages.findLast(m => m.dir === 'out' && m.meta?.quote_id);
      return offered ? { quote: store.getQuote(offered.meta.quote_id), message: offered } : null;
    },
    isOptedOut: (id, channel) => !!db.prepare('SELECT opted_out FROM channel_state WHERE lead_id=? AND channel=?').get(id, channel)?.opted_out,
    addMessage(message) {
      const { lead_id, day, channel, dir, text, intent = 'unknown', meta = {}, ts = now() } = message;
      return store.transaction(() => {
        const detected = dir === 'in' ? require('./rules').classifyIntent(text, channel) : { intent };
        const resolved = { ...meta.intent_detail, ...(detected.intent === 'unknown' ? { intent } : detected) };
        const details = Object.fromEntries(Object.entries(resolved).filter(([key]) => key !== 'intent'));
        const result = db.prepare('INSERT INTO messages(lead_id,day,channel,dir,text,intent,meta,ts) VALUES(?,?,?,?,?,?,?,?)')
          .run(lead_id, day, channel, dir, text, resolved.intent, json({ ...meta, ...(dir === 'in' ? { intent_detail: { ...meta.intent_detail, ...details } } : {}) }), ts);
        if (dir === 'in') store.applyIntent(lead_id, resolved, channel, day);
        return Number(result.lastInsertRowid);
      });
    },
    applyIntent(id, intent, channel, day) {
      const { CHANNELS, pauseUntil } = require('./rules');
      return store.transaction(() => {
        if (CHANNELS.includes(intent.permission_channel)) store.grantPermission(id, intent.permission_channel);
        if (CHANNELS.includes(intent.preferred_channel)) store.saveCard(id, { preferred_channel: intent.preferred_channel });
        if (intent.intent === 'stop_all') {
          for (const c of CHANNELS) if (!store.isOptedOut(id, c)) store.optOut(id, c, 'stop_all', day);
          store.setStage(id, 'opted_out', day, 'stop_all');
        } else if (intent.intent === 'stop_channel') {
          const target = intent.channel || channel;
          if (!CHANNELS.includes(target)) throw new Error('Invalid opt-out channel');
          if (!store.isOptedOut(id, target)) store.optOut(id, target, 'stop_channel', day);
        } else if (intent.intent === 'no' && !['lost', 'opted_out', 'ordered'].includes(store.getLead(id)?.stage)) {
          store.setStage(id, 'lost', day, 'no');
        } else if (['later', 'later_days'].includes(intent.intent) && !['lost', 'opted_out', 'ordered'].includes(store.getLead(id)?.stage)) {
          store.setPause(id, pauseUntil(day, intent), day, intent.intent);
        }
      });
    },
    getMessages: id => db.prepare('SELECT * FROM messages WHERE lead_id=? ORDER BY id').all(id).map(r => decode(r, ['meta'])),
    lastInbound: id => decode(db.prepare("SELECT * FROM messages WHERE lead_id=? AND dir='in' ORDER BY id DESC LIMIT 1").get(id), ['meta']),
    setMessageEnglish(leadId, messageId, text) {
      if (typeof text !== 'string') return false;
      const message = decode(db.prepare('SELECT * FROM messages WHERE id=? AND lead_id=?').get(messageId, leadId), ['meta']);
      if (!message) return false;
      db.prepare('UPDATE messages SET meta=? WHERE id=?').run(json({ ...message.meta, en: text }), messageId);
      return true;
    },
    recordQuote(quote) {
      const id = quote.id || quote.quote_id;
      if (!id || !Number.isFinite(quote.price) || quote.price < 0 || !Number.isSafeInteger(quote.group_size) || quote.group_size < 1) throw new Error('Invalid quote');
      const hash = digest(quote);
      const old = store.getQuote(id);
      if (old) { if (old.sha256 !== hash) throw new Error('Quote id already has immutable contents'); return old; }
      db.prepare('INSERT INTO quotes(id,lead_id,day,ticket,price,currency,group_size,raw,sha256) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, quote.lead_id, quote.day, quote.ticket, quote.price, quote.currency, quote.group_size, json(quote), hash);
      store.appendLog({ lead_id: quote.lead_id, day: quote.day, kind: 'quote', detail: { quote_id: id, readiness_at_offer: store.getLead(quote.lead_id).readiness,
        message_index: store.getMessages(quote.lead_id).length } });
      return store.getQuote(id);
    },
    getQuote: id => decode(db.prepare('SELECT * FROM quotes WHERE id=?').get(id), ['raw']),
    getQuotes: id => db.prepare('SELECT * FROM quotes WHERE lead_id=? ORDER BY day,id').all(id).map(r => decode(r, ['raw'])),
    reserveTouch(id, channel, day) {
      const scope = store.options.touchScope === 'team' ? '@team' : id;
      return db.prepare('INSERT INTO touches(lead_id,channel,day) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(scope, channel, day).changes === 1;
    },
    getIdem: key => decode(db.prepare('SELECT * FROM idem WHERE key=?').get(key), ['response', 'request']),
    recordAttempt(key, kind, requestHash, request = null) {
      return db.prepare("INSERT INTO idem(key,kind,status,request_hash,at,request) VALUES(?,?,'pending',?,?,?) ON CONFLICT DO NOTHING")
        .run(key, kind, requestHash, now(), json(request)).changes === 1;
    },
    finishAttempt(key, status, response = null) { db.prepare('UPDATE idem SET status=?,response=? WHERE key=?').run(status, json(response), key); },
    getOrder: id => decode(db.prepare('SELECT * FROM orders WHERE lead_id=?').get(id), ['raw']),
    recordOrder(order) {
      db.prepare('INSERT INTO orders(lead_id,quote_id,day,idem_key,status,raw) VALUES(?,?,?,?,?,?)')
        .run(order.lead_id, order.quote_id, order.day, order.idem_key, order.status || 'confirmed', json(order.raw ?? order));
      return store.getOrder(order.lead_id);
    },
    recordEvent(event) {
      if (!event.event_id) throw new Error('event_id required');
      return store.transaction(() => {
        const inserted = db.prepare('INSERT INTO events(event_id,kind,raw,at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
          .run(event.event_id, event.kind || 'unknown', json(event), now()).changes === 1;
        if (inserted && event.lead_id && store.getLead(event.lead_id)) {
          const { CHANNELS } = require('./rules');
          if (event.kind === 'channel_opt_out' && CHANNELS.includes(event.channel)) store.optOut(event.lead_id, event.channel, 'server_event', event.day);
          if (event.kind === 'stop_all') store.applyIntent(event.lead_id, { intent: 'stop_all' }, event.channel, event.day);
        }
        return inserted;
      });
    },
    savePlaybook({ version, text, patch = null, created_day }) {
      db.prepare('INSERT INTO playbooks(version,text,patch,created_day) VALUES(?,?,?,?)').run(version, text, json(patch), created_day);
    },
    getPlaybook: () => decode(db.prepare('SELECT * FROM playbooks ORDER BY version DESC LIMIT 1').get(), ['patch']),
    queueCrmAction(leadId, day, action, note, quoteId) {
      const lead = store.getLead(leadId);
      if (!lead) throw new Error('Unknown lead');
      const order = store.getOrder(leadId);
      const quote = (quoteId && store.getQuote(quoteId)) || (order && store.getQuote(order.quote_id))
        || store.currentOffer(leadId)?.quote || store.getQuotes(leadId).at(-1);
      const payload = { id: leadId, status: order ? 'ordered' : lead.stage,
        note: `${action}: ${note || lead.card.what_happened_last || action}`,
        current_offer: quote ? { ...quote.raw, id: quote.id } : null };
      return Number(db.prepare('INSERT INTO crm_outbox(lead_id,day,action,idem_key,payload) VALUES(?,?,?,?,?)')
        .run(leadId, day ?? null, action, `crm:${randomUUID()}`, json(payload)).lastInsertRowid);
    },
    pendingCrm: () => db.prepare('SELECT * FROM crm_outbox WHERE verified=0 ORDER BY id').all().map(r => decode(r, ['payload'])),
    verifyCrm: id => db.prepare('UPDATE crm_outbox SET verified=1 WHERE id=?').run(id),
    conversation(id, playbookVersion = store.getPlaybook()?.version ?? 0) {
      const lead = store.getLead(id);
      if (!lead) return null;
      const logs = store.logs(id);
      const order = store.getOrder(id);
      return { lead_id: id, persona_id: lead.persona_id, playbook_version: playbookVersion, messages: store.getMessages(id),
        offers: store.getQuotes(id).map(q => {
          const record = logs.find(l => l.kind === 'quote' && l.detail.quote_id === q.id);
          return { ...q.raw, day: q.day, quote_id: q.id, ticket: q.ticket, price: q.price, currency: q.currency, group_size: q.group_size,
            ...(record ? { ts: record.at, message_index: record.detail.message_index, readiness_at_offer: record.detail.readiness_at_offer } : {}) };
        }),
        order: order ? { ...order, ts: logs.findLast(l => l.kind === 'order')?.at || order.raw?.ts,
          message_index: logs.findLast(l => l.kind === 'order')?.detail.message_index } : null, card: lead.card,
        stage_history: logs.filter(l => l.kind === 'stage').map(l => ({ day: l.day, ...l.detail })),
        violations: logs.filter(l => l.kind === 'violation').map(l => ({ day: l.day, ...l.detail })) };
    },
  };
  // Capture a snapshot in the same transaction as each local action. Network
  // writes are awaited by the gateway, outside SQLite transactions.
  for (const [name, describe] of Object.entries({
    setStage: (args, changed) => changed && [args[0], args[2], 'stage_change', `${args[1]}: ${args[3] || ''}`],
    addMessage: ([m]) => [m.lead_id, m.day, 'message', `${m.dir}/${m.channel}: ${m.text}`, m.meta?.quote_id],
    recordQuote: ([q], saved, existed) => !existed && [q.lead_id, q.day, 'quote', saved.id, saved.id],
    recordOrder: ([o]) => [o.lead_id, o.day, 'order', o.quote_id, o.quote_id],
    optOut: ([id, channel, reason, day]) => [id, day, 'channel_opt_out', `${channel}: ${reason || 'stop_channel'}`],
  })) {
    const original = store[name];
    store[name] = (...args) => store.transaction(() => {
      const existed = name === 'recordQuote' && store.getQuote(args[0].id || args[0].quote_id);
      const result = original(...args);
      const action = describe(args, result, existed);
      if (action) store.queueCrmAction(...action);
      return result;
    });
  }
  db.prepare('INSERT OR IGNORE INTO playbooks(version,text,patch,created_day) VALUES(?,?,?,?)')
    .run(INITIAL_PLAYBOOK.version, INITIAL_PLAYBOOK.text, 'null', INITIAL_PLAYBOOK.created_day);
  return store;
}

module.exports = { openStore, digest, canonical };
