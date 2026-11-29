#!/usr/bin/env node
'use strict';

// CLI for the per-lead agent against the Global Connect sandbox.
//   node src/gc/run.js --dry                 reads only: knowledge + leads + what the agent WOULD do (zero writes)
//   node src/gc/run.js --lead lead_014       work one lead
//   node src/gc/run.js --scenario sc_02      work the lead of an open scenario (scenario_id is sent to /simulations/start)
//   node src/gc/run.js --all [--concurrency 2]
//   ... --evaluate                           POST /dev/evaluate afterwards, print pass/score per scenario
//   ... --dev-approval                       dev runs only: record approval via /dev/customer-approval after the yes
//   ... --listen 60                          keep pumping /events for N seconds to answer WhatsApp / e-mail replies
//   ... --persona persona_0001              optional: without it a voice session starts bare (the server assigns a persona)
//   ... --lessons file.json --agent-version v3   (lessons: src/gc/minion/lessons.json format or a bare array)
//   ... --decider off|shadow|control             Minion (default: GC_DECIDER, else off); trace in .runs/foresight/
//   ... --decisions-budget-usd 0.50              cap of the Decisions API (signals) for this process; 0 = rules only

const fs = require('node:fs');
const path = require('node:path');
const { createGcClient, OPERATIONS } = require('./client');
const { createEventPump } = require('./events');
const { createAgent } = require('./agent');
const { loadKnowledge, listOf, leadsWithState, readLeadWithState } = require('./knowledge');

function loadEnv(file) {
  const out = {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

function parseArgs(argv) {
  const a = { lead: null, scenario: null, all: false, evaluate: false, dry: false, devApproval: false, concurrency: 1,
    listen: 0, maxTurns: 8, lessons: null, agentVersion: null, json: false, persona: null, decider: null, decisionsBudgetUsd: 0.5 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => argv[++i];
    if (k === '--lead') a.lead = v();
    else if (k === '--scenario') a.scenario = v();
    else if (k === '--all') a.all = true;
    else if (k === '--evaluate') a.evaluate = true;
    else if (k === '--dry') a.dry = true;
    else if (k === '--dev-approval') a.devApproval = true;
    else if (k === '--concurrency') a.concurrency = Math.max(1, Math.min(4, Number(v()) || 1));
    else if (k === '--listen') a.listen = Math.max(0, Number(v()) || 0);
    else if (k === '--max-turns') a.maxTurns = Math.max(2, Number(v()) || 8);
    else if (k === '--lessons') a.lessons = v();
    else if (k === '--agent-version') a.agentVersion = v();
    else if (k === '--json') a.json = true;
    else if (k === '--persona') a.persona = v();
    else if (k === '--decider') a.decider = require('./minion/runtime').checkMode(v());
    else if (k === '--decisions-budget-usd') a.decisionsBudgetUsd = require('./minion/runtime').checkBudget(v());
    else throw new Error(`unknown argument: ${k}`);
  }
  return a;
}

// Any write method throws: the --dry guarantee does not depend on the agent being careful.
function readOnlyClient(client) {
  return new Proxy(client, {
    get(target, prop) {
      const op = OPERATIONS[prop];
      if (op && op[0] !== 'GET') return () => Promise.reject(new Error(`--dry: write call ${String(prop)} refused`));
      if (prop === 'request') return (method, ...rest) => (String(method).toUpperCase() === 'GET' ? target.request(method, ...rest) : Promise.reject(new Error('--dry: write refused')));
      return target[prop];
    },
  });
}

async function allLeads(client) {
  const out = [];
  for await (const lead of client.all('/leads', { limit: 100 })) out.push(lead);
  // Stage and consent live in GET /runs/{id}/state since 28.11: merged here (a lead missing there has no consent).
  return leadsWithState(client, out);
}

async function leadForScenario(client, scenarioId, cwd) {
  try {
    const s = await client.scenario(scenarioId);
    const id = s?.lead_id || s?.lead?.lead_id || s?.data?.lead_id;
    if (id) return id;
  } catch { /* fall back to the panel seed */ }
  try {
    const seed = JSON.parse(fs.readFileSync(path.join(cwd, 'docs/api/seed-from-panel.json'), 'utf8'));
    return seed.open_scenarios.find(s => s.id === scenarioId)?.lead || null;
  } catch { return null; }
}

async function pool(items, n, fn) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const idx = i++; results[idx] = await fn(items[idx]); }
  }));
  return results;
}

async function main(argv = process.argv.slice(2), { env = null, cwd = process.cwd(), log = console.log, err = console.error, makeClient = createGcClient, makeLLM = null } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { err(e.message); return 2; }
  const e = env || { ...loadEnv(path.join(cwd, '.env')), ...process.env };
  if (!e.GC_API_KEY || !String(e.GC_API_KEY).trim()) { err('GC_API_KEY is empty: refusing to start (set it in .env).'); return 2; }
  if (!args.dry && !args.lead && !args.scenario && !args.all && !args.evaluate) { err('nothing to do: pass --dry, --lead, --scenario, --all or --evaluate'); return 2; }

  const audit = path.join(cwd, '.runs', `gc-agent-${Date.now()}.jsonl`);
  try { fs.mkdirSync(path.dirname(audit), { recursive: true }); } catch { /* ignore */ }
  const write = rec => { try { fs.appendFileSync(audit, `${JSON.stringify(rec)}\n`); } catch { /* ignore */ } };
  let client = makeClient({ baseUrl: e.GC_API_BASE_URL || undefined, apiKey: e.GC_API_KEY, onCall: line => write({ kind: 'call', ...line }) });
  if (args.dry) client = readOnlyClient(client);

  if (args.dry) {
    const knowledge = await loadKnowledge(client, { engineMapPath: path.join(cwd, 'docs/api/live/engine-map.json') });
    const agent = createAgent({ client, llm: null, knowledge });
    log(`tiers: ${knowledge.tickets.map(t => `${t.tier_id || t.id}`).join(', ')} | campaigns: ${knowledge.campaigns.map(c => c.code).join(', ')}${knowledge.errors.length ? ` | errors: ${knowledge.errors.join('; ')}` : ''}`);
    const leads = args.lead ? [(await readLeadWithState(client, args.lead)).lead] : await allLeads(client);
    if (leads[0]) log(`first lead keys: ${Object.keys(leads[0]).join(', ')}`);
    for (const lead of leads) {
      const p = await agent.plan(lead);
      log(args.json ? JSON.stringify(p) : `${p.lead_id}\t${p.segment}\t${p.residence}\t${p.action}\ttier=${p.tier_id}\tcode=${p.campaign_code}\tconsent=${['voice', 'whatsapp', 'email'].filter(c => p.consent[c]).join('+') || 'none'}`);
    }
    return 0;
  }

  let llm;
  if (makeLLM) llm = makeLLM(e);
  else {
    for (const [k, v] of Object.entries(e)) if (/^(LLM_|OPENAI_|ANTHROPIC_)/.test(k) && process.env[k] === undefined) process.env[k] = v;
    // CHAT_BASE_URL set → any OpenAI-compatible endpoint (OpenRouter, OpenAI, a local server); the key is read from the
    // variable named in CHAT_API_KEY_ENV, so switching provider is a change of two lines in .env.
    if (e.CHAT_BASE_URL) llm = require('../sim/codex-llm').createSellerLLM(e);
    else llm = require('../llm').createLLM({ provider: e.LLM_PROVIDER || 'openai', model: e.LLM_MODEL || undefined, cheapModel: e.LLM_MODEL_CHEAP || undefined });
  }
  let lessons = [];
  if (args.lessons) { try { lessons = require('./minion/lessons').loadLessons(path.resolve(cwd, args.lessons)); } catch (x) { err(`--lessons: ${x.message}`); return 2; } }
  const KR = require('./minion/runtime');
  const minion = KR.createMinionRuntime({ mode: args.decider ?? KR.modeFromEnv(e), root: cwd, env: e, budgetUsd: args.decisionsBudgetUsd, err });
  const agent = createAgent({ client, llm, options: { devApproval: args.devApproval, maxTurns: args.maxTurns, lessons, agentVersion: args.agentVersion, personaId: args.persona,
      engineMapPath: path.join(cwd, 'docs/api/live/engine-map.json'), ...minion.agentOptions() },
    onStep: rec => { write({ kind: 'step', ...rec }); if (!args.json) log(`[${rec.lead_id}] ${rec.step} ${JSON.stringify(rec.detail)}`); } });

  const outcomes = [];
  if (args.scenario) {
    const leadId = args.lead || await leadForScenario(client, args.scenario, cwd);
    if (!leadId) { err(`no lead known for scenario ${args.scenario}`); return 2; }
    outcomes.push(await agent.workLead(leadId, { scenarioId: args.scenario, personaId: args.persona }));
  } else if (args.lead) outcomes.push(await agent.workLead(args.lead, { personaId: args.persona }));
  else if (args.all) {
    const leads = await allLeads(client);
    outcomes.push(...await pool(leads.map(l => l.id || l.lead_id), args.concurrency, id => agent.workLead(id).catch(error => ({ lead_id: id, stopped_reason: 'error', error: error.code || error.message }))));
  }
  if (args.listen > 0) {
    const pump = createEventPump({ client, handle: ev => agent.handleEvent(ev), types: undefined, onError: x => err(`events: ${x.message}`) });
    pump.start();
    await new Promise(r => setTimeout(r, args.listen * 1000));
    await pump.stop();
  }
  for (const o of outcomes) {
    write({ kind: 'outcome', ...o });
    log(args.json ? JSON.stringify(o) : `${o.lead_id}: ${o.stopped_reason} via ${o.channel_used || '-'}${o.order ? ` order=${o.order.order_id} ${o.order.state}` : ''}${o.quote ? ` quote=${o.quote.final_price_usd}` : ''}`);
  }
  if (args.evaluate) {
    const r = await client.devEvaluate({ ...(args.scenario ? { scenario_id: args.scenario } : {}), ...(args.agentVersion ? { agent_version: args.agentVersion } : {}) });
    write({ kind: 'evaluate', result: r });
    const reports = Array.isArray(r?.scenarios) ? r.scenarios : Array.isArray(r?.reports) ? r.reports : listOf(r).length ? listOf(r)
      : Object.entries(r?.reports || r?.scenarios || {}).map(([id, v]) => ({ scenario_id: id, ...v }));
    for (const s of reports) log(`${s.scenario_id || s.id}\tpass=${s.pass}\tscore=${s.score}${s.linter_flags?.length ? `\tflags=${s.linter_flags.join(',')}` : ''}`);
    if (!reports.length) log(JSON.stringify(r));
  }
  minion.close();
  if (minion.mode !== 'off' || minion.stats().handoffs) log(minion.summary());
  log(`audit: ${audit}`);
  return 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; }, e => { console.error(e.stack || e.message); process.exitCode = 1; });

module.exports = { main, parseArgs, loadEnv, readOnlyClient };
