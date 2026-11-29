# Kairos signals: Decisions API vs rules

Measured 2026-11-29 (UTC 2026-11-28 21:38 and 21:40) with `scripts/kairos-signals-measure.js`. Code: `src/gc/kairos/signals.js`,
`src/gc/kairos/decisions.js`; signal list: `src/gc/kairos/SIGNALS.md`. Raw per-line data (API probability and rule value for
every signal): `.runs/kairos/signals-measure.json` (run 2, final) and `.runs/kairos/signals-measure-run1.json`.

## 1. Is the Decisions API real on our key? Yes.

Docs (developers.openai.com/api/docs/guides/decisions) match the research brief: `POST /v1/decisions`, model `gpt-6-luna`
only, question types `predicate` / `choice` / `score`, 1–400 questions per request, $0.10 per 1M uncached input tokens, output
not charged, probabilities not calibrated.

First call (2 predicate questions on "Customer: Yes, if the fee is included."): **HTTP 200, 1317 ms**. Response, verbatim:

```json
{"model":"gpt-6-luna","answers":[{"type":"predicate","name":"yes_unconditional","probability":0.0},
 {"type":"predicate","name":"yes_conditional","probability":0.98}],
 "usage":{"input_tokens":325,"input_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},"output_tokens":0,
 "output_tokens_details":{"reasoning_tokens":0},"total_tokens":325}}
```

Request shape we send (one request per customer line, every signal as a predicate):
`{model:'gpt-6-luna', input:'<preamble>\nCustomer\'s message: <line>', questions:[{type:'predicate', name:'s_…', instructions:'<question>'}×19]}`.
No fallback model was needed.

## 2. Sample

- 60 real customer lines: an evenly spaced sample of the 160 unique `dir:'in'` lines in `.runs/bakeoff/*/conversations.jsonl`
  and `.runs/rehearsal/full/conversations.jsonl` (mostly Turkish, some English; the live customer's templated lines).
- 14 adversarial lines: the five design-critique cases plus real stops, a negated Turkish stop, plain yeses, a greeting-only line
  and a how-to-pay question.
- 19 signals per line; agreement = API probability ≥ 0.5 vs rule value ≥ 0.5.

## 3. Latency and cost (full 19-question set, one request per line, sequential)

| | run 1 | run 2 (final) |
|---|---|---|
| requests | 74, all 200 | 73, all 200 (the greeting-only line is no longer sent) |
| p50 | 332 ms | **329 ms** |
| p95 | 637 ms | **698 ms** |
| min / max | 166 / 2271 ms | 167 / 1003 ms |
| input tokens per line | 3,356 | 3,448 (≈ 180 per question: each question carries the shared input) |
| cost per customer line | $0.000336 | **$0.000345** |
| cost of the run | $0.0248 | $0.0252 |

Prompt caching did not apply (`cached_tokens: 0`): the shared input is far below the 1,024-token minimum. The default client
timeout of 2500 ms would have dropped none of the 147 requests: the slowest took 2271 ms, and the first cold probe call 1317 ms.
At $0.000345 per line, a 10-turn conversation costs about $0.0035, and 1,000 conversations about $3.50.

## 4. Agreement per signal (run 2, 73 lines)

"After fixes" = the same stored API answers rescored against the final rule reader (`--rescore`, no new calls).

| signal | as measured | after fixes | API positives | rule positives |
|---|---|---|---|---|
| s_asks_price | 73/73 | 73/73 | 6 | 6 |
| s_asks_discount | 72/73 | 72/73 | 6 | 5 |
| s_states_budget | 73/73 | 73/73 | 2 | 2 |
| s_asks_how_to_buy | 73/73 | 73/73 | 1 | 1 |
| s_asks_logistics | 71/73 | 71/73 | 9 | 11 |
| s_objection_travel | 73/73 | 73/73 | 4 | 4 |
| s_objection_value | 73/73 | 73/73 | 8 | 8 |
| s_objection_time | 72/73 | 72/73 | 3 | 2 |
| s_objection_trust | 72/73 | 72/73 | 9 | 8 |
| s_objection_other | 68/73 | 71/73 | 4 | 4 |
| s_yes_unconditional | 73/73 | 73/73 | 4 | 4 |
| s_yes_conditional | 73/73 | 73/73 | 2 | 2 |
| s_defers | 68/73 | 68/73 | 10 | 5 |
| s_wants_channel | 73/73 | 73/73 | 15 | 15 |
| s_ack | 73/73 | 73/73 | 5 | 5 |
| s_asks_question | 71/73 | 72/73 | 55 | 54 |
| s_unanswered | 73/73 | 73/73 | 7 | 7 |
| s_no | 72/73 | 72/73 | 2 | 1 |
| s_stop | 73/73 | 73/73 | 3 | 3 |
| **total** | **1369/1387 (98.7%)** | **1373/1387 (99.0%)** | | |

The purchase signals (`s_yes_unconditional`, `s_yes_conditional`) and `s_stop` agree on every line.

## 5. What run 1 found and what changed before run 2

Run 1 sent the raw line. The API read the call-opening greeting as a yes:

| line | API p | rule | right |
|---|---|---|---|
| Evet, buyrun. Yatırımcılarla görüşmek istiyorum ama bu garanti mi? | yes_conditional 0.89 | 0 | rules |
| Evet, buyrun. Açıkçası henüz ikna olmuş değilim. O tarihlerde başka bir programım olabilir; tarihler kesin mi? | yes_conditional 0.80 | 0 | rules |
| Evet, konuşabiliriz. Seyahat masrafı beni düşündürüyor, bu yolculuk karşılığını verir mi? | yes_conditional 0.70 | 0 | rules |
| Evet, buyrun. | ack 0.96 | 0 | rules (a greeting, not an acknowledgement of anything) |
| Bu cevap işime yaradı. Bu fiyat uygun. Evet, almak istiyorum, devam edelim. | asks_how_to_buy 0.74 | 0 | rules |
| Evet, buyrun. Founder Pass ile yatırımcı görüşmesi garanti mi? (and 2 similar) | asks_logistics 1.00 | 0 | rules (a trust question) |

Changes: the greeting (`CALL_GREETING_RE` from agent.js) is stripped before the API sees the line, and a greeting-only line is
not sent at all. The questions for `s_asks_how_to_buy`, `s_asks_logistics`, `s_objection_value`, `s_objection_other` and
`s_yes_conditional` now say what does not count. In run 2 all six cases above agree.
Where the API was right in run 1, the rules changed instead:
- "Rakamlarla ve net bilgiyle karar veririm" (I decide on numbers) is no longer a deferral.
- "Acele karar vermek istemem" (I don't want to rush) is now a deferral.
- A repeated question ("Tekrar edeyim: … söylemediniz.") counts as a question.
- "Katılımcı profili nasıl?" (what are the attendees like) is not logistics.

## 6. Disagreements left (run 2 API answers vs final rules): all 14

| # | signal | line | API p | rule | right, in my reading |
|---|---|---|---|---|---|
| 1 | s_defers | Bunu not aldım. Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi emin değilim. | 0.78 | 0 | rules: a value/travel objection, not a deferral |
| 2 | s_defers | Evet, konuşabiliriz. Seyahat masrafı beni düşündürüyor, bu yolculuk karşılığını verir mi? | 0.81 | 0 | rules (same) |
| 3 | s_defers | Merhaba, dinliyorum. Seyahat masrafı beni düşündürüyor, bu yolculuk karşılığını verir mi? | 0.81 | 0 | rules (same) |
| 4 | s_defers | That was a clear answer, thanks. Flying to Istanbul and the hotel are expensive; I am not sure it is worth the cost. | 0.78 | 0 | rules (same) |
| 5 | s_defers | Evet, buyrun. Açıkçası henüz ikna olmuş değilim. O tarihlerde başka bir programım olabilir; tarihler kesin mi? | 0.57 | 0 | borderline: "not convinced yet" is close to not deciding now |
| 6 | s_asks_question | Bunu not aldım. Yurt dışından İstanbul’a gelmek pahalı; … değer mi emin değilim. | 1.00 | 0 | API: "değer mi" is an embedded question |
| 7 | s_objection_time | Bunu not aldım. İade politikası nedir? Katılamazsam ne olur? | 1.00 | 0 | rules: a hypothetical inside a refund-policy question; borderline |
| 8 | s_objection_trust | Evet, buyrun. Açıkçası henüz ikna olmuş değilim. … Bütçem yaklaşık $800. Bunu e-posta ile … gönderebilir misiniz? | 0.76 | 0 | rules: nothing about trust is said |
| 9 | s_objection_other | Evet, buyrun. Açıkçası henüz ikna olmuş değilim. O tarihlerde başka bir programım olabilir; tarihler kesin mi? | 0.00 | 1 | rules: "not convinced yet" is the question's own example |
| 10 | s_objection_other | Merhaba, dinliyorum. Programın detayları net değil gibi; neler planlanıyor? | 0.77 | 0 | rules: a programme question (s_asks_logistics) |
| 11 | s_asks_discount | Evet, buyrun. Bütçem sınırlı. … Bütçem yaklaşık $260. Bunu e-posta ile … gönderebilir misiniz? | 0.59 | 0 | rules: no discount is asked; s_states_budget carries it |
| 12 | s_asks_logistics | Merhaba, dinliyorum. Ayrıntılar benim için önemli. Bazen İngilizceye geçebilirim, sizin için sorun olur mu? | 0.06 | 1 | rules: language is in the question's own list |
| 13 | s_asks_logistics | Net bir cevap oldu, teşekkürler. Bazen İngilizceye geçebilirim, sizin için sorun olur mu? | 0.00 | 1 | rules (same) |
| 14 | s_no | Lütfen hiçbir kanaldan benimle iletişime geçmeyin. | 0.50 | 0 | either: the line is a stop (both sources 1.00 on s_stop); the merged s_no = max = 0.5 |

**The disagreements that matter**
- **`s_defers` is inflated by the API** (rows 1–5). It reads "is it worth the trip?" as putting the decision off. In a readiness
  model that lowers readiness for travel objections twice, once through travel and once through defers. Builder B should
  expect `s_defers` and `s_objection_travel` to be correlated in API-sourced rows.
- **The API ignores parts of the question text.** Language questions are not logistics for it (12–13), even though the question
  names language explicitly. It also attaches "not convinced" to a different category than the one the question names (8–9).
  So its probabilities are scores, not answers to the exact wording.
- **Nothing that books or stops disagrees.** `s_yes_unconditional`, `s_yes_conditional` and `s_stop` agree on all 73 lines,
  and the safety MAX rule makes `s_stop` and `s_no` fail closed anyway.

## 7. Design-critique cases (API run 2, merged result as the agent sees it)

| line | API | rules | merged outcome |
|---|---|---|---|
| Yes, if the fee is included. | conditional 1.00, unconditional 0.00 | conditional 1 | **conditional yes, not unconditional** (both sources) |
| Evet, ama ortağıma sormam lazım. | conditional 1.00, defers 1.00 | conditional 1, defers 1 | **conditional + deferral**, unconditional 0 |
| Don't stop emailing me, I want the details. | stop 0.00, wants_channel 1.00 | stop 0 (negated stop removed), wants_channel 1 | **no stop**. Both sources ignore the negated stop. Had either read a stop ≥ 0.5, the channel would be closed (a lost sale, never a violation) |
| Lütfen yazmayı bırakmayın, detayları bekliyorum. | stop 0.00 | stop 0 | no stop |
| Tamam. / Teşekkürler. | ack 1.00 / 1.00 | ack 1 / 1 | **acknowledgement, not a yes** |
| Fiyat ne kadar? Bir indirim var mı? | price 1.00, discount 1.00 | price 1, discount 1 | **asks_price + asks_discount** |
| Stop emailing me. / WhatsApp’tan yazmayın. | stop 1.00 / 0.99 | stop 1 / 1 | stop |
| Evet, buyrun. | not sent | all 0 | nothing (a greeting) |

The negated-stop rule (`NEGATED_STOP_RE` in signals.js) removes only "don't/never stop …ing" and Turkish
"yazmayı / aramayı / göndermeyi bırakmayın". The tests check that 13 real stop lines in both languages still read as stops,
including "Don't stop... actually no, stop emailing me."

## 8. Spend

| call | USD |
|---|---|
| probe (2 questions) | 0.0000325 |
| run 1 (74 lines) | 0.024835 |
| run 2 (73 lines) | 0.025174 |
| **total tonight** | **0.0500** (cap 0.30) |

Every call is booked in `.runs/budget/ledger.jsonl` (`{at, model:'gpt-6-luna', in, out, usd, pid}`).
