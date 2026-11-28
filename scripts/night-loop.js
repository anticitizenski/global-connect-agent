#!/usr/bin/env node
'use strict';

// Night loop: keeps ONE watcher (src/gc/serve.js) alive on the team's active run and, while that run is a dev run,
// re-measures the 10 open scenarios on a schedule. It needs no model of its own; fixes are made by whoever reads its log.
//
//   node scripts/night-loop.js --until 08:00 --every 90            # default: a cycle every 90 min until 08:00 local
//   ... --model gpt-6.2-sol --effort low --budget-usd 13 --check 300 --settle 180 --max-wait 600
//
// One cycle on a DEV run:  stop watcher → POST /runs/{id}/reset → start a fresh watcher → wait until the run goes quiet
//                          → POST /dev/evaluate → read the audit → one line in .runs/night/cycles.jsonl.
// On a HIDDEN / DEMO run:  never reset, never evaluate: only keep the watcher alive (it works the run by itself).
// Between cycles, every --check seconds: the watcher is restarted if it died (same state dir, so nobody is contacted
// twice), and the API is fingerprinted (openapi.json + the shape of the read endpoints). A change is written to
// .runs/night/API_CHANGED.json and triggers an early cycle, so the next reader sees what the change broke.
//
// Files (all local, .runs/ is not in git):
//   .runs/night/cycles.jsonl      one line per cycle: passed, failed scenarios with their failing checks, audit, spend
//   .runs/night/eval-<n>.json     the full /dev/evaluate answer of cycle n
//   .runs/night/watch-<n>.out     the watcher's output of cycle n;  .runs/night/watch.pid  its process id
//   .runs/night/api-baseline.json the fingerprint the API is compared against;  .runs/night/api-changes.jsonl  history
//   .runs/night/loop.log          this script's own log

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { loadEnv } = require(path.join(ROOT, 'src/gc/run'));
const env = { ...loadEnv(path.join(ROOT, '.env')), ...process.env };
const OUT = path.join(ROOT, '.runs', 'night');
fs.mkdirSync(OUT, { recursive: true });

function parseArgs(argv) {
  const a = { until: '08:00', every: 90, model: 'gpt-6.2-sol', effort: 'low', budgetUsd: 13, check: 300, settle: 180, maxWait: 600, once: false, noCycle: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; const v = () => argv[++i];
    if (k === '--until') a.until = v();
    else if (k === '--every') a.every = Number(v());
    else if (k === '--model') a.model = v();
    else if (k === '--effort') a.effort = v();
    else if (k === '--budget-usd') a.budgetUsd = Number(v());
    else if (k === '--check') a.check = Number(v());
    else if (k === '--settle') a.settle = Number(v());
    else if (k === '--max-wait') a.maxWait = Number(v());
    else if (k === '--once') a.once = true;          // one cycle, leave the watcher running, exit
    else if (k === '--no-cycle') a.noCycle = true;   // only keep the watcher alive and watch the API (no resets)
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}
const args = parseArgs(process.argv.slice(2));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => { const line = `${new Date().toISOString().slice(0, 19)}Z ${a.join(' ')}`; console.log(line); try { fs.appendFileSync(path.join(OUT, 'loop.log'), `${line}\n`); } catch { /* ignore */ } };
const appendJsonl = (file, obj) => fs.appendFileSync(path.join(OUT, file), `${JSON.stringify(obj)}\n`);
const BASE = String(env.GC_API_BASE_URL || '').replace(/\/$/, '');

async function api(method, p, body) {
  const headers = { authorization: `Bearer ${env.GC_API_KEY}` };
  if (body !== undefined) { headers['content-type'] = 'application/json'; headers['idempotency-key'] = `night-${crypto.randomUUID()}`; }
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) }); }
    catch (e) { if (attempt >= 4) throw e; await sleep(3000 * (attempt + 1)); continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) { await sleep(2000 * (attempt + 1)); continue; }
    let json = null; try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, ok: res.ok, body: json };
  }
}
const currentRun = async () => { const r = await api('GET', '/runs/current'); if (!r.ok) throw new Error(`GET /runs/current → ${r.status}`); return r.body.run || r.body; };

// ---------------------------------------------------------------- API fingerprint
// Shape, not values: the set of keys (recursively, arrays by their first element) of each read endpoint, plus a hash of
// the published spec. Seat counts and timestamps change all the time and are not part of it.
function shape(v, depth = 0) {
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1)] : [];
  if (v && typeof v === 'object') { if (depth > 6) return '{…}'; const o = {}; for (const k of Object.keys(v).sort()) o[k] = shape(v[k], depth + 1); return o; }
  return v === null ? 'null' : typeof v;
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
async function fingerprint() {
  const fp = {};
  try { const r = await fetch(`${BASE}/openapi.json`, { signal: AbortSignal.timeout(30000) }); fp.openapi = r.ok ? sha(JSON.stringify(await r.json())) : `http ${r.status}`; }
  catch (e) { fp.openapi = `unreachable: ${e.message}`; }
  const run = await currentRun();
  const runId = run.run_id || run.id;
  fp.run = { kind: run.kind, status: run.status, business_version: run.business_version ?? null };
  const reads = { leads: '/leads?limit=100', tickets: '/tickets', campaigns: '/campaigns', policies: '/policies', faq: '/faq', agenda: '/agenda', event: '/event',
    scenarios: '/scenarios', state: `/runs/${runId}/state`, personas: '/personas?limit=1' };
  for (const [name, p] of Object.entries(reads)) {
    try {
      const r = await api('GET', p);
      const b = r.body;
      const list = Array.isArray(b) ? b : Array.isArray(b?.data) ? b.data : null;
      fp[name] = { status: r.status, shape: sha(JSON.stringify(shape(name === 'state' ? { ...b, quotes: undefined, holds: undefined, orders: undefined, counts: undefined } : b))), ...(list ? { count: list.length } : {}) };
      if (name === 'scenarios' && list) fp.scenario_ids = list.map(s => `${s.scenario_id || s.id}:${s.lead_id || ''}`).join(',');
      if (name === 'tickets' && list) fp.prices = list.map(t => `${t.tier_id || t.id}=${t.price_usd ?? t.price ?? '?'}`).join(',');
      if (name === 'campaigns' && list) fp.codes = list.map(c => c.code || c.campaign_code || c.id).join(',');
    } catch (e) { fp[name] = { error: e.message }; }
  }
  return fp;
}
function diffFingerprints(a, b) {
  const out = [];
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const x = JSON.stringify(a?.[k]); const y = JSON.stringify(b?.[k]);
    if (x !== y) out.push({ what: k, before: a?.[k] ?? null, now: b?.[k] ?? null });
  }
  return out;
}
async function checkApi() {
  let fp;
  try { fp = await fingerprint(); } catch (e) { log(`api check failed: ${e.message}`); return false; }
  const file = path.join(OUT, 'api-baseline.json');
  let base = null; try { base = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  fs.writeFileSync(file, JSON.stringify(fp, null, 1));
  if (!base) { log('api baseline saved'); return false; }
  const d = diffFingerprints(base, fp).filter(x => x.what !== 'run' || JSON.stringify({ ...x.before, status: 0 }) !== JSON.stringify({ ...x.now, status: 0 }));
  if (!d.length) return false;
  const rec = { at: new Date().toISOString(), changes: d };
  appendJsonl('api-changes.jsonl', rec);
  fs.writeFileSync(path.join(OUT, 'API_CHANGED.json'), JSON.stringify(rec, null, 1));
  log(`!!! API CHANGED: ${d.map(x => x.what).join(', ')} (details in .runs/night/API_CHANGED.json)`);
  return true;
}

// ---------------------------------------------------------------- the one watcher
const PID_FILE = path.join(OUT, 'watch.pid');
const readPid = () => { try { return JSON.parse(fs.readFileSync(PID_FILE, 'utf8')); } catch { return null; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
function otherWatchers(ownPid) {
  try {
    return execFileSync('pgrep', ['-f', 'src/gc/serve.js'], { encoding: 'utf8' }).split('\n').map(s => Number(s.trim())).filter(p => p && p !== ownPid);
  } catch { return []; }
}
async function stopWatcher() {
  const rec = readPid();
  const pids = [...new Set([...(rec && alive(rec.pid) ? [rec.pid] : []), ...otherWatchers(0)])];
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  for (let i = 0; i < 80 && pids.some(alive); i++) await sleep(1000);
  for (const pid of pids.filter(alive)) { log(`watcher ${pid} did not stop in 80 s: SIGKILL`); try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(PID_FILE); } catch { /* none */ }
  if (pids.length) log(`watcher stopped (${pids.join(', ')})`);
}
function startWatcher(n, stateDir) {
  const outFile = path.join(OUT, `watch-${n}.out`);
  const fd = fs.openSync(outFile, 'a');
  const child = spawn(process.execPath, [path.join(ROOT, 'src/gc/serve.js'), '--interval', '10', '--concurrency', '3', '--persona', 'auto', '--max-outbound', '10',
    '--model', args.model, '--effort', args.effort, '--base', 'https://api.openai.com/v1', '--key-env', 'OPENAI_API_KEY', '--max-tokens', '4000', '--state-dir', stateDir],
  { cwd: ROOT, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, LLM_BUDGET_USD: String(args.budgetUsd) } });
  child.unref();
  fs.closeSync(fd);
  fs.writeFileSync(PID_FILE, JSON.stringify({ pid: child.pid, n, stateDir, outFile, started_at: new Date().toISOString() }));
  log(`watcher started: pid ${child.pid}, state ${path.relative(ROOT, stateDir)}, output ${path.relative(ROOT, outFile)}`);
  return child.pid;
}
async function ensureWatcher(n) {
  const rec = readPid();
  if (rec && alive(rec.pid)) return rec.pid;
  if (otherWatchers(0).length) { log(`a watcher this loop did not start is running (${otherWatchers(0).join(', ')}): leaving it alone`); return null; }
  log(rec ? `watcher ${rec.pid} is gone: restarting on the same state` : 'no watcher: starting one');
  return startWatcher(rec?.n ?? n, rec?.stateDir ?? path.join(OUT, `state-${n}`));
}

// ---------------------------------------------------------------- one measuring cycle (dev runs only)
const ledgerUsd = () => { try { return fs.readFileSync(env.LLM_BUDGET_FILE || path.join(ROOT, '.runs/budget/ledger.jsonl'), 'utf8').trim().split('\n').reduce((t, l) => { try { return t + (JSON.parse(l).usd || 0); } catch { return t; } }, 0); } catch { return 0; } };
const gitSha = () => { try { return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return null; } };
const gitDirty = () => { try { return execFileSync('git', ['-C', ROOT, 'status', '--porcelain', '--', 'src'], { encoding: 'utf8' }).trim() !== ''; } catch { return null; } };
const activity = st => JSON.stringify([st?.counts ?? null, st?.last_event_sequence ?? null, (st?.orders?.items || []).length]);

async function cycle(n) {
  const run = await currentRun();
  const runId = run.run_id || run.id;
  if (run.kind !== 'dev') {
    log(`run ${runId} is ${String(run.kind).toUpperCase()}: no reset, no evaluate; only keeping the watcher alive`);
    appendJsonl('cycles.jsonl', { n, at: new Date().toISOString(), run_id: runId, kind: run.kind, skipped: 'not a dev run' });
    await ensureWatcher(n);
    return;
  }
  const usdBefore = ledgerUsd();
  await stopWatcher();
  const reset = await api('POST', `/runs/${runId}/reset`);
  if (!reset.ok) { log(`reset failed: ${reset.status} ${JSON.stringify(reset.body).slice(0, 200)}`); await ensureWatcher(n); return; }
  const t0 = Date.now();
  startWatcher(n, path.join(OUT, `state-${n}`));
  // Wait until the run goes quiet: no change in counters / event cursor for --settle seconds, at most --max-wait.
  let last = ''; let lastChange = Date.now();
  while (Date.now() - t0 < args.maxWait * 1000) {
    await sleep(15000);
    try {
      const st = (await api('GET', `/runs/${runId}/state`)).body;
      const a = activity(st);
      if (a !== last) { last = a; lastChange = Date.now(); }
    } catch { /* keep waiting */ }
    if (Date.now() - lastChange >= args.settle * 1000 && Date.now() - t0 >= 120000) break;
  }
  const ev = await api('POST', '/dev/evaluate', { agent_version: `night-${n}-${gitSha() || 'x'}` });
  const audit = await api('GET', `/runs/${runId}/audit`);
  const auditList = Array.isArray(audit.body) ? audit.body : audit.body?.data || audit.body?.items || audit.body?.entries || [];
  const results = ev.body?.results || ev.body?.scenarios || [];
  fs.writeFileSync(path.join(OUT, `eval-${n}.json`), JSON.stringify({ evaluate_status: ev.status, ...ev.body, audit: auditList }, null, 1));
  const failed = results.filter(r => !r.pass).map(r => ({ scenario: r.scenario_id, lead: r.lead_id, assertion: r.assertion,
    checks: (r.checks || []).filter(c => !c.pass).map(c => `${c.name}: expected ${JSON.stringify(c.expected)}, got ${JSON.stringify(c.actual)}`),
    violations: r.violations || [], linter_flags: r.linter_flags || [] }));
  const st = (await api('GET', `/runs/${runId}/state`)).body;
  const rec = { n, at: new Date().toISOString(), run_id: runId, kind: run.kind, commit: gitSha(), uncommitted_src: gitDirty(), model: `${args.model} ${args.effort}`,
    minutes: +((Date.now() - t0) / 60000).toFixed(1), passed: results.filter(r => r.pass).length, total: results.length, failed,
    audit_entries: auditList.length, audit_kinds: [...new Set(auditList.map(a => a.kind || a.type || a.code))],
    orders: (st?.orders?.items || []).length, counts: st?.counts ?? null, usd: +(ledgerUsd() - usdBefore).toFixed(4), usd_ledger_total: +ledgerUsd().toFixed(4) };
  appendJsonl('cycles.jsonl', rec);
  log(`CYCLE ${n}: ${rec.passed}/${rec.total} open scenarios, audit ${rec.audit_entries}, orders ${rec.orders}, ${rec.minutes} min, ${rec.usd} USD${failed.length ? ` | FAILED ${failed.map(f => f.scenario).join(' ')}` : ''}`);
}

// ---------------------------------------------------------------- main loop
function deadline(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
async function main() {
  if (!BASE || !env.GC_API_KEY) throw new Error('GC_API_BASE_URL / GC_API_KEY missing in .env');
  const end = deadline(args.until);
  const prev = fs.existsSync(path.join(OUT, 'cycles.jsonl')) ? fs.readFileSync(path.join(OUT, 'cycles.jsonl'), 'utf8').trim().split('\n').filter(Boolean).length : 0;
  let n = prev + 1;
  log(`night loop: until ${new Date(end).toISOString()}, a cycle every ${args.every} min, model ${args.model} ${args.effort}, paid budget ${args.budgetUsd} USD (ledger now ${ledgerUsd().toFixed(2)})`);
  await checkApi();
  if (args.noCycle) await ensureWatcher(n);
  let nextCycle = args.noCycle ? Infinity : Date.now();
  let lastCycleAt = 0;
  while (Date.now() < end) {
    if (Date.now() >= nextCycle) {
      try { await cycle(n); } catch (e) { log(`cycle ${n} failed: ${e.stack || e.message}`); try { await ensureWatcher(n); } catch { /* next check */ } }
      n++; lastCycleAt = Date.now(); nextCycle = Date.now() + args.every * 60000;
      if (args.once) { log('--once: leaving the watcher running'); return; }
    }
    await sleep(Math.min(args.check * 1000, Math.max(1000, Math.min(nextCycle, end) - Date.now())));
    if (Date.now() >= end) break;
    try { await ensureWatcher(n); } catch (e) { log(`watcher check failed: ${e.message}`); }
    const changed = await checkApi();
    if (changed && !args.noCycle && Date.now() - lastCycleAt > 15 * 60000) { log('API change: running a cycle now'); nextCycle = Date.now(); }
  }
  log('deadline reached: the loop ends; the watcher is LEFT RUNNING (its pid is in .runs/night/watch.pid; stop it with kill -TERM <pid>)');
}

main().catch(e => { log(`night loop crashed: ${e.stack || e.message}`); process.exitCode = 1; });
