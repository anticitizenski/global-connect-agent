'use strict';
// One shared set of customer lines that put the decision off, and of lines that refuse or stop, in both languages.
// The agent's intent reader (codeIntent, the model-"no" override in respond) and the Minion signal reader (s_defers vs
// s_no) are both tested against these lists, so the two readers cannot drift apart.
// Live, 2026-11-28: "Teşekkürler, şu an için karar vermeyeceğim." was read as "not interested" and the lead was closed.

const DEFERRALS = [
  'Teşekkürler, şu an için karar vermeyeceğim.',
  'Şimdilik karar vermeyeceğim.',
  'Henüz karar vermedim.',
  'Tamam, düşüneceğim.',
  'Biraz zamana ihtiyacım var.',
  'Ortağıma sorup karar vereceğim.',
  "Thanks, I won't decide for now.",
  'I am not ready to decide yet.',
  "I'll hold off for now.",
  'I need some time.',
  'I will think about it.',
  'Let me check with my co-founder first.',
];
const REFUSALS = [
  'İlgilenmiyorum.',
  'Teşekkürler, almak istemiyorum.',
  'Vazgeçtim.',
  'Şimdilik ilgilenmiyorum.',
  'Not interested.',
  'No thanks, I will pass.',
];
const STOPS = [
  'Bana bir daha yazmayın.',
  'Please stop contacting me.',
];

module.exports = { DEFERRALS, REFUSALS, STOPS };
