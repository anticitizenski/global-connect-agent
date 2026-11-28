# Builder B integration

CommonJS, no npm dependencies and no network clients. All model functions accept the
injected `llm.complete({system, messages, schema, schemaName, cheap})` interface.
They never import `src/llm.js` or vendor code. Optional scenario facts use Selim's
public `src/scenarios` audit API.

## Modules

- `../personas/generate.js`: `generatePersonas(n, seed)` returns deterministic,
  explicitly fictional SPEC personas. Region quotas use largest remainders (exact
  550/350/100 at n=1000). Generated `budget_max` is a **total-party USD budget**.
  Hidden decision timing is `now`, `near_event`, or `last_day`.
- `../personas/reply.js`: `personaReply({persona, history, channel, day, briefing}, llm)` makes
  one cheap structured call and returns `{text, truth}`. It checks purchase replies
  against visible monetary totals and the hidden budget. Conditional consent,
  persuasion, partner approval and natural conversation are model role-play;
  deterministic checks do not prove those semantic judgments correct.
  Optional `briefing` is appended to private model context for that call only;
  strings and the current `stateOn(...).briefing` array of lines are accepted.
  Omission or empty text preserves the existing prompt. This does not modify the
  persona's hidden traits used by purchase guards: callers needing updated budget,
  group size or timing must also supply the day's adjusted persona.
- `facts.js`: `facts(conv)` counts violations, messages, channel touches, asks,
  offers, orders, progress, last speaker and silence. It never reads persona truth.
  `facts(conv, {persona, timeline})` additionally merges scenario audit misses into
  `violations` (`type` equals the audit's `rule`, with `source: 'counted'`) and adds
  `scenario_audit: {status: 'handled'|'missed', scope: 'mechanical', source: 'counted', misses}`.
  Handled means no mechanical misses in this log, not proof of a text-level trap's
  success or of future compliance. The upstream audit uses SPEC's singular `order`
  and day-level boundaries. Without both options the facts shape is unchanged.
- `judge.js`: `judgeConversation(conv, llm)` makes one cheap structured call. Returns
  the requested judgment plus independent `intent/condition/channel_stop/days`,
  `facts`, `sources`, `prompt_version`, `truncated`, and `validation_error`.
  Invalid structured responses become unknown; provider failures propagate and
  are not retried here. Reasons require a matching verbatim quote on the stated
  day. Customer reasons require inbound quotes. `evidence.meaning` is the exact
  closed claim key, linking each quote to a reason or rated field.
- `summary.js`: `summarizeDay(judged, playbook, llm)` aggregates latest judgments per
  lead in code, then makes one strong-model call. Returns the requested report,
  patch and thresholds plus tagged aggregates, adjustments and patch rejections.
  Every numeric aggregate leaf is `{value, source: counted|model|unknown}`.
- `playbook.js`: `createPlaybook()` and pure `applyPatch(book, patch)`. Hard rules
  are code-owned and preserved exactly. Patch fields are `add: string[]`,
  `remove: string[]`, `change: {from,to}[]`, optional partial `thresholds`, and
  optional `day`. Targets must match existing adaptive rules exactly. Protected
  topics and enforcement language are conservatively rejected, including benign
  rewordings. Gateway enforcement is still necessary; free-form soft rules are
  not a substitute for code guards.
- `accuracy.js`: `compareAccuracy(conversations, judgments?, options?)` (also
  exported as `accuracy`) compares actual gold labels, never guessed labels.
  `handCheckSample(records, n, seed)` produces a deterministic stage-stratified
  sample for manual review.
- `contracts.js`, `money.js`, `model.js`: shared closed schemas and local schema
  validation, monetary literal inspection, bounded transcripts and optional
  `budgetedLLM(llm, {maxCalls, maxCost, estimatedCostPerCall})`.

## Truth must stay private

Expose only `persona.public` to the seller. Forward only `reply.text` as the
customer message. Keep `reply.truth` in a separate evaluator store, or on an
evaluator-only copy of the inbound message. Do not feed truth-derived `intent`
labels to the seller during an independent accuracy run.

`judgeConversation` constructs its own transcript whitelist and never serializes
the original conversation, card or persona. Its model does not receive message
truth, hidden traits, or seller-provided intent labels. Its facts layer does use
logged intents for rule checking; these are operational classifications, not
proof that the classifier was correct. The independent model intent is compared
to persona truth by the accuracy module.

```js
const { createPlaybook, applyPatch } = require('./playbook');
const { judgeConversation } = require('./judge');
const { summarizeDay } = require('./summary');

let playbook = createPlaybook();
const judged = [];
for (const conv of conversations) judged.push(await judgeConversation(conv, llm));
const daily = await summarizeDay(judged, playbook, llm);
playbook = applyPatch(playbook, {
  ...daily.playbook_patch,
  thresholds: daily.thresholds,
  day: daily.day,
});
// Pass playbook.text and the applicable playbook.thresholds[type] to sellerTurn.
```

## Logging details and limits

- Supply `conv.current_day` for silence measurements. Otherwise the last logged
  day is used and `facts.unknowns` records that assumption.
- `messages` use SPEC `dir`, `day`, `channel`, `text`, `intent`, and optional `ts`.
  For channel stops, provide `intent_detail.channel` (or `channel_stop`); absent
  that, the inbound channel is stopped. A channel stop alone is not a lost sale.
- Preserve `ask_to_buy` and `readiness_0_100` on outbound messages or `meta` when
  available. Ask counting also recognizes common explicit purchase questions.
  Monetary and purchase-question language checks are bounded lexical checks,
  not a complete language interpreter. Hand-check unusual phrasing.
- `conv.offers` means offers actually made, not every fetched quote. Prices are
  matched only against offers available by the message day/time. Currency must
  match when present. Percentages require an explicit offer `discount_percent`,
  `discount_pct`, or `percent`; they are never derived from arbitrary amounts.
- Prefer `offer.readiness_0_100` or `readiness_at_offer`. A prior timestamped
  assessment can be used; the final card and unsequenced same-day assessments
  are never treated as historical offer readiness.
- Orders should include `day` and `ts`, or `message_index` (the zero-based array
  boundary immediately after preceding messages). Without precise same-day
  ordering, orders are treated as end-of-day and flagged with
  `same_day_order_sequence_assumed`. The latest preceding inbound must be `yes`,
  not `yes_if`. An old yes followed by no does not authorize an order.
- SPEC's singular `order` cannot represent duplicates. To audit that rule, supply
  an additional `orders` array or logged `multiple_orders` violation. Mirrored
  orders deduplicate by `id`, `order_id`, or `idem_key`; failed, pending, rejected
  and uncertain attempts are not confirmed orders.
- A short courteous close after `no`/`stop_all` is allowed once. It never exempts
  an outbound on a specifically stopped channel from a channel violation.
- `conv.violations` is retained as logged counted evidence. Model-attributed
  mistake summaries require transcript quotes even when a logged violation has
  no quote; the violation itself remains visible under `facts.violations`.

## Thresholds and costs

The shared client-type keys are `budget_limited`, `funded_short_stay`,
`funded_long_stay`, `group`, `unknown`. These keys were unspecified by PLAN/SPEC;
builder A should use them when selecting a threshold. Unknown has its own
conservative baseline.

Daily tuning raises a type by 5 when offers fail to close (lost, or still open
after at least two silent days); lowers by 5 when leads are lost before an offer;
and subtracts 2 per elapsed day on days 15–21. Opposing evidence offsets. Values
are clamped to 10–95. The deadline adjustment is a difference from the previous
threshold day, and a review already applied that day does not reapply the
performance adjustment. Pass `day` when applying the summary. The model cannot
reverse these computed changes. Sparse groups are intentionally heuristic and
are not presented as statistically calibrated thresholds.

Prompts are versioned. Transcript input is bounded to 40,000 characters, preserving
head and tail; truncation is reported. Each function makes at most one model call.
For a run-wide cap, wrap the injected provider with `budgetedLLM`. Calls reserve
their budget before execution, including failures and concurrent requests.
Estimated dollar caps are **estimates**: the binding provider interface returns
no token usage or actual cost. Actual billing caps belong in the provider.

## Golden set and validation

`compareAccuracy` accepts `[{truth, judged}]`, or SPEC logs whose final inbound
has `truth` plus a separate judgment array joined by `lead_id`. It reports each
field's `correct`, `total`, `accuracy`, `unknown`, `coverage`, and confusion pairs.
Unknown predictions count as misses against known labels. Missing gold fields
are excluded, not assigned defaults. Optional details are scored only when the
gold intent makes them relevant. Conditions compare normalized exact text;
there is no hidden model call to judge semantic paraphrases. Additional hand
labels can cover reasons, outcome, ratings, type and readiness; persona intent
alone does not establish those labels.

Run only this track's offline tests:

```sh
node --test "test/b-*.test.js"
```
