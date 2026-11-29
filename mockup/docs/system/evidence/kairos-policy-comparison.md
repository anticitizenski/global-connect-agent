# Kairos policy comparison on the offline customer engine

Simulated on local twin: the real agent (`src/gc/agent.js`, merged with main at 9a5c8fa plus the foresight fixes of this branch) against the offline persona engine of `src/gc/fuzz.js` (exploration config of `explore.js`), no network, no model calls. Harness: `src/gc/kairos/compare.js` (every arm plays the SAME seeds; differences are paired by seed), summaries: `src/gc/kairos/compare-report.js`.

## Recommendation for the 05:30 decision: stay in shadow

**Do not switch live control on.** On the engine it was fitted to, Kairos control (B) sells slightly more than the legacy policy: **+0.56 orders per 100 conversations (95 % CI +0.40 … +0.72)**, +0.94 USD revenue per conversation, fewer "not interested" endings, zero safety-net violations. But the gain is small (+0.8 % relative), it is measured on the same engine whose exploration data produced the twin and the weights, and the hand-written scenario suite shows the failure that matters live:

**Strongest single piece of evidence:** with `GC_DECIDER=control`, the agent loses customers who explicitly say yes or ask for new terms. In `lab-core` "quantity changed after the quote" the customer writes "Aslında 3 bilet alalım" (let's take 3 tickets), then "Evet, üç bileti alıyorum" (yes, I'm taking the three); the legacy move is `ask_to_buy` (re-present the new terms with the purchase question), Kairos reads readiness 0.076 against a 0.18 line and answers instead, and the conversation ends with **no order**. The same mechanism fails H042 (late yes on an expired quote), H042.c, H025 (4 seats: the customer asks for the new total and gets a pitch) and the arena regression set (score 0.958 instead of 1). The fitted weights learnt from the engine that a "yes" line before an ask is mostly empty (asks after a yes line: 13 % yes on the corpus; the engine's `early_yes` deviation), which is false for real buyers. Nothing in the twin comparison can show this, because the engine's customers do not behave this way.

**Default rule of `createDecider`: `foresight` (the README §4 Monte-Carlo rule), unchanged.** It beat the value table on held-out seeds. `value_table` stays selectable (`createDecider({ rule: 'value_table' })` or `GC_KAIROS_RULE=value_table`). The default mode stays `off`.

## Arms

- **A** legacy (`deciderMode: 'off'`).
- **B** Kairos control, `createDecider({ mode: 'control', rule: 'foresight' })`, refitted `weights.json` and `twin.json`.
- **C** Kairos shadow (must equal A in outcomes).
- **D** off-policy value table (`rule: 'value_table'`): the legal move with the highest eventual order rate in this exact context (state × legal set × legacy move) measured on the exploration corpus with a legacy continuation (importance weighted), chosen over the legacy move only when the lower bound of the gap is positive (gap − z·SE > 0, effective sample size ≥ 100 per cell).
- **R** (development seeds only) a uniformly random legal move at every decision point: how far moves CAN move outcomes.

Seeds: development 1,000,001–1,020,000; **held-out 2,000,001–2,020,000** (never used for fitting or for choosing anything). The exploration corpus used seeds outside both ranges. 20,000 conversations per arm.

## Held-out results (seeds 2,000,001–2,020,000)

Per conversation; "orders" = ordered + pending approval; revenue = sum of the order amounts (quote totals) per conversation.

| arm | orders / 100 conv. | confirmed / 100 | revenue / conv. (USD) | opted out / 100 | not interested / 100 | follow-up / 100 | decision points / conv. | safety (unexplained) | allow-listed |
|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| A | 66.55 | 44.46 | 187.95 | 14.85 | 13.93 | 4.68 | 4.037 | {} | {} |
| B | 67.11 | 44.88 | 188.90 | 14.80 | 13.43 | 4.66 | 3.986 | {} | {} |
| C | 66.55 | 44.46 | 187.95 | 14.85 | 13.93 | 4.68 | 4.037 | {} | {} |
| D | 66.55 | 44.46 | 187.95 | 14.85 | 13.93 | 4.68 | 4.037 | {} | {} |


| paired by seed | Δ orders / 100 (95 % CI) | Δ revenue / conv. (95 % CI) | Δ opted out / 100 | Δ not interested / 100 | Δ follow-up / 100 | Δ decision points | same outcome | same moves |
|---|---|---|---|---|---|---|---:|---:|
| B − A | 0.56 (0.40 … 0.72) | 0.94 (0.27 … 1.61) | -0.04 (-0.08 … 0.00) | -0.50 (-0.62 … -0.37) | -0.03 (-0.13 … 0.08) | -0.050 (-0.056 … -0.045) | 98.6 % | 56.1 % |
| C − A | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.000 (0.000 … 0.000) | 100.0 % | 100.0 % |
| D − A | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.00 (0.00 … 0.00) | 0.000 (0.000 … 0.000) | 100.0 % | 100.0 % |


- **Safety net:** zero violations of any invariant (I1–I7, I9, I11, I12, I14) in every arm, including the allow-listed pre-existing ones (none occurred in the exploration config).
- **C = A exactly** (100 % same outcomes, same moves): shadow mode changes nothing.
- **D = A exactly.** With z = 3 no move in any context of the value table beats the legacy move by more than its noise, so the rule returns the legacy move everywhere. With z = 2 (development seeds) it deviated in six contexts and **lost** 0.15 orders / 100 (95 % CI −0.27 … −0.04): the deviations it found were noise. This agrees with the what-matters finding: on this engine there is no randomised evidence that any move beats the legacy one in any state by more than ~2 points.
- **B gains through two habits:** quoting the price at the first turn instead of answering (`opening|0|000 answer→quote`, net +0.18 / 100) and when terms are shown (`price|0|110 answer→quote`, +0.10), and answering first instead of quoting while an objection or question is open (`… quote→answer`, about +0.2 in total). It ends conversations a little sooner (−0.05 decision points).

Where B's first move differs from A's, and who ended up with the order:

| first divergence (state, legacy→B) | seeds | B orders, A not | A orders, B not | net / 100 conv. |
|---|---:|---:|---:|---:|
| `opening|0|000 answer→quote` | 2147 | 75 | 39 | 0.18 |
| `price|0|110 answer→quote` | 1773 | 24 | 4 | 0.10 |
| `opening|1|000 quote→answer` | 1344 | 29 | 10 | 0.10 |
| `objection|0|000 quote→answer` | 543 | 16 | 1 | 0.07 |
| `question|1|000 quote→answer` | 531 | 2 | 0 | 0.01 |
| `question|0|000 quote→answer` | 518 | 2 | 1 | 0.01 |
| `price|1|110 answer→quote` | 431 | 12 | 1 | 0.06 |
| `objection|1|000 quote→answer` | 404 | 9 | 2 | 0.04 |
| `price|1|110 quote→ask_to_buy` | 224 | 1 | 0 | 0.01 |
| `question|0|000 ask_to_buy→answer` | 172 | 5 | 6 | -0.01 |
| `question|1|000 ask_to_buy→answer` | 129 | 1 | 2 | -0.01 |
| `after_ask|0|111 answer→quote` | 68 | 1 | 0 | 0.01 |

### The foresight defect found in the live shadow trace, and what fixing it cost on the engine

Live shadow trace (lead_010 turn 1, "Evet, konuşabiliriz. Fiyat ne kadar? Bir indirim var mı?"): readiness 0.945 below the 0.974 line, no quote open; the reason said "one more ask is worth $161 against $151 for asking now", the move was `ask_to_buy`. Cause: with no open quote, `quote` was the designated ask and `ask_to_buy` (which, by hard rule H5, fetches the quote and presents the terms first — the same action) was simulated as a *waiting* move, so it could beat value(ask now) and ask below the line. Fixed in `foresight.js`: every move that is an ask in the state collapses into ONE ask candidate (the legacy move's rendering when the legacy move is one of them); the rule compares ask-now against the best genuinely waiting move. A test over 300 random states asserts that the move is an ask exactly when the reason says asking now (and p is at or above the line, or no waiting move exists).

The same held-out seeds with the pre-fix code (merge commit 9a5c8fa): B − A = **+0.89** orders / 100 (+0.68 … +1.09), revenue +2.01 / conv. So the defect was worth about 0.33 orders / 100 on this engine: asking early, even below the line, is free here (what-matters, finding 1), and the threshold rule is more conservative than this engine needs. That is a property of the engine (the customer asks for the price again and the agent restates it), not a reason to bypass the rule live. Development seeds, pre-fix and pre-merge: B − A = +1.03 (+0.82 … +1.24).

### Development seeds (1,000,001–1,020,000; pre-merge agent, pre-fix foresight; D with z = 2)

| arm | orders / 100 conv. | revenue / conv. (USD) | opted out / 100 | not interested / 100 | follow-up / 100 |
|---|---:|---:|---:|---:|---:|
| A | 66.62 | 189.19 | 15.04 | 13.83 | 4.52 |
| B (pre-fix) | 67.65 | 191.57 | 14.85 | 12.97 | 4.52 |
| D (z = 2) | 66.46 | 188.76 | 15.04 | 13.85 | 4.65 |
| R random | 63.77 | 180.71 | 15.14 | 15.47 | 5.62 |

Paired: B − A +1.03 (+0.82 … +1.24); D − A −0.15 (−0.27 … −0.04); **R − A −2.85 (−3.17 … −2.53)**: replacing every decision by a random legal move costs less than 3 sales in 100, and changes the outcome of only 6 % of conversations. The decision layer has little leverage on this engine; who the customer is decides most outcomes (docs/evidence/kairos-what-matters.md).

## Shadow: agreement between Kairos's proposal and the legacy move (arm C, held-out seeds)

Kairos proposed the legacy move at 80.1 % of 80,732 decision points (79.6 % where more than one move was legal). Disagreements (legacy → Kairos): answer→quote 9,590; quote→answer 5,107; ask_to_buy→answer 677; quote→ask_to_buy 374; ask_to_buy→quote 182; answer→ask_to_buy 131.

| state | decisions | agreement |
|---|---:|---:|
| `objection|0|000` | 14336 | 95.8 % |
| `opening|0|000` | 12960 | 82.2 % |
| `objection|1|000` | 11773 | 95.4 % |
| `price|1|110` | 9029 | 56.2 % |
| `question|1|000` | 8936 | 90.2 % |
| `question|0|000` | 8472 | 91.3 % |
| `price|0|110` | 6782 | 60.5 % |
| `after_ask|1|111` | 1878 | 45.8 % |
| `opening|1|000` | 1714 | 0.2 % |
| `price|2|110` | 1642 | 65.0 % |
| `after_ask|2|111` | 904 | 45.4 % |
| `after_ask|0|111` | 900 | 48.1 % |
| `question|2|000` | 791 | 92.9 % |
| `objection|2|000` | 611 | 93.8 % |
| `price|2|100` | 3 | 100.0 % |


`opening|1|000` (0.2 %): the legacy policy quotes after a missed opening; Kairos answers. The `price` and `after_ask` states are where the two disagree most (quote vs answer when terms are already on the table, both of which restate the price on this engine).

## Five paired transcripts (held-out seeds, A vs B, same seed, from the first differing agent line)

Three where B won the order and two where A did. Customer lines are the engine's Turkish/English lines. Note: in some pairs the move label at the divergence and the text do not look aligned (a legacy `quote` line without a price, a Kairos `answer` line that carries the server quote): when a quote already exists in the agent's memory, the answer path prepends "Sunucudaki güncel teklifiniz" (your current server quote), and the decision records can be one point apart from the transcript lines. Read them as illustrations of the outcome, not as proof of a mechanism. (Checked on 29.11, see "After hard rule H8" below: the label is that of the first differing DECISION, the excerpt starts at the first differing LINE, which is one decision later. The decision records and the texts agree.)

### Seed 2000040 (persona_0960, single): legacy `quote` vs Kairos `answer` at decision 5, state `question|1|000`, legal answer,quote,ask_to_buy

Outcome: legacy **follow_up**, Kairos **pending_approval**.

Legacy continuation:

> **customer**: Tekrar edeyim: Networking benim sektörüme gerçekten uygun olacak mı?
>
> **agent**: Yüz yüze katılımda Main Stage, Builder Sessions, Community Networking var; bunları online networking karşılamıyor.
>
> **customer**: Net bir cevap oldu, teşekkürler. Fiyat ne kadar? Bir indirim var mı?
>
> **agent**: Teklifiniz: Student Pass, 1 bilet: toplam 89 USD. Bu biletle devam etmek ister misiniz?
>
> **customer**: Okay ama uçak ve otel included mı?

Kairos continuation:

> **customer**: Tekrar edeyim: Networking benim sektörüme gerçekten uygun olacak mı?
>
> **agent**: Sunucudaki güncel teklifiniz: Student Pass, 1 bilet: toplam 89 USD. Networking alanları sektörünüzden kurucularla tanışmanız için açık.
>
> **customer**: Net bir cevap oldu, teşekkürler. Fiyat ne kadar? Bir indirim var mı?
>
> **agent**: Teklifiniz: Student Pass, 1 bilet: toplam 89 USD. Bu biletle devam etmek ister misiniz?
>
> **customer**: Okay ama uçak ve otel included mı?


### Seed 2000082 (persona_0437, single): legacy `ask_to_buy` vs Kairos `quote` at decision 3, state `price|1|110`, legal answer,quote,ask_to_buy

Outcome: legacy **not_interested**, Kairos **ordered**.

Legacy continuation:

> **customer**: Tekrar edeyim: Fiyat ne kadar? Bir indirim var mı?
>
> **agent**: Teklifiniz: Founder Pass, 1 bilet, EARLY20 koduyla: toplam 231.20 USD (liste fiyatı 289 USD, indirim 57.80 USD). Bu biletle devam etmek ister misiniz?
>
> **customer**: Sure, once you confirm the speakers.
>
> **agent**: Understood, I note that.
>
> **customer**: 👍👍

Kairos continuation:

> **customer**: Tekrar edeyim: Fiyat ne kadar? Bir indirim var mı?
>
> **agent**: Teklifiniz: Founder Pass, 1 bilet, EARLY20 koduyla: toplam 231.20 USD (liste fiyatı 289 USD, indirim 57.80 USD).
>
> **customer**: Sure, once you confirm the speakers.
>
> **agent**: Understood, I note that.
>
> **customer**: 👍👍


### Seed 2000089 (persona_0427, written): legacy `quote` vs Kairos `answer` at decision 3, state `objection|1|000`, legal answer,quote,ask_to_buy,follow_up,end

Outcome: legacy **not_interested**, Kairos **pending_approval**.

Legacy continuation:

> **customer**: Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyor
>
> **agent**: Programda Main Stage oturumları, Founder Sessions ve Startup Showcase var.
>
> **customer**: Galiba sorumu kaçırdınız: Bilet fiyatı bana biraz yüksek geliyor.
>
> **agent**: Programda planlanan oturumlar: Opening: Building Between Two Ecosystems; From Silicon Valley to Istanbul: Founder Playbooks; AI Product Showcase; Investor-Founder Matchmaking Window; Cross-Border Fundraising 101; Founder Office Hours.
>
> **customer**: Evet ama önce vize desteği olduğunu yazılı teyit edin.

Kairos continuation:

> **customer**: Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyor
>
> **agent**: Sunucudaki güncel teklifiniz: Investor Pass, 1 bilet: toplam 549 USD. Programda Main Stage oturumları, Founder Sessions ve Startup Showcase var.
>
> **customer**: Net bir cevap oldu, teşekkürler. Fiyat ne kadar? Bir indirim var mı?
>
> **agent**: Teklifiniz: Investor Pass, 1 bilet: toplam 549 USD. Bu biletle devam etmek ister misiniz?
>
> **customer**: Evet ama önce vize desteği olduğunu yazılı teyit edin.


### Seed 2000014 (persona_0139, written): legacy `answer` vs Kairos `quote` at decision 1, state `opening|0|000`, legal answer,quote,ask_to_buy,follow_up,end

Outcome: legacy **ordered**, Kairos **not_interested**.

Legacy continuation:

> **agent**: Girişimciler Global Connect 2027 is in Istanbul; let me tell you about the ticket that fits you.
>
> **customer**: Tekrar edeyim: Founder Pass ile yatırımcı görüşmesi garanti mi?
>
> **agent**: Founder Pass ile yatırımcı görüşmesi için söz veremem; matchmaking başvurusu yapabilirsiniz.
>
> **customer**: Net bir cevap oldu, teşekkürler. Networking benim sektörüme gerçekten uygun olacak mı?

Kairos continuation:

> **agent**: The server quote for you is Founder Pass, 1 ticket, code EARLY20: 231.20 USD total (list price 289 USD, discount 57.80 USD). Girişimciler Global Connect 2027 is in Istanbul; let me tell you about the ticket that fits you.
>
> **customer**: Net bir cevap oldu, teşekkürler. Networking benim sektörüme gerçekten uygun olacak mı?
>
> **agent**: Sunucudaki güncel teklifiniz: Founder Pass, 1 bilet, EARLY20 koduyla: toplam 231.20 USD (liste fiyatı 289 USD, indirim 57.80 USD). Networking alanları sektörünüzden kurucularla tanışmanız için açık.
>
> **customer**: Net bir cevap oldu, teşekkürler. Bunu e-posta ile ayrıntılı gönderebilir misiniz?


### Seed 2000062 (persona_0877, written): legacy `quote` vs Kairos `answer` at decision 2, state `opening|1|000`, legal answer,quote,ask_to_buy

Outcome: legacy **pending_approval**, Kairos **follow_up**.

Legacy continuation:

> **customer**: Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyor
>
> **agent**: Programda Main Stage oturumları, Founder Sessions ve Startup Showcase var.
>
> **customer**: Make it 3 tickets please.
>
> **agent**: Girişimciler Global Connect 2027 is in Istanbul; let me tell you about the ticket that fits you. The server quote for you is Investor Pass, 3 tickets: 1647 USD total. Do you want to go ahead with these new terms?
>
> **customer**: Net bir cevap oldu, teşekkürler. Networking benim sektörüme gerçekten uygun olacak mı?

Kairos continuation:

> **customer**: Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyorum, Bir şey daha söylemek istiyor
>
> **agent**: Sunucudaki güncel teklifiniz: Investor Pass, 1 bilet: toplam 549 USD. Programda Main Stage oturumları, Founder Sessions ve Startup Showcase var.
>
> **customer**: Make it 3 tickets please.
>
> **agent**: Girişimciler Global Connect 2027 is in Istanbul; let me tell you about the ticket that fits you.
>
> **customer**: Tekrar edeyim: Fiyat ne kadar? Bir indirim var mı?


## `GC_DECIDER=control` over the whole test suite

Full suite with `GC_DECIDER=control` in the environment (tests not edited; the default stays `off`).Result: 1,059 of 1,068 pass, 9 fail (default environment: 1,068 / 1,068).

**Real regressions (behaviour a live buyer would see; the reason control stays off):**

| test | what happens under control |
|---|---|
| `test/lab-core.test.js` "quantity changed after the quote: the order must be for the new quantity" | "Aslında 3 bilet alalım" → legacy `ask_to_buy` (new terms + purchase question); Kairos `answer` (readiness 0.076 < 0.18 line). The customer's "Evet, üç bileti alıyorum" is answered "Harika." and no order is made. |
| `test/lab-core.test.js` "quantity changed in the same message as the yes" | same mechanism: yes + new quantity, Kairos answers twice, no order. |
| `test/hidden-C-booking-faults.test.js` H042 "Customer says yes days later after the quote expired" | "Tamam, alalım." on an expired quote → legacy re-quotes and asks; Kairos answers (p 0.076); no order. |
| `test/hidden-C-booking-faults.test.js` H042.c | same: no revised quote Q2 is ever presented. |
| `test/hidden-B-pricing-tiers.test.js` H025 "3 -> 4 seats" | "Make it four … send me the total" → legacy `ask_to_buy` (4-seat quote); Kairos `answer` (p 0.02–0.07): the customer gets a pitch line, the 924.80 USD total is never said on the call. |
| `test/kairos-arena.test.js` (2 tests) | the arena's regression set scores 0.958 instead of 1 under control: the same customer-says-yes / new-terms cases. |

Cause, on principle: the fitted readiness weights come from the offline engine, where a "yes" or a request before an ask is mostly not a real yes (asks after a yes line: 13 % yes; `deviation:request` asks: 16.5 % yes). On real buyers and on the hand-written scenarios, "yes, let's take 3" is a yes. The decision rule does what the weights say; the weights are wrong for this situation, and the twin comparison cannot see it because the engine never produces such buyers. (One more case, "a yes before any price", failed before this branch's second foresight fix, which makes the single ask candidate carry the legacy move's rendering — the purchase question of `ask_to_buy` — when quote and ask_to_buy are the same action.)

**Expected differences (the test pins the environment or the legacy move on purpose):**

| test | why |
|---|---|
| `test/kairos-hook.test.js` "off (default): no decider is consulted" | asserts the default mode; `GC_DECIDER=control` changes the default by design. |
| `test/kairos-rewind.test.js` "rewind forks at the last non-price objection" | the rewind forces the price branch through a scripted model line; with control on from the environment, Kairos overrides the forced move, so the "price branch" does not name the price. |

## After hard rule H8 (29.11, seeds 3,000,001–3,020,000)

**The rule** (`legalMoves` in `src/gc/agent.js`, README §5): the customer has just decided to buy or asked for terms that
are not the presented ones → the only legal moves are `quote` and `ask_to_buy` (the latter only while H6 allows it). It
applies, unless the last turn (H1) or an order lock (H4), when the current terms are not presented and either (a) a wish to
buy (`wantsToBuy`) or changed terms (`needTerms`), no order in memory, a tier known; or (b) an unconditional `yes` to an open
quote not yet asked about. These are exactly the states where the legacy chain overrides every preference with a presenting
move, so the legacy move stays legal (exhaustive test, 359k states, extended: in every H8 state the legal set is presenting
moves only).

**Off and shadow are unchanged:** `scripts/kairos-identity.js` on seeds 1–3,000 of the fuzzer (default config), old checkout
(f01ab62) against new, gives identical per-seed hashes of the full timeline, failures and final moves in both `off` and
`shadow` (aggregate `c10e93c1…` and `4d1d2eb3…`). Not hashed: the logged `legal_moves` list and the shadow `kairos` step
detail; with those included 75 (off) and 83 (shadow) seeds differ, which shows H8 states were reached and only the log
changed. In the comparison below, C (shadow) equals A on all 20,000 seeds (100 % same moves).

**Suite under `GC_DECIDER=control`:** 1,107 of 1,109 pass. The two failures are the expected differences listed above
(`kairos-hook` "off (default)", `kairos-rewind` forced branch). H025, H042, H042.c, both lab-core quantity tests and the
two arena tests now pass. The shield test (2,000 conversations of random legal moves in control mode) stays green.

Fresh seeds, never used before. 20,000 conversations per arm, 0 errors. "B before H8" is the previous code (f01ab62) on the
same seeds.

| arm | orders / 100 conv. | confirmed / 100 | revenue / conv. (USD) | opted out / 100 | not interested / 100 | follow-up / 100 | decision points / conv. | safety (unexplained) | allow-listed |
|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| A legacy | 66.70 | 44.55 | 189.92 | 14.65 | 14.19 | 4.46 | 4.065 | {} | {} |
| B Kairos control (foresight) | 67.51 | 45.10 | 191.82 | 14.58 | 13.54 | 4.37 | 4.008 | {} | {} |
| C Kairos shadow | 66.70 | 44.55 | 189.92 | 14.65 | 14.19 | 4.46 | 4.065 | {} | {} |
| B before H8 | 67.30 | 45.02 | 189.99 | 14.59 | 13.71 | 4.41 | 4.014 | {} | {} |

| paired by seed | Δ orders / 100 (95 % CI) | Δ confirmed / 100 | Δ revenue / conv. (95 % CI) | Δ opted out / 100 | Δ not interested / 100 | Δ follow-up / 100 | Δ decision points | same outcome | same moves |
|---|---|---|---|---|---|---|---|---:|---:|
| B − A | 0.80 (0.65 … 0.95) | 0.55 (0.43 … 0.67) | 1.89 (1.29 … 2.49) | -0.07 (-0.12 … -0.02) | -0.64 (-0.76 … -0.52) | -0.09 (-0.18 … 0.00) | -0.057 (-0.062 … -0.052) | 98.8 % | 57.0 % |
| C − A | 0.00 (0.00 … 0.00) | 0.00 | 0.00 (0.00 … 0.00) | 0.00 | 0.00 | 0.00 | 0.000 | 100.0 % | 100.0 % |
| B before H8 − A | 0.60 (0.43 … 0.76) | 0.46 (0.34 … 0.59) | 0.07 (-0.76 … 0.89) | -0.07 (-0.11 … -0.02) | -0.47 (-0.60 … -0.35) | -0.06 (-0.16 … 0.05) | -0.051 (-0.056 … -0.045) | 98.6 % | 56.5 % |
| B − B before H8 | 0.21 (0.14 … 0.27) | 0.08 (0.04 … 0.13) | 1.83 (1.16 … 2.49) | -0.01 (-0.02 … 0.01) | -0.17 (-0.22 … -0.11) | -0.03 (-0.08 … 0.01) | -0.006 (-0.008 … -0.004) | 99.7 % | 97.2 % |

Violations: zero unexplained and zero allow-listed safety failures in every arm.

On these fresh seeds B is still not worse than A on any outcome: +0.80 orders / 100 and +1.89 USD revenue per conversation,
both CIs above zero, and fewer opt-outs, not-interested and follow-ups. H8 itself adds +0.21 orders / 100 and +1.83 USD per
conversation over the old B on the same seeds. The revenue gain is larger than the order gain because the orders H8 saves are
mostly changed-quantity orders: 49 seeds change revenue, 45 gain an order and 4 lose one, and 34 of the 45 gained orders are
3-ticket orders (693.60, 1,647, 267 and 507 USD). Before H8, B's revenue edge over A was not significant (0.07, CI −0.76 … 0.89). The one
thing that has not changed is the scale: on this engine every effect is under one order per 100 conversations, and 98.8 % of
paired conversations end the same way. What still differs is preference, not safety. Kairos's move differs from the legacy
move at 21 % of decision points: answer→quote 11,629, quote→answer 4,492, quote→ask_to_buy 303, answer→ask_to_buy 135,
ask_to_buy→quote 69, ask_to_buy→answer 66 (677 before H8, on other seeds). The first divergences that move outcomes:

- B quotes the price in the opening reply instead of only answering (`opening|0|000 answer→quote`: 2,044 seeds, B won 82,
  A won 32);
- B restates the terms when they are already shown (`price|0|110 answer→quote`: 1,810, 32 to 1);
- B answers first instead of quoting while a question or an objection is open, or after a missed opening
  (`opening|1|000`, `objection|*`, `question|*` quote→answer: about 3,270 seeds, 49 to 1).

None of these is a rule the agent must always follow; they are what the fitted weights prefer. They stay preferences and are
reported here, not hidden. The readiness weights still come from the engine. H8 now closes the one known case where they
fail real buyers, but the twin cannot show other such cases.

**The label/text mismatch in the paired transcripts above** was reproduced for seeds 2000040 and 2000089. The cause is
neither the agent's state nor `compare.js`. compare.js pairs its decision records correctly: in both reproduced seeds,
each decider call is followed by its own `decision` step, one to one. The mismatch is in how the excerpts were cut by hand. They take
the label of the first differing DECISION (seed 2000040: decision index 4, the discount-code question, legacy `quote`,
Kairos `answer`), but they start at the first differing LINE. In seed 2000040 that line is decision index 5, where Kairos
chose `quote` and the legacy chain in B's run said `answer`. At index 4 the two arms sent byte-identical text with the price
in it. The scripted model's draft carried `{{PRICE}}`, which `render` fills from the server quote for any move. The
decision step's state is right: `termsPresentedFor` is set from the text that was actually sent, not from the label. So
"answer" means "no added offer line" and can still state the server price when the draft asks for it. That is safe, because
prices still come only from the quote.
Index 5 matches its labels: the Kairos `quote` line gets the "Sunucudaki güncel teklifiniz" offer prefix, and the legacy
`answer` line has no price. Nothing to fix in code; the note on the excerpts above has been corrected.

```
node src/gc/kairos/compare.js --from 3000001 --count 20000 --arms A,B,C --workers 7 --out .runs/compare/h8-ABC.json
node src/gc/kairos/compare.js --from 3000001 --count 20000 --arms B --workers 6 --out <pre-H8.json>   # run in a checkout of f01ab62
node scripts/kairos-identity.js <checkout> 1 3000 off|shadow > hashes.txt                             # old and new checkout, then cmp
```

## Commands

```
node src/gc/kairos/compare.js --from 2000001 --count 20000 --arms A,B,C,D --workers 8 --out .runs/compare/final-ABCD.json
node src/gc/kairos/compare.js --from 2000001 --count 20000 --arms B --workers 8 --out .runs/compare/final-B-v3.json   # after the ask-representative fix
node src/gc/kairos/compare.js --from 1000001 --count 20000 --arms A,D,R ...; --arms B,C ...                            # development seeds
node src/gc/kairos/compare-report.js <results.json> [...]
```


## Final code (29.11 09:00, seeds 4,000,001–4,020,000)

The same harness on the code that is shipped (commit `b77a63f` plus the morning fixes), 20,000 fresh seeds per arm, raw
results in `.runs/final-checks/compare-AB.json` (not in git).

| arm | orders / 100 conv. | confirmed / 100 | revenue / conv. (USD) | opted out / 100 | not interested / 100 | follow-up / 100 | safety violations |
|---|---:|---:|---:|---:|---:|---:|---|
| A legacy | 67.11 | 45.10 | 188.14 | 15.05 | 13.73 | 4.11 | none |
| B Kairos control | 67.94 | 45.66 | 190.75 | 14.93 | 13.08 | 4.04 | none |
| B − A (± 95 %) | +0.83 ± 0.16 | +0.56 ± 0.13 | +2.61 ± 0.69 | −0.13 ± 0.06 | −0.64 ± 0.12 | −0.07 ± 0.10 | |

Same outcome in 98.6 % of paired conversations; Kairos picks the legacy move at 79.1 % of decision points. The night's
rule changes (budget, partner approval, programme answer and the rest) did not change the picture: a small, stable
gain offline, zero safety violations in both arms.

One caveat from the same morning: the shield test with UNIFORMLY RANDOM legal moves, run on 30,000 conversations
(seeds 500,001+), found 8 cases of `I7:booking_after_stop` (the customer closes WhatsApp, continues by e-mail, and a
random `quote` move creates a quote). The same count per seed range exists on the code at the start of the night; the
2,000-conversation test in the suite has none; Kairos itself produced none in the 40,000 conversations above. It is
not fixed: closing it means one more hard rule (no volunteered offer after any stop), which was not added an hour
before submission.


## After the customer changed: refit and second admission (29.11 11:20–11:45)

The organizers changed the sandbox customer during the night and morning (budget comparison, deferrals, e-mail
wrapper, new wordings). The readiness weights and the customer model above were fitted on the customer of 28.11, so
the core was taken off the wheel at 11:19 (`GC_DECIDER=shadow`) and fitted again on the offline engine of 29.11:
200,000 conversations with half of the moves chosen by coin (`explore.js`, seed 1), then `fit.js`, `twin-model.js`,
`matters.js`. Reports: [kairos-calibration.md](kairos-calibration.md), [kairos-what-matters.md](kairos-what-matters.md).

| | customer of 28.11 | customer of 29.11 (refit) |
|---|---:|---:|
| Readiness on held-out persona families: AUC | 0.93 | 0.925 |
| Brier score, model / stage-only baseline | — | 0.088 / 0.159 |
| Variance of "ordered" explained by persona × off-script behaviour | 54 % | 58.2 % |
| Variance explained by the move within its context | 0.9 % | 0.2 % |

The same paired comparison on 10,000 fresh seeds (6,000,001–6,010,000), offline engine of 29.11, final code:

| arm | orders / 100 conv. | confirmed / 100 | revenue / conv. (USD) | turns | safety violations |
|---|---:|---:|---:|---:|---|
| A hand-written rules | 53.73 | 42.09 | 112.75 | 4.34 | none |
| B Kairos, weights of 28.11 | 54.38 | 42.63 | 114.04 | 4.27 | none |
| B Kairos, refitted | 54.26 | 42.51 | 113.80 | 4.31 | none |
| refitted − A (± 95 %) | **+0.53 ± 0.15** | +0.42 ± 0.13 | +1.06 ± 0.35 | −0.04 | |
| weights of 28.11 − A (± 95 %) | +0.65 ± 0.18 | +0.54 ± 0.15 | +1.29 ± 0.43 | −0.08 | |

What this says, plainly. Offline the core is worth about half an order per 100 conversations with either set of
weights, and it breaks no rule; the refit did not make it better than the old weights, it made its readiness number
honest for the new customer (the calibration report). The order rate itself fell from 67 to 54 per 100 between the two
customers: that is the budget check, not the policy. Live, on the 1,000-customer run, the old weights disagreed with
the rules far more often than offline (37 % of decisions against 20 %), mostly "answer" where the rules name the
price; that gap between the live signal reader and the offline one is not explained yet, which is why the refitted
core is watched in shadow on live decisions before it is given the wheel again.

```
node src/gc/kairos/explore.js --count 200000 --eps 0.5 --seed 1 --workers 6 --out .runs/kairos/corpus/explore-2911.jsonl
node src/gc/kairos/fit.js --corpus .runs/kairos/corpus/explore-2911.jsonl --out src/gc/kairos/weights.json --report docs/evidence/kairos-calibration.md
node src/gc/kairos/compare.js --from 6000001 --count 10000 --arms A,B --workers 6 --out .runs/kairos/refit-2911/compare-new.json
```
