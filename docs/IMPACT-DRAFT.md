# Черновик: Real-World Impact (критерий 5, 10 баллов)

Версия 29.11, 13:20, Фёдор + Claude. Блок A вставить в README после раздела `## Results`; блок B — в питч, в часть
про потенциал; блок C — проверка экрана менеджера. **⟳** = число, которое берётся на Mac Селима перед сдачей (16:00).
Сверка остальных критериев жюри — [JURY-CRITERIA.md](JURY-CRITERIA.md).

Цифры «на 12:25» взяты из [COMPLIANCE.md](COMPLIANCE.md): это живое чтение сервера организаторов. Прогон идёт дальше,
поэтому перед сдачей их обновить: `node scripts/run-summary.js` (заказы, выручка, места) и команда ниже.

## Что попросить у Селима

Выполнить в корне репозитория на его Mac. Команда только читает два файла журнала и ни к какому серверу не обращается.
Подставить `<run_id>` прогона на 1000 клиентов (`ls .runs/serve/*.log.jsonl`).

```bash
node -e '
const fs=require("fs"),[log,ho]=process.argv.slice(1),rd=f=>{try{return fs.readFileSync(f,"utf8").split("\n").filter(Boolean).map(s=>{try{return JSON.parse(s)}catch{return{}}})}catch{return[]}};
const ok=d=>d.status>=200&&d.status<300,reached=new Set(),ch={},quotes=new Set(),offered=new Set();let calls=0;
for(const d of rd(log)){if(d.action==="simulation_started"&&ok(d)){calls++;reached.add(d.lead)}
 if(d.action==="message_sent"&&ok(d)){ch[d.channel]=(ch[d.channel]||0)+1;reached.add(d.lead)}
 if(d.action==="agent.quote"&&d.detail){quotes.add(d.detail.quote_id);offered.add(d.lead)}}
const h=rd(ho||""),kinds={};for(const l of h)kinds[l.kind]=(kinds[l.kind]||0)+1;
console.log(JSON.stringify({calls,messages:ch,leads_reached:reached.size,offers:quotes.size,leads_with_offer:offered.size,handoffs:h.length,handoffs_by_kind:kinds,manager_hours_at_15_min:Math.round(reached.size*15/60)},null,1))' .runs/serve/<run_id>.log.jsonl .runs/foresight/handoffs-<run_id>.jsonl
```

Плюс 3–5 строк из `.runs/foresight/handoffs-<run_id>.jsonl` для таблицы реальных случаев. Лучше по одной на тип:
`human_request`, `eligibility_review`, `invoice`, `refund_or_cancel`, `callback`.

Команда проверена на локальном прогоне двойника у Фёдора: её счётчики совпали с подсчётом по журналу.
Звонки, сообщения и заказы в таблице берём с сервера (`run-summary.js`, `COMPLIANCE.md`). Из команды берём только
охват, офферы, передачи и часы.

---

## Блок A. В README, после `## Results`

```markdown
## Impact

What this agent would do for a small team selling a real event: one run measured on the organizers' server,
1,000 simulated customers, opened on 29.11 at 10:28. Numbers by 12:25; final numbers at 16:00: ⟳.

| What | Number |
|---|---|
| Customers reached | ⟳ of 1,000 |
| Calls (AI-to-AI, `/simulations`) | 667 |
| WhatsApp messages | 571 |
| E-mails | 253 |
| Offers (server quotes) | ⟳ |
| Orders confirmed by the server | 303 · 68,322.40 USD, no customer with two orders |
| Student and Investor orders approved by the organizer, not by the agent | 105 |
| Handoffs to a person | ⟳ |
| Customers who opted out of all contact | 13, no message after the refusal |
| Entries in the violations log (`GET /runs/{id}/audit`) | 0 |
| Manager time saved | ⟳ hours, see the assumption below |

**Time saved is an estimate, not a measurement.** We assume 15 minutes of a sales manager's work per customer
reached: the first call or message, the quote, the follow-up and the CRM note. We count only customers the agent
actually reached: ⟳ × 15 min = ⟳ hours. Reaching all 1,000 would be 250 hours.

## Handoffs to a person

The agent works alone inside hard rules. Six kinds of decision go to a person instead of being improvised. Each one
is a line in `.runs/foresight/handoffs-<run_id>.jsonl` with the customer's words, what the agent did and the CRM
activity it left for the team. The "Edge of authority" screen of the mockup reads the same file live.

| Kind | What the agent does |
|---|---|
| `human_request` | Says plainly that it is an AI assistant and passes the request to the organizer team in the CRM |
| `eligibility_review` | Files a Student or Investor eligibility request; the organizer approves, not the agent |
| `invoice` | Records a company-invoice request; promises no invoice or VAT terms |
| `refund_or_cancel` | Asks the customer to confirm before cancelling; never promises a refund amount |
| `callback` | Ends the call without pushing and books a callback as a CRM follow-up task |
| `out_of_authority` | Does not sell a ticket for another person; the other attendee registers in their own name |

Real cases from the 1,000-customer run:

| Customer said | Kind | What the agent did | CRM activity |
|---|---|---|---|
| ⟳ | ⟳ | ⟳ | ⟳ |
| ⟳ | ⟳ | ⟳ | ⟳ |
| ⟳ | ⟳ | ⟳ | ⟳ |

## Path to production

What carries over unchanged: consent is read from the system of record before every message and the agent fails
closed; prices come only from server quotes; an order needs an explicit, unconditional yes; every decision is logged
and can be explained. What the sandbox stands in for, and what a live deployment needs instead:

1. **Consent per channel from the CRM.** Today it comes from `permissions` in `GET /runs/{id}/state`. Live, it comes
   from the CRM's per-channel do-not-disturb flags, and in Türkiye also from İYS, where consent for commercial calls,
   SMS and e-mail must be registered.
2. **Personal data.** KVKK for customers in Türkiye and GDPR for Europe: an information notice, a lawful basis for
   each purpose, erasure on request, and a retention limit on conversation logs, which hold the customer's words.
3. **Calls to the US.** Under the TCPA, AI-voice calls need prior express written consent: the FCC ruled in 2024 that
   AI-generated voices count as "artificial". Calls are allowed only from 8:00 to 21:00 in the customer's time zone,
   and numbers must be checked against the national Do-Not-Call list. The sandbox does not score call hours
   (`contact_hours_evaluation: Not in scope`), so a contact-hours gate per time zone is the first code to add.
   E-mail follows CAN-SPAM: a working unsubscribe link, a postal address and an honest subject line.
4. **WhatsApp Business.** The customer opts in before the first message. Outside the 24-hour service window only
   pre-approved templates may be sent, so the recap after a call becomes a template with the quoted tier, price and
   expiry date.
5. **A person confirms disputed cases.** The six handoff kinds above become the team's queue. Eligibility,
   refunds, invoices and anything outside the agent's authority stay with a human.
6. **AI disclosure.** The agent never claims to be human and says it is an AI when asked. Live, it says so in the
   first line of every call, as the EU AI Act transparency duty (Art. 50) requires.

**CRM.** The organizers already run their sales on GoHighLevel. The agent's CRM layer is a handful of calls: read
the lead and its consent, move the deal stage, write the call summary, create a follow-up task, read the timeline.
Going live means pointing that layer at GoHighLevel contacts, opportunities, notes and tasks instead of the sandbox
CRM, and sending WhatsApp, SMS and e-mail through GoHighLevel. Orders go to the organizer's ticketing system with a
payment link; the agent never asks for card data.
```

---

## Блок B. Фраза о себе в питче

В часть питча про потенциал. В сценарии Фёдора (`PITCH_SCRIPT.md`) это замена строки с ⟳ в акте 5 («Next, we plug it
into a real funnel we already run…»):

> This is our own pain: we sell admissions for CulinaryDiploma and FlightDiploma over WhatsApp, by hand,
> ⟳ conversations a month. We touched no real person this weekend; that funnel is the next step.

Если числа нет, убрать «⟳ conversations a month». Фраза работает и без него, но с ним сильнее.

---

## Блок C. Экран менеджера: проверено по `main`

Макет есть: папка `mockup/`, с 29.11 его ведёт Макс, запуск описан в `mockup/HANDOFF.md`.

| Что просит пункт 4 | Где в макете | Есть? |
|---|---|---|
| Воронка | Live run (`src/screens/Run.tsx`): четыре колонки — Sold · verified, думает, у человека, не тронут | да |
| Выручка | там же: Confirmed USD и Awaiting approval USD | да |
| Очередь передач | Edge of authority (`src/screens/Handoff.tsx`), состояние `live` читает `handoffs-<run_id>.jsonl` | да |
| Проданные места по тарифам | тариф виден у каждого клиента, но сводки «продано / вместимость» по четырём тарифам нет | нет |

Сводку по тарифам проще показать строкой из `run-summary.js` или на слайде, чем дописывать экран за 3 часа.

Строка для питча на S7 или S9:

> This is the manager's view: the funnel, confirmed revenue, and the queue of everything the agent handed to a person.
