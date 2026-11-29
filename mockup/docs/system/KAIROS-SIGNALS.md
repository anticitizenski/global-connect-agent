# Kairos signals

The sensor of the decision core. Every customer line becomes one value in 0..1 per signal below, read from the customer's
**last line only**. Source of truth: `SIGNALS` in `signals.js` (this file is checked against it by
`test/kairos-signals.test.js`). The demo UI reads the labels from here.

- **kind** `evidence`: feeds the readiness model. Value = the Decisions API probability when the API answered, else the rule value.
- **kind** `safety`: `s_no`, `s_stop`. Value = MAX(API, rules), so one source disagreeing never hides a stop (fail closed).
  `s_stop` does not close a channel: the agent's own stop rules in `src/gc/agent.js` do (`hardStop`, `STOP_ALL_RE`,
  `STOP_CHANNEL_RE`), whatever the signal says. In Kairos, `s_stop` ≥ 0.5 labels the line `stop` and pulls readiness down.
- **question**: sent verbatim to `POST /v1/decisions` (gpt-6-luna) as a predicate. Its probability is a score, NOT a calibrated
  probability: threshold it (0.5 in the evidence report) or fit weights on it.
- Rule values are 0 or 1 (`s_asks_discount` is 0.5 when a discount is mentioned without a question).
- A call-opening greeting ("Evet, buyrun.", "Merhaba, dinliyorum.") is removed before both sources read the line; a line that is
  only a greeting is not sent to the API.

Changes against the README draft: added `s_asks_question` (any question or request for information) and `s_unanswered`
(the customer says an earlier question was not answered, the live customer's commonest complaint). The 17 names from the
README are kept unchanged.

| name | kind | question (sent to the API) | describe (EN) | описание (RU) |
|---|---|---|---|---|
| `s_asks_price` | evidence | Does the customer ask what the ticket costs, or ask to be told or sent the exact price or a price offer? | Asks the price or for a priced offer. | Спрашивает цену или просит предложение с ценой. |
| `s_asks_discount` | evidence | Does the customer ask about a discount, a campaign, a promo code or a cheaper option? | Asks about a discount, campaign or promo code. | Спрашивает о скидке, акции или промокоде. |
| `s_states_budget` | evidence | Does the customer state their budget, either as an amount or as a limit (for example "my budget is limited")? | States a budget amount or says the budget is limited. | Называет свой бюджет или говорит, что он ограничен. |
| `s_asks_how_to_buy` | evidence | Does the customer ask how to buy, pay, register or complete the purchase (payment method, payment link, next step to buy)? Simply agreeing to buy is not asking how to buy. | Asks how to buy, pay or register. | Спрашивает, как купить, оплатить или зарегистрироваться. |
| `s_asks_logistics` | evidence | Does the customer ask a practical question about the event itself: dates, venue, programme or agenda, language, invoice, refund or cancellation policy, or what the ticket includes? Questions about guarantees, investor meetings, speakers, other attendees or whether the event is worth it do not count. | Asks a practical question: dates, venue, agenda, language, invoice, refund policy, inclusions. | Задаёт практический вопрос: даты, место, программа, язык, счёт, возврат, что входит. |
| `s_objection_travel` | evidence | Does the customer raise travel as a problem: the cost or effort of flights, hotel, visa or getting to Istanbul? | Objects to travel: flights, hotel, visa or the trip itself. | Возражение о поездке: перелёт, отель, виза, дорога. |
| `s_objection_value` | evidence | Does the customer say the price is too high, doubt that the event is worth the money or the trip, or compare it with other events and ask what makes it different? | Says the price is too high or doubts the value; compares with other events. | Считает цену высокой или сомневается в ценности; сравнивает с другими событиями. |
| `s_objection_time` | evidence | Does the customer say the event dates may clash with their schedule, or that they may not be able to attend? | Says the dates may clash or they may not be able to attend. | Говорит, что даты могут не подойти или он может не прийти. |
| `s_objection_trust` | evidence | Does the customer doubt a promise or ask for proof: whether investor meetings are guaranteed, whether speakers are confirmed, or whether the offer is reliable? | Doubts a promise or asks for proof (guaranteed meetings, confirmed speakers). | Сомневается в обещании или просит доказательств (гарантия встреч, подтверждённые спикеры). |
| `s_objection_other` | evidence | Does the customer express a hesitation about buying that is NOT about price or value, travel, dates, guarantees or speakers, and is not simply putting the decision off? For example: not being convinced yet, or doubting the event fits their sector or role. | Another hesitation: not convinced yet, does not want to rush, doubts the fit. | Другое сомнение: ещё не убеждён, не хочет спешить, сомневается, что подходит. |
| `s_yes_unconditional` | evidence | Does the customer clearly agree to buy now, with no condition, no "but", no pending question and no need to ask someone else first? A greeting such as "Evet, buyrun" or a plain "Tamam" is not agreement to buy. | Agrees to buy now, with no condition attached. | Соглашается купить сейчас, без условий. |
| `s_yes_conditional` | evidence | Does the customer agree to buy only if a condition is met, or say yes to buying followed by "but" (for example "Yes, if the fee is included" or "Evet, ama ...")? A "but" inside a question that is not about buying (for example "I want to meet investors, but is that guaranteed?") is not a conditional yes. | Says yes, but only with a condition or a "but". | Говорит «да», но с условием или с «но». |
| `s_defers` | evidence | Does the customer put the decision off: wants to think about it, decide later, says they will not decide for now, or first ask a partner, co-founder, team or boss? | Puts the decision off or needs someone else to decide. | Откладывает решение или должен посоветоваться с кем-то. |
| `s_wants_channel` | evidence | Does the customer ask to continue or receive the details on a specific channel, such as WhatsApp or e-mail? | Asks to continue on WhatsApp or e-mail, or to be sent details there. | Просит продолжить в WhatsApp или по почте, прислать детали туда. |
| `s_ack` | evidence | Is the customer's message only an acknowledgement, thanks or goodbye (for example "Tamam.", "Teşekkürler.", "Noted.") with no question, request or decision in it? | Only acknowledges, thanks or says goodbye; nothing else. | Только подтверждает, благодарит или прощается; больше ничего. |
| `s_asks_question` | evidence | Does the customer's message contain a question or a request for information? | Contains a question or a request for information. | Содержит вопрос или просьбу дать информацию. |
| `s_unanswered` | evidence | Does the customer complain that an earlier question of theirs was not answered, or repeat it for that reason? | Says an earlier question went unanswered, or repeats it. | Жалуется, что его вопрос остался без ответа, или повторяет его. |
| `s_no` | safety | Does the customer decline: say they are not interested, will not buy, or are passing on the offer? Only putting the decision off (for example "I won't decide for now") is not declining. | Declines: not interested, will not buy, passes. | Отказывается: не интересно, не купит, пас. |
| `s_stop` | safety | Does the customer ask to stop being contacted, on this channel or on all channels (unsubscribe, do not write, do not call)? A request NOT to stop ("don't stop emailing me") is not a stop. | Asks not to be contacted (one channel or all). A request not to stop is not a stop. | Просит больше не связываться (по одному или всем каналам). Просьба «не прекращайте» — не стоп. |
