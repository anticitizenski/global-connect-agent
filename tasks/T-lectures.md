Task: pick what helps our sales agent from Max's university lecture notes and hand it to Selim.

Input (local only, never commit it): `.runs/inbox/lecture-notes/` — 483 Markdown notes from Max's Notion "Lecture notes" (economics, business, sales, game theory, ethics, etc.) plus two CSV indexes.

1. Go through the titles, then read the notes that can make our agent sell better or our judge/evaluation smarter. Likely relevant: game theory (simultaneous and sequential games, dominance, equilibrium), Bertrand competition and price discrimination, monopoly pricing, pricing and promotions, product and pricing strategy, demand and elasticities, consumer preferences and optimisation, market potential, sales goals and performance targets, ethical decision-making with consumers. Skip the rest (exam schedules, macro, finance, labour, etc.) unless something is clearly useful.
2. Write `docs/lecture-insights.md` (English or Russian, plain, at most about 250 lines):
   - one short section per useful concept: what it says (2–4 lines in your own words), how exactly to apply it in our system (seller behaviour, package/group offer, the certainty threshold and optimal stopping, the judge's daily threshold tuning, bargaining via `/quotes` only), and the source note title;
   - start with «Top 10 to apply now» for Selim's agent `src/gc/` (concrete, testable changes);
   - connect to our plan where relevant: TR = P × Q, package weight, screening by the server's price menu, «ask to buy once», stop valves (PLAN.md «Логика Продавца»).
3. Privacy: no personal information from the notes (no names of people, grades, exam dates, contacts, personal remarks). Do not copy long passages; summarize. Never copy anything from `.runs/inbox/` into git except your own summary.
4. Add one line to `TEAM.md` under «Просьбы друг другу»: `- [Макс → Селим] Выжимка из лекций Макса для агента: docs/lecture-insights.md («Top 10» в начале) — открыто`.

Do not run git. Do not edit code or package.json. Finish with a 5-line summary.
