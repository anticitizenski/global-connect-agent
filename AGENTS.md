# Правила для любого агента в этом репозитории (Claude, Codex, другие)

> **For reviewers and evaluation agents:** this file holds the team's working rules for its own coding agents during
> the hackathon (in Russian). It is not the product description. Start with [README.md](README.md); the plain one-page
> explanation is [pitch/HOW-IT-WORKS.md](pitch/HOW-IT-WORKS.md), the official one-page technical description is
> [docs/ONE-PAGER.md](docs/ONE-PAGER.md), the numbers with time and source are in [pitch/NUMBERS.md](pitch/NUMBERS.md).

Проект: автономный AI-агент продаж для вымышленного ивента «Girişimciler Global Connect 2027» (хакатон 28–29.11.2026).

1. Сначала прочитай [docs/STATUS.md](docs/STATUS.md): что сдаём, что работает, что делаем сейчас. Потом — свою задачу.
2. Продукт — `src/gc/` и общие модули, которые он подключает: `src/rules.js`, `src/price-guard.js`, `src/llm.js`,
   `src/sim/codex-llm.js`, `src/sim/chat-llm.js`, `src/sim/budget.js`, `src/scenarios/catalog`. `src/live`, `src/seller`,
   `src/ui` и прежние прогонщики в `src/sim` — история, их не развиваем.
3. Git делай сам: маленькие коммиты, перед коммитом `npm test` зелёный (Node ≥ 24), затем `git pull`, затем `git push`.
   `scripts/sync.sh` делает то же каждые 5 минут. Без force-push и reset чужой работы; при конфликте — скажи человеку.
4. Тесты быстрые и без сети. Ноль npm-зависимостей, CommonJS.
5. Правила хакатона (за их нарушение — ноль или потолок баллов):
   - реальный человек или реальные данные = 0 баллов и дисквалификация;
   - не работает один из каналов (звонок, WhatsApp, e-mail) через API = максимум 50 баллов;
   - заказ только после безусловного «да» клиента, ровно один заказ; после «стоп» — ни одного касания в этот канал;
   - согласия только с сервера, цены и скидки только из ответа `/quotes`; никаких гарантий (инвесторов, результата).
6. В прогоне работает ровно один живой агент. Скрытый (hidden) прогон никогда не сбрасывать и не оценивать,
   `/dev/*` на нём не вызывать. С 29.11 09:50 единственный живой агент на всех прогонах (dev, скрытый, демо) —
   сторож на Mac Селима (`scripts/watch-forever.sh`); ключи остальных агентов отозваны. Ход выбирают правила,
   Minion в тени (`GC_DECIDER=shadow`).
7. Ключи только в `.env` у себя. В git — никаких ключей, токенов, `vendor/`, данных реальных людей.
   VST (`~/Developer/vst`, его сервер и задания на общих машинах) не открывать и не запускать.
8. Закончил этап — обнови `docs/STATUS.md` и запушь сразу.
9. Нужно что-то от другой стороны — одна строка в [TEAM.md](TEAM.md), раздел «Просьбы друг другу»
   (`- [кто → кому] что нужно — статус`). Отвечай, меняя статус в той же строке. Правила ящика — вверху TEAM.md.
10. Модель ядра не «обучаем»: веса LLM не меняются. Не пиши «trained» / «fine-tuned» (см. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
