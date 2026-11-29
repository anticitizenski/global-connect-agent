# Foresight trace: the data the console reads

Agreed between the design chat (mockup/) and the backend chat (src/gc/) on 29.11.2026, 00:20. The mockup ships with a
sample in exactly this shape (`src/data/foresight.sample.json`); the backend writes the same shape for real later.
Field names may change: whoever changes one updates this file.

## Where

`.runs/foresight/<run_id>.jsonl`, one line per agent turn. Optional mirror: `GET /api/foresight?lead=<id>` in `src/dash`.

## One line = one agent turn

```json
{
  "v": 1, "run_id": "run_…", "lead_id": "lead_014", "turn": 7, "at": "2026-11-29T00:41:12.000Z",
  "channel": "call | whatsapp | email",
  "readiness": {
    "p": 0.82, "prev": 0.64, "threshold": 0.7,
    "contrib": [ { "msg_id": "m12", "quote": "short customer quote", "delta": 0.11,
                   "signal": "need_stated | objection_cleared | price_seen | asked_how_to_buy | hedge | stall | refusal" } ]
  },
  "offer": { "tokens_left": 1, "fired": false, "quote_id": null },
  "decision": { "move": "ask_need | answer_objection | offer | wait | close | silent", "chosen": "c2", "reason": "one line" },
  "foresight": {
    "engine": "local_twin", "n_futures": 312, "n_messages": 940, "ms": 410,
    "candidates": [ {
      "id": "c1", "text": "…", "text_en": "…",
      "blocked": null,
      "score": 0.41,
      "outcomes": { "buy": 0.12, "think": 0.5, "leave": 0.3, "opt_out": 0.08, "violation": 0 },
      "personas": [ {
        "id": "h3", "label": "price-sensitive", "weight": 0.3, "outcome": "buy | think | leave | opt_out | violation",
        "path": [ { "by": "customer", "text": "…", "text_en": "…" }, { "by": "agent", "text": "…" }, { "by": "customer", "text": "…" } ]
      } ]
    } ]
  },
  "prediction": { "next_customer": "…", "next_customer_en": "…", "actual_msg_id": null, "hit": null }
}
```

- `blocked` is `{ "reason": "price_not_from_quote | guarantee | travel_included | named_person | …" }` when the code
  guard refused the candidate before simulation.
- The tree needs text only for 3 candidates × 4–6 personas × 2–3 lines. Everything else is counts.
- `prediction.hit` is filled in later, when the real customer reply arrives (calibration: "predicted ✓ / missed").

## Arena (self-play), optional

`.runs/arena/history.jsonl`:
`{ "round", "scenario_id", "author_brief", "outcome", "lesson": { "kind": "do | dont", "text", "test_ref" }, "accepted", "score_before", "score_after" }`
