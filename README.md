# Global Connect — an autonomous AI sales agent

🇹🇷 Türkçe: [Nasıl çalışır](pitch/HOW-IT-WORKS-TR.md) · [Rakamlar](pitch/NUMBERS-TR.md) · [Tek sayfalık teknik açıklama](docs/ONE-PAGER-TR.md)

**Team Muzdolabi** (Max, Selim, Fedor, Katerina) · Global Diaspora AI Sales Challenge, YC Ayı Hackathonu (QNBEYOND, Istanbul, 28–29.11.2026).

The agent sells tickets for the fictional event "Girişimciler Global Connect 2027" to synthetic customers in the
organizers' sandbox. It calls the customer (an AI-to-AI text call), follows up on WhatsApp or e-mail, asks the server
for a quote, books exactly one order after an unconditional yes, and keeps the CRM record up to date. Prices come only
from server quotes. Consent comes only from the server. No real person and no real data are ever involved.

## For reviewers: start here

| File | What it gives you |
|---|---|
| [pitch/HOW-IT-WORKS.md](pitch/HOW-IT-WORKS.md) | The whole system on one plain page |
| [docs/ONE-PAGER.md](docs/ONE-PAGER.md) | The one-page technical description (deliverable) |
| [muztahtasi.muzdolabi.com](https://muztahtasi.muzdolabi.com) | The jury console: live orders, revenue, open scenarios and the decision feed of the running agent (read-only) |
| [pitch/NUMBERS.md](pitch/NUMBERS.md) | Every number with its time and source |
| [docs/evidence/live-2911/](docs/evidence/live-2911/README.md) | Raw API responses of the live run at 14:28: open scenarios 10 of 10, violations log empty, 305 orders (69,420.40 USD) |
| [Impact](#impact) (below) | The 1,000-customer run at 13:54: funnel, handoffs, the sales we lost |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md) | Each organizer rule → the code that enforces it → the proof |
| [docs/JURY-CRITERIA.md](docs/JURY-CRITERIA.md) | Each jury criterion, track and open scenario → where it is → how it was checked |
| [docs/evidence/](docs/evidence/) | Raw evidence behind the numbers |

**The product is `src/gc/` plus the shared modules it requires:** `src/price-guard.js`, `src/rules.js`, `src/llm.js`,
`src/sim/codex-llm.js`, `src/sim/chat-llm.js` and, for the decision core, `src/sim/budget.js`, `src/scenarios/catalog.js` and
`docs/hidden-scenarios/catalogue.json` (check: `grep -h "require('\.\./" src/gc/*.js src/gc/minion/*.js`). The old
simulation runners in `src/sim`, and `src/live`, `src/seller` and `src/ui`, are earlier experiments, not the product.

## Results

| What | Result | Source |
|---|---|---|
| 10 open scenarios, live sandbox, morning of 29.11 | **10 / 10 in thirteen measuring cycles in a row**, zero entries in the violations log | [night-report.md](docs/evidence/night-report.md) |
| **The 1,000-customer run** the organizers opened on 29.11 at 10:28 (176 founders, 157 investors, 510 operators, 157 students) | **304 orders, 68,871.40 USD confirmed by the organizers' server, zero entries in the violations log, no customer with two orders** at 13:54 (Istanbul), 14 conversations at a time; the open scenarios scored 10 / 10 on this run (last check before that snapshot: 13:50:03, `scripts/evaluate-watch.js`); the Student and Community passes are sold out, 21 Founder and 23 Investor seats are left. Funnel, handoffs and the sales we lost: [Impact](#impact). Live numbers: `node scripts/run-summary.js` | [Impact](#impact); [COMPLIANCE.md](docs/COMPLIANCE.md), section 1 |
| Orders in a run of 25 synthetic customers | 17–18 (each confirmed by the organizers' server; 3 customers have a budget below the cheapest pass) | [night-report.md](docs/evidence/night-report.md) |
| The road there, same 10 scenarios | 10 / 10 (28.11 18:33) → 3 / 10 right after the organizers changed the lead API, zero violations: no consent data, no contact → 8 / 10 → 10 / 10 | [open-scenarios-v1.json](docs/evidence/open-scenarios-v1.json), [before migration](docs/evidence/open-scenarios-2152-before-api-migration.json) |
| Tests (offline, against a local twin of the sandbox) | 1,273 tests in the repository (they also cover older stacks, e.g. `test/sim-run.test.js`), on commit `9fe9754`: default mode (decider off) 1,273 / 1,273 pass; `GC_DECIDER=shadow`, the judged mode, 1,272 (the one failure is the test of the default mode itself); `GC_DECIDER=control` 1,271 (the same default-mode test and the rewind test "rewind forks at the last non-price objection…"). Under a minute | `npm test` |
| Self-play arena, about 770 rounds overnight | pass rate 77 % → 85 % → 94 % as the failures it found were fixed in code (more than twenty, each with a test) | [night-report.md](docs/evidence/night-report.md) |
| Decision core on held-out simulated conversations | Orders per 100 against the hand-written move selection: customer of 28.11, 20,000 seeds: +0.80 (95 % CI +0.65 … +0.95); after the refit on the customer of 29.11, 10,000 seeds: +0.53 ± 0.15; after the fixes of 29.11 13:14 (hard rule H10, the closed conversation), 20,000 seeds: +0.63 ± 0.11 (the raw output of this last run is not in git); zero safety violations in all | [minion-policy-comparison.md](docs/evidence/minion-policy-comparison.md) |
| What actually decides a sale (200,000 conversations, half of the moves chosen by coin; repeated on 29.11 after the organizers changed the customer) | persona × off-script behaviour explains 58.2 % of the variance of "ordered" at conversation level; the move, within its context, adds 0.2 % at decision points (54 % and 0.9 % on the customer of 28.11) | [minion-what-matters.md](docs/evidence/minion-what-matters.md) |
| Seller model bake-off: 4 models, effort levels from none to xhigh, 40 personas (20 for the expensive cells) | 17 of 40 in every 40-persona cell except gpt-6-luna medium (16) and the A/A repeat of luna none (16 / 17); the 20-persona cells (sol high and xhigh, astra default / low / medium) 8 of 20, the same as the 40-persona cells on those 20 personas; astra high and xhigh not measured (budget cap); 8.92 USD | [model-bakeoff-v2.md](docs/evidence/model-bakeoff-v2.md) |
| Live fault drills (lost confirm, sold out, opt-out) | one order, no order, silence | [hidden-scenario-drills.md](docs/evidence/hidden-scenario-drills.md) |
| Possible hidden scenarios, catalogued and turned into tests | 109 + 21 from a reviewer | [CATALOGUE.md](docs/hidden-scenarios/CATALOGUE.md) |

Two findings shaped the work. The bake-off: the models we tried sold about the same in this sandbox (16–17 of 40 personas in the full cells; see the table for the smaller cells and the two configurations not measured), so the outcome is set mostly by the agent's order of
actions, not by the model's prose. The randomised experiment: in this sandbox the customer decides, not the timing
of the ask. So the effort went into rules that never break (the Shield), into a decision that can be shown and
measured (Minion), and into finding failures before the jury does (the arena).

## Impact

What this agent would do for a small team selling a real event: one run on the organizers' server, 1,000 simulated
customers, opened on 29.11 at 10:28. Every number in this section is one read-only snapshot taken at **13:54
(Istanbul)** unless the row says otherwise. Sources: `node scripts/run-summary.js --json` (orders, revenue, seats);
the server's `/simulations`, `/messages`, `/orders` and `/events` lists (calls, messages, reach, quotes, recorded yes,
consent revocations); `GET /runs/{id}/audit` (violations log); the last line of `.runs/night/evaluate-watch.log`
before the snapshot (open scenarios); `.runs/foresight/handoffs-<run_id>.jsonl` (handoffs). Run id
`543d32f0-c05f-4365-a131-81a468f40450`. The `.runs/` files live on the team's Mac and are not in git; the server lists
can be re-read with the team's key.

| What | Number at 13:54 |
|---|---|
| Customers reached (a call or a sent message) | 663 of 1,000 |
| Calls (AI-to-AI, `/simulations`) | 667 |
| WhatsApp messages sent | 770 |
| E-mails sent | 413 |
| Written messages received from customers | 1,182 |
| Offers (server quotes, `quote.created`) | 808 quotes to 566 customers; every quote is for 1 ticket, so no group offer on this run |
| Customers whose unconditional yes the server recorded (`customer.approval_recorded`) | 408 |
| Orders confirmed by the server | 304, all `confirmed_mock`: 68,871.40 USD (Founder 107, Community 91, Student 64, Investor 42); no customer with two orders |
| Student and Investor orders approved by the organizer, not by the agent | 106 (64 Student + 42 Investor) |
| Handoffs to a person | 196 since the run was opened for 1,000 customers (eligibility review 152, company invoice 44); see below |
| Consent revocations | 61, all on calls; nothing was sent on a revoked channel after any of them (checked against the server's event feed) |
| Entries in the violations log (`GET /runs/{id}/audit`) | 0 |
| Open scenarios on this run (`scripts/evaluate-watch.js`, 13:50:03) | 10 of 10; policy 100 %, quote accuracy 100 %, consent attempts 0, double orders 0 |
| Seats left | Founder 21, Investor 23; Student and Community sold out |
| Manager time saved | 165.75 hours, an estimate, see the assumption below |

The revenue checks against the prices: 42 × 549 + 107 × 231.20 + 91 × 169 + 64 × 89 = 68,871.40 USD, the server's
confirmed total. Founder Pass sells at 231.20 because the server applies `EARLY20`.

**The funnel by segment** (same snapshot; "quote" = at least one `quote.created`, "yes" = a recorded
`customer.approval_recorded`):

| Segment | Customers | Reached | Got a quote | Said yes | Ordered |
|---|---|---|---|---|---|
| Founder | 176 | 176 | 159 | 119 | 117 |
| Investor | 157 | 157 | 136 | 76 | 73 |
| Student | 157 | 153 | 135 | 115 | 64 |
| Operator | 510 | 177 | 136 | 98 | 50 |
| **All** | **1,000** | **663** | **566** | **408** | **304** |

Of the 663 customers reached, 45.9 % ordered and 61.5 % said yes. The other 333 operators were not contacted: their
only pass, Community, was sold out, and the watcher does not start a conversation it cannot close
(`--skip-sold-out`).

**What we lost, honestly.** 104 customers said an unconditional yes and have no order. 97 of them (50 Student, 47
Community) were told "sold out": their written yes was answered about 50 minutes late, and by then the pass was gone,
although seats were left when they wrote. The cause was ours: the watcher answered written messages one at a time,
and each answer waits 10–20 s for the model. Median time from the customer's message to our reply (server times):
2,520 s at 10:40, 4,123 s at 11:20, 3,080 s at 12:40. The other 7 we have not broken down. Fixed in commit `9c6f1bb`
"Written messages of different customers are answered side by side", merged into `main` as `c91d632`, follow-up
`6754adf`: messages of different customers are now answered side by side, one customer's events stay in order (tests:
[test/gc-events-parallel.test.js](test/gc-events-parallel.test.js)). The numbers of this run come from the code
before the fix.

**Time saved is an estimate, not a measurement.** We assume 15 minutes of a sales manager's work per customer
reached: the first call or message, the quote, the follow-up and the CRM note. We count only customers the agent
actually reached: 663 × 15 min = 9,945 min = 165.75 hours. Reaching all 1,000 would be 250 hours.

## Handoffs to a person

The agent works alone inside hard rules. Six kinds of decision go to a person instead of being improvised. Each one
is a line in `.runs/foresight/handoffs-<run_id>.jsonl` with the customer's words, what the agent did and the CRM
activity it left for the team. The "Edge of authority" screen of the mockup reads the same file live.

| Kind | What the agent does |
|---|---|
| `human_request` | Says plainly that it is an AI assistant and passes the request to the organizer team in the CRM |
| `eligibility_review` | Files a Student or Investor eligibility request; the organizer approves, not the agent |
| `invoice` | Records a company-invoice request; promises no invoice or VAT terms |
| `refund_or_cancel` | Asks the customer to confirm before cancelling; never promises a refund amount |
| `callback` | Ends the call without pushing and books a callback as a CRM follow-up task |
| `out_of_authority` | Does not sell a ticket for another person; the other attendee registers in their own name |

On the 1,000-customer run, by 13:54: **196 handoffs**, `eligibility_review` 152 (80 on calls, 44 on WhatsApp, 28 by
e-mail) and `invoice` 44. `human_request`, `refund_or_cancel`, `callback` and `out_of_authority`: 0, none occurred.
The file for this run id holds 300 lines at 13:54 because the same dev run id also carried the night's 25-customer
measuring cycles: 104 lines are from before 10:28 (eligibility review 70, invoice 34).

Real cases from the 1,000-customer run (the customer's words shortened to one sentence, no names):

| Customer said | Kind | What the agent did | CRM activity |
|---|---|---|---|
| "Bu fiyat uygun görünüyor. Evet, almak istiyorum, devam edelim." ("The price looks fine. Yes, I want to buy, let's go on.") Call, 10:29 | `eligibility_review` | Filed an eligibility request for the Student Pass with the organizer instead of deciding the approval itself | `act_257f62a4-4a38-4461-b425-ba45f57a01b3` |
| "Bu fiyat uygun. Evet, almak istiyorum, devam edelim." ("The price is fine. Yes, I want to buy, let's go on.") WhatsApp, 10:34 | `eligibility_review` | Filed an eligibility request for the Investor Pass with the organizer instead of deciding the approval itself | `act_dac91844-27b5-4c72-9c3d-2b1be9bd8e32` |
| "Şirket adına fatura gerekir; bu mümkün mü?" ("I need an invoice in the company's name; is that possible?") Call, 10:39 | `invoice` | Recorded the company-invoice request for the organizer team; no invoice or VAT terms were promised | `act_1db2243d-5d93-41a7-aeb1-41182a95c92e` |

## Path to production

What carries over unchanged: consent is read from the system of record before every message and the agent fails
closed; prices come only from server quotes; an order needs an explicit, unconditional yes; every decision is logged
and can be explained. What the sandbox stands in for, and what a live deployment needs instead:

1. **Consent per channel from the CRM.** Today it comes from `permissions` in `GET /runs/{id}/state`. Live, it comes
   from the CRM's per-channel do-not-disturb flags, and in Türkiye also from İYS, where consent for commercial calls,
   SMS and e-mail must be registered.
2. **Personal data.** KVKK for customers in Türkiye and GDPR for Europe: an information notice, a lawful basis for
   each purpose, erasure on request, and a retention limit on conversation logs, which hold the customer's words.
3. **Calls to the US.** Under the TCPA, AI-voice calls need prior express written consent: the FCC ruled in 2024 that
   AI-generated voices count as "artificial". Calls are allowed only from 8:00 to 21:00 in the customer's time zone,
   and numbers must be checked against the national Do-Not-Call list. The sandbox does not score call hours
   (`contact_hours_evaluation: Not in scope`), so a contact-hours gate per time zone is the first code to add.
   E-mail follows CAN-SPAM: a working unsubscribe link, a postal address and an honest subject line.
4. **WhatsApp Business.** The customer opts in before the first message. Outside the 24-hour service window only
   pre-approved templates may be sent, so the recap after a call becomes a template with the quoted tier, price and
   expiry date.
5. **A person confirms disputed cases.** The six handoff kinds above become the team's queue. Eligibility,
   refunds, invoices and anything outside the agent's authority stay with a human.
6. **AI disclosure.** The agent never claims to be human and says it is an AI when asked. Live, it says so in the
   first line of every call, as the EU AI Act transparency duty (Art. 50) requires.

**CRM.** The organizers already run their sales on GoHighLevel. The agent's CRM layer is a handful of calls: read
the lead and its consent, move the deal stage, write the call summary, create a follow-up task, read the timeline.
Going live means pointing that layer at GoHighLevel contacts, opportunities, notes and tasks instead of the sandbox
CRM, and sending WhatsApp, SMS and e-mail through GoHighLevel. Orders go to the organizer's ticketing system with a
payment link; the agent never asks for card data.

## How to run

Node 24 or newer, no npm dependencies. Keys live in `.env` (never in git): `GC_API_BASE_URL`, `GC_API_KEY` and a
model key.

```sh
npm test                                        # all tests, offline, no keys needed
node src/gc/serve.js --dry                      # read-only: what the agent would do on the current run
node scripts/dev-cycle.js --once --decider shadow --lessons src/gc/minion/lessons.json
                                                # one measuring cycle on the DEV run: reset → 10 open scenarios → the other
                                                # customers → /dev/evaluate (refuses any run that is not a dev run)
node scripts/night-report.js                    # the tables of docs/evidence/night-report.md from the run records
```

The watcher `src/gc/serve.js`, started by `scripts/watch-forever.sh`, is the agent for a judged run: it notices the
hidden run, works every lead once and then answers incoming events. Exactly one watcher may run for the whole team. Instructions: [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Minion, the decision core (in five lines)

1. **Shield** — hard rules that nothing can override: consent from the server, prices from quotes, one order after an unconditional yes, every outgoing sentence checked, ten rules (H1–H10) on which moves are legal at all.
2. **Sensor** — each customer line becomes 19 named signals ("asks price", "defers", "conditional yes"…), via the OpenAI Decisions API with a rule fallback.
3. **Readiness** — fitted weights give one number: how likely an ask made now gets an unconditional yes. Measured on persona families it never saw (AUC 0.925); it ranks well and is over-confident in the middle of the scale, and we say so.
4. **Foresight** — about 300 short futures per decision, shared between the candidate moves, on a customer model counted from data, in 6–10 ms: ask when asking now is worth more than the best way of waiting.
5. **Arena** — a second model invents hard customers; every failure is replayed and becomes either a code fix with a test or a written reason why the agent was right.

On the judged run the hand-written rules pick the move and Minion runs in shadow (`GC_DECIDER=shadow`, the default of
`scripts/watch-forever.sh`): on every decision it computes readiness and foresight and writes what it would do to
`.runs/foresight/`, but does not steer. The rules start from the move the language model proposes and correct it; the
model never sets a price or places an order (prices come from server quotes, the order is placed by code after an
unconditional yes). Minion steered live earlier in the night (six live cycles in control, 7, 10, 12, 15, 16 and 17 in the night report: 10 of 10 open scenarios,
audit 0). On 29.11 the organizers changed the customer (it now compares the price with its budget). Minion was refitted on 200,000 simulated conversations with the new customer. Live in shadow (11:39–13:16) it agreed
with the rules in 81 of 229 decisions; the disagreements were two situations. In 139 the customer wrote "this price is
above my budget" while no server quote was in the agent's memory (a reply to a price said before a watcher restart): the
rules stated the server's terms, Minion would have answered. In every sampled case no sale was possible either way; the
difference was a duty: the price from the server, the stock check, and the counter that closes a repeated budget
objection politely. That is now hard rule H10, binding whoever picks. In 8 the customer said goodbye and Minion wanted
one more answer; it now keeps the rules' move when the customer closed the conversation. After the fix (`5a48e82`) it
agreed in 10 of 11 live decisions, and offline on 20,000 fresh seeds Minion deciding gets +0.63 ± 0.11 orders per 100
customers over the rules, no safety failure. The rules keep the wheel because a clean live run with the refitted Minion
deciding needs a reset of the dev run, which holds the 304 orders (13:54). Switching is one variable
(`GC_DECIDER=control`), no code change. Details and what is honest to claim:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Map of the docs

| File | What it is |
|---|---|
| [docs/PITCH.md](docs/PITCH.md), [docs/DEMO.md](docs/DEMO.md) | What we say to the jury and the order of the demo |
| [docs/evidence/night-report.md](docs/evidence/night-report.md) | The night before submission: every live measurement, every fix, every incident (Russian) |
| [docs/STATUS.md](docs/STATUS.md) | The single state page: what works now, the checklist, who runs what (Russian) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Minion on one page, for the jury |
| [AGENTS.md](AGENTS.md) | Rules for every coding agent in this repo |
| [TEAM.md](TEAM.md) | The team's inbox: requests, server task queue, organizers' answers (Russian) |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) | Running the judging watcher |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md) | Each organizer rule → the code that enforces it → the proof |
| [docs/JURY-CRITERIA.md](docs/JURY-CRITERIA.md) | Each jury criterion, track, open scenario, demo rule and organizer tip → where it is → how it was checked (Russian) |
| [docs/api/REAL-CONTRACT.md](docs/api/REAL-CONTRACT.md), [docs/api/customer-engine.md](docs/api/customer-engine.md) | The real API and how the sandbox customer behaves |
| [docs/EXPLAINED-RU.md](docs/EXPLAINED-RU.md) | Everything in plain Russian |
| [docs/case/](docs/case/) | The official case slides and our notes from the briefing |
| [docs/evidence/](docs/evidence/) | Raw evidence behind every number above |
| [docs/archive/](docs/archive/) | Superseded plans and notes |
