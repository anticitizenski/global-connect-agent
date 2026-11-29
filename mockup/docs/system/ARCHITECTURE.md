# Minion: when to ask for the sale

Status, 29.11 13:40, final for judging: on the judged run **the hand-written rules pick the move and Minion runs in
shadow** (`GC_DECIDER=shadow`, the default of `scripts/watch-forever.sh`): on every decision it computes readiness and
foresight and writes what it would do to `.runs/foresight/`, but does not steer. The rules (`legacyChoose`) start from
the move the language model proposes (`next_move`) and correct it; the model never decides price or order (the price
comes from the server quote, the order is placed by code after an unconditional yes). Why: Minion was refitted on 200,000 simulated conversations with the new customer. Live in shadow (11:39–13:16) it agreed
with the rules in 81 of 229 decisions; the disagreements were two situations. In 139 the customer wrote "this price is
above my budget" while no server quote was in the agent's memory (a reply to a price said before a watcher restart): the
rules stated the server's terms, Minion would have answered. In every sampled case no sale was possible either way; the
difference was a duty: the price from the server, the stock check, and the counter that closes a repeated budget
objection politely. That is now hard rule H10, binding whoever picks. In 8 the customer said goodbye and Minion wanted
one more answer; it now keeps the rules' move when the customer closed the conversation. After the fix (`5a48e82`) it
agreed in 10 of 11 live decisions, and offline on 20,000 fresh seeds Minion deciding gets +0.63 ± 0.11 orders per 100
customers over the rules, no safety failure. The rules keep the wheel because a clean live run with the refitted Minion
deciding needs a reset of the dev run, which holds 304 orders (13:54). Switching is one variable (`GC_DECIDER=control`) and a watcher restart, no
code change. Tests now (commit f0666e2): 1,272, all green with the decider off (in shadow 1 fails, in control 2; the failing ones test
the mode itself).

Status, 29.11 11:20: every layer is built and tested (1,228 tests, all offline). **Since 11:20 the hand-written rules pick
the move and Minion runs in shadow** (`GC_DECIDER=shadow`): the organizers changed the customer, the core's readiness
was fitted on the customer of 28.11, and in 22 % of its live decisions it chose "answer" where the rules would name the
price. The refit on the customer of 29.11 is installed and passed the same offline comparison (+0.53 ± 0.15 orders per
100 on 10,000 fresh conversations, no violation; see evidence/minion-policy-comparison.md); it is watched in shadow on
live decisions before it gets the wheel again. What follows describes
the core as built and as it ran until then.

Status, 29.11 morning: every layer is built and tested. On the judged run **Minion decides
the move** (`--decider control`) inside the hard rules of the Shield; every decision, with its reason, is written to
`.runs/foresight/<run_id>.jsonl`. It was promoted through a gate, in this order:

1. **Offline, held-out.** On 20,000 conversations of the offline customer engine it sold +0.56 orders per 100
   (95 % CI +0.40 … +0.72) with zero safety violations
   ([evidence/minion-policy-comparison.md](evidence/minion-policy-comparison.md)).
2. **A failure found, made a rule.** In control mode 7 scenario tests broke: a customer who changes the quantity and
   then says yes got an answer instead of the new terms. That became a hard rule of the move (H8), not a tuned weight.
   After it every test passes in control mode and the gain on 20,000 fresh conversations is +0.80 orders per 100
   (95 % CI +0.65 … +0.95).
3. **Live, both ways.** Shadow and control alternated on the same dev run of the organizers' sandbox: five cycles in
   control, all 10 of 10 open scenarios, zero audit entries, the same number of orders as the neighbouring shadow
   cycles. Live, the two are indistinguishable.

What this does and does not mean: the gain measured offline is small (about 0.2 orders per run of 25 customers) and
live it is below what one run can show. A randomised experiment (200,000 conversations, half of the moves chosen by
coin) says why: in this sandbox **the customer decides the outcome, not the timing of the ask**. Persona and
off-script behaviour explain 54 % of the variance of "ordered"; the move adds 0.9 % (58 % and 0.2 % on the customer of 29.11). The only move that really costs
sales is closing too early ([evidence/minion-what-matters.md](evidence/minion-what-matters.md)). One flag
(`--decider shadow`) puts the hand-written move selection back in charge.

29.11 12:30: superseded. On the judged run the rules decide and Minion runs in shadow (first status above).

## The problem: one ask, but when?

The organizers' advice: ask for the purchase **once**, when you are most confident. Ask too early and the customer
says no, and the one ask is spent. Wait too long and the customer leaves, opts out or the call ends. This is an
optimal stopping problem. Until now the agent answered it with hand-written branches and regular expressions. That
works on the open scenarios, but it is not an algorithm, it cannot be measured, and it was built for the open
scenarios, while the organizers say "build for 1,000 personas, not for the open scenarios".

In the sandbox, "the ask" means presenting the terms with the price from the open quote. A yes then goes straight to
booking, never to a second "shall I book?".

## The layers (per customer turn)

| Layer | What it does | Where | State |
|---|---|---|---|
| **Shield** | Hard guards: consent only from the server, prices only from quotes, one order, each outgoing sentence checked (no guarantees, no invented facts, no request for payment data). Nothing above can override it. | `src/gc/agent.js`, `guard.js`, `booking.js`, `channels.js` | built |
| **Sensor** | Turns the customer's last line into 19 named signals, each 0..1: asks price, states budget, objection (travel, value, time, trust), conditional yes, defers, stop… Source: the OpenAI Decisions API (yes/no questions → probabilities); offline and in tests, rules. Safety signals (stop, no) take the maximum of both sources: in doubt, close. | `minion/signals.js`, `decisions.js` | built: 19 signals, p50 0.33 s, agrees with the rules on 99.0 % |
| **Readiness** | One number per customer: the probability that an ask made now gets an unconditional yes. | `minion/belief.js`, `fit.js` | built: Brier 0.088 vs 0.159 for a stage-only baseline, AUC 0.925 vs 0.755, on persona families never seen in fitting |
| **Foresight** | Before a move, plays the candidate moves forward many times on a customer model (stage × agent move → customer reply, counted from logs). Asks when asking now is worth more than waiting. | `minion/twin-model.js`, `foresight.js` | built: about 300 futures per decision, shared between the candidate moves (at least 10 each), in 6–10 ms |
| **Arena** | Self-play: an adversarial model invents a customer and a trap, the agent plays the conversation, code labels the outcome; its decision points are written as data. The current weights and customer model are fitted only on the 200,000 exploration conversations; the arena changes only the lessons list. | `minion/arena.js` | built: about 770 rounds overnight; pass rate 77 % → 85 % → 94 % as its findings were fixed in code; 3 text lessons in use |

## The decision rule

Readiness is a logistic regression over the signals and the conversation state:

```
p = σ(w₀ + Σ wᵢ·xᵢ)                       each signal moves the needle up or down by its weight

value(ask now)      = p·R − (1 − p)·B      R = quote total, B = what burning the single ask costs
value(wait with m)  = Monte-Carlo average over futures on the customer model after move m,
                      minus the chance the customer leaves or opts out first
ask  ⇔  value(ask now) ≥ max over waiting moves m of value(wait with m)
```

In words: ask when the expected gain of asking now beats the best way of waiting. The readiness at which the two are
equal is the threshold; it falls as fewer turns remain. Among waiting moves the winner is usually the question whose
answer is expected to move readiness the most. Only moves the Shield allows are ever considered.

## What learns, and how it is checked

Three small things learn. Each has a version, a quality number and a rollback.

- **Evidence weights** (readiness). Fitted on recorded conversations (the current weights: only the 200,000
  simulated exploration conversations with the customer of 29.11, `trained_on.by_source` in `weights.json`); one row per decision point, label = "the very
  next line was an unconditional yes to an ask made here". Train and hold-out are split **by persona family**, never by
  row, so the model cannot pass by memorising a persona. Reported: Brier score against a baseline that knows only the
  stage, AUC, and a calibration table ("when we say 80 %, do 80 of 100 buy?"), written to
  `docs/evidence/minion-calibration.md`.
- **Customer model** (foresight). Counted from the same logs.
- **Lessons list** from the arena (the only thing the arena changes; three lessons in use).

A new version is promoted only if it is **not worse on held-out scenarios**; otherwise it is rolled back. Simulations
are labelled "simulated on local twin". Each decision is written to `.runs/foresight/<run_id>.jsonl` for the demo.

## What is honest to claim

- Yes: a decision rule with an explicit formula, a readiness model measured on held-out persona families, futures
  simulated on a customer model counted from data, a self-play arena whose findings became code fixes and tests, a
  randomised experiment that measures how much the move matters, and a promotion gate (offline held-out, a failure
  turned into a hard rule, live A/B) that the new core had to pass before it was allowed to decide, and a live shadow
  check after the customer changed that put the rules back in charge.
- Yes: a rules audit (29.11): every row of the organizers' rules checked against the code by two independent
  reviewers, 8 findings reproduced and fixed with tests; fuzz on 8,000 identical seeds 912 → 898 conversations with
  remarks, no new kind ([COMPLIANCE.md](COMPLIANCE.md)).
- No: "the model is trained" or "fine-tuned". The LLM's weights never change; it writes the words, code decides.
- No: "Minion raises sales". On the offline engine the gain is +0.80 orders per 100 conversations; live, control and
  shadow gave the same orders.
- No: "readiness is a calibrated probability". It ranks well (AUC 0.925) but the middle of the scale is over-confident:
  where it says 90–100 %, 78.8 % said yes ([evidence/minion-calibration.md](evidence/minion-calibration.md)).
- Limits: the customer model is fitted on our offline copy of the sandbox customer, a keyword automaton. Signs like
  "an 'ok, understood' line lowers readiness" are quirks of that engine, not facts about people. Simulations are
  labelled "simulated on local twin" wherever they are shown.
- The arena's main product is failures, not lessons: more than twenty were real faults in the code and were fixed,
  each with a test. Its pass rate rose with the fixes: 77 % on the evening code, 85 % after the first round of fixes,
  94 % after the second (same adversary, same trap catalogue). Three text lessons passed the gate (fix the failed case
  on two replays, break nothing in the regression set) and are in use. For two and a half hours two arena processes
  ran at once by mistake; lessons accepted in that window are not used.
