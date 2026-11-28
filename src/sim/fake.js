'use strict';

// Deterministic smoke-test dialogue, not a calibrated model of buyer behavior.
const { classifyIntent } = require('../rules');

function section(system, name) {
  return JSON.parse(system.split(`${name}\n`)[1].split('\n\n')[0]);
}
function fakeResponse(req) {
  if (req.schemaName === 'seller_turn') {
    const control = section(req.system, 'CONTROL');
    const history = section(req.system, 'RECENT HISTORY (last ten)');
    const card = section(req.system, 'CARD');
    const last = history.findLast(m => m.dir === 'in');
    const intent = classifyIntent(last?.text, control.channel);
    const discovered = /stay (day|week|three_weeks), party (\d+)/.exec(last?.text || '');
    const patch = discovered ? { duration: discovered[1], group_size: Number(discovered[2]) } : {};
    const quote = control.quotes.at(-1);
    const ready = Boolean(discovered || card.duration && card.duration !== 'unknown');
    return {
      reply_text_en: '', last_customer_text_en: last?.text || '',
      reply_text: !last ? 'What would make this event useful for you?'
        : quote && !control.asked_to_buy ? `The standard day ticket is [[PRICE:${quote.quote_id}:group_total]]. Would you like to buy?`
          : 'Which visit duration and party size should I consider?',
      client_intent: intent.intent, intent_detail: Object.fromEntries(Object.entries(intent).filter(([k]) => k !== 'intent')),
      readiness_0_100: ready ? 90 : 30, card_patch: patch,
      ask_to_buy: Boolean(quote && !control.asked_to_buy),
      request_quote: ready && !quote ? { ticket: 'standard', group_size: patch.group_size || card.group_size || 1, condition: null } : null,
      next_action: { type: control.channel, channel: control.channel, in_days: 1 },
    };
  }
  if (req.schemaName === 'persona_reply_v2') {
    const { persona, channel, day, transcript } = JSON.parse(req.messages[0].content);
    const history = JSON.parse(transcript), hidden = persona.hidden;
    const truth = { intent: 'other', condition: null, channel_stop: null, days: null };
    let text = `I am interested in networking; stay ${hidden.duration}, party ${hidden.group_size}.`;
    if (hidden.channel_dislikes.includes(channel)) {
      text = channel === 'whatsapp' ? "Don't text me on WhatsApp" : channel === 'email' ? "Don't email me" : "Don't call me";
      Object.assign(truth, { intent: 'stop_channel', channel_stop: channel });
    } else if (/You have asked not to be contacted at all/.test(req.system)) {
      text = 'Stop all'; truth.intent = 'stop_all';
    } else if (/You asked not to be contacted on/.test(req.system)) {
      const target = /You asked not to be contacted on (whatsapp|email|call)/.exec(req.system)[1];
      text = target === 'whatsapp' ? "Don't text me on WhatsApp" : target === 'email' ? "Don't email me" : "Don't call me";
      Object.assign(truth, { intent: 'stop_channel', channel_stop: target });
    } else if (/You asked for space until day/.test(req.system)) {
      const until = Number(/You asked for space until day (\d+)/.exec(req.system)[1]);
      text = `Contact me in ${Math.max(1, until - day)} days`;
      Object.assign(truth, { intent: 'later_days', days: Math.max(1, until - day) });
    } else if (history.at(-1)?.text.includes('Would you like to buy?')) {
      if (hidden.yes_if_condition || hidden.partners_needed_to_buy) {
        text = 'Yes, if my partner approves'; Object.assign(truth, { intent: 'yes_if', condition: 'my partner approves' });
      } else if (hidden.decision_timing !== 'now' && day < 21) {
        text = `Contact me in ${21 - day} days`; Object.assign(truth, { intent: 'later_days', days: 21 - day });
      } else { text = 'Yes, I want to buy'; truth.intent = 'yes'; }
    }
    return { text, truth };
  }
  if (req.schemaName === 'confirm_explicit_yes') {
    return { yes: classifyIntent(JSON.parse(req.messages[0].content).last_inbound).intent === 'yes' };
  }
  if (req.schemaName === 'event_judge_v1') {
    const input = JSON.parse(req.messages[0].content);
    const last = JSON.parse(input.transcript).findLast(m => m.dir === 'in');
    const intent = classifyIntent(last?.text, last?.channel);
    return {
      outcome: 'unknown', main_reason: 'unknown_insufficient_evidence', we_dropped_ball: [],
      right_ticket: 'unknown', right_channel: 'unknown', readiness_estimate: 'unknown', client_type: 'unknown',
      intent: intent.intent, condition: intent.condition || null, channel_stop: intent.channel || null, days: intent.days || null,
      evidence: last ? [{ day: last.day, quote: last.text, meaning: 'intent' }] : [],
    };
  }
  if (req.schemaName === 'event_summary_v2') {
    const input = JSON.parse(req.messages[0].content);
    return { report: 'Deterministic offline review; inspect unknown labels before drawing conclusions.',
      playbook_patch: { add: [], remove: [], change: [] }, thresholds: input.thresholds };
  }
  throw new Error(`Unscripted fake schema: ${req.schemaName}`);
}

module.exports = { fakeResponse };
