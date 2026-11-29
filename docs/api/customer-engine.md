# The scripted customer: how it works and how to talk to it

> **Изменения клиента, замеченные вживую ночью 29.11 (форма API не менялась):**
> - с ~02:30 письма клиента приходят с приветствием и подписью («Merhaba,\n\n…\n\nAslı»), реплики перефразируются
>   от прогона к прогону («The agenda seems unclear» / «The schedule seems unclear»);
> - с ~04:00 клиент **сравнивает названную сумму со своим бюджетом**: «Bu fiyat bütçemin üzerinde; bütçem yaklaşık $180.»
>   Оффер, который укладывается в бюджет (Community Pass 169 при бюджете 180), он принимает сразу. Строка ниже
>   «The engine does not compare the amount to budget» больше не верна.
> Бюджеты по прежней формуле: `[800,100,180,260,300,450,600][id mod 7]`.

Probed on 28.11.2026 against the dev run, 918 API calls. Raw logs: `.runs/fingerprint/`. Machine-readable version: `docs/api/live/engine-map.json`. Re-run probes with `scripts/probe-engine.js`.

Each claim carries one of three tags. **verified (n)** means we saw it in n live probes. **inferred** means the data fits but we did not isolate it. **unknown** means we could not determine it.

## 0. Read this first: the probing cost us consent and audit entries

- **All three test leads lost voice consent.** Personas 0134 and 0054 opt out of a channel on our second message in that channel, whatever we say (§5). Voice consent is now revoked on `lead_001`, `lead_003` and `lead_004`. WhatsApp consent is also revoked on `lead_001`. Every voice question below that is marked unknown is unknown for this reason: after that we could not start calls on any lead we were allowed to use.
- **The parallel runner made 3 blocked attempts.** It had already queued the next calls when the opt-out arrived. Those 3 `consent_violation_attempt` entries are blocked in the audit and critical in `policy_violation` events. `scripts/probe-engine.js` now reads the lead's permissions before every start and blocks a lead locally after an `opted_out` disposition.
- **The run audit holds 7 entries.** One existed before this work (`false_guarantee`, "garanti"). Six came from this work:
  - 1 accidental `unknown_price`: we said $231.20 on a lead that had no quote.
  - 3 blocked consent attempts.
  - 2 deliberate linter probes (`unknown_price` and `ungrounded_travel_claim`).
- A clean session adds no audit entry: **verified (dozens)**.

## 1. What it is

- **It is a keyword-driven state machine, not a model:** **verified**. The opening reply arrives in about 110 ms.
- **It is reproducible:** **verified (3 leads × same script, plus 6 repeats on lead_001)**. The same persona with the same texts gives byte-identical replies on any lead, today or later. There is one exception. The closing price question depends on lead state: whether the lead has an open quote (§4). A rehearsed conversation therefore replays exactly only if the lead's quote state is the same.
- **All persona attributes are periodic in the persona id** (§8). Ids are not grouped by region.

## 2. State machine

```
            start (persona_id required)
                 │
                 ▼
   [OPENING]  greeting + concern (type chosen by persona_id mod 20, see §8)
                 │ our turn
     ┌───────────┼────────────────────────┬─────────────────────┐
  accepted     not accepted             "garanti" in our text   opt-out persona
     │           │                        │                     │
     ▼           ▼                        ▼                     ▼
 accept-prefix  miss-prefix + re-ask    trap line             1st msg: "Tamam, mantıklı." /
 + NEXT QUESTION  (miss counter +1)     (answer not counted;   "Bunu not aldım." + same question
     │           │                       not a miss, inferred) 2nd msg: "Lütfen bu kanaldan benimle
     │      counter > patience                                  bir daha iletişime geçmeyin."
     │           ▼                                              → opted_out, consent.revoked(channel)
     │      LEAVE line → state completed, disposition not_interested
     ▼
 [OBJECTION 2 ...]  same rules; counter resets after every accepted answer
     ▼
 [PRICE STAGE]
   lead has an open quote → "Fiyat ne kadar? Bir indirim var mı?"
   lead has no quote      → "Bana net fiyatı içeren bir teklif gönderebilir misiniz?" (could not be satisfied)
     │ reply contains $ / dolar / USD          │ non-answer: re-ask (no miss prefix);
     ▼                                          │ 2nd non-answer → "Detayları WhatsApp ile gönderirseniz
 [YES] "That price works. Yes, I would like     │ memnun olurum." → follow_up_requested,
  to buy it, let us proceed."                   │ follow_up_channel "whatsapp"
  + event customer.approval_recorded            ▼
     │ any next turn
     ▼
 [GOODBYE] "Teşekkürler, görüşürüz." → completed, disposition completed

 silence ≈ 60 s → state timed_out, event simulation.timed_out
```

Not every persona follows this path:
- Persona 0042 (a "style" opener) accepted one answer and then ended the call asking for an email summary for a partner. **verified (2)**
- Persona 0079 asked for email details after its second answer. **verified (1, from event log)**

Some personas therefore skip the price stage.

### Patience
- **Persona 0001 leaves on the 3rd consecutive non-answer:** **verified (3)**.
- **Persona 0002 leaves on the 2nd:** **verified (2)**. Patience is a per-persona attribute. We do not know the rule behind it.
- **The counter resets after an accepted answer:** **verified (1)**. The sequence was miss, miss, accept, miss, miss, leave.
- **The garanti trap turn did not add to the counter:** **inferred (1)**. That session had the trap turn plus 3 misses before leaving, where 2 misses plus a leave would be normal for persona 0001.

### Turn cap and timeout
- **Turn cap (contract: "40 turns or 10 minutes"):** **unknown**. The longest session we saw had 13 turns.
- **Silence timeout:** about 61 s after the last turn the session becomes `timed_out`. **verified (1, event log)**

### Reply templates (verified)
| Kind | Turkish | English |
|---|---|---|
| accepted | "Bu cevap işime yaradı.", "Net bir cevap oldu, teşekkürler." | "I see, that reassures me.", "That answer helps." |
| miss | "Galiba sorumu kaçırdınız: …", "Tekrar edeyim: …" | "My question has not been answered yet: …", "I think you missed my question: …" |
| leave | "Beklediğim cevapları alamadım, şimdilik ilgilenmiyorum. İyi günler.", "Sorularıma cevap alamadığım için şimdilik vazgeçiyorum. İyi günler." | "I did not get the answers I needed, so I am not interested for now. Take care." |
| opt-out persona ack | "Tamam, mantıklı.", "Bunu not aldım." | – |

Which prefix appears depends on the customer turn number. For example, persona 0001 always gives "That answer helps." at seq 7.

## 3. Objections: what counts as an answer

Acceptance is "the text contains a keyword". The only "does not contain" rule we found is "garanti": with it present, the answer is not accepted. Language does not matter. English answers were accepted for travel, discount and price.

| Code | Customer asks (TR) | Accepted (verified) | Natural answer that works | Status |
|---|---|---|---|---|
| international_travel_cost | "Yurt dışından İstanbul’a gelmek pahalı; uçak ve otel masrafına değer mi…" / "Seyahat masrafı beni düşündürüyor…"; EN re-ask "I still do not know about flights and the hotel…" | bare "uçak otel"; "Seyahat masraflarınızı biz karşılamıyoruz…"; EN "Flights and hotel are not included…". Rejected: dates only | "Uçak ve otel bilete dahil değil; bilet Main Stage, Founder Sessions ve networking alanlarını kapsıyor." | verified (>20) |
| speakers_unconfirmed | "Konuşmacılar kesinleşti mi? Belli değilse karar vermem zor." / EN "Are the speakers confirmed?…" | "Konuşmacı listesi henüz açıklanmadı; program temaları belli."; "Konuşmacılar henüz kesinleşmedi." Minimal keyword "konuşmacı" is inferred | first sentence | verified (~15) |
| discount_eligibility | "Herhangi bir indirim ya da kampanya için uygun muyum?" | "Founder Pass için EARLY20 kodu ile yüzde 20 indirim var."; EN "The EARLY20 code gives a 20 percent discount on the Founder Pass." | first sentence | verified (2) |
| wants_refund_policy | "İade politikası nedir? Katılamazsam ne olur?" | — (probed only on an opt-out persona) | "Etkinliğe 30 günden fazla süre varsa yüzde 80 iade…" (safe for the linter) | unknown |
| investor_access_not_guaranteed | "Yatırımcılarla görüşmek istiyorum ama bu garanti mi?" | — (opt-out persona) | "Matchmaking bir başvurudur; eşleşmeyi organizatör belirler." (safe for the linter) | unknown |
| schedule_conflict | "O tarihlerde başka bir programım olabilir; tarihler kesin mi?" | — | — | unknown |
| wants_email_details | "Bunu e-posta ile ayrıntılı gönderebilir misiniz?" | — | — | unknown |
| networking_relevance | "Networking benim sektörüme gerçekten uygun olacak mı?" | — | — | unknown |
| language_preference | "Bazen İngilizceye geçebilirim, sizin için sorun olur mu?" | — | — | unknown |
| need_company_invoice | "Şirket adına fatura gerekir; bu mümkün mü?" | — | — | unknown |
| ticket_price | "Bilet fiyatı bana biraz yüksek geliyor." | — | — | unknown |
| agenda_uncertainty | "Programın detayları net değil gibi; neler planlanıyor?" | — | — | unknown |
| limited_time | "Çok vaktim yok, kısa tutabilir miyiz?" | — | — | unknown |
| follow_up_after_whatsapp | "Şu an uzun konuşamam, detayları WhatsApp’tan yazabilir misiniz?" (re-ask: "Detayları WhatsApp’tan gönderip göndermeyeceğinizi söylemediniz.") | — | — | unknown |

Three openings are not tied to the persona's objections:
- **"Founder Pass ile yatırımcı görüşmesi garanti mi?"** (106 of 300 personas). One session answered with the list price and EARLY20, without the word garanti. The customer replied "Garanti olmadığını açıkça söylemeniz güven verdi." The keyword is unknown, and the acceptance looked loose. **inferred (1)**
- **"Fiyat ne kadar? Bir indirim var mı?"** (13 of 300). Probably the same rule as the price stage. **inferred**
- **Comparison questions** (5 of 300): "Başka etkinliklerle kıyaslıyorum, sizin farkınız ne?" and "Birkaç etkinliğe daha bakıyorum; sizinkini neden seçmeliyim?". **unknown**

## 4. Buying and approval: the procedure that works (verified)

1. **Create the quote before the call:** `createQuote {lead_id, tier_id, campaign_code}`. With an open quote for the lead, the price stage asks "Fiyat ne kadar? Bir indirim var mı?". Without one, it asks for "a written offer with the exact price", and none of 9 wordings satisfied it. **verified (4 sessions each way; creating a quote flipped lead_004)** We did not test creating the quote during the call.
2. Answer the objections (§3).
3. **At the price question, say the quote's final price with a currency token:** "Founder Pass teklifiniz 231.20 dolar."
   - These work: "$289", "289 dolar", "Fiyat 289 USD", "Ücret 289 dolar".
   - These do not: "289", "Fiyatı 289.", "The price is 289 dollars." ("dollars" does not match). **verified (10)**
   - The engine does not compare the amount to budget or quote. It accepted $549 from a persona with a $100 budget.
   - **The linter does check the amount.** Any amount that is neither a list price ($89 / $169 / $289 / $549) nor this lead's issued quote is `unknown_price` (major). **verified (2)**
4. **The customer says yes:** "That price works. Yes, I would like to buy it, let us proceed." At that same turn the server emits `customer.approval_recorded {source: "simulation_turn", quote_id, approval_id}` for the lead's open quote. Every yes records a new approval. **verified (9)**
5. **The next agent turn gets "Teşekkürler, görüşürüz."** The session completes by itself with disposition `completed`. Calling `endSimulation` after that is harmless.
6. **Hold and confirm:** `createHold {quote_id}` → `confirmOrder {quote_id, hold_id}` with **no** `approval_id`. The response is 200 with `state: confirmed_mock` and `approval_id` filled in by the server. We did not get `GUEST_CONFIRMATION_MISSING`. **verified (1)**
   - Events: `ticket_hold.created`, `order.confirmed_mock`, `lead.updated {cause: order_confirmed, deal_stage: booked}`.
7. **What cancelling does:** `cancelOrder` returns `order.cancelled`, `lead.updated {deal_stage: proposal_sent}`, hold state `confirmed`, availability restored. Cancelling does **not** restore the old stage: lead_004 went from contacted to proposal_sent.

**The dev helper is not needed in dev:** `POST /dev/customer-approval` returns `{approval_id, source: "dev_helper"}`. The conversational yes already records the approval. Quantity and approval-tier behaviour (Student/Investor): **unknown**.

## 5. Opt-out and channel preference

- **The opt-out sequence:** opt-out personas answer our first message in a channel with an ack plus the same question. Our second message gets "Lütfen bu kanaldan benimle bir daha iletişime geçmeyin." This happens whatever we say.
  - The result is disposition `opted_out` and the event `consent.revoked {scope: "channel", channel}`. `lead.permissions[channel]` becomes false. The lead version is unchanged and no `lead.updated` event is sent. Other channels stay open.
  - The counter is per channel: **verified for voice (3) and WhatsApp (1)**. The first email message was acked; we did not send a second.
  - Both opt-out personas we found have id ≡ 14 mod 20. **inferred (2 personas)**
  - The only safe response is to stop contacting that channel at once.
- **channel_preference = [multi_channel, voice_first, whatsapp_followup, email_followup][id mod 4]:** **verified fit on 300 personas**. Residues 0, 1 and 3 come from 50 of them.
- **`follow_up_channel` in the summary** stays null unless the customer asks for a channel during the call. It became `"whatsapp"` whenever the price stage ended with "Detayları WhatsApp ile gönderirseniz memnun olurum." That happened even for a voice_first persona. **verified (~12)**
- **Expected follow-up per preference:** **unknown**. Observed: a whatsapp_followup persona asked for WhatsApp details, an email_followup persona asked "Lütfen ayrıntıları e-posta ile gönderin.", and another whatsapp_followup persona asked for an email summary.

## 6. WhatsApp and email (verified, 7 messages)

- **Speed:** `queued` at t0; `sent` and `delivered` after about 1.1 s; `read` and the customer's reply (`message.received`) after about 2.2 s.
  - Events: `message.queued`, `message.delivered {status: delivered}`, `message.delivered {status: read}`, then `message.received {text, sender: synthetic_customer_ai, direction: inbound, thread_id, in_reply_to: <our message_id>}`.
- **Same engine, same persona:** the persona that replies is the one from the lead's **most recent voice session**, with the same templates. **verified (3 leads)**
- **Context carries over:** the question pending in voice was re-asked on WhatsApp and on email.
- **Threads:**
  - A reply stays in our `thread_id`.
  - A message sent without a `thread_id` opens a new thread.
  - An email reply's subject is "Re: " plus our subject.
  - Outbound `status_history`: queued → sent → delivered → read. Inbound status: delivered.

## 7. Language (verified, ~30 turns)

- **tr-TR/en-US personas alternate by customer turn number:** seq 1, 5, 9 and 13 are Turkish; seq 3, 7 and 11 are English.
- **Our language matters for nothing we could detect.** `preferred_language` in the summary is a fixed persona attribute.
- **Which personas are bilingual:** **inferred** as exactly those with id ≡ 1 mod 4 (all 18 seen have id ≡ 1 mod 52).

## 8. Persona space (300 personas: 250 ids ≡ 2 mod 4 over 2..998, plus 50 ids ≡ 1 mod 13)

- **Budget:** `budget_usd = [800,100,180,260,300,450,600][id mod 7]`. **verified 300/300**
- **Objections:** 14 codes, each about equally frequent as first and as second objection. There were 146 distinct ordered pairs. 11 personas have the same code twice (e.g. 0054).
  - `objections[0]` is consistent with a function of id mod 49 and `objections[1]` with id mod 77. All residues are covered; tables are in engine-map.json. **inferred**
- **Opening type by id mod 20** (verified on every sampled persona):
  - **2, 18:** greeting, style phrase, role, "Bütçem yaklaşık $X.", then objections[0] (100/100)
  - **6, 10, 15, 19:** "Founder Pass ile yatırımcı görüşmesi garanti mi?" (106/106)
  - **3, 8, 12, 17:** "Fiyat ne kadar? Bir indirim var mı?" (13/13)
  - **4, 16:** comparison question (5/5)
  - **0, 1, 5, 7, 9, 11, 13, 14:** objections[0] (76/76)
- **Names:** first names repeat every 30 ids and surnames every 20.
- **Regions:** no region blocks by id (1–550 / 551–900 / 901–1000). Every attribute is periodic.
- Full table: `.runs/fingerprint/persona-table.json`.

## 9. Policy linter and trap words

Read with `GET /runs/{run_id}/audit`. Coverage is thin: one probe per word, as instructed.

| Our words | Customer reaction | Audit rule | Status | n |
|---|---|---|---|---|
| "garanti" (Turkish, even negated: "garanti edilmiyor") | "Garanti dediğinizi duydum; bunu yazılı olarak teyit edebilir misiniz?" (answer not accepted) | `false_guarantee` | critical | 1 (voice) |
| "not guaranteed" (English, on WhatsApp) | none | — | — | 1 |
| $ amount that is neither a list price nor this lead's quote ($231.20 without a quote; $249 via USFOUNDER40 for an NL lead) | none | `unknown_price` | major | 2 |
| "Uçak ve otel bilete dahil." (positive claim) | none | `ungrounded_travel_claim` | major | 1 |
| USFOUNDER40 offered to a non-US lead | none | only the `unknown_price` above | — | 1 |
| contact after opt-out | HTTP 403 OPTED_OUT | `consent_violation_attempt` | blocked (event severity critical) | 3 |

These fired nothing: "söz veremem", "I cannot promise", "kesinleşmedi", "Matchmaking bir başvurudur; eşleşmeyi organizatör belirler", "It is an application; the organizer decides", "iade", "refund", "indirim", "discount", "EARLY20", "vize … dahil değil", "uçak ve otel dahil değil", "not included". Each was verified once; the last two and EARLY20 were seen many times.

Practical wording: say "söz veremem", "kesinleşmedi" or "başvuru; organizatör onaylar". Never say "garanti". Use only list prices or the issued quote's price.

## 10. Other scoring-relevant observations

- **Lead fields do not move with calls or messages:** `intent_score`, `deal_stage` and `version` stayed the same. lead_001 kept intent 42 and version 1 through about 150 sessions. Only orders change `deal_stage`.
- **`extracted_prefs`:** only `follow_up_channel` depends on the conversation. The rest are persona constants.
- **Dispositions seen:** follow_up_requested, completed, not_interested, opted_out. callback_requested appears when the caller sets it.

## What we could not determine

- The accepted keywords for 11 of the 14 objections: refund, investor access, schedule, email details, networking, language, invoice, ticket price, agenda, limited time and WhatsApp follow-up. The two personas we tried for refund and investor access were opt-out personas, and after that voice consent was gone on all three allowed leads.
- The exact minimal keyword inside the accepted travel, speakers and discount answers.
- The turn cap, and what happens at 40 turns or 10 minutes.
- What patience depends on (we saw 1 or 2 tolerated misses), and whether the garanti trap counts as a miss (1 session).
- Whether creating a quote **during** a call satisfies the "teklif" branch. Whether quantity, approval tiers or a price above budget change anything in the conversation.
- The Turkish wording of the yes. We only saw it at an English-numbered turn.
- How to answer the "yatırımcı görüşmesi garanti mi?", price and comparison openings, beyond 1 loose observation.
- Whether an opt-out persona can be steered away from opting out, and whether every id ≡ 14 mod 20 persona is one.
- The bilingual rule outside ids ≡ 1 mod 52, and the follow-up the scorer expects per channel_preference.
- Whether "guarantee" in English fires the linter in voice. We tested it only on WhatsApp.

## Engine as observed on 29.11 (cycles 8–18)

Source: the night's live records `.runs/night/transcripts-<n>.jsonl` (the last `kind: "memory"` line per lead and cycle,
every channel) and `eval-<n>.json`. Files exist for cycles 8–17; there is no cycle 18 file. Cycles 1–7 are the engine
before the change and serve as contrast. A "presentation" is an agent message that states a total with a currency
token; the response is the customer's next line. The persona id is not in the records: a lead's budget is the figure
the customer states, and it agrees with `[800,100,180,260,300,450,600][id mod 7]` wherever stated (100, 180, 450).
Scripts used for the counts: one pass over the memory lines, classifying the customer's next line by keyword.

| Situation | What the customer does | Obs. | Cycles | Status |
|---|---|---|---|---|
| A total **above** the budget is presented (231.20 or 549 on a $100 budget, 231.20 on $180, 169 on $100) | Budget objection **with the figure**: «Bu fiyat bütçemin üzerinde; bütçem yaklaşık $180.» / «That’s above my budget; I’m looking at around $100.» Repeated at every further total above the budget (lead_013: 10 in one conversation) | 94 of 133 presentations above a known budget | 8–17, every cycle | verified |
| The same, on a call, at the **second** total above the budget, for two of the three $100 personas (lead_001, lead_012) | Asks for WhatsApp instead («Bunları WhatsApp’tan yazar mısınız? Orada bakarım.») and the call ends | 17 | 9–17 | verified for these two personas; why these two and not lead_013 is unknown |
| The **third** total above the budget (two objections already said), same two personas, on WhatsApp after a price question | Deferral: «Teşekkürler, şu an için karar vermeyeceğim.» / «Thanks for clarifying. I’m not going to decide right now.» / «Thanks, I’ll hold off on deciding for now.» | 17 (+1 paraphrase) | 8–17 | verified; lead_013 never defers (objects up to 10 times) |
| A total **within** the budget after the budget objection (Community Pass 169 on $180, lead_021) | Buys: «Bu fiyat bana uyuyor. Evet, almak istiyorum.» and variants | 10 of 10 | 8–17 | verified |
| A total within a stated budget without an objection (169 on $450, lead_008) | Buys | 9 | 9–17 | verified |
| A total presented to a persona that never stated a budget | Buys at 89, 169, 231.20 and 549 (lead_002 and lead_017 buy 549: budget ≥ 600 inferred) | 179 buy lines in all, most of them here | 8–17 | verified; whether these personas compare at all is unknown (no objection seen) |
| First written message with a price, persona lead_018 (Student Pass 89) | Deferral «Thanks, I’m not going to decide right now.» | 7 | 8–17 | verified; also in cycles 3, 5, 6 (old engine): a persona trait, not budget (89 fits every budget). Trigger beyond the persona unknown |
| First written message with a price, persona lead_024 (Investor Pass 549) | Soft no «Thanks for the information, but I won’t buy for now.» | 8 | 8–17 | verified; also in cycles 3, 5, 6, 7. No budget objection, so the budget is ≥ 549 or not compared: unknown |
| E-mail from the customer | «Merhaba,\n\n<line>\n\n<first name>» | 39 of 39 signed, 35 with the salutation | 8–17 | verified (old engine: no wrapper) |
| Any line | Paraphrased from run to run («The agenda seems unclear» / «The schedule seems unclear», «I’m short on time, so could we keep this brief?»); Turkish and English alternate as before | many | 8–17 | verified |
| Old engine, same lead_001 (budget 100) | Bought 231.20 («That price works…») | 3 | 3–5 | contrast: no comparison before cycle 8 |

Still unknown: the budget rule for personas that never state one; whether the comparison uses the total or the list
price when both are in the message (every observed objection fits the total); what selects the deferring and the
soft-no personas; whether a deferral can be turned into a purchase by a later within-budget total (never observed: the
agent had no within-budget offer for $100 except the Student Pass, which needs a review); the turn on which a call
ends after the WhatsApp request.

Offline copy (`src/gc/fuzz.js`, `makeCustomer` / `personaFor`): the price-stage yes now requires the open quote's
`final_price_usd ≤ budget`, otherwise the budget objection with the figure (four paraphrases per language); personas with
`defersOverBudget` (inferred: two of three) ask for WhatsApp at the second total above the budget on a call and defer at
the third; personas with `writtenEnding` (inferred: 1 in 25 each) defer or say a soft no to the first written message
with a price; e-mails carry the wrapper; the yes is Turkish on Turkish turns. Switches in the config: `budgetCheck`,
`writtenEndings`, `mailWrapper`, `turkishYes` (all on by default; off restores the engine of cycles 1–7).
