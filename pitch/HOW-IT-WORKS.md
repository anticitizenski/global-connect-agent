# How the agent works — in plain words

Team Muzdolabi · Global Diaspora AI Sales Challenge · 29.11.2026. One page for the jury and for any reviewer.
Details and evidence are linked at the end; every number here has a source.

## 1. What it is

A program that sells tickets for the fictional event "Girişimciler Global Connect 2027" to synthetic customers in
the organizers' sandbox. It calls each customer (an AI-to-AI text call), writes on WhatsApp or e-mail, asks the
organizers' server for the price, books exactly one order after a clear yes, and keeps the CRM record. No real person
and no real data are involved. One process does all of it on its own: `src/gc/serve.js`, started by
`scripts/watch-forever.sh`. It notices a new or reset run by itself and works it from the start.

## 2. One customer, step by step

1. **May we contact them?** Consent for call, WhatsApp and e-mail is read from the server before every contact.
   No consent, no contact — not even an attempt.
2. **Call and listen.** A language model (`gpt-6.2-sol`) writes the sentences. Code checks every sentence before it is
   sent: no invented price, no guarantee, no "travel included", no request for payment data.
3. **Price only from the server.** The agent asks the server for a quote and repeats exactly that quote.
4. **Order only after an unconditional yes.** "Yes, if you send an invoice" is not a yes. After a real yes: one hold,
   one order, never two.
5. **One written summary after the call**, on the channel the customer asked for.
6. **"Stop" closes that channel for good; "no" gets at most a polite goodbye.**
7. **What it may not decide alone** (company invoice, student check, "I want a person") becomes a task for a person in
   the organizers' CRM.

## 3. The smart part: when to ask for the sale

The organizers' advice was "ask for the sale once, when you are most sure". Ask too early and the customer refuses;
wait too long and they leave. Our decision core, **Minion**, turns that into a calculation after every customer line:

| Step | What it does | In plain words |
|---|---|---|
| Sensor | reads the line as 19 named signals | "asks the price", "objects to travel cost", "puts it off", "says stop" |
| Readiness | adds the signals up to one number, 0–100 % | how likely a yes is if we ask right now |
| Foresight | plays about 300 short futures for each allowed move on a model of the customer (6–20 ms) | "if I answer, what happens? if I name the price?" |
| Choice | compares "ask now" with the best way of waiting | asks when asking now is worth more |

Above all of it sits the **Shield**: ten hard rules that say which moves are allowed at all (for example: an order
only after an unconditional yes; one purchase question per set of terms; after a stop only silence). Whoever picks the
move can only pick among allowed moves. Every decision is written down with a one-line reason:
`node scripts/explain.js --lead <id>` shows readiness, signals, futures, move and reason for each customer line.

## 4. Who picks the move on the judged run, and why

**The hand-written rules pick the move; Minion runs alongside on every turn and records what it would do.**
Minion drove the agent during the night after passing our own admission gate (offline comparison, then live runs).
When the organizers changed the customer that night, we took it off the wheel and fitted it again. The refit passes
the offline comparison (+0.5 to +0.6 orders per 100 conversations, no safety violation), but the last step of the
gate, a clean live run, would require resetting the 1,000-customer sales run, which we will not do. Our own
experiment also shows why this is the safe choice: in this sandbox the customer explains 58 % of the outcome and
the choice of move 0.2 % ([minion-what-matters.md](../docs/evidence/minion-what-matters.md)). Switching is one setting
(`GC_DECIDER=control`).

## 5. How we know it works

Live, 1,000-customer run, 29.11 at 13:54 (organizers' server, read-only): **304 orders, 68,871.40 USD confirmed,
0 entries in the violations log, no customer with two orders, open scenarios 10 of 10** (policy 100 %, quote accuracy
100 %). 663 customers reached, 45.9 % of them bought. Offline: 1,273 tests in about a minute (`npm test`), a fuzzer
with 14 invariants (30,000 conversations on the final code: no consent, guarantee, price or double-order finding),
and a self-play arena where a second model plays hard customers. Full table: [NUMBERS.md](NUMBERS.md).

## 6. What went wrong today, and what we changed

- **Written replies were answered one at a time.** At 1,000 customers each written message waited for the one before
  it, about 50 minutes; 97 customers who wrote "yes" were told "sold out" an hour later. Since 14:00 different
  customers are answered side by side ([events.js](../src/gc/events.js), test `test/gc-events-parallel.test.js`).
- **The model queue filled up** (10:30–11:04) and the agent ran on its built-in lines; a turn now cancels the model
  call it stops waiting for.
- **A server answer a moment behind was taken for a reset of the run**; a reset now needs a second read to confirm.
- Each fix came with a test. The full list: [evidence/night-report.md](../docs/evidence/night-report.md).

## 7. Where things are

| What | Where |
|---|---|
| The product | `src/gc/` (`serve.js` watcher, `agent.js` conversation, `minion/` decision core, `guard.js` sentence checks) |
| Every rule of the organizers, where it is enforced and how it was checked | [docs/COMPLIANCE.md](../docs/COMPLIANCE.md) |
| Jury criteria, one by one, with evidence | [docs/JURY-CRITERIA.md](../docs/JURY-CRITERIA.md) |
| One-page technical description and known limitations | [docs/ONE-PAGER.md](../docs/ONE-PAGER.md) |
| Architecture of the decision core | [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) |
| How to run, restart, recover | [docs/RUNBOOK.md](../docs/RUNBOOK.md) |
