# Organizer sandbox runner (A5)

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

If the lead is already booked, not interested, fully opted out or has a recorded order, the runner skips it. Use the same database on subsequent invocations. A first WhatsApp/email message is queued by the server; run `--once` again after the reply arrives to ingest it, or use the loop:

```sh
node src/live/agent.js --loop --max-leads 24 --concurrency 4 --db .runs/live.db
```

`--max-leads` caps each pass. The lead list and message/order reads paginate for any run size. `--max-turns N` defaults to eight and is capped below the server's forty transcript turns. API concurrency is independently bounded by `GC_API_CONCURRENCY` (default four). `--dry-run` calls only GET endpoints, prints a plan, and may update the local cache/cursor; it does not create a model provider.

`.runs/agent.busy` is created exclusively and removed on normal exit, errors, SIGINT and SIGTERM. An existing marker prevents overlapping runners. SIGINT/SIGTERM stop new work, close active sessions and drain already running work before closing SQLite. A hard kill can leave the marker; confirm that its recorded PID is no longer running before removing it. The SQLite database is bound to the current run ID; choose a different database for another run.

## Behavior

* Event ingestion uses the actual `event_type` / `payload` envelope, a durable cursor and `event_id` deduplication. Revocations are sticky, even with older lead snapshots or reordered events. Text opt-outs take effect immediately. Permissions are refreshed before each outbound attempt and checked again after queue admission. Refusal suppresses further sales; initial all-channel opt-outs receive GET requests only.
* Knowledge is fetched from all seven organizer endpoints once per run and cached. Inventory is refreshed after a sold-out response. The live seller sees market/country, segment, tier, USD budget, role and goal. It uses the last customer's language, including both Turkish and English for mixed input.
* Code first gets a base quote and intersects its `eligible_campaigns` with the campaign catalogue's country, tier, activity and date rules. It chooses the largest **server-returned** `discount_usd`, then requests a quote with that one code. The model cannot choose a campaign or calculate a price. Outbound prices use `[[PRICE:quote_id]]`, rendered as whole USD or two decimal places.
* The final guard blocks prohibited stems, unissued/foreign amounts, noncanonical decimal prices, travel inclusion and arranged-meeting claims. A blocked draft is regenerated once, then replaced with a fixed sentence in the customer's language. Every block is stored in `live_log`.
* Voice starts with the customer's turn. The model has a forty-five-second call budget; late drafts are discarded, a short goodbye is attempted and the session is explicitly ended. Each completed call gets a summary activity, allow-listed lead PATCH with `If-Match`, GET read-back and one permitted WhatsApp/email follow-up. Follow-up prompts retain the role, goal, budget constraint and objection. Unavailable/revoked follow-up channels are suppressed.
* Only a server-recorded, non-helper approval for the current offered quote permits hold/confirm. There is one stable key per lead/quote for each operation; existing orders are read before confirmation. Student/Investor tiers request eligibility and explain organizer review. Matchmaking only submits an available slot request after the customer asks to apply.
* A sold-out hold refreshes tickets and logs an explicit alternative-tier task. `HOLD_EXPIRED`/`QUOTE_STALE` refreshes the quote once. A changed price requires a new question. An unchanged price is restated without another purchase question; the runner waits for an approval **bound to the new quote**, never copies an old approval ID. This conservative branch depends on the real server's approval behavior and needs live verification.
* Every write's original body, key and outcome is persisted before dispatch. 429/503/`IDEMPOTENCY_IN_PROGRESS` retries honor `Retry-After` and reuse the original key/body. A transport failure or timeout is uncertain: orders, messages, sessions or timeline are read to reconcile it. An unresolved write stops the pass; it never creates a new key. Lost confirmation responses cannot create a second order. A rate limit after bounded retries, model `LimitError`, or policy violation attributed to this runner stops the pass.
* No run creation/reset/archive, dev approval/fault injection or order cancellation endpoint is used. `src/live/evaluate.js` separately calls the permitted `/dev/evaluate` endpoint.

## Offline verification

```sh
node --test "test/live-*.test.js" "test/a-*.test.js"
npm test
```

`src/live/fake-server.js` is an in-memory fetch transport: it opens no socket and never contacts the network. `fixtures/` contains synthetic public knowledge and request schemas extracted from the coordinator's saved OpenAPI/samples. The double models delayed replies, server approval, consent audits, inventory, holds, idempotency and response-loss faults. Its evaluator retains every check name from the saved report. Semantic/human checks are approximations; it cannot establish the organizers' real score or model quality.

No live network or model call was made during A5 development. The coordinator must verify authentication, actual timing/rate limits, schema details missing from response descriptions, eligibility decisions, unchanged-price reapproval behavior and the sandbox's semantic checks with the commands above.

A5 verification result: **51 live tests**, **133/133 live + A tests**, **235/235 full `npm test`** (offline).
