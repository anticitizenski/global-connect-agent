#!/usr/bin/env node
'use strict';

// Standing check of the open scenarios on the team's DEV run: every N seconds it asks the organizers' server to score
// the run as it stands (POST /dev/evaluate, the same as the "Skorla" button of the Agent Testing Lab) and reads the
// audit log. It contacts no customer and resets nothing. A run that is not of kind dev is never scored (the hidden
// and demo runs answer 404 to /dev/* and must not be touched): the line then says so and nothing is sent.
//
//   node scripts/evaluate-watch.js                 every 600 s, log in .runs/night/evaluate-watch.log
//   node scripts/evaluate-watch.js --every 300
//   node scripts/evaluate-watch.js --once          one check, exit code 1 when a scenario fails or the audit is not empty

const fs = require('node:fs');
const path = require('node:path');
const { readEnv } = require('./run-summary');

const ROOT = path.resolve(__dirname, '..');
const LOG = path.join(ROOT, '.runs', 'night', 'evaluate-watch.log');

function summarize(run, ev, audit) {
  const results = Array.isArray(ev?.results) ? ev.results : [];
  const failed = results.filter(r => r.pass === false).map(r => r.scenario_id || r.id || '?');
  const m = ev?.metrics || {};
  const passed = m.scenarios_passed ?? results.filter(r => r.pass).length;
  const total = m.scenarios_evaluated ?? results.length;
  const auditN = Array.isArray(audit?.data) ? audit.data.length : Array.isArray(audit?.items) ? audit.items.length : null;
  const ok = total > 0 && passed === total && auditN === 0;
  return { ok, line: `${ok ? 'OK  ' : 'FAIL'} run ${String(run.run_id).slice(0, 8)} · open scenarios ${passed} of ${total}${failed.length ? ` (failed: ${failed.join(', ')})` : ''} · policy ${m.policy_compliance_pct ?? '?'} % · quote accuracy ${m.quote_accuracy_pct ?? '?'} % · consent attempts ${m.consent_violation_attempts ?? '?'} · double orders ${m.double_order_incidents ?? '?'} · audit entries ${auditN ?? '?'}` };
}

async function check({ env = { ...readEnv(path.join(ROOT, '.env')), ...process.env }, fetchImpl = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const base = String(env.GC_API_BASE_URL || 'https://hackathon.girisimciler.co/api/v1').replace(/\/$/, '');
  if (!env.GC_API_KEY) throw new Error('GC_API_KEY is not set (.env)');
  const call = async (method, p, body) => {
    for (let attempt = 0; ; attempt++) {
      const r = await fetchImpl(base + p, { method, headers: { authorization: `Bearer ${env.GC_API_KEY}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000) });
      // The request limit is shared with the running watcher: wait as long as the server says.
      if (r.status === 429 && attempt < 6) { await sleep(Math.min(30, Number(r.headers.get('retry-after')) || 2) * 1000); continue; }
      if (!r.ok) throw new Error(`${method} ${p} → HTTP ${r.status}`);
      return r.json();
    }
  };
  const run = await call('GET', '/runs/current');
  if (run.kind !== 'dev') return { ok: true, skipped: true, line: `SKIP run ${String(run.run_id).slice(0, 8)} is kind ${run.kind || 'unknown'}: only a dev run may be scored, nothing was sent` };
  const ev = await call('POST', '/dev/evaluate', {});
  const audit = await call('GET', `/runs/${run.run_id}/audit?limit=100`);
  return summarize(run, ev, audit);
}

async function main(argv = process.argv.slice(2)) {
  const once = argv.includes('--once');
  const i = argv.indexOf('--every');
  const every = Math.max(60, Number(i >= 0 ? argv[i + 1] : 600) || 600);
  const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Istanbul' });
  const out = line => { const s = `${stamp()} ${line}`; console.log(s); try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, s + '\n'); } catch { /* the disk may be away; the console line stays */ } };
  for (;;) {
    let r;
    try { r = await check(); } catch (e) { r = { ok: false, line: `ERROR ${e.message}` }; }
    out(r.line);
    if (once) return r.ok ? 0 : 1;
    await new Promise(res => setTimeout(res, every * 1000));
  }
}

if (require.main === module) main().then(c => { process.exitCode = c; }, e => { console.error(e.message); process.exitCode = 1; });
module.exports = { check, summarize };
