# Minion — the decision core (contract for builders)

One question: **when does the agent spend its single purchase ask, and what does it do until then?**
Per customer turn: `signals → belief (readiness) → foresight → decide → trace`. The existing deterministic guards
("the Shield": consent from the server, prices only from quotes, one order, per-sentence text checks) stay in
`src/gc/agent.js`, `guard.js`, `booking.js`, `channels.js` and cannot be overridden by anything in this folder.

Rules for every file here: CommonJS, no npm dependencies, no network (except `decisions.js`), deterministic for a given
`(weights, twin model, seed)`, unit tests in `test/minion-*.test.js`, fast and offline.
Vocabulary shared with the demo UI (`mockup/CONTRACT.md`, owned by the design session): **readiness**, **foresight**,
**arena**. Never write "trained" or "fine-tuned": the LLM's weights never change. What learns: the evidence weights,
the customer model and the lessons list. Simulations are labelled "simulated on local twin".

In the sandbox the customer accepts when a quote is open and the agent states the price with a currency token, so
**"the ask" = presenting the terms** (move `ask_to_buy`, or `quote` when it states the price). A yes then goes straight
to booking (the Shield's early exit), never to a second "shall I book?".

## 1. Features — one flat numeric object per decision point

```
signals read from the customer's LAST line, each 0..1 (final list: SIGNALS in signals.js, documented in SIGNALS.md):
  s_asks_price s_asks_discount s_states_budget s_asks_how_to_buy s_asks_logistics
  s_objection_travel s_objection_value s_objection_time s_objection_trust s_objection_other
  s_yes_unconditional s_yes_conditional s_defers s_wants_channel s_ack s_no s_stop   (s_no, s_stop: kind "safety")
conversation state, filled by the agent:
  n_turn turns_left n_misses n_objections_raised n_objections_answered
  quote_open terms_presented asked budget_known budget_ge_price(0 | 0.5 unknown | 1)
context one-hots:
  ch_voice ch_whatsapp ch_email seg_founder seg_investor seg_student seg_operator
```
Code outside `signals.js` treats feature names as data (iterate keys; never hard-code the signal list).

## 2. Corpus — JSONL, one line per decision point (`.runs/minion/corpus/*.jsonl`)

```
{"v":1,"source":"log|explore|arena|live","conv_id","persona_id","lead_id","seed","turn",
 "features":{…},"legal_moves":["answer","quote",…],"move":"answer",
 "customer_next":"yes|yes_if|question|objection|later|ack|no|stop|silent|bye",
 "asked_now":false,"yes_now":false,
 "outcome":"ordered|pending_approval|follow_up|opted_out|not_interested|error",
 "split_key":"<persona family; the train/hold-out split is by this key, never by row>"}
```
`yes_now` = the customer's very next line is an unconditional yes to an ask made at this decision point. It is the only
label the readiness model is fitted on. Rows where no ask was made carry no readiness label. Features are frozen
before the decision: nothing from the reply, the order or later turns may leak into them.

## 3. Modules

| File | API | Owner |
|---|---|---|
| `signals.js` | `SIGNALS` `[{name, kind:'evidence'|'safety', question, describe}]`; `readSignalsSync(text, ctx) → {name: 0..1}` (rules only); `readSignals(text, ctx, {decisions}) → Promise<{…}>` (Decisions API, falls back to rules on error or timeout; safety signals = max of both sources) | A |
| `decisions.js` | `createDecisions({apiKey, budgetUsd, timeoutMs}) → {ask(text, questions[]) → Promise<number[]>, stats()}` | A |
| `corpus.js` | builders: from logs, from exploration runs; `splitByKey(rows, holdoutShare, seed)` | B |
| `fit.js` | `fit(rows, {l2, seed}) → weights`; CLI `--corpus <glob> --out weights.json --report docs/evidence/minion-calibration.md` | B |
| `belief.js` | `loadWeights(path?)`; `readiness(weights, features) → {p, logit, contrib:[{feature, value, weight, delta}]}`; `createBelief(weights) → {update(features, meta) → {p, prev, contrib}, state()}` | B |
| `twin-model.js` | state = stage, misses, quote_open, terms_presented, asked, and the budget state (a = total above the stated budget, w = within it, keyed only when the budget is known from `budget_known` and `budget_ge_price`; customer engine of 29.11); cells of a twin fitted before back off to the key without the budget; `fitTwin(rows) → twin`; `loadTwin(path?)`; `step(twin, state, move, rng) → {customer_next, state}`; `hypotheses(twin, history) → [{id, label, weight}]` | C |
| `foresight.js` | `foresee({weights, twin, features, legalMoves, priceUsd, n, depth, seed}) → {threshold, candidates:[{id, move, score, outcomes:{buy,think,leave,opt_out,violation}, personas:[…]}], chosen, n_futures, n_messages, ms}` | C |
| `trace.js` | `writeTurn(dir, record)` → `.runs/foresight/<run_id>.jsonl`, the design session's format, `v:1`; `validateTurn`, `validateOutcome` | C |
| `runtime.js` | `createMinionRuntime({mode, root, env, budgetUsd}) → {decider, decisions, handoffs, agentOptions(), stats(), since(mark), summary(), close()}`: one decider per process for serve.js / dev-cycle.js / run.js | H |
| `handoffs.js` | `createHandoffs({dir}) → {onStep(rec, info), note(kind, info), flushAll(), stats()}` → `.runs/foresight/handoffs-<run_id>.jsonl`; `validateHandoff` | H |
| `points.js` | `createPointRecorder(decider) → {decider, rowsFor(r, meta)}`: decision points of real agent conversations → corpus rows (arena) | H |
| `decider.js` | `createDecider({weights, twin, mode:'shadow'|'control', traceDir, decisions, seed}) → {decide(ctx) → Promise<{move, why, readiness, foresight}>}`. When the customer's line closed the conversation (a goodbye, a "no", "no further questions", nothing asked; `closedByCustomer`), Minion keeps the legacy move: no future is left to weigh (live 29.11: 8 goodbyes where Minion wanted one more answer; `5a48e82`) | C |
| `weights.json`, `twin.json` | versioned artefacts: `{version, fitted_at, trained_on:{rows, asks, families}, metrics:{…}}` | B, C |

`weights` = `{version, intercept, weights:{feature: w}, trained_on, metrics:{brier_holdout, brier_baseline, auc, reliability:[{lo,hi,n,mean_p,rate}]}}`.
The baseline every report compares against: a model that knows only the stage (`quote_open`, `terms_presented`, `n_turn`).

## 4. The decision rule (foresight.js)

Default rule of `createDecider`: `foresight` (below). Alternative, selectable with `opts.rule` / `GC_MINION_RULE`: `value_table` (the off-policy table of the exploration corpus, `value-table.json`). Chosen on held-out seeds, see docs/evidence/minion-policy-comparison.md. Every move that is an ask in the current state (with no open quote, `quote` and `ask_to_buy` are the same action, H5) forms ONE ask candidate; the rule compares asking now with the best genuinely waiting move.

`value(ask now) = p·R − (1−p)·B`, where `p` = readiness, `R` = quote total, `B` = what burning the single ask costs
(the value the conversation would still have had: estimated from the twin).
`value(wait with move m)` = Monte-Carlo estimate on the twin over `n` futures of depth ≤ `depth`: the customer's reply to
`m`, the belief after it, and the best continuation, minus the chance the customer leaves or opts out first.
Ask iff `value(ask now) ≥ max_m value(wait with m)`. `threshold` = the readiness at which the two are equal; it falls as
`turns_left` falls (finite horizon). Among waiting moves the one with the highest value wins, which in practice is the
one whose answer is expected to move readiness most (expected information gain). Only moves in `legalMoves` exist.

## 5. Agent hook (`src/gc/agent.js`, owner H)

`createAgent({…, options: {decider, deciderMode, handoffs}})`. At the single move-selection point the agent builds
`ctx = {runId, leadId, leadName, channel, turn, turnsLeft, customerText, customerTextEn, msgId, intent, legacyMove,
legalMoves, features (state and context parts), quote: {quote_id, total_usd} | null, lang}` and calls
`await decider.decide(ctx)`. `customerTextEn` is the optional `customer_text_en` of the seller model's turn schema (the
customer's line in English, returned in the same call; null without a model text). On every customer line, also one that
ends the conversation before a decision point (stop, no, a yes that books, the last line of a call), the agent calls
`decider.observe({runId, leadId, channel, lang}, {msgId, customerText})`, which writes the outcome line with `hit`.
The decider keeps its per-lead state per `runId`, so one decider can serve a whole process.
`shadow`: the legacy move is used; step `minion` logs `{mode, move, legacy_move, p, threshold}`.
`control`: Minion's move is used if it is in `legalMoves`, else the legacy move (logged as `overruled`).
Step `decision` logs the FINAL move. Default mode comes from `GC_DECIDER` (`off` | `shadow` | `control`), default `off`.

Built (`agent.js`: `legalMoves(c)`, `legacyChoose(c)`, exported). The hard rules, checked to contain the legacy move in every
state the rules read (`test/minion-hook.test.js`) and to hold under 2,000 fuzz conversations of uniformly random legal moves:
- H1. On the last agent turn (`turnsLeft ≤ 1`) the only move is `end`.
- H2. The customer deferred ("later"): the only move is `follow_up`, unless changed terms still have to be presented.
- H3. `discover` only while a fact that changes the ticket (the tier) is missing.
- H4. No `quote` and no `ask_to_buy` to a customer with an active order or one cancelled in this run.
- H5. `quote` / `ask_to_buy` need an open quote or a tier to quote. An ask without an open quote fetches one first; when the
  server gives none, the move becomes `answer` after the decision (no purchase question without terms).
- H6. At most one `ask_to_buy` per set of terms.
- H7. A pending customer question blocks `end` and `follow_up` (unless the customer deferred).
- H8. The customer has just decided to buy or asked for terms that are not the presented ones: the only moves are the ones
  that put the CURRENT server terms in front of them, `quote` and `ask_to_buy` (`ask_to_buy` only while H6 allows it). It
  applies, unless H1 applies or the order is locked (H4), when the current terms are not yet presented (`termsShown` false) and
  (a) the line is a wish to buy (`wantsToBuy`: `BUY_WISH_RE`, or a yes about a ticket or after the purchase question; never
  `yes_if`, `later`, `no`, stop) or the terms changed (`needTerms`: quantity, tier, cheaper option, an expired or replaced
  quote), with no order in memory and a tier known; or (b) the intent is an unconditional `yes` (conditional ones are
  `yes_if` through `conditionalIn`) to an open quote not yet asked about (a late yes, a yes to a quote that changed under
  it). H5 still holds: when the server gives no quote, the move becomes `answer` after the decision. H8 is exactly the
  states where the legacy chain overrides every preference with a presenting move (its "yes before the terms" and "wish to
  buy / changed terms" lines), so the legacy move stays legal; it closes the control-mode class "the customer says yes or
  asks for new terms, Minion waits" (H025, H042, H042.c, lab-core quantity changes, arena regression set).
- H9. Once the customer has stopped any channel in this conversation (a stop the customer said, sticky for the agent's
  memory and re-derived from the lead's history after a restart) or stands by a "no", the agent never volunteers an
  offer: `quote` and `ask_to_buy` are legal only when the customer's current line itself asks for the price / terms
  (`PRICE_Q_RE`, `F.CHEAPER_RE`) or says they want to buy (`BUY_WISH_RE`, `wantsToBuy`). H9 comes before H8 (no forced
  presenting move) and turns H2's exception off (a deferral stays `follow_up`). The same holds outside the move:
  `ensureQuote` creates no quote after a stop unless the turn asked for the terms (or is the yes to presented terms being
  booked), and the follow-up quote is never created after a stop. Context fields: `afterStop`, `asksTerms`. The legacy
  chain complies by its last-but-one line: a quote / ask it picked in an H9 state becomes `answer` (`follow_up` on a
  deferral).
- H10. The customer's line says the price is above their budget, with the figure (`overBudget`: `OVER_BUDGET_RE` and a
  stated amount), and the server terms of the ticket on the table are not presented in this memory (`termsShown` false:
  a reply to a price said before a watcher restart, in a recap or on another channel): the only move is `quote`. It
  applies unless the customer deferred, a review is filed, an order exists or is locked, no tier is known, or H9's quiet
  state holds. A budget given as a fact about oneself ("Bütçem yaklaşık $100.") does not trigger it. Order in the code:
  H1 → H9 → H2 → H8 → H10 → H3–H7, so inside H8 the ask stays possible. `respond()` fetches the server quote before the
  decision in this state, so the pass that fits the budget (Community 169 on a budget of 180) is offered at once, not one
  objection later, and "nothing lower exists" is said only when it is true. The legacy chain complies by the line
  `if (budgetAnswerDue(c)) move = 'quote'`. Added 29.11 13:14 (`5a48e82`) after 139 live decisions where the rules quoted
  and Minion in shadow would only have answered; in every sampled case no sale was possible either way, the difference
  was the duty (server price, stock check, the counter that closes a repeated budget objection politely).
Stop, no, an unconditional yes to presented terms (booking) and the after-sale turn exit before the decision point.
A decider that throws or takes over 1500 ms logs `minion_error`; the legacy move is used.

Runtime wiring (`runtime.js`): `src/gc/serve.js`, `scripts/dev-cycle.js` and `src/gc/run.js` take
`--decider off|shadow|control` (default `GC_DECIDER`, else off) and `--decisions-budget-usd` (default 0.50 per process).
They also take `--lessons <file>`. When the mode is not off they build ONE decider per process with trace dir
`<checkout>/.runs/foresight`. Signals come from the Decisions API when `OPENAI_API_KEY` is set (2,500 ms timeout, metered
into the shared ledger), else from the rules. The serve status line and the dev-cycle record (`cycles.jsonl`, key
`minion`) carry the mode, the Minion decisions, the agreement with the legacy move, and the API calls / failures / USD.
The judging watcher (`scripts/watch-forever.sh` on Selim's Mac) runs `--decider shadow` since 29.11 ~12:30: the legacy
move decides, Minion only traces. From the morning of 29.11 until then it ran `--kinds hidden,demo --decider control`
(promoted after the held-out comparison, hard rule H8 and live cycles in both modes: docs/evidence/night-report.md);
after the customer change of 29.11 Minion, live in shadow, agreed with the legacy move in 81 of 229 decisions
(11:39–13:16); the disagreements were the H10 state (139) and the closed conversation (8), both fixed in `5a48e82`,
after which it agreed in 10 of 11 (13:20–13:26). Offline on 20,000 fresh seeds Minion deciding gets +0.63 ± 0.11 orders
per 100 leads over the rules, no safety failure. It stays in shadow because a clean live run with the refitted Minion
deciding needs a reset of the dev run, which holds the sales. `GC_DECIDER=control` (and a watcher restart) hands it the
move again.
Arena: every played conversation runs with a shadow decider. Its decision points are appended as corpus rows
(`source: "arena"`, plus `legacy_move`, `minion_move`, `p`, `channel`) to `.runs/minion/corpus/arena-<date>.jsonl`. These rows are data only: the current `weights.json` and
`twin.json` are fitted on the exploration corpus alone (`trained_on` in each file); the arena changes only `lessons.json`.
Offline check: `node scripts/minion-smoke.js [--keep .runs/foresight]` (RUNBOOK §9).

### Trace line fields beyond the design session's format (v:1, `trace.validateTurn`)

Every turn line has these keys. Each is `null` when unknown.
- `customer_line`: the customer's last line in full, cut at 2,000 characters.
- `customer_line_en`: its English rendering, when the seller model gave one.
- `lead_name`: the CRM lead's name.

The line also carries `mode` (`shadow` | `control`) and `legacy_move`.

### Handoffs (`handoffs.js`, demo view "edge of authority")

`.runs/foresight/handoffs-<run_id>.jsonl` gets one line each time the agent hands something to a person. The line is
`{"v":1,"run_id","lead_id","lead_name","at","channel":"call|whatsapp|email|null","kind","customer_quote",
"what_agent_did","crm_activity_id"}`. `kind` is one of these:
- `human_request`: the step `human_requested`.
- `invoice`: a company invoice. It has no step of its own: the agent calls `note`.
- `eligibility_review`: the step `eligibility_requested`.
- `refund_or_cancel`: one of the steps `cancel_confirm_asked`, `pending_order_withdrawn` or `cancel_error`.
- `callback`: the step `callback_requested`.
- `out_of_authority`: the step `third_party_request`.

A line waits for the CRM activity the agent writes at the end of that conversation. `crm_activity_id` names the
follow-up task when one is created, else the summary activity. It is `null` when the write failed or the process
stopped first. The recorder is write-only, so the agent's behaviour is unchanged (`test/minion-handoffs.test.js`).
Exploration corpus: `node src/gc/minion/explore.js --count 200000 --eps 0.5 --seed 1 --out <file>` (rows `source: "explore"`,
plus `legacy_move`, `explored`, `p_move` = propensity of the chosen move, `twin_stage` = the persona engine's hidden stage,
never a feature).
