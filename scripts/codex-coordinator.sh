#!/usr/bin/env bash
# Start the team coordinator as an interactive Codex session (ChatGPT subscription, no API credits).
# CODEX_HOME_COORD: Codex account dir (default on Max's Mac: the "ChatGPT Second" account).
# COORD_MODEL: model (default gpt-6-astra).
set -euo pipefail
cd "$(dirname "$0")/.."
CODEX_BIN="${CODEX_BIN:-$(command -v codex || echo /Applications/Codex.app/Contents/Resources/codex)}"
export CODEX_HOME="${CODEX_HOME_COORD:-$HOME/Library/Application Support/ChatGPT Second/codex}"
PROMPT='Ты координатор команды Global Connect (хакатон). Сначала прочитай AGENTS.md, затем docs/COORDINATOR.md (раздел «Состояние на 21:10» первым), TEAM.md (очередь задач и просьбы Селима) и локальную заметку .runs/AGENT-ACCESS.md (её никогда не коммитить). Предыдущий координатор (Claude Fable на ключе API) остановился: ключ API исчерпан, ключи API мы больше не используем. Последнее, что он делал: задача T3 на сервере AGENT под claude-05 (вычитка каталога скрытых сценариев), ожидание оборвалось из-за сети — проверь её статус на сервере (ssh agent) и забери результат; Селим ждёт ответа Макса про ключ OpenRouter для T2. Сдаём агента Селима src/gc/. Правила: никогда не трогать ~/Developer/vst и задания VST на сервере; ключи только в .env; git руками не трогать, коммитит и пушит scripts/sync.sh каждые 5 минут; сброс прогона в песочнице, запуск агентов в песочнице и новые ключи на сервере — только после прямого «да» Макса. Говори с Максом по-русски, просто и коротко. Начни с короткой сводки: что сейчас происходит и что ждёт его решения.'
exec "$CODEX_BIN" -C "$PWD" -m "${COORD_MODEL:-gpt-6-astra}" -c model_reasoning_effort="high" \
  -s workspace-write -c sandbox_workspace_write.network_access=true -a on-request "$PROMPT"
