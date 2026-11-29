# Global Connect sales agent — one-page technical description

Team Muzdolabi · Global Diaspora AI Sales Challenge · 29.11.2026. Code: `src/gc/` (Node ≥ 24, no dependencies).

## What it is

An autonomous outbound sales agent for the organizers' sandbox. One long-running process (`src/gc/serve.js`) notices
the team's current run, also after a reset, and works every lead: an AI-to-AI call, a written follow-up on the
channel the customer asked for, a server quote, a hold and exactly one order after an unconditional yes, and the CRM
record. It then keeps answering incoming WhatsApp and e-mail. A language model (`gpt-6.2-sol`) writes the sentences;
code decides what may be said and done.

## How it decides

| Layer | Job |
|---|---|
| **Shield** (code) | Consent only from the server, read fresh before every write. Prices only from `/quotes`. One order, only after an unconditional yes recorded by the server. Every outgoing sentence checked: no guarantee, no invented price, no "travel included", no request for payment data. Ten hard rules (H1–H10) say which moves are legal at all. |
| **Sensor** | Each customer line becomes 19 named signals (asks the price, objects, defers, stops…): OpenAI Decisions API, with rules as the fallback and as the tie-breaker for anything about stopping. |
| **Readiness** | Fitted weights turn the signals and the state of the conversation into one number after every customer line: how likely an ask made now gets an unconditional yes. |
| **Foresight** | Before a move, about 300 short futures per decision, shared between the legal moves, are played on a customer model counted from data (6–20 ms). The agent asks when asking now is worth more than the best way of waiting. |
| **Arena** | A second model invents hard customers; code judges; every failure becomes a code fix with a test or a written reason why the agent was right. |

On the judged run hand-written rules pick the move (they correct the move the model proposes); Minion runs in shadow
and records what it would do (see the last limitation). Every decision is written with its reason
(`.runs/foresight/<run_id>.jsonl`); `node scripts/explain.js --lead <id>` prints it turn by turn.

## Tracks

- **A · Intelligent Sales Decisioning.** The pass follows segment and budget by rule: a budget stated below the
  quoted total gets the server quote of the pass that fits (Community 169 USD against a budget of 180), or a plain
  "nothing we offer fits that budget" with no pressure after it. Discounts only as the server applies them.
- **D · Evaluation-Driven Agent Improvement.** Own evaluation set: 1,270 offline tests in the repository against a local twin of the
  sandbox (commit `7e7dc5d`: 1,270 / 1,270 in the default mode, 1,269 with `GC_DECIDER=shadow`, where the one failure is
  the test of the default mode itself), a fuzzer with 14 invariants (103,000 conversations on the final code), a self-play arena (about 770
  rounds; pass rate 77 % → 85 % → 94 % as its findings were fixed), a rules audit (every organizer rule checked
  against the code by two reviewers; 8 findings reproduced and fixed with tests), and a measuring cycle on the live dev run
  (reset → 10 open scenarios → all leads → `/dev/evaluate`): 3/10 after the organizers' API change → 8/10 → 9/10 →
  **10/10 in thirteen cycles in a row with zero audit entries**. Before/after tables: `docs/evidence/night-report.md`.
- Also measured: **B** one written recap per call, on the channel asked for in that call; **C** a repeated confirm
  never makes a second order; a restart in the middle of a run repeats no contact (live test).

## Results (live sandbox, 29.11)

**1,000 customers** (the run the organizers opened at 10:28), read-only snapshot at 13:54 (Istanbul): 304 orders, all
`confirmed_mock`, 68,871.40 USD confirmed by their server; zero audit entries; no customer with two orders; open
scenarios 10 of 10 on this run (last check 13:50:03); 14 conversations at a time; two of four passes sold out (21
Founder and 23 Investor seats left). 667 calls, 770 WhatsApp messages and 413 e-mails sent; 663 customers reached;
808 server quotes to 566 customers, every one for a single ticket; 408 recorded an unconditional yes. 104 of those
yeses have no order: 97 were answered about 50 minutes late, after the pass had sold out, because written messages
were answered one at a time (fixed in `9c6f1bb`, merged as `c91d632`). Funnel by segment, handoffs and sources:
[README, section Impact](../README.md#impact). 25-customer runs before that: 10 of 10 open
scenarios, zero audit entries, 17–18 confirmed orders of 25 leads. Three leads have a budget below the
cheapest pass they are eligible for and are told so. A randomised experiment (200,000 conversations) shows what
decides a sale here: persona × off-script behaviour explains 58.2 % of the variance of "ordered" at conversation
level, the move within its context adds 0.2 % at decision points. The decision core offline, orders per 100 against
the hand-written rules: customer of 28.11, 20,000 seeds, +0.80 (CI +0.65 … +0.95); after the refit on the customer of
29.11, 10,000 seeds, +0.53 ± 0.15; after hard rule H10, 20,000 seeds, +0.63 ± 0.11 (raw output not in git). Live:
nothing measurable. We say that in the pitch.

## Known limitations

- **The customer model lags the real customer.** The organizers changed the customer twice during the night (e-mail
  format, budget check). Each change cost sales until we saw it in the transcripts; the watch on the API's shape
  does not see behaviour changes. The offline twin is refreshed by hand.
- **Readiness is a ranking, not a calibrated probability.** AUC 0.925 on held-out persona families, over-confident in
  the middle of the scale.
- **Wording can cost a sale.** The sandbox customer accepts an answer by key words. After the first "you missed my
  question" the agent answers from its own data; the first answer is still the model's.
- **A stop said to one channel closes that channel only.** If the customer then writes on another channel, the agent
  answers there. A stricter reading (no contact anywhere) is one flag away but loses the customer's own request.
- **Speed and scale.** About 10 s per model answer through the subscription route (2–4 s through the paid API). On
  the 1,000-customer run the model queue filled up (14 conversations, 6 slots, no cancellation) and the agent ran on
  its code-rendered lines for 80 minutes before we saw it; a turn now cancels the call it stops waiting for, and the
  status line counts late answers. The repo sits on an external disk that dropped out twice; the watcher now stops
  and restarts itself when that happens.
- **The decision core's customer model has a shelf life.** After the customer change of 29.11 the hand-written
  rules pick the move on the judged run (`GC_DECIDER=shadow`). The refit on the new customer agreed with the
  rules live in 81 of 229 decisions; the disagreements were two situations, both fixed in the core on 29.11 13:14:
  "this price is above my budget" with no server quote in memory (139: the rules stated the server's terms, the core
  would have answered; no sale was possible either way, the difference was the duty, now hard rule H10) and a goodbye
  (8: the core wanted one more answer). After the fix: 10 of 11 live, +0.63 ± 0.11 orders per 100 customers offline,
  no violation. A clean live run with the core deciding needs a reset of the run that holds the sales, so it was not
  measured before the deadline.
- **Not for real people as is.** Real outreach needs consent records, jurisdiction and telemarketing rules that this
  sandbox does not model.

## Cost and reproduction

Signals: 0.03 cents per customer line. Model answers: the model's tariff; under 14 USD of paid API for the whole
hackathon, the rest through a ChatGPT subscription. `npm test` runs everything offline; `node src/gc/serve.js --dry`
shows what the agent would do on the current run without writing; `scripts/watch-forever.sh` runs the watcher.
