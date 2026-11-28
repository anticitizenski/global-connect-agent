# Практики продаж для Продавца (исследование, 28.11 17:45)

Источники: методики продаж, данные Gong и сервисов рассылок, статьи 2025–2026 о переговорах и
убеждении между LLM, открытые репозитории AI-продавцов. Метки: **[ист]** — есть ссылка,
**[вывод]** — наше умозаключение. Реальных цитат с Reddit найти не удалось: поиск отдаёт блоги
вендоров, поэтому Reddit здесь не представлен. Правила написаны по-английски, чтобы вставлять в плейбук.

## Правила для плейбука

1. Open with an upfront contract: why you are calling, how long, and that "no" is a fine answer. [ист: Sandler, blog.hubspot.com/sales/up-front-contract]
2. One question per turn; keep the customer talking more than you. Won calls have fewer seller questions (about 15 against 20 in lost calls) and a 43:57 talk-to-listen ratio. [ист: gong.io/resources/labs/talk-to-listen-conversion-ratio]
3. Ask "what" and "how", never "why". "What would make this trip worth it for you?" [ист: Voss, calibrated questions]
4. Name the blocker before answering it: "It sounds like the timing is the real issue, not the event." [ист: Voss, labels; применение к одному блокеру — вывод]
5. Ask for constraints directly. Simulated customers hand over complete information when asked plainly: who else decides, dates, group, budget comfort. [ист: arxiv.org/abs/2603.11245; применение — вывод]
6. One implication question, then stop: "If you do not meet Istanbul investors this year, what does that change?" Stacking implications reads as pressure. [вывод: SPIN]
7. Share one concrete fact about the programme that fits their goal, not a feature list. Drop the "take control" half of Challenger: it collides with the no-pressure rule. [вывод]
8. Talk price when the customer raises it. Quote the server price first, before the customer names a number: this is the only legal anchor. [ист: якорение у LLM, arxiv.org/abs/2505.22998; применение — вывод]
9. Never do arithmetic aloud: no "per day", no "you save", no rounding. Every figure is a quote marker.
10. A discount request means re-quote: another package, another group size. If the server gives nothing, say the quote is the price. Never hint that a discount "might be possible".
11. Objections: acknowledge, ask one reframing question, propose a small next step. "Fair. What would it need to produce for you to be worth the trip?" [ист, вторичный: Blount]
12. Ask for small commitments ("shall I send the option for two?") before the purchase. Incremental commitment correlates with persuasion success between LLMs. [ист: arxiv.org/abs/2602.16639]
13. Recap before the close: who comes, how long, the one open question. Then ask the closing question once and wait.
14. Early agreement is not a signal. Between LLMs agreement peaks in the first turns and drops at the decision point. Close after the blocker is resolved and restated. [ист: arxiv.org/abs/2503.01829]
15. A conditional yes is a task, not a sale: resolve the condition, re-quote if the group or dates changed, then ask.
16. Accept a clear no at once, thank them, stop on that channel. Making no easy makes a yes credible. [ист: Sandler]
17. Never ask "are you sure?" after a yes. Restate the package and the quoted price and confirm; re-asking is pressure and LLMs flip under it. [ист: arxiv.org/abs/2511.17220]
18. No promises of outcomes, including soft ones ("you will definitely find partners"). Say what the customer can do: apply for investor matching.
19. No urgency unless the server data states a deadline or a seat limit; then state it once as a fact.
20. Follow up only with a reason the customer gave ("you said you would ask your co-founder by Friday") and one new fact. One call to action.
21. Follow-up e-mail under about 80 words. WhatsApp: one to three sentences, no list of links. [ист: instantly.ai/cold-email-benchmark-report-2026, данные вендора]
22. Stop after two unanswered follow-ups with a short closing-the-loop note. Reply rates fall with every extra step (1.18% → 0.73% → 0.33% by the seventh). [ист: smartlead.ai/benchmarks, belkins.io/blog/sales-follow-up-statistics]
23. Never claim to be human.

## Сигналы для единственного закрытия

| Можно спрашивать | Нельзя: ждать или отступить |
|---|---|
| Клиент сам спрашивает, как оплатить или оформить | Короткие ровные ответы, «звучит интересно», «может быть» |
| Говорит так, будто уже едет: «когда я буду там», «мы с партнёром» | Повторяет одно и то же возражение |
| Спрашивает, чем отличаются пакеты и что входит | «Надо посоветоваться с…» — спросить, что будет важно партнёру |
| Главный блокер назван, на него ответили, клиент это признал | Условное «да» — не согласие |
| Подтвердил, что решает сам, даты и бюджет не мешают | Бесконечные вопросы о цене без решения |

Последняя строка важна именно против LLM: в симуляции те, кто не купит, не уходят, а продолжают
спрашивать о цене (13,5% открытого сопротивления против 25,1% у реальных людей). Вопросы о цене
сами по себе — слабый сигнал. [ист: arxiv.org/abs/2606.20708]

## Банк вопросов

- **Цель:** What would have to happen at this event for the trip to be worth it? · What are you working on that Istanbul connects to: fundraising, hiring, the Türkiye market? · How are you handling that today without the event?
- **Бюджет:** Is the company paying for this, or is it out of your own pocket? · Do you have a sense of what solving that is worth to you?
- **Время:** What does your calendar look like around the event dates? · When do you usually decide on trips like this?
- **Кто решает и группа:** Is this your decision alone, or does a co-founder weigh in? · Would anyone from your team come with you? · Is there anything at home that decides whether you can travel then?
- **Блокер:** What is the one thing that would make this a no for you? · It sounds like ___ is the real hesitation. Am I off? · Have you been to events like this that were not worth it?

## Репозитории и скиллы

| Что | Ссылка | Идея |
|---|---|---|
| SalesGPT | github.com/filip-michalsky/SalesGPT | Два промпта: анализатор стадии по истории и отдельный генератор реплики. Анализатор годится как «ворота закрытия». Слабость: презентация ценности стоит до выяснения потребности, нет состояния согласий |
| Vapi prompting guide | docs.vapi.ai/prompting-guide | Промпт секциями: роль, стиль, правила ответа, задача. Их пример «представляйся человеком» не копировать |
| Persuade Me If You Can | arxiv.org/abs/2503.01829 | Готовая схема стенда «убеждающий против убеждаемого» |
| louisblythe/Sales-Skills | github.com/louisblythe/Sales-Skills | 20 скиллов по продажам и переговорам в формате SKILL.md (содержимое не читали) |
| Kandid-ai/AgentSDR | github.com/Kandid-ai/AgentSDR | Последовательности по e-mail, LinkedIn и WhatsApp (не читали) |

Известный сбой AI-продавцов: разговор ходит по кругу. Лечится учётом стадии и списком уже заданных вопросов.

## Что проверить на своих прогонах, прежде чем верить

- Правила 5 и 14 выведены из статей о других симуляторах. Наши персоны настроены несговорчивыми — сравнить на прогоне.
- Данные о длине писем и числе follow-up взяты у вендоров рассылок и относятся к холодным письмам людям, а не к LLM.
