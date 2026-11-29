# Runbook: the judging watcher (`src/gc/serve.js`)

The watcher runs unattended on Selim's Mac, started by `scripts/watch-forever.sh` (section 3); it is the team's only live agent (the server of teammate Max runs no agent since its key was revoked on 29.11 at 09:50). It polls `GET /runs/current`. When the organizers make a new run current (the hidden judging run), it works every lead once: a call (`/simulations/start`), then a follow-up on the right channel, then a quote, and an order only after the customer's yes is recorded by the server. After that it keeps answering incoming events (`GET /events`) until it is stopped. After a reset of a dev run it works the open-scenario customers first, then the rest. Restarts are safe: every lead is checked against the server before anyone is contacted.

## 1. Rules

- **Only ONE watcher for the whole team, at any time.** Every team key writes into the same current run, so two watchers (or a watcher plus `src/gc/run.js`, `src/live/agent.js` or a teammate's script) would call and message the same people twice. Before you start one, check the machine (`pgrep -fl "src/gc/(serve|run).js|src/live/agent.js"`) and ask in `TEAM.md`.
- **Never reset, archive or evaluate a hidden run, and never use `/dev/*` on it.** A hidden run cannot be reset, and every contact attempt counts. Do not pass `--evaluate` or `--dev-approval`; `--evaluate-dev` (passed by `scripts/watch-forever.sh`) scores a dev run only. The watcher refuses these on any run whose kind is not `dev`, but do not lean on that.
- Do not edit or delete `.runs/serve/` while the watcher runs. It is the watcher's memory.
- **Split by run kind with `--kinds`.** Until 29.11 09:50 the server's watcher ran with `--kinds hidden,demo` and a laptop touched only `dev` runs (`--kinds dev`, or `scripts/dev-cycle.js`, which refuses any other kind). Now the only watcher is the one on Selim's Mac (`scripts/watch-forever.sh`), which passes no `--kinds` and works every kind. A watcher whose `--kinds` does not include the current run's kind does nothing on it: it reads only `GET /runs/current`, writes nothing (also after a reset of that run), keeps no state file and prints `IDLE: run … is kind dev, not in --kinds hidden,demo …` as its status line. A run without a kind counts as `hidden`. Default (no flag): every kind, as before.
- You do not need to restart the watcher when the run changes. It notices a new current run within `--interval` seconds. Before any write, if its last check of the current run is more than 5 seconds old, it checks again. A conversation from the old run never writes into the new one.

## 2. Prerequisites

- Node 24 or newer: `node --version`.
- A checkout of this repo at the agreed commit. Start every command from the repo root, because state and logs go to `./.runs/serve/`.
- A `.env` file in the repo root (never committed):

```sh
GC_API_BASE_URL=https://hackathon.girisimciler.co/api/v1
GC_API_KEY=sbx_...                 # the team's sandbox key
# Model. Pick ONE of these setups:
CHAT_BASE_URL=codex                # the Codex CLI subscription (the codex CLI must be installed and logged in)
CHAT_MODEL=gpt-6-luna
# or an OpenAI-compatible endpoint:
# CHAT_BASE_URL=https://api.openai.com/v1
# CHAT_MODEL=<model>
# CHAT_API_KEY_ENV=OPENAI_API_KEY  # the NAME of the variable that holds the key
# OPENAI_API_KEY=sk-...
```

Without a working model the watcher still runs, but the agent can only use its built-in lines. The status line shows
`model N ok/M late/K fail, X s`: answers that came in time, answers the turn stopped waiting for (cancelled), failed
calls, and the average answer time. Alarms: 5 failures in a row, or 10 late answers in a row (then lower
`GC_CONCURRENCY` or raise `LLM_CONCURRENCY`; by default there is one model slot per conversation).

The repo is on an external disk. If the disk drops out, the watcher stops itself (`the working folder … is gone`) and
`scripts/watch-forever.sh` starts a new one as soon as the disk is back; nothing is contacted twice, because every
lead is checked against the server first. `GC_DECIDER=shadow` (the default of `scripts/watch-forever.sh` and the setting for
the judged run, decided 29.11 ~12:30) makes the hand-written rules pick the move while Minion only records its choice in
`.runs/foresight/`; `GC_DECIDER=control` hands the move to Minion, with no code change.

## 3. Commands

**Step 1: dry run (read-only, safe at any time).**

```sh
node src/gc/serve.js --dry
```

This prints the current run (id, kind, `HIDDEN` banner), the knowledge it loaded (tiers, campaigns), how many leads the server shows as already worked, and what it would do with each lead (channel, ticket, campaign code, persona). It makes no writes and keeps no state file. It only writes `.runs/serve/<run_id>.dry.log.jsonl`. Exit code 0 means everything worked.

**Step 2: the watcher.** The judging setup since 29.11 ~12:30: the only live agent, on Selim's Mac, on commit
`a5bcf06` or newer.

```sh
GC_DECIDER=shadow GC_CONCURRENCY=14 GC_EXTRA='--order founder,investor,student,operator --skip-sold-out' \
  scripts/watch-forever.sh
scripts/watch-forever.sh stop        # stop: open calls finish for up to 60 s, the state is saved
```

Shadow: the hand-written rules pick the move, Minion computes readiness and foresight on every decision and writes what
it would do to `.runs/foresight/`, but does not steer (why: [ARCHITECTURE.md](ARCHITECTURE.md)). The script restarts
the watcher if it exits.

**Reference only, no longer the judging setup.** The server command below (`--kinds hidden,demo --decider control`)
was the judging command until the morning of 29.11. Max's server runs no agent since its key was revoked (09:50), and
Minion no longer steers on the judged run. Do not start it.

```sh
mkdir -p .runs/serve
nohup node src/gc/serve.js --kinds hidden,demo --decider control --lessons src/gc/minion/lessons.json \
  --base codex --model gpt-6.2-sol --effort medium \
  --interval 10 --concurrency 3 --persona auto --max-outbound 10 --grace 60 \
  >> .runs/serve/watch.out 2>&1 &
echo $! > .runs/serve/watch.pid
```

This was the judging command until 29.11 ~12:30: `--kinds hidden,demo --decider control`. Control means Minion picks the
move at every decision point, inside the hard rules (H1–H10), and writes its trace; it was promoted on 29.11 after held-out
simulations and live cycles in both modes (docs/evidence/night-report.md), and replaced by shadow after the customer
change of 29.11 (step 2 above). The current judging setting is shadow: the rules pick the move, Minion only records.
`--decider shadow` puts the hand-written move selection back in charge with the same trace; `--decider off` switches
Minion off. Never run `shadow` or `control` on a commit between `74a3cad` and `ff9677d`: there the model answers no request (schema bug, fixed in `c8e5f75`).

You can also run it in `tmux` without `nohup`, so Ctrl-C works.

| Flag | Meaning |
|---|---|
| `--kinds hidden,demo` | Work only runs of these kinds (`dev`, `hidden`, `demo`; comma list). Any other run is left alone and the status line says why. The server used `hidden,demo` until 29.11 09:50; the judging watcher (`scripts/watch-forever.sh`) passes no `--kinds` and works every kind. |
| `--interval 10` | Seconds between loops: run check, event drain, audit check and one status line. |
| `--concurrency 3` | Leads worked in parallel. |
| `--persona auto` | First tries `/simulations/start` without `persona_id`. If the server demands one (`PERSONA_NOT_FOUND`), it switches to a pool of personas whose opening is a price question. Use `--persona none` to never send one, or `--persona persona_0003` to always send that one. |
| `--max-outbound 10` | Safety cap per lead and run: calls plus outbound messages. The default of 6 can cut off a long WhatsApp exchange. |
| `--grace 60` | On stop, seconds that conversations already in progress get to finish. |
| `--base codex --model gpt-6-luna` | Optional. These override the model settings in `.env`. |
| `--decider off\|shadow\|control` | The decision core Minion (`src/gc/minion/`). Default: `GC_DECIDER` from `.env` or the environment, else `off` (`scripts/watch-forever.sh` passes `shadow` unless `GC_DECIDER` says otherwise). One decider serves the whole process. `shadow` is asked and traced, the legacy move is used. `control` uses Minion's move when the hard rules allow it, and only on the lead's word. |
| `--decisions-budget-usd 0.50` | Spending cap of the Decisions API (Minion reads the customer's signals with it) for this process. Used only when `OPENAI_API_KEY` is set and the mode is not `off`. Each call has a 2,500 ms timeout. On any failure, or once the cap is used up, the signals come from the rules. Every call is metered into `.runs/budget/ledger.jsonl`. `0` means rules only. |
| `--lessons src/gc/minion/lessons.json` | The arena's accepted lessons. A missing file means none. |

## 4. Status and logs

- `tail -f .runs/serve/watch.out` prints one status line per loop:
  `[serve …] run 543d32f0 kind hidden (HIDDEN) · leads worked 22/24 · orders 3 (1 pending approval) · pending 2 (working) · audit 0 · events 140, last message.received 4s ago · model 57 ok/0 fail · minion shadow: 41 decisions, 63.4% agree with legacy · Decisions API 41 calls/0 failed/$0.0033 · handoffs 4`
  The Minion part shows the mode, how many decisions Minion made, how often its move equals the agent's own move, and the
  Decisions API calls, failures and spend (`signals by rules` when there is no API client). `(NO DECIDER)` means the
  decider could not be built: the agent runs on its own moves.
- Minion files in `.runs/foresight/` (read by the demo UI, read-only there):
  - `<run_id>.jsonl` has one line per decision point (readiness, threshold, foresight, the customer's line `customer_line`,
    its English rendering `customer_line_en`, `lead_name`, `mode`, `legacy_move`). A line `{"kind":"outcome",…}` follows
    when the customer's next line arrives, with `hit` (whether the predicted reply happened).
  - `handoffs-<run_id>.jsonl` has one line each time the agent hands something to a person: a request for a human, a
    company invoice, an eligibility review, a cancellation, a callback, or a request outside its authority. It is
    written in every mode, also `off`. Each line names the CRM activity or follow-up task where the handoff is recorded.
- Alarms start with `!!!`: `grep '!!!' .runs/serve/watch.out`. Tell Selim at once about any of these:
  - `!!! AUDIT ENTRY`: the server logged a violation.
  - `!!! REFUSED …`: the agent tried a forbidden operation.
  - `gave up after 3 attempts`
  - `OUTBOUND CAP`
  - `status is "…"`
  - `MODEL: 5 calls in a row failed`
- `NETWORK FAILURES n (…)` in the status line means the API is unreachable. The watcher backs off (up to 5 minutes) and recovers by itself.
- Per-run files in `.runs/serve/`:
  - `<run_id>.json` is the state: per lead `done`, `reason`, `attempts`, `outbound`, closed channels, plus the event cursor.
  - `<run_id>.log.jsonl` is the journal: every API call, agent step and event.

  Quick summary:

```sh
node -e 'const s=require(require("path").resolve(process.argv[1]));for(const[k,v]of Object.entries(s.leads))console.log(k,v.done?"done":"open",v.reason||"",`out=${v.outbound}`)' .runs/serve/<run_id>.json
```

## 5. Stop

```sh
kill -TERM "$(cat .runs/serve/watch.pid)"     # or Ctrl-C in tmux
```

On the first signal the watcher:

1. stops starting new leads;
2. gives conversations in progress `--grace` seconds;
3. ends open calls;
4. refuses every further write;
5. saves the state and exits with code 0.

A second signal exits at once. The state is still consistent as of the last save, and the next start reconciles it with the server. Use `kill -9` only if a second TERM does nothing.

## 6. Restart (after a crash, a reboot or a stop)

Run the same command from step 2 again, from the same directory. On start the watcher:

1. reads `.runs/serve/<run_id>.json`;
2. asks the server for every lead's orders, calls and messages, before it contacts anyone or answers any event;
3. marks every lead the server shows as contacted as done (it is never contacted again);
4. ends any call left open;
5. continues with the leads nobody has contacted, and with new incoming messages.

Events that were already answered are not answered again. If the state file is unreadable, the watcher keeps it as `<run_id>.json.corrupt-<time>` and rebuilds its view from the server.

## 7. Open points for the hidden run

- Whether `/simulations/start` needs `persona_id` in a hidden run is unknown. `--persona auto` handles both cases. Expect a few `persona: the server wants persona_id … retrying …` lines if one is needed.
- How the hidden run reports its `status` is unknown. Any status that does not mean the run is finished (`completed`, `archived`, …) is worked. An unusual status raises an alarm once.

## 8. Dev measuring cycle (laptop, dev runs only): `scripts/dev-cycle.js`

Measures the 10 open scenarios the way the organizers script them: each scenario's lead is worked with its `scenario_id` on `/simulations/start` (one agent for the whole cycle; a second scenario on the same lead opens a new voice session with every guard intact), then every other lead bare, then it waits until the run is quiet, evaluates and reads the audit. It refuses any run that is not `dev` before writing anything, and every write re-checks that the current run is still that dev run.

```sh
node scripts/dev-cycle.js --once                                   # one cycle, subscription route ($0), gpt-6.2-sol medium
node scripts/dev-cycle.js --every 45 --until 08:00                 # loop
node scripts/dev-cycle.js --once --route api --scenarios-only      # paid route, capped by LLM_BUDGET_USD in .env
node scripts/dev-cycle.js --once --decider shadow --lessons src/gc/minion/lessons.json   # with shadow Minion and the arena's lessons
```

`--decider`, `--decisions-budget-usd` and `--lessons` work as in the watcher (section 3). The default mode is
`GC_DECIDER` from the env file, else `off`. One decider serves every cycle of the process. Its trace and the handoffs go to
`.runs/foresight/` of this checkout.

Output in `.runs/night/`: `cycles.jsonl` (one line per cycle: passed/total, per-scenario pass, failing checks, audit rules and excerpts, orders, sim timeouts, model latency p50/p95, USD, minutes, and `minion`: `{mode, decisions, agree, agreement, legacy_only, errors, avg_ms, api: {calls, failures, timeouts, usd, budget_usd} | null, handoffs}` for this cycle), `eval-<n>.json`, `transcripts-<n>.jsonl`, `dev-cycle.log`; `API_CHANGED.json` when the API shape changes. A failed write or network call is logged and the loop goes on.

## 9. Minion offline check: `scripts/minion-smoke.js`

```sh
node scripts/minion-smoke.js                                        # 200 conversations, shadow, trace in a temp dir
node scripts/minion-smoke.js --keep .runs/foresight                 # also writes offline-smoke.jsonl + handoffs-offline-smoke.jsonl
```

It runs the real agent on the offline persona engine with a shadow decider and checks every trace line with the
validator. It prints the share of lines with a non-empty `readiness.contrib`, the agreement with the legacy move, and the
average `decide()` time. There are no network calls and no model calls. With `--keep`, it leaves one demo trace (one
conversation per lead, run id `offline-smoke`). It also leaves a handoffs file from lab scenarios that hand over to a
person.
