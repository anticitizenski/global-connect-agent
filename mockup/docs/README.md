# Документы для фронтенда (для Максима)

Здесь всё, что нужно, чтобы превратить макет в полный интерфейс и объяснять в нём, как система работает.

| Что | Файл |
|---|---|
| **Начать отсюда.** Как работает система простым языком, все параметры с настоящими числами (19 сигналов и веса, признаки, формула готовности, предвидение, шесть ходов, десять жёстких правил, режимы, настройки сторожа), какие файлы читать для каждого экрана, готовые подписи RU и EN, словарь | [SYSTEM-FOR-FRONTEND-RU.md](SYSTEM-FOR-FRONTEND-RU.md) |
| То же подробно, с расчётами и схемами, для объяснения жюри | [system/HOW-IT-WORKS-RU.md](system/HOW-IT-WORKS-RU.md) |
| Ядро решений на одной странице (английский, для жюри) | [system/ARCHITECTURE.md](system/ARCHITECTURE.md), [system/ONE-PAGER.md](system/ONE-PAGER.md) |
| Сверка с правилами хакатона: каждое правило, где оно закрыто, что исправлено, известные ограничения | [system/COMPLIANCE.md](system/COMPLIANCE.md) |
| Задание и баллы простым языком; порядок судейства | [system/EXPLAINED-RU.md](system/EXPLAINED-RU.md), [system/CHALLENGE-PAGE.md](system/CHALLENGE-PAGE.md) |
| Текст питча и порядок живого показа | [system/PITCH.md](system/PITCH.md), [system/DEMO.md](system/DEMO.md) |
| Состояние проекта и запуск сторожа | [system/STATUS.md](system/STATUS.md), [system/RUNBOOK.md](system/RUNBOOK.md) |
| Ядро Minion для разработчика: модули, формат следа, сигналы | [system/MINION-README.md](system/MINION-README.md), [system/MINION-SIGNALS.md](system/MINION-SIGNALS.md) |
| Доказательства: ночь и день 29.11, калибровка, сравнение режимов, фаззер | [system/evidence/](system/evidence/) |
| Числа как данные: веса готовности и уроки арены | [data/weights.json](data/weights.json), [data/lessons.json](data/lessons.json) |

**Папка `system/` и `data/` — копии.** Оригиналы лежат в `docs/` и `src/gc/minion/` репозитория; ссылки внутри копий
написаны относительно оригиналов и здесь могут не открываться. Обновить копии: `scripts/sync-mockup-docs.sh` из корня
репозитория. Править нужно оригиналы.

## Что поправить в макете в первую очередь

1. **Режим ядра.** На судействе ход выбирают правила, Minion работает в тени. Подпись на экранах: «shadow: records,
   does not steer». Сейчас `src/screens/Foresight.tsx` пишет «Live trace · Minion decides» для строк `control`, а
   `src/data/live.ts` показывает только строки `control`, если они есть, то есть ночные; сегодняшние строки `shadow`
   скрыты. Нужно показывать последние строки и подписывать режим по полю `mode` каждой строки.
2. **Живые числа не вписывать в код.** Заказы, выручка, остатки мест и оценка сценариев меняются; их отдаёт
   `node scripts/run-summary.js --json` и журнал `.runs/night/evaluate-watch.log`.
3. **Интерфейс только читает.** Он не вызывает API организаторов на запись, не сбрасывает прогон и не запускает
   второго агента: в прогоне работает ровно один сторож.
4. **Слова.** Не писать «обучен», trained, fine-tuned, «Minion decides», «гарантирует». Веса языковой модели не
   меняются; веса готовности подогнаны (fitted) на 200 000 смоделированных разговоров.
