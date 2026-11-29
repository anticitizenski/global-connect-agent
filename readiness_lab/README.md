# Readiness Lab

An offline lab for the Global Connect sales agent: a simulator of people, a CRM, a readiness model, an arena that keeps
looking for improvements, a chat where you play the customer, and a red-team harness. It makes no calls to the organizers'
API or to any LLM, and it does not touch `src/gc`.

**Open it:** https://readiness-lab.dotsaround1.workers.dev (public, `noindex`). Locally: `python3 -m http.server 8777` in
this folder, then http://localhost:8777.

## Tabs
| Tab | What it does |
|---|---|
| Улучшения | Improvement proposals with evidence (paired, 95% interval), the certainty-threshold sweep, and "load into draft". The Telegram bot sends the same list. |
| Чат с агентом | You write as the customer (RU/TR/EN). The agent answers with the same engine as the simulation and shows three steps of reasoning: what it understood, what changed in P(buy), and what it does and why. Finished chats go into its experience. |
| CRM | 1000 leads day by day: stage, P(buy), certainty, "ripe", what is blocking each lead, channels, offer. Each lead has a card with factor contributions and a timeline. |
| Воронка и разбор / Сравнение версий | KPIs, outcome categories, calibration, and A vs B on the same people. |
| Самообучение | Nightly learning (channels, calibration, weights) and the exploration cohort. |
| Персоны | The people simulator on its own: a population in either world, plus a sandbox where you play the agent against one person. |
| Арена | Live rounds on fresh populations. The champion is compared with the baseline on the same people, and challengers go through a sequential 95% test. |
| Проверка на прочность | Language understanding (a dev set and a held-out test set), invariant fuzzing, and stress worlds. |
| Алгоритм | Every knob. Edit a draft, run it, save it as a version. |

## Files
| File | Role |
|---|---|
| `personas.js` | The people only. Two worlds: classic (the sandbox engine fingerprint) and rich (29 cities, 4 temperaments, occupations and budgets, families). |
| `engine.js` | The agent: CRM, readiness score, optimal-stopping offer gate, negotiation branches, guards, auditor, KPIs. |
| `chat.js` | The chat agent: transparent RU/TR/EN understanding plus the same decision engine. |
| `experience.js` | Three passes over each batch of conversations. Candidate lessons need \|z\| ≥ 2 and are applied only after a paired test on new people. |
| `arena.js`, `arena-worker.js` | Continuous honest self-improvement, run in a Web Worker. |
| `redteam.js` | Tries to break the agent. |
| `improve.js`, `notify.js` | Experiments that produce proposals (`sweep.json`, `suggestions.json`) and the Telegram notifier. `node notify.js` sends only new proposals, `--sweep` reruns the experiments, `--dry` prints without sending. The bot token lives in `~/.config/crm-update-loop/telegram.env` on the sender's machine and must never be committed. |
| `cli.js`, `tune.js` | `node cli.js`, `node cli.js compare v24 v21 --seed 7`, `node tune.js v22`. |
| `ALGORITHM.md` | Formulas, decisions and every measured result (Russian). |

## Results, as measured (not tuned to look good)
- **Certainty threshold sweep** (5 populations × 1000 people per world): no single constant level beats the falling schedule. The best constant is 25–35% on the lower bound with optimal stopping: −0.6…−2.8% vs v2.4. A 90% threshold loses 58–65% of revenue despite an 80% win rate; 5–10% loses 41%. Optimal stopping adds about 5% at the same threshold. Candidate: 75% on day 1 → 20% on day 21 gives +2.6% (classic) and +1.3% (rich); both intervals still touch zero.
- **Policy:** v2.4 beats v2.1 by 6.9% in the classic world it was tuned on. In the rich and stress worlds the margin is about 0, rising to +4…+12% where people decide early or opt out easily. The ranking v2.4 ≥ v2.1 > v2 ≫ "offer everyone" holds everywhere, with 0 violations.
- **Arena:** starting from v2.1 it proved one change, which then gave +3.1% (95% interval +2.5…+3.7%) on 34 new populations. Starting from v2.4 it found nothing in 60 rounds.
- **Experience:** in about 9,000 simulated conversations, every significant pattern failed its test on new people (correlation is not causation), so no lessons are applied.
- **Language understanding:** 35/35 on the dev set, 25/35 on the held-out test set. Plan to use an LLM extractor with quote-checked evidence, keeping these sets as regression tests.
- **Fuzzing:** 1,500 hostile dialogues and 9,076 messages with 0 broken invariants (no order without an explicit yes, no second offer, prices only from quotes, nothing sent after an opt-out).
