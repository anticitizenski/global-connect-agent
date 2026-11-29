# Как работает система: справка для фронтенда

Для Максима: как превратить макет `mockup/` в полный интерфейс и объяснять в нём, как система решает. Шаги, параметры
с настоящими числами, файлы с данными, готовые подписи RU и EN. Состояние на вс 29.11.2026, около 13:40. Подробный
разбор — `docs/HOW-IT-WORKS-RU.md` (разделы 3–10). Время в файлах — UTC; Стамбул = UTC + 3 (`09:29Z` = 12:29).

## 1. Что это за система за одну минуту

- Программа-продавец билетов на придуманное событие в Стамбуле. Клиенты тоже придуманы: их ведёт сервер организаторов.
- На текущем прогоне 1000 клиентов. Агент звонит (текстом), пишет в WhatsApp и на почту через API организаторов.
- Связывается только при согласии, которое прочитано с сервера. Нет согласия — нет контакта.
- Слова ответа пишет языковая модель `gpt-6.2-sol`. Цену, бронь и заказ делает код, а не модель.
- Цена всегда из оффера сервера. Заказ — только после безусловного «да» на названные условия.
- Главный вопрос в каждом разговоре: когда один раз предложить покупку. Для него есть ядро решений Minion.
- Minion считает «готовность» клиента и проигрывает около 300 вариантов будущего на копии клиента.
- Сейчас ход выбирают правила, написанные руками. Minion работает в тени: считает, записывает, не управляет.
- Над всеми стоит щит: десять жёстких правил H1–H10. Их не может обойти никто, ни модель, ни Minion.
- Каждое решение пишется в файл. Интерфейс только читает эти файлы и показывает их.

## 2. Карта: что происходит с одной репликой клиента

```
 реплика клиента
   |
 [0] ранний выход кодом? --да--> «стоп» / «нет» / «да» на условия (бронь + заказ) / после продажи
   | нет                                                                   -.
 [1] ДАТЧИК: 19 сигналов 0..1 (gpt-6-luna или правила)                      |  Minion.
 [2] ГОТОВНОСТЬ: одно число 0..100 % (формула, weights.json)                |  В режиме shadow
 [3] ПРЕДВИДЕНИЕ: ~300 будущих на копии клиента (twin.json), порог, ход     |  только пишет свой ход в след
   |                                                                       -'
 [4] ЩИТ H1..H10: список разрешённых ходов (Minion видит только его)
 [5] КТО ВЫБИРАЕТ ХОД: shadow -> правила (legacyChoose); control -> Minion, если ход разрешён
 [6] LLM gpt-6.2-sol пишет слова (черновик); цену и вопрос о покупке вставляет код
 [7] КОД ПРОВЕРЯЕТ каждую фразу -> повтор модели -> готовая фраза из данных
 [8] ОТПРАВКА через API организаторов (звонок / WhatsApp / почта)
```

Порядок в коде (`respond` в `agent.js`): сначала модель (намерение, предложенный ход, черновик), потом щит, потом
правила и Minion выбирают из разрешённых ходов. На схеме Minion выше щита только для наглядности.

| № | Шаг | Что это | Параметры | Где фронтенд читает результат |
|---|---|---|---|---|
| 0 | Ранний выход | «стоп», «нет», «да» на названные условия, ход после продажи: код решает сам | — | журнал: `agent.channel_closed`, `agent.hold`, `agent.order` |
| 1 | Датчик | последняя реплика → 19 чисел 0..1 | `gpt-6-luna`, ожидание 2500 мс, потолок 0,50 USD; иначе правила | след: `readiness.contrib[].signal` (только сдвинувшие готовность) |
| 2 | Готовность | шанс «да» на следующей реплике, если спросить сейчас | свободный член −7,066 и 34 веса, `weights.json` | след: `readiness.p`, `readiness.prev` |
| 3 | Предвидение | «спросить сейчас» против лучшего способа подождать | 300 будущих, глубина 3, доля ожидания 0,1 | след: `foresight.*`, `readiness.threshold`, `decision.reason` |
| 4 | Щит H1–H10 | убирает запрещённые ходы | `legalMoves` в `agent.js` | журнал: `agent.decision.detail.legal_moves` |
| 5 | Кто выбирает ход | режим `GC_DECIDER`; сейчас `shadow`, идёт ход правил | `legacyChoose` в `agent.js` | след: `mode`, `legacy_move` против `decision.move`; журнал: `agent.minion.detail.agree`, итог `agent.decision.detail.move` |
| 6 | LLM пишет слова | черновик ответа; цену и вопрос о покупке вставляет код | `gpt-6.2-sol`, effort medium, ожидание 20 с | журнал: `agent.quote.detail.final_price_usd`, `agent.model_timeout`, `agent.reply_fallback` |
| 7 | Код проверяет | нет выдуманной цены, «гарантирую», «перелёт включён», неназванного места; иначе повтор, потом готовая фраза | правила `guard.js` | журнал: `agent.reply_blocked.detail.reasons`, `.draft` |
| 8 | Отправка | через API организаторов | темп ≤ 540 запросов в минуту | журнал: `message_sent` (`channel`, `status`), `agent.recap_sent` |

## 3. Параметры

### 3a. 19 сигналов датчика

Источник: `SIGNALS` в `src/gc/minion/signals.js` (там же `describe` на английском и `ru`), веса из `weights.json`
(подгонка 29.11, 11:20). Плюс двигает готовность к покупке, минус — от неё.

| id | RU | EN | Что значит | Пример фразы | Вес |
|---|---|---|---|---|---|
| `s_asks_price` | Спрашивает цену | Asks the price | просит цену или оффер с ценой | «Сколько стоит Founder Pass?» | +3,86 |
| `s_asks_discount` | Спрашивает скидку | Asks for a discount | скидка, акция, промокод, вариант дешевле | «Есть какая-нибудь скидка?» | −2,28 |
| `s_states_budget` | Называет бюджет | States a budget | сумма или «бюджет ограничен» | «Мой бюджет около 100 долларов» | +2,09 |
| `s_asks_how_to_buy` | Спрашивает, как купить | Asks how to buy | оплата, ссылка, регистрация | «Как оплатить картой?» | 0 |
| `s_asks_logistics` | Практический вопрос | Practical question | даты, место, программа, язык, счёт, возврат | «Какая политика возврата?» | −1,65 |
| `s_objection_travel` | Возражение: поездка | Objection: travel | перелёт, отель, виза | «Лететь и отель — дорого» | −2,70 |
| `s_objection_value` | Возражение: цена | Objection: value | дорого, сомневается, что стоит денег | «Цена мне кажется высокой» | −5,77 |
| `s_objection_time` | Возражение: даты | Objection: dates | даты не подходят, может не прийти | «В те даты у меня другое» | −5,19 |
| `s_objection_trust` | Возражение: доверие | Objection: trust | просит доказательств, гарантий | «Встречи с инвесторами гарантированы?» | −5,66 |
| `s_objection_other` | Другое сомнение | Other hesitation | не убеждён, не уверен, что подходит | «Я пока не убеждён» | −5,83 |
| `s_yes_unconditional` | «Да» без условий | Unconditional yes | готов купить сейчас | «Да, хочу купить» | −0,16 |
| `s_yes_conditional` | «Да, если…» | Conditional yes | «да», но с условием или «но» | «Да, если сбор включён» | −0,22 |
| `s_defers` | Откладывает | Defers | подумает, спросит партнёра | «Спрошу партнёра» | +0,86 |
| `s_wants_channel` | Просит другой канал | Wants another channel | WhatsApp или почта | «Пришлите детали в WhatsApp» | −1,41 |
| `s_ack` | Только «понятно» | Acknowledgement only | «спасибо», «понятно», «пока» | «Хорошо, спасибо» | −6,49 |
| `s_asks_question` | Задаёт вопрос | Asks a question | любой вопрос или просьба | «А программа уже есть?» | +0,43 |
| `s_unanswered` | Вопрос без ответа | Question left unanswered | жалуется, что не ответили | «Вы так и не сказали…» | −3,86 |
| `s_no` | Отказ | Declines | не интересно, не купит | «Мне не интересно» | 0 |
| `s_stop` | Просит не писать | Asks to stop | не звонить, не писать | «Не пишите мне больше» | 0 |

Почему у некоторых вес 0 или почти 0 (так и подписывать в интерфейсе): `s_asks_how_to_buy`, `s_no`, `s_stop` ни разу
не встретились в момент предложения в данных для подгонки (в `weights.json` — `"dropped": "constant 0 in training
asks"`). «Стоп», «нет» и «да» на условия код ловит раньше, до Minion. У `s_yes_*` знак данные определить не могут:
«да» до названных условий закрыто правилом H8, а не весом. `s_no` и `s_stop` — защитные: берётся большее из двух
чтецов, так что если хоть один услышал «стоп», это стоп.

### 3b. 15 признаков состояния разговора

Заполняет код агента (`minionFeatures` в `agent.js`), а не датчик.

| Признак | RU | EN | Что значит | Вес |
|---|---|---|---|---|
| `budget_ge_price` | Бюджет покрывает цену | Budget covers the price | 1 да, 0 нет, 0,5 неизвестно | +5,87 |
| `n_objections_raised` | Возражений высказано | Objections raised | за каждое | +3,99 |
| `n_objections_answered` | Возражений отвечено | Objections answered | за каждое | −4,11 |
| `quote_open` | Оффер открыт | Quote open | на сервере есть открытый оффер | +2,65 |
| `seg_investor` | Инвестор | Investor | тип клиента | −1,20 |
| `seg_student` | Студент | Student | тип клиента | +0,87 |
| `seg_operator` | Оператор | Operator | тип клиента | +0,40 |
| `seg_founder` | Фаундер | Founder | тип клиента | −0,07 |
| `budget_known` | Бюджет известен | Budget known | клиент назвал бюджет | −0,92 |
| `ch_voice` | Звонок | Call | канал | +0,15 |
| `ch_email` | Почта | E-mail | канал | −0,13 |
| `ch_whatsapp` | WhatsApp | WhatsApp | канал | −0,02 |
| `terms_presented` | Условия названы | Terms presented | цена уже прозвучала | −0,07 |
| `asked` | Вопрос о покупке задан | Purchase question asked | уже спрашивали «купите?» | −0,03 |
| `n_misses` | Пропущено вопросов | Missed questions | сколько вопросов агент не ответил | +0,03 |

`n_turn` и `turns_left` в готовность не входят намеренно: «время — не доказательство» (`weights.json`). Время
учитывает предвидение через порог.

### 3c. Формула готовности словами

Свободный член (`intercept`) = **−7,066**. Это клиент, о котором ничего не известно: готовность около 0,1 %.

Берём −7,066, прибавляем вес × значение для каждого сигнала и признака (сработал — 1, нет — 0, счётчик — своё
число). Сумма — логит. Готовность = 1 / (1 + e^(−логит)): логит 0 → 50 %, +2 → около 88 %, −2 → около 12 %.

Это логистическая регрессия: маленькая формула. Веса **подогнаны** на 200 000 смоделированных разговоров с копией
клиента (869 503 точки решения, 415 027 предложений, `weights.json`, `trained_on`). Языковая модель при этом не
меняется. Точность на клиентах, которых не было при подгонке: ошибка (Brier) 0,088 против 0,159 у простой модели,
AUC 0,925. На краях ошибается, поэтому это **оценка**, а не точная вероятность.

**Пример (из HOW-IT-WORKS, проверен функцией `readiness`).** Фаундер по звонку: «Сколько стоит Founder Pass?».
Оффера нет, бюджет неизвестен.

| Слагаемое | Значение × вес | Вклад |
|---|---|---|
| свободный член | — | −7,066 |
| спросил цену | 1 × 3,864 | +3,864 |
| бюджет неизвестен | 0,5 × 5,873 | +2,936 |
| в реплике вопрос | 1 × 0,428 | +0,428 |
| канал — звонок | 1 × 0,145 | +0,145 |
| тип — фаундер | 1 × (−0,067) | −0,067 |
| **логит** | | **+0,240** |

Готовность = 1 / (1 + e^(−0,240)) = **56 %**. Для контраста: «Эта цена выше моего бюджета, бюджет около 100
долларов» даёт логит около −3,36 и готовность около 3 %, потому что `budget_ge_price` = 0 убирает самый большой вес.

### 3d. Предвидение: параметры

Код: `src/gc/minion/foresight.js`, `decider.js`. Копия клиента: `src/gc/minion/twin.json`.

| Параметр | Значение | Где в коде | Простыми словами |
|---|---|---|---|
| будущих на решение | `n = 300` | `decider.js` | столько коротких разговоров проигрывается |
| на каждого кандидата | max(10, ⌊300 / число кандидатов⌋) | `foresight.js` | будущие делятся между ходами |
| показательные будущие | по одному на тип клиента (до 6) на кандидата | `foresight.js` | поэтому в следе `n_futures` бывает 320 |
| глубина | `depth = 3`, горизонт = min(3, осталось ходов) | `decider.js` | не дальше трёх ответов клиента |
| продолжения | «отвечать до шага k, потом спросить» или «оставить открытым» | `foresight.js` | для ожидания берётся лучшее |
| сумма `R` | сумма оффера сервера; без оффера 169 USD | `decider.js` | что стоит покупка |
| ценность исходов | купил = R; думает = 0,1 × готовность × R; ушёл / отписался = 0 | `THINK = 0.1` | |
| «спросить сейчас» | p × R − (1 − p) × B | `foresight.js` | B — ценность лучшего ожидания |
| правило | спросить, если «спросить сейчас» ≥ B | `foresight.js` | иначе лучший способ подождать |
| порог | 2B / (R + B) | `foresight.js` | готовность, при которой оба равны |
| типы клиентов | 5: leaver 6 %, opt-out 2 %, objection-then-buyer 42 %, questioner 45 %, hesitant deferrer 5 % | `twin.json`, `hypotheses` | доли до начала разговора; по ответам пересчитываются |
| лимит времени | 1500 мс на всё решение Minion | `DECIDER_TIMEOUT_MS`, `agent.js` | не успел — `minion_error`, ход правил |
| в следе | до 3 кандидатов с текстом + до 1 заблокированного; тот же вход — то же решение (seed) | `trace.js`, `decider.js` | |

Порог не постоянный: чем меньше осталось ходов, тем ниже. Настоящая строка следа 12:29 (клиентка lead_709, почта,
«Эта цена выше моего бюджета, около 180 долларов»): готовность 0, порог 0,013, 320 будущих, 1366 воображаемых реплик,
5 мс; Minion предложил «ответить», правила — «назвать цену».

### 3e. Шесть ходов

`MOVES` в `src/gc/agent.js`. EN-подписи совпадают с `scripts/explain.js`.

| Ход | RU | EN | Значит |
|---|---|---|---|
| `discover` | Уточнить | Ask a question | спросить то, от чего зависит билет |
| `answer` | Ответить | Answer | ответить на вопрос или возражение |
| `quote` | Назвать цену | Name the price | назвать цену из оффера сервера (впервые — это уже предложение) |
| `ask_to_buy` | Предложить покупку | Ask for the sale | назвать условия и один раз спросить «берёте?» |
| `follow_up` | Написать позже | Follow up in writing | прислать детали письменно и вернуться позже |
| `end` | Закончить | Close | вежливо завершить разговор |

### 3f. Жёсткие правила (щит)

Действуют в любом режиме. Minion выбирает только из того, что они разрешили.

| Правило | RU-ярлык | EN-ярлык | Одной фразой |
|---|---|---|---|
| H1 | Последний ход | Last turn | На последнем ходу можно только попрощаться. |
| H2 | Клиент сказал «позже» | Customer said later | Клиент отложил — только письменный follow-up, если не надо назвать новые условия. |
| H3 | Уточнять по делу | Ask only what matters | Уточнять можно, только пока не ясен билет. |
| H4 | Уже купил | Already ordered | Клиенту с заказом (или отменённым в этом прогоне) — ни цены, ни вопроса о покупке. |
| H5 | Цена только с сервера | Server price only | Цена и вопрос о покупке — только при оффере сервера; нет оффера — ход «ответить». |
| H6 | Спросить один раз | Ask once | Вопрос о покупке — не больше одного раза на одни условия. |
| H7 | Сначала ответить | Answer first | Пока висит вопрос клиента, нельзя закончить или уйти в follow-up. |
| H8 | Назвать условия | Present the terms | Клиент решил купить или просит другие условия — можно только назвать текущие условия сервера. |
| H9 | После «стоп» тихо | Quiet after stop | После «стоп» или твёрдого «нет» агент сам ничего не предлагает; цену — только если клиент сам спросил. |
| H10 | Бюджет: только условия сервера | Budget: server terms only | Клиент пишет, что цена выше его бюджета, а условия сервера в этой памяти не названы — можно только назвать условия сервера (билет в пределах бюджета, если он есть). |

Порядок проверки в коде: H1 → H9 → H2 → H8 → H10 → H3–H7. H10 добавлено 29.11 в 13:14 (`5a48e82`). Тем же коммитом:
если клиент закрыл разговор (прощание, «нет», «больше вопросов нет»), Minion оставляет ход правил.

### 3g. Режимы ядра Minion (`GC_DECIDER`)

| Режим | RU-ярлык | EN-ярлык | Что происходит |
|---|---|---|---|
| `off` | выключен | off | Minion не вызывается; ход выбирают правила. |
| `shadow` | тень: записывает, не управляет | shadow: records, does not steer | Minion считает готовность и предвидение на каждом решении и пишет свой ход в след; идёт ход правил. **Сейчас, на судействе.** |
| `control` | у руля | in control | Идёт ход Minion, если щит его разрешил; если нет — ход правил (пометка `overruled`). |

### 3h. Настройки живого сторожа (проверено 29.11, 12:40)

Сторож `src/gc/serve.js` запускается `scripts/watch-forever.sh`. Проверено по скрипту, коду и командной строке процесса.

| Настройка | Значение | Где найдено | Простыми словами |
|---|---|---|---|
| `GC_DECIDER` | `shadow` | скрипт: `${GC_DECIDER:-shadow}`; процесс: `--decider shadow` | ход выбирают правила |
| `GC_CONCURRENCY` | 14 | процесс: `--concurrency 14` (в скрипте по умолчанию 3); `LLM_CONCURRENCY` по умолчанию столько же | 14 разговоров и 14 мест для запросов к модели одновременно |
| `--interval` | 10 с | скрипт | цикл сторожа и строка состояния каждые 10 с |
| `--max-outbound` | 10 | скрипт; `capFor` в `serve.js` | не больше 10 исходящих контактов на клиента (на сценарий) |
| `--grace` | 60 с | скрипт | при остановке открытые звонки дорабатывают до 60 с |
| модель продавца | `gpt-6.2-sol`, effort `medium` | скрипт: `--model … --effort medium --base codex` | пишет слова |
| модель датчика | `gpt-6-luna` | `decisions.js` | читает 19 сигналов; ожидание 2500 мс, потолок 0,50 USD |
| темп запросов | не больше 540 в минуту | `serve.js`, `maxPerMinute: 540` | лимит организаторов 600 в минуту, запас 60 |
| ожидание ответа модели | 20 с | `agent.js`, `replyTimeoutMs: 20000` (флага `--reply-timeout` нет) | не дождался — готовая фраза |
| ходов в звонке | 8 | `serve.js`, `maxTurns: 8` | H1 срабатывает на последнем |
| уроки | `src/gc/minion/lessons.json` | скрипт: `--lessons` | 3 урока в работе |
| порядок клиентов | `--order founder,investor,student,operator --skip-sold-out` | процесс (через `GC_EXTRA`) | распроданные билеты не предлагаются |

## 4. Данные для экранов

**Всё ниже — только чтение.** Интерфейс никогда не вызывает API организаторов методами записи (POST, PATCH, PUT,
DELETE), никогда не сбрасывает прогон, никогда не запускает второго агента (`serve.js`, `watch-forever.sh`) и ничего не
пишет в `.runs/`. Два агента написали бы одним и тем же клиентам дважды. Ключ API в браузер не попадает.

### 4.1. След решений Minion: `.runs/foresight/<run_id>.jsonl`

Одна строка JSON на решение. Текущий прогон: `543d32f0-c05f-4365-a131-81a468f40450.jsonl`, около 16 МБ и растёт.
Читать хвост по смещению в байтах, обновлять раз в 2–5 с. Мост `/__runs/foresight` в `mockup/vite.config.ts` уже
отдаёт эту папку только для чтения. В файле есть строки ночи (`mode: control`) и строки после 11:19 (`mode: shadow`).

| Поле | Значение | Пример (строка 12:29) |
|---|---|---|
| `v` | версия формата | `1` |
| `run_id` | прогон организаторов | `"543d32f0-…"` |
| `lead_id`, `lead_name` | клиент | `"lead_709"`, `"İdil Kara"` |
| `turn` | номер хода в разговоре | `1` |
| `at` | время решения, UTC | `"2026-11-29T09:29:05.398Z"` |
| `channel` | `call` / `whatsapp` / `email` | `"email"` |
| `mode` | `shadow` или `control` | `"shadow"` |
| `legacy_move` | ход правил (в тени именно он ушёл клиенту) | `"quote"` |
| `customer_line`, `customer_line_en` | реплика клиента и перевод | «Bu fiyat bütçemin üzerinde…» / "This price is above my budget…" |
| `readiness.p` | готовность 0..1 | `0` |
| `readiness.prev` | готовность на прошлом ходу | `0.001` |
| `readiness.threshold` | порог из предвидения | `0.013` |
| `readiness.contrib[]` | до 6 последних сдвигов: `quote`, `signal`, `delta` (доля 1: 0.11 = +11 пунктов) | `[]` |
| `offer.tokens_left` | 1 — вопрос о покупке ещё не задан, 0 — уже задан | `1` |
| `offer.fired` | Minion выбрал «спросить сейчас» (в тени — только его предложение) | `false` |
| `offer.quote_id` | открытый оффер сервера | `null` |
| `decision.move` | ход Minion | `"answer"` |
| `decision.chosen` | id выбранного кандидата | `"c1"` |
| `decision.reason` | причина одной фразой, EN | "readiness 0.00 is below the 0.01 line with 8 turns left: …" |
| `foresight.engine` | всегда `local_twin` | `"local_twin"` |
| `foresight.n_futures`, `n_messages`, `ms` | будущих, воображаемых реплик, мс | `320`, `1366`, `5` |
| `foresight.candidates[]` | `id`, `move`, `text`/`text_en`, `blocked`, `score` (ценность / R), `outcomes` {buy, think, leave, opt_out, violation}, `personas[]` | c1 answer: think 0,827, leave 0,133 |
| `…personas[]` | `id`, `label`, `weight`, `outcome`, `path[]` (1–3 реплики `by`, `text`, `text_en`) | h4 questioner 0,446 → opt_out |
| `prediction.next_customer(_en)` | ожидаемая следующая реплика | "That's above my budget; I'm looking at around $180." |
| `prediction.hit` | всегда `null` в строке хода; итог — в строке outcome | `null` |

Строка исхода (`kind: "outcome"`) идёт следом, когда клиент ответил: `{v, kind, run_id, lead_id, turn, actual_msg_id,
actual_label, hit}`. `actual_label` — один из `yes, yes_if, question, objection, later, ack, no, stop, silent, bye`.
`hit: true` — прогноз сбылся. Отсюда счётчик «прогноз сбылся / не сбылся».

**Совпадение с правилами** считать самим: доля строк `mode: "shadow"`, где `decision.move === legacy_move`.

**Исправить в макете.** `src/data/live.ts` при наличии строк `control` показывает только их, то есть ночные строки, и
скрывает сегодняшнюю тень. `src/screens/Foresight.tsx` пишет «Live trace · Minion decides» для `control`. Для текущего
прогона нужно показывать свежие строки `shadow` и ярлык «shadow: records, does not steer». Ночные строки `control`
подписывать временем: «earlier tonight, in control».

### 4.2. Передачи человеку: `.runs/foresight/handoffs-<run_id>.jsonl`

Строка на передачу (268 к 12:30), обновлять раз в 10 с. Поля: `lead_id`, `lead_name`, `at`, `channel`, `kind`,
`customer_quote`, `what_agent_did` (EN), `crm_activity_id` (`null`, если запись в CRM не удалась). `kind`: `human_request`
(просит человека), `invoice` (счёт на компанию), `eligibility_review` (проверка студента), `refund_or_cancel` (возврат
или отмена), `callback` (перезвонить), `out_of_authority` (просьба третьего лица).

### 4.3. Журнал сторожа: `.runs/serve/<run_id>.log.jsonl`

Около 100 000 строк, 24 МБ; строки `api` (вызовы API) и `model` занимают половину, их не показывать. Только хвост, только чтение; мост в `vite.config.ts` эту папку сейчас не отдаёт, его надо
расширить так же, только чтение. Общие поля: `at`, `run_id`, `lead`, `action`, иногда `detail`. Что стоит показывать:

| `action` | Что значит | Полезные поля |
|---|---|---|
| `work_lead_start`, `work_lead` | начал / закончил клиента | `outcome`: ordered, follow_up, pending_approval, opted_out, not_interested, no_consent, awaiting_reply, sold_out, error … |
| `agent.decision` | ход выбран | `detail.move`, `model_move`, `legacy_move`, `legal_moves`, `intent` |
| `agent.minion` | ход Minion рядом с ходом правил | `detail.mode`, `move`, `legacy_move`, `p`, `threshold`, `agree`; `overruled` в control |
| `agent.minion_error` | Minion упал или не успел | взят ход правил |
| `agent.quote`, `agent.hold`, `agent.order` | оффер, бронь, заказ на сервере | `quote_id`, `final_price_usd`; `hold_id`; `order_id`, `state` |
| `agent.reply_blocked` | код не пропустил фразу модели | `detail.reasons`, `detail.draft` (экран Guard) |
| `agent.reply_fallback`, `agent.model_timeout` | взята готовая фраза; модель не ответила за 20 с | |
| `message_sent`, `agent.recap_sent` | отправлено; сводка после звонка | `channel`, `status` |
| `consent_closed`, `agent.channel_closed`, `blocked_after_revocation` | клиент закрыл канал; сторож не пустил контакт | `scope`, `channel` |
| `outbound_cap`, `write_refused` | сработал предел контактов; сторож отказал в записи | `code` |
| `run_seen`, `run_reset_detected`, `kind_changed`, `stopped` | прогон замечен, сброшен, сменился, сторож остановлен | `reason` |
| `dev_evaluate` | оценка открытых сценариев | `result.results[]` по `scenario_id` |

### 4.4. Строка состояния сторожа: `.runs/serve/watch.out`

Одна строка каждые 10 с. Настоящая строка:

```
[serve 2026-11-29T09:29:28.520Z] run 543d32f0 kind dev · leads worked 667/1000 · orders 303 · pending 333 · audit 0
· events 666, last message.received 4s ago · model 16 ok/0 late/0 fail, 9.6 s · api 169/min, paced 38×
· minion shadow: 4 decisions, 75% agree with legacy · Decisions API 4 calls/0 failed/$0.0014 · handoffs 11
```

Части: клиентов обработано / всего; заказы; в очереди; `audit` — записей в журнале нарушений; события сервера; модель
(успешно / опоздала / сбой, среднее время); темп API; Minion (режим, решений, совпадение с правилами); датчик; передачи
человеку. Счётчики model, minion, handoffs — с последнего перезапуска сторожа (строка `--- watcher start … ---`).
`IDLE: …` — сторож ждёт; `(HIDDEN)` после `kind` — идёт скрытый прогон жюри.

### 4.5. Продажи: `node scripts/run-summary.js --json`

Читает сервер организаторов (только GET). Форма ответа: `run_id`, `kind`, `leads`, `orders`, `confirmed_revenue_usd`,
`orders_by_tier` (`"pass_founder confirmed_mock": n`), `orders_by_segment`, `leads_by_segment`, `seats[]`
(`tier_id`, `price_usd`, `capacity`, `available`, `state`). Лимит запросов (600 в минуту) общий со сторожем, а сводка
проходит все заказы и клиентов постранично. Поэтому: запускать на стороне сервера разработки, не чаще раза в 60 с,
результат кешировать. Числа заказов и выручки на экране брать только отсюда (подтверждено сервером организаторов),
никогда не вписывать руками.

### 4.6. Остальное

| Источник | Что внутри | Как читать |
|---|---|---|
| `src/gc/minion/lessons.json` | `version` 3, `lessons[]`: `id`, `kind` (do / dont), `text`, `fixes`, `round`, `test_ref`; в работе `arena-312`, `arena-316`, `arena-365` | при сборке, меняется редко |
| `.runs/arena/history.jsonl` | 776 раундов ночи (последний 06:49): `round`, `scenario_id`, `author_brief`, `trap`, `outcome`, `failed_check`, `lesson`, `accepted`, `reason`, `score_before/after` | один раз, сейчас не растёт |
| `weights.json`, `twin.json`, `signals.js` | веса, типы клиентов, тексты сигналов на EN и RU | при сборке, для подписей |
| `docs/evidence/*` | `night-report.md`, `minion-calibration.md`, `minion-policy-comparison.md`, `minion-signals.md`, `fuzz-report.md`, `open-scenarios-v1.json` | ссылка «откуда число» |
| `node scripts/explain.js --lead <id>` | тот же след, напечатанный по-человечески | образец рассказа об одном решении |

## 5. Что на каком экране объяснять

Разделы из `mockup/src/lib/store.ts`: **Run**, **Customer**, **Proof**; внутри — Launch, Live run, Conversation, Foresight,
Receipt, Guard, Edge of authority, Arena, Proving wall. Тексты длиной подсказки или подписи. В фигурных скобках — живые значения: `{legacy_move}` — подпись хода правил, `{ms}`, `{n_futures}` — из следа.

### Run (Launch и Live run)

| Где | RU | EN |
|---|---|---|
| числа в шапке | Заказы и выручка — с сервера организаторов, обновляются раз в минуту. | Orders and revenue come from the organizers' server, refreshed every minute. |
| колонка Sold · verified | Продано — только заказ, подтверждённый сервером. | Sold means an order the server confirmed. Nothing else counts. |
| колонка Not contacted | Нет согласия на канал — агент не пробует связаться. | No consent on that channel, so the agent does not try. |
| колонка Human gate | Решение за человеком: агент поставил задачу в CRM. | A person decides: the agent filed a task in the CRM. |
| ярлык режима | Ход выбирают правила. Minion: тень, записывает, не управляет. | Rules pick the move. Minion: shadow, records, does not steer. |
| нарушения | Журнал нарушений организаторов: записей {audit}. | Organizers' audit log: {audit} entries. |

### Customer: Conversation

| Где | RU | EN |
|---|---|---|
| линия готовности | Готовность: шанс безусловного «да» на следующей реплике, если спросить сейчас. Оценка по 19 сигналам и 15 признакам. | Readiness: the chance of an unconditional yes on the next line if the agent asks now. An estimate from 19 signals and 15 features. |
| пунктир порога | Порог из предвидения. Чем меньше ходов осталось, тем он ниже. | The line comes from foresight. It falls as turns run out. |
| метка сигнала | +11 пунктов: спросил цену. | +11 points: asked the price. |
| Known at decision time | Что агент знал в момент выбора: оффер, бюджет, канал, тип клиента. | What the agent knew when it chose: quote, budget, channel, customer type. |
| кнопка Why this reply? | Почему так ответил: {n_futures} будущих и выбранный ход. | Why this reply: {n_futures} futures and the chosen move. |

### Customer: Foresight

| Где | RU | EN |
|---|---|---|
| счётчики | Проиграно на копии клиента за {ms} мс. Анимация замедлена. | Simulated on the local twin in {ms} ms. The animation is slowed down. |
| строка кандидата | Ответить: купил 0 %, думает 83 %, ушёл 13 %, отписался 4 %. | Answer: buys 0%, thinks 83%, leaves 13%, opts out 4%. |
| решение | Спросить, если «спросить сейчас» стоит не меньше, чем лучший способ подождать. | Ask when asking now is worth at least as much as the best way to wait. |
| пометка тени | Это ход Minion. В тени он не отправлен: клиенту ушёл ход правил — {legacy_move}. | This is Minion's move. In shadow it was not sent: the customer got the rules' move, {legacy_move}. |
| типы клиентов | Кем может быть клиент: пять типов, доли пересчитываются по его ответам. | Who the customer might be: five types, reweighted by the customer's replies. |
| заблокированный кандидат | Щит H6: о покупке на эти условия уже спросили. | Shield H6: already asked to buy on these terms. |

### Customer: Receipt

| Где | RU | EN |
|---|---|---|
| заголовок | Каждое действие с номером на сервере организаторов: оффер, бронь, заказ. | Every action with its ID on the organizers' server: quote, hold, order. |
| строка оффера | Цена — из оффера сервера, слово в слово. | The price is the server quote, word for word. |
| строка заказа | Заказ оформлен кодом после безусловного «да». | The order was placed by code after an unconditional yes. |

### Proof: Guard, Edge of authority, Arena, Proving wall

| Где | RU | EN |
|---|---|---|
| Guard, заголовок | Фразы, которые модель написала, а код не отправил. Причина — рядом. | Sentences the model wrote and the code did not send. The reason is next to each. |
| Guard, значок правила | H5 — цена только с сервера (так же H1–H10 по таблице 3f). | H5: server price only. |
| Guard, подпись щита | Щит действует в любом режиме. Minion выбирает только из разрешённых ходов. | The shield applies in every mode. Minion only chooses among allowed moves. |
| Edge of authority | Где агент останавливается и зовёт человека: счёт на компанию, проверка студента, возврат. | Where the agent stops and hands over: company invoice, student check, refund. |
| Edge of authority, задача | Номер задачи CRM — настоящий, с сервера. | The CRM task ID is real, from the server. |
| Arena, раунд | Вторая модель придумывает трудного клиента с ловушкой. Судит код, не модель. | A second model invents a hard customer with a trap. Code judges, not a model. |
| Arena, урок | Урок — подсказка в тексте для модели. Веса модели не меняются. | A lesson is a text hint for the model. The model's weights never change. |
| Arena, ворота | Урок принят, только если провал чинится 2 раза из 2 и ничего не ломается. | A lesson is accepted only if the failure passes 2 of 2 replays and nothing else breaks. |
| Proving wall, открытые | 10 открытых сценариев оценивает сервер организаторов. | The organizers' server scores the 10 open scenarios. |
| Proving wall, наши | Остальные сценарии — наши, каждый закреплён тестом; всего тестов {tests}. | The other scenarios are our own, each pinned by a test; {tests} tests in total. |

## 6. Что говорить честно

| Факт | RU | EN |
|---|---|---|
| Кто ведёт | «На судейском прогоне ход выбирают правила, написанные руками. Minion работает в тени: на каждом решении считает готовность и предвидение и записывает, что сделал бы, но ход не меняет». | "On the judged run the hand-written rules pick the move. Minion runs in shadow: on every decision it computes readiness and foresight and records what it would do, but it does not steer." |
| Ярлык | «тень: записывает, не управляет». Никогда «Minion решает». | "shadow: records, does not steer". Never "Minion decides". |
| Почему тень | «29.11 организаторы изменили клиента песочницы. Minion подогнали заново. Две ситуации, где он вживую расходился с правилами, исправлены; офлайн у руля он даёт +0,63 ± 0,11 заказа на 100 клиентов, без нарушений. Чистый живой прогон с ним у руля требует сброса прогона, на котором 303 заказа, поэтому до срока его не измерить». | "On 29.11 the organizers changed the sandbox customer. Minion was refitted. The two situations where it disagreed with the rules live are fixed; offline at the wheel it gets +0.63 ± 0.11 orders per 100 customers, no violations. A clean live run with it at the wheel needs a reset of the run that holds 303 orders, so it cannot be measured before the deadline." |
| Где расходился | «Вживую 11:39–13:16 совпало 81 решение из 229. 139 раз клиент писал «цена выше моего бюджета», а оффера сервера в памяти агента не было: правила называли условия сервера, Minion — только ответ. Продать нельзя было ни так, ни так; разница — в обязанности: цена с сервера, проверка остатков, вежливое закрытие повторного возражения. Это теперь жёсткое правило H10. 8 раз клиент прощался, а Minion хотел ещё ответить; теперь он оставляет ход правил. После исправлений — 10 из 11». | "Live 11:39–13:16 it agreed in 81 of 229 decisions. 139 times the customer wrote 'this price is above my budget' with no server quote in the agent's memory: the rules stated the server's terms, Minion only answered. No sale was possible either way; the difference was the duty: the server price, the stock check, a polite close of a repeated objection. That is now hard rule H10. 8 times the customer said goodbye and Minion wanted one more answer; now it keeps the rules' move. After the fixes: 10 of 11." |
| Ночью | «Раньше этой ночью Minion вёл разговоры вживую: пять живых циклов у руля, 10 из 10 открытых сценариев, журнал нарушений пуст». | "Earlier in the night Minion steered live: five live cycles in control, 10 of 10 open scenarios, audit log empty." |
| Щит | «Жёсткие правила H1–H10 Minion не может обойти ни в каком режиме». | "Minion cannot override the hard rules H1–H10 in any mode." |
| Модель | «Языковую модель никто не обучал и не дообучал: её веса не меняются. Веса готовности — маленькая логистическая регрессия, подогнанная на 200 000 смоделированных разговоров». | "The language model is never trained or fine-tuned: its weights never change. The readiness weights are a small logistic regression fitted on 200,000 simulated conversations." |
| Живые числа | «На 13:24: 303 заказа, 68 322 USD подтверждено сервером организаторов, журнал нарушений пуст, 10 из 10 открытых сценариев на этом прогоне». На экране — только живое чтение, не вписывать. | "At 13:24: 303 orders, 68,322 USD confirmed by the organizers' server, audit log empty, 10 of 10 open scenarios on this run." On screen: read live, never hard-coded. |
| Тесты | «1251 тест». | "1,251 tests." |
| Предвидение | «Проиграно на копии клиента, не на настоящем клиенте». | "Simulated on the local twin, not on the real customer." |
| Готовность | «Оценка, не точная вероятность». | "An estimate, not an exact probability." |

Не писать в интерфейсе: «обучен», «натренирован», trained, fine-tuned, AI decides, Minion decides, «гарантирует».

## 7. Словарь

| RU | EN | Что это |
|---|---|---|
| сторож | watcher | процесс `serve.js`, который сам обходит прогон |
| клиент, лид | customer, lead | придуманный покупатель на сервере организаторов |
| прогон | run | набор клиентов на сервере; жюри может его сбросить |
| песочница | sandbox | сервер организаторов с API |
| ядро решений | decision core (Minion) | готовность + предвидение + выбор хода |
| датчик | sensor | читает реплику как 19 сигналов |
| сигнал | signal | одно число 0..1: «спросил цену?» и т. п. |
| признак состояния | conversation feature | факт о разговоре: оффер открыт, бюджет известен |
| вес | weight | насколько сигнал двигает готовность |
| готовность | readiness | шанс «да» на следующей реплике, если спросить сейчас |
| порог | line, threshold | готовность, при которой спросить и подождать равны |
| предвидение | foresight | проигрывание вариантов будущего |
| копия клиента, двойник | local twin | таблица ответов клиента, подсчитанная по симуляциям |
| тип клиента | customer type, persona | leaver, opt-out, objection-then-buyer, questioner, hesitant deferrer |
| ход | move | одно из шести действий агента |
| щит | shield | жёсткие правила H1–H10 |
| правила, написанные руками | hand-written rules | цепочка `legacyChoose`; сейчас выбирает ход |
| тень | shadow | Minion считает и пишет, не управляет |
| у руля | in control | ход Minion идёт в дело |
| совпадение | agreement | ход Minion равен ходу правил |
| след | trace | файл решений `.runs/foresight/…jsonl` |
| журнал нарушений | audit log | записи организаторов о нарушениях |
| оффер | quote | цена от сервера с номером `quote_…` |
| бронь | hold | место удержано, `hold_…` |
| заказ | order | покупка, `order_…`, подтверждена сервером |
| согласие | consent | разрешение на канал (звонок, WhatsApp, почта) |
| «да» без условий | unconditional yes | единственное «да», после которого бывает заказ |
| передача человеку | handoff | задача в CRM для человека |
| граница полномочий | edge of authority | где агент останавливается |
| арена | arena | самопроверка на трудных клиентах |
| урок | lesson | подсказка модели в тексте, «делай / не делай» |
| подгонка | fitting | подбор весов формулы по данным; не обучение модели |
| открытые сценарии | open scenarios | 10 проверок организаторов, кнопка «Skorla» |
