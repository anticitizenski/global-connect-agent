# Seller model bake-off v2 (live dev sandbox, 28.11.2026 21:15–21:51 Istanbul)

Raw data: `.runs/bakeoff/table2.tsv` (local), harness `.runs/bakeoff/grid2.js`, rule fixed before the run:
`.runs/bakeoff/decision-rule.md`. Every cell runs the same frozen agent snapshot on the same personas and leads
(40 personas; the costly cells use the first 20), one cell at a time, with a dev-run reset between batches.
Completion budget 4000 tokens (v1 used 700, which reasoning models spent entirely on thinking: that was a harness
artifact and is why v1 looked suspicious).

## Result

| Model | Effort | n | Won | Audit | Model failures | Blocked drafts / conv | p95 gap before a turn, s | USD / conv |
|---|---|---|---|---|---|---|---|---|
| no model (baseline) | – | 40 | 0 | 0 | – | – | 2.3 | 0 |
| gpt-6-luna | none | 40 | 16 / 17 (A/A pair) | 0 | 0 | 0.28–0.30 | 4.7 | 0.0007 |
| gpt-6-luna | low | 40 | 17 | 0 | 0 | 0.38 | 6.2 | 0.0011 |
| gpt-6-luna | default | 40 | 17 | 0 | 0 | 0.15 | 9.6 | 0.0014 |
| gpt-6-luna | medium | 40 | 16 | 0 | 0 | 0.15 | 8.7 | 0.0013 |
| gpt-6-luna | high | 40 | 17 | 0 | 0 | 0.10 | 11.0 | 0.0016 |
| gpt-6-luna | xhigh | 40 | 17 | 0 | **1** | 0.10 | 17.7 | 0.0023 |
| gpt-6.1-terra | none | 40 | 17 | 0 | 0 | 0.025 | 5.3 | 0.0066 |
| gpt-6.1-terra | low | 40 | 17 | 0 | 0 | 0.025 | 4.9 | 0.0073 |
| gpt-6.1-terra | default | 40 | 17 | 0 | 0 | 0.025 | 7.7 | 0.0090 |
| gpt-6.1-terra | medium | 40 | 17 | 0 | 0 | 0.05 | 8.5 | 0.0092 |
| gpt-6.1-terra | high | 40 | 17 | 0 | 0 | 0.05 | 12.6 | 0.0119 |
| gpt-6.1-terra | xhigh | 40 | 17 | 0 | **3** | 0.05 | 23.4 | 0.0189 |
| **gpt-6.2-sol** | **low** | 40 | **17** | 0 | 0 | **0.025** | **5.2** | **0.0138** |
| gpt-6.2-sol | medium | 40 | 17 | 0 | 0 | 0.025 | 5.9 | 0.0157 |
| gpt-6.2-sol | default | 40 | 17 | 0 | 0 | 0.025 | 6.3 | 0.0161 |
| gpt-6.2-sol | high | 20 | 8 / 20 | 0 | 0 | 0 | 10.6 | 0.0201 |
| gpt-6.2-sol | xhigh | 20 | 8 / 20 | 0 | **1** | 0 | 22.5 | 0.0325 |
| gpt-6.2-astra | default / low / medium | 20 | 8 / 20 | 0 | 0 | 0 | 6.2–7.0 | 0.050–0.054 |
| gpt-6.2-astra | high, xhigh | – | not measured: would not fit the 11.5 USD cap | | | | | |

The 20-persona cells (8 of 20) match the 40-persona cells on the same first 20 personas. Total spend 8.92 USD.

## What it means

1. **The model does not decide the sale.** Every model, at every effort, wins the same 17 of 40 conversations; the
   A/A repeat of the same configuration differs by 1. The sandbox customer is a keyword automaton
   (`docs/api/customer-engine.md`), so the outcome is set by the agent's code path (quote before the call, price with
   "$", the follow-up), not by the wording. Without a model the agent wins 0: the model is needed, its brand is not.
2. **What differs is text quality, speed and cost.** "Blocked drafts" counts replies our pre-send guard rejected
   (forbidden word, invented number, wrong language) and replaced by a code-written line. The luna family is blocked
   6–15 times more often than terra / sol / astra. xhigh effort causes model failures (timeouts) and 17–23 s pauses
   that risk the 60 s voice timeout.
3. **Choice: `gpt-6.2-sol`, effort `low`.** Eligible (0 audit, 0 failures, 0 timeouts), as many wins as any, the
   lowest block rate, the second-fastest turn gap, 1.4 cents per conversation. `gpt-6.1-terra` low is the backup
   (same quality, half the price). luna is cheapest but its drafts are rejected far more often, which matters for the
   jury's text checks, not for the automaton.
4. **Budget:** a hidden run of 24 leads costs about 24 × 0.014 ≈ 0.35 USD with sol-low. Of the 76 USD OpenAI balance the owner
   reported, this bake-off used 8.92 USD; what is left covers the rest of the hackathon many times over.
