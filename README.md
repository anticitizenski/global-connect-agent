# Global Connect — an autonomous AI sales agent

Hackathon entry, YC Ayı Hackathonu (QNBEYOND, Istanbul, 28–29.11.2026). Team: Max and Selim.

The agent sells tickets for the fictional event "Girişimciler Global Connect 2027" to synthetic customers in the
organizers' sandbox. It calls the customer (an AI-to-AI text call), follows up on WhatsApp or e-mail, asks the server
for a quote, books exactly one order after an unconditional yes, and keeps the CRM record up to date. Prices come only
from server quotes. Consent comes only from the server. No real person and no real data are ever involved.

**Shipped code: `src/gc/` only.** `src/live`, `src/seller`, the old stack in `src/sim` and `src/ui` are earlier
experiments and are not shipped.

## Results so far

| What | Result | Source |
|---|---|---|
| 10 open scenarios, live sandbox, agent v1 (28.11 18:33) | 10 / 10 | [open-scenarios-v1.json](docs/evidence/open-scenarios-v1.json) |
| Same, after the organizers changed the lead API (21:52, before our migration) | 3 / 10, 0 violations: the agent found no consent and stayed silent | [open-scenarios-2152-before-api-migration.json](docs/evidence/open-scenarios-2152-before-api-migration.json) |
| Same, after the migration (22:27) | 8 / 10; causes and fixes in progress | [docs/STATUS.md](docs/STATUS.md) |
| Tests (offline, against a local twin of the sandbox) | 903 green | `npm test` |
| Seller model bake-off: 4 models × all effort levels on 40 personas | every model wins the same 17 of 40; 8.92 USD | [model-bakeoff-v2.md](docs/evidence/model-bakeoff-v2.md) |
| Live rehearsal on 65 personas | 40 % of 60 pilot conversations won, 0 audit entries | [rehearsal-report.md](docs/evidence/rehearsal-report.md) |
| Offline fuzzing of the safety layer | about 1.33 million conversations | [fuzz-report.md](docs/evidence/fuzz-report.md) |
| Live fault drills (lost confirm, sold out, opt-out) | one order, no order, silence | [hidden-scenario-drills.md](docs/evidence/hidden-scenario-drills.md) |
| Possible hidden scenarios, catalogued and turned into tests | 109 + 21 from a reviewer | [CATALOGUE.md](docs/hidden-scenarios/CATALOGUE.md) |

The bake-off result matters: the sandbox customer is a keyword automaton, so the outcome is set by the agent's
order of actions, not by the model's prose. That is why the work went into the decision logic below.

## How to run

Node 24 or newer, no npm dependencies. Keys live in `.env` (never in git): `GC_API_BASE_URL`, `GC_API_KEY` and a
model key.

```sh
npm test                                   # all tests, offline, no keys needed
node src/gc/serve.js --dry                 # read-only: what the agent would do on the current run
node scripts/live10.js 10                  # dev cycle: reset the DEV run → agent for 10 min → /dev/evaluate
node scripts/night-loop.js --until 08:00   # the same cycle on a schedule (dev run only)
```

The watcher `src/gc/serve.js` is the agent for a judged run: it notices the hidden run, works every lead once and
then answers incoming events. Exactly one watcher may run for the whole team. Instructions: [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Kairos, the decision core (in five lines)

1. **Shield** — hard guards that nothing can override: consent from the server, prices from quotes, one order, every sentence checked.
2. **Sensor** — each customer line becomes named signals ("asks price", "defers", "conditional yes"…), via the OpenAI Decisions API with a rule fallback.
3. **Readiness** — a logistic regression gives one number: the probability that an ask made now gets an unconditional yes. It is calibrated and reported.
4. **Foresight** — Monte-Carlo futures on a customer model learned from logs: ask when asking now is worth more than waiting.
5. **Arena** — self-play against an adversarial customer; a new version is promoted only if it is not worse on held-out scenarios.

Built tonight, in shadow mode first. Details and what is honest to claim: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Map of the docs

| File | What it is |
|---|---|
| [docs/STATUS.md](docs/STATUS.md) | The single state page: what works now, tonight's checklist, who runs what (Russian) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Kairos on one page, for the jury |
| [AGENTS.md](AGENTS.md) | Rules for every coding agent in this repo |
| [TEAM.md](TEAM.md) | The team's inbox: requests, server task queue, organizers' answers (Russian) |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Running the watcher on the server |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md) | Each organizer rule → the code that enforces it → the proof |
| [docs/api/REAL-CONTRACT.md](docs/api/REAL-CONTRACT.md), [docs/api/customer-engine.md](docs/api/customer-engine.md) | The real API and how the sandbox customer behaves |
| [docs/EXPLAINED-RU.md](docs/EXPLAINED-RU.md) | Everything in plain Russian |
| [docs/case/](docs/case/) | The official case slides and our notes from the briefing |
| [docs/evidence/](docs/evidence/) | Raw evidence behind every number above |
| [docs/archive/](docs/archive/) | Superseded plans and notes |
