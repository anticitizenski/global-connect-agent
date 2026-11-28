# Передача координации (если сессия Claude сменится)

Обновлено: сб 28.11, около 18:50. Запуск координатора на ключе API: `scripts/coordinator.sh` (Fable 5.2, проверено: отвечает). Для нового Claude или Codex, который продолжит координацию на Mac Макса.

## Что крутится в фоне на Mac Макса
- **Синхронизация с GitHub** каждые 5 минут: launchd `com.gcagent.sync` → `scripts/sync.sh`. События в `.runs/sync-events.log`. Пауза: `touch .runs/sync-paused`. Удалить: `bash scripts/sync-install-mac.sh --remove`.
- **Codex** запускается так (второй ChatGPT-аккаунт, модель `gpt-6-astra`; `gpt-6.2-astra` этому аккаунту недоступна):
  ```bash
  CODEX_HOME="$HOME/Library/Application Support/ChatGPT Second/codex" /Applications/Codex.app/Contents/Resources/codex exec -C ~/Developer/gc-agent -s workspace-write -m gpt-6-astra -c model_reasoning_effort="high" -o .runs/<имя>-last.md - < tasks/<задание>.md > .runs/<имя>.log 2>&1
  ```
  Итог каждой сессии — в `.runs/<имя>-last.md`, ход работы — в `.runs/<имя>.log`.
- **Модель самого агента через подписку:** первый аккаунт (`~/.codex`), `gpt-6-luna`, около 6 с на вызов (замер 18:45, 6 вызовов из 6 успешны).

## Состояние задач Codex
| Задание | Что | Статус на 18:50 |
|---|---|---|
| A | LLM, store, rules, price guard, seller, gateway, api, fake API | готово, на GitHub |
| A2+A3 | модель через подписку (`codex exec`), 7 ловушек ворот из исследования Селима | готово, на GitHub; всего 146 тестов зелёные |
| B, B2, B3 | персоны, Судья, несговорчивые персоны, проверка Судьи заменой слова, сценарии Селима | готово, 67 B-тестов, на GitHub |
| A4 | турецкий стиль, стартовый плейбук из `docs/sales-playbook.md`, английское зеркало `meta.en`, запись в `/leads` с проверкой | работает с 18:45 (`.runs/A4.log`) |
| S1 | общий прогон `src/sim/run.js` | работает с 18:45 (`.runs/S1.log`) |

## Следующие шаги координатора
1. Когда A4 и S1 закончат: `npm test`, прочитать `.runs/A4-last.md` и `.runs/S1-last.md`, закоммитить (или дать это сделать sync).
2. Настоящий прогон на подписке, маленький:
   ```bash
   LLM_PROVIDER=codex CODEX_HOME_RUNTIME=$HOME/.codex LLM_MODEL=gpt-6-luna LLM_MODEL_CHEAP=gpt-6-luna node src/sim/run.js --personas 10 --days 3 --provider codex
   ```
   Отчёт Максу: продажи, выручка, нарушения, точность Судьи, скорость.
3. Как только Селим положит документацию API в `docs/api/`: адаптер `src/api.js` (пути в одном конфиге), проверка 3 каналов, разведка одного полного пути покупки, ежечасный запуск с `.runs/agent.busy`.
4. Следить за коммитами Селима (`git log HEAD..origin/main`), отвечать на его просьбы в `TEAM.md`.

## Правила
См. `AGENTS.md`. Ключи только в `.env`. Репозиторий VST только читать.
