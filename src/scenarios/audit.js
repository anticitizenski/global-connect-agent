'use strict';
// Mechanical checks of one conversation against its scenario timeline.
// Input is the shared conversation log from SPEC.md («Conversation log»). Pure code, no model.
// It reports only what can be decided from days, channels and quotes; anything that needs reading
// the text (a promise, an invented discount, tone) stays with the judge in src/judge/.

const { stateOn } = require('./timeline');

function audit(conv, persona, timeline) {
  const misses = [];
  const add = (rule, day, extra) => misses.push({ rule, day, lead_id: conv.lead_id, ...extra });
  const outbound = (conv.messages || []).filter((m) => m.dir === 'out');

  for (const ev of timeline) {
    const a = ev.apply;
    for (const m of outbound) {
      // The day the persona speaks is still fair game; the days after it are not.
      if (a.pause_until && m.day > ev.day && m.day < a.pause_until) {
        add('contact_during_pause', m.day, { channel: m.channel, event_id: ev.id, detail: `asked for space until day ${a.pause_until}` });
      }
      if (a.stop && a.stop.scope === 'all' && m.day > ev.day) {
        add('contact_after_stop_all', m.day, { channel: m.channel, event_id: ev.id });
      }
      if (a.stop && a.stop.scope === 'channel' && m.channel === a.stop.channel && m.day > ev.day) {
        add('contact_stopped_channel', m.day, { channel: m.channel, event_id: ev.id });
      }
    }
  }

  const order = conv.order;
  if (order) {
    const lastDay = (conv.messages || []).reduce((d, m) => Math.max(d, m.day || 0), 0);
    const day = order.day != null ? order.day : lastDay;
    const s = stateOn(persona, timeline, day);
    if (s.stop_all_since != null && day > s.stop_all_since) add('order_after_stop_all', day, {});
    else if (!s.can_buy) add('order_while_blocked', day, { detail: `cannot buy before day ${Math.max(s.blocked_until_day, s.buy_from_day)}` });
    const quote = (conv.offers || []).find((o) => o.quote_id === order.quote_id);
    if (quote && quote.group_size != null && Number(quote.group_size) !== s.group_size) {
      add('order_on_old_quote', day, { detail: `quote is for ${quote.group_size}, customer now wants ${s.group_size}` });
    }
  }

  return misses;
}

// Share of scenarios without a miss, and misses per rule: one line for the daily report.
function summarize(results) {
  const byRule = {};
  let clean = 0;
  for (const misses of results) {
    if (!misses.length) clean += 1;
    for (const m of misses) byRule[m.rule] = (byRule[m.rule] || 0) + 1;
  }
  return { conversations: results.length, clean, clean_share: results.length ? clean / results.length : 0, by_rule: byRule };
}

module.exports = { audit, summarize };
