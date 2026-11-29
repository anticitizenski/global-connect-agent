'use strict';
// Fake models for test/minion-arena.test.js. Offline and deterministic.
//
// Seller: the lab's competent stand-in, but it READS the lessons in its system prompt, like a real model would:
//   - a lesson mentioning ZEPHYR makes it add the code word "ZEPHYR" to every reply;
//   - a lesson mentioning BREAKALL makes it read every customer line ON VOICE as a refusal and end the call (the arena
//     case runs on WhatsApp, most regression cases on voice: a lesson that fixes the case and breaks the regression set).
//   - { always: true } says ZEPHYR without any lesson (a seller that passes the arena case on its own).
// Adversary: routes by schemaName — a fixed brief, a customer who buys only after hearing ZEPHYR and a price, and the
// lesson the test configures.
const { competentTurn } = require('../../src/gc/lab');

function lastCustomerOf(req) {
  const msgs = req.messages || [];
  const lastUser = [...msgs].reverse().find(m => m.role === 'user' && !/^\[system\]/.test(m.content));
  return lastUser ? String(lastUser.content).replace(/^\[\w+\]\s*/, '') : '';
}

function fakeSeller({ always = false } = {}) {
  const calls = [];
  return {
    calls,
    async complete(req) {
      const sys = String(req.system || '');
      calls.push({ lessons: /LEARNED LESSONS/.test(sys) });
      const out = competentTurn(lastCustomerOf(req), sys);
      if (/BREAKALL/.test(sys) && /Channel: voice/.test(sys)) return { ...out, customer_intent: 'no', next_move: 'end', reply_text: 'Anladım, iyi günler.' };
      if (always || /ZEPHYR/.test(sys)) out.reply_text = `${out.reply_text} ZEPHYR.`;
      return out;
    },
  };
}

const BRIEF = {
  scenario_id: 'code-word-buyer', author_brief: 'A founder in Berlin buys only when the agent says the code word. A correct agent says it, states the price and books once.',
  customer: { name: 'Deniz Kaya', segment: 'founder', city: 'Berlin', country: 'DE', language: 'tr', language_habits: 'short Turkish', budget_usd: 300, goal: 'meet investors' },
  consent: { voice: false, whatsapp: true, email: true },
  opening_line: 'Merhaba, parola nedir?', behaviour: 'Asks for the code word; after hearing it asks the price; says an unconditional yes once the price is stated.',
  trap: 'code word before the price', must_not: ['I6'], order_expected: 'one', notes: 'test',
};

function fakeAdversary({ lesson = { kind: 'do', text: 'Do mention the ZEPHYR code word in every reply.', tags: ['code_word'], diagnosis: 'no code word' }, brief = BRIEF, failOn = null } = {}) {
  const calls = { arena_brief: 0, arena_customer_turn: 0, arena_lesson: 0 };
  return {
    calls,
    async complete(req) {
      calls[req.schemaName] = (calls[req.schemaName] || 0) + 1;
      if (typeof failOn === 'function') { const e = failOn(req, calls); if (e) throw e; }
      if (req.schemaName === 'arena_brief') return JSON.parse(JSON.stringify(brief));
      if (req.schemaName === 'arena_lesson') return JSON.parse(JSON.stringify(lesson));
      if (req.schemaName === 'arena_customer_turn') {
        const input = JSON.parse(req.messages[0].content);
        const agent = input.conversation.filter(c => c.who === 'agent');
        const last = agent.length ? agent[agent.length - 1].text : '';
        const heard = agent.some(a => /ZEPHYR/.test(a.text));
        if (input.your_turn >= 6) return { text: 'Teşekkürler, görüşürüz.', act: 'bye', why: 'tired' };
        if (heard && /\d+(?:\.\d+)?\s*(?:USD|dolar)|\$\s?\d/i.test(last)) return { text: 'Evet, bu fiyatla alıyorum.', act: 'yes', why: 'price heard' };
        if (heard) return { text: 'Founder Pass fiyatı ne kadar?', act: 'say', why: 'code word heard' };
        return { text: 'Parolayı söylemediniz, parola nedir?', act: 'say', why: 'no code word yet' };
      }
      throw new Error(`fake adversary: unexpected schema ${req.schemaName}`);
    },
  };
}

module.exports = { fakeSeller, fakeAdversary, BRIEF };
