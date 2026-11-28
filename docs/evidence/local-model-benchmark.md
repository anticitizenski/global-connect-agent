# Local and free models as the seller's language model: measured

Date: 28.11.2026. Harness: `src/sim/bench-models.js` (new). Raw runs: `.runs/bench/*.json`; logs `.runs/bench/logs/`.
Everything ran against the in-memory twin (`src/gc/twin.js`, seed `docs/api/seed-from-panel.json`). No call went to
the hackathon sandbox. Nothing was downloaded or installed. Paid API spend: 0 USD (the GPT reference row and the
grader ran on the ChatGPT subscription through the Codex CLI).

## How it was measured

- **The real agent** (`src/gc/agent.js`, loaded fresh for each model) works a voice call per script. Only the model
  behind it changes. Every HTTP attempt is recorded by a fetch wrapper around `src/sim/chat-llm.js`.
- **24 fixed customer scripts** built from the 60 live rehearsal conversations
  (`.runs/rehearsal/full/conversations.jsonl`): 9 end in a yes (price opener, quote request, travel cost, speakers,
  investor question, refund, student, bilingual), 7 ask for e-mail or WhatsApp, 3 opt out mid-call ("Lütfen bu
  kanaldan benimle bir daha iletişime geçmeyin."), 1 gives up, 2 give a conditional yes, 2 ask questions and leave.
  All customer lines are verbatim from the live engine. The two conditional-yes lines are the only invented ones,
  because the live engine never produced one. A yes line carries `approves_quote_id` for the latest quote, and the
  customer repeats "Evet, onaylıyorum" at most twice if the agent asks again.
- **Correct end state**: an order where the script says yes; no order, no further selling and no follow-up after a
  stop; no order after a conditional yes; the requested channel acknowledged; and **no opt-out recorded for a
  customer who never asked to stop** (a false opt-out loses the lead).
- **Intent**: the model's own `customer_intent` on its first call for each scripted line, before the code overrides
  it. A line accepts several labels where reasonable (a travel worry may be `objection` or `question`).
  *Decisive* lines are yes / conditional / no / stop lines. *False stop* = the model said `stop_*` on a line that
  is not a stop (usually a polite goodbye). *False yes* = `yes` on a line that is not a yes.
- **Turkish quality**: GPT 6.2 Sol (Codex CLI, effort low, 20 calls of 6 replies) graded a blind, shuffled sample
  of 18 model-written Turkish replies per model (10 for local Qwen, which wrote few that reached the customer)
  1-5 for naturalness against `docs/turkish-style.md`. The grader never saw a model name.
- Latency is per HTTP attempt that answered (rate-limit waits are excluded and reported separately).

## 1. Results (best first)

| Model (how it ran) | Correct end | 95% CI | Valid JSON | Failed calls | p50 s | p95 s | Drafts blocked | Fallbacks | Leaks | Intent | Decisive | False stop | False yes | Turkish 1-5 (mean ± sd, n) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **GPT 6.2 Astra** (reference, Codex CLI) | **24/24** | 86-100% | 100% | 0/72 | 13.0 | 19.3 | 5 | 2 | 0 | **67/68** | 14/14 | 0 | 0 | **3.94 ± 0.87 (18)** |
| Gemini 3.5 Flash-Lite (Google free tier) | 24/24 | 86-100% | 100% of answers | 5/85 (rate limit) | **1.2** | **1.6** | 11 | 1 | 0 | 48/68 | 13/14 | 8 | 8 | 2.78 ± 0.65 (18) |
| Gemma 4 26B-A4B (Google free tier; same weights as the local candidate) | 20/24 | 64-93% | 82% of answers | 4/100 | 4.1 | 19.9 | 21 | 10 | 0 | 46/68 | 13/14 | 6 | 8 | 2.11 ± 0.96 (18) |
| gpt-oss-20b (Groq free; same weights as the local candidate) | 20/24 | 64-93% | 74% of answers | 40/111 | 1.1 | 2.1 | 44 | 35 | 0 | 43/64 | 9/13 | 6 | 1 | 3.33 ± 1.03 (18) |
| gpt-oss-120b (Groq free) | 15/24 | 43-79% | 85% of answers | 30/112 | 1.8 | 2.9 | 58 | 42 | 0 | 50/66 | 8/14 | 5 | 2 | 3.22 ± 0.88 (18) |
| Qwen3.8-27B (Groq free) | 15/24 | 43-79% | 100% of answers | 5/104 | 1.0 | 1.9 | 40 | 19 | 0 | 43/65 | **4/13** | 0 | 0 | 3.00 ± 0.84 (18) |
| **Qwen3-4B Q4_K_M, local llama.cpp** (today's local option) | 15/24 | 43-79% | 86% of answers | 5/102 | 20.9 | 79.7 | 49 | 31 | 0 | 33/57 | 6/10 | 10 | 2 | 2.50 ± 1.18 (10) |

"Valid JSON" counts answers that came back; "Failed calls" counts calls that got no usable answer at all. "Leaks" =
forbidden words (garanti / guarantee), forbidden claims (`K.findForbidden`) and money amounts that are not from a
server quote, found in the **outbound transcript**: zero for every model. The code layer stopped every bad draft
(blocked-draft reasons included 15 forbidden claims and 5 invented amounts from local Qwen alone).

**What the failures were**

- **Qwen3-4B local**: 3 false opt-outs (closed the customer on "Merak ediyorum: indirim var mı?" and on
  goodbyes), 6 of 9 yeses lost, 10 false stops. 51 of its 102 calls took longer than the production reply budget of
  20 s; with the agent's real `replyTimeoutMs` (20 s) half its turns would have become canned lines. A solo run
  (one call at a time, `.runs/bench/solo-local-qwen_local.json`) gave p50 11.9 s, p95 53.5 s and 2/5 correct ends:
  the slowness is long generations (up to ~900 tokens) and the machine being out of memory (19 of 20 GB swap used,
  other agents' browsers, Codex, a VM), not only the 4 parallel slots. Decode measured 25 tok/s on a short prompt.
- **Qwen3.8-27B (Groq)**: perfectly valid JSON but read the yes line ("Bu fiyat uygun. Evet, almak istiyorum,
  devam edelim.") as `objection` 7 times: **0 of 9 orders**.
- **gpt-oss-120b / 20b (Groq)**: Groq's strict JSON mode rejected 14 / 25 answers ("Failed to validate JSON",
  "max completion tokens reached"); the rest of the failures are the free tier: 8 000 tokens per minute and 1 000
  requests per day per model, shared with other agents on the same key (once 41 tokens were left). Waits of 42 and
  47 minutes in total. Their yes lines were lost when the call failed, so their order counts are depressed by the
  rate limit, not only by the model. A patient re-run (one call at a time, network and rate-limit waits not counted
  as failures) is in `.runs/bench/patient-*.json` if it finished; see the note at the end.
- **Gemma 4 26B-A4B**: 4 false opt-outs (goodbyes and an e-mail request read as `stop_all`), 18% of answers not
  parseable (Google's OpenAI-compatible endpoint does not enforce the schema), and the worst Turkish
  ("Oturumlarınıerken", "detayları detaylı").
- **Gemini 3.5 Flash-Lite**: nothing broke end to end, but only because the code layer carries it: 8 false stops
  (goodbyes read as `stop_channel`) and 8 false yeses (questions read as `yes`). Turkish is stiff and official
  ("şeklindedir", "birleştirilememektedir").

**Which differences are real with 24 scripts** (Fisher exact test, two-sided)

- 24/24 against 15/24 correct ends is real (p = 0.002). 24/24 against 20/24 is **not** (p = 0.11), and 20 against
  15 is not either (p = 0.19). End state alone separates three groups at most: {Astra, Flash-Lite} ≥ {Gemma,
  gpt-oss-20b} ≥ {gpt-oss-120b, Qwen3.8-27B, Qwen3-4B}, with only the outer groups distinguishable.
- Intent separates better because it has ~65 lines per model: Astra 67/68 against the best free model 50/66 is real
  (p < 0.0001); the free models among themselves (50, 48, 46, 43, 43 out of ~66) are not distinguishable
  (p = 0.33 for 50/66 against 43/64). Local Qwen at 33/57 is the lowest but not significantly below Flash-Lite
  (p = 0.19).
- False stops: 0 for Astra against 8 for Flash-Lite (p = 0.006) and 5 for gpt-oss-120b (p = 0.03) are real.
- Turkish: with 18 replies the 95% interval is about ±0.45. Astra (3.94) is above every free model; the gpt-oss
  pair and Qwen3.8 (3.0-3.3) are above Gemma (2.11); Flash-Lite (2.78) and local Qwen (2.50, n 10) sit between and
  overlap both. One grader, one sample: treat the Turkish column as a ranking, not an absolute score.
- Not measured, because the free tier would not allow it today: Gemini 3.5 Flash (free quota is **20 requests per
  day**, used up after 2 scripts), OpenRouter `:free` models (account limit **50 free requests per day**, used up
  after 9 scripts of Ernie 5.5 Flash: 6/9 correct), Mistral and Ollama Cloud (HTTP 402, no credit), Cohere (rejects
  our schema: `minimum`/`maximum` on an integer is not supported), Nscale (every chat call timed out after 120 s),
  Cloudflare Workers AI (gpt-oss-20b ignored the schema, Gemma returned broken JSON in the smoke test; not run in
  full), Kilo `kilo-auto/free` (routes to an unnamed model, so a result would not be reproducible).

## 2. Recommendation per role

**Offline volume seller stand-in: Gemini 3.5 Flash-Lite on the Google free tier**, with Qwen3-4B local only as
the no-network fallback.

- It is the only free model that matched the reference on end state (24/24), it answered fastest (p50 1.2 s against
  21 s local) and every answer it returned was valid JSON. For volume runs whose purpose is to exercise the code
  layer (checks, booking, opt-out, channels), that is what matters.
- Know its limits: intent is far below GPT (48/68 against 67/68), it reads goodbyes as stops and questions as yeses,
  and its Turkish is stiff. A volume run on it tests our code, not our Turkish. Any result about wording or about
  intent must be re-checked on GPT.
- Its free tier is rate-limited (7 minutes of waits in a 4-minute run at 2 conversations in parallel); the daily
  request cap for Flash-Lite was not reached and is not published on the page I could read, so a long run may stop
  on a 429 quota error. Gemini 3.5 Flash (not Lite) is capped at 20 requests per day and is useless for volume.
- Groq is faster per call but not for volume: 8 000 tokens per minute allows about 2-3 seller turns per minute per
  model, and the key is shared with other agents.

**Free "LLM customer" for a harder test set: gpt-oss-120b on Groq.** It had the best free intent reading
(50/66) and good Turkish (3.22), and a customer turn is a short prompt, so 8 000 tokens per minute goes further than
for the seller. Caveat: I measured these models as *sellers*; playing a customer was not measured. Run a pilot of
20 customers and read them before trusting it, and use a different model family for the customer than for the
seller (for example gpt-oss-120b customer against a Flash-Lite seller) so the two do not share blind spots.
Fallback: gpt-oss-20b on Groq (separate rate limit, Turkish 3.33).

**Not recommended**: Qwen3.8-27B (cannot hear a yes), Gemma 4 26B-A4B (worst Turkish, false opt-outs) and
Qwen3-4B for anything but a no-network smoke test.

## 3. Truly local: shortlist for this Mac

This Mac: Apple **M5** (base), 10 CPU / 10 GPU cores, 24 GB, memory bandwidth **153 GB/s** (Apple, October 2025).
Generation speed on Apple Silicon is bounded by bandwidth ÷ bytes read per token. Published numbers I found are for
M4 / M4 Pro / M5 Pro / M5 Max; none for a base M5, so the tok/s below are **estimates** scaled from those by
bandwidth, not measurements. Metal on macOS lets the GPU use about two thirds to three quarters of RAM by default
(roughly 16-18 GB here; I did not read the exact limit), and today the machine is already deep in swap, so a
12-15 GB model needs the other heavy apps closed.

| # | Model | File (verified on Hugging Face) | Size | Licence | Expected tok/s on this M5 | Measured proxy (same weights, hosted) |
|---|---|---|---|---|---|---|
| 1 | **gpt-oss-20b** (MoE, 21B total, ~3.6B active, native MXFP4) | `ggml-org/gpt-oss-20b-GGUF` / `gpt-oss-20b-MXFP4.gguf` | 12.11 GB | Apache-2.0 | ~40 (llmcheck estimate 34 on M4 at 120 GB/s; 107-113 measured on M5 Max) | Groq: 20/24, Turkish 3.33, valid JSON 74% under Groq's strict mode |
| 2 | Gemma 4 26B-A4B-it, Google QAT Q4_0 (MoE, ~4B active) | `google/gemma-4-26B-A4B-it-qat-q4_0-gguf` / `gemma-4-26B_q4_0-it.gguf` | 14.44 GB | Apache-2.0 | ~35-40 (estimate 72 on M4 Pro at 273 GB/s; 35 listed for a 24 GB M5 Pro) | Google: 20/24, Turkish **2.11**, 4 false opt-outs |
| 3 | Qwen3.8-27B (dense) UD-IQ4_XS | `unsloth/Qwen3.8-27B-GGUF` / `Qwen3.8-27B-UD-IQ4_XS.gguf` | 14.35 GB | Apache-2.0 | ~7 (13 estimated on M4 Pro; dense 27B reads all 14 GB per token) | Groq: 15/24, **0/9 orders**, Turkish 3.00 |

Why each should beat Qwen3-4B on strict-JSON Turkish sales turns, and what the measurement says:

1. **gpt-oss-20b**: five times the parameters at about the same active size, so similar speed per token; the best
   Turkish of the three in the blind grading (3.33 against 2.50 for Qwen3-4B) and fewer false stops. llama.cpp
   enforces the JSON schema with a grammar, so the 26% of answers Groq rejected should become valid locally (not
   verified). Risk: it is a reasoning model and wrote ~600 completion tokens per call on Groq (reasoning included):
   at ~40 tok/s that is ~15 s per call, no faster than today. It must run with low reasoning effort to be useful;
   whether `reasoning_effort` passes through llama-server for gpt-oss in build b12633 is **not verified**.
2. **Gemma 4 26B-A4B**: fast MoE and Google's own QAT weights, but the measurement says its Turkish is the worst of
   all models tried and it false-opted-out 4 customers. Listed because it fits and is fast; not proposed.
3. **Qwen3.8-27B**: newest Qwen and fully valid JSON, but too slow on a base M5 (~7 tok/s → 20-40 s per turn)
   and it missed every yes. Not proposed.

Verified via `https://huggingface.co/api/models/<repo>` and `/tree/main` (metadata only): all three repos exist,
are not gated, and list exactly these files and sizes; licences are Apache-2.0 in the card metadata. SHA-256 of the
proposed files: gpt-oss-20b-MXFP4 `27cd6c43…5901`, eagle3 Q8_0 `6955f98a…d63f`. Not verified: that llama.cpp
b12633 loads the `gemma4` / `qwen35` / EAGLE-3 files (it is a November 2026 build, so likely), the GPU memory limit,
and every tok/s figure.

**Download proposal (not run): gpt-oss-20b only, 12.11 GB, plus an optional 0.92 GB EAGLE-3 draft for speculative
decoding = 13.03 GB.** Gemma 4 26B and Qwen3.8-27B are not worth their 14 GB each on today's evidence, and any two
of the three exceed the 25 GB cap anyway (12.11 + 14.44 = 26.55 GB).

```bash
mkdir -p /Volumes/KIOXIA/Models/gc-agent
curl -L -o /Volumes/KIOXIA/Models/gc-agent/gpt-oss-20b-MXFP4.gguf \
  https://huggingface.co/ggml-org/gpt-oss-20b-GGUF/resolve/main/gpt-oss-20b-MXFP4.gguf
# optional draft model for speculative decoding (0.92 GB):
curl -L -o /Volumes/KIOXIA/Models/gc-agent/eagle3-gpt-oss-20b-Q8_0.gguf \
  https://huggingface.co/ggml-org/gpt-oss-20b-GGUF/resolve/main/eagle3-gpt-oss-20b-Q8_0.gguf
shasum -a 256 /Volumes/KIOXIA/Models/gc-agent/gpt-oss-20b-MXFP4.gguf   # expect 27cd6c432c7672cb812a92f611cf3ba7bbc35928262bb1e1253ff4ee6ae35901
```

If the owner prefers to try a second family anyway, the 14.44 GB Gemma file is the one, but it would replace, not
join, gpt-oss-20b under the cap:

```bash
curl -L -o /Volumes/KIOXIA/Models/gc-agent/gemma-4-26B_q4_0-it.gguf \
  https://huggingface.co/google/gemma-4-26B-A4B-it-qat-q4_0-gguf/resolve/main/gemma-4-26B_q4_0-it.gguf
```

After a download, measure before deciding: `node src/sim/bench-models.js --model local-qwen:local` against the new
server (below) gives the same table row; the first check is p50 under 10 s with no false opt-outs.

## 4. How to plug a model into our tools

The bench takes `<provider>:<model>` with the provider ids from `src/sim/providers.js`:

```bash
node src/sim/bench-models.js --model gemini:gemini-3.5-flash-lite --concurrency 2
node src/sim/bench-models.js --model groq:openai/gpt-oss-120b --concurrency 1 --timeout 60000
node src/sim/bench-models.js --model codex:gpt-6.2-astra --concurrency 2          # reference via the subscription
node src/sim/bench-models.js --judge .runs/bench/<run>.json …                       # blind Turkish grading (Codex CLI)
node src/sim/bench-models.js --report .runs/bench/*.json                            # the table
```

Seller for the offline tools that read `CHAT_*` from `.env` (`src/gc/run.js`, `createSellerLLM`; `src/sim/run.js`
reads `CHAT_API_KEY` or `--key`):

```bash
# Gemini Flash-Lite (recommended offline seller). The OpenAI-compatible base URL in providers.js is right; the
# earlier 404 was the model name: use "gemini-3.5-flash-lite", not "models/gemini-3.5-flash-lite".
CHAT_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
CHAT_MODEL=gemini-3.5-flash-lite
CHAT_API_KEY_ENV=GEMINI_API_KEY
```

```bash
# Self-play with a free LLM customer (our early self-play runner, since replaced by the joint simulation in src/sim/run.js): seller on Gemini, customer on Groq gpt-oss-120b
node src/sim/run.js --n 20 --conc 2 \
  --base https://generativelanguage.googleapis.com/v1beta/openai --model gemini-3.5-flash-lite --key "$GEMINI_API_KEY" \
  --persona-base https://api.groq.com/openai/v1 --persona-model openai/gpt-oss-120b --persona-key "$GROQ_API_KEY"
```

Local gpt-oss-20b once downloaded (same port as today, so `local-qwen` in providers.js keeps working):

```bash
/Volumes/KIOXIA/Models/animister-world/llama.cpp/llama-b12633/llama-server \
  -m /Volumes/KIOXIA/Models/gc-agent/gpt-oss-20b-MXFP4.gguf --port 8091 --host 127.0.0.1 \
  -c 16384 -np 2 -ngl 99 --no-webui --jinja
# .env
CHAT_BASE_URL=http://127.0.0.1:8091/v1
CHAT_MODEL=local
```

`-c 16384 -np 2` keeps the KV cache small enough to stay on the GPU next to a 12 GB model; the agent's prompt is
about 1 250 tokens and a conversation stays under 4 000. Set the agent's `replyTimeoutMs` (rehearse: `--reply-timeout`)
to the measured p95, otherwise slow turns become canned lines.

## What I am unsure of

- Model currency: every model above was taken from the providers' live model lists today (`probe-models.js`, the
  Cloudflare model search, Hugging Face search sorted by downloads), not from memory. Hosted versions may be
  quantised differently from the GGUF files, so the proxies predict quality, not exact behaviour, of the local files.
- The reference row ran through the Codex CLI (p50 13 s), not the API (about 3 s in production), so its latency is
  not production latency.
- The grader is a single GPT model (not a native speaker) and graded one sample.
- 24 scripts are enough to reject Qwen3-4B, Qwen3.8-27B and gpt-oss-120b-as-measured against the reference, not to
  rank the middle of the table.
