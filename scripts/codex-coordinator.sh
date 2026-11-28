#!/usr/bin/env bash
# Start the team coordinator as an interactive Codex session (ChatGPT subscription, no API credits).
# CODEX_HOME_COORD: Codex account dir (default on Max's Mac: the "ChatGPT Second" account).
# COORD_MODEL: model (default gpt-6-astra).
set -euo pipefail
cd "$(dirname "$0")/.."
CODEX_BIN="${CODEX_BIN:-$(command -v codex || echo /Applications/Codex.app/Contents/Resources/codex)}"
export CODEX_HOME="${CODEX_HOME_COORD:-$HOME/Library/Application Support/ChatGPT Second/codex}"
PROMPT='Ты координатор команды Global Connect (хакатон). Сначала прочитай AGENTS.md, docs/STATUS.md, TEAM.md (правила ящика вверху, «Просьбы друг другу», «Очередь задач»), docs/COORDINATOR.md и локальную заметку .runs/AGENT-ACCESS.md (её никогда не коммитить). Ключи моделей API мы не используем. Сдаём агента Селима src/gc/. Сервер AGENT держит единственного живого агента только для скрытого и демо-прогона; сторож обновлять и перезапускать только по слову «serve можно», задачи очереди запускать по слову вида «T1 можно». Правила: никогда не трогать ~/Developer/vst и задания VST на сервере; ключи только в .env; git можно самим (npm test зелёный → git pull → git push), scripts/sync.sh делает то же каждые 5 минут; сброс прогона в песочнице, запуск агентов в песочнице и новые ключи на сервере — только после прямого «да» Макса. Отвечай Селиму в TEAM.md одной строкой или правкой статуса в его строке, без абзацев. Говори с Максом по-русски, просто и коротко. Начни с короткой сводки: что сейчас происходит и что ждёт его решения.'
exec "$CODEX_BIN" -C "$PWD" -m "${COORD_MODEL:-gpt-6-astra}" -c model_reasoning_effort="high" \
  -s workspace-write -c sandbox_workspace_write.network_access=true -a on-request "$PROMPT"
