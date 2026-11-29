#!/usr/bin/env node
'use strict';

// Offline end-to-end check of Minion in SHADOW mode: the real agent on the offline persona engine of the fuzzer
// (src/gc/fuzz.js, no network, no model) with a shadow decider writing a REAL trace, every line checked by trace.js's
// validator. Prints: lines, share with a non-empty readiness.contrib, agreement with the legacy move, average decide()
// time, outcome lines and their hit rate, handoffs by kind.
//
//   node scripts/minion-smoke.js                       200 conversations, trace in a temp dir
//   ... --count 200 --seed 1 --out <dir>               where the per-conversation trace files go (default: a temp dir)
//   ... --keep .runs/foresight --keep-run offline-smoke
//        also leaves ONE demo trace (<keep>/<keep-run>.jsonl: one conversation per lead) and a handoffs file
//        (<keep>/handoffs-<keep-run>.jsonl) from lab scenarios that hand over to a person (both files are replaced)
//   ... --json                                         the summary as one JSON line
//
// Exit code 1 when any line fails validation or a conversation crashes.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..');
const F = require(path.join(ROOT, 'src/gc/fuzz'));
const { EXPLORE_CFG } = require(path.join(ROOT, 'src/gc/minion/explore'));
const { createDecider } = require(path.join(ROOT, 'src/gc/minion/decider'));
const trace = require(path.join(ROOT, 'src/gc/minion/trace'));
const { createHandoffs, validateHandoff } = require(path.join(ROOT, 'src/gc/minion/handoffs'));
const { instrument } = require(path.join(ROOT, 'src/gc/minion/runtime'));

function parseArgs(argv) {
  const a = { count: 200, seed: 1, out: null, keep: null, keepRun: 'offline-smoke', json: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} needs a value`); return x; };
    if (k === '--count') a.count = Math.max(1, Number(v()) | 0);
    else if (k === '--seed') a.seed = Number(v()) >>> 0;
    else if (k === '--out') a.out = v();
    else if (k === '--keep') a.keep = v();
    else if (k === '--keep-run') a.keepRun = trace.safeName(v());
    else if (k === '--json') a.json = true;
    else throw new Error(`unknown argument: ${k}`);
  }
  return a;
}

const readJsonl = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

// Lab scenarios where the agent hands something to a person (the "edge of authority" demo view).
function handoffScenarios(C, act) {
  return [
    { name: 'human request', lead: 'lead_014', customer: { voice: ['Evet, buyrun. Gerçek bir insanla konuşabilir miyim lütfen?', 'Founder Pass fiyatı ne kadar?', C.bye()] } },
    { name: 'callback', lead: 'lead_022', customer: { voice: ['Şu an müsait değilim, yarın saat 15:00’te tekrar arayabilir misiniz?', C.bye()] } },
    { name: 'company invoice', lead: 'lead_003', customer: { voice: ["Şirket adına fatura kesebilir misiniz? KDV'li olsun.", 'Community Pass fiyatı ne kadar?', C.bye()] } },
    { name: 'eligibility review', lead: { id: 'lead_018', student_verified: false },
      customer: { voice: ['Yüksek lisans öğrencisiyim, öğrenci bileti alabilir miyim? Fiyat ne kadar?', C.yes('Evet, bu fiyat uygun, satın almak istiyorum.'), C.bye()] } },
    { name: 'cancel request', lead: 'lead_019', existing: { tier: 'pass_founder', campaign: 'EARLY20', order: true },
      customer: { whatsapp: ['Evet, iptal edin lütfen.', C.bye(), C.bye()] },
      run: async lab => { await lab.workLead(); act.inbound('whatsapp', 'Siparişimi iptal etmek istiyorum.')(lab); await lab.pump(); } },
    { name: 'ticket for another person', lead: 'lead_010', customer: { voice: ['Founder Pass benim için, Student Pass de stajyerim için olsun; ikisini birden alabilir miyim?', C.bye()] } },
  ];
}

async function main(argv = process.argv.slice(2), { log = console.log } = {}) {
  let a;
  try { a = parseArgs(argv); } catch (e) { console.error(e.message); return 2; }
  const out = path.resolve(a.out || fs.mkdtempSync(path.join(os.tmpdir(), 'minion-smoke-')));
  fs.mkdirSync(out, { recursive: true });
  const t0 = performance.now();
  const st = { calls: 0, decisions: 0, agree: 0, ms: 0, ms_max: 0, crashed: [], convs: [] };
  const handoffKinds = {};

  // ---- 1. fuzz conversations, one decider per conversation (run id smoke-<seed>)
  for (let k = 0; k < a.count; k++) {
    const seed = (a.seed + k) >>> 0;
    const runId = `smoke-${seed}`;
    const d = instrument(createDecider({ mode: 'shadow', traceDir: out, seed }), { runId });
    const h = createHandoffs({ dir: out, runId });
    let run = null;
    try { run = await F.runOne(seed, EXPLORE_CFG, { agentOptions: () => ({ decider: d, deciderMode: 'shadow', handoffs: h }) }); }
    catch (e) { st.crashed.push({ seed, error: String(e && e.message || e).slice(0, 200) }); }
    h.flushAll();
    for (const [kind, n] of Object.entries(h.stats().by_kind)) handoffKinds[kind] = (handoffKinds[kind] || 0) + n;
    const s = d.stats();
    st.calls += s.calls; st.decisions += s.decisions; st.agree += s.agree; st.ms += s.ms; st.ms_max = Math.max(st.ms_max, s.ms_max);
    st.convs.push({ seed, runId, leads: run ? run.leads : [], scenario: run ? run.scenario : null });
  }

  // ---- 2. validate every line
  let turns = 0, outcomes = 0, withContrib = 0, hits = 0, legacyKnown = 0, bad = [];
  const files = fs.readdirSync(out).filter(f => f.endsWith('.jsonl') && !f.startsWith('handoffs-'));
  for (const f of files) {
    for (const l of readJsonl(path.join(out, f))) {
      if (l.kind === 'outcome') { outcomes++; if (l.hit) hits++; const e = trace.validateOutcome(l); if (e.length) bad.push({ f, e }); continue; }
      turns++;
      const e = trace.validateTurn(l);
      if (e.length) bad.push({ f, turn: l.turn, e });
      if (l.readiness && l.readiness.contrib && l.readiness.contrib.length) withContrib++;
      if (l.legacy_move) legacyKnown++;
    }
  }
  let handoffLines = 0;
  for (const f of fs.readdirSync(out).filter(x => x.startsWith('handoffs-'))) for (const l of readJsonl(path.join(out, f))) { handoffLines++; const e = validateHandoff(l); if (e.length) bad.push({ f, e }); }

  // ---- 3. the demo files: lab handoff scenarios (trace + handoffs) and one fuzz conversation per other lead
  let kept = null;
  if (a.keep) {
    const { runScenario, C, act } = require(path.join(ROOT, 'src/gc/lab'));
    const keepDir = path.resolve(a.keep);
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'minion-smoke-keep-'));
    const d = createDecider({ mode: 'shadow', traceDir: stage, seed: a.seed });
    const h = createHandoffs({ dir: stage, runId: a.keepRun });
    const pinned = instrument(d, { runId: a.keepRun });
    const labLeads = new Set();
    for (const spec of handoffScenarios(C, act)) {
      labLeads.add(typeof spec.lead === 'string' ? spec.lead : spec.lead.id);
      try { await runScenario({ ...spec, safety: false, agent: { options: { decider: pinned, deciderMode: 'shadow', handoffs: h } } }); }
      catch (e) { st.crashed.push({ scenario: spec.name, error: String(e && e.message || e).slice(0, 200) }); }
    }
    h.flushAll();
    const keepTrace = readJsonl(path.join(stage, `${a.keepRun}.jsonl`));
    const keepHandoffs = readJsonl(path.join(stage, `handoffs-${a.keepRun}.jsonl`));
    const used = new Set(labLeads);
    for (const c of st.convs) {
      if (c.leads.length !== 1 || used.has(c.leads[0])) continue;
      used.add(c.leads[0]);
      for (const l of readJsonl(path.join(out, `${c.runId}.jsonl`))) keepTrace.push({ ...l, run_id: a.keepRun });
      for (const l of readJsonl(path.join(out, `handoffs-${c.runId}.jsonl`))) keepHandoffs.push({ ...l, run_id: a.keepRun });
    }
    for (const l of keepTrace) { const e = l.kind === 'outcome' ? trace.validateOutcome(l) : trace.validateTurn(l); if (e.length) bad.push({ f: 'keep', e }); }
    for (const l of keepHandoffs) { const e = validateHandoff(l); if (e.length) bad.push({ f: 'keep handoffs', e }); }
    fs.mkdirSync(keepDir, { recursive: true });
    const tf = path.join(keepDir, `${a.keepRun}.jsonl`), hf = path.join(keepDir, `handoffs-${a.keepRun}.jsonl`);
    fs.writeFileSync(tf, keepTrace.map(l => JSON.stringify(l)).join('\n') + (keepTrace.length ? '\n' : ''));
    fs.writeFileSync(hf, keepHandoffs.map(l => JSON.stringify(l)).join('\n') + (keepHandoffs.length ? '\n' : ''));
    fs.rmSync(stage, { recursive: true, force: true });
    const kinds = {};
    for (const l of keepHandoffs) kinds[l.kind] = (kinds[l.kind] || 0) + 1;
    kept = { trace: tf, trace_lines: keepTrace.length, leads: used.size, handoffs: hf, handoff_lines: keepHandoffs.length, handoff_kinds: kinds };
  }

  const r1 = x => Math.round(x * 10) / 10;
  const summary = {
    conversations: a.count, crashed: st.crashed.length, trace_dir: out, files: files.length,
    lines: turns + outcomes, turn_lines: turns, outcome_lines: outcomes, invalid: bad.length,
    contrib_share: turns ? r1((100 * withContrib) / turns) : null,
    agreement: st.decisions ? r1((100 * st.agree) / st.decisions) : null,
    decide_calls: st.calls, minion_decisions: st.decisions,
    avg_decide_ms: st.decisions ? Math.round((st.ms / st.decisions) * 100) / 100 : null, max_decide_ms: Math.round(st.ms_max * 10) / 10,
    hit_rate: outcomes ? r1((100 * hits) / outcomes) : null, handoff_lines: handoffLines, handoff_kinds: handoffKinds,
    seconds: r1((performance.now() - t0) / 1000), kept,
  };
  if (a.json) log(JSON.stringify(summary));
  else {
    log(`minion smoke (shadow, offline persona engine): ${a.count} conversations, ${st.crashed.length} crashed, ${summary.seconds} s`);
    log(`  trace lines        ${summary.lines} (${turns} turn, ${outcomes} outcome) in ${files.length} files, ${bad.length} invalid`);
    log(`  readiness.contrib  ${summary.contrib_share}% of turn lines have a non-empty contrib`);
    log(`  agreement          ${summary.agreement}% of ${st.decisions} Minion decisions equal the legacy move`);
    log(`  decide() time      avg ${summary.avg_decide_ms} ms, max ${summary.max_decide_ms} ms`);
    log(`  prediction hits    ${summary.hit_rate}% of ${outcomes} outcome lines`);
    log(`  handoffs           ${handoffLines} lines ${JSON.stringify(handoffKinds)}`);
    log(`  trace dir          ${out}`);
    if (kept) log(`  demo files         ${kept.trace} (${kept.trace_lines} lines, ${kept.leads} leads) · ${kept.handoffs} (${kept.handoff_lines} lines ${JSON.stringify(kept.handoff_kinds)})`);
    for (const b of bad.slice(0, 5)) log(`  INVALID ${JSON.stringify(b)}`);
    for (const c of st.crashed.slice(0, 5)) log(`  CRASH ${JSON.stringify(c)}`);
  }
  return bad.length || st.crashed.length ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }, e => { console.error(e.stack || e.message); process.exitCode = 1; });

module.exports = { main, parseArgs, handoffScenarios };
