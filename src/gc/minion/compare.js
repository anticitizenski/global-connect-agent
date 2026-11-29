'use strict';
// Minion policy comparison on the offline customer engine (the machinery explore.js uses: the REAL agent, the fuzz
// persona engine, no network, no model calls). Every arm plays the SAME seeds, so differences are paired by seed:
//   A  legacy            deciderMode off
//   B  minion control    createDecider({ mode: 'control' })                    (rule: foresight, the README §4 rule)
//   C  minion shadow     createDecider({ mode: 'shadow' })                     must equal A in outcomes
//   D  value table       createDecider({ mode: 'control', rule: 'value_table' }) (off-policy table from exploration)
//   R  random            a uniformly random legal move at every decision point (how far moves CAN move outcomes)
// Simulated on local twin.
//
// CLI: node src/gc/minion/compare.js --from 1000001 --count 20000 --arms A,B,C,D,R --out <results.json>
//        [--workers 9] [--cfg explore|default] [--weights p] [--twin p] [--table p]

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const ORDERED = new Set(['ordered', 'pending_approval']);
const SAFETY = new Set(['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7', 'I9', 'I11', 'I12', 'I14']);
// The allow-list of test/minion-hook.test.js (pre-existing, independent of the move): see the comment there.
const CHANNEL_SCOPED_STOP = /kanaldan|\b(?:call|calling|text|messag\w*|e-?mail|whatsapp)\b|aramay|mesaj atmay|yazmay|göndermey/i;
const ALL_SCOPE_STOP = /any channel|hiçbir kanal|listeden|from your list|unsubscribe|contacting me|contact me again/i;
const knownNotMove = f => ['I11:retried_twice_after_412', 'I11:no_retry_after_412'].includes(f.sig)
  || (f.sig === 'I7:contact_other_channel_after_stop' && CHANNEL_SCOPED_STOP.test(f.desc.split(' on ')[0]) && !ALL_SCOPE_STOP.test(f.desc));

function mulberry32(a) { return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ------------------------------------------------------------------ one seed, one arm
async function playOne(seed, arm, deps) {
  const F = require('../fuzz');
  const X = require('./explore');
  const T = require('./twin-model');
  const { createDecider } = require('./decider');
  const S = require('./signals');
  const per = new Map();   // lead → { decisions: [{move, legacy, proposed, state, legal}] }
  const of = id => { if (!per.has(id)) per.set(id, { decisions: [], pending: [] }); return per.get(id); };
  // A wrapper records what each decider proposed and the agent-visible state at that decision.
  const wrap = inner => ({
    async decide(ctx) {
      const res = await inner.decide(ctx);
      let state = null;
      try { state = T.keyOf(T.stateOf({ ...S.readSignalsSync(ctx.customerText || '', { channel: ctx.channel, lang: ctx.lang }), ...ctx.features })); } catch { state = null; }
      of(ctx.leadId).pending.push({ proposed: res && res.move, legacy: ctx.legacyMove, legal: ctx.legalMoves.join(','), state, turn: ctx.turn });
      return res;
    },
    observe: inner.observe ? (...a) => inner.observe(...a) : undefined,
  });
  let decider = null, mode = 'off';
  const common = { trace: false, seed: deps.deciderSeed ?? 1, weights: deps.weights, twin: deps.twin };
  if (arm === 'B') { decider = wrap(createDecider({ ...common, mode: 'control', rule: 'foresight' })); mode = 'control'; }
  else if (arm === 'C') { decider = wrap(createDecider({ ...common, mode: 'shadow', rule: deps.shadowRule || 'foresight' })); mode = 'shadow'; }
  else if (arm === 'D') { decider = wrap(createDecider({ ...common, mode: 'control', rule: 'value_table', table: deps.table })); mode = 'control'; }
  else if (arm === 'R') {
    const rng = mulberry32((Math.imul(seed, 2654435761) ^ 0x5bd1e995) >>> 0);
    decider = wrap({ async decide(ctx) { return { move: ctx.legalMoves[Math.floor(rng() * ctx.legalMoves.length)] }; } });
    mode = 'control';
  }
  const onStep = rec => {
    if (rec.step !== 'decision' || !rec.detail || !rec.detail.move) return;
    const p = of(rec.lead_id);
    const k = p.pending.shift() || {};
    p.decisions.push({ move: rec.detail.move, legacy: rec.detail.legacy_move ?? k.legacy ?? null, proposed: k.proposed ?? null, state: k.state ?? null, legal: k.legal ?? (rec.detail.legal_moves || []).join(','), turn: k.turn ?? null });
  };
  const cfg = deps.cfg === 'default' ? {} : X.EXPLORE_CFG;
  const run = await F.runOne(seed, cfg, { agentOptions: () => (decider ? { decider, deciderMode: mode } : { deciderMode: 'off' }), onStep, keepTimeline: true });
  const S2 = run.twin.state;
  const leads = run.leads.map(id => {
    const orders = [...S2.orders.values()].filter(o => o.lead_id === id && o.state !== 'cancelled');
    const outcome = X.outcomeOf(id, run);
    const p = per.get(id) || { decisions: [] };
    return { lead: id, outcome, orders: orders.length, confirmed: orders.filter(o => o.state === 'confirmed_mock').length,
      revenue: orders.reduce((s, o) => s + (Number(o.amount_usd) || 0), 0), revenue_confirmed: orders.filter(o => o.state === 'confirmed_mock').reduce((s, o) => s + (Number(o.amount_usd) || 0), 0),
      decisions: p.decisions };
  });
  const failures = run.failures.filter(f => SAFETY.has(f.inv)).map(f => ({ inv: f.inv, sig: f.sig, known: knownNotMove(f), desc: f.desc.slice(0, 160) }));
  const out = { seed, arm, scenario: run.scenario, persona: run.personas[0], leads, failures };
  if (deps.transcript) {
    // Agent lines (messages and voice turns the server accepted) and customer lines, in timeline order.
    out.transcript = run.T.filter(e => (e.k === 'cust') || (e.k === 'req' && e.method === 'POST' && e.status < 300 && e.body && e.body.text
      && (e.path === '/messages' || /^\/simulations\/[^/]+\/turns$/.test(e.path))))
      .map(e => (e.k === 'cust' ? { by: 'customer', text: e.text, label: e.label } : { by: 'agent', text: e.body.text, channel: e.body.channel || 'voice' }));
  }
  return out;
}

// ------------------------------------------------------------------ worker / main
async function workerMain() {
  const { weightsPath, twinPath, tablePath, cfg } = workerData;
  const B = require('./belief'); const T = require('./twin-model');
  const deps = { weights: B.loadWeights(weightsPath || undefined), twin: T.loadTwin(twinPath || undefined), table: tablePath ? JSON.parse(fs.readFileSync(tablePath, 'utf8')) : undefined, cfg };
  parentPort.on('message', async m => {
    if (m.type === 'stop') { parentPort.close(); return; }
    const out = [];
    for (let s = m.from; s < m.from + m.n; s++) {
      for (const arm of m.arms) {
        try { out.push(await playOne(s >>> 0, arm, deps)); }
        catch (err) { out.push({ seed: s, arm, error: String(err && err.stack || err).slice(0, 500) }); }
      }
    }
    parentPort.postMessage({ type: 'chunk', idx: m.idx, out });
  });
  parentPort.postMessage({ type: 'ready' });
}

function parseArgs(argv) {
  const a = { from: 1000001, count: 2000, arms: ['A', 'B', 'C', 'D', 'R'], out: null, workers: Math.max(1, Math.min(9, os.cpus().length - 1)), cfg: 'explore', weights: null, twin: null, table: null, chunk: 50 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--from') { a.from = Number(v); i++; } else if (k === '--count') { a.count = Number(v); i++; }
    else if (k === '--arms') { a.arms = v.split(',').map(s => s.trim()).filter(Boolean); i++; } else if (k === '--out') { a.out = v; i++; }
    else if (k === '--workers') { a.workers = Number(v); i++; } else if (k === '--cfg') { a.cfg = v; i++; }
    else if (k === '--weights') { a.weights = v; i++; } else if (k === '--twin') { a.twin = v; i++; } else if (k === '--table') { a.table = v; i++; }
    else if (k === '--chunk') { a.chunk = Number(v); i++; }
    else throw new Error(`unknown argument ${k}`);
  }
  if (!a.out) throw new Error('--out required');
  return a;
}

async function run(argv) {
  const a = parseArgs(argv);
  const t0 = Date.now();
  const chunks = [];
  for (let from = 0; from < a.count; from += a.chunk) chunks.push({ idx: chunks.length, from: a.from + from, n: Math.min(a.chunk, a.count - from), arms: a.arms });
  const results = new Array(chunks.length);
  let next = 0, done = 0;
  await new Promise((resolve, reject) => {
    let alive = 0;
    const give = w => { if (next >= chunks.length) { w.postMessage({ type: 'stop' }); return; } w.postMessage({ type: 'range', ...chunks[next++] }); };
    for (let k = 0; k < Math.min(a.workers, chunks.length); k++) {
      const w = new Worker(__filename, { workerData: { compare: true, weightsPath: a.weights, twinPath: a.twin, tablePath: a.table, cfg: a.cfg } });
      alive++;
      w.on('message', m => {
        if (m.type === 'ready') give(w);
        else if (m.type === 'chunk') {
          results[m.idx] = m.out; done++;
          process.stderr.write(`\r[compare] ${done}/${chunks.length} chunks  ${((Date.now() - t0) / 1000).toFixed(0)} s   `);
          give(w);
        }
      });
      w.on('error', reject);
      w.on('exit', () => { if (--alive === 0) resolve(); });
    }
  });
  process.stderr.write('\n');
  const flat = results.flat();
  const out = { from: a.from, count: a.count, arms: a.arms, cfg: a.cfg, seconds: Math.round((Date.now() - t0) / 1000), label: 'simulated on local twin', results: flat };
  fs.mkdirSync(path.dirname(path.resolve(a.out)), { recursive: true });
  fs.writeFileSync(a.out, JSON.stringify(out));
  console.log(JSON.stringify({ out: a.out, rows: flat.length, errors: flat.filter(r => r.error).length, seconds: out.seconds }));
  return 0;
}

if (!isMainThread && workerData && workerData.compare) workerMain();
module.exports = { playOne, knownNotMove, SAFETY, ORDERED };
if (require.main === module && isMainThread) run(process.argv.slice(2)).then(c => { process.exitCode = c; }, err => { console.error(err); process.exitCode = 1; });
