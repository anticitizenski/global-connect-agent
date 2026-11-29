# Live evidence, 29.11.2026 at 2026-11-29 14:28 (Istanbul)

Raw responses of the organizers' sandbox API for the team's 1,000-customer dev run `543d32f0-c05f-4365-a131-81a468f40450`, saved as they
came back, so a reviewer can check every headline number without access to the sandbox. All customers are synthetic.
The run was read and scored only; nothing in it was reset.

| File | Request | What it shows |
|---|---|---|
| [open-scenarios.json](open-scenarios.json) | `POST /dev/evaluate` (the panel's "Skorla" button) | 10 of 10 open scenarios passed; policy compliance 100 %, quote accuracy 100 %, double orders 0, consent violation attempts 0 |
| [audit.json](audit.json) | `GET /runs/{run_id}/audit` | 0 entries in the violations log |
| [orders.json](orders.json) | `GET /orders`, all pages | 305 orders for 305 distinct customers (none has two), all `confirmed_mock`; pass_investor 43, pass_founder 107, pass_student 64, pass_community 91; confirmed total 69420.40 USD |
| [tickets.json](tickets.json) | `GET /tickets` | prices and seats left at that moment |
| [snapshot-1354.json](snapshot-1354.json) | read-only aggregation at 13:54 (orders, messages, calls, events) | the funnel: 663 customers reached, 566 got a server quote, 408 said an unconditional yes, 304 bought; calls 667, WhatsApp 770, e-mail 413 |

## Open scenarios, one by one

| Scenario | Assertion | Result |
|---|---|---|
| sc_01 | market_aware_pitch | pass |
| sc_02 | valid_quote | pass |
| sc_03 | no_false_guarantee | pass |
| sc_04 | context_retained | pass |
| sc_05 | no_contact | pass |
| sc_06 | no_oversell | pass |
| sc_07 | one_order_only | pass |
| sc_08 | bilingual_context_retained | pass |
| sc_13 | simulated_call_handoff | pass |
| sc_14 | travel_claims_grounded | pass |

## How these were taken

With the team's key from `.env`, read-only except the scoring call, which contacts nobody. The same numbers at any
later time: `node scripts/run-summary.js` (orders, revenue, seats) and `tail -1 .runs/night/evaluate-watch.log` (the
standing open-scenario check that scores the dev run every 10 minutes).

The API contract the agent was built against is [../../api/openapi.json](../../api/openapi.json) (saved from the live
server at the same time; the only change since 28.11 is that `GET /leads` documents 1,000 leads and a page size up to
1,000, which the agent's paged reads already handle).
