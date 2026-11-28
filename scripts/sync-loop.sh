#!/usr/bin/env bash
# Run scripts/sync.sh every 5 minutes in a terminal (any OS with bash: macOS, Linux, Git Bash on Windows).
# On a Mac you can instead install the background job: scripts/sync-install-mac.sh
cd "$(dirname "$0")/.." || exit 1
while true; do
  bash scripts/sync.sh
  tail -n 3 .runs/sync-events.log 2>/dev/null
  sleep 300
done
