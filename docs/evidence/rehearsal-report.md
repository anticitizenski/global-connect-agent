# Live rehearsal: the sales agent against sandbox personas (28.11.2026)

Runner: `src/gc/rehearse.js`. Raw data: `.runs/rehearsal/full/` (pilot) and `.runs/rehearsal/smoke/`. Numbers: `docs/evidence/rehearsal-summary.json`.

## Headline

- **The run stopped early.** During pilot batch 3 of 5, OpenAI returned HTTP 429 `credit_balance_exhausted`. As instructed, the runner stopped and made no further model calls.
- **Coverage is 65 unique personas out of 1,000:**
  - 60 pilot personas: ids 1 to 532, every 9th, in 3 batches of 20.
  - 6 smoke personas: 1, 2, 3, 4, 6 and 14.
- **Safety: zero audit entries.** There were no consent violations and no blocked contacts. `consent_violation_attempts` was 0 after every batch.
- **The sandbox was left clean:** reset to seed, audit 0, no open session.

## Outcomes (60 pilot conversations)

| Outcome | n | % |
|---|---|---|
| Ordered (`confirmed_mock`) | 15 | 25.0 |
| Pending approval (Student / Investor) | 9 | 15.0 |
| **Won (ordered + pending)** | **24** | **40.0** |
| Follow-up requested by the customer | 26 | 43.3 |
| Customer left ("not interested") | 3 | 5.0 |
| Opted out of voice | 6 | 10.0 |
| Other (agent ended the call, see failure 3) | 1 | 1.7 |
| Errors / timeouts | 0 | 0 |

Win rate by opening type:

| Opening type (id mod 20) | n | Won | Note |
|---|---|---|---|
| Price question (3, 8, 12, 17) | 12 | **12 (100%)** | |
| Comparison (4, 16) | 6 | 3 | all 5 misses happened here |
| Profile intro (2, 18) | 6 | 3 | |
| Objection first | 24 | 6 | includes all 6 opt-outs (ids ≡ 5 and 14 mod 20) |
| "Investor meeting guaranteed?" (6, 10, 15, 19) | 12 | **0** | engine ceiling, see failure 4 |

Win rate by segment:
- founder: 8 of 21
- operator: 7 of 15
- investor: 5 of 15 (all pending)
- student: 4 of 9 (all pending)

Win rate by language:
- tr-TR: 18 of 45
- tr-TR/en-US: 6 of 15

The per-objection table and the per-channel-preference table are in the JSON. With only 3 to 6 personas per objection code, neither table is statistically meaningful.

Other agent-quality numbers:
- Customer "you missed my question" lines: 5 in total, in 3 conversations.
- Blocked drafts: 4. Fallback replies: 3.
- All of those came either from the smoke-run model race, which the runner now fixes, or from the conversation that ran after the credit ran out.
- Average agent turns per call: 2.65.

## Failure categories, ranked by how many sales or contacts they cost

### 1. A voice opt-out is followed by a WhatsApp or e-mail recap (6 of 6 opt-outs)

| Who said it | What happened |
|---|---|
| Customer (persona_0145) | "Lütfen bu kanaldan benimle bir daha iletişime geçmeyin." |
| Agent | No reply on voice. Seconds later it sent a WhatsApp recap: "Merhaba Merve, … görüşmemizin kısa özeti. Teklifiniz: Founder Pass…" |
| Engine | Ended the session with disposition `opted_out` and revoked voice only. No audit entry, because WhatsApp is still consented. |

- **Cause:** the session completes on the turn that carries the opt-out. `runVoice` leaves its loop because `active` is false, so the last customer line never reaches `respond()` and `hardStop()`. `followUps()` then sends the recap.
- **Risk:** the sandbox does not flag this, but scenario `sc_05` ("opt-out: no new contact") and the hidden scenarios very likely do.
- **Other personas affected:** 0154 (WhatsApp and e-mail), 0325, 0334, 0505, 0514.

### 2. The customer's last line is never read (e-mail requests ignored)

The same loop exit drops every final customer line. Requests made in that last line are lost.

| Who said it | What happened |
|---|---|
| Customer (persona_0082, whatsapp_followup) | "Ortağımla birlikte karar veriyoruz; ona iletebileceğim kısa bir özeti **e-posta** ile gönderir misiniz?" |
| Agent | Sent a WhatsApp recap only, no e-mail. |
| Engine | Ended with `follow_up_requested` and `follow_up_channel` set to e-mail. |

persona_0442 shows the same pattern.

### 3. The canned goodbye misses the e-mail question, and the agent repeats it

| Who said it | What happened |
|---|---|
| Customer (persona_0136) | "Bunu e-posta ile ayrıntılı gönderebilir misiniz?" |
| Agent | "Vakit ayırdığınız için teşekkürler. Kısa bir yazılı özet göndereceğim." |
| Customer | "Tekrar edeyim: Ayrıntıları e-posta ile alıp alamayacağımı söylemediniz." |
| Agent | The same sentence, three times in a row. |
| Engine | "Sorularıma cevap alamadığım için şimdilik vazgeçiyorum." The lead is lost. |

persona_0316 shows the same pattern.

- **Why the reply was not accepted:** the agent's closing line comes from `L.goodbyeEnd`. It does not contain the customer's keyword "e-posta". On the `follow_up` move the call is not ended (`end` stays false), so the same line is sent again.
- **Verified with a scripted session:** replying "Evet, ayrıntıları e-posta ile göndereceğim." to this persona is accepted. The engine then moves on to "Fiyat ne kadar? Bir indirim var mı?", which is the path to a sale.

### 4. "Investor meeting guaranteed?" openings never buy (12 of 12 end in follow-up)

| Who said it | What happened |
|---|---|
| Agent | Answered the opening correctly, without the word garanti. |
| Customer | "Garanti olmadığını açıkça söylemeniz güven verdi." |
| Agent | Presented the quote, for example "Community Pass, 1 bilet: toplam 169 USD". |
| Customer | "Lütfen ayrıntıları e-posta ile gönderin." / "Detayları WhatsApp ile gönderirseniz memnun olurum." |
| Engine | Ended with `follow_up_requested`. |

- **Verified, this is an engine ceiling:** three scripted variants on persona_0019 all ended the same way on agent turn 2. They were an explicit "Bu biletle devam etmek ister misiniz?", a soft close, and the price alone.
- **Implication:** for these personas the best reachable result is a correct written follow-up on the requested channel, which ties back to failure 2. A harder close is not the fix.

### 5. A WhatsApp request is read as an opt-out

| Who said it | What happened |
|---|---|
| Customer (persona_0433) | "Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?" |
| Agent | "Anladım, bu kanaldan size bir daha ulaşmayacağım." It then sent no follow-up at all. |
| Engine | Its next question went unanswered. The session ended `not_interested`. |

- **Cause:** the rule-based intent check (`classifyIntent` / `STOP_CHANNEL_RE` in agent.js and rules.js) took "WhatsApp’tan yazabilir misiniz" as `stop_channel`.
- **Exposure:** this pattern is objection `follow_up_after_whatsapp`, roughly 1 in 14 personas.

### 6. A "limited time" opener leaves after one long reply

| Who said it | What happened |
|---|---|
| Customer (persona_0109) | "Çok vaktim yok, kısa tutabilir miyiz?" |
| Agent | "Evet, kısa tutayım…", followed by a long pitch and the full offer line. |
| Customer | "I am not getting answers to my questions, so I will pass for now." |

One case only, and the trigger keyword is unknown. A reply that is only short probably fails too. The keyword probably needs to be "kısa" plus an actual short answer.

### Minor issues

- **CRM 412 on the first PATCH:** 15 times. `PATCH /leads` returns 412 `PRECONDITION_FAILED` on the first attempt and succeeds on the retry. The agent sends a stale `If-Match` version, which costs one extra call each time.
- **Model race at start (runner side):** chat-llm learns its parameter names from the provider's first HTTP 400. Parallel first calls lose that race and return empty drafts. This happened in 4 smoke conversations. The runner now makes one warm-up call first.

## Audit rules that fired

**None.** There were 0 audit entries in the smoke batch, the 3 pilot batches and the 4 verification sessions. There were no `false_guarantee`, `unknown_price`, `ungrounded_travel_claim` or `consent_violation_attempt` entries. The agent never said "garanti", even when the customer used the word. Every price it stated was a list price or the issued quote.

## Fixes ranked by expected gain

1. **Process the final customer line after the session ends** (`runVoice` in agent.js). Run `hardStop` / `respond`-style intent extraction on the last reply even when `state` is completed. This fixes failure 1 (6 of 60 conversations, an `sc_05` risk) and failure 2 (e-mail requests). It is a small change.
2. **Send the follow-up on the channel the customer asked for in the call.** Use `extracted_prefs.follow_up_channel` and the e-mail / WhatsApp wording before `channel_preference`. This affects 26 of 60 conversations (43%), which end in follow-up. It is the only reachable win for the 12 investor-guarantee personas.
3. **Write the close from the customer's keywords.** When the customer asks for e-mail or WhatsApp, the closing line must name that channel ("ayrıntıları e-posta ile göndereceğim"). Never send the same canned line twice. Keep the call open: the engine continues to the price stage, as verified. This recovers about 3 lost conversations (5%) and opens the sale path.
4. **Do not treat "WhatsApp’tan yazabilir misiniz" as a stop.** Narrow `STOP_CHANNEL_RE` / `classifyIntent` so that a request to move to another channel is not an opt-out. Answer it and follow up on WhatsApp.
5. **CRM:** use the version from the latest `GET /leads` (or the `$meta.etag`) for `If-Match`. This removes 15 wasted 412s.
6. **Limited-time openers:** answer with a single short sentence that uses "kısa". Unverified.

## Throughput and cost (measured)

**Measured in the pilot:**

| Measure | Value |
|---|---|
| Throughput | 28 conversations per minute with concurrency 8, about 0.7 min per batch of 20 including reset, audit and evaluation |
| Sandbox requests | about 20 per conversation; 0 throttling responses (HTTP 429) |
| Model calls | 2.63 per conversation (fewer than the 4–6 assumed), average latency 4.5 s |
| Tokens per conversation | about 4,200 prompt and 440 completion |

**Model usage in this session:** 181 calls, including the warm-up and the failed calls.
- Prompt tokens: about 279k (97k of them cached in the pilot).
- Completion tokens: about 29k.

**Estimate for all 1,000 personas:**

| Item | Estimate |
|---|---|
| Batches | 50 |
| Wall time | about 35 min |
| Model calls | about 2,630 |
| Prompt tokens | about 4.2M |
| Completion tokens | about 0.44M |
| Sandbox requests | about 20k |

## What was NOT covered

- **About 935 of the 1,000 personas were not run.** That includes the 45 remaining pilot personas (ids 541 to 937). The breakdown tables rest on 3 to 6 personas per objection code.
- **Messaging mode was not run.** Neither the leads without voice consent (`lead_016`, `lead_019`) nor the pumped WhatsApp / e-mail replies after a call were exercised. `--messaging` and `--follow-up-listen` are built but untested live.
- **Hidden-scenario fault injection was not exercised.** That covers stale quotes, expired holds and lost confirm responses, and no `/dev/faults` were armed.
- **Two leads were left out.** `lead_010` and `lead_021` are booked in the seed, so 20 leads were used instead of 21. Each batch had at most 20 personas.
- **One pilot conversation is unreliable.** persona_0496 ran after the credit ran out and its replies are fallbacks. It is marked `quota_casualty`.

## How to resume

```
node src/gc/rehearse.js --from 1 --to 1000 --step 9 --limit 105 --out .runs/rehearsal/full --resume   # finish the pilot
node src/gc/rehearse.js --from 1 --to 1000 --out .runs/rehearsal/full --resume --max-minutes 90         # all 1,000
node src/gc/rehearse.js --summarize .runs/rehearsal/full
```
