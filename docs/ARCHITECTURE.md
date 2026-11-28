# Kairos: when to ask for the sale

Status, 29.11 night: the **Shield** is built and tested (903 tests). The four Kairos layers above it are **being
built tonight** against a written contract ([src/gc/kairos/README.md](../src/gc/kairos/README.md)). They run in
**shadow mode** first: Kairos computes and logs what it would do, the existing hand-written move selection still
decides. Kairos takes control (`GC_DECIDER=control`) only if all tests are green and a live measurement is not
worse than the old selection. If that is not reached by 05:30, the judged run uses the old selection and Kairos is
shown in shadow mode with its measured agreement rate.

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
| **Sensor** | Turns the customer's last line into about 17 named signals, each 0..1: asks price, states budget, objection (travel, value, time, trust), conditional yes, defers, stop… Source: the OpenAI Decisions API (yes/no questions → probabilities); offline and in tests, rules. Safety signals (stop, no) take the maximum of both sources: in doubt, close. | `kairos/signals.js`, `decisions.js` | tonight |
| **Readiness** | One number per customer: the probability that an ask made now gets an unconditional yes. | `kairos/belief.js`, `fit.js` | tonight |
| **Foresight** | Before a move, plays the candidate moves forward many times on a customer model (stage × agent move → customer reply, counted from logs). Asks when asking now is worth more than waiting. | `kairos/twin-model.js`, `foresight.js` | tonight |
| **Arena** | Self-play: an adversarial model invents a customer and a trap, the agent plays the conversation, code labels the outcome, the weights and the customer model are refitted. | `kairos/arena.js` | tonight |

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

- **Evidence weights** (readiness). Fitted on recorded conversations; one row per decision point, label = "the very
  next line was an unconditional yes to an ask made here". Train and hold-out are split **by persona family**, never by
  row, so the model cannot pass by memorising a persona. Reported: Brier score against a baseline that knows only the
  stage, AUC, and a calibration table ("when we say 80 %, do 80 of 100 buy?"), written to
  `docs/evidence/kairos-calibration.md`.
- **Customer model** (foresight). Counted from the same logs.
- **Lessons list** from the arena.

A new version is promoted only if it is **not worse on held-out scenarios**; otherwise it is rolled back. Simulations
are labelled "simulated on local twin". Each decision is written to `.runs/foresight/<run_id>.jsonl` for the demo.

## What is honest to claim

- Yes: a calibrated probability of a yes, a decision rule with an explicit formula, futures simulated on a learned
  customer model, a self-play arena with a promotion gate, numbers measured on held-out personas.
- No: "the model is trained" or "fine-tuned". The LLM's weights never change; it writes the words, code decides.
- No: claims that the math raises sales on the open scenarios. The sandbox customer is a keyword automaton and the
  outcome is mostly set by the persona (the bake-off: every model wins the same 17 of 40). Kairos matters for customers
  who do not follow a script — the hidden run, 1,000 personas.
- Limits: little data (about 40 personas in the logs), so weights may learn the persona instead of the behaviour. The
  defence is the persona-family split and arena customers unlike the logged ones.
