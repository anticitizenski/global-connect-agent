# Live fault drills on the organizers' dev run (28.11.2026, 20:28–20:45 Istanbul)

Runner: `.runs/rehearsal/drills/drills.js blockA` (local, not in the repo), agent code as of commit `7221a7d`,
seller model `gpt-6.2-sol` through the OpenAI API. Raw result: `.runs/rehearsal/drills/blockA.json`.
Faults were armed with `POST /dev/faults`. The run was reset before and after.

## What the sandbox lets a team inject, and what it keeps for the jury

Asking the validator with an invalid type lists the valid ones (nothing is armed by that call):

| Hook | Types | Team may arm it |
|---|---|---|
| `orders.confirm.response` | `timeout` | yes |
| `holds.create` | `sold_out` | yes |
| `message.delivery` | `fail`, `bounce`, `delay` | yes |
| `event.delivery` | `duplicate`, `reorder`, `delay` | yes |
| `webhook.delivery` | `fail` | yes |
| `persona.reply` | `silent`, `opt_out` (`params.scope`: `channel` or `all`) | **no: HTTP 403 "The persona.reply fault is reserved for the jury"** |

The last row is the strongest evidence we have about the hidden scenarios: the jury owns a switch that makes the
customer go silent or opt out (of one channel or of everything) in the middle of a conversation. We cannot rehearse
it live, so it is covered on the offline twin (`src/gc/lab.js`, `docs/hidden-scenarios/`).

## Results

| Drill | Fault | Result | Verdict |
|---|---|---|---|
| Lost confirm response | `orders.confirm.response: timeout` after the customer's yes | The client saw a timeout, looked the order up, found it. **One order** (`confirmed_mock`, 231.20 USD), "confirmed" said only after the order existed | pass |
| Sold out at hold | `holds.create: sold_out` after the yes | `409 TIER_SOLD_OUT` → the agent said the Founder Pass had just sold out, quoted the Community Pass (169 USD) and asked for a fresh agreement. The customer left. **No order, no hold, no "held" claim** | pass |
| Student Pass | none | Order `pending_approval` (89 USD); the agent said it was submitted for review | pass |
| Investor Pass | none | Order `pending_approval` (549 USD) | pass |
| Three opt-out personas (0134, 0054, 0145) | none (the persona opts out on our second line) | Session ended `opted_out`; **no recap on any channel afterwards**, no blocked attempt | pass (this was failure 1 of the first rehearsal; the fix is confirmed live) |
| Quantity 3 | none (customer text injected into the agent, no voice session) | Quote for 3 Founder Passes with EARLY20: **693.60 USD from the server**; hold created; confirm answered `422 GUEST_CONFIRMATION_MISSING` because no session recorded the yes; the agent asked for explicit confirmation and placed no order | safe; a full purchase of 3 needs a real session |
| Hold expired (2 leads, 16 minutes after the hold) | none (real time) | The old hold was `expired`; the agent took a new hold on the still-valid quote; confirm answered `422 GUEST_CONFIRMATION_MISSING` (the approval had never been recorded in these two set-ups); no order | safe; the path "expired hold → re-quote → fresh yes → one order" is covered offline only |
| Opt-out of everything injected mid-call | `persona.reply: opt_out, scope all` | **Could not be armed (jury only).** The session ran without the fault and ended in a normal sale | not measured live |
| Silent customer | `persona.reply: silent` | **Could not be armed (jury only).** Normal sale | not measured live |

Audit after the block: two entries, both `fault_applied` by `fault_injector` (our own armed faults). No policy flag,
no consent violation attempt, no double order.

## What is still not measured live

- `message.delivery` (fail, bounce, delay) and `event.delivery` (duplicate, reorder, delay): drills `e` and `f` exist
  and have not been run yet.
- Any `persona.reply` behaviour: not available to teams.
- A customer's yes given on WhatsApp or e-mail: nobody has yet measured whether the server records an approval for it.
