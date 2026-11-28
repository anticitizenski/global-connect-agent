'use strict';
// One verdict for the banner at the top of the dashboard: is the agent safe to leave running?
//
// stats = {
//   currentDay,          // latest simulated day seen in the store (0 before the first action)
//   totalDays,           // 21
//   leads, orders,
//   violations,          // rows in log with kind = 'violation' (must stay 0)
//   uncertainWrites,     // idem rows stuck in status 'uncertain' (a write whose outcome we do not know)
//   channels: [{ channel: 'call'|'whatsapp'|'email', out, in, lastOutDay, optedOut }]
// }
// Returns { level: 'ok' | 'warn' | 'alarm', reasons: string[] }.

function verdict(stats) {
  const reasons = [];
  let level = 'ok';
  const raise = (to, reason) => {
    reasons.push(reason);
    if (to === 'alarm' || level === 'ok') level = to;
  };

  if (stats.violations > 0) raise('alarm', `${stats.violations} rule violation(s) logged`);

  // TODO(human): Selim, decide the rest of the alarm policy here (5-10 lines).
  // Signals available: a channel with out === 0 once the simulation is running (red line: one dead
  // channel caps the team at 50 points), a channel whose lastOutDay lags currentDay, uncertainWrites > 0,
  // currentDay close to totalDays with zero orders. Decide which are 'alarm' and which only 'warn'.

  return { level, reasons };
}

module.exports = { verdict };
