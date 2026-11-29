# Питч: что говорим жюри

Обновлено: вс 29.11.2026, 12:30; числа прогона на 1000 клиентов — срез на 13:54 (14:15, README, раздел
[Impact](../README.md#impact)). Числа сверены с файлами в [evidence/](evidence/); числа в части 2 — тот же срез
на 13:54; если на сцене на экране будет другой прогон, обновить их из свежего замера: `node scripts/run-summary.js`.

Язык сцены — английский, как в сценарии макета. По правилам из панели организаторов
([case/03_CHALLENGE_PAGE.md](case/03_CHALLENGE_PAGE.md)) на сцене нужно **живое демо на 3–4 минуты на настоящих
вызовах API**; видео или один интерфейс не засчитывают. Поэтому текст ниже говорится поверх живого прогона
(порядок действий — [DEMO.md](DEMO.md)). Наши треки: **A · Intelligent Sales Decisioning** и
**D · Evaluation-Driven Agent Improvement**; их надо назвать вслух.

## Одна мысль, которую жюри должно унести

> Организаторы сказали: «спросите о покупке один раз, когда уверены больше всего». Мы построили не разговорчивого
> бота, а **решение «когда»** — и измерили, сколько оно стоит. Слова пишет модель, решает код, и каждое решение
> можно показать.

## Ядро, 2,5 минуты (по-английски, как говорить)

**1. Задача (15 с).**
"Every team here has a model that can talk. The hard part is not talking. It is one decision: you get one purchase question per
set of terms. Ask too early, the answer is no. Wait too long, the customer is gone. We built that decision, and we can
show you every time it was made."

**2. Что реально работает (25 с) — живой прогон на экране.**
"This is a real run on the organizers' sandbox, not a recording. One agent, 1,000 synthetic customers, three
channels: call, WhatsApp, e-mail. By 13:54, 304 orders, each confirmed by the organizers' server. 10 of the 10 open
scenarios pass, zero entries in the violations log. 'Sold' on this screen means the server returned an order, nothing less."

**3. Один клиент, подробно (45 с) — экран Foresight.**
"Now one customer, slowly. She says the price feels high. Before the agent answers, three things happen.
First, a sensor reads her line into 19 signals: asks the price, objects, defers, says stop.
Second, those signals become one number, readiness: how likely is a yes if we ask right now.
Third, the decision core plays about 300 short futures against a local copy of the sandbox customer, shared between
the moves it is allowed to make. That takes 8 milliseconds; here it is slowed down so you can see it.
It would ask only when asking now is worth more than the best way of waiting. Here it restates the offer, and she buys.
In the other branch, closing with 'I will send you the details', the same customer walks away."

**4. Почему этому можно доверять (30 с) — экраны Guard и Edge of authority.**
"The model proposes a move and writes the sentence; code decides which moves are allowed, the price, consent and
the order, and checks every sentence before it is sent. No invented price: prices
come only from the server's quote. No guarantee, no 'flights included', no request for card data. An order is placed
only after the server has recorded the customer's yes, and exactly once. After 'stop' the channel is closed, also
after a restart. What the agent may not decide, an eligibility question, an invoice, 'give me a person', becomes a
task in the organizers' CRM."

**5. Как оно улучшается (25 с) — экран Arena.**
"All night a second model invented hard customers and our agent played them: about 770 rounds. Each failure was
replayed; more than twenty were real faults in our code, and each is now a test. The pass rate went from 77 percent
in the evening to 85 after the first round of fixes and 94 after the second, against the same adversary. 1,270
tests in the repository, all offline, in under a minute."

**6. Честная цифра (20 с) — последняя фраза.**
"And one thing most teams will not tell you. We ran a randomised experiment, 200,000 conversations, half of the
moves chosen by a coin. In this sandbox the customer decides the outcome, not the timing of the ask: who the
customer is and how they go off-script explains 58 percent of the outcome, the move 0.2 percent. So our decision core had to earn its place: held-out
simulations, one failure turned into a hard rule, then live runs both ways on the same customers, and overnight it
steered. This morning the organizers changed the customer. We refitted the core; live, in shadow, it split from our rules in two situations,
and we fixed the core, not a switch: one became a hard rule, the other a fix in the core. Offline it now beats the
rules. A clean live run with it at the wheel would have meant wiping a run with 304 orders, so on the judged run the
rules decide, the core runs in shadow, and every decision is on record. We ship what we measured."

## Вставки, если времени больше

- **Смена API за ночь до сдачи (20 с).** "Yesterday evening the organizers changed the API: consents moved to another
  endpoint. Our watcher compares the shape of every endpoint with a saved fingerprint; we saw it, went from 3 of 10
  back to 10 of 10 in a few hours, and the rule became: no consent data, no contact."
- **Клиент изменился в четыре утра (20 с).** "At 4 a.m. the sandbox customer started to compare the price with its
  budget. Our orders dropped from 20 to 17 in one run. We saw it in the transcripts, not in the API: the next run
  the agent offered the pass that fits the budget, and says plainly when nothing fits instead of repeating the quote."
- **Модель упала, агент продал (20 с).** "At 2 a.m. one of our own changes made every model call fail for a whole
  run, 164 of 164. The agent still closed 20 orders with its built-in lines, because the process is held by code,
  not by the model. A test now checks every schema we send to a model."
- **Масштаб (25 с).** "This morning the organizers opened a run of 1,000 customers. One process on a laptop worked it
  14 conversations at a time: by 13:54, 304 orders and 68,871 dollars confirmed by their server, zero
  violations, no customer with two orders, two of the four passes sold out. The scale also broke something: our model queue filled up, and for 80 minutes the
  agent sold on its built-in lines. Now a turn cancels the call it stops waiting for. Restarts are safe: every
  action is checked against the server before it is repeated."

## Что каким критерием жюри закрывается (формулировки критериев — со страницы задания)

| Критерий (баллы) | На что смотрит жюри | Чем отвечаем | Где доказательство |
|---|---|---|---|
| Product Functionality (25, считает песочница) | скрытые сценарии: оффер, билет, один заказ, opt-out, follow-up, CRM, остатки, два языка | постоянный сторож отрабатывает любой чистый прогон; открытые сценарии 10 из 10, ноль нарушений | панель → Agent Testing Lab; [evidence/night-report.md](evidence/night-report.md) |
| AI Implementation (20) | решения на данных: цена с сервера, нет гарантий, возражение получает ответ, язык и контекст сохраняются; поведение при неясном ответе | датчик из 19 сигналов, готовность после каждой реплики, предвидение, щит из жёстких правил; при молчащей модели ответы из данных | `node scripts/explain.js`, [ARCHITECTURE.md](ARCHITECTURE.md) |
| Technical Depth (15) | глубина в треке: идемпотентность, восстановление, состояние между каналами, **свой набор оценок и «до / после»** | трек D: 1270 тестов в репозитории (`7e7dc5d`), фаззер на 14 правил, арена, живые замеры «до / после»; перезапуск сторожа посреди прогона без повторных касаний | [evidence/night-report.md](evidence/night-report.md), [evidence/fuzz-report.md](evidence/fuzz-report.md) |
| Technical Feasibility (10) | работает от начала до конца, воспроизводимо, **честные ограничения**, стоимость и задержка | один процесс без зависимостей; ограничения записаны; 0,03 цента за реплику у датчика, ~10 с на ответ | [ONE-PAGER.md](ONE-PAGER.md), [RUNBOOK.md](RUNBOOK.md) |
| Real-World Impact (10) | польза маленькой команде продаж; согласия; передача человеку в правильном месте | граница полномочий: что агент решает сам, что уходит задачей в CRM; каждый заказ с номером на сервере; аудит правил 29.11: каждое правило организаторов сверено с кодом двумя независимыми проверяющими, 8 находок воспроизведены и исправлены с тестами | [COMPLIANCE.md](COMPLIANCE.md), CRM в панели |
| Innovation (8) | свой подход к решению о продаже, не переупакованный чат-бот | «когда спросить» как задача с явной формулой; ядро проходит измеренные ворота: ночью управляло, после смены клиента живой замер в тени вернул руль правилам | [ARCHITECTURE.md](ARCHITECTURE.md), [evidence/minion-policy-comparison.md](evidence/minion-policy-comparison.md) |
| Scalability (7) | много лидов и событий: дедупликация, очередь, 429 / Retry-After, обобщение на 1000 персон | события отвечаются один раз, также после перезапуска; 14 разговоров одновременно; правила общие, без условий под сценарий | `test/gc-serve.test.js`, [hidden-scenarios/CATALOGUE.md](hidden-scenarios/CATALOGUE.md) |
| Presentation & Live Demo (5) | 3–4 минуты вживую на настоящем API | сброс прогона на сцене, сторож продаёт заново, решения видны по ходам | [DEMO.md](DEMO.md) |

## Чего не говорим (за это снимут доверие)

- «Модель обучена», «trained», «fine-tuned». Веса модели не меняются. Правильно: «подобранные веса готовности»,
  «уроки и тесты».
- «Minion повышает продажи». На двойнике +0,80 заказа на 100 разговоров; вживую заказов столько же, сколько с
  прежним выбором хода. Честная формулировка: «не хуже нигде, чуть лучше на копии клиента».
- «Готовность — точная вероятность». Она хорошо ранжирует (AUC 0,925), но в середине шкалы самоуверенна: там, где
  она говорит 90–100 %, «да» отвечают 78,8 %.
- «Арена научила агента». Арена нашла ошибки; больше двадцати исправили мы, в коде, с тестами. Текстовых уроков в
  работе три. Не называем число «принятых / отклонённых» уроков: два с половиной часа по ошибке работали две арены
  сразу, и этот счёт ненадёжен.
- «300 сообщений на решение» как реальные сообщения клиенту. Это прогоны на локальной копии клиента, на экране подпись
  «simulated on local twin».

## Если спросят

- **«Зачем новое ядро, если выигрыш так мал?»** Потому что решение «когда спросить» теперь считается по формуле и
  записывается с причиной, а не прячется в ветках кода. Ночью мы включили его только после трёх проверок: отложенные
  прогоны, сбой, превращённый в жёсткое правило, и живые замеры в двух режимах на одних и тех же клиентах. После смены
  клиента 29.11 ядро в тени совпало с правилами в 81 решении из 229. Расхождения — две ситуации: «цена выше моего
  бюджета», когда оффера сервера в памяти нет (139 раз: правила называли условия сервера, ядро только отвечало; продать
  нельзя было ни так, ни так, разница — в обязанности назвать цену с сервера и проверить остатки), и прощание клиента
  (8 раз). Обе исправлены в 13:14 (жёсткое правило H10 и правка ядра), после этого 10 из 11; офлайн +0,63 ± 0,11 заказа
  на 100 клиентов. Живой прогон у руля требует сброса прогона с 304 заказами, поэтому на судействе ход выбирают
  правила, ядро считает в тени. Переключить — одна переменная `GC_DECIDER=control`, без изменения кода.
- **«Чем вы лучше команды с большим числом продаж?»** Продажи в песочнице в основном решает персона клиента, это
  наше измерение. Отличаемся тем, что не нарушаем: заказ только после «да», одно касание после «стоп» — ноль.
- **«Что будет на настоящих людях?»** Копия клиента перестанет быть точной, и предвидение надо будет строить на
  реальных разговорах. Щит, граница полномочий и арена переносятся без изменений.
- **«Сколько стоит?»** Чтение реплики датчиком — 0,0003 USD. Ответ модели — по тарифу модели; ночью работали через
  подписку ChatGPT, платный API за весь хакатон — меньше 14 USD.
