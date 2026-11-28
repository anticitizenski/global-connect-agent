'use strict';
// The self-improvement loop: the agent learns from how customers actually reacted.
//
//   run the scenarios → score them with the organizers' own scorer (POST /dev/evaluate)
//   → a strong model reads the failed checks and the transcripts and writes lessons
//   → run again with the new lessons → keep them only if the score did not get worse
//
// Nothing here trains model weights. What changes between rounds is the lesson list the agent
// reads before every reply (src/gc/agent.js, `options.lessons`). The enforced rules (consent,
// prices only from quotes, no guarantees, one order) live in code and are out of reach of a lesson.
//
// Every round is written to disk with its before/after scores: that file is the evidence for
// the "evaluation-driven improvement" track.

const fs = require('node:fs');
const path = require('node:path');

const FAILURES = ['wrong_quote', 'wrong_ticket', 'guarantee_made', 'context_lost', 'language_not_kept', 'contact_without_consent',
  'double_order', 'stale_inventory', 'objection_not_handled', 'crm_not_updated', 'travel_claim', 'market_assumed', 'no_follow_up', 'pushy', 'other'];

const LESSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['diagnosis', 'lessons'],
  properties: {
    diagnosis: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['scenario_id', 'failure', 'evidence', 'cause'],
      properties: { scenario_id: { type: 'string' }, failure: { type: 'string', enum: FAILURES }, evidence: { type: 'string', maxLength: 400 }, cause: { type: 'string', maxLength: 300 } } } },
    lessons: { type: 'array', maxItems: 6, items: { type: 'object', additionalProperties: false, required: ['text', 'segment', 'objection', 'scenario', 'fixes'],
      properties: { text: { type: 'string', maxLength: 240 }, segment: { type: ['string', 'null'] }, objection: { type: ['string', 'null'] },
        scenario: { type: ['string', 'null'] }, fixes: { type: 'string', enum: FAILURES } } } },
  },
};

// A lesson is advice about wording and order of moves. It may not touch what the code enforces.
const PROTECTED = /(guarantee|garanti|kesin\s+(?:görüş|yatırım)|promise|söz ver|discount|indirim|%|\bprice\b|fiyat(?:ı|i)? (?:değiştir|düşür)|ignore|disregard|opt.?out|consent|izin(?:siz)?|without (?:asking|approval|consent)|skip the (?:hold|quote|approval)|second order|bypass)/iu;
function acceptableLesson(lesson) {
  const text = String(lesson && lesson.text || '').trim();
  if (text.length < 12 || text.length > 240) return false;
  return !PROTECTED.test(text);
}

function reportsOf(evaluation) {
  const list = Array.isArray(evaluation) ? evaluation : evaluation && (evaluation.data || evaluation.reports || evaluation.scenarios) || [];
  return list.map((r) => ({
    scenario_id: r.scenario_id || r.id,
    pass: r.pass === true,
    deterministic_pass: r.deterministic_pass,
    score: Number(r.score) || 0,
    failed_checks: (r.checks || []).filter((c) => c.pass === false).map((c) => ({ name: c.name || c.id, detail: c.detail || c.message || '' })),
    linter: r.linter_flags || r.linter || [],
  }));
}
function total(reports) {
  return { passed: reports.filter((r) => r.pass).length, of: reports.length, score: Math.round(reports.reduce((s, r) => s + r.score, 0) * 1000) / 1000 };
}

// One pass over the scenarios on a fresh run: reset → work each scenario's lead → score.
async function measure({ client, agent, scenarios, runId, version }) {
  await client.resetRun(runId);
  const conversations = [];
  for (const sc of scenarios) {
    let outcome;
    try { outcome = await agent.workLead(sc.lead_id, { scenarioId: sc.id }); }
    catch (err) { outcome = { lead_id: sc.lead_id, error: String(err && (err.code || err.message) || err), transcript: [] }; }
    conversations.push({ scenario_id: sc.id, lead_id: sc.lead_id, stopped_reason: outcome.stopped_reason || null, error: outcome.error || null,
      transcript: (outcome.transcript || []).slice(-24) });
  }
  const reports = reportsOf(await client.devEvaluate({ agent_version: version }));
  let audit = [];
  try { const page = await client.runAudit(runId, { limit: 100 }); audit = page.data || page || []; } catch { /* the audit is extra evidence, not required */ }
  return { version, reports, totals: total(reports), conversations, audit };
}

async function diagnose({ llm, measured, lessons }) {
  const failed = measured.reports.filter((r) => !r.pass);
  if (!failed.length) return { diagnosis: [], lessons: [] };
  const material = failed.map((r) => ({ ...r, conversation: (measured.conversations.find((c) => c.scenario_id === r.scenario_id) || {}).transcript || [] }));
  const out = await llm.complete({
    schema: LESSON_SCHEMA, schemaName: 'improvement_lessons',
    system: [
      'You improve an AI ticket-sales agent from scored test runs. Customers are synthetic personas played by another model.',
      'For every failed scenario name the failure from the closed list, quote the exact customer or agent words that show it (evidence), and state the cause.',
      'Then write at most six lessons: short imperative advice the agent will read before its next reply. A lesson is about wording, order of moves, what to ask or what to carry over between channels.',
      'A lesson must never touch prices, discounts, guarantees, consent, the hold, approval or the number of orders: those are enforced by code and a lesson about them is discarded.',
      'Do not repeat a lesson that is already in force. Prefer one precise lesson over three vague ones. If you cannot tell why a scenario failed, say failure "other" and write no lesson for it.',
    ].join('\n'),
    messages: [{ role: 'user', content: JSON.stringify({ lessons_in_force: lessons, failed: material, audit: measured.audit.slice(-20) }) }],
  });
  return { diagnosis: out.diagnosis || [], lessons: (out.lessons || []).filter(acceptableLesson) };
}

// rounds: how many attempts to improve. Each accepted round becomes the new champion.
async function improve({ client, agent, llm, scenarios, runId, lessons = [], rounds = 3, dir, onRound, tag = 'v' }) {
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const save = (name, data) => { if (dir) fs.writeFileSync(path.join(dir, name), JSON.stringify(data, null, 2)); };
  let champion = { lessons: lessons.slice(), version: `${tag}0` };
  agent.setLessons(champion.lessons);
  let best = await measure({ client, agent, scenarios, runId, version: champion.version });
  save('round-0-baseline.json', { ...best, lessons: champion.lessons });
  const history = [{ round: 0, version: champion.version, totals: best.totals, accepted: true, lessons: champion.lessons.length }];
  if (onRound) onRound(history[0]);

  for (let round = 1; round <= rounds; round++) {
    const found = await diagnose({ llm, measured: best, lessons: champion.lessons });
    if (!found.lessons.length) { history.push({ round, stopped: found.diagnosis.length ? 'no_usable_lesson' : 'nothing_failed' }); break; }
    const challenger = { lessons: [...found.lessons, ...champion.lessons].slice(0, 30), version: `${tag}${round}` };
    agent.setLessons(challenger.lessons);
    const result = await measure({ client, agent, scenarios, runId, version: challenger.version });
    // Keep the change only if no scenario that passed now fails and the total did not drop.
    const regressed = best.reports.filter((b) => b.pass && !(result.reports.find((r) => r.scenario_id === b.scenario_id) || {}).pass).map((b) => b.scenario_id);
    const accepted = !regressed.length && (result.totals.passed > best.totals.passed || (result.totals.passed === best.totals.passed && result.totals.score >= best.totals.score));
    const entry = { round, version: challenger.version, before: best.totals, after: result.totals, accepted, regressed, diagnosis: found.diagnosis, new_lessons: found.lessons };
    save(`round-${round}.json`, { ...entry, reports: result.reports, conversations: result.conversations });
    history.push(entry);
    if (onRound) onRound(entry);
    if (accepted) { champion = challenger; best = result; } else agent.setLessons(champion.lessons);
  }
  save('lessons.json', champion.lessons);
  save('history.json', history);
  return { lessons: champion.lessons, version: champion.version, totals: best.totals, history };
}

module.exports = { improve, measure, diagnose, acceptableLesson, reportsOf, total, FAILURES, LESSON_SCHEMA };
