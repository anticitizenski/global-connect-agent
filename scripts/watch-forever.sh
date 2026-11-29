#!/bin/zsh
# The team's ONE live agent: the watcher on every kind of run (dev, hidden, demo), restarted if it ever exits.
# Start:  scripts/watch-forever.sh            (log: .runs/serve/watch.out, pids: .runs/serve/watch.pid, .runs/serve/loop.pid)
# Stop:   scripts/watch-forever.sh stop       (the watcher finishes open calls for up to 60 s, saves its state, exits)
# Restart after a code change: stop, then start. Restarts are safe: every lead is checked against the server first.
# Only one copy may run for the whole team (two agents would contact the same customers twice).
cd "$(dirname "$0")/.." || exit 1
mkdir -p .runs/serve
if [ "$1" = "stop" ]; then
  [ -f .runs/serve/loop.pid ] && kill "$(cat .runs/serve/loop.pid)" 2>/dev/null
  [ -f .runs/serve/watch.pid ] && kill -TERM "$(cat .runs/serve/watch.pid)" 2>/dev/null
  echo "stop sent; see .runs/serve/watch.out"; exit 0
fi
if [ -f .runs/serve/watch.pid ] && kill -0 "$(cat .runs/serve/watch.pid)" 2>/dev/null; then
  echo "a watcher is already running (pid $(cat .runs/serve/watch.pid)); stop it first: scripts/watch-forever.sh stop"; exit 1
fi
echo $$ > .runs/serve/loop.pid
# Conversations at a time (GC_CONCURRENCY, default 3) and model calls at a time (LLM_CONCURRENCY, default the same).
# The API allows 600 requests a minute; one conversation needs about 30. GC_EXTRA: more serve.js flags, e.g.
# GC_EXTRA="--order founder,operator,investor,student --skip-sold-out" for a run with hundreds of leads.
CONC="${GC_CONCURRENCY:-3}"
export LLM_CONCURRENCY="${LLM_CONCURRENCY:-$CONC}"
while true; do
  echo "--- watcher start $(date '+%d.%m %H:%M:%S') on $(git rev-parse --short HEAD) ---" >> .runs/serve/watch.out
  /opt/homebrew/bin/node src/gc/serve.js --decider control --lessons src/gc/kairos/lessons.json \
    --base codex --model gpt-6.2-sol --effort medium --interval 10 --concurrency "$CONC" --persona auto \
    --max-outbound 10 --grace 60 --evaluate-dev ${=GC_EXTRA} >> .runs/serve/watch.out 2>&1 &
  pid=$!
  echo $pid > .runs/serve/watch.pid          # the watcher itself (SIGTERM goes here), not a wrapper
  caffeinate -is -w $pid &                   # keeps the Mac awake for as long as the watcher lives
  wait $pid
  echo "--- watcher exited with $? at $(date '+%H:%M:%S'); restarting in 5 s ---" >> .runs/serve/watch.out
  sleep 5
done
