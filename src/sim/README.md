# Joint local simulation

```sh
node src/sim/run.js --personas 20 --days 5 --seed 1 --concurrency 6 --provider codex --db .runs/sim.db --out .runs/sim-report
GC_DB=.runs/sim.db node src/ui/server.js
```

The CLI loads `.env` and uses `src/llm.js` model settings. Providers are `fake`,
`codex`, `openai`, and `anthropic`. Real providers are for coordinator runs.
Use a **fresh database path** for each run; existing databases are rejected.
`--call-turns` defaults to six and accepts 1–30. Days remain actual event days
1–21 even when a shorter experiment stops early. `--concurrency` defaults to
`LLM_CONCURRENCY` (otherwise six). It bounds concurrent leads and daily judgments;
each lead's seller/persona/order sequence is strictly sequential. Codex also
retains its process-wide `LLM_CONCURRENCY` cap. In-flight work is drained on a
failure before the report and database are closed.

JSON and Markdown reports include daily metrics, final funnel, confirmed-quote
revenue, every counted violation, independent judge accuracy, threshold changes,
playbook patches and model statistics. Daily and total `wall_seconds` measure
elapsed run time, including daily review. `touches_per_channel` counts bounded
call sessions and written touches. Daily `open_untouched` lists open leads without
a touch and counts paused / scheduled / no permitted channel reasons; the total
uses the final-day snapshot. A model LimitError halts all further model
work and writes a partial report; the CLI exits nonzero. Runtime errors also
write a partial report when the store was opened. `.runs/sim.busy` is exclusively
owned by the run and removed on success, exceptions, SIGINT and SIGTERM. As with
any process lock, SIGKILL or machine power loss cannot run cleanup.

The dashboard database contains public cards, conversations, quotes, orders and
playbook versions. `<db>.eval.db` is a separate, permission-restricted evaluator
store containing generated personas, timelines, private reply truth and judgments.
Truth is never passed to the seller or judge model, nor returned by the fake API.
Persona prompts receive only their own adjusted traits, own transcript without
intent labels, and the current day's scenario briefing. Accuracy scores describe
only supplied truth labels, with unknown predictions reported explicitly.

## Integration details

- All sends and orders go through the gateway and API adapter. The CLI starts
  the fake API in-process on a free loopback port. Offline tests use its provided
  `fetchImpl`, exercising identical routes without opening a socket.
- One call session reserves one daily call touch. Every utterance still runs
  gateway price, consent, stop, routing, ask-once and idempotency checks and has
  its own `/simulations` request. `sessions.js` supplies a scoped store whose
  touch reservation can be reused only inside that bounded session. A completed
  session cannot reopen the same day's call reservation. Email/WhatsApp retain
  the unmodified one-message daily reservation.
- The shared facts function counts call *messages* as touches. The sim explicitly
  reconciles only validated session continuations into call touches, including
  the measured facts sent to the judge. All utterances stay in the transcript;
  other violations remain intact. Unscoped duplicate calls still violate limits.
- The shared fake API rejects empty replies. When the injected persona explicitly
  ends silently, the transport records the delivered outbound with no inbound,
  then suspends that conversation indefinitely without marking the lead lost. No placeholder text is sent to the seller. A
  separately captured provider error prevents the mock's generic HTTP 500 or
  gateway error result from swallowing a LimitError.
- Scenario audit is evaluator-only and can expose a missed scenario cue; it is
  not used to give hidden traits to the seller or hide violations. Scenario
  purchase blocks prevent the persona from supplying consent while blocked.
- Only quotes actually sent appear as judge offers; readiness is captured at
  the offer. Missing behavioral readiness signals stay unknown. Repeated daily
  judgments of unchanged transcripts are avoided; their measured silence and
  day are refreshed for threshold tuning. Initial shared playbooks are preserved
  and the judge-managed playbook starts at the next available version.
- Expired delay messages remain in the persisted transcript and the seller's
  historical summary, outside its actionable history tail. This avoids the shared
  seller reapplying an old delay after its requested pause has already elapsed.
- The fake provider is a deterministic integration fixture. Its sales outcomes
  and accuracy do not measure real-model quality or calibrated buyer behavior.

Run verification with `node --test "test/sim-*.test.js"`.

## S2 evidence fixes

Fake `/policies` supplies one `event_facts` object to every seller turn. Its dates,
venue, programme and ticket inclusions are fictional fixtures, not organizer
claims. Replace them at real-API integration; prices still come only from quotes.
The prompt tells the seller to spell non-price numbers in words and acknowledge
missing facts only once, then discuss a decision that can be made now or wait.
Repeated missing-information replies are suppressed before sending.

Inbound stop/pause rules run during gateway ingestion. A channel opt-out ends the
current session and schedules an open channel for the next day, prioritizing the
client's explicit request and then the card preference. Subsequent days use
followup mode. A model `stop` does not close the lead; refusal, stop-all, orders
and exhaustion of channels do. Group/budget discovery precedes quotes; an
over-budget offer can be replaced once with a lighter quoted ticket before a
final refusal. Explicit refusals still stop immediately.
