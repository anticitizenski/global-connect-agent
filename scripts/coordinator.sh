#!/usr/bin/env bash
# Start the team coordinator as an interactive Claude Code session on the Anthropic API key from .env
# (API credits instead of the Claude subscription). Model: Fable 5.2 unless COORD_MODEL is set.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "no .env: copy .env.example to .env and put ANTHROPIC_API_KEY there"; exit 1; }
set -a; . ./.env; set +a
[ -n "${ANTHROPIC_API_KEY:-}" ] || { echo "ANTHROPIC_API_KEY is empty in .env; not starting (would use the subscription)"; exit 1; }
CLAUDE_BIN="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"
exec "$CLAUDE_BIN" --model "${COORD_MODEL:-claude-fable-5-2}" \
  "You are the team coordinator for this repo. Read AGENTS.md, docs/STATUS.md, TEAM.md (inbox rules at the top), docs/COORDINATOR.md, README.md, then continue from the «Следующие шаги координатора» in docs/COORDINATOR.md. Watch .runs/sync-events.log for teammates' commits and answer their requests in TEAM.md. Talk to Max in Russian, plainly."
