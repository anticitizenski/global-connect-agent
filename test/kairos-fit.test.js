'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('../src/gc/kairos/corpus');
const F = require('../src/gc/kairos/fit');

const FIT_CLI = path.join(__dirname, '..', 'src', 'gc', 'kairos', 'fit.js');

// Synthetic ask rows with known weights. Families of 30 rows each.
function synthetic({ n = 6000, families = 40, seed = 3, w = { s_asks_price: 1.5, s_defers: -2, n_turn: 0.4, quote_open: 0.8 }, intercept = -1.5, extra = {} } = {}) {
  const rnd = C.mulberry32(seed);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const features = { s_asks_price: rnd() < 0.4 ? 1 : 0, s_defers: rnd() < 0.25 ? 1 : 0, n_turn: 1 + Math.floor(rnd() * 6), quote_open: rnd() < 0.5 ? 1 : 0, terms_presented: rnd() < 0.5 ? 1 : 0, ...extra };
    let z = intercept;
    for (const [f, v] of Object.entries(w)) z += v * features[f];
    const y = rnd() < 1 / (1 + Math.exp(-z));
    rows.push({ v: 1, source: 'explore', conv_id: `c${i}`, turn: features.n_turn, features, asked_now: true, yes_now: y, split_key: `fam_${i % families}` });
  }
  return rows;
}

test('fit recovers known weights from synthetic data', () => {
  const truth = { s_asks_price: 1.5, s_defers: -2, n_turn: 0.4, quote_open: 0.8 };
  const m = F.fit(synthetic({ w: truth }), { l2: 0.01 });
  for (const [f, w] of Object.entries(truth)) assert.ok(Math.abs(m.weights[f] - w) < 0.25, `${f}: fitted ${m.weights[f]} vs true ${w}`);
  assert.ok(Math.abs(m.weights.terms_presented) < 0.2, `noise feature got ${m.weights.terms_presented}`);
  assert.ok(Math.abs(m.intercept - -1.5) < 0.35, `intercept ${m.intercept}`);
  assert.equal(m.scaling.n_turn.standardised, true);
  assert.equal(m.scaling.s_asks_price.standardised, false);
  assert.ok(m.converged);
});

test('fit is deterministic and ignores non-ask rows', () => {
  const rows = synthetic({ n: 800 });
  const noise = rows.slice(0, 100).map(r => ({ ...r, asked_now: false, yes_now: false, features: { ...r.features, s_asks_price: 9 } }));
  const a = F.fit(rows, { l2: 1 }); const b = F.fit([...noise, ...rows], { l2: 1 });
  assert.deepEqual(a.weights, b.weights);
  assert.equal(a.intercept, b.intercept);
});

test('stronger L2 shrinks weights toward zero', () => {
  const rows = synthetic({ n: 1500 });
  const loose = F.fit(rows, { l2: 0.01 }); const tight = F.fit(rows, { l2: 1000 });
  assert.ok(Math.abs(tight.weights.s_defers) < Math.abs(loose.weights.s_defers) / 2);
});

test('splitByKey keeps whole families on one side and is deterministic', () => {
  const rows = synthetic({ n: 900, families: 25 });
  const s1 = C.splitByKey(rows, 0.3, 11); const s2 = C.splitByKey(rows, 0.3, 11);
  assert.deepEqual(s1.holdoutKeys, s2.holdoutKeys);
  const trainKeys = new Set(s1.train.map(r => r.split_key)); const holdKeys = new Set(s1.holdout.map(r => r.split_key));
  for (const k of holdKeys) assert.ok(!trainKeys.has(k), `family ${k} on both sides`);
  assert.equal(s1.train.length + s1.holdout.length, rows.length);
  assert.equal(holdKeys.size, 8); // round(25 × 0.3)
  assert.notDeepEqual(C.splitByKey(rows, 0.3, 12).holdoutKeys, s1.holdoutKeys);
});

test('log rows: one persona always lands in one family, and CV folds never split a family', () => {
  assert.equal(C.familyOf({ persona_id: 'persona_0027', persona_num: 27 }), 'fam_7');
  assert.equal(C.familyOf({ persona_id: 'persona_0027' }), 'fam_7');
  assert.equal(C.familyOf({ persona_id: 'persona_0047' }), 'fam_7');
  const rows = synthetic({ n: 600, families: 12 });
  const cv = F.chooseL2(rows, { grid: [0.1, 1], k: 4, seed: 2 });
  assert.equal(cv.folds, 4);
  assert.ok([0.1, 1].includes(cv.l2));
});

test('features with post-decision fields are refused', () => {
  const rows = synthetic({ n: 300 });
  const leaky = rows.map((r, i) => (i === 5 ? { ...r, features: { ...r.features, customer_next: 1 } } : r));
  assert.throws(() => F.fit(leaky, { l2: 1 }), /known only after the decision/);
  assert.throws(() => F.runPipeline(leaky, { bootstrap: 0 }), /known only after the decision/);
  const leaky2 = rows.map((r, i) => (i === 7 ? { ...r, features: { ...r.features, next_intent_yes: 1 } } : r));
  assert.throws(() => F.fit(leaky2, { l2: 1 }), /frozen before/);
  assert.throws(() => C.assertFrozen({ s_ask: 1, order_state: 1 }), /order_state/);
  assert.ok(C.assertFrozen({ s_asks_price: 1, n_turn: 3 }));
});

test('refusal: fewer than 200 asks', () => {
  const res = F.runPipeline(synthetic({ n: 150, families: 30 }), { bootstrap: 0 });
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some(r => /only 150 asks/.test(r)), res.reasons.join('; '));
});

test('refusal: fewer than 6 held-out families', () => {
  const res = F.runPipeline(synthetic({ n: 1000, families: 10 }), { bootstrap: 0, holdout: 0.3 });
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some(r => /only 3 held-out families/.test(r)), res.reasons.join('; '));
});

test('refusal: hold-out Brier not better than the stage-only baseline', () => {
  // Only the stage features exist, so the full model IS the baseline: equal Brier, not better.
  const rows = synthetic({ n: 1200, families: 30, w: { quote_open: 1, n_turn: 0.2 } }).map(r => ({ ...r, features: { quote_open: r.features.quote_open, terms_presented: r.features.terms_presented, n_turn: r.features.n_turn } }));
  const res = F.runPipeline(rows, { bootstrap: 0 });
  assert.equal(res.ok, false);
  assert.ok(res.reasons.some(r => /not better than the stage-only baseline/.test(r)), res.reasons.join('; '));
});

test('pipeline passes on informative synthetic data and carries metrics', () => {
  const res = F.runPipeline(synthetic({ n: 3000, families: 40 }), { bootstrap: 20 });
  assert.equal(res.ok, true, res.reasons.join('; '));
  const A = res.artefact;
  assert.equal(A.provisional, false);
  assert.ok(A.metrics.brier_holdout < A.metrics.brier_baseline);
  assert.equal(A.metrics.reliability.length, 10);
  assert.equal(A.metrics.reliability.reduce((a, b) => a + b.n, 0), A.metrics.n_holdout);
  assert.ok(A.uncertainty.s_defers.lo90 < A.weights.s_defers && A.weights.s_defers < A.uncertainty.s_defers.hi90);
  const hold = new Set(A.trained_on.holdout_families);
  for (const k of A.trained_on.train_families) assert.ok(!hold.has(k));
});

test('time is not evidence: n_turn / turns_left excluded by default, kept in the baseline, --exclude [] keeps them', () => {
  const rows = synthetic({ n: 2000, families: 30 }).map(r => ({ ...r, features: { ...r.features, turns_left: 9 - r.features.n_turn } }));
  const def = F.runPipeline(rows, { bootstrap: 0 });
  assert.deepEqual(def.artefact.excluded_features, ['n_turn', 'turns_left']);
  assert.ok(!('n_turn' in def.artefact.weights) && !('turns_left' in def.artefact.weights));
  assert.ok('n_turn' in def.artefact.baseline.weights);
  assert.ok(def.artefact.caveats.some(c => /time is not evidence/.test(c)));
  const all = F.runPipeline(rows, { bootstrap: 0, exclude: [] });
  assert.deepEqual(all.artefact.excluded_features, []);
  assert.ok('n_turn' in all.artefact.weights);
});

test('honesty flags: persona-fixed answers make the artefact provisional without blocking the write', () => {
  // each persona always gives the same answer; the label is still predictable from a signal
  const rows = synthetic({ n: 2400, families: 30, w: { s_asks_price: 4 }, intercept: -2 }).map(r => ({ ...r, source: 'log', persona_id: `p_${r.features.s_asks_price}_${r.split_key}` }));
  for (const r of rows) r.yes_now = r.features.s_asks_price === 1;
  const res = F.runPipeline(rows, { bootstrap: 0 });
  assert.equal(res.ok, true, res.reasons.join('; '));
  assert.equal(res.provisional, true);
  assert.equal(res.artefact.provisional, true);
  assert.ok(res.flags.some(f => /fixed per persona/.test(f)));
  assert.ok(res.flags.some(f => /AUC 1\.000 on logs alone/.test(f)));
  const md = F.renderReport(res, { wrote: true, outPath: 'w.json' });
  assert.match(md.split('\n').slice(0, 4).join('\n'), /recognises persona scripts/);
  // the same data labelled as exploration rows: no "logs alone" AUC flag
  const ex = F.runPipeline(rows.map(r => ({ ...r, source: 'explore' })), { bootstrap: 0 });
  assert.ok(!ex.flags.some(f => /logs alone/.test(f)));
});

test('metrics are reported per source on the hold-out', () => {
  const rows = synthetic({ n: 3000, families: 40 }).map((r, i) => ({ ...r, source: i % 3 ? 'explore' : 'log' }));
  const res = F.runPipeline(rows, { bootstrap: 0 });
  const by = res.artefact.metrics.by_source;
  assert.deepEqual(Object.keys(by).sort(), ['explore', 'log']);
  assert.equal(by.explore.n + by.log.n, res.artefact.metrics.n_holdout);
  assert.match(F.renderReport(res), /Hold-out by source/);
});

test('metrics: AUC, Brier, reliability', () => {
  assert.equal(F.auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1]), 1);
  assert.equal(F.auc([0.5, 0.5], [0, 1]), 0.5);
  assert.equal(F.auc([0.1, 0.2], [0, 0]), null);
  assert.equal(F.brier([1, 0], [1, 0]), 0);
  const rel = F.reliability([0.05, 0.15, 1], [0, 1, 1]);
  assert.equal(rel[0].n, 1); assert.equal(rel[1].n, 1); assert.equal(rel[9].n, 1);
});

// ---------------------------------------------------------------- corpus reconstruction from a log record
function record({ nextAfterAsk = 'Bu fiyat uygun. Evet, almak istiyorum, devam edelim.', booked = true, outcome = 'ordered' } = {}) {
  const t = (dir, text) => ({ channel: 'voice', dir, text });
  const transcript = [
    t('in', 'Merhaba, dinliyorum. Fiyat ne kadar? Bir indirim var mı?'),
    t('out', 'Girişimciler Global Connect 2027 için arıyorum. Founder Pass hakkında bilgi vereyim.'),
    t('in', 'Bu cevap işime yaradı. Bana net fiyatı içeren bir teklif gönderebilir misiniz?'),
    t('out', 'Güncel teklif: Founder Pass, 1 bilet: toplam 289 USD'),
    t('in', nextAfterAsk),
    t('out', booked ? 'Siparişiniz onaylandı: Founder Pass, 1 bilet: toplam 289 USD. Sipariş order_abcdef123456.' : 'Anladım, sorunuzu yanıtlayayım.'),
    t('in', 'Teşekkürler, görüşürüz.'),
    t('out', 'Merhaba, özet: Founder Pass, toplam 289 USD.'), // post-call follow-up, not a dialogue turn
  ];
  transcript[7].channel = 'whatsapp';
  const st = (s, d) => ({ s, at: '2026-11-28T00:00:00Z', d });
  const steps = [
    st('decision', { intent: 'question', move: 'answer' }), st('turn', { n: 1, text: transcript[1].text }),
    st('decision', { intent: 'question', move: 'quote' }), st('quote', { quote_id: 'q1', final_price_usd: 289 }), st('turn', { n: 2, text: transcript[3].text }),
    st('decision', { intent: booked ? 'yes' : 'question', move: 'answer' }),
    ...(booked ? [st('hold', {}), st('order', { state: 'confirmed_mock' })] : []),
    st('turn', { n: 3, text: transcript[5].text }),
  ];
  return { persona_id: 'persona_0042', persona_num: 42, lead_id: 'lead_x', segment: 'founder', outcome, agent_turns: 3, misses: [], transcript, steps_log: steps };
}

test('corpus: the ask is the turn that states the price; label = the very next line only', () => {
  const { rows, problems } = C.rowsFromRecord(record());
  assert.deepEqual(problems, []);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => r.asked_now), [false, true, false]); // turn 3 is the booking turn, not an ask
  assert.equal(rows[1].yes_now, true);
  assert.equal(rows[1].customer_next, 'yes');
  assert.equal(rows[1].features.quote_open, 0); // the quote is created at this decision, not before it
  assert.equal(rows[2].features.quote_open, 1);
  assert.equal(rows[1].features.s_asks_price, 1);
  assert.equal(rows[0].split_key, 'fam_2');
  for (const r of rows) assert.ok(!('yes_now' in r.features) && !('outcome' in r.features));
});

test('corpus: a later order does not leak into the label, a failed hold does not erase a yes', () => {
  const later = C.rowsFromRecord(record({ nextAfterAsk: 'Şirket adına fatura gerekir; bu mümkün mü?', booked: false, outcome: 'ordered' })).rows;
  assert.equal(later[1].asked_now, true);
  assert.equal(later[1].yes_now, false, 'the next line is a question: no yes, whatever the outcome');
  const failedHold = C.rowsFromRecord(record({ booked: false, outcome: 'error' })).rows;
  assert.equal(failedHold[1].yes_now, true, 'the customer said yes; a failed booking afterwards does not change the label');
});

test('corpus: features are frozen before the decision (changing later lines changes no earlier features)', () => {
  const a = C.rowsFromRecord(record()).rows;
  const b = C.rowsFromRecord(record({ nextAfterAsk: 'Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.', booked: false, outcome: 'opted_out' })).rows;
  assert.deepEqual(a[0].features, b[0].features);
  assert.deepEqual(a[1].features, b[1].features);
  assert.equal(b[1].customer_next, 'stop');
});

test('corpus: misaligned records are skipped with a reason', () => {
  const rec = record();
  rec.steps_log.find(s => s.s === 'turn').d.text = 'something the transcript never said';
  const r = C.rowsFromRecord(rec);
  assert.equal(r.rows.length, 0);
  assert.match(r.problems[0], /does not match/);
});

test('corpus uses signals.js when present, and its new signals flow through as data', () => {
  const reader = C.getSignalReader({ fresh: true });
  assert.equal(reader.source, 'signals.js');
  const { SIGNALS } = require('../src/gc/kairos/signals');
  const rows = C.rowsFromRecord(record(), { reader }).rows;
  for (const s of SIGNALS) assert.ok(s.name in rows[0].features, `${s.name} missing from features`);
  assert.ok('s_asks_question' in rows[0].features && 's_unanswered' in rows[0].features);
  assert.equal(rows[1].features.s_asks_question, 1);
});

test('local signal reader: Turkish and English lines', () => {
  const s = C.localReadSignalsSync;
  assert.equal(s('Bu fiyat uygun. Evet, almak istiyorum, devam edelim.').s_yes_unconditional, 1);
  assert.equal(s('That price works. Yes, I would like to buy it, let us proceed.').s_yes_unconditional, 1);
  assert.equal(s('Evet, buyrun. Founder Pass ile yatırımcı görüşmesi garanti mi?').s_yes_unconditional, 0);
  assert.equal(s('Evet, buyrun. Founder Pass ile yatırımcı görüşmesi garanti mi?').s_objection_trust, 1);
  assert.equal(s('Garanti olmadığını açıkça söylemeniz güven verdi.').s_objection_trust, 0);
  assert.equal(s('Lütfen bu kanaldan benimle bir daha iletişime geçmeyin.').s_stop, 1);
  assert.equal(s('Bunu ekibimle konuşmam gerek; özetini e-posta ile yollarsanız birlikte bakarız.').s_defers, 1);
  assert.equal(s('Noted. The ticket price feels a bit high to me.').s_objection_value, 1);
  for (const name of C.LOCAL_SIGNALS) assert.ok(name in s('x'));
});

test('loadCorpus reads both corpus rows and raw logs; CLI refuses without --force and marks provisional with it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-fit-'));
  const logFile = path.join(dir, 'conversations.jsonl');
  fs.writeFileSync(logFile, [record(), record({ nextAfterAsk: 'Teşekkürler, görüşürüz.', booked: false, outcome: 'follow_up' })].map(r => JSON.stringify(r)).join('\n') + '\n');
  const rowFile = path.join(dir, 'explore-1.jsonl');
  fs.writeFileSync(rowFile, synthetic({ n: 50, families: 5 }).map(r => JSON.stringify(r)).join('\n') + '\n');
  const { rows, stats } = C.loadCorpus(`${dir}/*.jsonl`);
  assert.equal(stats.files.length, 2);
  assert.equal(rows.filter(r => r.source === 'log').length, 6);
  assert.equal(rows.filter(r => r.source === 'explore').length, 50);

  const out = path.join(dir, 'w.json'); const rep = path.join(dir, 'r.md');
  const node = process.execPath;
  const refused = spawnSync(node, [FIT_CLI, '--corpus', `${dir}/*.jsonl`, '--out', out, '--report', rep, '--bootstrap', '0'], { encoding: 'utf8' });
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /weights NOT written/);
  assert.ok(!fs.existsSync(out));
  assert.match(fs.readFileSync(rep, 'utf8'), /Weights were NOT written/);
  const forced = spawnSync(node, [FIT_CLI, '--corpus', `${dir}/*.jsonl`, '--out', out, '--report', rep, '--bootstrap', '0', '--force'], { encoding: 'utf8' });
  assert.equal(forced.status, 0, forced.stderr);
  const w = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(w.provisional, true);
  assert.ok(w.provisional_reasons.some(r => /asks in the corpus/.test(r)));
  assert.ok(Number.isFinite(w.intercept) && typeof w.weights === 'object');
  fs.rmSync(dir, { recursive: true, force: true });
});
