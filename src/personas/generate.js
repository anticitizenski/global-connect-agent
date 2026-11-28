'use strict';

const BLOCKERS = Object.freeze(['price', 'timing', 'need', 'trust', 'partners', 'family/time', 'investor-guarantee']);

function seededRandom(seed = 1) {
  let state = 2166136261;
  for (const c of String(seed)) state = Math.imul(state ^ c.charCodeAt(0), 16777619) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function generatePersonas(n, seed = 1) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 100000) throw new RangeError('n must be an integer from 0 to 100000');
  const random = seededRandom(seed);
  const pick = values => values[Math.floor(random() * values.length)];
  const fraction = () => Math.round(random() * 1000) / 1000;
  // Largest remainder allocation makes the requested mix exact for n=1000.
  const quotas = [['US', .55], ['EU_UK', .35], ['OTHER', .1]].map(([region, share], i) => ({ region, count: Math.floor(n * share), rest: n * share % 1, i }));
  let left = n - quotas.reduce((sum, q) => sum + q.count, 0);
  for (const q of [...quotas].sort((a, b) => b.rest - a.rest || a.i - b.i)) if (left-- > 0) q.count++;
  const regions = quotas.flatMap(q => Array(q.count).fill(q.region));
  for (let i = regions.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [regions[i], regions[j]] = [regions[j], regions[i]];
  }
  return regions.map((region, i) => {
    const company_stage = pick(['idea', 'pre-seed', 'pre-seed', 'seed', 'seed', 'series A+']);
    const raised = pick({ idea: [0], 'pre-seed': [0, 25000, 100000, 250000], seed: [250000, 500000, 1000000, 2000000], 'series A+': [3000000, 5000000, 10000000] }[company_stage]);
    const group_size = random() < .6 ? 1 : pick([2, 3, 4, 5]);
    const budget_max = random() < .14 ? 0 : pick(raised ? [150, 300, 600, 1200, 2500, 5000] : [50, 100, 150, 250, 400]);
    const id = `P${String(i + 1).padStart(4, '0')}`;
    const goals = [pick(['investors', 'networking', 'auction', 'learning'])];
    if (random() < .4) goals.push(pick(['investors', 'networking', 'learning']));
    const persona = {
      id,
      public: { name: `Kurgu Founder ${id} (fictional)`, region, language: 'tr', company: `Hayali Ventures ${id} (fictional)`, company_stage, raised, role: 'founder' },
      hidden: {
        budget_max, price_sensitivity: fraction(), duration: pick(['day', 'day', 'week', 'three_weeks']), group_size,
        partners_needed_to_buy: group_size > 1 && random() < .7, goals: [...new Set(goals)],
        decision_timing: pick(['now', 'now', 'near_event', 'last_day']), patience: fraction(), optout_tendency: fraction(),
        channel_dislikes: random() < .35 ? [pick(['call', 'whatsapp', 'email'])] : [],
        yes_if_condition: random() < .35 ? pick(['Ortaklarım onaylarsa katılırım.', 'Grubumuz için uygun bir teklif olursa alırım.', 'Programda ilgilendiğim oturum varsa alırım.', 'Yatırımcı görüşmesi garanti edilirse alırım.']) : null,
        objection_style: pick(['polite_questions', 'direct_budget', 'relationship_first', 'persistent_negotiator', 'brief_busy']),
      },
    };
    // A separate seeded stream preserves the original traits when adding a blocker.
    const blockerRandom = seededRandom(`${seed}:${id}:blocker`);
    persona.hidden.blocker = BLOCKERS[Math.floor(blockerRandom() * BLOCKERS.length)];
    return persona;
  });
}

module.exports = { generatePersonas, seededRandom, BLOCKERS };
