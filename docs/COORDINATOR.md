# Передача координации (если сессия Claude сменится)

Обновлено: сб 28.11, 18:23 по часам Mac (прежние отметки «18:45–18:50» в этом файле были на час вперёд). Запуск координатора на ключе API: `scripts/coordinator.sh` (Fable 5.2, проверено: отвечает). Для нового Claude или Codex, который продолжит координацию на Mac Макса.

## Что крутится в фоне на Mac Макса
- **Синхронизация с GitHub** каждые 5 минут: launchd `com.gcagent.sync` → `scripts/sync.sh`. События в `.runs/sync-events.log`. Пауза: `touch .runs/sync-paused`. Удалить: `bash scripts/sync-install-mac.sh --remove`.
- **Codex** запускается так (второй ChatGPT-аккаунт, модель `gpt-6-astra`; `gpt-6.2-astra` этому аккаунту недоступна):
  ```bash
  CODEX_HOME="$HOME/Library/Application Support/ChatGPT Second/codex" /Applications/Codex.app/Contents/Resources/codex exec -C ~/Developer/gc-agent -s workspace-write -m gpt-6-astra -c model_reasoning_effort="high" -o .runs/<имя>-last.md - < tasks/<задание>.md > .runs/<имя>.log 2>&1
  ```
  Итог каждой сессии — в `.runs/<имя>-last.md`, ход работы — в `.runs/<имя>.log`.
- **Модель самого агента через подписку:** первый аккаунт (`~/.codex`), `gpt-6-luna`, около 6 с на вызов (замер 18:45, 6 вызовов из 6 успешны).

## Состояние задач Codex
| Задание | Что | Статус на 18:25 |
|---|---|---|
| A | LLM, store, rules, price guard, seller, gateway, api, fake API | готово, на GitHub |
| A2+A3 | модель через подписку (`codex exec`), 7 ловушек ворот из исследования Селима | готово, на GitHub; всего 146 тестов зелёные |
| B, B2, B3 | персоны, Судья, несговорчивые персоны, проверка Судьи заменой слова, сценарии Селима | готово, 67 B-тестов, на GitHub |
| A4 | турецкий стиль, стартовый плейбук из `docs/sales-playbook.md`, английское зеркало `meta.en`, запись в `/leads` с проверкой | готово, на GitHub (коммит `5affacc`) |
| S1 | общий прогон `src/sim/run.js` | готово, на GitHub; всего 170 тестов зелёные |
| S2 | исправления по первому настоящему прогону (`tasks/S2.md`) | готово 18:22, 184 теста зелёные |

## Первый настоящий прогон (18:12, 10 персон × 3 дня, `gpt-6-luna`)
Отчёт: `.runs/sim-real1-report.md`, база `.runs/sim-real1.db`. Итог: 0 заказов, 0 нарушений, 4 оффера, 4 клиента потеряны, точность Судьи по намерению 12 из 16. 82 вызова модели, в среднем 11 с, весь прогон 14 минут. Все 25 касаний — звонки, WhatsApp и e-mail не использованы ни разу. Причины и исправления — в `tasks/S2.md`.

## Следующие шаги координатора
1. Когда S2 закончит: `npm test`, прочитать `.runs/S2-last.md`, дать sync закоммитить.
2. Повторить настоящий прогон с новым путём базы и сравнить с первым (заказы, касания по каналам, время):
   ```bash
   LLM_PROVIDER=codex CODEX_HOME_RUNTIME=$HOME/.codex LLM_MODEL=gpt-6-luna LLM_MODEL_CHEAP=gpt-6-luna node src/sim/run.js --personas 10 --days 3 --seed 1 --provider codex --db .runs/sim-real2.db --out .runs/sim-real2-report
   ```
3. Как только Селим положит документацию API в `docs/api/`: адаптер `src/api.js` (пути в одном конфиге), проверка 3 каналов, разведка одного полного пути покупки, ежечасный запуск с `.runs/agent.busy`.
4. Следить за событиями в `.runs/sync-events.log`, отвечать на просьбы Селима в `TEAM.md`.
5. Не решено: скорость на 1000 лидов. При 11 с на вызов и 6 параллельных вызовах первый день на всех 1000 не помещается в час; нужно решение Макса (см. отчёт ему около 18:15).

## Правила
См. `AGENTS.md`. Ключи только в `.env`. Репозиторий VST только читать.
