#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createLLM, LimitError } = require('../llm');
const { openStore } = require('../store');
const { sellerTurn } = require('../seller');
const { send, confirmOrder, requestQuote, recordSellerTurn, flushLeadTrail } = require('../gateway');
const { createApiClient } = require('../api');
const { createFakeApiServer } = require('../fakeapi/server');
const { generatePersonas } = require('../personas/generate');
const { personaReply } = require('../personas/reply');
const { buildTimeline, stateOn } = require('../scenarios');
const { facts } = require('../judge/facts');
const { judgeConversation } = require('../judge/judge');
const { summarizeDay } = require('../judge/summary');
const { createPlaybook, applyPatch } = require('../judge/playbook');
const { compareAccuracy } = require('../judge/accuracy');
const { CHANNELS, STAGES, classifyIntent, stopValve, pauseUntil } = require('../rules');
const { fakeResponse } = require('./fake');
const { callSession, sessionFacts } = require('./sessions');

function parseArgs(args) {
  const result = {};
  const names = { personas: 'personas', days: 'days', seed: 'seed', provider: 'provider', db: 'db', out: 'out', 'call-turns': 'callTurns', concurrency: 'concurrency' };
  for (let i = 0; i < args.length; i += 2) {
    const key = names[args[i].replace(/^--/, '')];
    if (!args[i].startsWith('--') || !key || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Invalid argument: ${args[i]}`);
    if (Object.hasOwn(result, key)) throw new Error(`Duplicate argument: ${args[i]}`);
    result[key] = ['personas', 'days', 'seed', 'callTurns', 'concurrency'].includes(key) ? Number(args[i + 1]) : args[i + 1];
  }
  return optionsFor(result);
}
function optionsFor(options) {
  const config = { personas: 20, days: 5, seed: 1, provider: process.env.LLM_PROVIDER || 'fake',
    db: '.runs/sim.db', out: '.runs/sim-report', callTurns: 6, concurrency: Number(process.env.LLM_CONCURRENCY || 6), busyPath: '.runs/sim.busy', ...options };
  for (const key of ['personas', 'days', 'callTurns', 'concurrency']) if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`Invalid ${key}`);
  if (config.days > 21 || config.callTurns > 30 || !Number.isSafeInteger(config.seed)) throw new Error('Days must be 1..21, call-turns 1..30, seed an integer');
  if (!['fake', 'codex', 'openai', 'anthropic'].includes(config.provider)) throw new Error('Unknown provider');
  for (const key of ['db', 'out', 'busyPath']) if (typeof config[key] !== 'string' || !config[key].trim()) throw new Error(`Invalid ${key}`);
  if (config.db === ':memory:') throw new Error('Use a file database so the dashboard can read the run');
  return config;
}
// Stop assigning new work on failure, and drain in-flight work before closing stores.
async function forEachBounded(items, concurrency, task) {
  let cursor = 0, failure;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failure && cursor < items.length) {
      const item = items[cursor++];
      try { await task(item); } catch (error) { failure ||= error; }
    }
  }));
  if (failure) throw failure;
}
function clientType(card) {
  if (card.group_size > 1) return 'group';
  if (card.budget === 0) return 'budget_limited';
  if (card.raised > 0 && ['week', 'three_weeks'].includes(card.duration)) return 'funded_long_stay';
  if (card.raised > 0 && card.duration === 'day') return 'funded_short_stay';
  return 'unknown';
}
function statsSince(llm, start = 0) {
  const all = llm.stats();
  const calls = all.calls.slice(start);
  const totalLatencyMs = calls.reduce((sum, c) => sum + c.latencyMs, 0);
  return { count: calls.length, succeeded: calls.filter(c => c.ok).length, failed: calls.filter(c => !c.ok).length,
    totalLatencyMs, averageLatencyMs: calls.length ? totalLatencyMs / calls.length : 0 };
}
function conversation(store, id, day, version) {
  const conv = store.conversation(id, version);
  conv.current_day = day;
  conv.violations = conv.violations.map(v => ({ ...v, type: v.type || v.reason || 'logged_violation' }));
  // Quotes fetched but never actually sent are not offers. Sequence/readiness
  // belongs to the outbound offer, not the earlier quote request.
  conv.offers = conv.messages.flatMap((m, index) => {
    if (m.dir !== 'out') return [];
    const attempt = store.logs(id).find(l => l.kind === 'send_attempt' && l.detail.key === m.meta.idem_key);
    return (attempt?.detail.quote_ids || []).map(quoteId => {
      const q = store.getQuote(quoteId);
      return { ...q.raw, quote_id: q.id, day: m.day, ts: m.ts, message_index: index,
        readiness_at_offer: m.meta.readiness_0_100,
        readiness_signals: m.meta.readiness_signals || { package_chosen: null, blocker_addressed: null, asked_how_to_buy: null } };
    });
  });
  return conv;
}
function measuredConversation(conv, persona, timeline) {
  return sessionFacts(conv, facts(conv, { persona, timeline }));
}
function metrics(store, ids, day, measured, onlyDay = false) {
  const messages = ids.flatMap(id => store.getMessages(id)).filter(m => m.dir === 'out' && (!onlyDay || m.day === day));
  const quotes = ids.flatMap(id => store.getQuotes(id)).filter(q => !onlyDay || q.day === day);
  const orders = ids.map(id => store.getOrder(id)).filter(o => o?.status === 'confirmed' && (!onlyDay || o.day === day));
  const revenueByCurrency = {};
  let tickets = 0;
  for (const order of orders) {
    const quote = store.getQuote(order.quote_id);
    revenueByCurrency[quote.currency] = (revenueByCurrency[quote.currency] || 0) + quote.price;
    tickets += quote.group_size;
  }
  for (const key of Object.keys(revenueByCurrency)) revenueByCurrency[key] = Math.round(revenueByCurrency[key] * 100) / 100;
  const violations = measured.flatMap(f => f.violations.filter(v => !v.logged).map(v => ({ lead_id: f.lead_id, ...v }))).filter(v => !onlyDay || v.day === day);
  for (const log of store.logs()) if (log.kind === 'violation' && (!onlyDay || log.day === day)) {
    violations.push({ lead_id: log.lead_id, day: log.day, log_id: log.id, ...log.detail, type: log.detail.type || log.detail.reason || 'logged_violation' });
  }
  // Failed forbidden API attempts count even if they produced no transcript.
  for (const log of store.logs()) if (log.kind === 'transport_error' && [403, 422].includes(log.detail.status) && (!onlyDay || log.day === day)) {
    violations.push({ lead_id: log.lead_id, day: log.day, type: `api_${log.detail.status}`, ...log.detail });
  }
  const stages = Object.fromEntries(STAGES.map(stage => [stage, 0]));
  for (const id of ids) stages[store.getLead(id).stage]++;
  const touches_per_channel = Object.fromEntries(CHANNELS.map(channel => [channel,
    new Set(messages.filter(m => m.channel === channel).map(m => `${m.lead_id}:${m.day}`)).size]));
  const touched = new Set(messages.filter(m => m.day === day).map(m => m.lead_id));
  const untouched = ids.filter(id => !touched.has(id) && !['lost', 'opted_out', 'ordered'].includes(store.getLead(id).stage) && !store.getOrder(id)).map(id => {
    const lead = store.getLead(id);
    return { lead_id: id, reason: CHANNELS.every(c => store.isOptedOut(id, c)) ? 'no_permitted_channel'
      : lead.paused_until_day > day ? 'paused' : 'scheduled' };
  });
  const open_untouched = { count: untouched.length,
    reasons: Object.fromEntries(['paused', 'scheduled', 'no_permitted_channel'].map(reason => [reason, untouched.filter(l => l.reason === reason).length])), leads: untouched };
  return { touches_per_channel, open_untouched, leads_contacted: new Set(messages.map(m => m.lead_id)).size, quotes: quotes.length, orders: orders.length,
    revenue: revenueByCurrency.USD || 0, revenue_by_currency: revenueByCurrency, tickets, stage_funnel: stages,
    violation_count: violations.length, violations };
}
function markdown(report) {
  const lines = ['# Local synthetic simulation', '', `Status: ${report.status}. Provider: ${report.config.provider}. Seed: ${report.config.seed}.`, '',
    '| Day | Contacted | Quotes | Orders | Revenue (USD) | Tickets | Violations | LLM calls | Mean ms | Wall seconds |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'];
  for (const row of [...report.days, { day: 'Total', ...report.total, llm: report.llm }]) lines.push(
    `| ${row.day} | ${row.leads_contacted} | ${row.quotes} | ${row.orders} | ${row.revenue.toFixed(2)} | ${row.tickets} | ${row.violation_count} | ${row.llm.count} | ${row.llm.averageLatencyMs.toFixed(1)} | ${row.wall_seconds.toFixed(3)} |`);
  lines.push('', 'Revenue sums confirmed quotes. Stage funnels are end-of-day snapshots; total contacted leads are unique.',
    'A call is one touch with bounded turns; written messages each consume one touch. Fake-provider accuracy is a wiring check, not model calibration.',
    '', `Judge intent accuracy: ${JSON.stringify(report.judge_accuracy.fields.intent)}.`, '', `Final funnel: ${JSON.stringify(report.total.stage_funnel)}.`,
    '', `LimitError: ${report.limit_error ? JSON.stringify(report.limit_error) : 'none'}.`);
  if (report.error) lines.push('', `Error: ${JSON.stringify(report.error)}.`);
  for (const day of report.days) lines.push('', `## Day ${day.day}${day.complete ? '' : ' (partial)'}`, '',
    `Touches per channel: ${JSON.stringify(day.touches_per_channel)}`, `Open without a touch: ${JSON.stringify(day.open_untouched)}`,
    `Funnel: ${JSON.stringify(day.stage_funnel)}`, `Thresholds used: ${JSON.stringify(day.thresholds)}`,
    `Next thresholds: ${JSON.stringify(day.next_thresholds)}`, `Playbook: ${day.playbook_version} → ${day.next_playbook_version}`,
    `Patch: ${JSON.stringify(day.playbook_patch)}`, `Threshold adjustments: ${JSON.stringify(day.threshold_adjustments)}`,
    `Judge accuracy: ${JSON.stringify(day.judge_accuracy)}`, day.review || 'Daily review not completed.');
  lines.push('', '## Violations', '');
  if (!report.total.violations.length) lines.push('None.');
  else for (const violation of report.total.violations) lines.push(`- ${JSON.stringify(violation)}`);
  return lines.join('\n') + '\n';
}

async function runSimulation(input = {}) {
  const options = optionsFor(input);
  const started = performance.now();
  for (const file of [options.db, options.out, options.busyPath]) fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  // Never merge a fresh fake API's quote IDs into an earlier run or erase its data.
  if (fs.existsSync(options.db) || fs.existsSync(`${options.db}.eval.db`)) throw new Error('Simulation database already exists; choose a fresh --db');
  const lock = fs.openSync(options.busyPath, 'wx');
  fs.writeFileSync(lock, `${process.pid}\n`); fs.closeSync(lock);
  let cleaned = false;
  const cleanupLock = () => { if (!cleaned) { cleaned = true; fs.rmSync(options.busyPath, { force: true }); } };
  const interrupt = signal => { cleanupLock(); process.exit(signal === 'SIGINT' ? 130 : 143); };
  const onInt = () => interrupt('SIGINT'), onTerm = () => interrupt('SIGTERM');
  process.once('exit', cleanupLock); process.once('SIGINT', onInt); process.once('SIGTERM', onTerm);
  let store, evaluator, fake, llm, failure, day = 0, activeDay;
  let playbook = createPlaybook();
  const report = { schema_version: 1, status: 'running', started_at: new Date().toISOString(),
    config: { personas: options.personas, days: options.days, seed: options.seed, provider: options.provider, call_turn_cap: options.callTurns, concurrency: options.concurrency, db: options.db },
    days: [], limit_error: null, error: null };
  let personas = [], timelines = new Map(), ids = [];
  const latestJudgments = new Map(), accuracyRecords = [], scheduled = new Map(), ended = new Set();
  let currentMeasurements = [];
  try {
    personas = options.personaFixtures || generatePersonas(options.personas, options.seed);
    ids = personas.map(p => p.id);
    if (personas.length !== options.personas || new Set(ids).size !== ids.length) throw new Error('Persona count/IDs do not match the run');
    timelines = new Map(personas.map(p => [p.id, options.timelineFor ? options.timelineFor(p) : buildTimeline(p, options.seed)]));
    store = openStore(options.db);
    evaluator = new DatabaseSync(`${options.db}.eval.db`);
    fs.chmodSync(`${options.db}.eval.db`, 0o600);
    evaluator.exec('CREATE TABLE personas(id TEXT PRIMARY KEY, persona TEXT NOT NULL, timeline TEXT NOT NULL); CREATE TABLE replies(id INTEGER PRIMARY KEY, lead_id TEXT, day INTEGER, channel TEXT, text TEXT, truth TEXT); CREATE TABLE judgments(lead_id TEXT, day INTEGER, judgment TEXT, PRIMARY KEY(lead_id,day));');
    for (const persona of personas) evaluator.prepare('INSERT INTO personas VALUES(?,?,?)').run(persona.id, JSON.stringify(persona), JSON.stringify(timelines.get(persona.id)));
    llm = createLLM({ provider: options.provider, ...(options.provider === 'fake' ? { responses: options.fakeResponses || fakeResponse } : {}) });
    const underlyingLLM = llm;
    let modelFailure;
    llm = { stats: () => underlyingLLM.stats(), async complete(req) {
      if (modelFailure) throw modelFailure;
      try { return await underlyingLLM.complete(req); }
      catch (error) { modelFailure ||= error; throw error; }
    } };
    const personaFailures = new Map(), silentLeads = new Set();
    fake = createFakeApiServer({ personas, personaReply: async ({ persona, history, channel, day: date }) => {
      try {
        const today = stateOn(persona, timelines.get(persona.id), date);
        const adjusted = { ...persona, hidden: { ...persona.hidden, budget_max: today.budget_max, duration: today.duration,
          group_size: today.group_size, decision_timing: today.decision_timing, yes_if_condition: today.yes_if_condition } };
        // Explicit whitelist: no other persona, evaluator label, or future event.
        let reply = await personaReply({ persona: adjusted, history: history.map(m => ({ day: m.day, channel: m.channel, dir: m.dir, text: m.text })),
          channel, day: date, briefing: today.briefing }, llm);
        // A scenario's purchase block is an environment constraint, not seller knowledge.
        if (reply.truth.intent === 'yes' && !today.can_buy) reply = { text: 'Not now', truth: { intent: 'later' } };
        evaluator.prepare('INSERT INTO replies(lead_id,day,channel,text,truth) VALUES(?,?,?,?,?)').run(persona.id, date, channel, reply.text, JSON.stringify(reply.truth));
        if (reply.truth.intent === 'end') scheduled.set(persona.id, { day: Infinity, channel });
        if (!reply.text.trim()) { silentLeads.add(persona.id); throw new Error('Silent persona ended the conversation'); }
        return { text: reply.text }; // Never return truth to fake API, gateway or seller.
      } catch (error) { if (!silentLeads.has(persona.id)) personaFailures.set(persona.id, error); throw error; }
    } });
    // Tests use the same API adapter and routes through in-process fetchImpl;
    // production CLI binds the fake HTTP server to a free loopback port.
    const baseUrl = options.offline ? 'http://fake.local' : await fake.listen(0);
    const api = createApiClient({ baseUrl, ...(options.offline ? { fetchImpl: fake.fetchImpl } : {}),
      timeoutMs: Math.max(180000, Number(process.env.LLM_TIMEOUT_MS) + 10000 || 0) });
    store.options.transportTimeoutMs = Math.max(180000, Number(process.env.LLM_TIMEOUT_MS) + 10000 || 0);
    const transport = { ...api };
    for (const method of ['simulate', 'sendMessage']) transport[method] = async (body, opts) => {
      personaFailures.delete(body.lead_id); silentLeads.delete(body.lead_id);
      try { return await api[method](body, opts); }
      catch (error) {
        // The shared mock rejects empty replies. The persona callback proves the
        // outbound was delivered; preserve that send with no fabricated inbound.
        if (silentLeads.has(body.lead_id)) return { reply: null, events: [], conversation_ended: true };
        throw personaFailures.get(body.lead_id) || error;
      }
    };
    const { event_facts, ...apiPolicies } = await api.policies();
    const policies = { ...apiPolicies, local_call_session: { touch_unit: 'one bounded call session', max_turns: options.callTurns } };
    const initialTactics = store.getPlaybook()?.text || '';
    playbook.version = (store.getPlaybook()?.version || 0) + 1;
    store.savePlaybook({ ...playbook, created_day: 1, patch: { thresholds: playbook.thresholds } });
    for (const persona of personas) {
      store.upsertLead({ id: persona.id, persona_id: persona.id, card: { ...persona.public } });
      await api.upsertLead({ id: persona.id, persona_id: persona.id, public: persona.public });
    }
    const measureAll = () => personas.map(p => measuredConversation(conversation(store, p.id, day, playbook.version), p, timelines.get(p.id)));
    const decide = async (id, channel) => {
      const lead = store.getLead(id), type = clientType(lead.card), threshold = playbook.thresholds[type];
      const fullHistory = store.getMessages(id);
      const lastCustomerId = fullHistory.findLast(m => m.dir === 'in')?.id;
      // The shared seller reapplies its latest textual delay unconditionally.
      // Keep elapsed delays as historical prompt context, outside the actionable
      // tail; the persisted transcript and evaluator view are never rewritten.
      const elapsed = fullHistory.filter(m => m.dir === 'in' && ['later', 'later_days'].includes(m.intent)
        && pauseUntil(m.day, { intent: m.intent, ...m.meta.intent_detail }) <= day);
      const turn = await sellerTurn({ ...lead, card: lead.card, history: fullHistory.filter(m => !elapsed.includes(m)), playbook: `${initialTactics}\n\n${playbook.text}`,
        summary: [lead.card.what_happened_last || '', elapsed.length ? `Previously honored delays have expired. These are historical messages, not new pause requests: ${JSON.stringify(elapsed.map(m => ({ day: m.day, channel: m.channel, text: m.text })))}. Continue one gentle follow-up if permitted.` : ''].join('\n'),
        policies, event_facts, open_channels: CHANNELS.filter(c => !store.isOptedOut(id, c)), channel, mode: channel !== 'call' || fullHistory.some(m => m.day < day) ? 'followup' : 'call', day, days_left: 21 - day,
        quotes: store.getQuotes(id), threshold, opted_out: store.isOptedOut(id, channel), order: store.getOrder(id) }, llm);
      store.saveCard(id, turn.card_patch);
      recordSellerTurn(store, { lead_id: id, turn, last_customer_message_id: lastCustomerId });
      const last = store.lastInbound(id);
      if (last) {
        const detected = classifyIntent(last.text, last.channel);
        const intent = detected.intent === 'unknown' ? { intent: turn.client_intent, ...turn.intent_detail } : detected;
        const meta = { ...last.meta, intent_detail: { ...last.meta.intent_detail, ...turn.intent_detail, ...intent } };
        // An LLM cannot bind consent to an unoffered quote. Preserve the gateway binding.
        meta.intent_detail.quote_id = last.meta.intent_detail?.quote_id || null;
        store.prepare('UPDATE messages SET intent=?,meta=? WHERE id=?').run(intent.intent, JSON.stringify(meta), last.id);
        // Delay is measured from the inbound date, never pushed forward by a later review.
        store.applyIntent(id, intent, last.channel, last.day);
      }
      store.appendLog({ lead_id: id, day, kind: 'seller_decision', detail: { client_type: type, threshold, playbook_version: playbook.version,
        readiness: turn.readiness_0_100, next_action: turn.next_action } });
      return { turn, threshold };
    };
    const maybeOrder = async id => {
      const last = store.lastInbound(id), quoteId = last?.meta.intent_detail?.quote_id;
      if (last?.intent !== 'yes' || !quoteId || ended.has(id)) return;
      const result = await confirmOrder(store, { lead_id: id, quote_id: quoteId, day, channel: last.channel }, transport, llm);
      if (result.uncertain || result.status) throw new Error(`Order transport failed: ${result.reason}`);
    };
    for (day = 1; day <= options.days; day++) {
      activeDay = { day, started: performance.now(), complete: false, playbook_version: playbook.version, thresholds: { ...playbook.thresholds }, llmStart: llm.stats().count };
      const before = new Map(ids.map(id => [id, store.getMessages(id).length]));
      await forEachBounded(ids, options.concurrency, async id => {
        const lead = store.getLead(id);
        if (ended.has(id) || stopValve({ ...lead, day, order: store.getOrder(id) }) || (scheduled.get(id)?.day || 0) > day) return;
        if (lead.stage === 'paused') store.setStage(id, 'following_up', day, 'requested_pause_elapsed');
        const last = store.lastInbound(id);
        const preferred = [last?.meta.intent_detail?.preferred_channel, lead.card.preferred_channel, scheduled.get(id)?.channel, last?.channel, ...CHANNELS];
        const channel = (!last ? ['call', ...preferred] : preferred).find(c => CHANNELS.includes(c) && !store.isOptedOut(id, c));
        if (!channel || store.isOptedOut(id, channel)) { ended.add(id); return; }
        const session = channel === 'call' ? callSession(store, id, day, options.callTurns) : null;
        try {
          const cap = session ? options.callTurns : 1;
          for (let turnIndex = 0; turnIndex < cap; turnIndex++) {
            if (ended.has(id) || stopValve({ ...store.getLead(id), day, order: store.getOrder(id) }) || store.isOptedOut(id, channel)) break;
            let decision = await decide(id, channel);
            for (let quoteTry = 0; decision.turn.request_quote && quoteTry < 2; quoteTry++) {
              if (stopValve({ ...store.getLead(id), day, order: store.getOrder(id) })) break;
              const quoted = await requestQuote(store, { lead_id: id, day, ...decision.turn.request_quote }, transport);
              if (!quoted.ok) throw new Error(`Quote request failed: ${quoted.reason}`);
              decision = await decide(id, channel);
            }
            const { turn, threshold } = decision;
            await maybeOrder(id);
            if (store.getOrder(id)) break;
            if (!turn.reply_text || turn.request_quote) {
              scheduled.set(id, { day: day + Math.max(1, turn.next_action.in_days), channel: turn.next_action.channel });
              // A model stop is a scheduling decision, never proof that all channels closed.
              break;
            }
            const result = await send(session?.store || store, { lead_id: id, day, channel, text: turn.reply_text,
              reply_text_en: turn.reply_text_en, ask_to_buy: turn.ask_to_buy, threshold }, transport);
            // gateway converts transport errors to results; do not swallow a model limit.
            if (personaFailures.has(id)) throw personaFailures.get(id);
            if (!result.ok) {
              if (result.reason === 'http_403') { scheduled.set(id, { day: day + 1 }); break; }
              if (result.uncertain || result.status) throw new Error(`Send transport failed: ${result.reason}`);
              break;
            }
            if (result.replayed) break;
            session?.accept();
            await maybeOrder(id);
            const inboundNow = store.lastInbound(id);
            // Gateway ingests/classifies the reply and applies stop/pause before this point.
            if (store.isOptedOut(id, channel)) {
              const next = [inboundNow?.meta.intent_detail?.preferred_channel, store.getLead(id).card.preferred_channel, ...CHANNELS]
                .find(c => CHANNELS.includes(c) && !store.isOptedOut(id, c));
              if (!next) ended.add(id);
              else scheduled.set(id, { day: day + 1, channel: next });
              break;
            }
            if (scheduled.get(id)?.day === Infinity) break;
            scheduled.set(id, { day: day + Math.max(1, turn.next_action.in_days), channel: turn.next_action.channel || turn.next_action.type });
            if (ended.has(id) || store.getOrder(id) || stopValve({ ...store.getLead(id), day }) || turn.next_action.type === 'stop') break;
            if (turn.next_action.type === 'wait' || turn.next_action.in_days > 1 || turn.next_action.channel && turn.next_action.channel !== channel) break;
            const inbound = store.lastInbound(id);
            if (!inbound || store.isOptedOut(id, channel) || store.getLead(id).card.preferred_channel && store.getLead(id).card.preferred_channel !== channel) break;
          }
        } finally { session?.close(); }
      });
      await flushLeadTrail(store, transport);
      currentMeasurements = measureAll();
      const dayAccuracy = [];
      await forEachBounded(personas, options.concurrency, async persona => {
        const id = persona.id, conv = conversation(store, id, day, playbook.version);
        const measured = currentMeasurements.find(f => f.lead_id === id);
        if (conv.messages.length !== before.get(id)) {
          const judgeLLM = { complete(req) {
            const data = JSON.parse(req.messages[0].content);
            const { last_inbound_intent, ...safeFacts } = measured;
            data.measured_facts = safeFacts;
            return llm.complete({ ...req, messages: [{ role: 'user', content: JSON.stringify(data) }] });
          } };
          const judged = { ...await judgeConversation(conv, judgeLLM), facts: measured };
          latestJudgments.set(id, judged);
          evaluator.prepare('INSERT INTO judgments VALUES(?,?,?)').run(id, day, JSON.stringify(judged));
          const gold = evaluator.prepare('SELECT truth FROM replies WHERE lead_id=? ORDER BY id DESC LIMIT 1').get(id);
          if (gold) dayAccuracy.push({ truth: JSON.parse(gold.truth), judged });
        } else if (latestJudgments.has(id)) latestJudgments.get(id).facts = measured;
      });
      accuracyRecords.push(...dayAccuracy);
      // Updating day on a cloned book keeps silent days eligible for deadline tuning.
      const summary = await summarizeDay(ids.filter(id => latestJudgments.has(id)).map(id => latestJudgments.get(id)), { ...playbook, day }, llm);
      const patch = { ...summary.playbook_patch, thresholds: summary.thresholds, day };
      const next = applyPatch(playbook, patch);
      if (next.version !== playbook.version) store.savePlaybook({ ...next, patch, created_day: day + 1 });
      const row = { ...activeDay, ...metrics(store, ids, day, currentMeasurements, true), complete: true, wall_seconds: (performance.now() - activeDay.started) / 1000,
        llm: statsSince(llm, activeDay.llmStart), judge_accuracy: compareAccuracy(dayAccuracy),
        next_thresholds: next.thresholds, next_playbook_version: next.version, playbook_patch: patch,
        threshold_adjustments: summary.threshold_adjustments, rejected_patch: summary.rejected_patch, review: summary.report };
      delete row.llmStart; delete row.started; report.days.push(row); activeDay = null; playbook = next;
      if (options.onDay) options.onDay(row);
    }
    report.status = 'completed';
  } catch (error) {
    failure = error;
    report.status = error instanceof LimitError || error.code === 'LLM_LIMIT' ? 'limited' : 'failed';
    report.error = { name: error.name, code: error.code || null, message: error.message, day };
    if (report.status === 'limited') report.limit_error = report.error;
  } finally {
    try {
      if (store) {
        const date = Math.min(Math.max(day, 1), options.days);
        currentMeasurements = personas.filter(p => store.getLead(p.id)).map(p => measuredConversation(conversation(store, p.id, date, playbook.version), p, timelines.get(p.id)));
        const existing = ids.filter(id => store.getLead(id));
        if (activeDay) {
          const partial = { ...activeDay, wall_seconds: (performance.now() - activeDay.started) / 1000, ...metrics(store, existing, date, currentMeasurements, true), llm: statsSince(llm, activeDay.llmStart),
            judge_accuracy: compareAccuracy([]), next_thresholds: playbook.thresholds, next_playbook_version: playbook.version,
            playbook_patch: null, threshold_adjustments: null, review: null };
          delete partial.llmStart; delete partial.started; report.days.push(partial);
        }
        report.total = metrics(store, existing, date, currentMeasurements);
        report.total.wall_seconds = (performance.now() - started) / 1000;
        report.total.playbook_changes = report.days.filter(d => d.next_playbook_version !== d.playbook_version).length;
        report.total.final_thresholds = playbook.thresholds;
        report.total.final_playbook_version = playbook.version;
        report.llm = llm ? statsSince(llm) : { count: 0, averageLatencyMs: 0 };
        report.judge_accuracy = compareAccuracy(accuracyRecords);
        report.finished_at = new Date().toISOString();
        fs.writeFileSync(`${options.out}.json`, JSON.stringify(report, null, 2) + '\n');
        fs.writeFileSync(`${options.out}.md`, markdown(report));
      }
    } finally {
      try { await fake?.close(); } finally {
        try { evaluator?.close(); } finally {
          try { store?.close(); } finally {
            cleanupLock(); process.removeListener('exit', cleanupLock); process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onTerm);
          }
        }
      }
    }
  }
  if (failure && report.status !== 'limited') { failure.report = report; throw failure; }
  return JSON.parse(JSON.stringify(report));
}

if (require.main === module) {
  // Load model/provider settings without overwriting explicitly exported values.
  if (fs.existsSync('.env')) process.loadEnvFile('.env');
  Promise.resolve().then(() => runSimulation({ ...parseArgs(process.argv.slice(2)), onDay: row => {
    process.stdout.write(`Day ${row.day}: ${row.leads_contacted} contacted, ${row.orders} orders, ${row.violation_count} violations\n`);
  } })).then(report => {
    process.stdout.write(`Simulation ${report.status}: ${report.total.orders} orders, ${report.total.violation_count} violations\n`);
    if (report.status !== 'completed' || report.total.violation_count) process.exitCode = 1;
  }).catch(error => { process.stderr.write(`${error.name}: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = { runSimulation, parseArgs, clientType, conversation, measuredConversation };
