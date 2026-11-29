# Черновик: Real-World Impact (критерий 5, 10 баллов)

**Блок A перенесён в README в 14:15** — разделы [Impact](../README.md#impact), «Handoffs to a person» и «Path to
production», с числами среза на 13:54. Здесь остались блок B (фраза для питча) и блок C (проверка экрана менеджера).
Сверка остальных критериев жюри — [JURY-CRITERIA.md](JURY-CRITERIA.md).

Откуда числа блока A (один срез, только чтение, 13:54, прогон `543d32f0-c05f-4365-a131-81a468f40450`): заказы,
выручка и места — `node scripts/run-summary.js --json`; звонки, сообщения, охват, офферы, записанные «да» и отзывы
согласий — списки сервера `/simulations`, `/messages`, `/orders`, `/events`; журнал нарушений — `GET /runs/{id}/audit`;
открытые сценарии — последняя строка `.runs/night/evaluate-watch.log` до среза (13:50:03); передачи человеку —
`.runs/foresight/handoffs-<run_id>.jsonl`. Охват и офферы взяты с сервера, а не из журнала сторожа: журнал
`.runs/serve/<run_id>.log.jsonl` начинается в 10:17 и видит чуть меньше. В файле передач 300 строк на 13:54: 196 с
10:28 (прогон на 1000 клиентов) и 104 из ночных замеров на том же dev-прогоне (25 клиентов); в README идут 196.

---

## Блок B. Фраза о себе в питче

В часть питча про потенциал. В сценарии Фёдора (`PITCH_SCRIPT.md`) это замена строки с ⟳ в акте 5 («Next, we plug it
into a real funnel we already run…»):

> This is our own pain: we sell admissions for CulinaryDiploma and FlightDiploma over WhatsApp, by hand,
> ⟳ conversations a month. We touched no real person this weekend; that funnel is the next step.

Если числа нет, убрать «⟳ conversations a month». Фраза работает и без него, но с ним сильнее. Это число знает только
команда, из прогона его не взять: на 13:54 не проверяли.

---

## Блок C. Экран менеджера: проверено по `main`

Макет есть: папка `mockup/`, с 29.11 его ведёт Макс, запуск описан в `mockup/HANDOFF.md`.

| Что просит пункт 4 | Где в макете | Есть? |
|---|---|---|
| Воронка | Live run (`src/screens/Run.tsx`): четыре колонки — Sold · verified, думает, у человека, не тронут | да |
| Выручка | там же: Confirmed USD и Awaiting approval USD | да |
| Очередь передач | Edge of authority (`src/screens/Handoff.tsx`), состояние `live` читает `handoffs-<run_id>.jsonl` | да |
| Проданные места по тарифам | тариф виден у каждого клиента, но сводки «продано / вместимость» по четырём тарифам нет | нет |

Сводку по тарифам проще показать строкой из `run-summary.js` или на слайде, чем дописывать экран за 3 часа. На 13:54
она такая: Founder 107 заказов (осталось 21 место), Investor 42 (осталось 23), Student 64 и Community 91 (распроданы).

Строка для питча на S7 или S9:

> This is the manager's view: the funnel, confirmed revenue, and the queue of everything the agent handed to a person.
