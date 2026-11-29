#!/bin/zsh
# The team's ONE live agent: the watcher on every kind of run (dev, hidden, demo), restarted if it ever exits.
# Start:  scripts/watch-forever.sh            (log: .runs/serve/watch.out, pids: .runs/serve/watch.pid, .runs/serve/loop.pid)
# Stop:   scripts/watch-forever.sh stop       (the watcher finishes open calls for up to 60 s, saves its state, exits)
# Restart after a code change: stop, then start. Restarts are safe: every lead is checked against the server first.
# Only one copy may run for the whole team (two agents would contact the same customers twice).
ROOT="${0:A:h:h}"                              # absolute: the loop must find the repo again after the disk reconnects
cd "$ROOT" || exit 1
mkdir -p .runs/serve
if [ "$1" = "stop" ]; then
  [ -f .runs/serve/loop.pid ] && kill "$(cat .runs/serve/loop.pid)" 2>/dev/null
  [ -f .runs/serve/watch.pid ] && kill -TERM "$(cat .runs/serve/watch.pid)" 2>/dev/null
  echo "stop sent; see .runs/serve/watch.out"; exit 0
fi
if [ -f .runs/serve/watch.pid ] && kill -0 "$(cat .runs/serve/watch.pid)" 2>/dev/null; then
  echo "a watcher is already running (pid $(cat .runs/serve/watch.pid)); stop it first: scripts/watch-forever.sh stop"; exit 1
fi
# Conversations at a time (GC_CONCURRENCY, default 3) and model calls at a time (LLM_CONCURRENCY, default the same).
# The API allows 600 requests a minute; one conversation needs about 30. GC_EXTRA: more serve.js flags, e.g.
# GC_EXTRA="--order founder,operator,investor,student --skip-sold-out" for a run with hundreds of leads.
# GC_DECIDER: who picks the move. shadow (the default, and the setting for the judged run, decided 29.11) = the
# hand-written rules decide while the Minion decision core only records what it would do; control = Minion decides
# inside the hard rules. The two situations where Minion disagreed with the rules live on 29.11 were fixed in 5a48e82
# (hard rule H10, the closed conversation). It stays in shadow because a clean live run with the refitted Minion
# deciding could not be measured without resetting the dev run that holds the sales.
CONC="${GC_CONCURRENCY:-3}"
# GC_BASE: the model route. codex (default) = the ChatGPT subscription through the Codex CLI, about 10 s per answer;
# an OpenAI-compatible URL (https://api.openai.com/v1) = the paid API, 2–4 s per answer, metered against LLM_BUDGET_USD in
# .env and switched back to the subscription automatically when that budget is used up.
BASE="${GC_BASE:-codex}"
# the variable in .env that holds the key for a paid route (CHAT_API_KEY_ENV in .env may name another provider's key)
KEYENV="${GC_KEY_ENV:-OPENAI_API_KEY}"
DECIDER="${GC_DECIDER:-shadow}"
export LLM_CONCURRENCY="${LLM_CONCURRENCY:-$CONC}"
# The repo is on an external disk. When that disk drops out and comes back (29.11, twice in three minutes), a process
# keeps a dead working directory: every relative path fails for good. So the loop does not stand on the disk, enters
# the repo anew before every start and waits while the disk is away; the watcher stops itself when its folder is gone.
cd /
while true; do
  if ! cd "$ROOT" 2>/dev/null || [ ! -f src/gc/serve.js ]; then
    echo "$(date '+%H:%M:%S') the repo at $ROOT is not reachable (disk disconnected?); waiting"   # to the caller's log
    cd /; sleep 5; continue
  fi
  mkdir -p .runs/serve
  echo $$ > .runs/serve/loop.pid
  echo "--- watcher start $(date '+%d.%m %H:%M:%S') on $(git rev-parse --short HEAD), decider $DECIDER, model route $BASE ---" >> .runs/serve/watch.out
  /opt/homebrew/bin/node src/gc/serve.js --decider "$DECIDER" --lessons src/gc/minion/lessons.json \
    --base "$BASE" --key-env "$KEYENV" --model gpt-6.2-sol --effort medium --interval 10 --concurrency "$CONC" --persona auto \
    --max-outbound 10 --grace 60 --evaluate-dev ${=GC_EXTRA} >> .runs/serve/watch.out 2>&1 &
  pid=$!
  echo $pid > .runs/serve/watch.pid          # the watcher itself (SIGTERM goes here), not a wrapper
  caffeinate -is -w $pid &                   # keeps the Mac awake for as long as the watcher lives
  wait $pid
  code=$?
  cd /
  echo "--- watcher exited with $code at $(date '+%H:%M:%S'); restarting in 5 s ---" >> "$ROOT/.runs/serve/watch.out" 2>/dev/null \
    || echo "$(date '+%H:%M:%S') watcher exited with $code; its log is not reachable"
  sleep 5
done
