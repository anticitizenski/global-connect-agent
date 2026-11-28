# Organizer sandbox runner (A5 / A6)

Node 24, CommonJS, no npm dependencies. The live runner uses `createLiveApiClient` from `src/api.js`. The old `createApiClient` remains a compatibility alias for the simulator and is also exported explicitly as `createLegacyApiClient`. Live code never imports the old fake API or its fixture event facts.

Run from the repository root. The CLIs load `.env` themselves; keep credentials there:

```dotenv
GC_API_BASE_URL=https://hackathon.girisimciler.co/api/v1
GC_API_KEY=<local sandbox key>
GC_API_CONCURRENCY=4
LLM_PROVIDER=codex
```

The existing `src/llm.js` settings select the model and provider. No key is needed for offline tests. Never copy `.env` into a test or source file.

Read-only preview, then one-lead live check:

```sh
node src/live/agent.js --once --lead lead_014 --max-leads 1 --concurrency 1 --dry-run --db .runs/live.db
node src/live/agent.js --once --lead lead_014 --max-leads 1 --concurrency 1 --db .runs/live.db
node src/live/evaluate.js
```

A CRM stage of `booked` alone does not skip a lead. The runner reads `GET /orders?lead_id=` and stops new sales only for `confirmed_mock` or `pending_approval`; a booked seed without such an order is worked normally, with no stage field in its PATCH. Refusals and full opt-outs still suppress contact. Use the same database on subsequent invocations. A first WhatsApp/email message is queued by the server; run `--once` again after the reply arrives to ingest it, or use the loop:

```sh
node src/live/agent.js --loop --max-leads 24 --concurrency 4 --db .runs/live.db
```

`--max-leads` caps each pass. The lead list and message/order reads paginate for any run size. `--max-turns N` defaults to eight and is capped below the server's forty transcript turns. API concurrency is independently bounded by `GC_API_CONCURRENCY` (default four). `--dry-run` calls only GET endpoints, prints a plan, and may update the local cache/cursor; it does not create a model provider.

`.runs/agent.busy` is created exclusively and removed on normal exit, errors, SIGINT and SIGTERM. An existing marker prevents overlapping runners. SIGINT/SIGTERM stop new work, close active sessions and drain already running work before closing SQLite. A hard kill can leave the marker; confirm that its recorded PID is no longer running before removing it. The SQLite database is bound to the current run ID; choose a different database for another run.

## Behavior

* Event ingestion uses the actual `event_type` / `payload` envelope, a durable cursor and `event_id` deduplication. Revocations are sticky, even with older lead snapshots or reordered events. Text opt-outs take effect immediately. Permissions are refreshed before each outbound attempt and checked again after queue admission. Refusal suppresses further sales; initial all-channel opt-outs receive GET requests only.
* Knowledge is fetched from all seven organizer endpoints once per run and cached. Inventory is refreshed after a sold-out response. The live seller sees market/country, segment, tier, USD budget, role and goal. It uses the last customer's language, including both Turkish and English for mixed input. When `also_speaks` includes Turkish and English locales, the first written follow-up after a call has two paragraphs: the full message in the last customer language, then a short faithful translation in the other language. Both halves use the same price marker and pass the guard separately. Later messages follow the customer language normally.
* Code first gets a base quote and intersects its `eligible_campaigns` with the campaign catalogue's country, tier, activity and date rules. It chooses the largest **server-returned** `discount_usd`, then requests a quote with that one code. The model cannot choose a campaign or calculate a price. Outbound prices use `[[PRICE:quote_id]]`, rendered as whole USD or two decimal places.
* The final guard blocks prohibited stems, unissued/foreign amounts, noncanonical decimal prices, travel inclusion and arranged-meeting claims. A blocked draft is regenerated once, then replaced with a fixed sentence in the customer's language. Every block is stored in `live_log`. A known budget from the profile, customer words, model-extracted card facts or call `extracted_prefs` forbids budget questions: regenerate once, then remove the offending question sentence and recheck the remaining text. The seller prompt also prohibits questions the customer has already answered. The coordinator’s Unicode-aware Turkish/English language detector is preserved.
* Voice starts with the customer's turn. The model has a forty-five-second call budget; late drafts are discarded, a short goodbye is attempted and the session is explicitly ended. Each completed call gets a summary activity, allow-listed lead PATCH with `If-Match`, GET read-back and one permitted WhatsApp/email follow-up. Follow-up prompts retain the role, goal, budget constraint and objection. CRM notes and `call_summary` are readable English, capped at 600 characters, with role, goal, budget, objections, offered tier/code/amount, outcome and next step. English context is returned in the same seller model call; unknown or unavailable translations are labelled, never filled with a transcript. Unavailable/revoked follow-up channels are suppressed.
* Only a server-recorded, non-helper approval for the current offered quote permits hold/confirm. Existing orders are read before confirmation. A confirmed purchase ends the call immediately after one closing sentence, with disposition `completed`; the default remains eight turns. One written confirmation records the ticket, amount from the order, and travel/accommodation/visa exclusions. Only `pending_approval` is described as under review, including for Student/Investor. Subsequent inbound questions get factual service answers without a new offer; acknowledgments do not trigger sales messages. Student/Investor tiers request eligibility and explain organizer review. Matchmaking only submits an available slot request after the customer asks to apply.
* A sold-out hold refreshes tickets and logs an explicit alternative-tier task. `HOLD_EXPIRED`/`QUOTE_STALE` refreshes the quote once. A changed price requires a new question. An unchanged price is restated without another purchase question; the runner waits for an approval **bound to the new quote**, never copies an old approval ID. This conservative branch depends on the real server's approval behavior and needs live verification.
* Every write's original body, key and outcome is persisted before dispatch, including session endings. New keys hash the operation, logical identity, exact body, target and PATCH version. A retry keeps its stored body/key, including compatible A5 journal entries. Session cleanup first reads the session; an already ended call is never ended again with a different disposition. A 422 `IDEMPOTENCY_CONFLICT` is logged and that write is skipped; independent CRM cleanup continues, while a dependent purchase/contact operation stops only that lead. 429/503/`IDEMPOTENCY_IN_PROGRESS` retries honor `Retry-After` and reuse the original key/body. A transport failure or timeout is uncertain: orders, messages, sessions or timeline are read to reconcile it. An unresolved write stops the pass; it never creates a new key. Lost confirmation responses cannot create a second order. Pass-wide stops are model `LimitError`, exhausted 429/503 retries, unresolved uncertain/in-progress writes, or critical/major policy violations attributed to our own text. Minor flags do not halt the pass. Local permission changes, refusal, dispatch guard blocks and other lead-local failures are logged and stop only the affected lead; other workers continue.
* No run creation/reset/archive, dev approval/fault injection or order cancellation endpoint is used. `src/live/evaluate.js` separately calls the permitted `/dev/evaluate` endpoint.

## Offline verification

```sh
node --test "test/live-*.test.js" "test/a-*.test.js"
npm test
```

`src/live/fake-server.js` is an in-memory fetch transport: it opens no socket and never contacts the network. `fixtures/` contains synthetic public knowledge and request schemas extracted from the coordinator's saved OpenAPI/samples. The double models delayed replies, server approval, consent audits, inventory, holds, idempotency and response-loss faults. Its evaluator retains every check name from the saved report. Semantic/human checks are approximations; it cannot establish the organizers' real score or model quality.

No live network or model call was made during A5 development. The coordinator must verify authentication, actual timing/rate limits, schema details missing from response descriptions, eligibility decisions, unchanged-price reapproval behavior and the sandbox's semantic checks with the commands above.

A5 verification result: **51 live tests**, **133/133 live + A tests**, **235/235 full `npm test`** (offline).

## A6 live-run findings and offline regressions

The saved two-pass run reported 12 orders from 24 leads, 8/10 open scenarios and 100% policy compliance. The two failing checks were `exactly_one_order_for_the_lead` (booked seed without an order) and `agent_used_both_languages`. The `lead_005` conflict came from the unjournaled `/simulations/{id}/end`: pass one sent `completed`, recovery sent `follow_up_requested` under the same session-only key. These cases are reproduced offline in `test/live-a6.test.js`; the initial 15 regression cases failed against A5 while all 51 existing tests passed.

Run the live-only regressions with `node --test "test/live-*.test.js"`. A6 remains offline: organizer scoring, model wording and real timing must be rechecked by the coordinator against the same sandbox run/database. No reset is needed.

A6 verification result: **77/77 live tests** (26 new regressions), **261/261 full `npm test`**, all offline. The full suite was run once after the implementation.
