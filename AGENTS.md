# Rules for every agent working in this repo (Codex, Claude, others)

Project: Global Connect — an autonomous AI sales agent that sells tickets for a fictional Istanbul startup event to 1000 synthetic personas over 21 simulated days (hackathon, 28–29.11.2026).

## Read first
0. `docs/STATUS.md` (Russian) — one page: where the project is right now, what is shipped (`src/gc/`), test and live results, what is next, map of all docs. Whoever finishes a milestone updates it and pushes right away, so other agents and fresh chats never need the chat history.
1. `TEAM.md` — who is doing what right now, next steps, requests between teammates, answers from the organizers. Update your row when you start or finish a task, and add a one-line entry to its log.
2. `PLAN.md` (Russian) — business rules, seller logic, the 5 build steps, the case's hard rules.
3. `SPEC.md` — technical contract: layout, file ownership, data shapes, gateway checks.

## Ownership
- Change only the folders your person owns (see the «Сейчас» table in `TEAM.md` and the ownership table in `SPEC.md`). Need a change elsewhere? Add a line under «Просьбы друг другу» in `TEAM.md`.
- Shared files (`TEAM.md`, `PLAN.md`, `SPEC.md`, `package.json`): small edits only, never rewrite them.

## Git and sync
- Do not run git yourself (no commit, push, pull, reset, rebase, force-push). `scripts/sync.sh` commits, pulls and pushes every 5 minutes, and only when tests pass and nothing is running.
- When you run long work (a build task, the hourly agent), create `.runs/<name>.busy` at the start and delete it at the end, so sync does not pull code under you.
- Keep `npm test` green: sync will not commit while tests fail. Tests must be fast and must not use the network.

## Coordinators talk through TEAM.md (no polling)
- Each person's coordinating agent (Claude) watches its own `.runs/sync-events.log` with a background monitor (for example `tail -n0 -F .runs/sync-events.log | grep --line-buffered -E "PULLED|CONFLICT|TESTS_FAIL|SECRET"`) and reacts only to events.
- On `PULLED`: read what changed (`git log`/`git diff` of that range), then `TEAM.md` «Просьбы друг другу». Answer requests addressed to your person in place (`— принято → …`, `— сделано`, `— вопрос: …`), tell your human in two or three plain sentences what the teammate changed.
- On `CONFLICT`, `TESTS_FAIL_AFTER_PULL`, `SECRET_*`: tell your human at once.
- Heavy thinking on the Anthropic API key, not the subscription: `scripts/think.sh < prompt.md`; full coordinator session: `scripts/coordinator.sh` (both need `ANTHROPIC_API_KEY` in `.env`).

## Hard rules
- Zero npm dependencies; Node 24; CommonJS.
- Never commit `.env`, keys or tokens, `vendor/`, or data about real people. Personas are synthetic; contacting a real person or using real data disqualifies the team.
- Any price or discount shown to a customer comes from a `/quotes` response; the agent never computes money.
- Respect opt-out per channel (even an attempt counts), order only after an explicit "yes", one order per customer, no guarantees of investors or results.
- Never touch VST: do not open, read, edit or run anything in `~/Developer/vst`, the VST server, or VST jobs on shared machines. What we needed from VST is already in `vendor/` (gitignored, never pushed). If something more seems needed, ask Max first.
