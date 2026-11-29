# Numbers for the pitch

One snapshot, taken read-only from the organizers' server on 29.11.2026 at **13:54** (Istanbul), run `543d32f0`
(the 1,000-customer run the organizers opened at 10:28). Fresh numbers at any time: `node scripts/run-summary.js`.
"Sold" means an order the organizers' server confirmed (`confirmed_mock`).

Later, at **14:28**, the raw API responses were saved in [docs/evidence/live-2911/](../docs/evidence/live-2911/README.md):
305 orders, 69,420.40 USD confirmed, open scenarios 10 of 10, violations log empty.

## Sales

| | |
|---|---:|
| Orders (all server-confirmed) | **304** |
| Confirmed revenue | **68,871.40 USD** |
| Founder Pass (231.20 USD with the server's EARLY20 code) | 107 |
| Community Pass (169 USD) | 91 |
| Student Pass (89 USD) | 64 |
| Investor Pass (549 USD) | 42 |
| Seats left | Founder 21, Investor 23; Student and Community sold out |

## How many customers we persuaded

| Segment | Customers | Reached | Got a server quote | Said an unconditional yes | Bought |
|---|---:|---:|---:|---:|---:|
| Founders | 176 | 176 | 159 | 119 | 117 |
| Investors | 157 | 157 | 136 | 76 | 73 |
| Students | 157 | 153 | 135 | 115 | 64 |
| Operators | 510 | 177 | 136 | 98 | 50 |
| **All** | **1,000** | **663** | **566** | **408** | **304** |

- Of the customers reached, **45.9 % bought** and 61.5 % said yes.
- Segment is the customer, pass is what they bought: 117 founders bought 107 Founder Passes and 10 Community Passes,
  73 investors bought 42 Investor Passes and 31 Community Passes (their budget was below their own pass), 50
  operators bought Community, 64 students bought Student (at 13:54; total 91 Community).
- The 333 operators not reached were not contacted on purpose: their pass (Community) was sold out, so there was
  nothing to offer them.
- 104 customers said yes and have no order. 97 of them were told "sold out" because their written yes was answered
  about 50 minutes late (written replies were handled one at a time). Fixed at 14:00; see
  [HOW-IT-WORKS.md](HOW-IT-WORKS.md), section 6.

## Rules and quality

| | |
|---|---:|
| Entries in the organizers' violations log | **0** |
| Customers with two orders | **0** |
| Open scenarios (organizers' evaluator, `/dev/evaluate`, at 13:50) | **10 of 10**, policy 100 %, quote accuracy 100 % |
| Consent revocations / contacts on a revoked channel afterwards | 61 / **0** |
| Orders created without a customer approval recorded by the server | **0** of 304 |
| Amounts in our 1,183 written messages | only the server's prices (89, 169, 289, 549, 231.20, 57.80 USD) |
| Calls / WhatsApp sent / e-mails sent | 667 / 770 / 413 |
| Tasks handed to a person in the CRM since 10:28 | 196 (eligibility review 152, company invoice 44) |
| Offline tests in the repository (`npm test`, commit 9fe9754) | 1,273, all passing with the decider off |

## Effort saved

663 customers reached × 15 minutes of a sales person's time = **165.75 hours** (the 15 minutes is our assumption for
one call, its summary and the CRM update; it is not measured).
