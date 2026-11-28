# Передача координации (если сессия Claude сменится)

Обновлено: сб 28.11, около 17:55. Для нового Claude или Codex, который продолжит координацию на Mac Макса.

## Что крутится в фоне на Mac Макса
- **Синхронизация с GitHub** каждые 5 минут: launchd `com.gcagent.sync` → `scripts/sync.sh`. События в `.runs/sync-events.log`. Пауза: `touch .runs/sync-paused`. Удалить: `bash scripts/sync-install-mac.sh --remove`.
- **Codex** запускается так (второй ChatGPT-аккаунт, модель `gpt-6-astra`; `gpt-6.2-astra` этому аккаунту недоступна):
  ```bash
  CODEX_HOME="$HOME/Library/Application Support/ChatGPT Second/codex" /Applications/Codex.app/Contents/Resources/codex exec -C ~/Developer/gc-agent -s workspace-write -m gpt-6-astra -c model_reasoning_effort="high" -o .runs/<имя>-last.md - < tasks/<задание>.md > .runs/<имя>.log 2>&1
  ```
  Итог каждой сессии — в `.runs/<имя>-last.md`, ход работы — в `.runs/<имя>.log`.

## Состояние задач Codex
| Задание | Что | Статус на 17:55 |
|---|---|---|
| A | LLM, store, rules, price guard, seller, gateway, api, fake API | готово, 43 теста, на GitHub |
| B | персоны, Судья | готово, 44 теста; код ещё не закоммичен, пока идёт B2 |
| A2+A3 | модель через подписку (`codex exec`), 7 ловушек ворот из исследования Селима | работает (`.runs/A23.log`) |
| B2 | несговорчивые персоны, несколько моделей, проверка Судьи заменой слова, поведенческие сигналы | работает (`.runs/B2.log`) |

## Следующие шаги координатора
1. Когда A2+A3 и B2 закончат: `npm test`, прочитать `.runs/*-last.md`, закоммитить (или дать это сделать sync).
2. Задание S1: общий прогон `src/sim/run.js` (персоны × N игровых дней → Продавец через ворота и поддельный API → Судья → новый плейбук → повтор), отчёт: продажи, выручка, нарушения, точность Судьи.
3. Как только Селим положит документацию API в `docs/api/`: адаптер `src/api.js` (пути в одном конфиге), проверка 3 каналов, разведка одного полного пути покупки, ежечасный запуск с `.runs/agent.busy`.
4. Следить за коммитами Селима (`git log HEAD..origin/main`), отвечать на его просьбы в `TEAM.md`.

## Правила
См. `AGENTS.md`. Ключи только в `.env`. Репозиторий VST только читать.
