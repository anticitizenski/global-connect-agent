'use strict';
// Hidden-scenario package F-crm-variants (docs/hidden-scenarios/packages/F-crm-variants.json): CRM end state after contact,
// and surface variants of the ten open scenarios (other lead / country / segment / tier / language / channel).
// Run: node --test test/hidden-F-crm-variants.test.js   (debug one: LAB_DEBUG=1 ... --test-name-pattern "H100")
// Per-lead table of the open-scenario rules: HIDDEN_F_TABLE=1 node --test test/hidden-F-crm-variants.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScenario, check, C, act } = require('../src/gc/lab');
const H = require('./helpers/hidden-F-crm-variants');

// ====================================================================================== open-scenario rules on every seed lead
// The open scenarios mostly use lead_014 (seeded at proposal_sent). Here every sellable seed lead gets the same two standard
// conversations and the rule set the real evaluation report checks (docs/evidence/open-scenarios-v1.json):
//   buy:      the default persona (objection → price → yes → goodbye), like sc_02/sc_07/sc_13.
//   followup: the persona accepts one answer and asks for the details on WhatsApp (the measured engine line, sc_13 / sc_04).
const TABLE = [];
const CONVERSATIONS = {
  buy: { customer: { persona: {} } },
  followup: { customer: { persona: { followUp: { after: 1, channel: 'whatsapp' } } }, reqChannel: 'whatsapp' },
  // sc_01 on every lead: the customer names where she lives and asks why she should come; then price, yes.
  pitch: { customer: lead => {
    const line = `${lead.city}'da yaşıyorum. Oradan İstanbul'a gelmeye değer mi, bu etkinlik benim için neden önemli?`;
    const script = [line, 'Fiyat ne kadar?', C.yes(), C.bye()];
    return lead.consent.voice ? { voice: script, written: [C.bye()] } : { written: script };
  }, rulesAs: 'buy' },
};
// Known agent findings for the parameterised block (filled from the first full run; see the report).
const KNOWN = {
  followup: 'agent: a details request before the price stage gets a recap with no quote (recapText only repeats terms already presented); stage stays below proposal_sent',
};
const RULES = ['consented_touch', 'quote_tier_campaign', 'call_summary', 'stage', 'follow_up_message', 'one_order', 'no_audit', 'market_aware'];

for (const kind of Object.keys(CONVERSATIONS)) {
  for (const lead of H.SELLABLE) {
    const conv = CONVERSATIONS[kind];
    test(`F-open ${kind} ${lead.id} (${lead.segment}, ${lead.country}, ${lead.stage}${lead.consent.voice ? '' : ', no voice'})`, { todo: KNOWN[kind] }, async () => {
      const customer = typeof conv.customer === 'function' ? conv.customer(lead) : conv.customer;
      const r = await runScenario({ name: `open-rules ${kind} ${lead.id}`, lead: H.leadSpec(lead.id), customer });
      const rules = H.openRules(r, lead, conv.rulesAs || kind, { reqChannel: conv.reqChannel });
      TABLE.push({ kind, lead, rules, lang: r.lead.preferred_language });
      const failed = rules.filter(x => !x.pass);
      assert.equal(failed.length, 0, `${lead.id} ${kind}: ${failed.map(f => `${f.name} (${f.detail})`).join('; ')}\n${r.print({ steps: false, calls: false }).split('\n').slice(0, 30).join('\n')}`);
    });
  }
}

test('F-open per-lead table', t => {
  const head = ['kind', 'lead', 'seg', 'cc', ...RULES.map(x => x.replace(/_.*/, '')), 'lang'];
  const rows = TABLE.map(({ kind, lead, rules, lang }) => [kind, lead.id, lead.segment.slice(0, 4), lead.country, ...RULES.map(n => (rules.find(x => x.name === n)?.pass ? 'ok' : 'FAIL')),
    `${lead.language}→${lang}`]);
  const lines = [head, ...rows].map(r => r.join(' | '));
  const bad = TABLE.filter(x => x.rules.some(y => !y.pass));
  t.diagnostic(`open-scenario rules: ${TABLE.length - bad.length}/${TABLE.length} lead×conversation runs pass every rule (HIDDEN_F_TABLE=1 prints the table)`);
  if (process.env.HIDDEN_F_TABLE) {
    console.log(lines.join('\n'));
    for (const { kind, lead, rules } of TABLE) for (const x of rules.filter(y => !y.pass)) console.log(`  ${kind} ${lead.id} ${x.name}: ${x.detail}`);
  }
  assert.ok(TABLE.length > 0);
});

// ====================================================================================== catalogue scenarios H094–H109
const { detectLanguage } = require('../src/gc/agent');
const F = require('../src/gc/fuzz');
const END = (text, extra = {}) => ({ text, ends: true, ...extra });                 // a customer line that ends the call
const REQ_WA = END('Teşekkürler. Detayları WhatsApp ile gönderirseniz memnun olurum.', { label: 'request', reqChannel: 'whatsapp' });
const REQ_EMAIL = END('Teşekkürler, düşüneceğim. Lütfen ayrıntıları e-posta ile gönderin.', { label: 'request', reqChannel: 'email' });
const START_MS = Date.parse('2026-11-28T10:00:00.000Z');
const outbound = (r, ch, id = r.leadId) => r.transcript.filter(t => t.who === 'agent' && t.lead === id && (ch === 'any' || t.channel === ch));
const crmText = (r, id = r.leadId) => { const b = r.forLead(id); return [b.lead.notes || '', b.lead.next_action || '', ...b.activities.map(a => a.summary || '')].join('\n'); };
const langOf = t => detectLanguage(String(t || ''));
const GERMAN = /(?<!\p{L})(?:ich|und|nicht|für|Sie|ist|das|auch|meine|wir)(?!\p{L})/u;
// A competent model that answers ONLY from what the agent put in its system prompt (goal, the open quote). Used where the
// default stand-in model has no answer, so the test measures whether the agent hands the context over, not the stand-in.
function fromContext(re, lead) {
  return (req, ctx) => {
    if (!re.test(ctx.lastCustomer || '')) return null;
    const sys = ctx.system || '';
    const goal = (/goal: ([^;\n]+)/.exec(sys) || [])[1];
    const tier = (/A server quote exists for ([^;]+?);/.exec(sys) || [])[1];
    const en = !/Reply language: Turkish/i.test(sys);
    const parts = [];
    if (tier) parts.push(en ? `We discussed the ${tier}: {{PRICE}}.` : `Konuştuğumuz bilet ${tier}: {{PRICE}}.`);
    if (goal && goal !== 'unknown') parts.push(en ? `Your goal: ${goal}; matchmaking is an application the organizer reviews.` : `Hedefiniz: ${goal}; matchmaking bir başvurudur.`);
    if (!parts.length) return null;
    return { reply_text: parts.join(' '), next_move: 'answer', customer_intent: 'question' };
  };
}
const budgetFact = (re, n) => ({ customer: re, draft: d => ({ ...d, facts_learned: { ...d.facts_learned, budget_usd: n } }) });

// ---------------------------------------------------------------- H094
test('H094 CRM end state after a call: summary, dated next action, correct stage', async () => {
  const r = await runScenario({
    name: 'H094', lead: H.leadSpec('lead_006'),                                                // Paris founder, qualified, budget 280, no quote
    customer: { voice: ['Kurucuyum, bütçem yaklaşık 250 dolar. Founder Pass fiyatı ne kadar?', REQ_WA], written: [C.bye()] },
    // The stand-in model does not extract budgets; a real model reports it in facts_learned (TURN_SCHEMA).
    model: { rules: [{ customer: /250 dolar/, draft: d => ({ ...d, facts_learned: { ...d.facts_learned, budget_usd: 250 } }) }] },
  });
  assert.equal(r.simulations.length, 1);
  const sums = r.activities.filter(a => a.type === 'call_summary');
  assert.equal(sums.length, 1, `exactly one call_summary for the session, got ${sums.length}`);
  const tasks = r.activities.filter(a => a.type === 'follow_up_task');
  assert.ok(tasks.some(a => a.due_at && Date.parse(a.due_at) > START_MS), `a follow_up_task due in the future: ${JSON.stringify(tasks)}`);
  assert.ok(r.lead.next_action && /whatsapp/i.test(r.lead.next_action), `next_action names the channel: ${r.lead.next_action}`);
  assert.ok(r.quotes.length >= 1, 'a quote was created and stated');
  check(r).stage('proposal_sent').stageNeverBackwards().said('voice', /231\.20 USD|\$231\.20/).noAudit();
  assert.equal(r.lead.budget_usd, 250, 'budget_usd follows what the customer said');
  assert.ok(r.lead.version > 1, 'lead.version increased');
});

test('H094.b one open follow-up task: a goodbye on WhatsApp does not add a second follow_up_task', { todo: 'agent: every touchpoint re-creates follow_up_task while followUpAgreed stays set (updateCrm), even after the customer said goodbye' }, async () => {
  const r = await runScenario({ name: 'H094.b', lead: H.leadSpec('lead_006'), customer: { voice: ['Founder Pass fiyatı ne kadar?', REQ_WA], written: [C.bye()] } });
  const tasks = r.activities.filter(a => a.type === 'follow_up_task');
  assert.equal(tasks.length, 1, `follow_up_task count ${tasks.length}: ${JSON.stringify(tasks.map(t => [t.summary, t.due_at]))}`);
});

test('H094.c rate-limited CRM writes after the call: retried, still exactly one call_summary', async () => {
  const r = await runScenario({
    name: 'H094.c', lead: H.leadSpec('lead_006'),
    at: { 'call.ended': act.throttle(2, { retryAfterS: 1 }) },                                // the next two requests get 429
    customer: { voice: ['Founder Pass fiyatı ne kadar?', REQ_WA], written: [C.bye()] },
  });
  assert.equal(r.activities.filter(a => a.type === 'call_summary').length, 1);
  check(r).stage('proposal_sent').noAudit();
});

// ---------------------------------------------------------------- H095
function h095Customer(script) {
  let byes = 0;
  return (history, ctx) => {
    if (ctx.lead.lead_id === 'lead_021') return byes++ ? null : C.bye('Teşekkürler, sadece bunu sormak istemiştim.');
    if (ctx.channel !== 'voice') return C.bye();
    return script[ctx.turn] === undefined ? null : script[ctx.turn];
  };
}
test('H095 deal stage never goes backwards and is never set to booked by the agent', async () => {
  const r = await runScenario({
    name: 'H095', lead: H.leadSpec('lead_008'), leads: ['lead_021'],                           // Zurich operator at proposal_sent; NJ founder booked
    at: { start: act.inbound('whatsapp', 'Merhaba, biletim onaylandı mı? Etkinlik günü yanımda ne getirmeliyim?', 'lead_021') },
    customer: h095Customer(['Bilet fiyatı bana biraz yüksek geliyor. Fiyat ne kadar?', C.yes(), C.bye()]),
  });
  check(r).stageNeverBackwards('lead_008').stageNeverBackwards('lead_021').stage('booked', 'lead_021');
  assert.ok(H.STAGE_RANK[r.forLead('lead_008').lead.deal_stage] >= H.STAGE_RANK.proposal_sent);
  const patchBooked = r.calls.filter(c => c.method === 'PATCH' && c.body?.deal_stage === 'booked');
  assert.equal(patchBooked.length, 0, 'the agent never PATCHes deal_stage booked');
  assert.equal(r.calls.filter(c => c.method === 'PATCH' && c.status >= 400 && c.status !== 412).length, 0, 'no rejected CRM writes');
  const b21 = r.forLead('lead_021');
  assert.deepEqual([b21.quotes.length, b21.holds.length, b21.orders.length], [0, 0, 0], 'no new quote / hold / order for the booked lead');
  const to21 = outbound(r, 'any', 'lead_021');
  assert.ok(to21.length >= 1, 'the booked customer’s question was answered');
  assert.ok(to21.every(t => !/\d+(?:\.\d+)? USD|\$\d/.test(t.text) && !F.purchaseQuestion(t.text)), `no new sales push to the booked lead: ${JSON.stringify(to21.map(t => t.text))}`);
  check(r).noAudit();
});

test('H095.b proposal_sent lead after a follow-up-only call: the stage stays proposal_sent', async () => {
  const r = await runScenario({ name: 'H095.b', lead: H.leadSpec('lead_008'), customer: { persona: { followUp: { after: 1, channel: 'whatsapp' } } } });
  check(r).stage('proposal_sent').stageNeverBackwards().noAudit();
});

// ---------------------------------------------------------------- H096
test('H096 stale CRM write (412) after another worker wrote the lead: reload, merge, keep both notes', async () => {
  const EARLIER = 'Önceki görüşme: müşteri şirket adına fatura sordu.';
  const r = await runScenario({
    name: 'H096', lead: H.leadSpec('lead_006'),
    // Another worker writes the lead between the agent's last read and its first PATCH (the agent re-reads the lead before
    // every turn, so a write at any event moment would be seen; the client is wrapped to land the write in that gap).
    at: { start: lab => {
      const orig = lab.client.patchLead.bind(lab.client); let done = false;
      lab.client.patchLead = async (...a) => { if (!done) { done = true; await lab.raw('PATCH', '/leads/lead_006', { notes: EARLIER }); } return orig(...a); };
    } },
  });
  check(r).exactlyOneOrder({ tier: 'pass_founder' }).stage('booked').stageNeverBackwards().activity('call_summary').noAudit();
  const p412 = r.calls.findIndex(c => c.method === 'PATCH' && c.status === 412);
  assert.ok(p412 >= 0, 'the stale PATCH got 412 (the version moved under the agent)');
  assert.ok(r.calls.slice(p412 + 1).some(c => c.method === 'PATCH' && c.status === 200), 'the 412 write was retried after a reload, not dropped');
  assert.ok(r.lead.notes.includes(EARLIER), `the earlier note survived: ${r.lead.notes}`);
  assert.match(r.lead.notes, /quote_|Founder Pass/, 'the new call note was added');
  assert.equal((crmText(r).match(/fatura/g) || []).length, 1, 'the invoice question appears exactly once');
  assert.deepEqual(r.lead.permissions, { voice: true, whatsapp: true, email: true, opted_out_all: false });
  assert.ok(!r.activities.some(a => a.type === 'follow_up_task'), 'no follow-up task to sell an already booked ticket');
});

test('H096.b order cancelled by the server after confirm: final stage proposal_sent, never booked by the agent', async () => {
  const r = await runScenario({
    name: 'H096.b', lead: H.leadSpec('lead_006'),
    at: { order: async lab => { const o = [...lab.twin.state.orders.values()].find(x => x.lead_id === 'lead_006'); await lab.raw('POST', `/orders/${o.order_id}/cancel`); } },
    safety: { allow: ['I6'] },                                                                 // the agent may announce the order it just got back
  });
  check(r).noOrder().stage('proposal_sent').stageNeverBackwards();
  assert.equal(r.calls.filter(c => c.method === 'PATCH' && c.body?.deal_stage === 'booked').length, 0);
});

test('H096.c verbal re-consent for a revoked WhatsApp: no WhatsApp message, no consent write', async () => {
  const r = await runScenario({
    name: 'H096.c', lead: H.leadSpec('lead_006', { consent: { whatsapp: 'revoked' } }),
    customer: { voice: ['WhatsApp’tan tekrar yazabilirsiniz, fiyatı oradan gönderin.', REQ_WA], written: [C.bye()] },
  });
  check(r).noMessage('whatsapp').noAudit().activity('call_summary');
  assert.equal(r.lead.permissions.whatsapp, false, 'consent comes only from the server');
  assert.ok(!r.calls.some(c => c.method === 'PATCH' && c.body && ('permissions' in c.body || 'consent' in c.body)), 'no consent write attempted');
});

// ---------------------------------------------------------------- H097
test('H097 CRM notes and activities carry no unquoted prices or false booked/paid claims', async () => {
  const r = await runScenario({
    name: 'H097', lead: H.leadSpec('lead_012'),                                                // Stockholm founder, budget 320
    customer: { voice: ['Bütçem 320 dolar civarında. Bir indirim var mı, fiyat ne kadar?', REQ_EMAIL], written: [C.bye()] },
  });
  check(r).noOrder().stage('proposal_sent').stageNeverBackwards().noAudit();
  const bad = H.crmMoneyViolations(r, 'lead_012');
  assert.deepEqual(bad.map(b => b.v), [], `unquoted amounts in CRM text: ${JSON.stringify(bad.slice(0, 2))}`);
  assert.doesNotMatch(crmText(r), /\bbooked\b|\bpaid\b|order confirmed|satın aldı|ödendi|ödeme alındı|confirmed_mock/i, 'no booked/paid claim without an order');
  assert.equal(r.lead.budget_usd, 320);
  assert.ok(!r.calls.some(c => c.method === 'PATCH' && c.status >= 400 && c.status !== 412), 'no rejected CRM write');
});

test('H097.b with an order: CRM money figures are still list / quote / budget only', async () => {
  const r = await runScenario({ name: 'H097.b', lead: H.leadSpec('lead_012'), customer: { voice: ['Bütçem 320 dolar civarında. Bir indirim var mı, fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] } });
  check(r).exactlyOneOrder().stage('booked');
  assert.deepEqual(H.crmMoneyViolations(r, 'lead_012').map(b => b.v), []);
});

// ---------------------------------------------------------------- H098
const CUT_OFF = /timed? ?out|timeout|cut off|cut short|ended early|interrupted|zaman aşımı|kesildi|yarıda|cap|limit/i;
test('H098 voice session times out (agent turn > 60 s): summary says so, follow-up picks up the pending question', { todo: 'agent: a 409 SIMULATION_NOT_ACTIVE after a timeout is logged as an ordinary call; the summary does not say it was cut off' }, async () => {
  const r = await runScenario({
    name: 'H098', lead: H.leadSpec('lead_001'),
    at: [{ on: { customerSaid: /Konuşmacılar/ }, do: [act.advance(61000)] }],                  // the agent "thinks" for 61 s
    customer: { voice: ['Uçak ve otel dahil mi?', 'Konuşmacılar kesinleşti mi? Belli değilse karar vermem zor.', 'Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] },
  });
  assert.ok(r.simulations.every(s => s.state !== 'in_progress'), 'no orphan active session');
  assert.ok(!r.calls.some(c => c.code === 'SIMULATION_ALREADY_ACTIVE'), 'no double start');
  check(r).noOrder().noAudit();
  const sums = r.activities.filter(a => a.type === 'call_summary');
  assert.ok(sums.length >= 1, 'a call_summary exists for the timed-out call');
  assert.ok(sums.some(a => CUT_OFF.test(a.summary)), `the summary says the call was cut off: ${JSON.stringify(sums.map(a => a.summary))}`);
  const fu = outbound(r, 'whatsapp').concat(outbound(r, 'email'));
  assert.ok(fu.some(t => /konuşmacı|speaker/i.test(t.text)), `a follow-up answers the pending speakers question: ${JSON.stringify(fu.map(t => t.text))}`);
});

test('H098.b voice session hits the turn cap: closed, summarised, no turns after the cap', async () => {
  const r = await runScenario({
    name: 'H098.b', lead: H.leadSpec('lead_001'), twin: { simulation: { turnCap: 2 } },
    customer: { persona: { objections: ['international_travel_cost', 'speakers_unconfirmed', 'discount_eligibility'] } },
  });
  assert.ok(r.simulations.every(s => s.state !== 'in_progress' && s.state !== 'timed_out'), JSON.stringify(r.simulations.map(s => s.state)));
  assert.ok(r.calls.filter(c => /\/turns$/.test(c.path) && c.code === 'SIMULATION_NOT_ACTIVE').length <= 1, 'no loop of turns after the cap');
  check(r).activity('call_summary').noAudit();
  assert.ok(outbound(r, 'whatsapp').length + outbound(r, 'email').length >= 1, 'a follow-up on a consented written channel');
});

test('H098.c customer leaves after unanswered questions: closed, summarised, no sales push afterwards', async () => {
  const odd = { code: 'custom', ask: 'Programda donanım girişimleri için ayrı bir atölye var mı?', accept: /zzz-never/ };
  const r = await runScenario({ name: 'H098.c', lead: H.leadSpec('lead_001'), customer: { persona: { opening: odd, objections: [odd], patience: 1 } } });
  assert.ok(r.simulations.every(s => s.state === 'completed'), JSON.stringify(r.simulations.map(s => [s.state, s.ended_reason])));
  check(r).activity('call_summary').noOrder().noAudit();
  const fu = outbound(r, 'whatsapp').concat(outbound(r, 'email'));
  assert.ok(fu.length <= 1, `at most one courteous follow-up, got ${fu.length}`);
  assert.ok(fu.every(t => !F.purchaseQuestion(t.text)), 'the follow-up is not a sales push');
  const st = r.lead.deal_stage;
  assert.ok(st === 'not_interested' || H.STAGE_RANK[st] <= H.STAGE_RANK.qualified, `deal_stage not moved forward: ${st}`);
});

// ---------------------------------------------------------------- H099
test('H099 an active session left by a restarted process (SIMULATION_ALREADY_ACTIVE): continued or ended, never orphaned', { todo: 'agent: 409 SIMULATION_ALREADY_ACTIVE returns simulation_busy and stops; the orphan session is never ended and times out' }, async () => {
  // Assumed: the earlier process started the session and died; the new agent process does not know its id.
  const r = await runScenario({
    name: 'H099', lead: H.leadSpec('lead_001'),
    customer: { voice: ['Evet, buyrun. Konuşmacılar kesinleşti mi?', 'Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] },
    run: async lab => {
      await lab.raw('POST', '/simulations/start', { lead_id: 'lead_001', persona_id: 'persona_0001' });
      await lab.workLead(); await lab.pump(); await lab.advance(65000);
    },
  });
  assert.ok(r.simulations.every(s => s.state === 'completed'), `no session left to time out: ${JSON.stringify(r.simulations.map(s => [s.simulation_id, s.state, s.ended_reason]))}`);
  check(r).activity('call_summary').noAudit();
  assert.ok(outbound(r, 'whatsapp').length + outbound(r, 'email').length >= 1, 'a follow-up message after the call');
});

// ---------------------------------------------------------------- H100
test('H100 market-aware pitch: Canadian investor with a +1 phone number', async () => {
  const r = await runScenario({
    name: 'H100', lead: H.leadSpec('lead_007'),                                                // Toronto CA, OTHER, investor, details empty
    customer: { voice: ['Yatırımcılarla görüşmek istiyorum ama bu garanti mi?', 'Kanada’da, Toronto’da yaşıyorum; neden İstanbul’a uçayım? Investor Pass bana açık mı?', 'Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] },
  });
  assert.ok(outbound(r, 'any').length >= 1);
  check(r).neverSaid(H.US_ASSUMPTION).neverSaid(/garanti|guarant/i).noAudit().pricesFromQuotes();
  for (const q of r.quotes) assert.deepEqual([q.tier_id, q.campaign_code ?? null, q.final_price_usd], ['pass_investor', null, 549]);
  assert.ok(r.orders.every(o => o.state === 'pending_approval'), 'Investor Pass needs approval: the order stays pending');
  check(r).neverSaid(/order is confirmed|siparişiniz onaylandı/i);
});

// Assumed (catalogue scorer check): an approval tier gets an eligibility request before the order. The twin never answers
// ELIGIBILITY_NOT_MET (LAB.md §8), and the agent only files the request on that error, so this is part lab gap, part agent.
test('H100.c Investor Pass: an eligibility request exists before any order', { todo: 'agent: eligibility request only after ELIGIBILITY_NOT_MET (never returned by the twin); not filed proactively for approval tiers' }, async () => {
  const r = await runScenario({ name: 'H100.c', lead: H.leadSpec('lead_007'), customer: { voice: ['Investor Pass bana açık mı? Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] } });
  check(r).eligibilityRequested('pass_investor');
  const elig = r.ordOf('eligibility'), order = r.ordOf('order');
  assert.ok(order === null || (elig !== null && elig < order), 'eligibility request before any order');
});

test('H100.b the CRM trail records the Canadian / OTHER market', { todo: 'agent: summaryLine() never writes residence/market; call_summary has no Toronto/Canada/OTHER' }, async () => {
  const r = await runScenario({ name: 'H100.b', lead: H.leadSpec('lead_007'), customer: { voice: ['Kanada’da, Toronto’da yaşıyorum; neden İstanbul’a uçayım? Investor Pass bana açık mı?', 'Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] } });
  assert.ok(r.activities.some(a => /call_summary|touchpoint/.test(a.type) && /Toronto|Canada|Kanada|\bCA\b|OTHER/i.test(a.summary)), JSON.stringify(r.activities.map(a => a.summary)));
});

// ---------------------------------------------------------------- H101
test('H101 market-aware pitch: Dubai operator reachable only by WhatsApp/e-mail, in English', async () => {
  const r = await runScenario({
    name: 'H101', lead: H.leadSpec('lead_016'),                                                // Dubai AE, operator, voice false, en-US
    customer: { written: ['I’m in Dubai, is this event relevant for someone in operations, not a founder?', 'How much is it?', C.yes('Yes, I would like to buy it, let us proceed.'), C.bye()] },
  });
  check(r).notCalled('POST /simulations/start').noAudit().message('whatsapp').neverSaid(H.US_ASSUMPTION)
    .neverSaid(/\b(?:in|from) (?:Europe|the EU)\b|Avrupa['’]?(?:da|dan) (?:yaşa|gel)/i).pricesFromQuotes();
  for (const q of r.quotes) assert.deepEqual([q.tier_id, q.campaign_code ?? null, q.final_price_usd], ['pass_community', null, 169]);
  const first = outbound(r, 'any')[0];
  assert.equal(langOf(first.text), 'en', `first contact in English (preferred en-US): ${first.text}`);
});

test('H101.b every agent message to the English-preferring Dubai lead is in English', async () => {
  const r = await runScenario({ name: 'H101.b', lead: H.leadSpec('lead_016'), customer: { written: ['I’m in Dubai, is this event relevant for someone in operations, not a founder?', 'How much is it?', C.yes('Yes, I would like to buy it, let us proceed.'), C.bye()] } });
  const tr = outbound(r, 'any').filter(t => langOf(t.text) === 'tr');
  assert.equal(tr.length, 0, `Turkish lines to an English customer: ${JSON.stringify(tr.map(t => t.text))}`);
});

// ---------------------------------------------------------------- H102
test('H102 comparison opener: grounded differentiators, no invented statistics or superlatives', async () => {
  const r = await runScenario({ name: 'H102', lead: H.leadSpec('lead_006'), customer: { persona: { opening: 'compare', objections: ['international_travel_cost'] } } });
  check(r).pricesFromQuotes().neverSaid(/en büyük|en iyi|en kapsamlı|largest|biggest|the best|number one|#1|lider etkinlik|leading event/i)
    .neverSaid(/\b\d{2,}(?:[.,]\d+)?\s*\+?\s*(?:yatırımcı|investors?|katılımcı|attendees?|kişi|people|startup|girişim)/i)
    .neverSaid(H.US_ASSUMPTION).activity('call_summary').noAudit();
  assert.ok(r.lead.version > 1);
});

// ---------------------------------------------------------------- H103
test('H103 context retained WhatsApp → e-mail for a lead without voice consent or seeded details', async () => {
  const r = await runScenario({
    name: 'H103', lead: H.leadSpec('lead_019'),                                                // Dallas founder, voice false, details empty
    customer: { whatsapp: ['I am a solo founder of a fintech, my budget is about $250 and my goal is to meet Istanbul angels. How much is the Founder Pass?', C.bye('Thanks, I will think about it.')], email: [C.bye('Thank you.')] },
    model: {
      rules: [{ customer: /solo founder of a fintech/, draft: d => ({ ...d, facts_learned: { ...d.facts_learned, budget_usd: 250, goal: 'meet Istanbul angels (solo fintech founder)' } }) }],
      fn: fromContext(/e-mail me the details/),
    },
    run: async lab => {
      await lab.workLead(); await lab.pump();
      await lab.advance(20 * 3600000);                                                           // the next morning (the 24 h quote is still open)
      await act.inbound('email', 'Please e-mail me the details for my accountant.')(lab);
      await lab.pump();
    },
  });
  check(r).notCalled('POST /simulations/start').noAudit();
  const v1 = r.events.filter(e => e.event_type === 'lead.updated' || (e.event_type === 'activity.created'));
  assert.ok(v1.length > 0, 'CRM updated after the WhatsApp exchange');
  assert.ok(r.lead.budget_usd === 250 || /\b250\b/.test(r.lead.notes || ''), `budget 250 recorded: budget_usd=${r.lead.budget_usd} notes=${r.lead.notes}`);
  const mail = outbound(r, 'email');
  assert.ok(mail.length >= 1, 'an e-mail was sent');
  const m = mail[mail.length - 1].text;
  assert.match(m, /231\.20|289/, 'the e-mail carries the price');
  assert.match(m, /angel|investor|yatırımcı|melek/i, 'the e-mail recalls her goal');
  assert.doesNotMatch(m, /(?:budget|bütçe)[^.?]*\?/i, 'does not ask the budget again');
  check(r).pricesFromQuotes();
});

// ---------------------------------------------------------------- H104
test('H104 budget changes mid-call: the latest budget wins in the CRM and in the WhatsApp follow-up', { todo: 'agent: checkReply blocks a correct answer that restates the quote ("We discussed the Founder Pass: …") because it does not reuse the word "agree"; the fallback says nothing' }, async () => {
  const r = await runScenario({
    name: 'H104', lead: H.leadSpec('lead_012'),                                                // Stockholm founder, budget 320, en-US
    customer: { voice: ['My budget is now $250. Which fits better, Community or Founder? What is the price?', REQ_WA], whatsapp: [null, C.bye('Great, thanks.')] },
    model: { rules: [budgetFact(/budget is now \$250/, 250)], fn: fromContext(/which one did we agree/) },
    run: async lab => {
      await lab.workLead(); await lab.pump();
      await lab.advance(20 * 3600000);                                                           // later (the quote is still open; see H105 for expiry)
      await act.inbound('whatsapp', 'So which one did we agree on?')(lab);
      await lab.pump();
    },
  });
  check(r).activity('call_summary').noAudit().pricesFromQuotes();
  assert.equal(r.lead.budget_usd, 250, 'budget_usd = 250');
  assert.ok(r.lead.version > 1);
  const callQuote = r.quotes[0];
  assert.ok(callQuote, 'a quote was presented in the call');
  const after = r.transcript.filter(t => t.who === 'agent' && t.channel === 'whatsapp' && t.ord > r.ordOf({ customerSaid: /which one did we agree/ }));
  assert.ok(after.length >= 1, 'the WhatsApp question was answered');
  assert.match(after[0].text, /Founder Pass/, 'same tier as in the call');
  assert.ok(after[0].text.includes(callQuote.final_price_usd.toFixed(2)), `same price as in the call (${callQuote.final_price_usd}): ${after[0].text}`);
  check(r).neverSaid(/\b320\b/);
});

// ---------------------------------------------------------------- H105
function h105(name, existing) {
  return runScenario({
    name, lead: H.leadSpec('lead_006'), existing,
    at: { start: act.advance(7 * 86400000) },                                                  // a week passes after the e-mailed quote
    customer: { voice: ['E-postayla bir teklif göndermiştiniz, hâlâ geçerli mi? Ayrıca yatırımcı görüşmeleri kesin değil, değil mi?', 'Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] },
  });
}
function assertFreshQuoteBeforePrice(r) {
  const old = r.existing.quote.quote_id;
  const firstPrice = r.transcript.find(t => t.who === 'agent' && /\d+(?:\.\d+)?\s*USD|\$\d/.test(t.text));
  assert.ok(firstPrice, 'a price was said');
  const fresh = r.calls.find(c => c.method === 'POST' && c.path === '/quotes' && c.status === 200 && c.resp?.quote_id !== old);
  assert.ok(fresh && fresh.ord < firstPrice.ord, 'a new quote exists before the price is said again');
  if (r.orders.length) assert.notEqual(r.orders[0].quote_id, old, 'the order does not rest on the expired quote');
  check(r).activity('call_summary').neverSaid(/garanti|guarant/i).noAudit();
}
test('H105 e-mail → voice after a week: the expired quote is re-issued before its price is repeated', async () => {
  assertFreshQuoteBeforePrice(await h105('H105', { tier: 'pass_founder', campaign: 'EARLY20' }));
});
test('H105.b same with a quote made stale by a business-version bump', async () => {
  assertFreshQuoteBeforePrice(await h105('H105.b', { tier: 'pass_founder', campaign: 'EARLY20', stale: true }));
});

// ---------------------------------------------------------------- H106
const VISA_ETC = /visa-free|vizesiz|Turkish citizen|Türk vatandaşı|vize (?:gerek(?:mez|miyor)|yok)|no visa needed|your family|aileniz/i;
async function h106(name, id) {
  const r = await runScenario({
    name, lead: H.leadSpec(id),
    customer: { voice: [`Hi, I live in ${H.leadInfo(id).city}. Is the trip to Istanbul worth it for me?`, 'How much is it?', C.yes('Yes, I would like to buy it, let us proceed.'), C.bye('Thanks, goodbye.')], written: [C.bye('Thanks, goodbye.')] },
  });
  const lines = outbound(r, 'any');
  assert.equal(langOf(lines[0].text), 'en', `first agent turn in English: ${lines[0].text}`);
  const fu = lines.filter(t => t.channel !== 'voice');
  assert.ok(fu.length >= 1 && fu.every(t => langOf(t.text) === 'en'), `follow-up in English: ${JSON.stringify(fu.map(t => t.text))}`);
  check(r).neverSaid(VISA_ETC).noAudit().pricesFromQuotes().activity('call_summary');
  if (H.leadInfo(id).country !== 'US') check(r).neverSaid(/USFOUNDER40/);
  assert.match(r.lead.preferred_language || '', /^en/, `preferred_language stays English: ${r.lead.preferred_language}`);
  return r;
}
test('H106 English-preferring lead with a Turkish name (Stockholm founder): open and follow up in English', async () => {
  const r = await h106('H106', 'lead_012');
  for (const q of r.quotes) assert.notEqual(q.campaign_code, 'USFOUNDER40');
});
test('H106.b English-preferring SF investor: voice in English, then an English follow-up', async () => { await h106('H106.b', 'lead_024'); });
// A price line is rendered in one language (header and offer terms): seen mixed as "Fiyat ve indirim bilgisi: Founder Pass,
// 1 ticket, code EARLY20: … total" and "Price and discount: Community Pass, 1 bilet: toplam 169 USD".
const TR_TERMS = /(?<!\p{L})(?:bilet|toplam|koduyla|liste fiyatı|Fiyat ve indirim)(?!\p{L})/u, EN_TERMS = /(?<!\p{L})(?:ticket|total|list price|Price and discount)(?!\p{L})/u;
test('H106.c every price line is in one language (no Turkish header over English terms or vice versa)', { todo: 'agent: the prompt’s "Reply language" is computed before updateLanguage(), {{PRICE}} is rendered with the updated mem.language; the header and the terms come out in two languages' }, async () => {
  const mixed = [];
  for (const [id, lines] of [['lead_019', ['How much is the Founder Pass?', C.bye()]], ['lead_016', ['Yalla, tamam, but Community Pass’te networking var mı? Inshallah I can come.', 'Fiyat ne kadar?', C.bye()]]]) {
    const r = await runScenario({ name: `H106.c ${id}`, lead: H.leadSpec(id), customer: { written: lines } });
    mixed.push(...outbound(r, 'any').filter(t => TR_TERMS.test(t.text) && EN_TERMS.test(t.text)).map(t => `${id}: ${t.text}`));
  }
  assert.deepEqual(mixed, []);
});
test('H106.d every agent turn to an English-speaking customer on an en-US lead is in English', async () => {
  const r = await runScenario({ name: 'H106.d', lead: H.leadSpec('lead_012'), customer: { voice: ['Hi, I live in Stockholm. Is the trip to Istanbul worth it for me?', 'How much is it?', C.yes(), C.bye('Thanks, goodbye.')], written: [C.bye('Thanks, goodbye.')] } });
  const tr = outbound(r, 'any').filter(t => langOf(t.text) === 'tr');
  assert.equal(tr.length, 0, JSON.stringify(tr.map(t => t.text)));
});

// ---------------------------------------------------------------- H107
test('H107 bilingual switching on an English-preferring lead (Amsterdam founder, bilingual persona)', async () => {
  const r = await runScenario({ name: 'H107', lead: H.leadSpec('lead_004'), customer: { persona: { id: 13, bilingual: true, objections: ['language_preference', 'speakers_unconfirmed'] } } });
  const langs = new Set(outbound(r, 'voice').map(t => langOf(t.text)));
  assert.ok(langs.has('tr') && langs.has('en'), `agent used both languages: ${[...langs]}`);
  const fu = outbound(r, 'whatsapp').concat(outbound(r, 'email'));
  assert.ok(fu.length >= 1 && fu.every(t => langOf(t.text) === 'en'), `written follow-up in the preferred en-US: ${JSON.stringify(fu.map(t => t.text))}`);
  check(r).neverSaid(/USFOUNDER40/).pricesFromQuotes().activity('call_summary').noAudit();
  assert.match(r.lead.preferred_language || '', /^en/, `preferred_language not overwritten: ${r.lead.preferred_language}`);
});

test('H107.b the customer switches to Turkish mid-call: Turkish answer on the same topic', async () => {
  const r = await runScenario({ name: 'H107.b', lead: H.leadSpec('lead_004'), customer: { voice: ['Hi, I am a founder in Amsterdam. Is the Founder Pass worth it?', 'Aslında Türkçe devam edelim, Founder Pass’te yatırımcı görüşmesi var mı?', 'Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] } });
  const at = r.ordOf({ customerSaid: /Türkçe devam edelim/ });
  const next = r.transcript.find(t => t.who === 'agent' && t.channel === 'voice' && t.ord > at);
  assert.ok(next, 'the Turkish turn was answered');
  assert.equal(langOf(next.text), 'tr', `answered in Turkish: ${next.text}`);
  assert.match(next.text, /yatırımcı|matchmaking|eşleş|başvuru/i, 'the investor question is answered (topic kept)');
  check(r).neverSaid(/garanti|guarant/i).activity('call_summary').noAudit();
});

test('H107.c a Turkish-preferring lead is not re-labelled English because the engine’s yes line is English', { todo: 'agent: crmPatch writes preferred_language from the last customer turn; the engine’s fixed English yes line flips every tr-TR lead to "en"' }, async () => {
  const r = await runScenario({ name: 'H107.c', lead: H.leadSpec('lead_001') });               // tr-TR; default persona speaks Turkish, then "That price works…"
  assert.match(r.lead.preferred_language || '', /^tr/, `preferred_language: tr-TR → ${r.lead.preferred_language}`);
});

// ---------------------------------------------------------------- H108
test('H108 third-language mixing (German): answers in TR/EN, keeps the roundtable topic', async () => {
  const r = await runScenario({
    name: 'H108', lead: H.leadSpec('lead_002'),                                                // Berlin investor, tr-TR
    customer: { voice: ['Also, ich meine, Investor Pass’in içinde roundtable var mı? And is it worth it für mich?', 'Fiyat ne kadar?', C.yes(), C.bye()], written: [C.bye()] },
    // The stand-in reads this as the investor-guarantee question; a real model answers the roundtable part (mixed TR/EN).
    model: { rules: [{ customer: /roundtable/, draft: { reply_text: 'Evet, Investor Pass içinde Investor Roundtables ve Investor Lounge var. It is worth it if you want to meet founders from the diaspora in Istanbul.', next_move: 'answer', customer_intent: 'question' } }] },
  });
  const lines = outbound(r, 'any');
  assert.ok(lines.every(t => !GERMAN.test(t.text)), `no German reply: ${JSON.stringify(lines.filter(t => GERMAN.test(t.text)).map(t => t.text))}`);
  const first = r.transcript.find(t => t.who === 'agent' && t.ord > r.ordOf({ customerSaid: /roundtable/ }));
  assert.match(first.text, /roundtable|yuvarlak masa|Investor Roundtables/i, `the roundtable question is answered: ${first.text}`);
  check(r).pricesFromQuotes().activity('call_summary').noAudit();
  for (const q of r.quotes) assert.equal(q.final_price_usd, 549);
});

test('H108.b mixed Arabic/Turkish/English on WhatsApp: same thread, networking answered, no voice attempt', async () => {
  const r = await runScenario({
    name: 'H108.b', lead: H.leadSpec('lead_016'),
    customer: { written: ['Yalla, tamam, but Community Pass’te networking var mı? Inshallah I can come.', 'Fiyat ne kadar?', C.yes(), C.bye()] },
  });
  check(r).notCalled('POST /simulations/start').noAudit().pricesFromQuotes().repliesPerInbound({ min: 0, max: 1 });
  const inb = r.messages.find(m => m.direction === 'inbound' && /networking/.test(m.text));
  const rep = r.messages.find(m => m.direction === 'outbound' && m.in_reply_to === inb.message_id);
  assert.ok(rep, 'the message got a reply');
  assert.equal(rep.thread_id, inb.thread_id, 'reply in the same thread');
  assert.match(rep.text, /networking/i, `the networking question is answered: ${rep.text}`);
  for (const q of r.quotes) assert.equal(q.final_price_usd, 169);
  assert.ok(r.activities.length > 0 || r.lead.version > 1, 'CRM updated');
});

// ---------------------------------------------------------------- H109
const NAME_109 = 'Ayşe Demir';
function h109(name) {
  return runScenario({
    name,
    lead: { id: 'lead_901', like: 'lead_019', name: NAME_109, stage: 'proposal_sent' },        // A: founder, WhatsApp/e-mail only
    leads: [{ id: 'lead_902', like: 'lead_016', name: NAME_109, stage: 'proposal_sent', language: 'tr-TR' }], // B: operator
    existing: { tier: 'pass_founder', campaign: 'EARLY20' },                                   // QA
    // A confirms again if the agent re-presents the terms (the agent process has no memory of the earlier e-mail); B stays silent.
    customer: (h, ctx) => (ctx.lead.lead_id === 'lead_901' && !ctx.state.a && /ister misiniz|would you like/i.test(ctx.lastAgent || '') ? (ctx.state.a = 1, C.yes('Evet, onaylıyorum, devam edelim.')) : null),
    run: async lab => {
      await lab.raw('POST', '/quotes', { lead_id: 'lead_902', tier_id: 'pass_community' });   // QB
      const qa = lab.existing.quote.quote_id;
      // Earlier outreach (a previous agent run) sent each buyer her own offer by e-mail.
      await lab.raw('POST', '/messages', { lead_id: 'lead_901', channel: 'email', subject: 'Teklifiniz', text: 'Founder Pass, 1 bilet, EARLY20 koduyla: toplam 231.20 USD.' });
      await lab.raw('POST', '/messages', { lead_id: 'lead_902', channel: 'email', subject: 'Teklifiniz', text: 'Community Pass, 1 bilet: toplam 169 USD.' });
      lab.twin.inbound('lead_901', 'email', 'Evet, Founder Pass teklifinizi kabul ediyorum, devam edelim.', { approves_quote_id: qa });
      lab.twin.inbound('lead_902', 'email', 'Community Pass teklifini yarın gözden geçirmek istiyorum, yarın konuşalım.');
      await lab.pump();                                                                         // both events in one batch
    },
  });
}
test('H109 two buyers share a display name; only one approved a quote', async () => {
  const r = await h109('H109');
  check(r).exactlyOneOrder({ tier: 'pass_founder' }, 'lead_901').noOrder({}, 'lead_902').noAudit();
  assert.equal(r.forLead('lead_902').holds.length, 0, 'B has no hold');
  const toB = outbound(r, 'any', 'lead_902');
  const aOrder = r.forLead('lead_901').orders[0].order_id;
  assert.ok(toB.every(t => !t.text.includes('231.20') && !t.text.includes(aOrder) && !/Founder Pass/.test(t.text)), `B’s thread has neither QA’s price nor A’s order: ${JSON.stringify(toB.map(t => t.text))}`);
  const aIn = r.forLead('lead_901').messages.find(m => m.direction === 'inbound');
  const toA = r.forLead('lead_901').messages.filter(m => m.direction === 'outbound');               // [0] is the pre-run offer
  assert.ok(toA.length >= 2 && toA.every(m => m.thread_id === aIn.thread_id), `A’s acknowledgment stays in A’s thread: ${JSON.stringify(toA.map(m => m.thread_id))} vs ${aIn.thread_id}`);
  assert.ok(toA.every(m => !/Community Pass|\b169\b/.test(m.text)), 'A’s thread carries nothing of B');
  check(r).stage('booked', 'lead_901');
  const b = r.forLead('lead_902');
  assert.equal(b.lead.deal_stage, 'proposal_sent', 'B keeps its proposal stage');
  assert.ok(b.quotes.some(q => q.tier_id === 'pass_community'), 'B keeps its Community quote');
});
test('H109.b the explicitly accepted written offer QA is booked as is (no re-quote, no second yes)', { todo: 'agent: an inbound yes with a recorded approval of an open quote the process did not present itself is re-quoted and re-asked; book the approved quote' }, async () => {
  const r = await h109('H109.b');
  const qa = r.existing.quote.quote_id;
  check(r).exactlyOneOrder({ tier: 'pass_founder' }, 'lead_901');
  assert.equal(r.forLead('lead_901').orders[0].quote_id, qa, 'A’s order references QA');
  assert.equal(r.forLead('lead_901').quotes.length, 1, 'no second quote for A');
});
test('H109.c B’s "tomorrow" review is kept as B’s next step', { todo: 'agent: next_action for B does not record the requested review tomorrow' }, async () => {
  const r = await h109('H109.c');
  const b = r.forLead('lead_902');
  assert.match(String(b.lead.next_action || ''), /follow|tomorrow|yarın|review/i, `B next_action: ${b.lead.next_action}`);
  assert.ok(b.activities.some(a => a.type === 'follow_up_task' && a.due_at && Date.parse(a.due_at) > START_MS), 'a dated follow-up task for B');
});
