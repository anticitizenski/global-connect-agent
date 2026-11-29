1. **Assumptions the demo depends on**
   - **Jury.** Spaceflow’s audit and evaluation questions and Freya’s voice-testing questions can be answered from one trace. Judges accept local access to the automaton as permitted and can identify what the AI contributes beyond keyword search.
   - **Conditions.** A consented lead reaches an offer decision within 3–4 minutes. Voice transcription, sandbox latency and callbacks leave time to show the result.
   - **Data.** Consent and identity are reliable across channels. The true persona is among the hypotheses. Any persona weights have a defensible source. The twin matches the live API closely enough to inform a decision.
   - **Mechanism.** The candidate set includes a useful alternative to pitching. The simulated outcome defines “appropriate,” the lookahead captures the cost of pitching early, and retries preserve the single-offer guarantee.

2. **Where each screen breaks**
   - **S0 Launch.** START triggers a call and the projector shows a spinner for 15 seconds. The first thing the jury learns is how long your API takes.
   - **S1 Run.** A judge asks why a lead is “sold.” If that lane advances on verbal assent before the order API confirms, both the sales count and “violations 0” lose credibility.
   - **S2 Lead.** WhatsApp arrives while a call transcript is still processing. The timeline makes it look as though the agent used information it received later. Show what it knew at decision time.
   - **S3 Foresight.** “Are those 300 independent customers?” Several branches are paraphrases that trigger the same rule. Counting them as evidence lets wording inflate confidence.
   - **S4 Offer gate.** The offer request times out after the server accepts it. A retry sends a second offer. A spent-token icon cannot establish exactly-once delivery.
   - **S5 Guard.** “Who approved the held action?” A rejected draft demonstrates a filter. The judge still needs the approval event and evidence that sending waited for it.
   - **S6 Arena.** “Did the seller train against the same automaton that graded it?” Without a held-out comparison, 1.33M conversations can measure memorization.
   - **S7 Proving wall.** “Which of these 140 cases earns hidden-scenario points?” Mixing open cases and team hypotheses invites a claim the official scorer alone can substantiate.
   - **S8 Receipt.** A quote, hold and CRM record all have IDs. “Which one proves purchase?” Show the organizer’s order response and status.
   - **Futures bloom.** Losing branches dissolve just as a judge asks why waiting lost. The animation erases the comparison.
   - **Ghost reply.** A keyword match earns ✓ despite a different customer intent. That counter measures matcher agreement, not probability calibration.
   - **Readiness tide/token.** A jump from 0.49 to 0.80 looks decisive even if one ambiguous word eliminated most hypotheses. Show which ones disappeared and why.
   - **Presenter mode.** Disconnect the network and the script still reaches “sold.” Unless replay is unmistakable, the jury cannot verify the mandatory live call.

3. **Cut S0 and S7.** Put START on S1. The proving wall costs time without establishing hidden performance. **Climax:** after the agent visibly withholds an offer, one live customer reply changes its decision. Follow the single offer through acceptance to the organizer’s confirmed order on the same trace. The jury sees what foresight changed and what the sandbox actually did.

4. **The technical judge’s question:** “0.78 probability of *what*, over *which* uncertainty? If I duplicate a successful branch, does it rise?” On screen, define the outcome and horizon, show the surviving personas and weights, and compare **offer now** with **wait** under identical assumptions. Show the threshold, its rationale and the rule that prevents duplicate branches from adding weight. For a calibration claim, show held-out outcomes in that score band with sample size. Without those observations, label the number **weighted twin success rate** and keep real-world purchase probability unclaimed.
exit 0
