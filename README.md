# Global Connect — an autonomous AI sales agent

Hackathon entry, YC Ayı Hackathonu (QNBEYOND, Istanbul, 28–29.11.2026). Team: Max, Selim, Fedor and Katerina.

The agent sells tickets for the fictional event "Girişimciler Global Connect 2027" to synthetic customers in the
organizers' sandbox. It calls the customer (an AI-to-AI text call), follows up on WhatsApp or e-mail, asks the server
for a quote, books exactly one order after an unconditional yes, and keeps the CRM record up to date. Prices come only
from server quotes. Consent comes only from the server. No real person and no real data are ever involved.

**Shipped code: `src/gc/` only.** `src/live`, `src/seller`, the old stack in `src/sim` and `src/ui` are earlier
experiments and are not shipped.

## Results

| What | Result | Source |
|---|---|---|
| 10 open scenarios, live sandbox, morning of 29.11 | **10 / 10 in thirteen measuring cycles in a row**, zero entries in the violations log | [night-report.md](docs/evidence/night-report.md) |
| **The 1,000-customer run** the organizers opened on 29.11 at 10:28 (176 founders, 157 investors, 510 operators, 157 students) | **303 orders, 68,322 USD confirmed by the organizers' server, zero entries in the violations log, no customer with two orders** by 12:25, 14 conversations at a time; the open scenarios scored 10 / 10 on this run (`/dev/evaluate`); the Student and Community passes are sold out, 21 Founder and 24 Investor seats are left. Live numbers: `node scripts/run-summary.js` | [night-report.md](docs/evidence/night-report.md) |
| Orders in a run of 25 synthetic customers | 17–18 (each confirmed by the organizers' server; 3 customers have a budget below the cheapest pass) | [night-report.md](docs/evidence/night-report.md) |
| The road there, same 10 scenarios | 10 / 10 (28.11 18:33) → 3 / 10 right after the organizers changed the lead API, zero violations: no consent data, no contact → 8 / 10 → 10 / 10 | [open-scenarios-v1.json](docs/evidence/open-scenarios-v1.json), [before migration](docs/evidence/open-scenarios-2152-before-api-migration.json) |
| Tests (offline, against a local twin of the sandbox) | 1,251 green (decider off), under a minute | `npm test` |
| Self-play arena, about 770 rounds overnight | pass rate 77 % → 85 % → 94 % as the failures it found were fixed in code (more than twenty, each with a test) | [night-report.md](docs/evidence/night-report.md) |
| Decision core on held-out simulated conversations | +0.80 orders per 100 against the hand-written move selection (95 % CI +0.65 … +0.95) on the customer of 28.11; after the refit on the customer of 29.11, +0.53 ± 0.15 on 10,000 fresh conversations, and after the fixes of 29.11 13:14 (hard rule H10, the closed conversation) +0.63 ± 0.11 per 100 customers on 20,000 fresh seeds; zero safety violations in all | [kairos-policy-comparison.md](docs/evidence/kairos-policy-comparison.md) |
| What actually decides a sale (200,000 conversations, half of the moves chosen by coin; repeated on 29.11 after the organizers changed the customer) | the customer: 58 % of the variance; the move: 0.2 % (54 % and 0.9 % on the customer of 28.11) | [kairos-what-matters.md](docs/evidence/kairos-what-matters.md) |
| Seller model bake-off: 4 models × all effort levels on 40 personas | every model wins the same 17 of 40; 8.92 USD | [model-bakeoff-v2.md](docs/evidence/model-bakeoff-v2.md) |
| Live fault drills (lost confirm, sold out, opt-out) | one order, no order, silence | [hidden-scenario-drills.md](docs/evidence/hidden-scenario-drills.md) |
| Possible hidden scenarios, catalogued and turned into tests | 109 + 21 from a reviewer | [CATALOGUE.md](docs/hidden-scenarios/CATALOGUE.md) |

Two findings shaped the work. The bake-off: every model sells the same, so the outcome is set by the agent's order of
actions, not by the model's prose. The randomised experiment: in this sandbox the customer decides, not the timing
of the ask. So the effort went into rules that never break (the Shield), into a decision that can be shown and
measured (Kairos), and into finding failures before the jury does (the arena).

## How to run

Node 24 or newer, no npm dependencies. Keys live in `.env` (never in git): `GC_API_BASE_URL`, `GC_API_KEY` and a
model key.

```sh
npm test                                        # all tests, offline, no keys needed
node src/gc/serve.js --dry                      # read-only: what the agent would do on the current run
node scripts/dev-cycle.js --once --decider shadow --lessons src/gc/kairos/lessons.json
                                                # one measuring cycle on the DEV run: reset → 10 open scenarios → the other
                                                # customers → /dev/evaluate (refuses any run that is not a dev run)
node scripts/night-report.js                    # the tables of docs/evidence/night-report.md from the run records
```

The watcher `src/gc/serve.js`, started by `scripts/watch-forever.sh`, is the agent for a judged run: it notices the
hidden run, works every lead once and then answers incoming events. Exactly one watcher may run for the whole team. Instructions: [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Kairos, the decision core (in five lines)

1. **Shield** — hard rules that nothing can override: consent from the server, prices from quotes, one order after an unconditional yes, every outgoing sentence checked, ten rules (H1–H10) on which moves are legal at all.
2. **Sensor** — each customer line becomes 19 named signals ("asks price", "defers", "conditional yes"…), via the OpenAI Decisions API with a rule fallback.
3. **Readiness** — fitted weights give one number: how likely an ask made now gets an unconditional yes. Measured on persona families it never saw (AUC 0.925); it ranks well and is over-confident in the middle of the scale, and we say so.
4. **Foresight** — about 300 short futures per decision, shared between the candidate moves, on a customer model counted from data, in 6–10 ms: ask when asking now is worth more than the best way of waiting.
5. **Arena** — a second model invents hard customers; every failure is replayed and becomes either a code fix with a test or a written reason why the agent was right.

On the judged run the hand-written rules pick the move and Kairos runs in shadow (`GC_DECIDER=shadow`, the default of
`scripts/watch-forever.sh`): on every decision it computes readiness and foresight and writes what it would do to
`.runs/foresight/`, but does not steer. The rules start from the move the language model proposes and correct it; the
model never sets a price or places an order (prices come from server quotes, the order is placed by code after an
unconditional yes). Kairos steered live earlier in the night (five live cycles in control: 10 of 10 open scenarios,
audit 0). On 29.11 the organizers changed the customer (it now compares the price with its budget). Kairos was refitted on 200,000 simulated conversations with the new customer. Live in shadow (11:39–13:16) it agreed
with the rules in 81 of 229 decisions; the disagreements were two situations. In 139 the customer wrote "this price is
above my budget" while no server quote was in the agent's memory (a reply to a price said before a watcher restart): the
rules stated the server's terms, Kairos would have answered. In every sampled case no sale was possible either way; the
difference was a duty: the price from the server, the stock check, and the counter that closes a repeated budget
objection politely. That is now hard rule H10, binding whoever picks. In 8 the customer said goodbye and Kairos wanted
one more answer; it now keeps the rules' move when the customer closed the conversation. After the fix (`5a48e82`) it
agreed in 10 of 11 live decisions, and offline on 20,000 fresh seeds Kairos deciding gets +0.63 ± 0.11 orders per 100
customers over the rules, no safety failure. The rules keep the wheel because a clean live run with the refitted Kairos
deciding needs a reset of the dev run, which holds the 303 orders. Switching is one variable
(`GC_DECIDER=control`), no code change. Details and what is honest to claim:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Map of the docs

| File | What it is |
|---|---|
| [docs/PITCH.md](docs/PITCH.md), [docs/DEMO.md](docs/DEMO.md) | What we say to the jury and the order of the demo |
| [docs/evidence/night-report.md](docs/evidence/night-report.md) | The night before submission: every live measurement, every fix, every incident (Russian) |
| [docs/STATUS.md](docs/STATUS.md) | The single state page: what works now, the checklist, who runs what (Russian) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Kairos on one page, for the jury |
| [AGENTS.md](AGENTS.md) | Rules for every coding agent in this repo |
| [TEAM.md](TEAM.md) | The team's inbox: requests, server task queue, organizers' answers (Russian) |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Running the judging watcher |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md) | Each organizer rule → the code that enforces it → the proof |
| [docs/api/REAL-CONTRACT.md](docs/api/REAL-CONTRACT.md), [docs/api/customer-engine.md](docs/api/customer-engine.md) | The real API and how the sandbox customer behaves |
| [docs/EXPLAINED-RU.md](docs/EXPLAINED-RU.md) | Everything in plain Russian |
| [docs/case/](docs/case/) | The official case slides and our notes from the briefing |
| [docs/evidence/](docs/evidence/) | Raw evidence behind every number above |
| [docs/archive/](docs/archive/) | Superseded plans and notes |
