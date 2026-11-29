'use strict';
// Minion in the runtime (src/gc/minion/runtime.js): one decider per process for serve.js / dev-cycle.js / run.js, the
// --decider / --decisions-budget-usd flags, the numbers on the status line and in cycles.jsonl, and what the agent
// gives the trace (customer line, its English rendering, lead name; outcome lines from decider.observe).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const KR = require('../src/gc/minion/runtime');
const trace = require('../src/gc/minion/trace');
const { createDecider } = require('../src/gc/minion/decider');
const { runScenario, C } = require('../src/gc/lab');
const { TURN_SCHEMA, normalizeDecision } = require('../src/gc/agent');
const { strictSchema, validate } = require('../src/llm');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'minion-rt-'));
const readAll = dir => fs.readdirSync(dir).filter(f => f.endsWith('.jsonl') && !f.startsWith('handoffs-'))
  .flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));

test('modes: explicit values are checked, the default is GC_DECIDER else off', () => {
  assert.equal(KR.checkMode('Shadow'), 'shadow');
  assert.throws(() => KR.checkMode('on'), /off \| shadow \| control/);
  assert.equal(KR.modeFromEnv({}), 'off');
  assert.equal(KR.modeFromEnv({ GC_DECIDER: 'control' }), 'control');
  assert.equal(KR.modeFromEnv({ GC_DECIDER: 'bogus' }), 'off');
  assert.equal(KR.checkBudget('0'), 0);
  assert.throws(() => KR.checkBudget('-1'));
});

test('CLI flags: serve, dev-cycle and run take --decider and --decisions-budget-usd; dev-cycle takes --lessons', () => {
  const serve = require('../src/gc/serve').parseArgs(['--decider', 'shadow', '--decisions-budget-usd', '0.25', '--kinds', 'hidden,demo']);
  assert.equal(serve.decider, 'shadow'); assert.equal(serve.decisionsBudgetUsd, 0.25);
  assert.equal(require('../src/gc/serve').parseArgs([]).decider, null, 'no flag: the default comes from GC_DECIDER at start');
  assert.throws(() => require('../src/gc/serve').parseArgs(['--decider', 'yes']));
  const dc = require('../scripts/dev-cycle').parseArgs(['--once', '--decider', 'shadow', '--lessons', 'src/gc/minion/lessons.json']);
  assert.equal(dc.decider, 'shadow'); assert.equal(dc.lessons, 'src/gc/minion/lessons.json'); assert.equal(dc.decisionsBudgetUsd, 0.5);
  const run = require('../src/gc/run').parseArgs(['--lead', 'lead_001', '--decider', 'control', '--decisions-budget-usd', '0']);
  assert.equal(run.decider, 'control'); assert.equal(run.decisionsBudgetUsd, 0);
});

test('runtime off: no decider, the handoffs recorder only; shadow: one decider, Decisions API only with a key and a budget', () => {
  const off = KR.createMinionRuntime({ mode: 'off', root: tmp(), env: { OPENAI_API_KEY: 'sk-test' } });
  assert.equal(off.decider, null);
  assert.equal(off.decisions, null);
  assert.deepEqual(Object.keys(off.agentOptions()).sort(), ['deciderMode', 'handoffs']);
  assert.equal(off.agentOptions().deciderMode, 'off');
  assert.match(off.summary(), /^minion off/);

  const made = [];
  const root = tmp();
  const sh = KR.createMinionRuntime({ mode: 'shadow', root, env: { OPENAI_API_KEY: 'sk-test' }, budgetUsd: 0.5,
    makeDecisions: o => { made.push(o); return { ask: async () => { throw new Error('offline'); }, stats: () => ({ calls: 3, errors: 1, timeouts: 1, usd: 0.0012, budget_usd: 0.5 }) }; } });
  assert.equal(made.length, 1);
  assert.equal(made[0].timeoutMs, 2500); assert.equal(made[0].budgetUsd, 0.5); assert.equal(made[0].apiKey, 'sk-test');
  assert.equal(sh.traceDir, path.join(root, '.runs', 'foresight'));
  assert.equal(sh.agentOptions().decider, sh.decider);
  assert.match(sh.summary(), /^minion shadow: 0 decisions · Decisions API 3 calls\/1 failed\/\$0\.0012 · handoffs 0$/);
  assert.equal(KR.createMinionRuntime({ mode: 'shadow', root, env: {}, makeDecisions: () => assert.fail('no key: no client') }).decisions, null);
  assert.equal(KR.createMinionRuntime({ mode: 'shadow', root, env: { OPENAI_API_KEY: 'k' }, budgetUsd: 0, makeDecisions: () => assert.fail('budget 0: no client') }).decisions, null);
});

test('instrumented decider: counts Minion decisions and agreement with the legacy move, passes failures through', async () => {
  const seq = [{ move: 'answer', record: {} }, { move: 'quote', record: {} }, { move: 'answer' }];
  const d = KR.instrument({ mode: 'shadow', decide: async () => seq.shift(), observe: () => 'seen' });
  await d.decide({ legacyMove: 'answer' }); await d.decide({ legacyMove: 'answer' }); await d.decide({ legacyMove: 'answer' });
  assert.deepEqual({ ...d.stats(), ms: 0, ms_max: 0 }, { calls: 3, decisions: 2, agree: 1, legacy_only: 1, errors: 0, ms: 0, ms_max: 0 });
  assert.equal(d.observe({}, {}), 'seen');
  const bad = KR.instrument({ decide: async () => { throw new Error('x'); } });
  await assert.rejects(bad.decide({}));
  assert.equal(bad.stats().errors, 1);
  const pinned = KR.instrument({ decide: async ctx => ({ move: ctx.runId, record: {} }) }, { runId: 'offline-smoke' });
  assert.equal((await pinned.decide({ runId: 'run_x' })).move, 'offline-smoke');
});

test('since(): one dev cycle\'s numbers out of a process-long decider', async () => {
  const rt = KR.createMinionRuntime({ mode: 'shadow', root: tmp(), env: {}, makeDecider: () => ({ mode: 'shadow', decide: async ctx => ({ move: ctx.legacyMove, record: {} }) }) });
  await rt.decider.decide({ legacyMove: 'answer' });
  const mark = rt.stats();
  await rt.decider.decide({ legacyMove: 'answer' }); await rt.decider.decide({ legacyMove: 'quote' });
  const s = rt.since(mark);
  assert.equal(s.decisions, 2); assert.equal(s.agree, 2); assert.equal(s.agreement, 100); assert.equal(s.mode, 'shadow'); assert.equal(s.api, null);
});

test('TURN_SCHEMA: customer_text_en is a required nullable field (strict structured output), kept by normalizeDecision', () => {
  assert.ok(TURN_SCHEMA.properties.customer_text_en);
  // Strict mode rejects a schema with a property outside `required` (live, 29.11: every model call failed with HTTP 400).
  assert.ok(TURN_SCHEMA.required.includes('customer_text_en'));
  assert.deepEqual(TURN_SCHEMA.properties.customer_text_en.type, ['string', 'null']);
  const base = { customer_intent: 'question', customer_language: 'tr', facts_learned: { budget_usd: null, goal: null, objection: null, wants_quantity: null, residence: null, wants_matchmaking: null, wants_email: null },
    next_move: 'answer', reply_text: 'x', disposition: null };
  assert.doesNotThrow(() => validate({ ...base, customer_text_en: null }, TURN_SCHEMA));
  assert.doesNotThrow(() => validate({ ...base, customer_text_en: 'How much?' }, TURN_SCHEMA));
  assert.deepEqual(strictSchema(TURN_SCHEMA).required, TURN_SCHEMA.required, 'already strict: the adapter leaves it as it is');
  assert.equal(normalizeDecision({ ...base, customer_text_en: 'How much?' }).customer_text_en, 'How much?');
  assert.equal(normalizeDecision(base).customer_text_en, null, 'an answer without the field (a stand-in model) is read as null');
});

test('the model is asked for customer_text_en only while Minion is on (hook off: the schema it always had)', async () => {
  const { competentTurn } = require('../src/gc/lab');
  const run = async mode => {
    const schemas = [];
    const llm = { async complete(req) { schemas.push(req.schema); const u = [...req.messages].reverse().find(m => m.role === 'user' && !/^\[system\]/.test(m.content)); return competentTurn(u ? String(u.content).replace(/^\[\w+\]\s*/, '') : '', req.system); } };
    const minion = mode === 'off' ? { deciderMode: 'off' } : { decider: createDecider({ mode, traceDir: tmp() }), deciderMode: mode };
    await runScenario({ name: `schema ${mode}`, lead: 'lead_014', llm, ...minion, customer: { voice: ['Founder Pass fiyatı ne kadar?', C.bye()] } });
    return schemas;
  };
  const off = await run('off'), shadow = await run('shadow');
  assert.ok(off.length && shadow.length);
  assert.ok(off.every(s => !('customer_text_en' in s.properties)));
  assert.ok(shadow.every(s => 'customer_text_en' in s.properties));
  assert.deepEqual(Object.keys(off[0].properties), Object.keys(TURN_SCHEMA.properties).filter(k => k !== 'customer_text_en'));
});

test('agent + shadow decider on the twin: turn lines carry customer_line / customer_line_en / lead_name; a stop line still gets its outcome line', async () => {
  const dir = tmp();
  const decider = createDecider({ mode: 'shadow', traceDir: dir, seed: 3 });
  const r = await runScenario({ name: 'minion trace fields', lead: 'lead_014', decider, deciderMode: 'shadow',
    customer: { voice: ['Founder Pass fiyatı ne kadar?', 'Beni bir daha aramayın lütfen.'] },
    model: { rules: [{ customer: /fiyatı ne kadar/, draft: def => ({ ...def, customer_text_en: 'How much is the Founder Pass?' }) }] } });
  const lines = readAll(dir);
  const turns = lines.filter(l => !l.kind);
  const outcomes = lines.filter(l => l.kind === 'outcome');
  assert.ok(turns.length >= 1, 'at least one decision point');
  for (const l of turns) assert.deepEqual(trace.validateTurn(l), []);
  for (const l of outcomes) assert.deepEqual(trace.validateOutcome(l), []);
  const priced = turns.find(l => /fiyatı ne kadar/.test(l.customer_line || ''));
  assert.ok(priced, `a turn line with the customer's line: ${JSON.stringify(turns.map(t => t.customer_line))}`);
  assert.equal(priced.customer_line_en, 'How much is the Founder Pass?');
  assert.equal(typeof priced.lead_name, 'string');
  assert.equal(priced.mode, 'shadow');
  // The stop exits before any decision point: the agent's observe call closes the prediction of the turn before it.
  const last = turns[turns.length - 1];
  const closing = outcomes.find(o => o.turn === last.turn && o.lead_id === last.lead_id);
  assert.ok(closing, `outcome line for the last turn: ${JSON.stringify(outcomes)}`);
  assert.equal(closing.actual_label, 'stop');
  assert.equal(typeof closing.hit, 'boolean');
  // Shadow: the legacy move was used at every decision point.
  const ks = r.steps.filter(s => s.step === 'minion');
  assert.equal(ks.length, turns.length, 'one minion step per decision point');
  for (const s of ks) assert.equal(s.detail.mode, 'shadow');
});

test('agent + shadow runtime: the same conversation as with the hook off (zero behaviour change)', async () => {
  const spec = { name: 'shadow same', lead: 'lead_014', customer: { voice: ['Founder Pass fiyatı ne kadar?', C.yes('Evet, bu fiyatla alıyorum.'), C.bye()] } };
  const off = await runScenario({ ...spec, deciderMode: 'off' });
  const rt = KR.createMinionRuntime({ mode: 'shadow', root: tmp(), env: {} });
  const on = await runScenario({ ...spec, agent: { options: rt.agentOptions() } });
  const said = x => x.transcript.map(t => `${t.who}:${t.channel}:${t.text}`);
  assert.deepEqual(said(on), said(off));
  assert.deepEqual(on.calls.map(c => `${c.method} ${c.path}`), off.calls.map(c => `${c.method} ${c.path}`));
  const s = rt.stats();
  assert.ok(s.decisions >= 1, 'Minion was asked');
  assert.equal(s.agreement === null || (s.agreement >= 0 && s.agreement <= 100), true);
  assert.match(rt.summary(), /^minion shadow: \d+ decisions/);
});
