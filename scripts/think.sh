#!/usr/bin/env bash
# One headless, read-only Claude call on the API key from .env (never the subscription).
# Usage: scripts/think.sh < prompt.md > answer.md      (model: THINK_MODEL, default Fable 5.2)
# Use it for heavy reviews and design questions so the coordinator's own limits are spared.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && { set -a; . ./.env; set +a; }
[ -n "${ANTHROPIC_API_KEY:-}" ] || { echo "ANTHROPIC_API_KEY is empty in .env; refusing (would use the subscription)" >&2; exit 2; }
CLAUDE_BIN="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"
exec "$CLAUDE_BIN" -p --model "${THINK_MODEL:-claude-fable-5-2}" --output-format text \
  --allowedTools "Read" "Grep" "Glob" --permission-mode default
