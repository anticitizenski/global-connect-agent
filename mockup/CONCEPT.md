# Foresight Console: design concept (for review)

Hackathon "Global Connect": an AI agent sells tickets for a fictional Istanbul startup event to synthetic personas over
an AI-to-AI voice call, WhatsApp and e-mail, through the organizers' sandbox API. 25 of 100 points come from the
sandbox's hidden scenarios; 75 from a jury (AI implementation 20, technical depth 15, feasibility 10, real-world impact
10, innovation 8, scalability 7, live demo 5). Mandatory: a 3–4 minute live demo with real API calls. Jury: founders of
Spaceflow (procurement agents: append-only audit log, "one human gate", every task becomes an eval) and Freya (voice
agents for banks: simulated calls before go-live, every call logged for audit).

The team's idea: before each message the agent mentally plays out futures ("a tree of ~300 messages"), sees how the
customer would answer, and sends the branch that works. Each message carries a probability 0–1 that a direct offer is
appropriate now; the offer is made exactly once. The agent improves by setting itself scenarios and playing them.

Mechanism (honest): the sandbox customer is a deterministic keyword automaton and we have a local copy of it (the
"twin"). Foresight = enumerate persona hypotheses consistent with the conversation so far, play each candidate reply on
the twin a few turns ahead, aggregate outcomes into a probability. Labelled "simulated on local twin" on screen.

## Desktop console (projected), 9 screens

S0 Launch (event + lead base loaded, one START) · S1 Run (25 leads in four outcome lanes: sold, thinking, not
contacted because no consent, waiting on a human approval; sandbox score; violations 0) · S2 Lead (one timeline across
call/WhatsApp/e-mail; ghost replies; readiness line; stamps quote/hold/order/CRM with server IDs) · S3 Foresight (the
futures tree of one turn) · S4 Offer gate (what readiness is made of, threshold, one offer token) · S5 Guard (drafts the
model wrote and the code refused, with reason) · S6 Arena (author vs seller vs judge, lesson ledger, failure-rate curve
80.9% → 3.2% over 1.33M offline conversations) · S7 Proving wall (10 live open scenarios + 130 of our own hypotheses,
time scrubber) · S8 Receipt (every action with its object ID on the organizers' server).

Novel bits: Futures bloom (tree grows from the composer; losing branches dissolve into dust; numbers converge to one
probability; winning branch becomes the sent bubble). Ghost reply (predicted customer reply shown faintly, then stamped
"predicted ✓ / missed" when the real one arrives, with a calibration counter). Readiness tide with a single offer
token. Presenter mode: keyboard-driven 3.5-minute scripted demo that works offline.
