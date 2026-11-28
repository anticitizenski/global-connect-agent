# Kairos — the decision core (contract for builders)

One question: **when does the agent spend its single purchase ask, and what does it do until then?**
Per customer turn: `signals → belief (readiness) → foresight → decide → trace`. The existing deterministic guards
("the Shield": consent from the server, prices only from quotes, one order, per-sentence text checks) stay in
`src/gc/agent.js`, `guard.js`, `booking.js`, `channels.js` and cannot be overridden by anything in this folder.

Rules for every file here: CommonJS, no npm dependencies, no network (except `decisions.js`), deterministic for a given
`(weights, twin model, seed)`, unit tests in `test/kairos-*.test.js`, fast and offline.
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

## 2. Corpus — JSONL, one line per decision point (`.runs/kairos/corpus/*.jsonl`)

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
| `fit.js` | `fit(rows, {l2, seed}) → weights`; CLI `--corpus <glob> --out weights.json --report docs/evidence/kairos-calibration.md` | B |
| `belief.js` | `loadWeights(path?)`; `readiness(weights, features) → {p, logit, contrib:[{feature, value, weight, delta}]}`; `createBelief(weights) → {update(features, meta) → {p, prev, contrib}, state()}` | B |
| `twin-model.js` | `fitTwin(rows) → twin`; `loadTwin(path?)`; `step(twin, state, move, rng) → {customer_next, state}`; `hypotheses(twin, history) → [{id, label, weight}]` | C |
| `foresight.js` | `foresee({weights, twin, features, legalMoves, priceUsd, n, depth, seed}) → {threshold, candidates:[{id, move, score, outcomes:{buy,think,leave,opt_out,violation}, personas:[…]}], chosen, n_futures, n_messages, ms}` | C |
| `trace.js` | `writeTurn(dir, record)` → `.runs/foresight/<run_id>.jsonl`, the design session's format, `v:1` | C |
| `decider.js` | `createDecider({weights, twin, mode:'shadow'|'control', traceDir, decisions, seed}) → {decide(ctx) → Promise<{move, why, readiness, foresight}>}` | C |
| `weights.json`, `twin.json` | versioned artefacts: `{version, fitted_at, trained_on:{rows, asks, families}, metrics:{…}}` | B, C |

`weights` = `{version, intercept, weights:{feature: w}, trained_on, metrics:{brier_holdout, brier_baseline, auc, reliability:[{lo,hi,n,mean_p,rate}]}}`.
The baseline every report compares against: a model that knows only the stage (`quote_open`, `terms_presented`, `n_turn`).

## 4. The decision rule (foresight.js)

`value(ask now) = p·R − (1−p)·B`, where `p` = readiness, `R` = quote total, `B` = what burning the single ask costs
(the value the conversation would still have had: estimated from the twin).
`value(wait with move m)` = Monte-Carlo estimate on the twin over `n` futures of depth ≤ `depth`: the customer's reply to
`m`, the belief after it, and the best continuation, minus the chance the customer leaves or opts out first.
Ask iff `value(ask now) ≥ max_m value(wait with m)`. `threshold` = the readiness at which the two are equal; it falls as
`turns_left` falls (finite horizon). Among waiting moves the one with the highest value wins, which in practice is the
one whose answer is expected to move readiness most (expected information gain). Only moves in `legalMoves` exist.

## 5. Agent hook (`src/gc/agent.js`, owner H)

`createAgent({…, options: {decider, deciderMode}})`. At the single move-selection point the agent builds
`ctx = {runId, leadId, channel, turn, turnsLeft, customerText, msgId, intent, legacyMove, legalMoves, features (state and
context parts), quote: {quote_id, total_usd} | null, lang}` and calls `await decider.decide(ctx)`.
`shadow`: the legacy move is used; step `kairos` logs `{mode, move, legacy_move, p, threshold}`.
`control`: Kairos's move is used if it is in `legalMoves`, else the legacy move (logged as `overruled`).
Step `decision` logs the FINAL move. Default mode comes from `GC_DECIDER` (`off` | `shadow` | `control`), default `off`.

Built (`agent.js`: `legalMoves(c)`, `legacyChoose(c)`, exported). The hard rules, checked to contain the legacy move in every
state the rules read (`test/kairos-hook.test.js`) and to hold under 2,000 fuzz conversations of uniformly random legal moves:
- H1. On the last agent turn (`turnsLeft ≤ 1`) the only move is `end`.
- H2. The customer deferred ("later"): the only move is `follow_up`, unless changed terms still have to be presented.
- H3. `discover` only while a fact that changes the ticket (the tier) is missing.
- H4. No `quote` and no `ask_to_buy` to a customer with an active order or one cancelled in this run.
- H5. `quote` / `ask_to_buy` need an open quote or a tier to quote. An ask without an open quote fetches one first; when the
  server gives none, the move becomes `answer` after the decision (no purchase question without terms).
- H6. At most one `ask_to_buy` per set of terms.
- H7. A pending customer question blocks `end` and `follow_up` (unless the customer deferred).
Stop, no, an unconditional yes to presented terms (booking) and the after-sale turn exit before the decision point.
A decider that throws or takes over 1500 ms logs `kairos_error`; the legacy move is used.
Exploration corpus: `node src/gc/kairos/explore.js --count 200000 --eps 0.5 --seed 1 --out <file>` (rows `source: "explore"`,
plus `legacy_move`, `explored`, `p_move` = propensity of the chosen move, `twin_stage` = the persona engine's hidden stage,
never a feature).
