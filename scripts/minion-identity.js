'use strict';
// Behaviour identity of the offline fuzzer across two checkouts (used for hard rule H8, docs/evidence/minion-policy-comparison.md).
//   node scripts/minion-identity.js <checkout root> <from seed> <count> <off|shadow>  > hashes.txt
// One sha256 per seed over the full timeline (every request the agent sends, the server's answers, every customer line,
// the steps returned by workLead), the fuzzer's failures and the final move of every decision. Run it on the old and the new
// checkout and `cmp` the outputs. Left out of the hash, because they are logs of the rule set or of wall-clock time and not
// behaviour: the `legal_moves` list of the `decision` step, the detail of the shadow `minion` step (Minion's own proposal,
// which may differ when the legal set differs), request timings (`t0`, `t1`, `*_ms`) and "N ms" inside messages.
const path = require('node:path');
const crypto = require('node:crypto');
const [root, from, count, mode] = [path.resolve(process.argv[2] || '.'), Number(process.argv[3] || 1), Number(process.argv[4] || 100), process.argv[5] || 'off'];
const STRIP = (k, v) => (k === 't0' || k === 't1' || k === 'legal_moves' || /(^|_)ms$/.test(k) ? undefined
  : typeof v === 'string' ? v.replace(/\d+ ms\b/g, 'N ms')
    : v && v.step === 'minion' ? { ...v, detail: null } : v);
const F = require(path.join(root, 'src/gc/fuzz'));
const { createDecider } = require(path.join(root, 'src/gc/minion/decider'));
(async () => {
  await F.warmUp();
  const all = crypto.createHash('sha256');
  const lines = [];
  for (let s = from; s < from + count; s++) {
    const moves = [];
    const decider = mode === 'shadow' ? createDecider({ mode: 'shadow', trace: false, seed: 1 }) : null;
    const onStep = rec => { if (rec.step === 'decision') moves.push([rec.lead_id, rec.detail && rec.detail.move, rec.detail && rec.detail.exit]); };
    const r = await F.runOne(s, {}, { agentOptions: () => (decider ? { decider, deciderMode: 'shadow' } : { deciderMode: 'off' }), onStep, keepTimeline: true });
    const h = crypto.createHash('sha256').update(JSON.stringify({ T: r.T, failures: r.failures, decisions: r.decisions, moves }, STRIP)).digest('hex');
    all.update(h);
    lines.push(`${s} ${h}`);
  }
  process.stdout.write(lines.join('\n') + '\n');
  process.stderr.write(`ALL ${mode} ${from}+${count} ${all.digest('hex')}\n`);
})();
