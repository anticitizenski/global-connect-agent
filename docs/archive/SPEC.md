> Архив: перенесено 29.11, заменено [src/gc/minion/README.md](../../src/gc/minion/README.md), [ARCHITECTURE.md](../ARCHITECTURE.md) и [api/REAL-CONTRACT.md](../api/REAL-CONTRACT.md). Правила и факты ниже устарели и не действуют.

# Global Connect agent — build contract (shared by all builders)

Read PLAN.md first (Russian; business logic, rules, seller logic from the whiteboard). This file is the technical contract.

## Hard rules for builders
- Stack: Node 24, CommonJS, **zero npm dependencies** (node:http, node:sqlite, node:crypto, node:test, global fetch).
- No network in tests. Every LLM call goes through `src/llm.js`; tests use the fake provider.
- `vendor/vst/` holds read-only reference code from our production CRM (Russian comments, medical domain). **Copy patterns, never require() from vendor.** Strip all medical/clinic logic and texts.
- Never invent prices: any money/percent shown to a customer comes from a `/quotes` response (see price guard).
- Do not run git commands. Do not edit files owned by the other track (ownership below). `package.json` is shared: do not edit it.
- Tests: `test/<track>-*.test.js`, run with `npm test` (`node --test`). Keep them fast and deterministic.

## Layout and ownership
| Path | Owner | What |
|---|---|---|
| `src/llm.js` | A | `createLLM(opts)` → `{ complete({system, messages, schema, schemaName, cheap}) → Promise<object> }`. Providers: `anthropic` (Messages API, `output_config.format` json_schema, like vendor `crm/ai.js`), `openai` (Responses API, `text.format` json_schema strict), `fake` (scripted: array of responses or function `(req) => object`, records requests). Env: `LLM_PROVIDER`, `LLM_MODEL`, `LLM_MODEL_CHEAP`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`. Timeout 60s, 2 retries on 429/5xx with backoff. |
| `src/store.js` | A | SQLite schema + helpers (below). `openStore(path or ':memory:')`. |
| `src/rules.js` | A | Stop valves, intents, stages, per-channel opt-out phrases (EN/TR/RU), promise filter. Pure functions. |
| `src/price-guard.js` | A | Port of vendor `crm/price-guard.js` + `crm/draft.js` markers: `[[PRICE:<quote_id>]]` markers in seller text; `renderPrices(text, quotes)`; `guard(text, allowedQuotes)` blocks any money amount or percent not from an allowed quote (catch "%15", "15%", "149" next to price words, currency signs, "bin", "k"). |
| `src/seller/` | A | `sellerTurn(ctx, llm)` (see below), prompts, card schema. |
| `src/gateway.js` | A | The only way out: `send(store, {lead_id, channel, text, day}, transport)`, `confirmOrder(...)`. All checks inside. |
| `src/fakeapi/` | A | Local HTTP mock of the organizers' API with the same paths; enforces 403 (opt-out channel), 422 (order without yes), idempotency replay, one order per lead. Personas behind it are injected (`personaReply` from track B). |
| `src/personas/` | B | `generatePersonas(n, seed)` → persona objects; `personaReply({persona, history, channel, day}, llm)` → `{text, events?}`. |
| `src/judge/` | B | `facts(conv)`, `judgeConversation(conv, llm)`, `summarizeDay(judged, playbook, llm)`, `applyPatch(playbook, patch)`. |
| `src/sim/run.js` | later (joint) | Local simulation loop over days. |

## Shared data shapes
**Channels:** `call` (AI-to-AI chat via /simulations), `whatsapp`, `email`.

**Client intents** (closed list): `yes`, `yes_if` (with `condition`), `no`, `stop_channel` (with `channel`), `stop_all`, `later_days` (with `days`), `later`, `question`, `other`, `unknown`.

**Stages:** `new`, `called`, `needs_known`, `offered`, `following_up`, `verbal_yes`, `ordered`, `paused`, `lost`, `opted_out`.

**Card** (lead memory; adapted from vendor `crm/ai.js` CARD_SCHEMA):
`name, region (US|EU_UK|OTHER), language, company_stage, raised, budget, duration (day|week|three_weeks|unknown), group_size, goals[] (investors|networking|auction|learning|other), decision_timing (now|near_event|unknown), preferred_channel, communication_style, interest (hot|warm|cold), readiness_0_100, readiness_reason, motivators[], objections[] (said), hypotheses[] (guessed), yes_if_conditions[], competitor_events[], what_happened_last, next_best_action, evidence[{day, quote, meaning}], needs_confirmation[], verdict (ready_to_buy|nurture|cold|ordered|not_a_fit)`.

**Persona** (track B): `{ id, public: {name, region, language, company, company_stage, raised, role}, hidden: {budget_max, price_sensitivity 0..1, duration, group_size, partners_needed_to_buy, goals[], decision_timing, patience 0..1, optout_tendency 0..1, channel_dislikes[], yes_if_condition|null, objection_style} }`. Hidden traits never shown to the seller.

**Conversation log** (shared between seller, judge, sim):
```json
{ "lead_id": "L1", "persona_id": "P1", "playbook_version": 3,
  "messages": [{ "day": 1, "channel": "call", "dir": "out|in", "text": "...", "intent": "question", "ts": "..." }],
  "offers": [{ "day": 2, "quote_id": "Q1", "ticket": "week", "price": 450, "currency": "USD", "group_size": 1 }],
  "order": null,
  "card": {},
  "stage_history": [{ "day": 1, "from": "new", "to": "called", "reason": "..." }],
  "violations": [] }
```

## Seller turn
`sellerTurn({card, history, playbook, channel, mode: 'call'|'followup'|'close', day, days_left, quotes, threshold}, llm)` → one structured call returning:
`{ reply_text (may contain [[PRICE:quote_id]]), client_intent, intent_detail, readiness_0_100, card_patch, ask_to_buy (bool), request_quote ({ticket, group_size, condition}|null), next_action {type: 'call'|'whatsapp'|'email'|'wait'|'stop', in_days, channel} }`.
Code (not the model) enforces: ask_to_buy only if readiness ≥ threshold and never asked before; stop valves; price guard.

## Gateway checks (in order, every send; log each skip with reason)
1. lead stage not `lost`/`opted_out`; no stop valve active (paused_until_day > day → skip).
2. channel not opted out (also set by a 403 response; never retry after 403).
3. touch limit: atomic `INSERT ... ON CONFLICT DO NOTHING` on `touches(lead_id, channel, day)` (vendor `crm/lib/channel-templates.js` pattern). Configurable per-lead or per-team.
4. promise filter (no guarantees of investors, meetings, results).
5. price guard.
6. idempotency key = sha256(lead_id|day|action|channel|text-hash); record attempt BEFORE network (vendor `crm/lib/followup-request.js`); on timeout mark `uncertain` and retry only with the same key.
7. Orders: only if last inbound intent is `yes` (and a second cheap-model check agrees), no existing order (UNIQUE lead_id), quote belongs to this lead.

## Store tables
`leads(id PK, persona_id, stage, card JSON, readiness, paused_until_day, asked_to_buy INT, created_day)`,
`channel_state(lead_id, channel, opted_out INT, reason, PRIMARY KEY(lead_id, channel))`,
`messages(id PK, lead_id, day, channel, dir, text, intent, meta JSON, ts)`,
`quotes(id PK, lead_id, day, ticket, price, currency, group_size, raw JSON, sha256)` (immutable),
`orders(lead_id UNIQUE, quote_id, day, idem_key, status, raw JSON)`,
`touches(lead_id, channel, day, PRIMARY KEY(lead_id, channel, day))`,
`idem(key PK, kind, status (pending|accepted|uncertain|failed), request_hash, response JSON, at)`,
`events(event_id PK, kind, raw JSON, at)`,
`log(id PK, at, day, lead_id, kind, detail JSON)` (append-only; includes `violation` kind),
`playbooks(version PK, text, patch JSON, created_day)`.

## A2/A3 runtime additions (28.11)
- `LLM_PROVIDER=codex`: `CODEX_BIN` defaults to `/Applications/Codex.app/Contents/Resources/codex`; `CODEX_HOME_RUNTIME` selects the runtime ChatGPT account. Uses `LLM_MODEL` / `LLM_MODEL_CHEAP`, medium / low reasoning, read-only temporary cwd, no user config or shell tools. `LLM_CONCURRENCY` (default 6) is shared across clients in one process; `LLM_TIMEOUT_MS` (default 120000) bounds the Codex execution including its single nonzero-exit retry. `LimitError` (`code=LLM_LIMIT`) must stop the hourly caller. Each client's `stats()` reports completed counts, failures, queue time and per-call latency. Manual-only probe: `node scripts/probe-codex.js`.
- Price markers support `[[PRICE:id:group_total]]` and `[[PRICE:id:per_person]]`; the legacy marker uses the quote's `price_basis` (default group total). Rendering includes the unit. Per-person values require server `unit_price` or an explicitly per-person `price`; never divide totals locally.
- Orders require `lastInbound.meta.intent_detail.quote_id` matching the latest outbound offer's `meta.quote_id`, no condition, unconditional yes and independent verification. Gateway sends containing exactly one unique quote marker bind the outbound offer and immediate reply automatically. External inbound ingestion must supply the quote binding. `valid_until_day` / `expires_day` (inclusive) and `expires_at`, when supplied by the quote API, are enforced.
- `idem.request` stores the original transport payload. Retry with `retry:true` and the original `idempotencyKey`; current day is used for stop checks, while network payload and key remain unchanged. Legacy uncertain rows lacking a payload fail closed.
- `channel_state.permission` is independent of `card.preferred_channel` and `leads.paused_until_day`. `recordEvent()` applies opt-outs atomically with deduplication. The final channel/stop read and synchronous transport invocation share a SQLite transaction; the lock is released before awaiting I/O. Transport adapters must start I/O immediately, without deferring dispatch to another queue.

## A4 seller / CRM additions (28.11)
- Seller output now requires `reply_text_en` and `last_customer_text_en` from the same model call. Suppressed outbound text also suppresses its English mirror; pre-call stop valves reuse a cached inbound translation, without an extra model call. The Turkish style is a conditional prompt block; `src/seller/playbook.js` supplies the default version 1 text, seeded into empty stores without replacing later versions.
- Pass the two English fields to gateway `send` alongside `text: turn.reply_text`. Capture the last inbound id before calling the model and pass `last_customer_message_id`; the gateway stores its translation on that message, never on the next transport response. For silent/quote-request turns call `recordSellerTurn(store, {lead_id, last_customer_message_id, turn})`. Outbound English markers are rendered from stored quotes and persisted as `messages.meta.en`; retries retain the original mirror.
- Gateway `requestQuote(store, {lead_id,day,ticket,group_size,condition?}, api)`, `changeStage(store, {lead_id,day,stage,note}, api)` and `receiveMessage(store, message, api)` complement `send`/`confirmOrder`. All await the CRM trail and return `crm: {ok, ...}` separately from the action result. Use a full `createApiClient` transport with `upsertLead` and `getLead`.
- Local messages, quotes, orders, stage changes and channel closures enqueue transactional snapshots in `crm_outbox`; call results are also recorded. Each snapshot writes `{id,status,note,current_offer}` via `/leads`, then compares those fields with `GET /leads?id=...`. Mismatches/API errors append `violation` and leave pending snapshots with their original idempotency keys. CRM failure never turns an accepted send/order into a retryable sale. Gateway actions drain the queue; callers making direct store mutations or recovering after restart must await `flushLeadTrail(store, api)` before continuing. The fake API supports these fields and GET without exposing hidden persona data.

## S2 simulation / seller additions (28.11)
- `sellerTurn` accepts `event_facts` (the only event-detail source, no money) and `open_channels`. Fake `/policies.event_facts` is explicitly synthetic fixture data for dates, venue, programme, ticket inclusions and application-only investor matching; replace it with organizer facts when integrating the real API. Non-price numbers in seller text are spelled in words under the existing numeric guard. Missing facts are acknowledged once per topic; repeated missing-information replies are suppressed with `wait` and an empty English mirror.
- Inbound rules apply stops, pauses and explicitly requested channel preferences during gateway ingestion, before another seller turn. A closed-channel seller turn chooses the requested/card-preferred open channel when supplied, otherwise another open channel; all closed gives `stop`. Simulation channel switches wait until the next day in `followup` mode. Model `stop` alone never closes a lead. A first-call 403 permits a subsequent open channel even without an inbound. Silent persona endings remain open but unscheduled indefinitely.
- `renderPrices(text, quotes, language='tr')` and `guard(text, quotes, language='tr')` support `tr/en/ru`; gateway uses `card.language` and always renders `meta.en` in English. Singleton group totals omit the group label. Quote control data includes authoritative amounts/basis for budget comparisons; no derived prices. Groups/budget constraints require budget discovery before quotes; offer a lighter quoted ticket once when over budget, with explicit refusals still stopping immediately.
- Sim `--concurrency N` defaults to `LLM_CONCURRENCY` (otherwise six). Leads and daily judgments use bounded workers; each lead's turns stay sequential. Codex's existing process-wide `LLM_CONCURRENCY` cap still applies. Failures stop new model work and drain in-flight workers before reporting/closing. Persona failure/silence state is per lead; gateway CRM flushes share a queue across scoped call stores on the same database.
- JSON daily/total metrics include `wall_seconds` and `touches_per_channel` (one bounded call session = one touch). Daily `open_untouched` includes `count`, reason counts and lead IDs for `paused`, `scheduled` (including seller waits/silence), and `no_permitted_channel`; terminal lost/opted-out/ordered stages are excluded. Total `open_untouched` is the final-day snapshot. Markdown includes timings and daily channel/no-touch breakdowns.

## A5 organizer sandbox contract (28.11)
- `createLiveApiClient` / `LIVE_API_PATHS` in `src/api.js` implement the saved organizer OpenAPI. Existing `createApiClient` stays simulator-compatible and has the explicit alias `createLegacyApiClient`. Live errors expose `code/status/retryable/retryAfterMs`; transport uncertainty retains the original key. Only 429/503/idempotency-in-progress retry automatically with Retry-After, unchanged key/body and bounded concurrency.
- `src/live/agent.js` owns the real path; `src/live/store.js` uses separate SQLite `live_*` tables for run knowledge, lead versions, sticky consent, event deduplication/cursor, quotes, approvals, orders, write journal and guard log. Events use `event_type`, `lead_id`, `sequence`, `payload`. `src/seller/live.js` uses the four real tiers and code-selected, server-priced campaigns; the simulator seller remains unchanged.
- Voice is start → customer-first turns → explicit end → call_summary → versioned allow-listed lead PATCH/GET → permitted message follow-up. Approval is exclusively `customer.approval_recorded` for this lead/current offered quote; hold and confirm have stable keys. Timeout reconciliation reads orders/messages/sessions/timeline; unresolved writes stop. No dev approvals or destructive run/order endpoints.
- Commands, operating limits and offline-double boundaries: `src/live/README.md`. A5 owns `src/live/`, `src/seller/live.js`, API additions and `test/live-*.test.js`. Initial validation is offline only; the coordinator performs the one-lead live check and `/dev/evaluate`.
