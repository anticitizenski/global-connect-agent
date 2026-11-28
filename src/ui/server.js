'use strict';
// CRM dashboard for the jury: a small read-only HTTP server over the agent's SQLite store.
// Run: node src/ui/server.js   (env: GC_DB = path to the store, GC_UI_PORT = port, default 4790)
// It opens the database read-only on every request, so it can never write and always sees fresh data.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { snapshot, leadCard } = require('./data');

const PAGE = path.join(__dirname, 'index.html');

function withDb(dbPath, fn) {
  const exists = dbPath && dbPath !== ':memory:' && fs.existsSync(dbPath);
  const db = exists ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(':memory:');
  try { return fn(db); } finally { db.close(); }
}

// Pure request handler (no sockets), so tests can call it directly.
function handle({ method, url }, dbPath) {
  if (method !== 'GET') return { status: 405, type: 'text/plain', body: 'read-only' };
  const u = new URL(url, 'http://localhost');
  const json = (obj, status = 200) => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify(obj) });
  try {
    if (u.pathname === '/') return { status: 200, type: 'text/html; charset=utf-8', body: fs.readFileSync(PAGE, 'utf8') };
    if (u.pathname === '/api/snapshot') return json(withDb(dbPath, (db) => snapshot(db)));
    if (u.pathname === '/api/lead') {
      const card = withDb(dbPath, (db) => leadCard(db, u.searchParams.get('id') || ''));
      return card ? json(card) : json({ error: 'lead not found' }, 404);
    }
    return { status: 404, type: 'text/plain', body: 'not found' };
  } catch (err) {
    return json({ error: String(err && err.message || err) }, 500);
  }
}

function createServer(dbPath) {
  return http.createServer((req, res) => {
    const out = handle(req, dbPath);
    res.writeHead(out.status, { 'content-type': out.type, 'cache-control': 'no-store' });
    res.end(out.body);
  });
}

if (require.main === module) {
  const dbPath = process.env.GC_DB || path.join(process.cwd(), 'gc.db');
  const port = Number(process.env.GC_UI_PORT) || 4790;
  createServer(dbPath).listen(port, '127.0.0.1', () => {
    console.log(`CRM dashboard: http://localhost:${port}  (store: ${dbPath})`);
  });
}

module.exports = { handle, createServer };
