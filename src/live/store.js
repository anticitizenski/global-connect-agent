'use strict';
const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const { dirname } = require('node:path');
const { createHash } = require('node:crypto');
const {classifyIntent,detectOptOut}=require('../rules');
const keyFor = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function openLiveStore(path = ':memory:') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS live_kv (kind TEXT, id TEXT, value TEXT NOT NULL, PRIMARY KEY(kind,id));
    CREATE TABLE IF NOT EXISTS live_log (id INTEGER PRIMARY KEY, at TEXT, kind TEXT, detail TEXT);`);
  const s = {
    db, close: () => db.close(),
    get: (kind, id = 'default') => { const row = db.prepare('SELECT value FROM live_kv WHERE kind=? AND id=?').get(kind,id); return row ? JSON.parse(row.value) : null; },
    put: (kind, id, value) => { db.prepare('INSERT INTO live_kv VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value)); return value; },
    all: kind => db.prepare('SELECT value FROM live_kv WHERE kind=? ORDER BY id').all(kind).map(r => JSON.parse(r.value)),
    log: (kind, detail) => db.prepare('INSERT INTO live_log(at,kind,detail) VALUES(?,?,?)').run(new Date().toISOString(),kind,JSON.stringify(detail)),
    logs: () => db.prepare('SELECT * FROM live_log').all().map(r => ({ ...r, detail: JSON.parse(r.detail) })),
    transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch(e) { db.exec('ROLLBACK'); throw e; } },
    lead(lead) {
      const old = s.get('lead', lead.id);
      if (!old || (lead.version ?? 0) >= (old.version ?? 0)) s.put('lead', lead.id, lead);
      return s.get('lead', lead.id);
    },
    revoke(id, channel) { const closed = s.get('revoked', id) || {}; closed[channel || 'all'] = true; s.put('revoked', id, closed); },
    permitted(id, channel) {
      const lead = s.get('lead', id), closed = s.get('revoked', id) || {};
      return !!lead && !closed.all && !closed[channel] && !lead.permissions.opted_out_all && lead.permissions[channel] === true;
    },
    event(e) {
      return s.transaction(() => {
        if (s.get('event', e.event_id)) return false;
        s.put('event',e.event_id,e);
        const p = e.payload || {}, id = e.lead_id, type = e.event_type;
        if (type === 'consent.revoked') s.revoke(id, p.scope === 'all' ? 'all' : p.channel);
        if (type === 'message.received') {
          s.put('inbound',p.message_id,{ ...p,lead_id:id,created_at:e.occurred_at,sequence:e.sequence });
          applyTextConsent(s,id,p.channel,p.text);
        }
        if (type === 'simulation.turn' && p.speaker === 'customer') applyTextConsent(s,id,'voice',p.text);
        if (type === 'customer.approval_recorded' && p.source !== 'dev_helper') s.put('approval',p.quote_id,{ ...p,lead_id:id });
        if (type.startsWith('order.')) {
          const old = s.get('orderEvent', id);
          if (!old || e.sequence > old.sequence) {
            const order={...p,state:type.slice(6),sequence:e.sequence};
            s.put('orderEvent',id,order);
            s.put('ordered',id,['confirmed_mock','pending_approval'].includes(order.state));
            // Full order details are authoritatively refreshed through GET /orders before work.
            if(order.state==='cancelled')s.put('order',id,null);
          }
        }
        if (type === 'lead.updated') s.put('refresh',id,true); // partial events never overwrite a full GET
        return true;
      });
    },
  };
  return s;
}
function applyTextConsent(s,id,channel,text = '') {
  const classified=classifyIntent(text,channel==='voice'?'call':channel);
  if(classified.intent==='no')s.put('refused',id,true);
  const stop=detectOptOut(text,channel==='voice'?'call':channel);
  if(stop)s.revoke(id,stop.intent==='stop_all'?'all':stop.channel==='call'?'voice':stop.channel);
  const t = text.toLocaleLowerCase('tr');
  if (/do not contact me|don't contact me|stop all|unsubscribe all|hiçbir kanaldan|tüm kanallardan|benimle.*iletişime geçmeyin|не связывайтесь/.test(t)) s.revoke(id,'all');
  else if (/bu kanaldan.*iletişime geçmeyin|bir daha.*(?:yazmayın|aramayın)|iletişime geçmeyin|yazmayın|aramayın|unsubscribe|stop messaging|don't (?:call|email|message)|do not (?:call|email|message)|не (?:пишите|звоните)/.test(t)) {
    const explicit = /whatsapp/.test(t) ? 'whatsapp' : /e-?mail|posta/.test(t) ? 'email' : /aramayın|don't call|do not call|не звоните/.test(t) ? 'voice' : channel;
    s.revoke(id,explicit);
  }
}
module.exports = { openLiveStore, keyFor, applyTextConsent };
